"""Synthetic fixtures for the V8 evaluator's durable validation rules."""

import hashlib

import pytest

from datasets_loader import CausalObservation, EvalCluster, EvalQuestion
from eval_runner import (
    V8_RETAIN_PROJECTION_PROTOCOL,
    V8_SHARED_ARMS,
    _answer_payload_status,
    _bridge_observation,
    _verify_exact_spans,
    _verify_grouped_snapshot,
    read_retain_projection,
    v8_effective_cutoff,
)
from v8_validation_report import compare_delivered


def _observation(obs_id: str, *, speaker: str | None = None, role: str | None = None) -> CausalObservation:
    return CausalObservation(
        obs_id, "project:fixture", "[rendered wrapper] Sample actor: early 🦉 note", "2026-01-01T01:00:00Z",
        "2026-01-01T02:00:00Z", original_source_id="same-session", metadata={"session_id": "s1", "has_answer": True},
        speaker_ref=speaker, speaker_role=role, source_content="early 🦉 note",
    )


def test_v8_speaker_ingest_distinguishes_name_role_and_unavailable():
    first = _bridge_observation(_observation("one", speaker="Ada", role="user"), source_identity=True)
    second = _bridge_observation(_observation("two", speaker="Grace", role="user"), source_identity=True)
    role = _bridge_observation(_observation("role", role="assistant"), source_identity=True)
    unknown_one = _bridge_observation(_observation("unknown-1"), source_identity=True)
    unknown_two = _bridge_observation(_observation("unknown-2"), source_identity=True)

    assert (first["speaker_id"], second["speaker_id"]) == ("Ada", "Grace")
    assert (role["speaker_id"], role["speaker_identity_kind"]) == ("assistant", "role")
    assert first["content"] == "early 🦉 note"
    assert first["metadata"] == {"session_id": "s1", "speaker_identity_kind": "declared"}
    assert unknown_one["speaker_id"] != unknown_two["speaker_id"]
    assert unknown_one["speaker_identity_kind"] == unknown_two["speaker_identity_kind"] == "unavailable"


def test_v8_query_uses_earlier_absolute_clock():
    question = EvalQuestion(
        "q", "c", "fixture", "val", "temporal", "en", "When?", "Earlier",
        "2026-01-01T09:00:00+06:00", "2026-01-01T01:00:00Z", "2026-01-01T02:10:00Z",
    )
    assert v8_effective_cutoff(question).isoformat() == "2026-01-01T02:10:00+00:00"


def test_v8_evidence_uses_exact_rendered_unicode_interval():
    obs = _observation("source")
    text = obs.source_content
    assert text is not None
    context = "🦉 lead: early 🦉 note\nOther passage"
    excerpt = "🦉 note"
    start = text.index(excerpt)
    rendered_start = context.index(excerpt)
    span = {
        "source_id": obs.obs_id, "offset_unit": "unicode_code_point", "start": start, "end": start + len(excerpt),
        "source_sha256": hashlib.sha256(text.encode()).hexdigest(), "rendered_start": rendered_start,
        "rendered_end": rendered_start + len(excerpt), "excerpt_sha256": hashlib.sha256(excerpt.encode()).hexdigest(),
    }
    assert _verify_exact_spans([span], context, {obs.obs_id: obs}) == [span]
    with pytest.raises(ValueError, match="eligible original text"):
        _verify_exact_spans([{**span, "rendered_start": 0, "rendered_end": len(excerpt)}], context, {obs.obs_id: obs})
    with pytest.raises(ValueError, match="eligible original text"):
        _verify_exact_spans([span], context, {})


def test_v8_materialization_does_not_upgrade_semantics_and_missing_grade_stays_in_denominator():
    source_only = {
        "status": "partial", "reason": "source_only", "source_coverage": {
            "expected_source_count": 1, "grounded_source_count": 0, "unsupported_source_count": 0,
            "nonassertion_source_count": 0, "unresolved_source_count": 0, "unknown_source_count": 0,
            "source_only_source_count": 1, "searchable_text_source_count": 1, "locator_only_source_count": 0,
            "pending_derivation_count": 0, "failed_derivation_count": 0,
        },
    }
    assert read_retain_projection(source_only, V8_RETAIN_PROJECTION_PROTOCOL) == source_only
    with pytest.raises(ValueError, match="invalid Retain"):
        read_retain_projection({**source_only, "status": "complete"}, V8_RETAIN_PROJECTION_PROTOCOL)
    assert _answer_payload_status("answer", "length") == "truncated"
    assert _answer_payload_status("", "stop") == "empty"
    assert _answer_payload_status("answer", "stop", refused=True) == "blocked"

    def arm(first, second):
        return {
            "settings": {}, "coverage": {"planned": 2}, "strict_complete_grade_mean": None,
            "items": {("history", "q1"): {"grade": first, "history_dependencies": ["one"]},
                      ("history", "q2"): {"grade": second, "history_dependencies": ["one"]}},
        }

    pair = compare_delivered(arm(1.0, None), arm(0.0, 1.0))
    assert pair["paired_strict_grades"] == 1
    assert pair["candidate_minus_control"] == 1.0
    assert pair["intended_grade_bounds"] == {"lower": 0.0, "upper": 1.0}
    assert pair["bootstrap"] is None


def test_v8_read_controls_require_the_same_causal_state_and_speaker_control_rank():
    question = EvalQuestion(
        "q", "history", "fixture", "val", "temporal", "en", "When?", "Earlier",
        "2026-01-01T02:00:00Z", "2026-01-01T02:00:00Z", "2026-01-01T02:00:00Z",
    )
    cluster = EvalCluster(
        cluster_id="history", dataset_name="fixture", split="val", tenant_id="toy", scopes=["project:fixture"],
        observations=[], questions=[question],
    )
    packed = {
        "question_id": "q", "context_text": "", "context_text_sha256": hashlib.sha256(b"").hexdigest(),
        "presented_exact_spans": [], "presented_support_source_ids": [],
        "construction_snapshot_sha256": "a" * 64, "ranked_candidates_sha256": "b" * 64,
    }
    full, routing, speaker = V8_SHARED_ARMS
    arms = {
        full: {"questions": [packed]},
        routing: {"questions": [{**packed, "ranked_candidates_sha256": "c" * 64}]},
        speaker: {"questions": [{**packed, "retrieval_shared_from_condition": full, "retrieval_model_calls": 0}]},
    }
    _verify_grouped_snapshot(arms, cluster)
    with pytest.raises(ValueError, match="shared construction and ranking"):
        _verify_grouped_snapshot({**arms, speaker: {"questions": [packed]}}, cluster)
    with pytest.raises(ValueError, match="shared construction and ranking"):
        changed = {**packed, "construction_snapshot_sha256": "d" * 64}
        _verify_grouped_snapshot({**arms, routing: {"questions": [changed]}}, cluster)
