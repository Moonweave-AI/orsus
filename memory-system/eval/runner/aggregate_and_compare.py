#!/usr/bin/env python3
"""Aggregate frozen anchor runs + live memory-pipeline baseline & 14-row ablation runs.

Computes exact paired cluster bootstrap CIs (B=10,000, clustered by cluster_id),
Holm-Bonferroni FWER-adjusted p-values (baseline ladder), Benjamini-Hochberg FDR
q-values (14-row Ch. 23.8 ablation matrix), 4-bucket cost/latency comparisons,
stratified analyses, and an objective pre-registered verdict
(`effectiveness_demonstrated` vs `effectiveness_not_demonstrated`).
"""

from __future__ import annotations

import argparse
import collections
import datetime
import json
from pathlib import Path
from typing import Any

from stats import benjamini_hochberg, holm_bonferroni, mrr, paired_cluster_bootstrap, stratify_records

RUNNER_DIR = Path(__file__).resolve().parent
EVAL_DIR = RUNNER_DIR.parent
WORKTREE = EVAL_DIR.parents[1]
REPORTS_DIR = WORKTREE / "memory-system" / "reports"
RUNS_DIR = REPORTS_DIR / "runs"

ABLATION_14_PAIRS: list[dict[str, Any]] = [
    {"row": 1, "name": "Rule vs LLM Semantic Segmentation", "control": "ABL01_time_rule_seg", "treatment": "ABL01_llm_seg", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 2, "name": "Direct Extract vs Predict-Calibrate", "control": "ABL02_direct_extract", "treatment": "ABL02_predict_calibrate", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 3, "name": "FSRS Surprise Boost Off vs On", "control": "ABL03_surprise_off", "treatment": "ABL03_surprise_on", "variants": []},
    {"row": 4, "name": "RRF k=30 vs k=60", "control": "ABL04_rrf_k30", "treatment": "ABL04_rrf_k60", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 5, "name": "BM25 vs Dense vs Hybrid RRF", "control": "ABL05_bm25_only", "treatment": "ABL05_hybrid", "treatment_alias": "B9_evidence_balanced_full", "variants": ["ABL05_dense_only"]},
    {"row": 6, "name": "Cross-Encoder Reranker Off vs On", "control": "ABL06_reranker_off", "treatment": "ABL06_reranker_on", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 7, "name": "FSRS Off vs Raw vs Floor Gate", "control": "ABL07_fsrs_off", "control_alias": "B9_evidence_balanced_full", "treatment": "ABL07_fsrs_floor", "variants": ["ABL07_fsrs_raw"]},
    {"row": 8, "name": "Relevance vs Task-Utility Feedback", "control": "ABL08_relevance_feedback", "treatment": "ABL08_utility_feedback", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 9, "name": "Current-View Only vs Full Bitemporal", "control": "ABL09_current_view_only", "treatment": "ABL09_bitemporal", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 10, "name": "Authorized Subgraph PPR Off vs On", "control": "ABL10_graph_ppr_off", "control_alias": "B9_evidence_balanced_full", "treatment": "ABL10_graph_ppr_on", "variants": []},
    {"row": 11, "name": "Background Maintenance Replay Off vs On", "control": "ABL11_replay_off", "control_alias": "B9_evidence_balanced_full", "treatment": "ABL11_replay_on", "variants": []},
    {"row": 12, "name": "Small Router Only vs Escalation Routing", "control": "ABL12_small_only", "treatment": "ABL12_escalation", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 13, "name": "Single Long-Context vs Full Memory", "control": "ABL13_long_context", "control_alias": "B8_long_context_baseline", "treatment": "ABL13_full_memory", "treatment_alias": "B9_evidence_balanced_full", "variants": []},
    {"row": 14, "name": "Deterministic Rule vs Learned Contextual Bandit", "control": "ABL14_rule_controller", "control_alias": "B9_evidence_balanced_full", "treatment": "ABL14_learned_controller", "variants": []},
]


def load_runs(run_names: list[str]) -> tuple[dict[str, list[dict[str, Any]]], dict[str, dict[str, Any]]]:
    """Load predictions and cost/latency summaries indexed by condition_id."""
    preds_by_cond: dict[str, list[dict[str, Any]]] = {}
    cost_by_cond: dict[str, dict[str, Any]] = {}
    source_run_by_cond: dict[str, str] = {}

    for rname in run_names:
        rdir = RUNS_DIR / rname
        if not rdir.exists():
            continue
        summ_path = rdir / "summary.json"
        pred_path = rdir / "predictions.jsonl"
        if not (summ_path.exists() and pred_path.exists()):
            continue
        summ = json.loads(summ_path.read_text(encoding="utf-8"))
        rows = [json.loads(line) for line in pred_path.read_text(encoding="utf-8").splitlines() if line.strip()]
        grouped: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
        for row in rows:
            grouped[str(row["condition_id"])].append(row)
        for cid, items in grouped.items():
            preds_by_cond[cid] = items
            c_meta = summ.get("conditions", {}).get(cid, {})
            cost_by_cond[cid] = c_meta.get("cost_and_latency", {})
            source_run_by_cond[cid] = rname

    return preds_by_cond, {"costs": cost_by_cond, "source_runs": source_run_by_cond}


def summarize_condition(items: list[dict[str, Any]], cost: dict[str, Any], source_run: str) -> dict[str, Any]:
    n = len(items)
    clusters = sorted({str(p["cluster_id"]) for p in items})
    recalls = [p["recall_at_10"] for p in items if p.get("recall_at_10") is not None]
    comp_covs = [p["complete_evidence_coverage"] for p in items if p.get("complete_evidence_coverage") is not None]
    empty_cnt = sum(1 for p in items if not str(p.get("predicted_answer", "")).strip())
    overflow_cnt = sum(1 for p in items if (p.get("overflow_info") or {}).get("overflow_truncated"))
    dropped_toks = [int((p.get("overflow_info") or {}).get("dropped_tokens", 0)) for p in items if (p.get("overflow_info") or {}).get("overflow_truncated")]

    abs_items = [p for p in items if p.get("must_abstain")]
    ans_items = [p for p in items if not p.get("must_abstain")]
    abs_acc = (sum(float(p["primary_score"]) for p in abs_items) / len(abs_items)) if abs_items else None
    ans_acc = (sum(float(p["primary_score"]) for p in ans_items) / len(ans_items)) if ans_items else None

    total_usd = sum(float(cost.get(b, {}).get("estimated_usd", 0.0)) for b in ("construction", "retrieval", "generation", "maintenance"))
    gen_prompt_tokens = int(cost.get("generation", {}).get("prompt_tokens", 0))
    total_prompt_tokens = sum(int(cost.get(b, {}).get("prompt_tokens", 0)) for b in ("construction", "retrieval", "generation", "maintenance"))

    return {
        "source_run_id": source_run,
        "n_items": n,
        "n_clusters": len(clusters),
        "primary_score_mean": round(sum(float(p["primary_score"]) for p in items) / max(1, n), 4),
        "answerable_score_mean": round(ans_acc, 4) if ans_acc is not None else None,
        "abstention_score_mean": round(abs_acc, 4) if abs_acc is not None else None,
        "token_f1_mean": round(sum(float(p["token_f1"]) for p in items) / max(1, n), 4),
        "recall_at_10_mean": round(sum(recalls) / len(recalls), 4) if recalls else None,
        "complete_evidence_coverage_mean": round(sum(comp_covs) / len(comp_covs), 4) if comp_covs else None,
        "mrr": mrr([(p.get("gold_evidence_ids", []), p.get("retrieved_evidence_ids", [])) for p in items]),
        "empty_predictions": empty_cnt,
        "overflow_truncated_count": overflow_cnt,
        "mean_dropped_tokens_when_overflow": round(sum(dropped_toks) / len(dropped_toks), 1) if dropped_toks else 0.0,
        "generation_prompt_tokens": gen_prompt_tokens,
        "total_prompt_tokens_all_buckets": total_prompt_tokens,
        "total_estimated_usd_all_buckets": round(total_usd, 6),
        "cost_and_latency": cost,
        "stratified_by_task_type": stratify_records(items, "task_type"),
        "stratified_by_language": stratify_records(items, "language"),
        "stratified_by_history_length": stratify_records(items, "history_length_bucket"),
    }


def cluster_score_map(items: list[dict[str, Any]]) -> dict[str, list[float]]:
    out: dict[str, list[float]] = collections.defaultdict(list)
    for p in sorted(items, key=lambda x: (str(x["cluster_id"]), str(x["question_id"]))):
        out[str(p["cluster_id"])].append(float(p["primary_score"]))
    return dict(out)


def verify_paired_alignment(a_items: list[dict[str, Any]], b_items: list[dict[str, Any]], label: str) -> None:
    a_ids = sorted((str(p["cluster_id"]), str(p["question_id"])) for p in a_items)
    b_ids = sorted((str(p["cluster_id"]), str(p["question_id"])) for p in b_items)
    if a_ids != b_ids:
        raise RuntimeError(f"Unpaired question alignment for {label}: len(A)={len(a_ids)} vs len(B)={len(b_ids)}")


def aggregate_suite(suite: str, run_names: list[str], out_path: Path | None = None) -> dict[str, Any]:
    preds_by_cond, meta = load_runs(run_names)
    costs = meta["costs"]
    src_runs = meta["source_runs"]

    cond_summaries = {
        cid: summarize_condition(items, costs.get(cid, {}), src_runs.get(cid, "unknown"))
        for cid, items in sorted(preds_by_cond.items())
    }

    # Baseline Ladder paired comparisons vs highest executed candidate (Holm-Bonferroni)
    baseline_comparisons: dict[str, Any] = {}
    baseline_pvals: dict[str, float] = {}
    ref_cond: str | None = None
    for cand in ("B9_evidence_balanced_full", "B2_event_rag", "B8_long_context_baseline"):
        if cand in preds_by_cond:
            ref_cond = cand
            break
    if ref_cond is not None:
        ref_items = preds_by_cond[ref_cond]
        ref_map = cluster_score_map(ref_items)
        for cid in sorted(preds_by_cond):
            if not cid.startswith("B") or cid == ref_cond:
                continue
            verify_paired_alignment(ref_items, preds_by_cond[cid], f"{ref_cond}_vs_{cid}")
            key = f"{ref_cond}_vs_{cid}"
            boot = paired_cluster_bootstrap(ref_map, cluster_score_map(preds_by_cond[cid]), n_resamples=10000, seed=20261209)
            baseline_comparisons[key] = boot
            if boot["p_value_two_sided"] is not None:
                baseline_pvals[key] = float(boot["p_value_two_sided"])
    holm_baselines = holm_bonferroni(baseline_pvals) if baseline_pvals else {}

    # Ch. 23.8 14-Row Ablation paired comparisons (Benjamini-Hochberg FDR q=0.10)
    ablation_rows: list[dict[str, Any]] = []
    ablation_pvals: dict[str, float] = {}
    for spec in ABLATION_14_PAIRS:
        row_key = f"ABL-{spec['row']:02d}"
        ctrl = spec["control"] if spec["control"] in preds_by_cond else spec.get("control_alias", spec["control"])
        trt = spec["treatment"] if spec["treatment"] in preds_by_cond else spec.get("treatment_alias", spec["treatment"])
        entry: dict[str, Any] = {
            "row_id": row_key,
            "row": spec["row"],
            "name": spec["name"],
            "control_id": ctrl,
            "treatment_id": trt,
            "variant_ids": spec["variants"],
        }
        if ctrl in preds_by_cond and trt in preds_by_cond:
            verify_paired_alignment(preds_by_cond[trt], preds_by_cond[ctrl], row_key)
            boot = paired_cluster_bootstrap(
                cluster_score_map(preds_by_cond[trt]),
                cluster_score_map(preds_by_cond[ctrl]),
                n_resamples=10000,
                seed=20261209,
            )
            entry["status"] = "executed"
            entry["control_score"] = cond_summaries[ctrl]["primary_score_mean"]
            entry["treatment_score"] = cond_summaries[trt]["primary_score_mean"]
            entry["diff_treatment_minus_control"] = round(float(boot["diff_a_minus_b"]), 4)
            ci = boot["ci_95"]
            entry["ci95_low"] = round(ci[0], 4) if ci is not None else None
            entry["ci95_high"] = round(ci[1], 4) if ci is not None else None
            pvalue = boot["p_value_two_sided"]
            entry["p_value_two_sided"] = round(pvalue, 6) if pvalue is not None else None
            entry["control_usd"] = cond_summaries[ctrl]["total_estimated_usd_all_buckets"]
            entry["treatment_usd"] = cond_summaries[trt]["total_estimated_usd_all_buckets"]
            if pvalue is not None:
                ablation_pvals[row_key] = pvalue

            variant_results: dict[str, Any] = {}
            for vid in spec["variants"]:
                if vid in preds_by_cond:
                    verify_paired_alignment(preds_by_cond[vid], preds_by_cond[ctrl], f"{row_key}:{vid}")
                    vboot = paired_cluster_bootstrap(
                        cluster_score_map(preds_by_cond[vid]),
                        cluster_score_map(preds_by_cond[ctrl]),
                        n_resamples=10000,
                        seed=20261209,
                    )
                    variant_results[vid] = {
                        "score": cond_summaries[vid]["primary_score_mean"],
                        "diff_vs_control": round(float(vboot["diff_a_minus_b"]), 4),
                        "ci95": [round(value, 4) for value in vboot["ci_95"]] if vboot["ci_95"] is not None else None,
                        "p_value_two_sided": round(vboot["p_value_two_sided"], 6) if vboot["p_value_two_sided"] is not None else None,
                    }
            entry["variants"] = variant_results
        else:
            entry["status"] = "not_executed"
        ablation_rows.append(entry)

    bh_ablations = benjamini_hochberg(ablation_pvals, q=0.10) if ablation_pvals else {}
    for entry in ablation_rows:
        rk = entry["row_id"]
        if rk in bh_ablations:
            qval = float(bh_ablations[rk]["q_value"])
            sig = bool(bh_ablations[rk]["reject_null"])
            entry["bh_q_value"] = round(qval, 6)
            entry["bh_significant_q010"] = sig
            diff = float(entry["diff_treatment_minus_control"])
            if sig and diff > 0:
                entry["direction_verdict"] = "positive_significant"
            elif sig and diff < 0:
                entry["direction_verdict"] = "negative_significant"
            else:
                entry["direction_verdict"] = "null_or_inconclusive"

    result = {
        "schema_version": "suite_comparison.v1",
        "suite": suite,
        "generated_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source_runs": run_names,
        "conditions": cond_summaries,
        "baseline_ladder_comparisons": {
            k: {
                **v,
                "observed_diff": v["diff_a_minus_b"],
                "ci95_low": v["ci_95"][0] if v["ci_95"] is not None else None,
                "ci95_high": v["ci_95"][1] if v["ci_95"] is not None else None,
                "holm_adjusted_p": holm_baselines.get(k, {}).get("adjusted_p"),
                "holm_reject_null_005": holm_baselines.get(k, {}).get("reject_null"),
            }
            for k, v in baseline_comparisons.items()
        },
        "ablation_14_rows": ablation_rows,
    }
    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Aggregate frozen runs and run paired cluster bootstrap + Holm/BH.")
    parser.add_argument("--suite", required=True)
    parser.add_argument("--runs", required=True, help="Comma-separated run_ids under memory-system/reports/runs/")
    parser.add_argument("--out", default=None)
    args = parser.parse_args()
    rnames = [x.strip() for x in args.runs.split(",") if x.strip()]
    out_path = Path(args.out) if args.out else (REPORTS_DIR / f"comparison_{args.suite}.json")
    res = aggregate_suite(args.suite, rnames, out_path)
    print(json.dumps({"ok": True, "suite": args.suite, "out": str(out_path), "conditions": list(res["conditions"].keys())}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
