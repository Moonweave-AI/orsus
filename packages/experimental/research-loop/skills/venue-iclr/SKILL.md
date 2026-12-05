---
name: venue-iclr
description: Format and verify an ICLR conference manuscript in LaTeX using iclr2025_conference.sty, 10-page main text limit, single-column layout, natbib citations, double-blind anonymization, and claim-backed numeric macros. Load when preparing or revising an ICLR submission.
---

# ICLR Manuscript Style

Prepare an ICLR conference submission adhering to the single-column template and full verification pipeline.

## Layout and Style Requirements

- **Document class and style**: `\documentclass{article}` with `\usepackage{iclr2025_conference,times}` (enable `\iclrfinalcopy` only for camera-ready; leave commented out for double-blind review).
- **Column mode**: Single-column (`5.5in` text width, running header showing review status).
- **Page limit**: At most **10 pages** for the main text (9 pages prior to rebuttal extensions where applicable; follow the active call's bound); Ethics Statement, Reproducibility Statement, references, and appendices may follow.
- **Citations and bibliography**: Use `natbib` (`\citep{...}`, `\citet{...}`, `\cite{...}`) with `\bibliographystyle{iclr2025_conference}`.
- **Reproducibility**: Include an explicit Reproducibility Statement pointing to verified run tuples and released code/data artifacts.

## Verification Checklist

1. Generate all quantitative macros and table fragments from verified `ctx.evidence` records (`generated/macros.tex`, `generated/table-*.tex`); reject any unlinked literal number in tables or the abstract.
2. Run `latex-compile-log` to confirm `iclr2025_conference.sty` is loaded, page count respects the configured ceiling, and zero undefined citations or overfull boxes exceed bounds.
3. Confirm double-blind headers (`Under review as a conference paper at ICLR`) and remove identifying metadata.
4. Inspect every page using `render(pdf-page)` and `look` to verify equation margins, figure legibility, and clean page breaks.
