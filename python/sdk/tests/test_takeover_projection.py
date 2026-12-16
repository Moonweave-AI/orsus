from __future__ import annotations

import json
from pathlib import Path

from orsus import HarnessClient
from orsus.api import final_response, finish_reason
from orsus.models import JsonObject


def test_environment_takeover_start_return_and_summary_survive_sdk_notifications() -> None:
    root = Path(__file__).resolve().parents[3]
    fixture = root / "snapshots/session/environment-takeover-summary/session.v4.jsonl"
    expected_file = root / "packages/sdk/client/tests/expected/takeover-projection.json"
    expected = json.loads(expected_file.read_text(encoding="utf-8"))
    header, *rows = map(json.loads, fixture.read_text(encoding="utf-8").splitlines())
    client = HarnessClient()

    def project(row: JsonObject) -> JsonObject:
        client._handle_message({
            "jsonrpc": "2.0",
            "method": "session.event",
            "params": {"sessionId": header["id"], "event": row},
        })
        return client.next_notification().payload["event"]

    events = [project(row) for row in rows]
    takeovers = [event for event in events if event["type"] == "computer/takeover"]
    assert len(takeovers) == 2
    started, returned = takeovers
    assert started["data"]["phase"] == "started"
    assert started["data"]["target"] == "environment"
    assert started["data"]["reason"] == "manual"
    assert returned["data"]["phase"] == "returned"
    assert returned["data"]["returnReason"] == "human"
    assert finish_reason(events) == "completed"
    assert {
        "started": started,
        "returned": returned,
        "finalResponse": final_response(events),
    } == expected

    legacy_event = project({
        "type": "environment/takeover",
        "seq": 99,
        "time": 1796730018578,
        "data": {
            "phase": "returned",
            "takeoverId": "t-legacy",
            "surface": "browser",
            "environmentId": "env-1",
            "reason": "timeout",
            "durationMs": 2000,
        },
    })
    assert legacy_event["type"] == "environment/takeover"
    assert legacy_event["data"]["reason"] == "timeout"
