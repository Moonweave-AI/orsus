#!/usr/bin/env python3
"""Report metered API usage for completed or interrupted validation runs."""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import os
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from validation_receipts import safe_http_failure

RUNS_DIR = Path(__file__).resolve().parents[2] / "reports" / "runs"


def _records(content: bytes) -> Iterator[dict[str, Any]]:
    for line in content.splitlines(keepends=True):
        if not line.endswith(b"\n"):
            break
        yield json.loads(line)


def summarize_run(run_id: str, bridge_dir: Path, *, run_root: Path | None = None) -> dict[str, Any]:
    """Count each request once and use partial bridge metering when its response is unavailable."""
    if re.fullmatch(r"[\w.-]+", run_id) is None or run_id in {".", ".."}:
        raise ValueError("Expected one validation run directory name")
    run = (run_root or RUNS_DIR) / run_id
    settings = json.loads((run / "checkpoints" / "settings.json").read_bytes())
    if settings["split"] not in ("val", "val_calibration") or settings["bridge_engine_version"] not in {"v7", "v8"}:
        raise ValueError("Receipt reports require a supported validation engine and split")
    if settings["bridge_engine_version"] == "v8" and (
        settings["split"] != "val" or not settings.get("v8_binding_sha256") or not settings.get("v8_roster")
    ):
        raise ValueError("V8 receipt reports require registered validation settings")
    phases: dict[str, dict[str, int | float]] = collections.defaultdict(
        lambda: {"model_calls": 0, "prompt_tokens": 0, "completion_tokens": 0, "estimated_usd": 0.0}
    )
    request_status: collections.Counter[str] = collections.Counter()
    bridge_tasks: dict[tuple[str, str, str], dict[str, int | float]] = collections.defaultdict(
        lambda: {"model_calls": 0, "prompt_tokens": 0, "completion_tokens": 0, "estimated_usd": 0.0}
    )
    missing_bridge_streams = 0
    terminal_bridge_failures = []

    def add(bucket: dict[str, int | float], calls: int, prompt: int, completion: int, charge: float) -> None:
        bucket["model_calls"] += calls
        bucket["prompt_tokens"] += prompt
        bucket["completion_tokens"] += completion
        bucket["estimated_usd"] += charge

    for path in sorted((run / "checkpoints").glob("receipts__*.jsonl")):
        journal = path.read_bytes()
        journal_hash = hashlib.sha256(journal).hexdigest()
        pending: dict[int, dict[str, Any]] = {}
        for entry in _records(journal):
            if entry["state"] == "requested":
                pending[entry["request"]] = entry
                continue
            intent = pending.pop(entry["request"])
            state = entry["state"]
            request_status[state] += 1
            usage = entry.get("usage")
            if intent["phase"] == "bridge":
                pending[entry["request"]] = {**intent, "received_usage": usage, "terminal": True}
                status = entry.get("http_status")
                if type(status) is int and status >= 400:
                    terminal_bridge_failures.append({
                        "journal_sha256": journal_hash, "request": entry["request"], "http_status": status,
                        **safe_http_failure("bridge", status, {"failure": entry.get("failure")}),
                    })
                elif state == "unknown_outcome":
                    failure = entry.get("failure")
                    reason = failure.get("reason") if isinstance(failure, dict) else None
                    terminal_bridge_failures.append({
                        "journal_sha256": journal_hash, "request": entry["request"], "category": "transport",
                        "reason": reason if reason in ("timeout", "network_error") else "unknown",
                    })
            elif isinstance(usage, dict):
                add(phases[intent["phase"]], 1, usage["prompt_tokens"], usage["completion_tokens"], usage["estimated_usd"])
        for intent in pending.values():
            if not intent.get("terminal"):
                request_status["no_receipt"] += 1
            if intent["phase"] != "bridge":
                continue
            complete = intent.get("received_usage")
            if isinstance(complete, dict):
                for phase in ("retain", "reflect", "retrieval", "maintenance"):
                    if meter := complete.get(phase):
                        add(phases[phase], meter["model_calls"], meter["prompt_tokens"], meter["completion_tokens"], meter["estimated_usd"])
            digest = intent.get("bridge_receipt_sha256")
            if not isinstance(digest, str) or re.fullmatch(r"[a-f0-9]{64}", digest) is None:
                missing_bridge_streams += 1
                continue
            model_path = bridge_dir / f"{digest}.jsonl"
            if not model_path.is_file():
                missing_bridge_streams += 1
                continue
            for entry in _records(model_path.read_bytes()):
                if entry["state"] != "metered":
                    continue
                phase = entry["phase"]
                key = (phase, entry["role"], entry["task"])
                add(bridge_tasks[key], 1, entry["input_tokens"], entry["output_tokens"], entry["estimated_usd"])
                if complete is None:
                    add(phases[phase], 1, entry["input_tokens"], entry["output_tokens"], entry["estimated_usd"])

    return {
        "run_id": run_id,
        "status": "complete" if (run / "summary.json").is_file() else "incomplete",
        "request_status": dict(request_status),
        "phases": dict(phases),
        "bridge_tasks": [
            {"phase": phase, "role": role, "task": task, **meter}
            for (phase, role, task), meter in sorted(bridge_tasks.items())
        ],
        "missing_bridge_streams": missing_bridge_streams,
        "terminal_bridge_failures": terminal_bridge_failures,
        "known_estimated_usd": sum(meter["estimated_usd"] for meter in phases.values()),
        "charge_scope": "Recorded token estimates. Unreported or in-flight requests can add cost.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="append", required=True)
    parser.add_argument("--bridge-dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    runs = [summarize_run(run_id, args.bridge_dir) for run_id in args.run]
    descriptor = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        json.dump({"runs": runs}, output, indent=2)
        output.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
