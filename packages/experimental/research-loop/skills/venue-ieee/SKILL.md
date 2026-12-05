---
name: venue-ieee
description: Format and verify an IEEE conference or transactions manuscript in LaTeX using IEEEtran.cls, two-column layout, numeric IEEE citations, and claim-backed numeric macros. Load when preparing or revising an IEEE submission.
---

# IEEE Manuscript Style

Prepare an IEEE conference or transactions manuscript using `IEEEtran.cls` and verify compile transcripts, claim macros, and page visuals.

## Layout and Style Requirements

- **Document class and style**: `\documentclass[conference]{IEEEtran}` (or `\documentclass[journal]{IEEEtran}` for transactions) loading `IEEEtran.cls`.
- **Column mode**: Two-column layout (`10pt` Times; `\IEEEoverridecommandlockouts` only when funding footnotes are required).
- **Page limit**: Default **8 pages** for full conference papers (override `maxPages` to match the specific symposium or transactions limit).
- **Citations and bibliography**: Use numeric `\cite{...}` with `\bibliographystyle{IEEEtran}` (load `cite` package for compressed numeric ranges).
- **Equations and floats**: Format long equations with `amsmath` (`align` / `multline`) so they never protrude into the column gutter; use `table*` or `figure*` for full-width floats.

## Verification Checklist

1. Generate all empirical metrics and tables from verified `ctx.evidence` claims (`generated/macros.tex`, `generated/table-*.tex`) and verify with `latex-claim-consistency`.
2. Confirm `IEEEtran.cls` is loaded in `.log`, page count respects the configured target, Type 3 fonts are absent, and overfull boxes stay below the configured bound.
3. Check `IEEEkeywords` and balanced final-page columns where required by the target CFP.
4. Run `render(pdf-page)` and `look` on every page to confirm two-column equations, block diagrams, and plots are unclipped and legible.
