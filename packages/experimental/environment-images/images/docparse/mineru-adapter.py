#!/usr/bin/env python3
"""MinerU adapter of the docparse MCP server.

Runs the MinerU CLI (pipeline backend, models baked into the image and selected by MINERU_TOOLS_CONFIG_JSON) and maps its
output to the docparse layout: document.md with $$ display and $ inline math, figures/, and tables/ from the table items
of the content list. MinerU extracts no reference list, so it writes no references.json.
"""
import argparse
import csv
import json
import shutil
import subprocess
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path


class TableRows(HTMLParser):
    """Collect the rows and cells of an HTML table, ignoring spans."""

    def __init__(self) -> None:
        super().__init__()
        self.rows: list[list[str]] = []
        self._cell: list[str] | None = None

    def handle_starttag(self, tag: str, attrs) -> None:
        if tag == "tr":
            self.rows.append([])
        elif tag in ("td", "th"):
            self._cell = []

    def handle_data(self, data: str) -> None:
        if self._cell is not None:
            self._cell.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag in ("td", "th") and self._cell is not None and self.rows:
            self.rows[-1].append(" ".join("".join(self._cell).split()))
            self._cell = None


def fail(output: Path, code: str, message: str) -> int:
    (output / "error.json").write_text(json.dumps({"code": code, "message": message}))
    print(f"{code}: {message}", file=sys.stderr)
    return 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--mineru-bin", required=True, help="path of the mineru executable of the image virtual environment")
    parser.add_argument("--timeout-s", type=int, required=True)
    args = parser.parse_args()
    output = Path(args.output)
    with tempfile.TemporaryDirectory() as work:
        run = subprocess.run(
            [args.mineru_bin, "-p", args.input, "-o", work, "-b", "pipeline", "-m", "auto"],
            capture_output=True, text=True, timeout=args.timeout_s, check=False,
        )
        if run.returncode != 0:
            return fail(output, "ENGINE_FAILED", f"MinerU exited with {run.returncode}: {run.stderr.strip()[-300:]}")
        markdown = next(Path(work).rglob("*.md"), None)
        if markdown is None or not markdown.read_text(encoding="utf-8").strip():
            return fail(output, "NO_TEXT_FOUND", "MinerU found no text in the document")
        text = markdown.read_text(encoding="utf-8").replace("](images/", "](figures/")
        (output / "document.md").write_text(text, encoding="utf-8")
        images = markdown.parent / "images"
        if images.is_dir():
            (output / "figures").mkdir()
            for image in sorted(images.iterdir()):
                if image.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
                    shutil.copy2(image, output / "figures" / image.name)
        content_list = next(markdown.parent.glob("*_content_list.json"), None)
        items = json.loads(content_list.read_text(encoding="utf-8")) if content_list else []
        tables = [item for item in items if item.get("type") == "table" and item.get("table_body")]
        if tables:
            (output / "tables").mkdir()
        for index, item in enumerate(tables, start=1):
            rows = TableRows()
            rows.feed(item["table_body"])
            with open(output / "tables" / f"table-{index:04d}.csv", "w", newline="", encoding="utf-8") as handle:
                csv.writer(handle).writerows(rows.rows)
    return 0


if __name__ == "__main__":
    sys.exit(main())
