---
name: venue-acm
description: Format and verify an ACM conference or journal manuscript in LaTeX using acmart.cls, two-column sigconf layout, ACM-Reference-Format citations, CCS concepts, and claim-backed numeric macros. Load when preparing or revising an ACM submission.
---

# ACM Manuscript Style

Prepare an ACM (`acmart`) submission complying with TAPS-compatible packages, CCS taxonomy metadata, and full claim and visual verification.

## Layout and Style Requirements

- **Document class and style**: `\documentclass[sigconf,anonymous,review]{acmart}` (drop `anonymous,review` for camera-ready; use `acmsmall`/`acmlarge` for PACM/TOG journals) loading `acmart.cls`.
- **Column mode**: Two-column (`sigconf`) by default (`10pt` Libertine/Inconsolata via `acmart`).
- **Page limit**: Default **10 pages** excluding references (adjust `maxPages` to match the specific SIG conference CFP).
- **Citations and bibliography**: Use `natbib` (`\cite{...}`, `\citet{...}`, `\citep{...}`) with `\bibliographystyle{ACM-Reference-Format}`.
- **Metadata and accessibility**: Include `\begin{CCSXML}...\end{CCSXML}`, `\keywords{...}`, and `\Description{...}` alt text on every figure.

## Verification Checklist

1. Derive every reported number and table cell from `generated/macros.tex` and `generated/table-*.tex` linked to verified `ctx.evidence` claims.
2. Confirm `acmart.cls` is loaded in `.log`, use only TAPS-approved LaTeX packages, and resolve all undefined references, citations, and overfull boxes.
3. Verify double-blind anonymization when `anonymous` is enabled and confirm every figure includes `\Description{...}`.
4. Inspect every page via `render(pdf-page)` and `look` to catch clipped figures, unbalanced columns, overflowing tables, and blank pages.
