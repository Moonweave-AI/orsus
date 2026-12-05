---
name: venue-icml
description: Format and verify an ICML conference manuscript in LaTeX using icml2025.sty, 8-page main text limit, two-column layout, natbib citations, double-blind anonymization, and claim-backed numeric macros. Load when preparing or revising an ICML submission.
---

# ICML Manuscript Style

Prepare an ICML submission that complies with the official two-column style and passes compile-log, claim-consistency, and visual checks.

## Layout and Style Requirements

- **Document class and style**: `\documentclass{article}` with `\usepackage{icml2025}` (use `\usepackage[accepted]{icml2025}` only for camera-ready).
- **Column mode**: Two-column layout (`\twocolumn[...]` title block with `\icmltitle` and `\icmltitlerunning`).
- **Page limit**: At most **8 pages** for the main text; Impact Statement, references, and appendices do not count toward the 8-page limit.
- **Citations and bibliography**: Use `natbib` (`\citep{...}`, `\citet{...}`, `\cite{...}`) with `\bibliographystyle{icml2025}`.
- **Tables and figures**: Place table captions **above** tables and figure captions **below** figures; use `booktabs` (`\toprule`, `\midrule`, `\bottomrule`) and avoid vertical rules.

## Verification Checklist

1. Source every quantitative claim in the abstract and all table cells from `generated/macros.tex` and `generated/table-*.tex` linked to verified `ctx.evidence` claims.
2. Confirm `icml2025.sty` is loaded in the `.log` transcript, main body does not exceed 8 pages, and no overfull `\hbox` spills across the two-column gutter.
3. Verify double-blind anonymization and include the mandatory Impact Statement section before references.
4. Inspect every rendered PDF page via `render(pdf-page)` and `look` to verify two-column float placement, readable figure typography, and zero clipped plots.
