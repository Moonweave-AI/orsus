"""Synthetic regressions for frozen selection and request replay."""

from __future__ import annotations

import json

import pytest

from datasets_loader import CausalObservation, EvalCluster, EvalQuestion
from v7_release import RequestJournal, _exclusive_json, _seal_inputs
from v7_release_selection import build_development_index, historical_release_exclusions, select_final_suite

_CLOCK = "2026-01-01T00:00:00Z"
_BUDGET = {"total_estimate_limit": 1.0, "bridge_reservation": 0.6, "model_reservation": 0.02}


def _cluster(split: str, cluster_id: str, question_id: str, text: str, session: str, question: str = "Fixture QA?") -> EvalCluster:
    observation = CausalObservation(
        f"{cluster_id}:o", "scope", text, _CLOCK, _CLOCK, metadata={"session_id": session},
    )
    query = EvalQuestion(
        question_id, cluster_id, "fixture", split, "1:multi_hop", "en", question, "fixture", _CLOCK, _CLOCK, _CLOCK,
    )
    return EvalCluster(cluster_id, "fixture", split, "scope", ["scope"], [observation], [query])


def test_final_excludes_development_sources_and_cross_alias_questions() -> None:
    development = build_development_index({
        "longmemeval_oracle": [_cluster("val", "dev", "original-q", "Archived source", "source-1")],
    })
    cases = [
        _cluster("held_out_test", "aliased-q", "original-q", "New source", "source-2", question="Different wording"),
        _cluster("held_out_test", "aliased-session", "q2", "Paraphrased text", "source-1", question="Distinct question?"),
        _cluster("held_out_test", "copied-source", "q3", " Archived  source! ", "source-3", question="Another question?"),
        _cluster("held_out_test", "fresh", "q4", "Unique text", "source-4", question="Fresh question?"),
    ]
    result = select_final_suite("longmemeval_s", cases, development, 17, None, None)
    assert result["excluded_questions"] == {"development_source": 2, "development_question": 1}
    assert [row["cluster_id"] for row in result["selected"]] == ["fresh"]


def test_interrupted_selection_never_reopens_corpus(tmp_path, monkeypatch) -> None:
    import v7_release

    _exclusive_json(tmp_path / "selection-started.json", {"plan_sha256": "fixture"})
    monkeypatch.setattr(v7_release.runner, "load_suite_clusters", lambda *a, **k: pytest.fail("opened corpus again"))
    with pytest.raises(RuntimeError, match="started without a sealed result"):
        _seal_inputs({}, tmp_path / "sealed-inputs.json", "fixture")


def test_archived_release_labels_exclude_shared_history(tmp_path) -> None:
    directory = tmp_path / "synthetic_previous_release"
    directory.mkdir()
    (directory / "manifest.json").write_text('{"suite":"longmemeval_s","split":"held_out_test"}')
    archived = {"dataset_name": "longmemeval_s_cleaned", "question_id": "old", "cluster_id": "used", "question": "Archived question?"}
    (directory / "predictions.jsonl").write_text(json.dumps(archived) + "\n")
    exclusions, audit = historical_release_exclusions(tmp_path, {"questions": [], "sources": []})
    candidate = _cluster("held_out_test", "used", "new", "Distinct text", "session", question="New phrasing?")
    result = select_final_suite("longmemeval_s", [candidate], exclusions, 17, None, None)
    assert audit["recognized_prediction_rows"] == 1
    assert not result["selected"]
    assert result["excluded_questions"] == {"development_source": 1}


def test_duplicate_observation_id_rejects_source() -> None:
    candidate = _cluster("held_out_test", "one", "one-q", "Fixture text", "session")
    candidate.observations.append(candidate.observations[0])
    with pytest.raises(ValueError, match="Duplicate cluster, question or observation identity"):
        select_final_suite("longmemeval_s", [candidate], {"questions": [], "sources": []}, 17, None, None)


def test_transport_replays_success_and_never_retries_unknown_dispatch(tmp_path) -> None:
    model_url = "https://api.openai.com/v1/chat/completions"
    model_payload = {"model": "gpt-4.1-mini-2025-04-14", "messages": []}
    calls = []

    def success():
        calls.append("success")
        return 200, {"usage": {"prompt_tokens": 10, "completion_tokens": 1}}, 1.0

    def interrupted():
        calls.append("interrupted")
        raise TimeoutError("ambiguous wire outcome")

    journal = RequestJournal(tmp_path, _BUDGET)
    journal.start_cluster("fixture")
    assert journal.dispatch(model_url, model_payload, success)[0] == 200
    with pytest.raises(TimeoutError, match="ambiguous wire outcome"):
        journal.dispatch(model_url, model_payload, interrupted)

    resumed = RequestJournal(tmp_path, _BUDGET)
    resumed.start_cluster("fixture")
    assert resumed.dispatch(model_url, model_payload, success)[0] == 200
    with pytest.raises(RuntimeError, match="Outcome unknown"):
        resumed.dispatch(model_url, model_payload, interrupted)
    assert calls == ["success", "interrupted"]


def test_transport_stops_before_dispatch_when_budget_cannot_reserve(tmp_path) -> None:
    journal = RequestJournal(tmp_path, {**_BUDGET, "total_estimate_limit": 0.5})
    journal.start_cluster("fixture")
    with pytest.raises(ValueError, match="frozen evaluation budget"):
        journal.dispatch(
            "http://127.0.0.1:9000/eval/run_cluster", {}, lambda: pytest.fail("dispatched without a reservation"),
        )
