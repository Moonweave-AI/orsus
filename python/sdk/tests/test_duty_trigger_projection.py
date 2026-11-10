from __future__ import annotations

import json
from pathlib import Path

from cantilune import HarnessClient
from cantilune.api import final_response
from cantilune.models import JsonObject


def test_duty_trigger_frame_and_legacy_source_survive_sdk_notifications() -> None:
    root = Path(__file__).resolve().parents[3]
    fixture = root / "snapshots/session/duty-trigger-framing/session.1.v4.jsonl"
    expected_file = root / "packages/sdk/client/tests/expected/duty-trigger-projection.json"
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
    prompt = next(
        event for event in events
        if event["type"] == "user/message" and event["data"]["source"]["kind"] == "duty-trigger"
    )
    legacy_source = {"kind": "duty-trigger", "source": "telemetry-feed"}
    legacy = project({**prompt, "data": {**prompt["data"], "source": legacy_source}})
    assert {
        "source": prompt["data"]["source"],
        "content": prompt["data"]["content"],
        "finalResponse": final_response(events),
        "legacySource": legacy["data"]["source"],
    } == expected
