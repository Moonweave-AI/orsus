"""Offline coverage of the V7 validation report and paired comparisons."""

from __future__ import annotations

import json

import pytest

import v7_validation_report as report
from comparison_protocols import memoryagentbench_native_grade
from conditions import (
    ALL_CONDITIONS,
    V7_OPENAI_READER_MODEL,
    V7_OPT_IN_CONDITIONS,
    V7_RELEASE_CONDITIONS,
    reader_tokenizer_settings,
)
from datasets_loader import EvalCluster, EvalQuestion
from eval_runner import (
    LEGACY_RETAIN_PROJECTION_PROTOCOL,
    RETAIN_PROJECTION_PROTOCOL,
    _reader_for_condition,
    _shared_snapshot_allowed,
    read_retain_projection,
    summarize_retain_projection,
)
from stats import fact_precision_recall, ndcg_at_k, paired_cluster_bootstrap


GRAPH_DEFAULTS = {"ppr_synonymy_max_neighbors": 3, "ppr_synonymy_max_entities": 64}


def _write_run(tmp_path, run, arm, *, score, clusters=2, model="reader", split="val"):
    folder = tmp_path / run
    folder.mkdir()
    manifest = {
        "run_id": run, "suite": "locomo", "split": split, "plan_freeze": None,
        "validation_manifest_sha256": "selection-pin",
        "conditions": [arm], "reader_model": model, "judge_model": "judge",
        "provider": "fixture", "strict_judge_prompt_sha256": "judge-pin",
        "bridge_storage_backend": "embedded", "bridge_model_roles": {"writer_llm": "writer"},
        "reader_prompt_by_condition": {arm: {"version": "v5", "sha256": "reader-pin"}},
        "bridge_engine_version": "v7" if arm.startswith("V7_") else "v6",
        "bridge_pipeline_version": "pipeline.v7.1" if arm.startswith("V7_") else None,
        "bridge_artifact_sha256": "fixture-digest" if arm.startswith("V7_") else None,
        "bridge_graph_defaults": GRAPH_DEFAULTS if arm.startswith("V7_") else None,
    }
    rows = [
        {
            "run_id": run, "condition_id": arm, "split": split,
            "cluster_id": f"participant-{i}", "question_id": f"q{i}", "task_type": "1:multi_hop",
            "question": "Fixture question?", "gold_answer": "Fixture answer", "must_abstain": False,
            "primary_score": float(score(i)), "primary_score_basis": "strict_judge",
            "reader_model_returned": model, "strict_judge_model_returned": "judge",
            "retrieval_latency_ms": 400, "retrieval_scope_phase": "first_query",
        }
        for i in range(clusters)
    ]
    (folder / "manifest.json").write_text(json.dumps(manifest))
    (folder / "summary.json").write_text(json.dumps({
        "run_id": run, "total_predictions": len(rows), "conditions": {arm: {"cost_and_latency": {}}},
    }))
    (folder / "predictions.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))


def test_report_pairs_matching_validation_and_leaves_latency_states_unmeasured(tmp_path):
    _write_run(tmp_path, "control", "V6_orsus_full", score=lambda _: 0)
    _write_run(tmp_path, "candidate", "V7_orsus_full", score=lambda i: i == 0)
    result = report.build_report(tmp_path, ["control", "candidate"])
    locomo = result["suites"]["locomo"]
    pair = locomo["paired"]["V6_orsus_full"]
    assert pair["strict_score_delta_pp"] == 50.0
    assert pair["question_count"] == 2
    assert pair["paired_history_bootstrap_ci95_pp"] is None
    assert pair["fresh_process_cold_warm_latency"] is None
    assert locomo["arms"]["V7_orsus_full"]["claim_faithfulness"] is None
    assert result["suites"]["longmemeval_s"] == {"arms": {}, "paired": {}}


def test_partial_full_preserves_question_coverage_and_raw_scores(tmp_path):
    _write_run(tmp_path, "control", "V7_raw_rag", score=lambda _: 1)
    _write_run(tmp_path, "candidate", "V7_orsus_full", score=lambda _: 1)
    artifact = tmp_path / "candidate" / "predictions.jsonl"
    rows = [json.loads(line) for line in artifact.read_text().splitlines()]
    partial = {"status": "partial", "reason": "unresolved_transition", "unresolved_transition_count": 2}
    complete = {"status": "complete"}
    rows[0].update(retain_projection=partial, cluster_retain_projection=partial)
    rows[1].update(retain_projection=complete, cluster_retain_projection=complete)
    artifact.write_text("".join(json.dumps(row) + "\n" for row in rows))

    suite = report.build_report(tmp_path, ["control", "candidate"])["suites"]["locomo"]
    full = suite["arms"]["V7_orsus_full"]
    assert full["strict_score"] is None
    assert full["retain_projection"] == {
        "total_questions": 2,
        "complete_questions": 1,
        "partial_questions": 1,
        "unspecified_questions": 0,
        "total_clusters": 2,
        "complete_clusters": 1,
        "partial_clusters": 1,
        "unspecified_clusters": 0,
        "unresolved_transition_count": 2,
        "reason": "unresolved_transition",
    }
    assert suite["arms"]["V7_raw_rag"]["strict_score"] == 1
    assert suite["arms"]["V7_raw_rag"]["questions"] == 2
    assert suite["paired"]["V7_raw_rag"]["status"] == "partial_retain_projection"
    assert suite["paired"]["V7_raw_rag"]["question_count"] == 2


def test_projection_protocol_requires_full_receipts_across_runtime_revisions(tmp_path):
    _write_run(tmp_path, "control", "V7_raw_rag", score=lambda _: 1)
    _write_run(tmp_path, "candidate", "V7_orsus_full", score=lambda _: 1)
    for name in ("control", "candidate"):
        path = tmp_path / name / "manifest.json"
        manifest = json.loads(path.read_text())
        manifest.update(
            bridge_pipeline_version="pipeline.next",
            bridge_retain_projection_protocol=RETAIN_PROJECTION_PROTOCOL,
        )
        path.write_text(json.dumps(manifest))

    suite = report.build_report(tmp_path, ["control", "candidate"])["suites"]["locomo"]
    full = suite["arms"]["V7_orsus_full"]
    assert full["strict_score"] is None
    assert full["retain_projection"]["reason"] == "missing_retain_projection"
    assert suite["arms"]["V7_raw_rag"]["strict_score"] == 1
    assert suite["paired"]["V7_raw_rag"]["status"] == "missing_retain_projection"

    path = tmp_path / "candidate" / "manifest.json"
    manifest = json.loads(path.read_text())
    manifest["bridge_retain_projection_protocol"] = "unsupported"
    path.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="Unknown Retain projection protocol"):
        report.build_report(tmp_path, ["control", "candidate"])


def test_v2_requires_atomic_source_coverage_and_keeps_v1_receipts_readable():
    legacy = {"status": "complete"}
    assert read_retain_projection(legacy, LEGACY_RETAIN_PROJECTION_PROTOCOL) == legacy
    with pytest.raises(ValueError, match="invalid Retain projection receipt"):
        read_retain_projection(legacy, RETAIN_PROJECTION_PROTOCOL)

    unknown = {
        "status": "unknown",
        "reason": "source_disposition_unknown",
        "source_coverage": {
            "expected_source_count": 3,
            "grounded_source_count": 1,
            "nonassertion_source_count": 1,
            "unsupported_source_count": 0,
            "unresolved_source_count": 0,
            "unknown_source_count": 1,
        },
    }
    rows = [
        {"cluster_id": "history", "retain_projection": unknown, "cluster_retain_projection": unknown}
        for _ in range(2)
    ]
    coverage = summarize_retain_projection(rows, RETAIN_PROJECTION_PROTOCOL)
    assert coverage["total_questions"] == coverage["unknown_questions"] == 2
    assert coverage["complete_questions"] == 0
    assert coverage["unknown_clusters"] == 1
    assert coverage["source_coverage"] == unknown["source_coverage"]
    assert coverage["reason"] == "source_disposition_unknown"

    invalid_counts = {**unknown, "source_coverage": {**unknown["source_coverage"], "expected_source_count": 1}}
    for invalid in (invalid_counts, {"status": "complete", "source_coverage": unknown["source_coverage"]}):
        with pytest.raises(ValueError, match="invalid Retain projection receipt"):
            read_retain_projection(invalid, RETAIN_PROJECTION_PROTOCOL)


@pytest.mark.parametrize("condition", ["V7_raw_rag", "V7_orsus_full"])
def test_reader_budget_requires_pinned_encoding_and_bounded_counts(condition):
    encoding, measurement = reader_tokenizer_settings(condition, "openai", V7_OPENAI_READER_MODEL)
    manifest = {
        "provider": "openai",
        "reader_model": V7_OPENAI_READER_MODEL,
        "reader_token_measurement": measurement,
        "condition_overrides": {
            condition: {"reader_tokenizer": encoding, "context_pack_budget_tokens": 48000},
        },
    }
    row = {
        "condition_id": condition,
        "context_pack_tokens": 48000,
        "context_pack_token_measurement": measurement,
    }
    assert report._reader_budget(manifest, [row])["verified_encoded_text"]
    row["context_pack_tokens"] = 48001
    assert not report._reader_budget(manifest, [row])["verified_encoded_text"]
    row["context_pack_tokens"] = 48000
    row["context_pack_token_measurement"] = "estimated:conservative-cjk"
    assert not report._reader_budget(manifest, [row])["verified_encoded_text"]


def test_report_with_many_histories_bootstraps_pairs(tmp_path):
    _write_run(tmp_path, "control", "V6_orsus_full", score=lambda _: 0, clusters=10)
    _write_run(tmp_path, "candidate", "V7_orsus_full", score=lambda i: i < 7, clusters=10)
    pair = report.build_report(tmp_path, ["control", "candidate"])["suites"]["locomo"]["paired"]["V6_orsus_full"]
    assert pair["history_group_count"] == 10
    assert pair["paired_history_bootstrap_ci95_pp"][0] < pair["strict_score_delta_pp"]
    assert pair["paired_history_bootstrap_ci95_pp"][1] > pair["strict_score_delta_pp"]


def test_report_rejects_reader_mismatch_and_unpaired_questions(tmp_path):
    _write_run(tmp_path, "control", "V6_orsus_full", score=lambda _: 0)
    _write_run(tmp_path, "wrong-model", "V7_orsus_full", score=lambda _: 0, model="another")
    _write_run(tmp_path, "missing-question", "V7_orsus_full", score=lambda _: 0, clusters=1)
    comparison = report.build_report(tmp_path, ["control", "wrong-model"])["suites"]["locomo"]["paired"]["V6_orsus_full"]
    assert comparison["status"] == "incompatible"
    comparison = report.build_report(tmp_path, ["control", "missing-question"])["suites"]["locomo"]["paired"]["V6_orsus_full"]
    assert comparison["status"] == "unpaired_selection"


def test_report_rejects_frozen_manifest_before_reading_predictions(tmp_path, monkeypatch):
    folder = tmp_path / "fixture"
    folder.mkdir()
    (folder / "manifest.json").write_text('{"split": "held_out_test"}')
    original = report.Path.read_bytes

    def guard(self):
        if self.name == "predictions.jsonl":
            pytest.fail("report opened frozen predictions")
        return original(self)

    monkeypatch.setattr(report.Path, "read_bytes", guard)
    with pytest.raises(ValueError, match="outside the six-suite validation protocol"):
        report.build_report(tmp_path, ["fixture"])


def test_versioned_conditions_preserve_the_shared_reader_and_budgets():
    full = ALL_CONDITIONS["V7_orsus_full"]
    raw = ALL_CONDITIONS["V7_raw_rag"]
    assert _reader_for_condition("openai", full, "auto") == _reader_for_condition("openai", raw, "auto")
    assert full.pipeline_overrides["engine_version"] == "v7"
    assert "ppr_mode" not in full.pipeline_overrides
    assert "ppr_synonymy_max_neighbors" not in full.pipeline_overrides
    assert raw.pipeline_overrides == dict(full.pipeline_overrides, consolidation_mode="disabled")
    without_log = ALL_CONDITIONS["V7_no_log_in_context"].pipeline_overrides
    assert without_log["observation_log_context_tokens"] == 0
    assert without_log["context_pack_budget_tokens"] == full.pipeline_overrides["context_pack_budget_tokens"]
    assert not _shared_snapshot_allowed([full, raw])
    assert _shared_snapshot_allowed([full, ALL_CONDITIONS["V7_no_ppr"]])
    assert not _shared_snapshot_allowed([full, ALL_CONDITIONS["V7_no_session_scenes"]])


def test_opt_in_controls_preserve_the_release_conditions():
    release = {condition.condition_id for condition in V7_RELEASE_CONDITIONS}
    opt_in = {condition.condition_id for condition in V7_OPT_IN_CONDITIONS}
    assert len(release) == 6
    assert not release & opt_in
    assert opt_in == {
        "V7_no_passages", "V7_no_observer_context", "V7_stateless_verifier", "V7_reader_v4",
        "V7_small_context", "V7_single_fact_seed", "V7_no_passage_seeds", "V7_no_synonym_edges", "V7_immediate_fold",
    }
    full = ALL_CONDITIONS["V7_orsus_full"]
    reader_control = ALL_CONDITIONS["V7_reader_v4"]
    assert _reader_for_condition("openai", reader_control, "v5")[1] == "v4"
    assert _shared_snapshot_allowed([full, reader_control])


def test_reader_prompt_pair_requires_identical_presented_evidence(tmp_path):
    full = "V7_orsus_full"
    reader_control = "V7_reader_v4"
    _write_run(tmp_path, "full", full, score=lambda _: 1)
    _write_run(tmp_path, "control", reader_control, score=lambda _: 0)
    cm, _, candidate = report._load_run(tmp_path, "full")
    bm, _, control = report._load_run(tmp_path, "control")
    cm["condition_overrides"] = {full: {"max_context_tokens": 12000}}
    bm["condition_overrides"] = {reader_control: {"max_context_tokens": 12000, "reader_prompt_version": "v4"}}
    bm["reader_prompt_by_condition"][reader_control] = {"version": "v4", "sha256": "v4-fixture"}
    for row in [*candidate, *control]:
        row.update(context_text="Same rendered evidence", presented_source_ids=["one"])
    paired = report._compare("locomo", (cm, candidate), (bm, control))
    assert paired["reader_prompt_only"]
    assert paired["strict_score_delta_pp"] == 100
    bm["bridge_graph_defaults"] = {**GRAPH_DEFAULTS, "ppr_synonymy_max_entities": 32}
    assert report._compare("locomo", (cm, candidate), (bm, control)) == {
        "status": "incompatible", "settings": ["bridge_graph_defaults"],
    }
    bm["bridge_graph_defaults"] = GRAPH_DEFAULTS
    bm["bridge_pipeline_version"] = "pipeline.v7"
    assert report._compare("locomo", (cm, candidate), (bm, control)) == {
        "status": "incompatible", "settings": ["bridge_pipeline_version"],
    }
    bm["bridge_pipeline_version"] = cm["bridge_pipeline_version"]
    control[0]["context_text"] = "Different rendered evidence"
    rejected = report._compare("locomo", (cm, candidate), (bm, control))
    assert rejected["status"] == "unpaired_reader_context"


def test_v7_rejects_frozen_request_before_opening_plan_or_data(monkeypatch, capsys):
    import sys
    import eval_runner

    monkeypatch.setattr(sys, "argv", [
        "eval_runner.py", "--suite", "locomo", "--split", "held_out_test",
        "--conditions", "V7_orsus_full", "--plan-freeze", "never-opened.json",
    ])
    monkeypatch.setattr(eval_runner, "load_run_freeze", lambda *a: pytest.fail("opened freeze"))
    monkeypatch.setattr(eval_runner, "load_suite_clusters", lambda *a, **k: pytest.fail("opened data"))
    with pytest.raises(SystemExit, match="2"):
        eval_runner.main()
    assert "Use v7_release.py run for V7 frozen" in capsys.readouterr().err


@pytest.mark.parametrize("failure", ["before_reader", "bridge_timeout", "reader_timeout", "tampered_bridge"])
def test_v7_validation_resume_requires_confirmed_bridge_and_no_submitted_reader(monkeypatch, tmp_path, failure):
    import sys
    import eval_runner

    question = EvalQuestion(
        "q", "cluster", "locomo", "val", "1:multi_hop", "en", "fixture", "copper",
        "2026-12-01T00:01:00Z", "2026-12-01T00:01:00Z", "2026-12-01T00:01:00Z",
    )
    cluster = EvalCluster("cluster", "locomo", "val", "fixture", ["fixture"], [], [question])
    args = [
        "eval_runner.py", "--suite", "locomo", "--split", "val", "--allow-unfrozen-pilot",
        "--provider", "openai", "--conditions", "V7_orsus_full", "--bridge-url", "http://bridge.test", "--run-id", "test",
    ]
    calls = []
    encoding = "gpt-tokenizer@4.1.2:o200k_base"

    def fake_http(url, payload, **kwargs):
        if url.endswith("/health"):
            return 200, {
                "engine_version": "v7", "storage_backend": "embedded", "reader_tokenizer": encoding,
                "pipeline_version": "pipeline.v7.1", "engine_artifact_sha256": "fixture-digest",
                "graph_defaults": GRAPH_DEFAULTS,
            }, 1
        calls.append(url)
        assert kwargs["max_retries"] == 1
        if url.endswith("/reader") or failure == "bridge_timeout":
            raise TimeoutError("fixture timeout after submission")
        assert payload["overrides"]["reader_tokenizer"] == "o200k_base"
        return 200, {
            "questions": [{
                "question_id": "q", "context_text": "fresh copper", "context_pack_tokens": 5,
                "context_pack_token_measurement": encoding,
            }],
            "storage_backend": "embedded",
        }, 1

    def failed_reader(**kwargs):
        if failure == "reader_timeout":
            eval_runner.http_json("http://fixture.test/reader", {"model": kwargs["model"]})
        raise RuntimeError("fixture local error before reader dispatch")

    monkeypatch.setattr(eval_runner, "REPORTS_DIR", tmp_path)
    monkeypatch.setattr(eval_runner, "load_dotenv_secrets", lambda: {"OPENAI_API_KEY": "fixture"})
    monkeypatch.setattr(eval_runner, "load_suite_clusters", lambda *a, **k: [cluster])
    monkeypatch.setattr(eval_runner, "_http_json", fake_http)
    monkeypatch.setattr(eval_runner, "call_llm_chat", failed_reader)
    monkeypatch.setattr(sys, "argv", args)
    with pytest.raises((RuntimeError, TimeoutError), match="fixture (local error|timeout)"):
        eval_runner.main()
    prior_calls = len(calls)
    assert prior_calls == (2 if failure == "reader_timeout" else 1)
    receipt_path, = (tmp_path / "test" / "checkpoints").glob("receipts__*.jsonl")
    receipts = [json.loads(line) for line in receipt_path.read_text().splitlines()]
    assert receipts[-1]["state"] == ("unknown_outcome" if failure.endswith("_timeout") else "received")
    if failure == "tampered_bridge":
        bridge_checkpoint, = (tmp_path / "test" / "checkpoints").glob("bridge__*.json")
        bridge_checkpoint.write_text('{}')

    monkeypatch.setattr(sys, "argv", [*args, "--resume"])
    monkeypatch.setattr(eval_runner, "call_llm_chat", lambda **kwargs: {
        "content": "copper", "prompt_tokens": 5, "completion_tokens": 1,
        "estimated_usd": 0.0, "latency_ms": 1.0, "model_returned": kwargs["model"], "cache_hit": False,
    })
    if failure != "before_reader":
        with pytest.raises(RuntimeError, match="without repeating a submitted request"):
            eval_runner.main()
        assert len(calls) == prior_calls
        assert not (tmp_path / "test" / "predictions.jsonl").exists()
        return
    assert eval_runner.main() == 0
    assert len(calls) == prior_calls
    artifact = tmp_path / "test" / "predictions.jsonl"
    prediction = json.loads(artifact.read_text())
    assert prediction["context_text"] == "fresh copper"
    assert prediction["context_pack_token_measurement"] == encoding
    manifest = json.loads((tmp_path / "test" / "manifest.json").read_text())
    assert manifest["bridge_graph_defaults"] == GRAPH_DEFAULTS
    assert manifest["bridge_pipeline_version"] == "pipeline.v7.1"


def test_native_mab_metrics_keep_event_element_recall_and_alias_matching_distinct():
    question = EvalQuestion(
        question_id="q", cluster_id="history", dataset_name="memoryagentbench_Accurate_Retrieval",
        split="val", task_type="EventQA", language="en", question="fixture", gold_answer="fixture",
        permitted_observation_cutoff="", as_of_valid_time="", as_of_recorded_time="",
        metadata={"source": "eventqa_fixture", "raw_answers": ["Copper", "Tin"]},
    )
    assert memoryagentbench_native_grade(question, "I saw copper") == {"metric": "eventqa_recall", "score": 0.0}
    assert memoryagentbench_native_grade(question, "TIN and COPPER") == {"metric": "eventqa_recall", "score": 1.0}
    question.metadata["source"] = "ruler_qa_fixture"
    assert memoryagentbench_native_grade(question, "The copper.") == {"metric": "substring_exact_match", "score": 1.0}


def test_metrics_unavailable_or_zero_when_denominators_require_it():
    assert ndcg_at_k({"memory": 3}, ["memory", "memory", "memory"], 3) == 1.0
    assert fact_precision_recall(0, 4, 0, 2)["f1_fact"] == 0.0
    result = paired_cluster_bootstrap({"same": [1.0, 1.0]}, {"same": [0.0, 0.0]})
    assert result["diff_a_minus_b"] == 1.0
    assert result["ci_95"] is None
    assert result["p_value_two_sided"] is None
