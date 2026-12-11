"""Spherical Lloyd iterations with optional Elkan pruning and local aggregation."""

import hashlib
from dataclasses import dataclass
from time import perf_counter

import numpy as np
from scipy.spatial.distance import cdist

from .datasets import DEFAULT_SEED


BASELINE_ID = "spherical-kmeans-mr-1"
OPTIMIZED_ID = "optimized-skmeans"
OPTIMIZATIONS = dict.fromkeys(("kmeansPlusPlus", "reseedEmpty", "elkanPruning", "combinerAggregation"), True)
BASELINE_OPTIONS = dict.fromkeys(OPTIMIZATIONS, False)


@dataclass
class Iteration:
    number: int
    centers: np.ndarray
    assignments: np.ndarray
    cluster_sizes: np.ndarray
    cluster_score_sums: np.ndarray
    max_cosine_change: float
    dot_products: int
    shuffle_records: int
    shuffle_bytes: int

    @property
    def mean_cosine(self):
        return float(self.cluster_score_sums.sum() / len(self.assignments))


@dataclass
class Result:
    final: Iteration
    history: list[Iteration]
    converged: bool
    runtime_ms: float
    dot_products: int
    naive_dot_products: int
    shuffle_records: int
    shuffle_bytes: int
    naive_shuffle_bytes: int


def _dot_rows(X, center):
    # Both assignment paths use the same summation kernel and compare raw scores.
    return np.einsum("ij,j->i", X, center)


def _all_scores(X, centers):
    return np.column_stack([_dot_rows(X, center) for center in centers])


def _seed(X, sample_ids, k, seed, plus_plus):
    if not plus_plus:
        def priority(index):
            sample_id = sample_ids[index]
            return hashlib.sha256(f"{seed}\n{sample_id}".encode("utf-8")).digest(), sample_id

        centers = X[sorted(range(len(X)), key=priority)[:k]]
        return centers, _all_scores(X, centers)

    rng = np.random.default_rng(seed % (1 << 64))
    index = rng.integers(len(X))
    indices = [index]
    closest = _dot_rows(X, X[index])
    columns = [closest]
    chosen = np.zeros(len(X), dtype=bool)
    chosen[index] = True
    local_trials = 2 + int(np.log(k))
    for _ in range(1, k):
        weights = np.maximum(0.0, 2.0 - 2.0 * closest)
        weights[chosen] = 0.0
        total = weights.sum()
        if total:
            candidates = rng.choice(len(X), size=local_trials, p=weights / total)
        else:
            candidates = [rng.choice(np.flatnonzero(~chosen))]

        best_objective = -np.inf
        for candidate in dict.fromkeys(candidates):
            candidate_scores = _dot_rows(X, X[candidate])
            candidate_closest = np.maximum(closest, candidate_scores)
            objective = candidate_closest.sum()
            if objective > best_objective:
                best_objective = objective
                index, scores, updated_closest = candidate, candidate_scores, candidate_closest
        indices.append(index)
        columns.append(scores)
        chosen[index] = True
        closest = updated_closest
    # Reuse the winning columns for the visualization snapshot and the first mapper pass.
    return X[indices], np.column_stack(columns)


class _Elkan:
    def __init__(self, centers, scores):
        self.centers = centers
        self.rows = np.arange(len(scores))
        self.labels = scores.argmax(axis=1)
        self.scores = scores[self.rows, self.labels]
        self.r = np.zeros(len(scores), dtype=bool)
        # Allow for normalization and dot-product roundoff, including near zero distance.
        self.margin = 8 * np.finfo(np.float64).eps * centers.shape[1]
        self.u = self._distance_bound(self.scores, 1)
        self.l = self._distance_bound(scores, -1)
        self.dot_products = 0

    def _distance_bound(self, scores, direction):
        squared = 2.0 - 2.0 * scores + direction * 2.0 * self.margin
        return np.sqrt(np.maximum(0.0, squared))

    def exact_scores(self, X, rows):
        rows = rows[self.r[rows]]
        for label in np.unique(self.labels[rows]):
            assigned = rows[self.labels[rows] == label]
            values = _dot_rows(X[assigned], self.centers[label])
            self.scores[assigned] = values
            self.u[assigned] = self._distance_bound(values, 1)
            self.l[assigned, label] = self._distance_bound(values, -1)
        self.r[rows] = False
        self.dot_products += len(rows)
        return self.scores

    def assign(self, X, centers):
        moved = np.any(centers != self.centers, axis=1)
        movement = np.linalg.norm(centers - self.centers, axis=1) + self.margin * moved
        self.u += movement[self.labels]
        self.l = np.maximum(0.0, self.l - movement)
        self.r |= moved[self.labels]
        self.centers = centers
        self.dot_products = 0

        c_dist = cdist(centers, centers)
        half_dist = 0.5 * np.maximum(0.0, c_dist - self.margin)
        np.fill_diagonal(half_dist, np.inf)
        s = half_dist.min(axis=1)
        previous_labels = self.labels.copy()
        for candidate, center in enumerate(centers):
            # Once the starting assignment loses, it cannot beat a later winner.
            possible = (
                (self.labels != candidate)
                & (previous_labels != candidate)
                & (self.u >= s[self.labels])
                & (self.u >= self.l[:, candidate])
                & (self.u >= half_dist[self.labels, candidate])
            )
            rows = self.rows[possible]
            self.exact_scores(X, rows)
            rows = rows[
                (self.u[rows] >= self.l[rows, candidate])
                & (self.u[rows] >= half_dist[self.labels[rows], candidate])
            ]
            if not len(rows):
                continue
            scores = _dot_rows(X[rows], center)
            self.dot_products += len(rows)
            self.l[rows, candidate] = self._distance_bound(scores, -1)
            wins = (scores > self.scores[rows]) | ((scores == self.scores[rows]) & (candidate < self.labels[rows]))
            rows, scores = rows[wins], scores[wins]
            self.labels[rows] = candidate
            self.scores[rows] = scores
            self.u[rows] = self._distance_bound(scores, 1)
        return self.labels


def _repair_empty(X, labels, counts, centers, scores):
    labels, counts = labels.copy(), counts.copy()
    occupied = list(centers[counts > 0])
    farthest_first = np.argsort(scores, kind="stable")
    for empty in np.flatnonzero(counts == 0):
        eligible = farthest_first[counts[labels[farthest_first]] > 1]
        # Duplicate directions can make a distinct replacement impossible.
        point = next(
            (row for row in eligible if not any(np.array_equal(X[row], center) for center in occupied)),
            eligible[0],
        )
        counts[labels[point]] -= 1
        labels[point] = empty
        counts[empty] = 1
        occupied.append(X[point])
    return labels, counts


def _payload_bytes(records, nonzero_values):
    return 128 * records + 16 * nonzero_values


def _aggregate(X, labels, k, partitions, input_shuffle_bytes):
    sums = np.zeros((k, X.shape[1]), dtype=np.float64)
    if partitions is None:
        np.add.at(sums, labels, X)
        return sums, len(X), input_shuffle_bytes

    records = nonzero_values = 0
    local = np.zeros_like(sums)
    for points, assigned in zip(np.array_split(X, partitions), np.array_split(labels, partitions)):
        local.fill(0)
        np.add.at(local, assigned, points)
        members = np.bincount(assigned, minlength=k)
        active = members > 0
        sums[active] += local[active]
        records += int(np.count_nonzero(active))
        nonzero_values += int(np.count_nonzero(local[active]))
    return sums, records, _payload_bytes(records, nonzero_values)


def run_kmeans(
    X, sample_ids, k, *, seed=DEFAULT_SEED, max_iterations=20, tolerance=1e-5,
    partitions=8, optimizations=None, keep_history=True,
):
    """Record mapper labels and reducer centers for each update.

    Dot counters cover Lloyd assignment passes. Seed candidate trials are included in runtime.
    """
    started = perf_counter()
    options = {**BASELINE_OPTIONS, **(optimizations or {})}
    n = len(X)
    rows = np.arange(n)
    centers, score_matrix = _seed(X, sample_ids, k, seed, options["kmeansPlusPlus"])
    labels = score_matrix.argmax(axis=1)
    frame = Iteration(
        0, centers, labels, np.bincount(labels, minlength=k),
        np.bincount(labels, weights=score_matrix[rows, labels], minlength=k), 0.0, 0, 0, 0,
    )
    history = [frame] if keep_history else []
    elkan = None
    total_dots = 0
    total_records = total_bytes = 0
    input_shuffle_bytes = _payload_bytes(n, int(np.count_nonzero(X)))
    combiner_partitions = partitions if options["combinerAggregation"] else None
    converged = False

    for number in range(1, max_iterations + 1):
        if number == 1:
            if options["elkanPruning"]:
                elkan = _Elkan(centers, score_matrix)
        elif elkan is not None:
            labels = elkan.assign(X, centers)
        else:
            score_matrix = _all_scores(X, centers)
            labels = score_matrix.argmax(axis=1)
        counts = np.bincount(labels, minlength=k)
        if options["reseedEmpty"] and np.any(counts == 0):
            scores = elkan.exact_scores(X, rows) if elkan is not None else score_matrix[rows, labels]
            labels, counts = _repair_empty(X, labels, counts, centers, scores)
        dots = elkan.dot_products if number > 1 and elkan is not None else n * k

        sums, records, payload = _aggregate(X, labels, k, combiner_partitions, input_shuffle_bytes)
        norms = np.linalg.norm(sums, axis=1)
        updated = np.divide(sums, norms[:, None], out=centers.copy(), where=norms[:, None] > 0)
        change = 1.0 - np.einsum("ij,ij->i", centers, updated)
        change[np.all(updated == centers, axis=1)] = 0.0
        max_change = max(0.0, float(change.max()))
        centers = updated

        # For a unit-normalized cluster sum, the sum of member cosines is its norm.
        frame = Iteration(number, centers, labels.copy(), counts, norms, max_change, dots, records, payload)
        if keep_history:
            history.append(frame)
        total_dots += dots
        total_records += records
        total_bytes += payload
        if max_change <= tolerance:
            converged = True
            break

    return Result(
        frame, history, converged, (perf_counter() - started) * 1000, total_dots,
        frame.number * n * k, total_records, total_bytes, frame.number * input_shuffle_bytes,
    )
