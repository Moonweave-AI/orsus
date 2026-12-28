#!/usr/bin/env python3
"""olmOCR adapter of the docparse MCP server (GPU image only).

Runs the olmOCR pipeline on one PDF with its local vLLM backend and writes the natural text it returns as document.md.
olmOCR returns text with LaTeX math but no figure crops, tables, or references, so only document.md is written.
"""
import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path


def fail(output: Path, code: str, message: str) -> int:
    (output / "error.json").write_text(json.dumps({"code": code, "message": message}))
    print(f"{code}: {message}", file=sys.stderr)
    return 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--model-dir", required=True, help="directory of the baked olmOCR model")
    parser.add_argument("--timeout-s", type=int, required=True)
    args = parser.parse_args()
    output = Path(args.output)
    with tempfile.TemporaryDirectory() as work:
        run = subprocess.run(
            # olmOCR hands --host to its vLLM server, which has no API key and otherwise listens on every interface.
            [sys.executable, "-m", "olmocr.pipeline", work, "--pdfs", args.input, "--model", args.model_dir, "--host=127.0.0.1"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=args.timeout_s, check=False,
        )
        if run.returncode != 0:
            return fail(output, "ENGINE_FAILED", f"olmOCR exited with status {run.returncode}")
        pages = []
        for result in sorted((Path(work) / "results").glob("output_*.jsonl")):
            for line in result.read_text(encoding="utf-8").splitlines():
                pages.append(json.loads(line).get("text", ""))
        text = "\n\n".join(page.strip() for page in pages if page.strip())
        if not text:
            return fail(output, "NO_TEXT_FOUND", "olmOCR found no text in the document")
        (output / "document.md").write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
