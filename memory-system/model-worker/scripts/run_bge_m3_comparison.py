"""Real side-by-side comparison probe: Qwen3-0.6B (live :8765) vs BAAI/bge-m3 & BAAI/bge-reranker-v2-m3.

Runs Qwen3-0.6B queries against the running worker on 127.0.0.1:8765 so peers
(@eval-verifier, @pg-infra) are undisturbed, then sequentially loads BAAI/bge-m3
and BAAI/bge-reranker-v2-m3 in an isolated ModelRuntimeManager with explicit LRU
eviction to stay safely inside the 16GB host memory envelope.
"""

from __future__ import annotations

import json
import math
import os
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx

WORKER_DIR = Path(__file__).resolve().parent.parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from runtime import ModelRuntimeManager  # noqa: E402
from schemas import EmbedRequest, RerankCandidate, RerankRequest  # noqa: E402
from worker_config import (  # noqa: E402
    BGE_M3_MODEL_ID,
    BGE_RERANKER_V2_M3_MODEL_ID,
    QWEN3_EMBEDDING_MODEL_ID,
    QWEN3_RERANKER_MODEL_ID,
    WorkerSettings,
    canonical_arch_target,
    get_memory_snapshot,
)

DOCS = [
    {
        "id": "d0-atlas-zh",
        "text": "[project] Atlas [valid_time] 2026-11-01 onward [fact] 项目 Atlas 自 2026-11-01 起使用 Rust 1.84 和 PostgreSQL 17.2，向量维度 1024。",
    },
    {
        "id": "d1-rerank-en",
        "text": "[spec] Qwen/Qwen3-Reranker-0.6B computes yes/no token raw logit difference l_yes - l_no with max_pair_tokens=2048.",
    },
    {
        "id": "d2-fsrs-num",
        "text": "[fact] FSRS-6 default stability ceiling is S_max = 36500 days and minimum stability S_min = 0.001 days.",
    },
    {
        "id": "d3-negation-zh",
        "text": "[preference] 用户明确表示生产环境不再使用 Python，已全面切换到 Rust。",
    },
    {
        "id": "d4-irrelevant-zh",
        "text": "[diary] 上周日在杭州西湖边喝了龙井茶并拍了日落照片。",
    },
]

QUERIES = [
    {
        "id": "q0-zh-entity",
        "category": "chinese_entity_date",
        "text": "项目 Atlas 在 2026-11-01 之后使用什么语言和数据库版本？",
        "expected_doc_id": "d0-atlas-zh",
    },
    {
        "id": "q1-en-model-id",
        "category": "english_exact_entity",
        "text": "Which model computes yes/no token raw logit difference l_yes - l_no?",
        "expected_doc_id": "d1-rerank-en",
    },
    {
        "id": "q2-xling-zh-to-en",
        "category": "cross_lingual_zh_en",
        "text": "FSRS-6 的最大稳定度上限 S_max 是多少天？",
        "expected_doc_id": "d2-fsrs-num",
    },
    {
        "id": "q3-xling-en-to-zh",
        "category": "cross_lingual_en_zh",
        "text": "What programming language and database version does Project Atlas use after November 2026?",
        "expected_doc_id": "d0-atlas-zh",
    },
    {
        "id": "q4-zh-negation",
        "category": "chinese_negation",
        "text": "用户现在在生产环境还使用 Python 吗？",
        "expected_doc_id": "d3-negation-zh",
    },
]

RERANK_CASES = [
    {
        "id": "rr-zh-migration",
        "query": "项目上次为何从 Python 改为 Rust？",
        "relevant_id": "ep-rel",
        "irrelevant_id": "ep-irr",
        "candidates": [
            {"id": "ep-irr", "text": "周末晚餐大家吃了川菜火锅，聊了旅行计划。"},
            {"id": "ep-partial", "text": "用户决定迁移项目语言，但本段未给出具体原因。"},
            {"id": "ep-rel", "text": "用户明确说明部署体积和冷启动延迟是从 Python 迁移到 Rust 的原因。"},
        ],
    },
    {
        "id": "rr-en-bm25",
        "query": "Which PostgreSQL extension provides native BM25 search instead of ts_rank?",
        "relevant_id": "pg-rel",
        "irrelevant_id": "pg-irr",
        "candidates": [
            {"id": "pg-irr", "text": "The office coffee machine needs descaling on Friday afternoon."},
            {"id": "pg-rel", "text": "ParadeDB pg_search provides native BM25 full-text ranking inside PostgreSQL 17."},
            {"id": "pg-partial", "text": "PostgreSQL ts_rank uses term frequency and cover density rules."},
        ],
    },
]


def _dot(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def _norm(v: list[float]) -> float:
    return math.sqrt(sum(x * x for x in v))


def _evaluate_retrieval(
    q_vectors: list[list[float]],
    d_vectors: list[list[float]],
) -> dict[str, object]:
    per_query: list[dict[str, object]] = []
    hits = 0
    margins: list[float] = []
    for q_spec, q_vec in zip(QUERIES, q_vectors):
        scored = [
            (doc["id"], _dot(q_vec, d_vec))
            for doc, d_vec in zip(DOCS, d_vectors)
        ]
        scored.sort(key=lambda kv: (-kv[1], kv[0]))
        top_id, top_sim = scored[0]
        irr_sim = next(sim for did, sim in scored if did == "d4-irrelevant-zh")
        exp_sim = next(sim for did, sim in scored if did == q_spec["expected_doc_id"])
        hit = top_id == q_spec["expected_doc_id"]
        if hit:
            hits += 1
        margin = exp_sim - irr_sim
        margins.append(margin)
        per_query.append(
            {
                "query_id": q_spec["id"],
                "category": q_spec["category"],
                "expected_doc_id": q_spec["expected_doc_id"],
                "top1_doc_id": top_id,
                "hit_at_1": hit,
                "expected_sim": round(exp_sim, 4),
                "irrelevant_sim": round(irr_sim, 4),
                "margin_over_irrelevant": round(margin, 4),
            }
        )
    return {
        "recall_at_1": round(hits / len(QUERIES), 4),
        "hits": hits,
        "total_queries": len(QUERIES),
        "avg_margin_over_irrelevant": round(statistics.mean(margins), 4),
        "per_query": per_query,
    }


def _probe_live_qwen3(worker_url: str) -> dict[str, object]:
    with httpx.Client(timeout=60.0, trust_env=False) as client:
        q_texts = [q["text"] for q in QUERIES]
        d_texts = [d["text"] for d in DOCS]

        # Warm latency measurements (2 passes for stable p50)
        emb_latencies: list[float] = []
        q_resp = None
        d_resp = None
        for _ in range(2):
            r_q = client.post(
                f"{worker_url}/internal/embed",
                json={
                    "request_id": "cmp-qwen3-q",
                    "model": QWEN3_EMBEDDING_MODEL_ID,
                    "role": "query",
                    "texts": q_texts,
                },
            )
            r_q.raise_for_status()
            q_resp = r_q.json()
            emb_latencies.append(float(q_resp["latency_ms"]))

            r_d = client.post(
                f"{worker_url}/internal/embed",
                json={
                    "request_id": "cmp-qwen3-d",
                    "model": QWEN3_EMBEDDING_MODEL_ID,
                    "role": "document",
                    "texts": d_texts,
                },
            )
            r_d.raise_for_status()
            d_resp = r_d.json()
            emb_latencies.append(float(d_resp["latency_ms"]))

        assert q_resp is not None and d_resp is not None
        pair_text = "项目 Atlas 使用 Rust 开发。"
        pq = client.post(
            f"{worker_url}/internal/embed",
            json={"request_id": "cmp-qwen3-pq", "model": QWEN3_EMBEDDING_MODEL_ID, "role": "query", "texts": [pair_text]},
        ).json()["vectors"][0]
        pd = client.post(
            f"{worker_url}/internal/embed",
            json={"request_id": "cmp-qwen3-pd", "model": QWEN3_EMBEDDING_MODEL_ID, "role": "document", "texts": [pair_text]},
        ).json()["vectors"][0]
        paired_cos = _dot(pq, pd)

        rr_results: list[dict[str, object]] = []
        rr_latencies: list[float] = []
        rr_rev = ""
        rr_score_type = ""
        for case in RERANK_CASES:
            r_rr = client.post(
                f"{worker_url}/internal/rerank",
                json={
                    "request_id": f"cmp-qwen3-{case['id']}",
                    "model": QWEN3_RERANKER_MODEL_ID,
                    "query": case["query"],
                    "candidates": case["candidates"],
                    "budget": {"max_pair_tokens": 512},
                },
            )
            r_rr.raise_for_status()
            rr = r_rr.json()
            rr_rev = rr["model_revision"]
            rr_score_type = rr["score_type"]
            rr_latencies.append(float(rr["latency_ms"]))
            items = rr["items"]
            by_id = {it["id"]: it for it in items}
            rel_s = by_id[case["relevant_id"]]["raw_score"]
            irr_s = by_id[case["irrelevant_id"]]["raw_score"]
            rr_results.append(
                {
                    "case_id": case["id"],
                    "top1_id": items[0]["id"],
                    "top1_correct": items[0]["id"] == case["relevant_id"],
                    "relevant_raw_score": round(rel_s, 4),
                    "irrelevant_raw_score": round(irr_s, 4),
                    "logit_margin": round(rel_s - irr_s, 4),
                    "latency_ms": rr["latency_ms"],
                }
            )

        health = client.get(f"{worker_url}/internal/health").json()

    return {
        "embedding": {
            "model_id": QWEN3_EMBEDDING_MODEL_ID,
            "resolved_revision": q_resp["model_revision"],
            "embedding_space_id": q_resp["embedding_space_id"],
            "pooling": q_resp["pooling"],
            "dimensions": q_resp["dimensions"],
            "uses_query_instruction": True,
            "paired_query_doc_cosine": round(paired_cos, 6),
            "dtype": q_resp["dtype"],
            "device": q_resp["device"],
            "latency_p50_ms": round(statistics.median(emb_latencies), 2),
            "latency_avg_ms": round(statistics.mean(emb_latencies), 2),
            "retrieval": _evaluate_retrieval(q_resp["vectors"], d_resp["vectors"]),
        },
        "reranker": {
            "model_id": QWEN3_RERANKER_MODEL_ID,
            "resolved_revision": rr_rev,
            "score_type": rr_score_type,
            "top1_accuracy": round(sum(1 for r in rr_results if r["top1_correct"]) / len(rr_results), 4),
            "latency_p50_ms": round(statistics.median(rr_latencies), 2),
            "cases": rr_results,
        },
        "live_worker_memory": health["memory"],
    }


def _probe_isolated_bge_m3() -> dict[str, object]:
    base_settings = WorkerSettings.from_env()
    # Tight 4096 MiB worker budget ensures sequential LRU eviction on 16GB host.
    isolated_settings = WorkerSettings(
        host=base_settings.host,
        port=base_settings.port,
        device=base_settings.device,
        max_ram_budget_mb=4096.0,
        default_batch_size=8,
        preload_models=(),
    )
    manager = ModelRuntimeManager(isolated_settings)
    q_texts = [q["text"] for q in QUERIES]
    d_texts = [d["text"] for d in DOCS]

    mem_before_bge = get_memory_snapshot()
    # Cold load + first inference for BAAI/bge-m3 (dense + learned lexical sparse, NO query instruction)
    t_cold0 = time.perf_counter()
    q_cold = manager.embed(
        EmbedRequest(
            request_id="cmp-bge-q-cold",
            model=BGE_M3_MODEL_ID,
            role="query",
            texts=q_texts,
            return_sparse=True,
        )
    )
    cold_ms = round((time.perf_counter() - t_cold0) * 1000.0, 2)

    # Warm passes for steady latency
    emb_latencies: list[float] = []
    q_warm = manager.embed(
        EmbedRequest(
            request_id="cmp-bge-q-warm",
            model=BGE_M3_MODEL_ID,
            role="query",
            texts=q_texts,
            return_sparse=True,
        )
    )
    emb_latencies.append(q_warm.latency_ms)
    d_warm = manager.embed(
        EmbedRequest(
            request_id="cmp-bge-d-warm",
            model=BGE_M3_MODEL_ID,
            role="document",
            texts=d_texts,
            return_sparse=True,
        )
    )
    emb_latencies.append(d_warm.latency_ms)

    # Verify BAAI/bge-m3 uses NO query instruction per [M06]: same text as query vs doc yields cosine ~ 1.0!
    pair_text = "项目 Atlas 使用 Rust 开发。"
    pq = manager.embed(
        EmbedRequest(request_id="cmp-bge-pq", model=BGE_M3_MODEL_ID, role="query", texts=[pair_text])
    ).vectors[0]
    pd = manager.embed(
        EmbedRequest(request_id="cmp-bge-pd", model=BGE_M3_MODEL_ID, role="document", texts=[pair_text])
    ).vectors[0]
    paired_cos = _dot(pq, pd)
    unit_norm_ok = all(abs(_norm(v) - 1.0) < 1e-3 for v in q_warm.vectors + d_warm.vectors)

    # Sample top learned lexical sparse tokens (explicitly distinct from BM25!)
    sample_sparse = sorted(
        (d_warm.sparse_weights[0] if d_warm.sparse_weights else {}).items(),
        key=lambda kv: -kv[1],
    )[:10]
    mem_with_bge = get_memory_snapshot()

    # Explicitly evict BAAI/bge-m3 to prove LRU RAM guard before loading BAAI/bge-reranker-v2-m3
    evicted_after_emb = manager.evict_models([BGE_M3_MODEL_ID])
    mem_after_emb_evict = get_memory_snapshot()

    # Load & evaluate BAAI/bge-reranker-v2-m3
    rr_results: list[dict[str, object]] = []
    rr_latencies: list[float] = []
    rr_cold_ms = 0.0
    rr_rev = ""
    rr_score_type = ""
    rr_dtype = ""
    rr_device = ""

    for idx, case in enumerate(RERANK_CASES):
        req = RerankRequest(
            request_id=f"cmp-bge-rr-{case['id']}",
            model=BGE_RERANKER_V2_M3_MODEL_ID,
            query=case["query"],
            candidates=[RerankCandidate(**c) for c in case["candidates"]],
        )
        t0 = time.perf_counter()
        res = manager.rerank(req)
        if idx == 0:
            rr_cold_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            # Re-run case 0 warm for fair warm latency measurement
            res = manager.rerank(req)
        rr_rev = res.model_revision
        rr_score_type = res.score_type
        rr_dtype = res.dtype
        rr_device = res.device
        rr_latencies.append(res.latency_ms)
        by_id = {it.id: it for it in res.items}
        rel_s = by_id[case["relevant_id"]].raw_score
        irr_s = by_id[case["irrelevant_id"]].raw_score
        rr_results.append(
            {
                "case_id": case["id"],
                "top1_id": res.items[0].id,
                "top1_correct": res.items[0].id == case["relevant_id"],
                "relevant_raw_score": round(rel_s, 4),
                "irrelevant_raw_score": round(irr_s, 4),
                "logit_margin": round(rel_s - irr_s, 4),
                "latency_ms": res.latency_ms,
            }
        )

    mem_with_bge_rr = get_memory_snapshot()
    evicted_after_rr = manager.evict_models([BGE_RERANKER_V2_M3_MODEL_ID])
    mem_after_rr_evict = get_memory_snapshot()

    return {
        "embedding": {
            "model_id": BGE_M3_MODEL_ID,
            "resolved_revision": q_cold.model_revision,
            "embedding_space_id": q_cold.embedding_space_id,
            "pooling": q_cold.pooling,
            "dimensions": q_cold.dimensions,
            "uses_query_instruction": False,
            "paired_query_doc_cosine": round(paired_cos, 6),
            "unit_norm_verified": unit_norm_ok,
            "sparse_type": q_warm.sparse_type,
            "sparse_distinct_from_bm25": q_warm.sparse_type == "bge_m3_learned_lexical",
            "sample_sparse_top10_tokens": dict(sample_sparse),
            "dtype": q_cold.dtype,
            "device": q_cold.device,
            "cold_load_plus_infer_ms": cold_ms,
            "latency_p50_ms": round(statistics.median(emb_latencies), 2),
            "latency_avg_ms": round(statistics.mean(emb_latencies), 2),
            "retrieval": _evaluate_retrieval(q_warm.vectors, d_warm.vectors),
        },
        "reranker": {
            "model_id": BGE_RERANKER_V2_M3_MODEL_ID,
            "resolved_revision": rr_rev,
            "score_type": rr_score_type,
            "dtype": rr_dtype,
            "device": rr_device,
            "cold_load_plus_infer_ms": rr_cold_ms,
            "top1_accuracy": round(sum(1 for r in rr_results if r["top1_correct"]) / len(rr_results), 4),
            "latency_p50_ms": round(statistics.median(rr_latencies), 2),
            "cases": rr_results,
        },
        "memory_lifecycle": {
            "before_bge_m3": mem_before_bge,
            "with_bge_m3_loaded": mem_with_bge,
            "evicted_after_bge_m3": evicted_after_emb,
            "after_bge_m3_evict": mem_after_emb_evict,
            "with_bge_reranker_loaded": mem_with_bge_rr,
            "evicted_after_bge_reranker": evicted_after_rr,
            "after_bge_reranker_evict": mem_after_rr_evict,
        },
    }


def main() -> None:
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    worker_url = os.environ.get("MEMORY_MODEL_WORKER_URL", "http://127.0.0.1:8765")
    out_path = WORKER_DIR / "comparison_bge_m3_report.json"

    print("[1/2] Probing live Qwen3-0.6B worker at", worker_url, flush=True)
    qwen3 = _probe_live_qwen3(worker_url)

    print("[2/2] Probing BAAI/bge-m3 + BAAI/bge-reranker-v2-m3 in isolated sequential RAM-guarded process", flush=True)
    bge = _probe_isolated_bge_m3()

    space_isolated = qwen3["embedding"]["embedding_space_id"] != bge["embedding"]["embedding_space_id"]
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "host_target": canonical_arch_target(),
        "live_worker_url": worker_url,
        "embedding_space_isolation_verified": space_isolated,
        "qwen3_06b": qwen3,
        "comparison_bge_m3": bge,
        "summary": {
            "qwen3_embedding_recall_at_1": qwen3["embedding"]["retrieval"]["recall_at_1"],
            "bge_m3_embedding_recall_at_1": bge["embedding"]["retrieval"]["recall_at_1"],
            "qwen3_embedding_avg_margin": qwen3["embedding"]["retrieval"]["avg_margin_over_irrelevant"],
            "bge_m3_embedding_avg_margin": bge["embedding"]["retrieval"]["avg_margin_over_irrelevant"],
            "qwen3_paired_query_doc_cos": qwen3["embedding"]["paired_query_doc_cosine"],
            "bge_m3_paired_query_doc_cos": bge["embedding"]["paired_query_doc_cosine"],
            "qwen3_reranker_top1_acc": qwen3["reranker"]["top1_accuracy"],
            "bge_reranker_top1_acc": bge["reranker"]["top1_accuracy"],
            "qwen3_embedding_p50_ms": qwen3["embedding"]["latency_p50_ms"],
            "bge_m3_embedding_p50_ms": bge["embedding"]["latency_p50_ms"],
            "qwen3_reranker_p50_ms": qwen3["reranker"]["latency_p50_ms"],
            "bge_reranker_p50_ms": bge["reranker"]["latency_p50_ms"],
        },
    }

    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print("[DONE] Wrote", out_path, flush=True)
    print(json.dumps(report["summary"], indent=2, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
