"""Verify the metered reader control against synthetic issued evidence."""

from __future__ import annotations

import hashlib
import json

import pytest

import v7_reader_rescore as rescore
from conditions import ALL_CONDITIONS, V7_OPENAI_READER_MODEL
from datasets_loader import EvalCluster, EvalQuestion
from validation_receipts import _digest

TS = "2026-12-01T00:01:00Z"
MODEL = V7_OPENAI_READER_MODEL
MEASUREMENT = "gpt-tokenizer@4.1.2:o200k_base"


def _write(path, value):
    path.write_text(json.dumps(value) + "\n", encoding="utf-8")


@pytest.fixture
def source(tmp_path, monkeypatch):
    source_dir = tmp_path / "full"
    checkpoints = source_dir / "checkpoints"
    checkpoints.mkdir(parents=True)
    monkeypatch.setattr(rescore.runner, "REPORTS_DIR", tmp_path)
    question = EvalQuestion("q", "cluster", "locomo", "val", "category", "en", "fixture", "copper", TS, TS, TS)
    cluster = EvalCluster("cluster", "locomo", "val", "fixture", ["fixture"], [], [question])
    monkeypatch.setattr(rescore.runner, "load_suite_clusters", lambda *args: [cluster])
    monkeypatch.setattr(rescore.runner, "load_dotenv_secrets", lambda: {"OPENAI_API_KEY": "fixture"})
    key = hashlib.sha256(b"cluster").hexdigest()
    item = {
        "question_id": "q", "context_text": "copper occurs", "presented_source_ids": ["session"],
        "context_pack_tokens": 2, "context_pack_token_measurement": MEASUREMENT,
    }
    pack = {"storage_backend": "pg", "questions": [item]}
    pack_path = checkpoints / f"bridge__{rescore.FULL}__{key}.json"
    _write(pack_path, pack)
    intent = {"phase": "bridge", "request": 1, "request_sha256": "request-hash"}
    records = [
        {"state": "requested", **intent},
        {"state": "received", "http_status": 200, "response_sha256": _digest(pack), **intent},
    ]
    (checkpoints / f"receipts__{rescore.FULL}__{key}.jsonl").write_text(
        "".join(json.dumps(record) + "\n" for record in records), encoding="utf-8",
    )
    _write(source_dir / "manifest.json", {
        "run_id": "full", "suite": "locomo", "split": "val", "seed": 1, "plan_freeze": None,
        "conditions": [rescore.FULL, rescore.RAW], "shared_snapshot_arms": False,
        "validation_manifest_sha256": hashlib.sha256(rescore.VAL_MANIFEST_PATH.read_bytes()).hexdigest(),
        "bridge_engine_version": "v7", "bridge_artifact_sha256": "bridge", "bridge_storage_backend": "pg",
        "bridge_model_roles": {"writer": "fixture"}, "bridge_model_bindings": {"writer": "fixture"},
        "reader_prompt_by_condition": {rescore.FULL: rescore._prompt(rescore.FULL, "v5")},
        "strict_judge_prompt_sha256": hashlib.sha256(rescore.runner.JUDGE_SYSTEM_PROMPT.encode()).hexdigest(),
        "provider": "openai", "reader_model": MODEL, "judge_model": MODEL, "reader_token_measurement": MEASUREMENT,
        "condition_overrides": {rescore.FULL: rescore.runner._bridge_overrides(
            ALL_CONDITIONS[rescore.FULL], "openai", MODEL,
        )},
    })
    full = {
        **item, "run_id": "full", "condition_id": rescore.FULL, "cluster_id": "cluster", "split": "val",
        "question": "fixture", "gold_answer": "copper", "task_type": "category", "must_abstain": False,
        "primary_score": 1.0, "primary_score_basis": "strict_judge",
        "reader_model_returned": MODEL, "strict_judge_model_returned": MODEL,
        "source_context_sha256": hashlib.sha256(b"").hexdigest(),
    }
    raw = {**full, "condition_id": rescore.RAW, "context_text": "raw answer text"}
    (source_dir / "predictions.jsonl").write_text(
        "".join(json.dumps(row) + "\n" for row in (full, raw)), encoding="utf-8",
    )
    _write(source_dir / "summary.json", {
        "run_id": "full", "total_predictions": 2, "conditions": {rescore.FULL: {"cost_and_latency": {
            "construction": {"estimated_usd": 0.12}, "retrieval": {"estimated_usd": 0.03},
            "maintenance": {"estimated_usd": 0},
        }}},
    })
    return pack_path


def test_rescore_reuses_pack_and_records_original_cost_once(source, monkeypatch):
    requests = []

    def transport(url, payload, **kwargs):
        assert url == "https://api.openai.com/v1/chat/completions"
        assert kwargs["max_retries"] == 1
        requests.append(payload)
        content = '{"verdict":"correct"}' if "response_format" in payload else "copper"
        return 200, {
            "model": MODEL, "usage": {"prompt_tokens": 10, "completion_tokens": 2},
            "choices": [{"message": {"content": content}}],
        }, 10

    monkeypatch.setattr(rescore.runner, "_http_json", transport)
    output = rescore.rescore("full", resume=False)
    assert len(requests) == 2
    assert "copper occurs" in requests[0]["messages"][1]["content"]
    assert hashlib.sha256(requests[0]["messages"][0]["content"].encode()).hexdigest() == rescore._prompt(
        rescore.CONTROL, "v4",
    )["sha256"]
    summary = json.loads((output / "summary.json").read_bytes())
    assert summary["paired"]["reader_prompt_only"]
    assert summary["paired"]["reader_text_budget_matched"]
    costs = summary["conditions"][rescore.CONTROL]
    assert costs["source_construction_and_retrieval"]["construction"]["estimated_usd"] == 0.12
    assert costs["cost_and_latency"]["generation"]["estimated_usd"] > 0
    assert costs["cost_and_latency"]["judge"]["estimated_usd"] > 0
    with pytest.raises(ValueError, match="already exists"):
        rescore.rescore("full", resume=True)
    assert len(requests) == 2


def test_rescore_blocks_tampered_pack_before_requests(source, monkeypatch):
    pack = json.loads(source.read_bytes())
    pack["questions"][0]["context_text"] = "tampered"
    _write(source, pack)
    monkeypatch.setattr(rescore.runner, "_http_json", lambda *args, **kwargs: pytest.fail("unexpected transport"))
    with pytest.raises(ValueError, match="matching successful response receipt"):
        rescore.rescore("full", resume=False)


def test_rescore_blocks_resending_uncertain_reader_request(source, monkeypatch):
    calls = []

    def transport(*args, **kwargs):
        calls.append(args)
        raise TimeoutError("fixture timeout after submission")

    monkeypatch.setattr(rescore.runner, "_http_json", transport)
    with pytest.raises(TimeoutError, match="fixture timeout"):
        rescore.rescore("full", resume=False)
    with pytest.raises(RuntimeError, match="without repeating a submitted request"):
        rescore.rescore("full", resume=True)
    assert len(calls) == 1
