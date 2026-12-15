from __future__ import annotations

import json
from pathlib import Path

from orsus import HarnessClient
from orsus.api import final_response, finish_reason
from orsus.models import JsonObject


def test_screen_session_opened_and_closed_survive_sdk_notifications() -> None:
    root = Path(__file__).resolve().parents[3]
    fixture = root / "snapshots/session/screen-session-do/session.v4.jsonl"
    expected_file = root / "packages/sdk/client/tests/expected/screen-session-projection.json"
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
    opened_events = [event for event in events if event["type"] == "screen/opened"]
    closed_events = [event for event in events if event["type"] == "screen/closed"]
    assert len(opened_events) == 1
    assert len(closed_events) == 1
    opened = opened_events[0]
    closed = closed_events[0]
    assert opened["data"]["screenSessionId"] == closed["data"]["screenSessionId"]
    assert closed["data"]["outcome"] == "done"
    assert finish_reason(events) == "completed"
    assert {
        "opened": opened,
        "closed": closed,
        "finalResponse": final_response(events),
    } == expected
