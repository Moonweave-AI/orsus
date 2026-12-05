from __future__ import annotations

import json
from pathlib import Path

from cantilune import HarnessClient
from cantilune.api import final_response, finish_reason
from cantilune.models import JsonObject


def test_heartbeat_tick_and_final_response_survive_sdk_notifications() -> None:
    root = Path(__file__).resolve().parents[3]
    fixture = root / "snapshots/session/heartbeat-tick/session.1.v4.jsonl"
    expected_file = root / "packages/sdk/client/tests/expected/heartbeat-tick-projection.json"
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
    ticks = [event for event in events if event["type"] == "heartbeat/tick"]
    assert len(ticks) == 1
    tick = ticks[0]
    assert tick["ignorable"] is True
    assert finish_reason(events) == "completed"
    assert {
        "tick": tick,
        "finalResponse": final_response(events),
    } == expected
