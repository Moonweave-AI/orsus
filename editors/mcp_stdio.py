"""Interactive stdio MCP adapter. The only operation is an individually reviewed question."""

import argparse
import json
from pathlib import Path
import subprocess
import sys

# Isolated Python (-I) omits the script directory. Import the sibling installed with this adapter.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from editor import ask, confirm

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
MAX_LINE = 512 * 1024
TOOL = {
    "name": "ask_orsus",
    "description": ("Ask Orsus for advice only at the user's explicit request. Include only the excerpt "
                    "the user selected. A local review dialog must be approved before submission."),
    "inputSchema": {
        "type": "object",
        "properties": {
            "question": {"type": "string", "minLength": 1, "maxLength": 4096},
            "context": {"type": "string", "maxLength": 32768},
        },
        "required": ["question"],
        "additionalProperties": False,
    },
}


def content(text, failed=False):
    return {"content": [{"type": "text", "text": text}], "isError": failed}


def invoke(params, cli, editor, review):
    """Permit only inline strings. Paths, switches, identifiers and commands are not tool arguments."""
    fields = params.get("arguments")
    if params.get("name") != TOOL["name"] or not isinstance(fields, dict):
        return content("Unknown tool or missing arguments.", True)
    query = fields.get("question")
    text = fields.get("context", "")
    if (fields.keys() - {"question", "context"} or not isinstance(query, str) or not query.strip()
            or len(query) > 4096 or not isinstance(text, str) or len(text) > 32768
            or "\x00" in query or "\x00" in text):
        return content("Supply only a question and optional short context.", True)

    def approve(label, excerpt, executable):
        return review(label, excerpt, executable, query, return_answer=True)

    try:
        answer = ask(cli, editor, text, approve, capture=True)
    except subprocess.TimeoutExpired:
        return content("Orsus timed out. Check the session before retrying.", True)
    except (OSError, ValueError, subprocess.CalledProcessError):
        return content("Orsus did not return an answer. Check the executable and headless profile.", True)
    except Exception:
        # Tk may be absent or unable to connect to the display. Never run without review.
        return content("Could not complete review. A local graphical desktop and Python Tk are required.", True)
    if answer is None:
        return content("Cancelled by the user. Do not retry.", True)
    if not answer.strip() or len(answer) > 131072:
        return content("No answer or answer exceeds the return limit.", True)
    return content(answer)


def serve(cli, editor, reader, writer, review=confirm):
    """Process one newline-delimited JSON-RPC request at a time, reserving stdout for replies."""
    phase = "start"

    def reply(identifier, **payload):
        writer.write(json.dumps({"jsonrpc": "2.0", "id": identifier, **payload}) + "\n")
        writer.flush()

    while True:
        line = reader.readline(MAX_LINE + 1)
        if not line:
            return
        if len(line) > MAX_LINE:
            while line and not line.endswith(b"\n"):
                line = reader.readline(MAX_LINE)
            reply(None, error={"code": -32600, "message": "Request too large"})
            continue
        try:
            message = json.loads(line.decode("utf-8"))
        except (ValueError, RecursionError):
            reply(None, error={"code": -32700, "message": "Invalid JSON"})
            continue
        if (not isinstance(message, dict) or message.get("jsonrpc") != "2.0"
                or not isinstance(message.get("method"), str)):
            reply(None, error={"code": -32600, "message": "Invalid request"})
            continue
        method = message["method"]
        if "id" not in message:
            if method == "notifications/initialized" and phase == "negotiated":
                phase = "ready"
            continue
        identifier = message["id"]
        params = message.get("params", {})
        if type(identifier) not in (int, str):
            reply(None, error={"code": -32600, "message": "Invalid id"})
        elif not isinstance(params, dict):
            reply(identifier, error={"code": -32602, "message": "Invalid params"})
        elif method == "ping":
            reply(identifier, result={})
        elif method == "initialize" and phase == "start":
            version = params.get("protocolVersion")
            phase = "negotiated"
            reply(identifier, result={
                "protocolVersion": version if version in VERSIONS else VERSIONS[0],
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "orsus-review", "version": "0.1.0"},
            })
        elif phase != "ready":
            reply(identifier, error={"code": -32600, "message": "Initialize first"})
        elif method == "tools/list":
            reply(identifier, result={"tools": [TOOL]})
        elif method == "tools/call":
            reply(identifier, result=invoke(params, cli, editor, review))
        else:
            reply(identifier, error={"code": -32601, "message": "Unknown method"})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cli", required=True, type=Path)
    parser.add_argument("--client", required=True, choices=("Cursor", "Cline", "Continue"))
    args = parser.parse_args()
    if not args.cli.is_absolute():
        parser.error("--cli must be an absolute path to an Orsus executable")
    serve(str(args.cli), args.client, sys.stdin.buffer, sys.stdout)
