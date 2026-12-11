"""Clustering metrics and a shared projection for points and cluster centers."""

from statistics import fmean, pstdev

import numpy as np
from scipy.sparse import issparse
from sklearn.decomposition import PCA
from sklearn.metrics import adjusted_rand_score, normalized_mutual_info_score, silhouette_score
from sklearn.metrics.pairwise import cosine_distances

from .datasets import unit_rows


def reduction_ratio(computed, reference):
    return float(1.0 - computed / reference) if reference else 0.0


def evaluate(result, distances, true_labels):
    final = result.final
    sizes = final.cluster_sizes
    active = sizes[sizes > 0]
    k = len(sizes)
    fractions = active / sizes.sum()
    entropy = -np.sum(fractions * np.log(fractions)) / np.log(k) if k > 1 else 1.0
    silhouette = 0.0
    if 2 <= len(active) < len(final.assignments):
        silhouette = silhouette_score(distances, final.assignments, metric="precomputed")
    naive_shuffle_records = final.number * len(final.assignments)
    return {
        "meanCosine": final.mean_cosine,
        "cosineSilhouette": float(silhouette),
        "ari": float(adjusted_rand_score(true_labels, final.assignments)) if true_labels is not None else None,
        "nmi": float(normalized_mutual_info_score(true_labels, final.assignments)) if true_labels is not None else None,
        "balanceEntropy": float(np.clip(entropy, 0.0, 1.0)),
        "emptyClusters": k - len(active),
        "activeClusters": len(active),
        "iterations": final.number,
        "converged": result.converged,
        "runtimeMs": result.runtime_ms,
        "dotProductsComputed": result.dot_products,
        "dotProductsNaive": result.naive_dot_products,
        "pruningRatio": reduction_ratio(result.dot_products, result.naive_dot_products),
        "shuffleRecords": result.shuffle_records,
        "shuffleRecordsNaive": naive_shuffle_records,
        "shuffleRecordReductionRatio": reduction_ratio(result.shuffle_records, naive_shuffle_records),
        "shuffleBytesEst": result.shuffle_bytes,
        "shuffleReductionRatio": reduction_ratio(result.shuffle_bytes, result.naive_shuffle_bytes),
    }


def stability_summary(metrics):
    summary = {}
    for key in ("meanCosine", "cosineSilhouette", "ari", "nmi"):
        values = [trial[key] for trial in metrics]
        summary[key] = None if values[0] is None else {
            "mean": fmean(values), "std": pstdev(values), "min": min(values), "max": max(values),
        }
    empty = [trial["emptyClusters"] for trial in metrics]
    summary["emptyClusters"] = {"mean": fmean(empty), "total": sum(empty)}
    for key in ("pruningRatio", "shuffleRecordReductionRatio"):
        summary[key] = {"mean": fmean(trial[key] for trial in metrics)}
    return summary


class Projection:
    def __init__(self, X):
        X = np.asarray(X.toarray() if issparse(X) else X, dtype=np.float64)
        self.basis = np.zeros((3, X.shape[1]))
        if np.any(X != X[0]):
            components = min(3, X.shape[0] - 1, X.shape[1])
            # PCA fits the directions after subtracting the dataset mean.
            pca = PCA(n_components=components, svd_solver="randomized", random_state=42).fit(X)
            self.mean = pca.mean_
            self.basis[:components] = pca.components_
            explained = pca.explained_variance_ratio_
        else:
            self.mean = X[0].copy()
            explained = np.zeros(3)
        self.explained_variance_2d = float(np.clip(explained[:2].sum(), 0.0, 1.0))
        self.explained_variance_3d = float(np.clip(explained.sum(), 0.0, 1.0))
        raw = self._transform(X)
        self.minimum = raw[:, :2].min(axis=0)
        self.span = np.ptp(raw[:, :2], axis=0)
        self.points2d, self.points3d = self._coordinates(raw)

    def _transform(self, vectors):
        if issparse(vectors):
            vectors = vectors.toarray()
        return (vectors - self.mean) @ self.basis.T

    def _coordinates(self, raw):
        scaled = np.divide(
            2.0 * (raw[:, :2] - self.minimum), self.span,
            out=np.ones_like(raw[:, :2]), where=self.span > 0,
        ) - 1.0
        sphere = unit_rows(raw)
        sphere[~np.any(sphere, axis=1), 0] = 1.0
        return np.clip(scaled, -1.0, 1.0), sphere

    def project(self, vectors):
        return self._coordinates(self._transform(vectors))


def silhouette_distances(X):
    # One cosine distance matrix can serve every clustering in the request.
    return cosine_distances(X)
