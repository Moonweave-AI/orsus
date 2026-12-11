"""Real local <=3B model worker integration tests (no mocks for core inference)."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

from fastapi.testclient import TestClient

WORKER_DIR = Path(__file__).resolve().parent.parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from app import create_app  # noqa: E402
from worker_config import (  # noqa: E402
    MDEBERTA_NLI_MODEL_ID,
    PINNED_MODEL_REVISIONS,
    QWEN3_EMBEDDING_MODEL_ID,
    QWEN3_RERANKER_MODEL_ID,
    WorkerSettings,
)


def _dot(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def _norm(v: list[float]) -> float:
    return math.sqrt(sum(x * x for x in v))


def test_real_local_models_end_to_end() -> None:
    app = create_app(WorkerSettings.from_env())
    client = TestClient(app)

    health = client.get("/internal/health")
    assert health.status_code == 200
    health_data = health.json()
    assert health_data["status"] == "ok"
    assert health_data["device"] in ("mps", "cuda", "cpu")
    print("\n[HEALTH INITIAL]", json.dumps(health_data, ensure_ascii=False))

    # 1. Qwen/Qwen3-Embedding-0.6B: 1024-dim, last-token pooling, paired query vs doc protocol, MRL, Chinese+English
    q_resp = client.post(
        "/internal/embed",
        json={
            "request_id": "smoke-emb-q",
            "model": QWEN3_EMBEDDING_MODEL_ID,
            "role": "query",
            "texts": [
                "项目 Atlas 目前主要使用什么编程语言？",
                "What database extension provides BM25 full-text search?",
            ],
        },
    )
    assert q_resp.status_code == 200, q_resp.text
    q_data = q_resp.json()
    assert q_data["model_revision"] == PINNED_MODEL_REVISIONS[QWEN3_EMBEDDING_MODEL_ID]
    assert q_data["pooling"] == "last_valid_token"
    assert q_data["dimensions"] == 1024
    assert len(q_data["vectors"]) == 2
    assert all(len(v) == 1024 for v in q_data["vectors"])
    assert all(math.isfinite(x) for v in q_data["vectors"] for x in v)
    assert all(abs(_norm(v) - 1.0) < 1e-3 for v in q_data["vectors"])

    d_resp = client.post(
        "/internal/embed",
        json={
            "request_id": "smoke-emb-d",
            "model": QWEN3_EMBEDDING_MODEL_ID,
            "role": "document",
            "texts": [
                "[project] Atlas\n[fact] 项目 Atlas 自 2026-11-01 起主要使用 Rust，旧 Python 分析脚本保留。",
                "ParadeDB pg_search provides native BM25 full-text ranking inside PostgreSQL.",
                "今天下午天气晴朗，适合去公园散步。",
            ],
        },
    )
    assert d_resp.status_code == 200, d_resp.text
    d_data = d_resp.json()
    assert d_data["embedding_space_id"] == q_data["embedding_space_id"]

    # Relevance check: query 0 (Atlas language) > irrelevant doc 2; query 1 (BM25) > irrelevant doc 2
    sim_q0_d0 = _dot(q_data["vectors"][0], d_data["vectors"][0])
    sim_q0_d2 = _dot(q_data["vectors"][0], d_data["vectors"][2])
    sim_q1_d1 = _dot(q_data["vectors"][1], d_data["vectors"][1])
    sim_q1_d2 = _dot(q_data["vectors"][1], d_data["vectors"][2])
    print(f"[EMBED] sim(q0,d0)={sim_q0_d0:.4f} vs sim(q0,d2)={sim_q0_d2:.4f} | sim(q1,d1)={sim_q1_d1:.4f} vs sim(q1,d2)={sim_q1_d2:.4f} | latency={d_data['latency_ms']}ms")
    assert sim_q0_d0 > sim_q0_d2 + 0.15
    assert sim_q1_d1 > sim_q1_d2 + 0.15

    # Paired encoding difference check: same text encoded as query vs document MUST differ!
    same_text = "项目 Atlas 目前主要使用 Rust。"
    as_q = client.post(
        "/internal/embed",
        json={"request_id": "pair-q", "role": "query", "texts": [same_text]},
    ).json()["vectors"][0]
    as_d = client.post(
        "/internal/embed",
        json={"request_id": "pair-d", "role": "document", "texts": [same_text]},
    ).json()["vectors"][0]
    pair_cos = _dot(as_q, as_d)
    print(f"[EMBED PAIRED] cos(query_enc, doc_enc)={pair_cos:.4f} (<0.999 verifies distinct query instruction)")
    assert pair_cos < 0.999

    # MRL truncate_dim + re-normalization check (MATH-076)
    mrl_resp = client.post(
        "/internal/embed",
        json={
            "request_id": "smoke-mrl",
            "role": "document",
            "texts": [same_text],
            "truncate_dim": 512,
        },
    )
    assert mrl_resp.status_code == 200, mrl_resp.text
    mrl_data = mrl_resp.json()
    assert mrl_data["dimensions"] == 512
    assert mrl_data["raw_dimensions"] == 1024
    assert mrl_data["embedding_space_id"] != q_data["embedding_space_id"]
    assert abs(_norm(mrl_data["vectors"][0]) - 1.0) < 1e-3

    # Empty text MUST be rejected with 422
    empty_resp = client.post(
        "/internal/embed",
        json={"request_id": "smoke-empty", "role": "document", "texts": ["   "]},
    )
    assert empty_resp.status_code == 422

    # Extra unknown field MUST be rejected (Pydantic extra='forbid')
    extra_resp = client.post(
        "/internal/embed",
        json={"request_id": "smoke-extra", "role": "document", "texts": ["hello"], "unexpected": 1},
    )
    assert extra_resp.status_code == 422

    # 2. Qwen/Qwen3-Reranker-0.6B: true yes/no cross-encoder logit difference (MATH-078)
    rerank_resp = client.post(
        "/internal/rerank",
        json={
            "request_id": "smoke-rerank",
            "query": "项目上次为何从 Python 改为 Rust？",
            "candidates": [
                {"id": "ep-irrelevant", "text": "周末晚餐大家吃了川菜火锅。"},
                {"id": "ep-partial", "text": "用户决定迁移项目语言，但本段未给出具体原因。"},
                {"id": "ep-relevant", "text": "用户明确说明部署体积和冷启动延迟是从 Python 迁移到 Rust 的原因。"},
            ],
            "budget": {"max_pair_tokens": 512, "deadline_ms": 5000},
        },
    )
    assert rerank_resp.status_code == 200, rerank_resp.text
    rr_data = rerank_resp.json()
    assert rr_data["model_revision"] == PINNED_MODEL_REVISIONS[QWEN3_RERANKER_MODEL_ID]
    assert rr_data["score_type"] == "raw_logit_difference"
    items = rr_data["items"]
    print("[RERANK]", [(i["id"], round(i["raw_score"], 3), round(i["sigmoid_score"], 4)) for i in items], f"latency={rr_data['latency_ms']}ms")
    assert items[0]["id"] == "ep-relevant"
    assert items[-1]["id"] == "ep-irrelevant"
    assert items[0]["raw_score"] > items[-1]["raw_score"] + 2.0
    # Verify exact MATH-078 identity: sigmoid(yes_logit - no_logit) == sigmoid_score
    for it in items:
        assert abs((it["yes_logit"] - it["no_logit"]) - it["raw_score"]) < 1e-4
        expected_sig = 1.0 / (1.0 + math.exp(-it["raw_score"]))
        assert abs(it["sigmoid_score"] - expected_sig) < 1e-5

    # Verify truncated_ids tracking when candidate exceeds max_pair_tokens
    long_text = "项目架构变更说明与性能评测细节 " * 120
    trunc_resp = client.post(
        "/internal/rerank",
        json={
            "request_id": "smoke-rerank-trunc",
            "query": "架构变更",
            "candidates": [
                {"id": "short-1", "text": "短文本"},
                {"id": "long-1", "text": long_text},
            ],
            "budget": {"max_pair_tokens": 128},
        },
    )
    assert trunc_resp.status_code == 200
    assert "long-1" in trunc_resp.json()["truncated_ids"]
    assert "short-1" not in trunc_resp.json()["truncated_ids"]

    # 3. MoritzLaurer/mDeBERTa-v3-base-mnli-xnli: dynamic id2label + entailment/contradiction/neutral
    nli_resp = client.post(
        "/internal/nli",
        json={
            "request_id": "smoke-nli",
            "model": MDEBERTA_NLI_MODEL_ID,
            "pairs": [
                {
                    "id": "p-entail",
                    "premise": "项目 Atlas 从 2026 年 11 月起改用 Rust 作为主力开发语言。",
                    "hypothesis": "项目 Atlas 现在使用 Rust 开发。",
                },
                {
                    "id": "p-contra",
                    "premise": "用户明确表示不再使用 Python，而且讨厌在生产环境中用 Python。",
                    "hypothesis": "用户非常喜欢在生产环境中使用 Python。",
                },
                {
                    "id": "p-neutral",
                    "premise": "用户今天在会议上讨论了 PostgreSQL 索引迁移方案。",
                    "hypothesis": "用户明天打算坐高铁去上海出差。",
                },
            ],
        },
    )
    assert nli_resp.status_code == 200, nli_resp.text
    nli_data = nli_resp.json()
    assert nli_data["model_revision"] == PINNED_MODEL_REVISIONS[MDEBERTA_NLI_MODEL_ID]
    assert set(v.lower() for v in nli_data["id2label_raw"].values()) == {"entailment", "neutral", "contradiction"}
    by_id = {it["id"]: it for it in nli_data["items"]}
    print(
        "[NLI]",
        {k: (v["label"], {lk: round(lv, 3) for lk, lv in v["probabilities"].items()}) for k, v in by_id.items()},
        f"latency={nli_data['latency_ms']}ms",
    )
    assert by_id["p-entail"]["label"] == "entailment"
    assert by_id["p-contra"]["label"] == "contradiction"
    assert by_id["p-neutral"]["label"] == "neutral"

    # 4. Exact tokenizer endpoint (MATH-079)
    tok_resp = client.post(
        "/internal/tokenize",
        json={"model": QWEN3_EMBEDDING_MODEL_ID, "texts": ["hello world", "中文记忆系统"]},
    )
    assert tok_resp.status_code == 200
    assert tok_resp.json()["total_tokens"] == sum(tok_resp.json()["token_counts"])

    # 5. Multimodal honest capability probe
    mm_resp = client.post(
        "/internal/multimodal",
        json={"request_id": "smoke-mm-probe", "operation": "probe"},
    )
    assert mm_resp.status_code == 200
    mm_caps = mm_resp.json()["capabilities"]
    assert len(mm_caps) == 4
    assert {c["adapter"] for c in mm_caps} == {"vl_embed", "vl_rerank", "asr_whisper", "ocr"}

    # 6. Inspect /internal/models & final memory snapshot
    models_resp = client.get("/internal/models")
    assert models_resp.status_code == 200
    models_data = models_resp.json()
    print("[FINAL MEMORY]", json.dumps(models_data["memory"], ensure_ascii=False))
    loaded_ids = [m["model_id"] for m in models_data["models"] if m["loaded"]]
    print("[LOADED MODELS]", loaded_ids)
    assert QWEN3_EMBEDDING_MODEL_ID in loaded_ids
    assert QWEN3_RERANKER_MODEL_ID in loaded_ids
    assert MDEBERTA_NLI_MODEL_ID in loaded_ids
