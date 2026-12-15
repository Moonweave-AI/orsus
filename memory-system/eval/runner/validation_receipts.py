"""Private, append-only V7 validation request metering without prompt or answer bodies."""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
from urllib.error import URLError
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Any

REQUEST_PHASE: ContextVar[str] = ContextVar("validation_request_phase", default="bridge")
REQUEST_QUESTION_ID: ContextVar[str | None] = ContextVar("validation_request_question_id", default=None)
TransportResult = tuple[int, dict[str, Any], float]
Request = Callable[[], TransportResult]
Recorder = Callable[[str, dict[str, Any] | None, Request], TransportResult]

_BRIDGE_PHASES = {"setup", "raw_index_and_retrieval", "retain", "maintenance", "reflect", "retrieval"}
_VALIDATION_LAYERS = {"syntax", "schema", "business", "evidence"}
_SCHEMA_PATHS = {
    "$", "$/decisions", "$/decisions/*", "$/decisions/*/op", "$/decisions/*/target_ref", "$/decisions/*/staged_target_ref",
    "$/operations/*/valid_until", "$/decisions/*/change_kind", "$/decisions/*/additional_invalidate_refs", "$/decisions/*/additional_invalidate_refs/*",
}
_FAILURE_REASONS = {
    "reconciliation": {
        "missing_decisions", "invalid_candidate", "unknown_candidate", "missing_candidate", "invalid_operation",
        "invalid_target", "missing_additional_targets", "invalid_additional_targets", "invalid_additional_target",
        "invalid_change_kind", "invalid_writer_target", "unmatched_state_change", "missing_target_record",
        "input_budget", "truncated_output", "invalid_response_syntax", "invalid_response_schema",
        "duplicate_mutation", "missing_state_predecessor", "state_change_precedes_target", "invalid_validity_interval",
    },
    "pipeline": {
        "INVALID_REQUEST", "VALIDATION_FAILED", "UNKNOWN_CONFIG_KEY", "UNAUTHENTICATED", "FORBIDDEN_SCOPE",
        "TENANT_MISMATCH", "VERIFIER_ROLE_REQUIRED", "NOT_FOUND", "IDEMPOTENCY_CONTENT_CONFLICT", "VERSION_CONFLICT",
        "SLOT_CONFLICT", "LEASE_EXPIRED", "SOURCE_REVOKED", "CAUSAL_LEAKAGE", "RATE_LIMITED",
        "DEPENDENCY_UNAVAILABLE", "LLM_NOT_CONFIGURED", "DEADLINE_EXCEEDED", "NEGATIVE_ACTIVATION_BASE",
        "HIGH_CARDINALITY_LABEL", "INTERNAL_INVARIANT",
    },
    "model": {
        "AUTH_ERROR", "RATE_LIMITED", "TIMEOUT", "NETWORK_ERROR", "HTTP_ERROR", "BUDGET_EXCEEDED", "VALIDATION_FAILED",
        "TRUNCATED_OUTPUT", "OUTPUT_INCOMPLETE", "EMBEDDING_INVARIANT_FAILED", "EMBEDDING_SPACE_MISMATCH",
        "CONFIGURATION_ERROR", "UNSUPPORTED_OPERATION", "MEMORY_BUDGET_EXCEEDED",
    },
    "storage": {
        "IDEMPOTENCY_CONTENT_CONFLICT", "SOURCE_REVOKED", "SLOT_CONFLICT", "VERSION_CONFLICT", "STALE_LEASE",
        "EMBEDDING_SPACE_ERROR", "READ_BARRIER_ACTIVE", "VALIDATION_FAILED", "FORBIDDEN", "NOT_FOUND",
        "VALIDATION_ERROR", "CONFLICT", "DELETION_EPOCH_CONFLICT",
    },
    "job": {"unexpected_failure"},
}
_PROVIDER_REASONS = {
    "insufficient_quota", "invalid_api_key", "api_key_invalid", "billing_hard_limit_reached", "billing_hard_limit",
    "billing_not_active", "permission_denied", "unauthenticated", "authorization_failed", "rate_limit_exceeded",
}


def _allowed(value: Any, choices: set[str]) -> str | None:
    return value if isinstance(value, str) and value in choices else None


def safe_http_failure(phase: str, status: int, response: dict[str, Any]) -> dict[str, str]:
    """Reduce a failed HTTP reply to known phases, machine reasons, and static schema paths."""
    if phase != "bridge":
        error = response.get("error")
        reason = _allowed(error.get("code"), _PROVIDER_REASONS) if isinstance(error, dict) else None
        fallback = {401: "authorization_failed", 403: "authorization_failed", 429: "rate_limit_exceeded"}
        return {"category": "provider", "reason": reason or fallback.get(status, "http_failure")}
    failure = response.get("failure")
    if isinstance(failure, dict):
        category = _allowed(failure.get("category"), set(_FAILURE_REASONS))
        stage = _allowed(failure.get("phase"), _BRIDGE_PHASES)
        reason = _allowed(failure.get("reason"), _FAILURE_REASONS[category]) if category else None
        if category and stage and reason:
            safe = {"category": category, "phase": stage, "reason": reason}
            if category == "reconciliation":
                safe["schema_path"] = _allowed(failure.get("schema_path"), _SCHEMA_PATHS) or "$"
            layer = _allowed(failure.get("validation_layer"), _VALIDATION_LAYERS)
            if layer and category in {"model", "pipeline"}:
                safe.update(validation_layer=layer, schema_path="$")
            return safe
    return {"category": "job", "reason": "bridge_http_failure"}


def _digest(value: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def _resume_sequence(path: Path, bridge_checkpoint: dict[str, Any] | None) -> int:
    try:
        rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
    except (UnicodeError, ValueError) as exc:
        raise RuntimeError("Malformed V7 validation receipts. Resume cannot verify earlier requests.") from exc
    if not rows and bridge_checkpoint is None:
        return 0
    if len(rows) == 2 and bridge_checkpoint is not None and all(isinstance(row, dict) for row in rows):
        intent, receipt = rows
        if (
            intent.get("phase") == receipt.get("phase") == "bridge"
            and intent.get("request") == receipt.get("request") == 1
            and isinstance(intent.get("request_sha256"), str)
            and intent["request_sha256"] == receipt.get("request_sha256")
            and intent.get("state") == "requested" and receipt.get("state") == "received"
            and receipt.get("http_status") == 200
            and receipt.get("response_sha256") == _digest(bridge_checkpoint)
        ):
            return 1
    raise RuntimeError("V7 validation resume cannot reuse these request receipts without repeating a submitted request.")


@contextmanager
def validation_receipt_stream(
    path: Path,
    price: Callable[[str, int, int], float],
    *,
    resume: bool,
    bridge_checkpoint: dict[str, Any] | None,
) -> Iterator[Recorder]:
    """Hold one writer per cluster and resume only an empty stream or a verified bridge result."""
    flags = os.O_RDONLY | os.O_CREAT | (0 if resume else os.O_EXCL)
    with os.fdopen(os.open(path, flags, 0o600), "rb") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError("Another V7 validation invocation is processing this cluster.") from exc
        sequence = _resume_sequence(path, bridge_checkpoint) if resume else 0
        yield _validation_recorder(path, price, sequence)


def _validation_recorder(path: Path, price: Callable[[str, int, int], float], sequence: int) -> Recorder:
    def append(record: dict[str, Any]) -> None:
        with path.open("a", encoding="utf-8") as output:
            output.write(json.dumps(record, sort_keys=True) + "\n")
            output.flush()
            os.fsync(output.fileno())

    def record(url: str, payload: dict[str, Any] | None, request: Request) -> TransportResult:
        nonlocal sequence
        sequence += 1
        phase = REQUEST_PHASE.get()
        body = payload or {}
        request_id = sequence
        expected = body.get("model")
        intent = {
            "request": request_id,
            "phase": phase,
            "model": expected if isinstance(expected, str) else None,
            "request_sha256": _digest(body),
        }
        question_id = REQUEST_QUESTION_ID.get()
        if question_id is not None:
            intent["question_id"] = question_id
        if phase == "bridge":
            tenant = body.get("tenant_id")
            if isinstance(tenant, str):
                intent["bridge_receipt_sha256"] = hashlib.sha256(tenant.encode("utf-8")).hexdigest()
        append({**intent, "state": "requested"})
        try:
            status, response, elapsed_ms = request()
        except Exception as exc:
            reason = "timeout" if isinstance(exc, TimeoutError) else "network_error" if isinstance(exc, (OSError, URLError)) else "unknown"
            append({
                **intent, "state": "unknown_outcome", "failure": {"category": "transport", "reason": reason},
            })
            raise
        failure = safe_http_failure(phase, status, response) if status >= 400 else None
        usage = response.get("usage") if failure is None else None
        rates = {}
        if isinstance(usage, dict) and phase == "bridge":
            for step in ("construction", "retain", "reflect", "retrieval", "maintenance"):
                entry = usage.get(step)
                if isinstance(entry, dict):
                    rates[step] = {
                        key: entry[key] for key in ("prompt_tokens", "completion_tokens", "estimated_usd", "model_calls")
                        if isinstance(entry.get(key), (int, float))
                    }
        elif isinstance(usage, dict) and isinstance(expected, str):
            prompt_tokens = usage.get("prompt_tokens")
            completion_tokens = usage.get("completion_tokens")
            if type(prompt_tokens) is int and type(completion_tokens) is int:
                rates = {
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                    "estimated_usd": price(expected, prompt_tokens, completion_tokens),
                }
        returned = response.get("model") if failure is None else None
        append({
            **intent,
            "state": "received",
            "http_status": status,
            "response_sha256": _digest(response) if phase == "bridge" and status == 200 else None,
            "latency_ms": elapsed_ms,
            "returned_model": returned if isinstance(returned, str) else None,
            "usage": rates or None,
            **({"failure": failure} if failure is not None else {}),
        })
        return status, response, elapsed_ms

    return record
