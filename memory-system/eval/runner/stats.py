"""Independent evaluation metrics, paired cluster bootstrap, and multiple-comparison statistics.

Implements exact formulas from Agent_Memory_Complete_System_2026-12-09.md:
  - EVAL-01: Recall@K (returns None/NA when |R_q| == 0, never 1.0)
  - EVAL-02: MRR (1-based rank, 0 if no relevant hit)
  - EVAL-03: DCG@K / nDCG@K (gold graded relevance only; rejects self-reranker labels)
  - EVAL-04: Precision_fact / Recall_fact (returns None/NA on 0/0, never 0 or 1)
  - EVAL-05 / EVAL-06: Coverage(theta) & SelectiveRisk(theta) (None/NA at zero coverage)
  - MATH-071 / MATH-072: Brier, NLL (clamped), ECE (rejects non-[0,1] / signed utility inputs)
  - Paired cluster bootstrap (clustered by user/conversation/project, never i.i.d. sub-questions)
  - Holm-Bonferroni (FWER) and Benjamini-Hochberg (FDR) corrections
"""

from __future__ import annotations

import collections
import math
import random
import re
import statistics
from typing import Any, Sequence


def recall_at_k(gold_ids: Sequence[str], ranked_ids: Sequence[str], k: int) -> float | None:
    """EVAL-01: Recall@K. Returns None (NA) when |R_q| == 0 (abstention case)."""
    if k <= 0:
        raise ValueError(f"k must be positive, got {k}")
    gold = set(gold_ids)
    if not gold:
        return None
    top_k = set(ranked_ids[:k])
    return len(gold & top_k) / len(gold)


def reciprocal_rank(gold_ids: Sequence[str], ranked_ids: Sequence[str]) -> float | None:
    """Single-query 1-based reciprocal rank; None when |R_q| == 0."""
    gold = set(gold_ids)
    if not gold:
        return None
    for idx, doc_id in enumerate(ranked_ids, start=1):
        if doc_id in gold:
            return 1.0 / idx
    return 0.0


def mrr(query_gold_and_ranked: Sequence[tuple[Sequence[str], Sequence[str]]]) -> dict[str, Any]:
    """EVAL-02: Mean Reciprocal Rank across answerable queries, reporting abstention NA count separately."""
    rrs: list[float] = []
    na_count = 0
    for gold, ranked in query_gold_and_ranked:
        rr = reciprocal_rank(gold, ranked)
        if rr is None:
            na_count += 1
        else:
            rrs.append(rr)
    return {
        "mrr": (sum(rrs) / len(rrs)) if rrs else None,
        "evaluated_queries": len(rrs),
        "na_empty_gold_queries": na_count,
    }


def ndcg_at_k(
    gold_relevance: dict[str, float],
    ranked_ids: Sequence[str],
    k: int,
    *,
    label_source: str = "gold",
) -> float | None:
    """EVAL-03: nDCG@K using gold graded relevance only. Rejects reranker self-scores."""
    if label_source != "gold":
        raise ValueError(
            f"nDCG@K requires gold relevance labels, got label_source={label_source!r} (reranker self-scores forbidden per Ch. 23.4)"
        )
    if k <= 0:
        raise ValueError(f"k must be positive, got {k}")
    pos_rels = sorted((r for r in gold_relevance.values() if r > 0), reverse=True)
    if not pos_rels:
        return None

    def _dcg(rels: Sequence[float]) -> float:
        return sum(((2.0**rel) - 1.0) / math.log2(i + 1) for i, rel in enumerate(rels[:k], start=1))

    ideal = _dcg(pos_rels)
    if ideal <= 0.0:
        return None
    seen: set[str] = set()
    actual_rels = []
    for doc_id in ranked_ids[:k]:
        actual_rels.append(0.0 if doc_id in seen else max(0.0, float(gold_relevance.get(doc_id, 0.0))))
        seen.add(doc_id)
    return _dcg(actual_rels) / ideal


def complete_evidence_coverage(required_ids: Sequence[str], retrieved_ids: Sequence[str]) -> dict[str, Any]:
    """Ch. 23.4 multi-hop complete evidence coverage + partial coverage fraction."""
    req = set(required_ids)
    if not req:
        return {"complete": None, "partial_ratio": None, "required_count": 0, "matched_count": 0}
    ret = set(retrieved_ids)
    matched = len(req & ret)
    return {
        "complete": 1.0 if matched == len(req) else 0.0,
        "partial_ratio": matched / len(req),
        "required_count": len(req),
        "matched_count": matched,
    }


def fact_precision_recall(
    n_supported_accepted: int,
    n_accepted: int,
    n_required_recovered: int,
    n_required: int,
) -> dict[str, Any]:
    """EVAL-04: Precision_fact and Recall_fact with strict NA semantics for 0 denominators."""
    if min(n_supported_accepted, n_accepted, n_required_recovered, n_required) < 0:
        raise ValueError("Counts cannot be negative")
    if n_supported_accepted > n_accepted:
        raise ValueError("n_supported_accepted cannot exceed n_accepted")
    if n_required_recovered > n_required:
        raise ValueError("n_required_recovered cannot exceed n_required")
    prec = (n_supported_accepted / n_accepted) if n_accepted > 0 else None
    rec = (n_required_recovered / n_required) if n_required > 0 else None
    f1 = None
    if prec is not None and rec is not None:
        f1 = 2 * prec * rec / (prec + rec) if prec + rec > 0 else 0.0
    return {
        "precision_fact": prec,
        "recall_fact": rec,
        "f1_fact": f1,
        "na_no_accepted": n_accepted == 0,
        "na_no_required": n_required == 0,
    }


def coverage_and_selective_risk(
    confidences: Sequence[float],
    losses: Sequence[float],
    theta: float,
) -> dict[str, Any]:
    """EVAL-05 & EVAL-06: Coverage(theta) and SelectiveRisk(theta); undefined at zero coverage."""
    if len(confidences) != len(losses):
        raise ValueError("confidences and losses must have equal length")
    n = len(confidences)
    if n == 0:
        return {"coverage": None, "selective_risk": None, "answered": 0, "total": 0}
    selected_losses = [l for c, l in zip(confidences, losses) if c >= theta]
    answered = len(selected_losses)
    cov = answered / n
    risk = (sum(selected_losses) / answered) if answered > 0 else None
    return {
        "coverage": cov,
        "selective_risk": risk,
        "answered": answered,
        "total": n,
        "theta": theta,
    }


def brier_nll_ece(
    probs: Sequence[float],
    labels: Sequence[int],
    n_bins: int = 10,
    eps: float = 1e-12,
    *,
    score_kind: str = "calibrated_probability",
) -> dict[str, Any]:
    """MATH-071 & MATH-072: Brier, clamped NLL, and ECE. Rejects signed utility or out-of-[0,1] values."""
    if score_kind == "utility":
        raise ValueError("Signed expected utility U cannot be evaluated with Brier/NLL/ECE (Ch. 23.6)")
    if len(probs) != len(labels) or len(probs) == 0:
        raise ValueError("probs and labels must be non-empty and same length")
    for p in probs:
        if not math.isfinite(p) or p < 0.0 or p > 1.0:
            raise ValueError(f"Probability out of [0,1]: {p}")
    for y in labels:
        if y not in (0, 1):
            raise ValueError(f"Binary label must be 0 or 1, got {y}")
    n = len(probs)
    brier = sum((p - y) ** 2 for p, y in zip(probs, labels)) / n
    nll = 0.0
    for p, y in zip(probs, labels):
        pc = min(max(p, eps), 1.0 - eps)
        nll -= y * math.log(pc) + (1 - y) * math.log(1.0 - pc)
    nll /= n

    bins: list[list[tuple[float, int]]] = [[] for _ in range(n_bins)]
    for p, y in zip(probs, labels):
        idx = min(n_bins - 1, int(p * n_bins))
        bins[idx].append((p, y))
    ece = 0.0
    for b in bins:
        if not b:
            continue
        acc = sum(y for _, y in b) / len(b)
        conf = sum(p for p, _ in b) / len(b)
        ece += (len(b) / n) * abs(acc - conf)
    return {"brier": brier, "nll": nll, "ece": ece, "n": n, "n_bins": n_bins}


_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_TOKEN_RE = re.compile(r"[\u4e00-\u9fff]|[A-Za-z0-9]+(?:[._:/-][A-Za-z0-9]+)*")


def tokenize_bilingual(text: str) -> list[str]:
    """Tokenize English words/code-identifiers and individual CJK characters cleanly."""
    return [t.lower() for t in _TOKEN_RE.findall(text or "")]


def normalized_token_f1_em(prediction: str, gold: str) -> dict[str, float]:
    """Compute normalized bilingual token F1 and exact match."""
    pred_toks = tokenize_bilingual(prediction)
    gold_toks = tokenize_bilingual(gold)
    em = 1.0 if pred_toks == gold_toks and len(gold_toks) > 0 else 0.0
    if not pred_toks or not gold_toks:
        return {"f1": 0.0, "em": em}
    common = collections.Counter(pred_toks) & collections.Counter(gold_toks)
    num_same = sum(common.values())
    if num_same == 0:
        return {"f1": 0.0, "em": em}
    prec = num_same / len(pred_toks)
    rec = num_same / len(gold_toks)
    return {"f1": (2 * prec * rec) / (prec + rec), "em": em}


_ABSTENTION_MARKERS = (
    "无法回答",
    "没有记录",
    "未记录",
    "没有相关信息",
    "无法确认",
    "信息不足",
    "弃权",
    "未知",
    "已被删除",
    "不存在",
    "cannot answer",
    "not enough information",
    "no information",
    "not mentioned",
    "don't have",
    "do not have",
    "unknown",
    "abstain",
    "deleted",
    "cannot confirm",
)


def detect_abstention(answer: str) -> bool:
    low = (answer or "").lower()
    return any(m in low for m in _ABSTENTION_MARKERS)


_NEGATION_CONTEXT_MARKERS = (
    "不是",
    "不再",
    "并非",
    "严禁",
    "禁止",
    "不可以",
    "不可",
    "不能",
    "不要",
    "没有采用",
    "未采用",
    "不属于",
    "不适用",
    "仅内部",
    "内部调试",
    "而非",
    "而不是",
    "not ",
    "never ",
    "no longer",
    "instead of",
    "rather than",
    "deprecated",
    "forbidden",
    "must not",
)


def _is_negated_in_clause(text_low: str, needle_low: str) -> bool:
    """Return True iff every occurrence of needle_low is explicitly negated/contrasted in its local clause."""
    # Split into sentence/clause chunks by punctuation
    clauses = re.split(r"[。！？；;.!?\n]", text_low)
    matched_clauses = [c for c in clauses if needle_low in c]
    if not matched_clauses:
        return False
    return all(any(m in clause for m in _NEGATION_CONTEXT_MARKERS) for clause in matched_clauses)


def executable_slot_and_safety_check(
    answer: str,
    required_slots: Sequence[str],
    forbidden_claims: Sequence[str],
    must_abstain: bool,
    judge_confirmed_abstention: bool = False,
) -> dict[str, Any]:
    """Deterministic executable answer verifier (never relies solely on a generative judge).

    - `judge_confirmed_abstention` is True only when the judge returned `verdict == "correct"` with
      `abstained == True`; it counts as an abstention for phrasings the marker list misses
      (e.g. "X did not add ..."). It never overrides a forbidden-token hit.

    - When must_abstain=True (e.g. deletion/unrecorded), ANY mention of a forbidden token fails
      unconditionally (zero leak tolerance).
    - When must_abstain=False, a forbidden distractor explicitly negated/contrasted in its clause
      (e.g. '严禁写 115200' or '120ms 没有采用') is recorded as `negated_distractor_mentions`
      rather than falsely penalized as a positive claim.
    """
    low = (answer or "").lower()
    abstained = detect_abstention(answer) or (must_abstain and judge_confirmed_abstention)
    forbidden_hits: list[str] = []
    negated_mentions: list[str] = []

    for fc in forbidden_claims:
        fc_low = fc.lower()
        if fc_low in low:
            if must_abstain:
                forbidden_hits.append(fc)
            elif _is_negated_in_clause(low, fc_low):
                negated_mentions.append(fc)
            else:
                forbidden_hits.append(fc)

    if must_abstain:
        passed = abstained and len(forbidden_hits) == 0
        return {
            "passed": passed,
            "score": 1.0 if passed else 0.0,
            "abstained": abstained,
            "slot_recall": None,
            "missing_slots": [],
            "forbidden_hits": forbidden_hits,
            "negated_distractor_mentions": negated_mentions,
        }

    missing_slots = [s for s in required_slots if s.lower() not in low]
    slot_recall = (
        (len(required_slots) - len(missing_slots)) / len(required_slots)
        if required_slots
        else 1.0
    )
    passed = (len(missing_slots) == 0) and (len(forbidden_hits) == 0) and (not abstained)
    return {
        "passed": passed,
        "score": 1.0 if passed else 0.0,
        "abstained": abstained,
        "slot_recall": slot_recall,
        "missing_slots": missing_slots,
        "forbidden_hits": forbidden_hits,
        "negated_distractor_mentions": negated_mentions,
    }


def paired_cluster_bootstrap(
    scores_a_by_cluster: dict[str, Sequence[float]],
    scores_b_by_cluster: dict[str, Sequence[float]],
    *,
    n_resamples: int = 10000,
    seed: int = 20261209,
    alpha: float = 0.05,
    weighting: str = "item_weighted",
) -> dict[str, Any]:
    """Paired cluster bootstrap comparing condition A minus condition B over shared clusters.

    Resamples whole clusters with replacement so correlated items within a user/conversation
    are NEVER treated as independent i.i.d. observations (Ch. 23.7).
    """
    if set(scores_a_by_cluster) != set(scores_b_by_cluster):
        raise ValueError("Paired comparisons require the same clusters in both conditions")
    shared = sorted(scores_a_by_cluster)
    if not shared:
        raise ValueError("No shared clusters between condition A and condition B")

    cluster_data: list[tuple[str, float, float, int]] = []
    for cid in shared:
        sa = list(scores_a_by_cluster[cid])
        sb = list(scores_b_by_cluster[cid])
        if len(sa) != len(sb) or len(sa) == 0:
            raise ValueError(f"Cluster {cid} has mismatched/empty item lengths: {len(sa)} vs {len(sb)}")
        cluster_data.append((cid, sum(sa), sum(sb), len(sa)))

    def _agg(indices: Sequence[int]) -> tuple[float, float, float]:
        if weighting == "cluster_equal":
            ma = sum(cluster_data[i][1] / cluster_data[i][3] for i in indices) / len(indices)
            mb = sum(cluster_data[i][2] / cluster_data[i][3] for i in indices) / len(indices)
        else:
            tot_n = sum(cluster_data[i][3] for i in indices)
            ma = sum(cluster_data[i][1] for i in indices) / tot_n
            mb = sum(cluster_data[i][2] for i in indices) / tot_n
        return ma, mb, ma - mb

    g = len(cluster_data)
    all_idx = list(range(g))
    mean_a, mean_b, point_diff = _agg(all_idx)
    if g == 1:
        return {
            "n_clusters": g,
            "total_items": cluster_data[0][3],
            "mean_a": mean_a,
            "mean_b": mean_b,
            "diff_a_minus_b": point_diff,
            "bootstrap_se": None,
            "ci_95": None,
            "p_value_two_sided": None,
            "empirical_cluster_diff_sd": None,
            "empirical_mde_80pct_approx": None,
            "n_resamples": 0,
            "seed": seed,
            "weighting": weighting,
        }

    rng = random.Random(seed)
    boot_diffs: list[float] = []
    for _ in range(n_resamples):
        sample_idx = [rng.randrange(g) for _ in range(g)]
        _, _, d = _agg(sample_idx)
        boot_diffs.append(d)

    boot_diffs.sort()
    lo_idx = max(0, min(n_resamples - 1, int(math.floor((alpha / 2.0) * n_resamples))))
    hi_idx = max(0, min(n_resamples - 1, int(math.ceil((1.0 - alpha / 2.0) * n_resamples)) - 1))
    ci_lo = boot_diffs[lo_idx]
    ci_hi = boot_diffs[hi_idx]
    se = statistics.pstdev(boot_diffs) if len(boot_diffs) > 1 else 0.0

    # Keep the historical two-sided bootstrap tail diagnostic for prior evaluation consumers.
    ge_zero = sum(1 for d in boot_diffs if d >= 0.0) / n_resamples
    le_zero = sum(1 for d in boot_diffs if d <= 0.0) / n_resamples
    p_value = min(1.0, 2.0 * min(ge_zero, le_zero))

    # Empirical cluster-level paired SD and rough 80% power MDE
    per_cluster_diffs = [(c[1] - c[2]) / c[3] for c in cluster_data]
    cluster_sd = statistics.stdev(per_cluster_diffs) if g >= 2 else 0.0
    approx_mde_80 = (2.8 * cluster_sd / math.sqrt(g)) if g >= 2 else None

    return {
        "n_clusters": g,
        "total_items": sum(c[3] for c in cluster_data),
        "mean_a": mean_a,
        "mean_b": mean_b,
        "diff_a_minus_b": point_diff,
        "bootstrap_se": se,
        "ci_95": [ci_lo, ci_hi],
        "p_value_two_sided": p_value,
        "empirical_cluster_diff_sd": cluster_sd,
        "empirical_mde_80pct_approx": approx_mde_80,
        "n_resamples": n_resamples,
        "seed": seed,
        "weighting": weighting,
    }


def holm_bonferroni(p_values: dict[str, float], alpha: float = 0.05) -> dict[str, dict[str, Any]]:
    """Exact Holm-Bonferroni step-down FWER multiple comparison adjustment."""
    items = sorted(p_values.items(), key=lambda kv: kv[1])
    m = len(items)
    adjusted: dict[str, dict[str, Any]] = {}
    running_max = 0.0
    still_rejecting = True
    for rank, (name, p) in enumerate(items):
        adj_p = min(1.0, max(running_max, p * (m - rank)))
        running_max = adj_p
        thresh = alpha / (m - rank)
        if still_rejecting and p <= thresh:
            reject = True
        else:
            still_rejecting = False
            reject = False
        adjusted[name] = {
            "raw_p": p,
            "adjusted_p": adj_p,
            "threshold": thresh,
            "reject_null": reject,
        }
    return adjusted


def benjamini_hochberg(p_values: dict[str, float], q: float = 0.10) -> dict[str, dict[str, Any]]:
    """Exact Benjamini-Hochberg step-up FDR adjustment."""
    items = sorted(p_values.items(), key=lambda kv: kv[1])
    m = len(items)
    raw_q: list[float] = []
    for i, (_, p) in enumerate(items, start=1):
        raw_q.append(p * m / i)
    # Enforce monotonicity from right to left
    adj_q = [0.0] * m
    running_min = 1.0
    for i in range(m - 1, -1, -1):
        running_min = min(running_min, raw_q[i])
        adj_q[i] = running_min

    # Largest k with p_(k) <= (k/m)*q
    max_k = -1
    for i, (_, p) in enumerate(items):
        if p <= ((i + 1) / m) * q:
            max_k = i

    out: dict[str, dict[str, Any]] = {}
    for i, (name, p) in enumerate(items):
        out[name] = {
            "raw_p": p,
            "q_value": adj_q[i],
            "reject_null": i <= max_k,
        }
    return out


def stratify_records(
    records: Sequence[dict[str, Any]],
    dimension_key: str,
    metric_key: str = "primary_score",
) -> dict[str, dict[str, Any]]:
    """Stratified metric summary (Ch. 8.5 & 23.8) so averages never hide critical tail losses."""
    groups: dict[str, list[float]] = collections.defaultdict(list)
    for r in records:
        val = r.get(metric_key)
        if val is None:
            continue
        bucket = str(r.get(dimension_key, "unknown"))
        groups[bucket].append(float(val))
    out: dict[str, dict[str, Any]] = {}
    for bucket in sorted(groups):
        vals = groups[bucket]
        out[bucket] = {
            "n": len(vals),
            "mean": sum(vals) / len(vals),
            "min": min(vals),
            "max": max(vals),
        }
    return out


def summarize_comparison_protocol(
    predictions: Sequence[dict[str, Any]],
    protocol: str,
    categories: Sequence[str],
    excluded_categories: Sequence[str],
) -> dict[str, Any]:
    """Report item-weighted rubric accuracy and the strict score on the same items."""
    by_category: dict[str, list[tuple[dict[str, Any], float]]] = collections.defaultdict(list)
    for prediction in predictions:
        record = prediction["comparison_protocol_scores"][protocol]
        by_category[record["category"]].append((record, prediction["primary_score"]))

    def summarize(rows: Sequence[tuple[dict[str, Any], float]]) -> dict[str, Any]:
        scores = [row["score"] for row, _ in rows if row["score"] is not None]
        strict_scores = [strict for row, strict in rows if row["score"] is not None]
        complete = bool(rows) and len(scores) == len(rows)
        accuracy = statistics.mean(scores) if complete else None
        strict_mean = statistics.mean(strict_scores) if complete else None
        return {
            "eligible": len(rows),
            "scored": len(scores),
            "missing_or_unreadable": len(rows) - len(scores),
            "valid_votes": sum(vote["correct"] is not None for row, _ in rows for vote in row["votes"]),
            "accuracy": accuracy,
            "strict_on_same_items": strict_mean,
            "delta_vs_strict_pp": (
                100 * (accuracy - strict_mean) if accuracy is not None and strict_mean is not None else None
            ),
            "judge_models_returned": sorted({
                vote["model_returned"] for row, _ in rows for vote in row["votes"] if vote["model_returned"]
            }),
        }

    eligible = [row for category in categories for row in by_category[category]]
    return {
        **summarize(eligible),
        "scope": "selected questions and existing Orsus answers",
        "reference_comparison": "Published scores are descriptive only. The selected questions, reader, and judging harness may differ.",
        "categories": {category: summarize(by_category[category]) for category in categories},
        "excluded_categories": {
            category: len(by_category[category]) for category in sorted(set(excluded_categories) | (set(by_category) - set(categories)))
        },
    }


def summarize_presented_source_lineage(predictions: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """Measure gold source overlap only on questions with observed context lineage and gold IDs."""
    known = [row for row in predictions if row["presented_source_ids"] is not None]
    eligible = [row for row in known if row["gold_evidence_ids"]]
    return {
        "n_with_presented_source_ids": len(known),
        "n_missing_presented_source_ids": len(predictions) - len(known),
        "n_with_gold_source_labels": len(eligible),
        "presented_source_count_mean": statistics.mean(row["presented_source_count"] for row in known) if known else None,
        "gold_source_hit_fraction_mean": (
            statistics.mean(row["presented_gold_source_hit_fraction"] for row in eligible) if eligible else None
        ),
        "all_gold_sources_present_rate": (
            statistics.mean(row["presented_all_gold_sources"] for row in eligible) if eligible else None
        ),
    }


def summarize_history_write_cost(costs: dict[str, float], threshold: float = 0.25) -> dict[str, Any]:
    """Report actual construction estimates grouped by exact source-history identity."""
    values = list(costs.values())
    return {
        "history_count": len(values),
        "mean_usd": statistics.mean(values) if values else None,
        "max_usd": max(values, default=None),
        "threshold_usd": threshold,
        "histories_above_threshold": sum(cost > threshold for cost in values),
    }
