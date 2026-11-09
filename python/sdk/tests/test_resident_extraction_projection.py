from __future__ import annotations

import json
from pathlib import Path

from cantilune import HarnessClient
from cantilune.api import final_response


def test_resident_extraction_source_survives_sdk_notifications() -> None:
    root = Path(__file__).resolve().parents[3]
    fixture = root / "snapshots/session/resident-episode-extraction/session.2.v4.jsonl"
    expected_file = root / "packages/sdk/client/tests/expected/resident-extraction-projection.json"
    expected = json.loads(expected_file.read_text(encoding="utf-8"))
    header, *rows = map(json.loads, fixture.read_text(encoding="utf-8").splitlines())

    client = HarnessClient()
    events = []
    for row in rows:
        client._handle_message({
            "jsonrpc": "2.0",
            "method": "session.event",
            "params": {"sessionId": header["id"], "event": row},
        })
        events.append(client.next_notification().payload["event"])

    prompt = next(event["data"] for event in events if event["type"] == "user/message")
    assert {"source": prompt["source"], "content": prompt["content"], "finalResponse": final_response(events)} == expected
