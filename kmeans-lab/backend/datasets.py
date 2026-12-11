"""Synthetic interest profiles and Happy Git MapReduce exports."""

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np


DEFAULT_SEED = 20261103
BENCHMARK_DEFAULTS = {
    "nSamples": 900,
    "dimension": 128,
    "trueK": 6,
    "imbalance": 0.65,
    "concentration": 18.0,
    "seed": DEFAULT_SEED,
}

OUTPUT = Path(__file__).resolve().parents[2] / "output"
PRIMARY_EXPORT = OUTPUT / "two-host-20261120-212158"
BASELINES = (
    PRIMARY_EXPORT / "server-export-fixed" / "baseline.jsonl",
    OUTPUT / "first-release-20261119" / "server-export" / "baseline.jsonl",
)
ARTIFACT = PRIMARY_EXPORT / "artifact.json"

DOMAINS = (
    ("AI / LLM", "llm pytorch transformers embeddings rag inference fine-tuning"),
    ("Cloud & K8s", "kubernetes docker terraform prometheus helm observability service-mesh"),
    ("Web Frontend", "typescript react vue css vite web-components accessibility"),
    ("Systems & Rust", "rust tokio linux kernel async io wasm systems-programming"),
    ("Data & Hadoop", "hadoop mapreduce spark parquet kafka airflow data-lake"),
    ("Mobile & Edge", "android kotlin swift jetpack flutter on-device mobile-ml"),
    ("Security & Crypto", "cryptography tls oauth webauthn fuzzing sandbox secret-management"),
    ("Game & Graphics", "vulkan shaders webgpu unreal godot blender rendering"),
    ("DevTools & CLI", "git cli terminal neovim lsp build-systems package-management"),
    ("Embedded & IoT", "esp32 zephyr mqtt firmware risc-v micropython sensors"),
)
TAG_FACETS = ("examples", "tooling", "testing", "performance", "tutorials", "debugging", "libraries")
TAG_CONTEXTS = ("", " for beginners", " for production", " for maintainers", " for research", " for embedded systems")


@dataclass(frozen=True)
class Dataset:
    X: np.ndarray
    samples: tuple[dict, ...]
    feature_names: tuple[str | None, ...]
    has_ground_truth: bool

    @property
    def sample_ids(self):
        return [sample["id"] for sample in self.samples]

    @property
    def true_labels(self):
        if self.has_ground_truth:
            return [sample["trueLabel"] for sample in self.samples]
        return None


def unit_rows(matrix):
    norms = np.linalg.norm(matrix, axis=1, keepdims=True)
    return np.divide(matrix, norms, out=np.zeros_like(matrix), where=norms > 0)


def top_tags(weights, feature_names, limit):
    tags = {}
    for index in np.argsort(-weights, kind="stable"):
        if weights[index] <= 0:
            break
        name = feature_names[index]
        if name is not None:
            tags[name] = None
            if len(tags) == limit:
                break
    return list(tags)


def spherical_benchmark(
    nSamples=900, dimension=128, trueK=6, imbalance=0.65, concentration=18.0, seed=DEFAULT_SEED
):
    rng = np.random.default_rng(seed % (1 << 64))
    owner = np.arange(dimension) % trueK
    tag_pools = [tags.split() for _, tags in DOMAINS[:trueK]]
    names = []
    for index, domain in enumerate(owner):
        pool = tag_pools[domain]
        term_number = index // trueK
        term = pool[term_number % len(pool)]
        variant = term_number // len(pool)
        if variant:
            context, facet = divmod(variant - 1, len(TAG_FACETS))
            term = f"{term} {TAG_FACETS[facet]}{TAG_CONTEXTS[context]}"
        names.append(term)
    feature_names = tuple(names)

    minimum = min(12, nSamples // trueK)
    weights = np.exp(-3.6 * imbalance * np.linspace(0.0, 1.0, trueK))
    expected = (nSamples - minimum * trueK) * weights / weights.sum()
    counts = expected.astype(int) + minimum
    remainder = nSamples - counts.sum()
    counts[np.argsort(-(expected % 1), kind="stable")[:remainder]] += 1
    labels = rng.permutation(np.repeat(np.arange(trueK), counts))

    prototypes = rng.uniform(0.015, 0.065, (trueK, dimension))
    on_domain = np.arange(trueK)[:, None] == owner
    prototypes[on_domain] = rng.uniform(0.65, 1.25, dimension)
    prototypes = unit_rows(prototypes)

    # Mixed profiles retain their dominant domain while borrowing another domain's features.
    mixed = rng.random(nSamples) < 0.14
    alternate = (labels[mixed] + rng.integers(1, trueK, mixed.sum())) % trueK
    signal = prototypes[labels].copy()
    signal[mixed] += rng.uniform(0.22, 0.72, (mixed.sum(), 1)) * prototypes[alternate]
    noise = rng.normal(0, 3.2 / (np.sqrt(dimension) * np.sqrt(concentration)), signal.shape)
    perturbed = np.maximum(0.0, signal + noise)
    too_sparse = np.count_nonzero(perturbed, axis=1) < 4
    perturbed[too_sparse] = signal[too_sparse]
    X = unit_rows(perturbed)
    samples = tuple(
        {
            "id": f"developer-{index + 1:04d}",
            "trueLabel": int(label),
            "trueDomain": DOMAINS[label][0],
            "topTags": top_tags(X[index], feature_names, 4),
        }
        for index, label in enumerate(labels)
    )
    return Dataset(X, samples, feature_names, True)


def _real_tags(row):
    tags = [item["tag"] for item in row.get("topInterests", []) if item.get("tag")]
    for field in ("topics", "languages"):
        weights = row.get(field, {})
        tags.extend(sorted(weights, key=lambda name: (-weights[name], name)))
    return list(dict.fromkeys(tags))[:4]


def _feature_names(artifact, dimension):
    names = [None] * dimension
    if artifact is not None:
        try:
            dictionary = json.loads(artifact.read_text(encoding="utf-8-sig"))["projection"]["dictionary"]
        except (OSError, ValueError, KeyError):
            return tuple(names)
        for namespace in ("language", "topic", "text"):
            for term, entry in dictionary.get(namespace, {}).items():
                index = entry["index"] if isinstance(entry, dict) else entry
                if 0 <= index < dimension:
                    names[index] = term
    return tuple(names)


@lru_cache(maxsize=2)
def _read_real(path, source_stamp, artifact, artifact_stamp):
    vectors, samples = [], []
    with path.open(encoding="utf-8-sig") as lines:
        for line in lines:
            row = json.loads(line)
            vector = row["vector"]
            if not vector["indices"]:
                continue
            dense = np.zeros(vector["dimension"], dtype=np.float64)
            dense[vector["indices"]] = vector["values"]
            if not np.any(dense):
                continue
            vectors.append(dense)
            samples.append({
                "id": row["subjectId"],
                "trueLabel": None,
                "trueDomain": None,
                "topTags": _real_tags(row),
            })
    if not vectors:
        raise ValueError("The Happy Git export contains no nonempty profiles.")
    X = unit_rows(np.stack(vectors))
    X.setflags(write=False)
    return Dataset(X, tuple(samples), _feature_names(artifact, X.shape[1]), False)


def happygit_real():
    path = next((candidate for candidate in BASELINES if candidate.is_file()), None)
    if path is None:
        raise FileNotFoundError("Happy Git baseline.jsonl was not found in either configured export directory.")
    artifact = ARTIFACT if ARTIFACT.is_file() else None
    return _read_real(path, path.stat().st_mtime_ns, artifact, artifact.stat().st_mtime_ns if artifact else None)
