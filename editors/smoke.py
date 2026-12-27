"""Built CLI smoke for editor stdin. Only the model endpoint and review input are simulated."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

ROOT = Path(__file__).resolve().parent
CLI = ROOT.parent / "apps/cli/lib/bin.js"
TASK = "editor-stdin-实验"
ANSWER = "editor-result-验收"


class Model(BaseHTTPRequestHandler):
    """Reply to the local Messages API with one assistant response."""

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if TASK not in json.dumps(body["messages"], ensure_ascii=False):
            self.send_error(400, "Missing editor task")
            return
        events = [
            {"type": "message_start", "message": {"id": "editor", "model": "deepseek-v4-pro",
                                                 "usage": {"input_tokens": 8, "output_tokens": 0}}},
            {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ANSWER}},
            {"type": "content_block_stop", "index": 0},
            {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 8}},
            {"type": "message_stop"},
        ]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for event in events:
            self.wfile.write(("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n").encode())


def main():
    with TemporaryDirectory() as root, ThreadingHTTPServer(("127.0.0.1", 0), Model) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        env = dict(PATH=os.environ["PATH"], HOME=root, TMPDIR=root, ORSUS_HOME=root + "/.orsus",
                   ORSUS_AGENTS_HOME=root + "/agents", ORSUS_API_KEY="local-fixture",
                   ORSUS_TELEMETRY_DISABLED="1", ORSUS_BASE_URL="http://127.0.0.1:" + str(server.server_port))
        for command in [
            [sys.executable, "-I", "-B", "-c",
             f"import sys;sys.path.insert(0,{str(ROOT)!r});import editor;"
             f"editor.ask=lambda exe,name,source,ask=editor.ask:ask(exe,name,source,"
             f"lambda label,text,cli:dict(editor=label,question={TASK!r},selection=text));"
             f"editor.main()", "--aider", "--cli", str(CLI)],
            ["node", str(ROOT / "smoke-mcp.mjs"), sys.executable, str(ROOT), str(CLI), TASK],
            ["node", "--input-type=module", "-e",
             f"import {{run}} from {json.dumps((ROOT / 'vscode/extension.mjs').as_uri())};"
             f"console.log(await run({json.dumps(str(CLI))},{json.dumps(TASK)},AbortSignal.timeout(30000)))"],
            [sys.executable, "-I", "-B", "-c",
             f"import sys;sys.path.insert(0,{str(ROOT)!r});from editor import ask;"
             f"ask({str(CLI)!r}, 'JetBrains', {TASK!r}, lambda editor,text,exe:dict(selection=text))"],
        ]:
            result = subprocess.run(command, cwd=root, env=env, stdout=subprocess.PIPE, timeout=45, check=True)
            if result.stdout.decode().strip() != ANSWER:
                raise RuntimeError("Unexpected editor stdout: " + repr(result.stdout[:240]))
            print(command[1], "received the local response")
        server.shutdown()


if __name__ == "__main__":
    main()
