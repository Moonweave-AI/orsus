"""Check cluster-isolated, redacted terminal failures without contacting a provider."""

from __future__ import annotations

import json

import pytest

import summarize_validation_receipts as report
from validation_receipts import safe_http_failure, validation_receipt_stream


def test_failed_cluster_receipts_are_redacted_and_cannot_be_replayed(tmp_path, monkeypatch):
    checkpoints = tmp_path / "fixture" / "checkpoints"
    checkpoints.mkdir(parents=True)
    (checkpoints / "settings.json").write_text('{"split":"val","bridge_engine_version":"v7"}')
    monkeypatch.setattr(report, "RUNS_DIR", tmp_path)
    reasons = (
        ("reconciliation", "duplicate_mutation", "$/decisions/private-source/target_ref", "$"),
        ("pipeline", "VALIDATION_FAILED", "sk-other-response", None),
    )
    submissions = []
    for index, (category, reason, path, safe_path) in enumerate(reasons):
        journal = checkpoints / f"receipts__{index}.jsonl"
        failure = {
            "phase": "retain", "category": category, "reason": reason, "schema_path": path,
            "validation_layer": ["source-identity"],
            "message": "private model content", "source": "private-source",
        }

        def send():
            submissions.append(index)
            return 500, {
                "error": "sk-private-key", "model": "model-echo-of-credential",
                "failure": failure, "body": "private model content",
            }, 1.0

        with validation_receipt_stream(journal, lambda *_: 0, resume=False, bridge_checkpoint=None) as record:
            assert record("http://fixture.test/bridge", {"tenant_id": f"tenant-{index}"}, send)[0] == 500
        raw = journal.read_text()
        intent, terminal = [json.loads(line) for line in raw.splitlines()]
        assert terminal["request_sha256"] == intent["request_sha256"]
        expected = {"phase": "retain", "category": category, "reason": reason}
        if safe_path is not None:
            expected["schema_path"] = safe_path
        assert terminal["failure"] == expected
        assert terminal["http_status"] == 500
        assert all(secret not in raw for secret in (
            "sk-private-key", "model-echo-of-credential", "private model content",
            "private-source", "sk-other-response", f"tenant-{index}", reasons[1 - index][1],
        ))
        with pytest.raises(RuntimeError, match="without repeating a submitted request"):
            with validation_receipt_stream(journal, lambda *_: 0, resume=True, bridge_checkpoint=None):
                pytest.fail("a journal with a submitted request must not resume")
    assert submissions == [0, 1]
    result = report.summarize_run("fixture", tmp_path / "unavailable_bridge_receipts")
    assert result["known_estimated_usd"] == 0
    assert [entry["reason"] for entry in result["terminal_bridge_failures"]] == [
        "duplicate_mutation", "VALIDATION_FAILED",
    ]
    assert len({entry["journal_sha256"] for entry in result["terminal_bridge_failures"]}) == 2


def test_unknown_request_outcome_has_no_error_message_and_closes_resume(tmp_path):
    journal = tmp_path / "unknown.jsonl"
    attempts = []

    def send():
        attempts.append(1)
        raise TimeoutError("secret transport text")

    with pytest.raises(TimeoutError):
        with validation_receipt_stream(journal, lambda *_: 0, resume=False, bridge_checkpoint=None) as record:
            record("http://fixture.test/bridge", {"tenant_id": "private"}, send)
    raw = journal.read_text()
    terminal = json.loads(raw.splitlines()[-1])
    assert terminal["state"] == "unknown_outcome"
    assert terminal["failure"] == {"category": "transport", "reason": "timeout"}
    assert "secret transport text" not in raw
    with pytest.raises(RuntimeError, match="without repeating a submitted request"):
        with validation_receipt_stream(journal, lambda *_: 0, resume=True, bridge_checkpoint=None):
            pytest.fail("ambiguous dispatch must stay closed")
    assert attempts == [1]


@pytest.mark.parametrize("row, expected", [("*", "$/decisions/*/staged_target_ref"), ("private-source", "$")])
def test_staged_target_preserves_only_the_allowed_wildcard(row, expected):
    response = {"failure": {
        "phase": "retain", "category": "reconciliation", "reason": "invalid_target",
        "schema_path": f"$/decisions/{row}/staged_target_ref", "target_ref": "private-ref",
    }}
    assert safe_http_failure("bridge", 500, response) == {
        "phase": "retain", "category": "reconciliation", "reason": "invalid_target", "schema_path": expected,
    }


@pytest.mark.parametrize("reason", ["SLOT_CONFLICT", "DELETION_EPOCH_CONFLICT", "private-fact"])
def test_terminal_storage_receipt_preserves_only_safe_code(tmp_path, reason):
    journal = tmp_path / "storage.jsonl"
    failure = {
        "phase": "retain", "category": "storage", "reason": reason,
        "message": "private-source", "details": {"observation_id": "private-observation"},
        "validation_layer": "schema", "schema_path": "$/private/ref",
    }

    with validation_receipt_stream(journal, lambda *_: 0, resume=False, bridge_checkpoint=None) as record:
        record("http://fixture.test/bridge", {}, lambda: (500, {"failure": failure}, 1.0))
    raw = journal.read_text()
    receipt = json.loads(raw.splitlines()[-1])
    expected = (
        {"category": "job", "reason": "bridge_http_failure"}
        if reason == "private-fact" else {"phase": "retain", "category": "storage", "reason": reason}
    )
    assert receipt["failure"] == expected
    assert all(private not in raw for private in ("private-source", "private-observation", "private/ref", "private-fact"))
