"""HTTP API for the Happy Git spherical K-Means lab."""

from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from scipy.sparse import csr_matrix
from starlette.staticfiles import StaticFiles

from .algorithms import BASELINE_ID, OPTIMIZED_ID, OPTIMIZATIONS, run_kmeans
from .datasets import BENCHMARK_DEFAULTS, DEFAULT_SEED, happygit_real, spherical_benchmark, top_tags
from .metrics import Projection, evaluate, reduction_ratio, silhouette_distances, stability_summary


VERSION = "1.0.0"
FRONTEND = Path(__file__).resolve().parents[1] / "frontend"
SCENARIO_NAMES = {
    "spherical_benchmark": "高维球面开发者兴趣流形基准",
    "happygit_real": "Happy Git 真实开发者画像",
}
SCENARIOS = tuple(SCENARIO_NAMES)
SWEEP_METRICS = ("meanCosine", "cosineSilhouette", "ari", "nmi", "emptyClusters", "pruningRatio", "iterations")
ABLATIONS = (
    ("baseline", "Hadoop 基线", "使用哈希种子、全量分配和全量 Shuffle。"),
    ("kmeans_pp", "贪心球面 K-Means++", "按球面弦距离平方采样候选点，选取全局目标增益最大的候选点。"),
    ("kmeans_pp_reseed", "加入空簇重播种", "把距离所属中心最远的可移动样本分给空簇。"),
    ("plus_elkan", "加入 Elkan 剪枝", "使用弦距离上下界减少样本到中心的点积。"),
    ("full_optimized", "加入 Combiner", "按 Mapper 分区汇总非空簇的部分和及计数。"),
)

app = FastAPI(title="Happy Git K-Means Lab", version=VERSION)


class OptimizationParams(BaseModel):
    kmeansPlusPlus: bool = True
    reseedEmpty: bool = True
    elkanPruning: bool = True
    combinerAggregation: bool = True


class ExperimentParams(BaseModel):
    scenario: Literal["spherical_benchmark", "happygit_real"] = "spherical_benchmark"
    seed: int = Field(DEFAULT_SEED, ge=-(1 << 63), lt=1 << 63)
    maxIterations: int = Field(20, ge=1, le=50)
    tolerance: float = Field(1e-5, gt=0, le=1)
    partitions: int = Field(8, ge=1, le=32)
    nSamples: int = Field(900, ge=60, le=2500)
    dimension: int = Field(128, ge=32, le=512)
    trueK: int = Field(6, ge=2, le=10)
    imbalance: float = Field(0.65, ge=0, le=0.9)
    concentration: float = Field(18.0, ge=4, le=50)
    optimizations: OptimizationParams = Field(default_factory=OptimizationParams)


class CompareParams(ExperimentParams):
    k: int = Field(6, ge=2, le=16)


class StabilityParams(CompareParams):
    trials: int = Field(8, ge=2, le=20)


class SweepParams(ExperimentParams):
    kMin: int = Field(2, ge=2, le=16)
    kMax: int = Field(10, ge=2, le=16)


def _load_dataset(params, k):
    if params.scenario == "spherical_benchmark":
        dataset = spherical_benchmark(**params.model_dump(include=set(BENCHMARK_DEFAULTS)))
    else:
        try:
            dataset = happygit_real()
        except (OSError, ValueError) as error:
            raise HTTPException(400, detail=str(error)) from error
    if k > len(dataset.X):
        raise HTTPException(400, detail=f"k={k} exceeds the available sample count ({len(dataset.X)}).")
    return dataset


def _analysis_matrix(dataset):
    # Pairwise cosine distances can use the sparse real profiles directly.
    return dataset.X if dataset.has_ground_truth else csr_matrix(dataset.X)


def _fit(params, dataset, k, options, keep_history=False):
    return run_kmeans(
        dataset.X, dataset.sample_ids, k, seed=params.seed, max_iterations=params.maxIterations,
        tolerance=params.tolerance, partitions=params.partitions, optimizations=options,
        keep_history=keep_history,
    )


@app.get("/api/health")
def health():
    return {"ok": True, "version": VERSION, "scenarios": list(SCENARIOS)}


@app.get("/api/scenarios")
def scenarios():
    real_description = "Happy Git Hadoop 导出中的真实开发者兴趣画像。"
    try:
        real_shape = happygit_real().X.shape
    except (OSError, ValueError) as error:
        real_description += f" {error}"
        real_shape = (0, 8192)
    return {"scenarios": [
        {
            "id": SCENARIOS[0], "name": SCENARIO_NAMES[SCENARIOS[0]], "shortName": "球面基准",
            "description": "具有领域标签、长尾簇规模和可调聚集程度的合成兴趣画像。",
            "available": True, "hasGroundTruth": True, "sampleCount": BENCHMARK_DEFAULTS["nSamples"],
            "dimension": BENCHMARK_DEFAULTS["dimension"], "defaultParams": BENCHMARK_DEFAULTS,
        },
        {
            "id": SCENARIOS[1], "name": SCENARIO_NAMES[SCENARIOS[1]], "shortName": "真实画像",
            "description": real_description, "available": bool(real_shape[0]), "hasGroundTruth": False,
            "sampleCount": real_shape[0], "dimension": real_shape[1], "defaultParams": {"seed": DEFAULT_SEED},
        },
    ]}


def _serialize_result(algorithm_id, result, metrics, projection, dataset):
    history = []
    for frame in result.history:
        centers2d, centers3d = projection.project(frame.centers)
        history.append({
            "iteration": frame.number,
            "meanCosine": frame.mean_cosine,
            "maxCosineChange": frame.max_cosine_change,
            "emptyClusters": int((frame.cluster_sizes == 0).sum()),
            "dotProducts": frame.dot_products,
            "naiveDotProducts": len(dataset.X) * len(frame.centers) if frame.number else 0,
            "shuffleRecords": frame.shuffle_records,
            "shuffleBytesEst": frame.shuffle_bytes,
            "clusterSizes": frame.cluster_sizes.tolist(),
            "centers2d": centers2d.tolist(),
            "centers3d": centers3d.tolist(),
            "assignments": frame.assignments.tolist(),
        })

    clusters = []
    final = result.final
    for index, members in enumerate(final.cluster_sizes.tolist()):
        tags = top_tags(final.centers[index], dataset.feature_names, 5)
        if not dataset.has_ground_truth and len(tags) < 5 and members:
            tag_counts = {}
            for sample, assignment in zip(dataset.samples, final.assignments):
                if assignment == index:
                    for tag in sample["topTags"]:
                        tag_counts[tag] = tag_counts.get(tag, 0) + 1
            fallbacks = sorted(tag_counts, key=lambda tag: (-tag_counts[tag], tag))
            tags = list(dict.fromkeys(tags + fallbacks))[:5]
        clusters.append({
            "clusterId": index,
            "label": f"direction-{index + 1:02d}",
            "members": members,
            "meanCosine": float(final.cluster_score_sums[index] / members) if members else 0.0,
            "topTags": tags,
            "center2d": history[-1]["centers2d"][index],
            "center3d": history[-1]["centers3d"][index],
        })
    return {"id": algorithm_id, "metrics": metrics, "clusters": clusters, "history": history}


def _deltas(baseline, optimized):
    return {
        "meanCosineDelta": optimized["meanCosine"] - baseline["meanCosine"],
        "cosineSilhouetteDelta": optimized["cosineSilhouette"] - baseline["cosineSilhouette"],
        "ariDelta": optimized["ari"] - baseline["ari"] if baseline["ari"] is not None else None,
        "nmiDelta": optimized["nmi"] - baseline["nmi"] if baseline["nmi"] is not None else None,
        "dotProductSavedPct": 100 * reduction_ratio(optimized["dotProductsComputed"], baseline["dotProductsComputed"]),
        "shuffleSavedPct": 100 * reduction_ratio(optimized["shuffleBytesEst"], baseline["shuffleBytesEst"]),
        "shuffleRecordSavedPct": 100 * reduction_ratio(optimized["shuffleRecords"], baseline["shuffleRecords"]),
        "iterationDelta": optimized["iterations"] - baseline["iterations"],
        "emptyClustersDelta": optimized["emptyClusters"] - baseline["emptyClusters"],
    }


@app.post("/api/compare")
def compare(params: CompareParams):
    dataset = _load_dataset(params, params.k)
    projection = Projection(dataset.X)
    distances, true_labels = silhouette_distances(_analysis_matrix(dataset)), dataset.true_labels
    baseline = _fit(params, dataset, params.k, {}, keep_history=True)
    optimized = _fit(params, dataset, params.k, params.optimizations.model_dump(), keep_history=True)
    baseline_metrics = evaluate(baseline, distances, true_labels)
    optimized_metrics = evaluate(optimized, distances, true_labels)
    points = [
        {**sample, "x": x, "y": y, "sx": sx, "sy": sy, "sz": sz}
        for sample, (x, y), (sx, sy, sz) in zip(
            dataset.samples, projection.points2d.tolist(), projection.points3d.tolist(),
        )
    ]
    domains = {sample["trueLabel"]: sample["trueDomain"] for sample in dataset.samples} if dataset.has_ground_truth else {}
    return {
        "scenario": params.scenario,
        "params": params.model_dump(),
        "datasetInfo": {
            "id": params.scenario,
            "name": SCENARIO_NAMES[params.scenario],
            "nSamples": len(dataset.X),
            "dimension": dataset.X.shape[1],
            "hasGroundTruth": dataset.has_ground_truth,
            "trueK": len(domains) if dataset.has_ground_truth else None,
            "domainNames": [domains[label] for label in sorted(domains)],
        },
        "projection": {
            "method": "Centered Spherical PCA", "points": points,
            "explainedVariance2d": projection.explained_variance_2d,
            "explainedVariance3d": projection.explained_variance_3d,
        },
        "baseline": _serialize_result(BASELINE_ID, baseline, baseline_metrics, projection, dataset),
        "optimized": _serialize_result(OPTIMIZED_ID, optimized, optimized_metrics, projection, dataset),
        "deltas": _deltas(baseline_metrics, optimized_metrics),
    }


@app.post("/api/stability")
def stability(params: StabilityParams):
    dataset = _load_dataset(params, params.k)
    distances, true_labels = silhouette_distances(_analysis_matrix(dataset)), dataset.true_labels
    seeds = list(range(params.seed, params.seed + params.trials))
    options = params.optimizations.model_dump()
    baseline, optimized, per_seed = [], [], []
    for seed in seeds:
        trial = params.model_copy(update={"seed": seed})
        base = evaluate(_fit(trial, dataset, params.k, {}), distances, true_labels)
        opt = evaluate(_fit(trial, dataset, params.k, options), distances, true_labels)
        baseline.append(base)
        optimized.append(opt)
        per_seed.append({
            "seed": seed,
            "baselineMeanCosine": base["meanCosine"],
            "optimizedMeanCosine": opt["meanCosine"],
            "baselineSilhouette": base["cosineSilhouette"],
            "optimizedSilhouette": opt["cosineSilhouette"],
            "baselineAri": base["ari"],
            "optimizedAri": opt["ari"],
            "optimizedPruningRatio": opt["pruningRatio"],
            "optimizedShuffleRecordReductionRatio": opt["shuffleRecordReductionRatio"],
        })

    tolerance = 1e-9
    cosine_diff = [row["optimizedMeanCosine"] - row["baselineMeanCosine"] for row in per_seed]
    return {
        "scenario": params.scenario,
        "k": params.k,
        "trials": params.trials,
        "seeds": seeds,
        "baseline": stability_summary(baseline),
        "optimized": stability_summary(optimized),
        "winRates": {
            "meanCosineWins": sum(delta > tolerance for delta in cosine_diff),
            "meanCosineTies": sum(abs(delta) <= tolerance for delta in cosine_diff),
            "cosineSilhouetteWins": sum(row["optimizedSilhouette"] - row["baselineSilhouette"] > tolerance for row in per_seed),
            "ariWins": sum(row["optimizedAri"] - row["baselineAri"] > tolerance for row in per_seed) if true_labels is not None else None,
        },
        "perSeed": per_seed,
    }


@app.post("/api/ablation")
def ablation(params: CompareParams):
    dataset = _load_dataset(params, params.k)
    distances, true_labels = silhouette_distances(_analysis_matrix(dataset)), dataset.true_labels
    steps = []
    for index, (step_id, label, description) in enumerate(ABLATIONS):
        options = dict.fromkeys(tuple(OPTIMIZATIONS)[:index], True)
        result = _fit(params, dataset, params.k, options)
        steps.append({"id": step_id, "label": label, "description": description,
                      "metrics": evaluate(result, distances, true_labels)})
    return {"steps": steps}


@app.post("/api/k-sweep")
def k_sweep(params: SweepParams):
    if params.kMin > params.kMax:
        raise HTTPException(400, detail="kMin must be less than or equal to kMax.")
    dataset = _load_dataset(params, params.kMax)
    distances, true_labels = silhouette_distances(_analysis_matrix(dataset)), dataset.true_labels
    values = list(range(params.kMin, params.kMax + 1))
    response = {"kValues": values, "baseline": [], "optimized": []}
    for name, options in (("baseline", {}), ("optimized", params.optimizations.model_dump())):
        for k in values:
            metrics = evaluate(_fit(params, dataset, k, options), distances, true_labels)
            response[name].append({"k": k, **{key: metrics[key] for key in SWEEP_METRICS}})
    return response


class FrontendFiles(StaticFiles):
    async def check_config(self):
        # The frontend can be created after this backend has started.
        pass

    async def get_response(self, path, scope):
        if path == "." and not (Path(self.directory) / "index.html").is_file():
            return JSONResponse({"ok": True, "message": "K-Means Lab API is ready. Frontend index.html is pending."})
        return await super().get_response(path, scope)


app.mount("/", FrontendFiles(directory=FRONTEND, html=True, check_dir=False), name="frontend")
