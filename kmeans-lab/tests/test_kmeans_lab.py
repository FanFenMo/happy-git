import hashlib
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import ValidationError
from scipy.sparse import csr_matrix


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend import app as api
from backend import datasets
from backend.algorithms import run_kmeans
from backend.metrics import Projection, evaluate, silhouette_distances


TestClient = None
if importlib.util.find_spec("httpx") is not None:
    from fastapi.testclient import TestClient


class DatasetTests(unittest.TestCase):
    def test_benchmark_is_deterministic_and_unit_normalized(self):
        first = datasets.spherical_benchmark()
        second = datasets.spherical_benchmark()
        self.assertEqual(first.X.shape, (900, 128))
        self.assertEqual(first.X.dtype, np.float64)
        np.testing.assert_array_equal(first.X, second.X)
        self.assertEqual(first.samples, second.samples)
        self.assertTrue(first.has_ground_truth)
        self.assertTrue(np.all(first.X >= 0))
        np.testing.assert_allclose(np.linalg.norm(first.X, axis=1), 1.0, atol=1e-14, rtol=0)
        counts = np.bincount(first.true_labels)
        self.assertGreaterEqual(counts.min(), 12)
        self.assertGreater(counts.max(), 3 * counts.min())
        self.assertEqual(first.samples[0]["topTags"], [
            first.feature_names[index] for index in np.argsort(-first.X[0], kind="stable")[:4]
        ])

    def test_benchmark_supports_parameter_extremes(self):
        dataset = datasets.spherical_benchmark(nSamples=60, dimension=512, trueK=2, seed=-1)
        self.assertEqual(len(set(dataset.feature_names)), 512)
        self.assertEqual(dataset.X.shape, (60, 512))
        smallest = datasets.spherical_benchmark(nSamples=60, dimension=32, trueK=10, concentration=4)
        np.testing.assert_array_equal(np.bincount(smallest.true_labels), np.full(10, 6))
        self.assertTrue(all(len(sample["topTags"]) == 4 for sample in smallest.samples))

    def test_real_export_has_97_nonempty_profiles(self):
        if not any(path.is_file() for path in datasets.BASELINES):
            self.skipTest("Happy Git baseline export is absent")
        real = datasets.happygit_real()
        self.assertEqual(real.X.shape, (97, 8192))
        self.assertEqual(real.X.dtype, np.float64)
        self.assertEqual(len(set(real.sample_ids)), 97)
        self.assertFalse(real.has_ground_truth)
        self.assertIsNone(real.true_labels)
        np.testing.assert_allclose(np.linalg.norm(real.X, axis=1), 1.0, atol=1e-14, rtol=0)
        self.assertTrue(all(len(sample["topTags"]) == 4 for sample in real.samples))
        if datasets.ARTIFACT.is_file():
            self.assertEqual(real.feature_names[0], "Ada")
            self.assertEqual(real.feature_names[128], "2fa")
            self.assertEqual(real.feature_names[1152], ".net")

    def test_missing_export_is_reported_as_unavailable(self):
        with patch.object(datasets, "BASELINES", ()):
            real = api.scenarios()["scenarios"][1]
            self.assertFalse(real["available"])
            self.assertEqual(real["sampleCount"], 0)
            self.assertIn("baseline.jsonl", real["description"])
            with self.assertRaises(HTTPException) as raised:
                api.compare(api.CompareParams(scenario="happygit_real"))
            self.assertEqual(raised.exception.status_code, 400)


class AlgorithmTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dataset = datasets.spherical_benchmark(nSamples=360, dimension=64, seed=42)

    def assert_same_updates(self, first, second, atol):
        self.assertEqual(len(first.history), len(second.history))
        self.assertEqual(first.converged, second.converged)
        for expected, actual in zip(first.history, second.history):
            with self.subTest(iteration=expected.number):
                np.testing.assert_array_equal(actual.assignments, expected.assignments)
                np.testing.assert_array_equal(actual.cluster_sizes, expected.cluster_sizes)
                np.testing.assert_allclose(actual.centers, expected.centers, atol=atol, rtol=0)
                self.assertAlmostEqual(actual.mean_cosine, expected.mean_cosine, delta=atol)
                self.assertAlmostEqual(actual.max_cosine_change, expected.max_cosine_change, delta=atol)

    def test_baseline_hash_seeding_and_strict_tie_order(self):
        X = np.array([[1.0, 0.0], [0.0, 1.0], [1.0, 0.0]])
        ids = ["charlie", "bravo", "alpha"]
        seed = -9
        order = sorted(range(len(X)), key=lambda row: hashlib.sha256(f"{seed}\n{ids[row]}".encode()).hexdigest())
        result = run_kmeans(X, ids, 3, seed=seed)
        np.testing.assert_array_equal(result.history[0].centers, X[order])
        expected = np.argmax(X @ X[order].T, axis=1)
        np.testing.assert_array_equal(result.history[0].assignments, expected)
        self.assertEqual(result.dot_products, result.naive_dot_products)
        self.assertEqual(result.shuffle_records, result.final.number * len(X))

    def test_elkan_matches_full_assignment_in_every_round(self):
        for plus_plus in (False, True):
            with self.subTest(plus_plus=plus_plus):
                options = {"kmeansPlusPlus": plus_plus, "reseedEmpty": True}
                args = (self.dataset.X, self.dataset.sample_ids, 6)
                full = run_kmeans(*args, seed=42, optimizations=options)
                pruned = run_kmeans(*args, seed=42, optimizations={**options, "elkanPruning": True})
                self.assert_same_updates(full, pruned, atol=1e-12)
                for result in (full, pruned):
                    first, mapper = result.history[:2]
                    self.assertEqual((first.dot_products, first.shuffle_records, first.shuffle_bytes), (0, 0, 0))
                    self.assertEqual(mapper.dot_products, 360 * 6)
                    self.assertEqual(result.naive_dot_products, result.final.number * 360 * 6)
                    self.assertEqual(result.dot_products, sum(frame.dot_products for frame in result.history))
                self.assertTrue(any(frame.dot_products < 360 * 6 for frame in pruned.history[2:]))
                self.assertGreater(1 - pruned.dot_products / pruned.naive_dot_products, 0.25)

    def test_empty_reseed_preserves_members_and_works_with_elkan(self):
        # With four identical coordinates, no tie rule can give three clusters members.
        X = np.repeat([[1.0, 0.0]], 4, axis=0)
        ids = [f"duplicate-{index}" for index in range(len(X))]
        retained = run_kmeans(X, ids, 3)
        reseeded = run_kmeans(X, ids, 3, optimizations={"reseedEmpty": True})
        pruned = run_kmeans(X, ids, 3, optimizations={"reseedEmpty": True, "elkanPruning": True})
        np.testing.assert_array_equal(retained.final.cluster_sizes, [4, 0, 0])
        np.testing.assert_array_equal(retained.final.centers, retained.history[0].centers)
        np.testing.assert_array_equal(reseeded.final.cluster_sizes, [2, 1, 1])
        self.assert_same_updates(reseeded, pruned, atol=1e-12)
        self.assertEqual(evaluate(pruned, silhouette_distances(X), None)["cosineSilhouette"], 0.0)

        ids = [str(index) for index in range(6)]
        order = sorted(range(len(ids)), key=lambda row: hashlib.sha256(f"42\n{ids[row]}".encode()).digest())
        X = np.empty((6, 3))
        X[order] = [[1, 0, 0]] * 3 + [[0, 1, 0]] * 2 + [[0, 0, 1]]
        reseeded = run_kmeans(X, ids, 3, seed=42, optimizations={"reseedEmpty": True})
        pruned = run_kmeans(X, ids, 3, seed=42, optimizations={"reseedEmpty": True, "elkanPruning": True})
        self.assertGreater(reseeded.final.number, 1)
        np.testing.assert_array_equal(reseeded.history[1].cluster_sizes, [4, 1, 1])
        self.assert_same_updates(reseeded, pruned, atol=1e-12)

    def assert_greedy_improves_average_quality(self, dataset, k):
        X = dataset.X if dataset.has_ground_truth else csr_matrix(dataset.X)
        distances = silhouette_distances(X)
        measures = ["meanCosine", "cosineSilhouette"]
        if dataset.has_ground_truth:
            measures.extend(("ari", "nmi"))
        differences = []
        for seed in range(datasets.DEFAULT_SEED, datasets.DEFAULT_SEED + 10):
            args = (dataset.X, dataset.sample_ids, k)
            baseline = run_kmeans(*args, seed=seed, keep_history=False)
            greedy = run_kmeans(*args, seed=seed, optimizations={"kmeansPlusPlus": True}, keep_history=False)
            a = evaluate(baseline, distances, dataset.true_labels)
            b = evaluate(greedy, distances, dataset.true_labels)
            differences.append([b[key] - a[key] for key in measures])
        for measure, improvement in zip(measures, np.mean(differences, axis=0)):
            with self.subTest(k=k, measure=measure):
                self.assertGreater(improvement, 0.0)

    def test_greedy_plus_plus_improves_average_benchmark_quality(self):
        self.assert_greedy_improves_average_quality(datasets.spherical_benchmark(), k=6)

    def test_greedy_plus_plus_improves_average_real_quality(self):
        if not any(path.is_file() for path in datasets.BASELINES):
            self.skipTest("Happy Git baseline export is absent")
        dataset = datasets.happygit_real()
        for k in (4, 6):
            self.assert_greedy_improves_average_quality(dataset, k)

    def test_singleton_cluster_has_zero_silhouette_for_its_sample_only(self):
        X = np.array([[1.0, 0.0], [1.0, 0.0], [0.0, 1.0]])
        result = run_kmeans(X, ["a", "b", "c"], 2, optimizations={"kmeansPlusPlus": True})
        self.assertIn(1, result.final.cluster_sizes)
        self.assertAlmostEqual(evaluate(result, silhouette_distances(X), None)["cosineSilhouette"], 2 / 3)
        X = np.eye(3)
        all_singletons = run_kmeans(X, ["a", "b", "c"], 3)
        self.assertEqual(evaluate(all_singletons, silhouette_distances(X), None)["cosineSilhouette"], 0.0)

    def test_combiner_aggregates_same_clusters_with_less_shuffle(self):
        args = (self.dataset.X, self.dataset.sample_ids, 6)
        full = run_kmeans(*args, seed=42)
        combined = run_kmeans(*args, seed=42, partitions=8, optimizations={"combinerAggregation": True})
        self.assert_same_updates(full, combined, atol=1e-10)
        self.assertLess(combined.shuffle_records, full.shuffle_records * 0.2)
        self.assertLess(combined.shuffle_bytes, full.shuffle_bytes)
        metrics = evaluate(combined, silhouette_distances(self.dataset.X), self.dataset.true_labels)
        self.assertEqual(metrics["shuffleRecordsNaive"], combined.final.number * len(self.dataset.X))
        self.assertAlmostEqual(metrics["shuffleRecordReductionRatio"], 1 - combined.shuffle_records / metrics["shuffleRecordsNaive"])
        for frame in combined.history[1:]:
            labels = np.array_split(frame.assignments, 8)
            self.assertEqual(frame.shuffle_records, sum(len(np.unique(part)) for part in labels))

    def test_reported_objective_matches_direct_member_dot_products(self):
        X = self.dataset.X
        result = run_kmeans(X, self.dataset.sample_ids, 6, optimizations={"elkanPruning": True})
        for frame in result.history:
            expected_mean = np.einsum("ij,ij->i", X, frame.centers[frame.assignments]).mean()
            self.assertAlmostEqual(expected_mean, frame.mean_cosine, delta=1e-12)

    def test_projection_handles_fewer_than_three_features(self):
        X = np.eye(2)
        projection = Projection(X)
        points2d, points3d = projection.project(X)
        np.testing.assert_array_equal(points2d, projection.points2d)
        np.testing.assert_allclose(np.linalg.norm(points3d, axis=1), 1.0)
        np.testing.assert_array_equal(points3d[:, 2], 0.0)
        self.assertAlmostEqual(projection.explained_variance_2d, 1.0)
        self.assertEqual(projection.explained_variance_2d, projection.explained_variance_3d)
        for degenerate in (np.ones((3, 1)), np.tile([[0.1, 0.2, 0.3]], (17, 1))):
            projection = Projection(degenerate)
            self.assertEqual(projection.explained_variance_2d, 0.0)
            self.assertEqual(projection.explained_variance_3d, 0.0)
            np.testing.assert_array_equal(projection.points2d, 0.0)
            np.testing.assert_allclose(np.linalg.norm(projection.points3d, axis=1), 1.0)

    def test_centered_projection_spreads_nonnegative_samples_and_reuses_mean(self):
        X = self.dataset.X
        projection = Projection(csr_matrix(X))
        np.testing.assert_allclose(projection.mean, X.mean(axis=0), atol=1e-14)
        points = projection.points3d
        np.testing.assert_allclose(np.linalg.norm(points, axis=1), 1.0, atol=1e-12)
        self.assertEqual(len(np.unique(points > 0, axis=0)), 8)
        centers = datasets.unit_rows(np.vstack([X[:10].sum(axis=0), X[-10:].sum(axis=0)]))
        expected = datasets.unit_rows((centers - X.mean(axis=0)) @ projection.basis.T)
        np.testing.assert_allclose(projection.project(centers)[1], expected, atol=1e-12)


class ApiTests(unittest.TestCase):
    def request(self, path, payload=None):
        if TestClient is not None:
            with TestClient(api.app) as client:
                response = client.get(path) if payload is None else client.post(path, json=payload)
            return response.status_code, response.json()
        routes = {
            "/api/health": (api.health, None), "/api/scenarios": (api.scenarios, None),
            "/api/compare": (api.compare, api.CompareParams), "/api/ablation": (api.ablation, api.CompareParams),
            "/api/k-sweep": (api.k_sweep, api.SweepParams),
            "/api/stability": (api.stability, api.StabilityParams),
        }
        endpoint, model = routes[path]
        try:
            return 200, endpoint(model(**payload)) if model else endpoint()
        except ValidationError as error:
            return 422, {"detail": error.errors()}
        except HTTPException as error:
            return error.status_code, {"detail": error.detail}

    def test_health_and_scenarios(self):
        status, health = self.request("/api/health")
        self.assertEqual(status, 200, health)
        self.assertTrue(health["ok"])
        status, scenarios = self.request("/api/scenarios")
        self.assertEqual(status, 200, scenarios)
        self.assertEqual([item["id"] for item in scenarios["scenarios"]], health["scenarios"])
        self.assertEqual(scenarios["scenarios"][0]["sampleCount"], 900)

    def test_compare_history_and_shared_projection(self):
        payload = {"nSamples": 120, "dimension": 32, "k": 4, "maxIterations": 5}
        status, body = self.request("/api/compare", payload)
        self.assertEqual(status, 200, body)
        self.assertEqual(set(body), {"scenario", "params", "datasetInfo", "projection", "baseline", "optimized", "deltas"})
        dataset_info = body["datasetInfo"]
        self.assertEqual(dataset_info["id"], body["scenario"])
        self.assertEqual(dataset_info["nSamples"], payload["nSamples"])
        self.assertEqual(dataset_info["dimension"], payload["dimension"])
        self.assertTrue(dataset_info["hasGroundTruth"])
        self.assertEqual(dataset_info["trueK"], 6)
        self.assertEqual(dataset_info["domainNames"], [name for name, _ in datasets.DOMAINS[:6]])
        self.assertEqual(body["projection"]["method"], "Centered Spherical PCA")
        explained2d, explained3d = (body["projection"][key] for key in ("explainedVariance2d", "explainedVariance3d"))
        self.assertTrue(0.0 < explained2d <= explained3d <= 1.0)
        points = body["projection"]["points"]
        self.assertEqual(len(points), payload["nSamples"])
        by_coordinates = {point["id"]: [point[key] for key in ("sx", "sy", "sz")] for point in points}
        np.testing.assert_allclose(np.linalg.norm(list(by_coordinates.values()), axis=1), 1.0, atol=1e-12)
        xyz = np.array(list(by_coordinates.values()))
        self.assertTrue(np.all(xyz.min(axis=0) < 0))
        self.assertTrue(np.all(xyz.max(axis=0) > 0))
        for name in ("baseline", "optimized"):
            history, metrics = body[name]["history"], body[name]["metrics"]
            self.assertEqual([row["iteration"] for row in history], list(range(metrics["iterations"] + 1)))
            for field in ("dotProducts", "naiveDotProducts", "shuffleRecords", "shuffleBytesEst"):
                self.assertEqual(history[0][field], 0)
            self.assertEqual(history[1]["dotProducts"], len(points) * payload["k"])
            self.assertEqual(history[1]["dotProducts"], history[1]["naiveDotProducts"])
            self.assertEqual(metrics["dotProductsComputed"], sum(row["dotProducts"] for row in history))
            self.assertEqual(metrics["dotProductsNaive"], sum(row["naiveDotProducts"] for row in history))
            for row in history:
                self.assertEqual(len(row["assignments"]), len(points))
                self.assertEqual(sum(row["clusterSizes"]), len(points))
                self.assertEqual(len(row["centers2d"]), payload["k"])
                np.testing.assert_allclose(np.linalg.norm(row["centers3d"], axis=1), 1.0, atol=1e-12)
            self.assertEqual(body[name]["clusters"][0]["center3d"], history[-1]["centers3d"][0])
        seed = body["params"]["seed"]
        seeded = sorted(by_coordinates, key=lambda value: hashlib.sha256(f"{seed}\n{value}".encode()).digest())
        np.testing.assert_allclose(body["baseline"]["history"][0]["centers3d"],
                                   [by_coordinates[point] for point in seeded[:payload["k"]]], atol=1e-12)
        baseline_records = body["baseline"]["metrics"]["shuffleRecords"]
        optimized_records = body["optimized"]["metrics"]["shuffleRecords"]
        self.assertAlmostEqual(body["deltas"]["shuffleRecordSavedPct"], 100 * (1 - optimized_records / baseline_records))

    def test_ablation_and_sweep(self):
        payload = {"nSamples": 60, "dimension": 32, "maxIterations": 4, "partitions": 2}
        status, ablation = self.request("/api/ablation", payload)
        self.assertEqual(status, 200, ablation)
        self.assertEqual([step["id"] for step in ablation["steps"]],
                         ["baseline", "kmeans_pp", "kmeans_pp_reseed", "plus_elkan", "full_optimized"])
        metrics = [step["metrics"] for step in ablation["steps"]]
        self.assertEqual(metrics[2]["meanCosine"], metrics[3]["meanCosine"])
        self.assertLess(metrics[3]["dotProductsComputed"], metrics[2]["dotProductsComputed"])
        self.assertLess(metrics[-1]["shuffleRecords"], metrics[-2]["shuffleRecords"])
        status, sweep = self.request("/api/k-sweep", {**payload, "kMin": 2, "kMax": 3})
        self.assertEqual(status, 200, sweep)
        self.assertEqual(sweep["kValues"], [2, 3])
        self.assertEqual([entry["k"] for entry in sweep["baseline"]], [2, 3])
        self.assertEqual([entry["k"] for entry in sweep["optimized"]], [2, 3])

    def assert_stability_response(self, body, ground_truth):
        self.assertEqual(set(body), {"scenario", "k", "trials", "seeds", "baseline", "optimized", "winRates", "perSeed"})
        rows = body["perSeed"]
        self.assertEqual(len(rows), body["trials"])
        self.assertEqual([row["seed"] for row in rows], body["seeds"])
        self.assertEqual(set(rows[0]), {
            "seed", "baselineMeanCosine", "optimizedMeanCosine", "baselineSilhouette", "optimizedSilhouette",
            "baselineAri", "optimizedAri", "optimizedPruningRatio", "optimizedShuffleRecordReductionRatio",
        })
        for variant in ("baseline", "optimized"):
            summary = body[variant]
            self.assertEqual(set(summary), {
                "meanCosine", "cosineSilhouette", "ari", "nmi", "emptyClusters", "pruningRatio", "shuffleRecordReductionRatio",
            })
            for key, suffix in (("meanCosine", "MeanCosine"), ("cosineSilhouette", "Silhouette"), ("ari", "Ari")):
                values = [row[variant + suffix] for row in rows]
                if key == "ari" and not ground_truth:
                    self.assertIsNone(summary[key])
                    self.assertEqual(values, [None] * len(rows))
                    continue
                stats = summary[key]
                self.assertEqual(set(stats), {"mean", "std", "min", "max"})
                self.assertAlmostEqual(stats["mean"], np.mean(values), places=12)
                self.assertAlmostEqual(stats["std"], np.std(values), places=12)
                self.assertEqual(stats["min"], min(values))
                self.assertEqual(stats["max"], max(values))
            if ground_truth:
                self.assertEqual(set(summary["nmi"]), {"mean", "std", "min", "max"})
            else:
                self.assertIsNone(summary["nmi"])
            empty = summary["emptyClusters"]
            self.assertAlmostEqual(empty["mean"], empty["total"] / len(rows))

        for key, row_key in (("pruningRatio", "optimizedPruningRatio"),
                             ("shuffleRecordReductionRatio", "optimizedShuffleRecordReductionRatio")):
            self.assertEqual(body["baseline"][key], {"mean": 0.0})
            self.assertAlmostEqual(body["optimized"][key]["mean"], np.mean([row[row_key] for row in rows]))
        rates = body["winRates"]
        cosine_diff = [row["optimizedMeanCosine"] - row["baselineMeanCosine"] for row in rows]
        self.assertEqual(rates["meanCosineWins"], sum(delta > 1e-9 for delta in cosine_diff))
        self.assertEqual(rates["meanCosineTies"], sum(abs(delta) <= 1e-9 for delta in cosine_diff))
        losses = sum(delta < -1e-9 for delta in cosine_diff)
        self.assertEqual(rates["meanCosineWins"] + rates["meanCosineTies"] + losses, len(rows))
        self.assertEqual(rates["cosineSilhouetteWins"], sum(row["optimizedSilhouette"] - row["baselineSilhouette"] > 1e-9 for row in rows))
        if ground_truth:
            self.assertEqual(rates["ariWins"], sum(row["optimizedAri"] - row["baselineAri"] > 1e-9 for row in rows))
        else:
            self.assertIsNone(rates["ariWins"])

    def test_stability_benchmark_reuses_dataset_and_paired_seeds(self):
        payload = {"nSamples": 120, "dimension": 32, "seed": -42, "k": 4, "trials": 4}
        with (
            patch.object(api, "spherical_benchmark", wraps=api.spherical_benchmark) as load,
            patch.object(api, "run_kmeans", wraps=api.run_kmeans) as fit,
        ):
            status, body = self.request("/api/stability", payload)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["scenario"], "spherical_benchmark")
        self.assertEqual(body["k"], 4)
        self.assertEqual(body["trials"], 4)
        self.assertEqual(body["seeds"], [-42, -41, -40, -39])
        self.assert_stability_response(body, ground_truth=True)
        self.assertEqual(load.call_count, 1)
        self.assertEqual(load.call_args.kwargs["seed"], -42)
        self.assertEqual([call.kwargs["seed"] for call in fit.call_args_list], [seed for seed in body["seeds"] for _ in range(2)])
        self.assertTrue(all(call.args[0] is fit.call_args_list[0].args[0] for call in fit.call_args_list))
        self.assertTrue(all(not call.kwargs["keep_history"] for call in fit.call_args_list))

    def test_stability_real_has_no_ground_truth(self):
        if not any(path.is_file() for path in datasets.BASELINES):
            self.skipTest("Happy Git baseline export is absent")
        status, body = self.request("/api/stability", {"scenario": "happygit_real", "k": 4, "trials": 2})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["scenario"], "happygit_real")
        self.assertEqual(body["seeds"], [datasets.DEFAULT_SEED, datasets.DEFAULT_SEED + 1])
        self.assert_stability_response(body, ground_truth=False)

    def test_stability_trial_bounds_and_ties_with_all_optimizations_off(self):
        for invalid in (1, 21):
            status, error = self.request("/api/stability", {"trials": invalid})
            self.assertEqual(status, 422, error)
        payload = {"nSamples": 60, "dimension": 32, "k": 2, "maxIterations": 1, "trials": 20,
                   "optimizations": dict.fromkeys(api.OPTIMIZATIONS, False)}
        status, body = self.request("/api/stability", payload)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["trials"], 20)
        self.assertEqual(body["baseline"], body["optimized"])
        self.assertEqual(body["winRates"], {"meanCosineWins": 0, "meanCosineTies": 20, "cosineSilhouetteWins": 0, "ariWins": 0})

    def test_stability_win_counts_ignore_sub_tolerance_differences(self):
        keys = ("meanCosine", "cosineSilhouette", "ari", "nmi")
        base = {**dict.fromkeys(keys, 0.5), "emptyClusters": 0, "pruningRatio": 0.0, "shuffleRecordReductionRatio": 0.0}
        trials = [metrics for delta in (2e-9, 5e-10, -2e-9)
                  for metrics in (base, {**base, **dict.fromkeys(keys, 0.5 + delta)})]
        with patch.object(api, "evaluate", side_effect=trials):
            status, body = self.request("/api/stability", {"nSamples": 60, "dimension": 32, "trials": 3})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["winRates"], {"meanCosineWins": 1, "meanCosineTies": 1, "cosineSilhouetteWins": 1, "ariWins": 1})

    def test_validation_and_real_metrics(self):
        for field, value in (("k", 17), ("nSamples", 59), ("partitions", 33), ("maxIterations", 51)):
            status, error = self.request("/api/compare", {field: value})
            self.assertEqual(status, 422, error)
        status, error = self.request("/api/k-sweep", {"kMin": 5, "kMax": 4})
        self.assertEqual(status, 400, error)
        tiny = datasets.Dataset(np.eye(2), ({"id": "a"}, {"id": "b"}), ("a", "b"), False)
        with patch.object(api, "happygit_real", return_value=tiny):
            status, error = self.request("/api/compare", {"scenario": "happygit_real", "k": 3})
        self.assertEqual(status, 400, error)
        self.assertIn("sample count", error["detail"])
        if any(path.is_file() for path in datasets.BASELINES):
            status, real = self.request("/api/compare", {"scenario": "happygit_real", "k": 4})
            self.assertEqual(status, 200, real)
            self.assertEqual(len(real["projection"]["points"]), 97)
            self.assertEqual(real["datasetInfo"]["dimension"], 8192)
            self.assertFalse(real["datasetInfo"]["hasGroundTruth"])
            self.assertIsNone(real["datasetInfo"]["trueK"])
            self.assertEqual(real["datasetInfo"]["domainNames"], [])
            self.assertIsNone(real["optimized"]["metrics"]["ari"])
            self.assertIsNone(real["deltas"]["nmiDelta"])

    @unittest.skipIf(TestClient is None, "httpx is unavailable")
    def test_frontend_is_served_when_created_after_startup(self):
        with tempfile.TemporaryDirectory() as temp:
            frontend = Path(temp) / "frontend"
            test_app = FastAPI()
            test_app.mount("/", api.FrontendFiles(directory=frontend, html=True, check_dir=False))
            with TestClient(test_app) as client:
                self.assertTrue(client.get("/").json()["ok"])
                self.assertEqual(client.get("/main.js").status_code, 404)
                frontend.mkdir()
                (frontend / "index.html").write_text("<title>K-Means Lab</title>", encoding="utf-8")
                (frontend / "main.js").write_text("const test = true;", encoding="utf-8")
                self.assertEqual(client.get("/").text, "<title>K-Means Lab</title>")
                self.assertEqual(client.get("/main.js").text, "const test = true;")


if __name__ == "__main__":
    unittest.main()
