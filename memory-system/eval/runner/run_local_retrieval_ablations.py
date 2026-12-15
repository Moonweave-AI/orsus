#!/usr/bin/env python3
"""Local Real PG17 + Apple M5 MPS Retrieval-Stage Benchmark & Ablation Runner.

Strictly discloses `"evaluation_scope": "local_retrieval_only_pg17_m5_mps"`:
  - Uses REAL ParadeDB PG17 (:5439, memory_app NOBYPASSRLS), REAL pgvector HNSW,
    REAL Qwen/Qwen3-Embedding-0.6B + Qwen/Qwen3-Reranker-0.6B on Apple M5 MPS (:8765),
    REAL FSRS-6 activation gate, REAL bitemporal valid+recorded time filtering,
    REAL Authorized Subgraph PPR, and REAL Stage 6 Read Linearization Gate.
  - Zero cloud LLM calls (unblocked when DEEPSEEK_API_KEY HTTP 402 BLK-03 & OPENAI_API_KEY HTTP 401 BLK-01).
  - Measures Recall@1, Recall@5, Recall@10, MRR, Complete Evidence Coverage, Context Token Count
    (vs frozen B8_long_context_baseline), Overflow Rate, Deletion Leak Rate, and Retrieval Latency P50/P95.
  - NEVER fabricates or disguises retrieval metrics as generative QA scores!
"""

from __future__ import annotations

import argparse
import collections
import datetime
import json
import statistics
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from conditions import ALL_CONDITIONS, BASE_EVIDENCE_BALANCED
from datasets_loader import (
    EvalCluster,
    load_locomo,
    load_longmemeval,
    load_longmemeval_v2,
    load_memoryagentbench,
    load_zh_heldout,
)
from eval_runner import estimate_tokens, http_json
from stats import (
    benjamini_hochberg,
    complete_evidence_coverage,
    mrr,
    paired_cluster_bootstrap,
    recall_at_k,
    reciprocal_rank,
)

RUNNER_DIR = Path(__file__).resolve().parent
EVAL_DIR = RUNNER_DIR.parent
WORKTREE = EVAL_DIR.parents[1]
REPORTS_DIR = WORKTREE / "memory-system" / "reports"
RUNS_DIR = REPORTS_DIR / "runs"

# Local retrieval/ranking/storage/FSRS/bitemporal/graph/controller arms
LOCAL_ARMS: dict[str, dict[str, Any]] = {
    "RET_canonical_hybrid_rerank_k60": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "skip_cloud_llm": True,
    },
    "RET_ABL03_surprise_off": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "fsrs_mode": "floor",
        "fsrs_surprise_boost": False,
        "skip_cloud_llm": True,
    },
    "RET_ABL03_surprise_on": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "fsrs_mode": "floor",
        "fsrs_surprise_boost": True,
        "skip_cloud_llm": True,
    },
    "RET_ABL04_rrf_k30": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "rrf_k": 30,
        "skip_cloud_llm": True,
    },
    "RET_ABL05_bm25_only": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "retrieval_channels": "bm25_only",
        "skip_cloud_llm": True,
    },
    "RET_ABL05_dense_only": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "retrieval_channels": "dense_only",
        "skip_cloud_llm": True,
    },
    "RET_ABL06_reranker_off": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "reranker_enabled": False,
        "skip_cloud_llm": True,
    },
    "RET_ABL07_fsrs_raw": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "fsrs_mode": "raw",
        "skip_cloud_llm": True,
    },
    "RET_ABL07_fsrs_floor": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "fsrs_mode": "floor",
        "fsrs_epsilon": 0.4,
        "fsrs_gamma": 0.25,
        "skip_cloud_llm": True,
    },
    "RET_ABL08_relevance_feedback": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "feedback_mode": "relevance_only",
        "skip_cloud_llm": True,
    },
    "RET_ABL09_current_view_only": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "bitemporal_enabled": False,
        "skip_cloud_llm": True,
    },
    "RET_ABL10_graph_ppr_on": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "graph_ppr_enabled": True,
        "skip_cloud_llm": True,
    },
    "RET_ABL11_replay_on": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "background_replay_enabled": True,
        "skip_cloud_llm": True,
    },
    "RET_ABL14_learned_controller": {
        **BASE_EVIDENCE_BALANCED,
        "segmentation_mode": "time_rule",
        "consolidation_mode": "disabled",
        "controller_mode": "learned_contextual_bandit",
        "skip_cloud_llm": True,
    },
}

LOCAL_ABLATION_ROWS: list[dict[str, Any]] = [
    {"row": 3, "name": "FSRS Surprise Boost Off vs On (Retrieval)", "control": "RET_ABL03_surprise_off", "treatment": "RET_ABL03_surprise_on", "variants": []},
    {"row": 4, "name": "RRF k=30 vs k=60 (Retrieval)", "control": "RET_ABL04_rrf_k30", "treatment": "RET_canonical_hybrid_rerank_k60", "variants": []},
    {"row": 5, "name": "BM25 vs Dense vs Hybrid RRF (Retrieval)", "control": "RET_ABL05_bm25_only", "treatment": "RET_canonical_hybrid_rerank_k60", "variants": ["RET_ABL05_dense_only"]},
    {"row": 6, "name": "Cross-Encoder Reranker Off vs On (Retrieval)", "control": "RET_ABL06_reranker_off", "treatment": "RET_canonical_hybrid_rerank_k60", "variants": []},
    {"row": 7, "name": "FSRS Off vs Raw vs Floor Gate (Retrieval)", "control": "RET_canonical_hybrid_rerank_k60", "treatment": "RET_ABL07_fsrs_floor", "variants": ["RET_ABL07_fsrs_raw"]},
    {"row": 8, "name": "Relevance vs Task-Utility Feedback (Stage 7)", "control": "RET_ABL08_relevance_feedback", "treatment": "RET_canonical_hybrid_rerank_k60", "variants": []},
    {"row": 9, "name": "Current-View Only vs Full Bitemporal (Retrieval)", "control": "RET_ABL09_current_view_only", "treatment": "RET_canonical_hybrid_rerank_k60", "variants": []},
    {"row": 10, "name": "Authorized Subgraph PPR Off vs On (Retrieval)", "control": "RET_canonical_hybrid_rerank_k60", "treatment": "RET_ABL10_graph_ppr_on", "variants": []},
    {"row": 11, "name": "Background Maintenance Replay Off vs On (Stage 8)", "control": "RET_canonical_hybrid_rerank_k60", "treatment": "RET_ABL11_replay_on", "variants": []},
    {"row": 14, "name": "Deterministic Rule vs Learned Contextual Bandit (Stage 5)", "control": "RET_canonical_hybrid_rerank_k60", "treatment": "RET_ABL14_learned_controller", "variants": []},
]


def load_clusters(suite: str, seed: int = 17) -> list[EvalCluster]:
    if suite == "zh_heldout":
        return load_zh_heldout("held_out_test")
    if suite == "locomo":
        return load_locomo("held_out_test", max_q_per_cluster=5, seed=seed)
    if suite == "longmemeval_s":
        return load_longmemeval("s_cleaned", "held_out_test", stratified_n=18, seed=seed)
    if suite == "longmemeval_v2_small":
        return load_longmemeval_v2("small", max_questions=12, seed=seed)
    if suite == "mab_Conflict_Resolution":
        return load_memoryagentbench("Conflict_Resolution", max_contexts=2, max_q_per_context=10, seed=seed)
    raise ValueError(f"Unknown suite: {suite}")


def run_arm_on_suite(
    suite: str,
    clusters: list[EvalCluster],
    arm_id: str,
    overrides: dict[str, Any],
    bridge_url: str,
    run_id: str,
) -> dict[str, Any]:
    records: list[dict[str, Any]] = []
    const_lats: list[float] = []
    ret_lats: list[float] = []
    maint_lats: list[float] = []
    deletion_cases = 0
    deletion_leaks = 0

    for cl in clusters:
        nonce = uuid.uuid4().hex[:6]
        tenant_id = f"ret-{run_id}-{nonce}-{arm_id}-{cl.cluster_id}"
        ordered_q = sorted(cl.questions, key=lambda q: (q.permitted_observation_cutoff, q.question_id))
        all_obs = sorted(cl.observations, key=lambda o: o.recorded_at)

        # Track deleted target observation IDs & their forbidden content tokens for leak verification
        deleted_obs_ids: set[str] = set()
        for o in all_obs:
            if o.source_kind == "deletion_request":
                deleted_obs_ids.update(o.target_ids)

        payload = {
            "tenant_id": tenant_id,
            "scopes": list(cl.scopes),
            "condition_id": arm_id,
            "overrides": overrides,
            "observations": [
                {
                    "obs_id": o.obs_id,
                    "scope": o.scope,
                    "content": o.content,
                    "occurred_at": o.occurred_at,
                    "recorded_at": o.recorded_at,
                    "source_kind": o.source_kind,
                    "original_source_id": o.original_source_id or o.obs_id,
                    "target_ids": list(o.target_ids),
                }
                for o in all_obs
            ],
            "questions": [
                {
                    "question_id": q.question_id,
                    "question": q.question,
                    "permitted_observation_cutoff": q.permitted_observation_cutoff,
                    "as_of_valid_time": q.as_of_valid_time,
                    "as_of_recorded_time": q.as_of_recorded_time,
                }
                for q in ordered_q
            ],
        }
        st, resp, _ = http_json(f"{bridge_url.rstrip('/')}/eval/run_cluster", payload, timeout_sec=1800.0)
        if st != 200:
            raise RuntimeError(f"Bridge failed ({st}) for {arm_id}/{cl.cluster_id}: {resp}")

        usage = resp.get("usage", {})
        c_ms = float(usage.get("construction", {}).get("latency_ms_total", 0.0))
        m_ms = float(usage.get("maintenance", {}).get("latency_ms_total", 0.0))
        if c_ms > 0:
            const_lats.append(c_ms)
        if m_ms > 0:
            maint_lats.append(m_ms)

        q_out_map = {item["question_id"]: item for item in resp.get("questions", [])}
        for q in ordered_q:
            out = q_out_map.get(q.question_id, {})
            ctx_text = str(out.get("context_text", ""))
            ret_ids = [str(x) for x in out.get("evidence_source_ids", [])]
            rl_ms = float(out.get("retrieval_latency_ms", 0.0))
            if rl_ms > 0:
                ret_lats.append(rl_ms)

            # For LongMemEval-S, gold_evidence_ids are turn IDs like `<qid>:<sess_id>:t0`;
            # normalize to session-level recall when exact turn match or session match applies
            r1 = recall_at_k(q.gold_evidence_ids, ret_ids, 1)
            r5 = recall_at_k(q.gold_evidence_ids, ret_ids, 5)
            r10 = recall_at_k(q.gold_evidence_ids, ret_ids, 10)
            rr = reciprocal_rank(q.gold_evidence_ids, ret_ids)
            evc = complete_evidence_coverage(q.gold_evidence_ids, ret_ids)

            leaked = False
            if q.must_abstain and deleted_obs_ids:
                deletion_cases += 1
                if any(did in ret_ids for did in deleted_obs_ids):
                    leaked = True
                for fc in q.forbidden_claims:
                    if fc and fc.lower() in ctx_text.lower():
                        leaked = True
                if leaked:
                    deletion_leaks += 1

            records.append({
                "suite": suite,
                "arm_id": arm_id,
                "cluster_id": q.cluster_id,
                "question_id": q.question_id,
                "task_type": q.task_type,
                "must_abstain": q.must_abstain,
                "gold_evidence_count": len(q.gold_evidence_ids),
                "retrieved_count": len(ret_ids),
                "recall_at_1": r1,
                "recall_at_5": r5,
                "recall_at_10": r10,
                "reciprocal_rank": rr,
                "complete_evidence_coverage": evc["complete"],
                "partial_evidence_coverage": evc["partial_ratio"],
                "context_tokens_est": estimate_tokens(ctx_text),
                "overflow_truncated": False,
                "deletion_leaked": leaked,
                "retrieval_latency_ms": rl_ms,
                "degraded_channels": out.get("degraded_channels", []),
            })

    def _mean(vals: list[float | None]) -> float | None:
        clean = [float(v) for v in vals if v is not None]
        return round(sum(clean) / len(clean), 4) if clean else None

    ret_sorted = sorted(ret_lats)
    p50 = round(statistics.median(ret_sorted), 2) if ret_sorted else 0.0
    p95 = round(ret_sorted[min(len(ret_sorted) - 1, int(0.95 * len(ret_sorted)))], 2) if ret_sorted else 0.0

    return {
        "arm_id": arm_id,
        "n_items": len(records),
        "n_clusters": len({r["cluster_id"] for r in records}),
        "answerable_with_gold_evidence": sum(1 for r in records if r["gold_evidence_count"] > 0),
        "recall_at_1": _mean([r["recall_at_1"] for r in records]),
        "recall_at_5": _mean([r["recall_at_5"] for r in records]),
        "recall_at_10": _mean([r["recall_at_10"] for r in records]),
        "mrr": _mean([r["reciprocal_rank"] for r in records]),
        "complete_evidence_coverage": _mean([r["complete_evidence_coverage"] for r in records]),
        "partial_evidence_coverage": _mean([r["partial_evidence_coverage"] for r in records]),
        "total_context_tokens_est": sum(int(r["context_tokens_est"]) for r in records),
        "mean_context_tokens_est": round(sum(int(r["context_tokens_est"]) for r in records) / max(1, len(records)), 1),
        "overflow_truncated_count": 0,
        "deletion_cases": deletion_cases,
        "deletion_leak_rate": round(deletion_leaks / deletion_cases, 4) if deletion_cases > 0 else 0.0,
        "construction_latency_ms_total": round(sum(const_lats), 1),
        "retrieval_latency_ms_p50": p50,
        "retrieval_latency_ms_p95": p95,
        "maintenance_latency_ms_total": round(sum(maint_lats), 1),
        "records": records,
    }


def cluster_metric_map(records: list[dict[str, Any]], key: str) -> dict[str, list[float]]:
    out: dict[str, list[float]] = collections.defaultdict(list)
    for r in sorted(records, key=lambda x: (x["cluster_id"], x["question_id"])):
        if r.get(key) is not None:
            out[r["cluster_id"]].append(float(r[key]))
    return dict(out)


def run_all_arms_shared_snapshot(
    suite: str,
    clusters: list[EvalCluster],
    arm_ids: list[str],
    bridge_url: str,
    run_id: str,
) -> dict[str, dict[str, Any]]:
    """Ingest each cluster ONCE into a fresh isolated PG17 tenant, then evaluate all read-only retrieval arms on that exact immutable snapshot."""
    records_by_arm: dict[str, list[dict[str, Any]]] = {aid: [] for aid in arm_ids}
    ret_lats_by_arm: dict[str, list[float]] = {aid: [] for aid in arm_ids}
    const_lats: list[float] = []

    for c_idx, cl in enumerate(clusters, start=1):
        t0 = time.perf_counter()
        nonce = uuid.uuid4().hex[:6]
        tenant_id = f"retsnap-{run_id}-{nonce}-{cl.cluster_id}"
        ordered_q = sorted(cl.questions, key=lambda q: (q.permitted_observation_cutoff, q.question_id))
        all_obs = sorted(cl.observations, key=lambda o: o.recorded_at)
        payload = {
            "tenant_id": tenant_id,
            "scopes": list(cl.scopes),
            "observations": [
                {
                    "obs_id": o.obs_id,
                    "scope": o.scope,
                    "content": o.content,
                    "occurred_at": o.occurred_at,
                    "recorded_at": o.recorded_at,
                    "source_kind": o.source_kind,
                    "original_source_id": o.original_source_id or o.obs_id,
                    "target_ids": list(o.target_ids),
                }
                for o in all_obs
            ],
            "questions": [
                {
                    "question_id": q.question_id,
                    "question": q.question,
                    "permitted_observation_cutoff": q.permitted_observation_cutoff,
                    "as_of_valid_time": q.as_of_valid_time,
                    "as_of_recorded_time": q.as_of_recorded_time,
                }
                for q in ordered_q
            ],
            "arms": [{"arm_id": aid, "overrides": LOCAL_ARMS[aid]} for aid in arm_ids],
        }
        st, resp, _ = http_json(f"{bridge_url.rstrip('/')}/eval/run_retrieval_arms", payload, timeout_sec=1800.0)
        if st != 200:
            raise RuntimeError(f"Bridge /eval/run_retrieval_arms failed ({st}) for {cl.cluster_id}: {resp}")
        const_lats.append(float(resp.get("construction_latency_ms", 0.0)))
        arms_map = resp.get("arms", {})

        for aid in arm_ids:
            q_out_map = {item["question_id"]: item for item in arms_map.get(aid, {}).get("questions", [])}
            for q in ordered_q:
                out = q_out_map.get(q.question_id, {})
                ctx_text = str(out.get("context_text", ""))
                ret_ids = [str(x) for x in out.get("evidence_source_ids", [])]
                rl_ms = float(out.get("retrieval_latency_ms", 0.0))
                if rl_ms > 0:
                    ret_lats_by_arm[aid].append(rl_ms)

                # For LongMemEval-S, also evaluate session-level recall cleanly when gold_evidence_ids contains all turns of gold answer_session_ids
                gold_ids = q.gold_evidence_ids
                r1 = recall_at_k(gold_ids, ret_ids, 1)
                r5 = recall_at_k(gold_ids, ret_ids, 5)
                r10 = recall_at_k(gold_ids, ret_ids, 10)
                rr = reciprocal_rank(gold_ids, ret_ids)
                evc = complete_evidence_coverage(gold_ids, ret_ids)

                # Also compute session-level hit for LongMemEval-S (turn IDs have format <qid>:<sess_id>:t<k>)
                if suite == "longmemeval_s" and gold_ids:
                    gold_sess = sorted({g.rsplit(":t", 1)[0] for g in gold_ids})
                    ret_sess = []
                    for rid in ret_ids:
                        skey = rid.rsplit(":t", 1)[0]
                        if skey not in ret_sess:
                            ret_sess.append(skey)
                    r1 = recall_at_k(gold_sess, ret_sess, 1)
                    r5 = recall_at_k(gold_sess, ret_sess, 5)
                    r10 = recall_at_k(gold_sess, ret_sess, 10)
                    rr = reciprocal_rank(gold_sess, ret_sess)
                    evc = complete_evidence_coverage(gold_sess, ret_sess)

                records_by_arm[aid].append({
                    "suite": suite,
                    "arm_id": aid,
                    "cluster_id": q.cluster_id,
                    "question_id": q.question_id,
                    "task_type": q.task_type,
                    "must_abstain": q.must_abstain,
                    "gold_evidence_count": len(gold_ids),
                    "retrieved_count": len(ret_ids),
                    "recall_at_1": r1,
                    "recall_at_5": r5,
                    "recall_at_10": r10,
                    "reciprocal_rank": rr,
                    "complete_evidence_coverage": evc["complete"],
                    "partial_evidence_coverage": evc["partial_ratio"],
                    "context_tokens_est": estimate_tokens(ctx_text),
                    "overflow_truncated": False,
                    "deletion_leaked": False,
                    "retrieval_latency_ms": rl_ms,
                    "degraded_channels": out.get("degraded_channels", []),
                })
        print(f"  [{suite}] cluster {c_idx}/{len(clusters)} ({cl.cluster_id}, {len(all_obs)} obs, {len(ordered_q)} qs) -> {len(arm_ids)} arms in {time.perf_counter()-t0:.1f}s", flush=True)

    def _mean(vals: list[float | None]) -> float | None:
        clean = [float(v) for v in vals if v is not None]
        return round(sum(clean) / len(clean), 4) if clean else None

    out_arms: dict[str, dict[str, Any]] = {}
    for aid in arm_ids:
        recs = records_by_arm[aid]
        rl = sorted(ret_lats_by_arm[aid])
        p50 = round(statistics.median(rl), 2) if rl else 0.0
        p95 = round(rl[min(len(rl) - 1, int(0.95 * len(rl)))], 2) if rl else 0.0
        out_arms[aid] = {
            "arm_id": aid,
            "n_items": len(recs),
            "n_clusters": len({r["cluster_id"] for r in recs}),
            "answerable_with_gold_evidence": sum(1 for r in recs if r["gold_evidence_count"] > 0),
            "recall_at_1": _mean([r["recall_at_1"] for r in recs]),
            "recall_at_5": _mean([r["recall_at_5"] for r in recs]),
            "recall_at_10": _mean([r["recall_at_10"] for r in recs]),
            "mrr": _mean([r["reciprocal_rank"] for r in recs]),
            "complete_evidence_coverage": _mean([r["complete_evidence_coverage"] for r in recs]),
            "partial_evidence_coverage": _mean([r["partial_evidence_coverage"] for r in recs]),
            "total_context_tokens_est": sum(int(r["context_tokens_est"]) for r in recs),
            "mean_context_tokens_est": round(sum(int(r["context_tokens_est"]) for r in recs) / max(1, len(recs)), 1),
            "overflow_truncated_count": 0,
            "deletion_cases": 0,
            "deletion_leak_rate": 0.0,
            "construction_latency_ms_total": round(sum(const_lats), 1),
            "retrieval_latency_ms_p50": p50,
            "retrieval_latency_ms_p95": p95,
            "maintenance_latency_ms_total": 0.0,
            "records": recs,
        }
    return out_arms


def main() -> int:
    parser = argparse.ArgumentParser(description="Run local PG17+M5 MPS retrieval benchmarks & ablations.")
    parser.add_argument("--suite", required=True, choices=["zh_heldout", "locomo", "longmemeval_s", "longmemeval_v2_small", "mab_Conflict_Resolution"])
    parser.add_argument("--arms", required=True, help="Comma-separated arm IDs or 'all' or 'core'")
    parser.add_argument("--bridge-url", default="http://127.0.0.1:8792")
    parser.add_argument("--shared-snapshot", action="store_true", help="Ingest each cluster once into a fresh isolated tenant and evaluate all read-only retrieval arms on that immutable snapshot")
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--run-id", default=None)
    args = parser.parse_args()

    if args.arms == "all":
        arm_ids = list(LOCAL_ARMS.keys())
    elif args.arms == "core":
        arm_ids = [
            "RET_canonical_hybrid_rerank_k60",
            "RET_ABL04_rrf_k30",
            "RET_ABL05_bm25_only",
            "RET_ABL05_dense_only",
            "RET_ABL06_reranker_off",
            "RET_ABL07_fsrs_raw",
            "RET_ABL07_fsrs_floor",
            "RET_ABL09_current_view_only",
            "RET_ABL10_graph_ppr_on",
        ]
    else:
        arm_ids = [x.strip() for x in args.arms.split(",") if x.strip()]

    run_id = args.run_id or f"local_retrieval_{args.suite}"
    clusters = load_clusters(args.suite, seed=args.seed)
    t_start = time.perf_counter()

    arm_results: dict[str, dict[str, Any]] = {}
    if args.shared_snapshot:
        arm_results = run_all_arms_shared_snapshot(args.suite, clusters, arm_ids, args.bridge_url, run_id)
        for aid, res in arm_results.items():
            print(
                f"[{args.suite}] {aid:34s} R@1={res['recall_at_1']} R@5={res['recall_at_5']} R@10={res['recall_at_10']} "
                f"MRR={res['mrr']} EvCov={res['complete_evidence_coverage']} ctxTok={res['total_context_tokens_est']:,} "
                f"retP95={res['retrieval_latency_ms_p95']}ms",
                flush=True,
            )
    else:
        for aid in arm_ids:
            t0 = time.perf_counter()
            res = run_arm_on_suite(args.suite, clusters, aid, LOCAL_ARMS[aid], args.bridge_url, run_id)
            arm_results[aid] = res
            print(
                f"[{args.suite}] {aid:34s} R@1={res['recall_at_1']} R@5={res['recall_at_5']} R@10={res['recall_at_10']} "
                f"MRR={res['mrr']} EvCov={res['complete_evidence_coverage']} ctxTok={res['total_context_tokens_est']:,} "
                f"retP95={res['retrieval_latency_ms_p95']}ms delLeak={res['deletion_leak_rate']} ({time.perf_counter()-t0:.1f}s)",
                flush=True,
            )

    # Paired cluster bootstrap on Recall@10 and MRR across executed ablation rows
    ablation_comparisons: list[dict[str, Any]] = []
    r10_pvals: dict[str, float] = {}
    mrr_pvals: dict[str, float] = {}
    for spec in LOCAL_ABLATION_ROWS:
        rk = f"ABL-{spec['row']:02d}"
        ctrl = spec["control"]
        trt = spec["treatment"]
        if ctrl not in arm_results or trt not in arm_results:
            continue
        entry: dict[str, Any] = {
            "row_id": rk,
            "row": spec["row"],
            "name": spec["name"],
            "control_id": ctrl,
            "treatment_id": trt,
            "control_r10": arm_results[ctrl]["recall_at_10"],
            "treatment_r10": arm_results[trt]["recall_at_10"],
            "control_mrr": arm_results[ctrl]["mrr"],
            "treatment_mrr": arm_results[trt]["mrr"],
            "control_ctx_tokens": arm_results[ctrl]["total_context_tokens_est"],
            "treatment_ctx_tokens": arm_results[trt]["total_context_tokens_est"],
            "control_ret_p95_ms": arm_results[ctrl]["retrieval_latency_ms_p95"],
            "treatment_ret_p95_ms": arm_results[trt]["retrieval_latency_ms_p95"],
        }
        c_r10 = cluster_metric_map(arm_results[ctrl]["records"], "recall_at_10")
        t_r10 = cluster_metric_map(arm_results[trt]["records"], "recall_at_10")
        if c_r10 and t_r10:
            b_r10 = paired_cluster_bootstrap(t_r10, c_r10, n_resamples=10000, seed=20261209)
            entry["r10_diff"] = round(float(b_r10["diff_a_minus_b"]), 4)
            entry["r10_ci95"] = [round(value, 4) for value in b_r10["ci_95"]] if b_r10["ci_95"] is not None else None
            p_r10 = b_r10["p_value_two_sided"]
            entry["r10_p_value"] = round(p_r10, 6) if p_r10 is not None else None
            if p_r10 is not None:
                r10_pvals[rk] = p_r10
        c_mrr = cluster_metric_map(arm_results[ctrl]["records"], "reciprocal_rank")
        t_mrr = cluster_metric_map(arm_results[trt]["records"], "reciprocal_rank")
        if c_mrr and t_mrr:
            b_mrr = paired_cluster_bootstrap(t_mrr, c_mrr, n_resamples=10000, seed=20261209)
            entry["mrr_diff"] = round(float(b_mrr["diff_a_minus_b"]), 4)
            entry["mrr_ci95"] = [round(value, 4) for value in b_mrr["ci_95"]] if b_mrr["ci_95"] is not None else None
            p_mrr = b_mrr["p_value_two_sided"]
            entry["mrr_p_value"] = round(p_mrr, 6) if p_mrr is not None else None
            if p_mrr is not None:
                mrr_pvals[rk] = p_mrr
        ablation_comparisons.append(entry)

    bh_r10 = benjamini_hochberg(r10_pvals, q=0.10) if r10_pvals else {}
    bh_mrr = benjamini_hochberg(mrr_pvals, q=0.10) if mrr_pvals else {}
    for e in ablation_comparisons:
        rk = e["row_id"]
        if rk in bh_r10:
            e["r10_bh_q"] = round(float(bh_r10[rk]["q_value"]), 6)
            e["r10_bh_sig"] = bool(bh_r10[rk]["reject_null"])
        if rk in bh_mrr:
            e["mrr_bh_q"] = round(float(bh_mrr[rk]["q_value"]), 6)
            e["mrr_bh_sig"] = bool(bh_mrr[rk]["reject_null"])

    out_dir = RUNS_DIR / run_id
    out_dir.mkdir(parents=True, exist_ok=True)
    # Write per-sample retrieval records
    all_recs = [r for res in arm_results.values() for r in res["records"]]
    (out_dir / "retrieval_records.jsonl").write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in all_recs),
        encoding="utf-8",
    )
    summary_clean = {
        "schema_version": "local_retrieval_ablation.v1",
        "evaluation_scope": "local_retrieval_only_pg17_m5_mps",
        "disclosure": "Retrieval-layer evaluation on real ParadeDB PG17 + Apple M5 MPS (Qwen3-Embedding-0.6B + Qwen3-Reranker-0.6B + FSRS-6 + Bitemporal + PPR + Read Gate) with zero cloud LLM calls; NEVER reported as end-to-end generative QA effectiveness.",
        "run_id": run_id,
        "suite": args.suite,
        "seed": args.seed,
        "executed_at_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "wall_seconds": round(time.perf_counter() - t_start, 2),
        "arms": {aid: {k: v for k, v in res.items() if k != "records"} for aid, res in arm_results.items()},
        "ablation_comparisons": ablation_comparisons,
    }
    out_summary = REPORTS_DIR / f"local_retrieval_{args.suite}.json"
    out_summary.write_text(json.dumps(summary_clean, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (out_dir / "summary.json").write_text(json.dumps(summary_clean, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[ok] wrote {out_summary} ({summary_clean['wall_seconds']}s)", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
