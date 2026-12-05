#!/usr/bin/env python3
"""Docling adapter of the docparse MCP server.

Converts one document with Docling (layout, table structure, formula enrichment, OCR) from models baked into the image
and writes the docparse layout: document.md, figures/, tables/. Docling extracts no reference list, so it writes no
references.json. Docling loads its models from --artifacts and may not reach the network.
"""
import argparse
import json
import os
import sys
from pathlib import Path


def fail(output: Path, code: str, message: str) -> int:
    (output / "error.json").write_text(json.dumps({"code": code, "message": message}))
    print(f"{code}: {message}", file=sys.stderr)
    return 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--artifacts", required=True, help="directory of the baked Docling models")
    parser.add_argument("--images-scale", type=float, required=True)
    args = parser.parse_args()
    output = Path(args.output)
    os.environ["HF_HUB_OFFLINE"] = "1"
    try:
        from docling.datamodel.base_models import InputFormat
        from docling.datamodel.pipeline_options import PdfPipelineOptions
        from docling.document_converter import DocumentConverter, PdfFormatOption
        from docling_core.types.doc import ImageRefMode

        options = PdfPipelineOptions(
            artifacts_path=args.artifacts,
            do_ocr=True,
            do_table_structure=True,
            do_formula_enrichment=True,
            generate_picture_images=True,
            images_scale=args.images_scale,
            enable_remote_services=False,
            allow_external_plugins=False,
        )
        converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)})
        document = converter.convert(args.input).document
        document.save_as_markdown(output / "document.md", artifacts_dir=Path("figures"), image_mode=ImageRefMode.REFERENCED)
        (output / "tables").mkdir(exist_ok=True)
        for index, table in enumerate(document.tables, start=1):
            table.export_to_dataframe(doc=document).to_csv(output / "tables" / f"table-{index:04d}.csv", index=False)
    except Exception as error:  # report any engine failure as a typed error for the server
        return fail(output, "ENGINE_FAILED", f"Docling failed: {type(error).__name__}")
    if not (output / "document.md").is_file() or (output / "document.md").stat().st_size == 0:
        return fail(output, "NO_TEXT_FOUND", "Docling found no text in the document")
    for directory in ("tables", "figures"):
        path = output / directory
        if path.is_dir() and not any(path.iterdir()):
            path.rmdir()
    return 0


if __name__ == "__main__":
    sys.exit(main())
