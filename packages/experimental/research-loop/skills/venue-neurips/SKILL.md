---
name: venue-neurips
description: Format and verify a NeurIPS conference manuscript in LaTeX using neurips_2025.sty, 9-page main text limit, single-column layout, natbib citations, double-blind anonymization, and claim-backed numeric macros. Load when preparing or revising a NeurIPS submission.
---

# NeurIPS Manuscript Style

Prepare a camera-ready or double-blind NeurIPS submission that passes `latex-compile-log`, `latex-claim-consistency`, and page-by-page visual inspection.

## Layout and Style Requirements

- **Document class and style**: `\documentclass{article}` with `\usepackage{neurips_2025}` (double-blind default; add `[preprint]` for arXiv or `[final]` for camera-ready).
- **Column mode**: Single-column (`10pt` Times New Roman body text, `5.5in` text width).
- **Page limit**: At most **9 pages** for the main body; references, checklist, and appendices are unlimited after page 9.
- **Citations and bibliography**: Use `natbib` (`\citep{...}`, `\citet{...}`, `\cite{...}`) with `\bibliographystyle{plainnat}` (or `abbrvnat`).
- **Required sections**: Include a Limitations discussion and the NeurIPS Paper Checklist after the references.

## Verification Checklist

1. Import all numeric metrics and result tables from `generated/macros.tex` and `generated/table-*.tex`; never type literal numbers into tables or the abstract.
2. Compile with `latexmk` or `tectonic` inside the environment and confirm `neurips_2025.sty` appears in the `.log` transcript with zero undefined citations, zero undefined references, zero missing glyphs, and overfull boxes within the configured bound.
3. Verify double-blind anonymization: remove author names, affiliations, grant acknowledgments, and non-anonymous repository links.
4. Render every page with `render(pdf-page)` and inspect with `look` to catch clipped figures, overlapping axis labels, table overflow, and blank pages.
