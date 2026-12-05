---
name: venue-acl
description: Format and verify an ACL / EMNLP / NAACL manuscript in LaTeX using acl.sty, 8-page long-paper limit, two-column layout, natbib citations, mandatory Limitations section, and claim-backed numeric macros. Load when preparing or revising an ACL-family submission.
---

# ACL Manuscript Style

Prepare an ACL, EMNLP, or NAACL manuscript conforming to the ACL ARR template and automated manuscript checks.

## Layout and Style Requirements

- **Document class and style**: `\documentclass[11pt]{article}` with `\usepackage[review]{acl}` (use `\usepackage{acl}` for camera-ready or `\usepackage[preprint]{acl}` for preprints).
- **Column mode**: Two-column (`11pt` Times font, `\usepackage{times}`, `\usepackage{latexsym}`).
- **Page limit**: At most **8 pages** for long papers (4 pages for short papers), excluding the mandatory Limitations section, Ethics Statement, references, and appendices.
- **Citations and bibliography**: Use `natbib` (`\citep{...}`, `\citet{...}`, `\cite{...}`) with `\bibliographystyle{acl_natbib}`.
- **Mandatory sections**: Include an unnumbered `\section*{Limitations}` immediately after the conclusion before references.

## Verification Checklist

1. Emit all reported evaluation numbers and tables from verified `ctx.evidence` claims (`generated/macros.tex`, `generated/table-*.tex`) so `latex-claim-consistency` passes with zero unlinked literals.
2. Confirm `acl.sty` is loaded in `.log`, line numbers appear in review mode, citations resolve cleanly in `.blg`, and two-column boxes stay within the overfull bound.
3. Verify double-blind anonymization across prose, footnotes, and linked code repositories.
4. Run `render(pdf-page)` and `look` on every page to ensure narrow two-column tables and linguistic examples do not overflow column gutters.
