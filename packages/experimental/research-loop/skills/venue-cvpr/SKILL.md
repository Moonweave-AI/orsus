---
name: venue-cvpr
description: Format and verify a CVPR / ICCV / ECCV computer vision manuscript in LaTeX using cvpr.sty, 8-page main text limit, two-column layout, numeric citations, review ruler, and claim-backed numeric macros. Load when preparing or revising a CVPR submission.
---

# CVPR Manuscript Style

Prepare a CVPR computer vision manuscript following the official two-column template with high-resolution visual verification.

## Layout and Style Requirements

- **Document class and style**: `\documentclass[10pt,twocolumn,letterpaper]{article}` with `\usepackage[review]{cvpr}` (or `\usepackage{cvpr}` for camera-ready, `\usepackage[pagenumbers]{cvpr}` for arXiv).
- **Column mode**: Two-column (`10pt` Times, review ruler and `\paperID` required during double-blind review).
- **Page limit**: At most **8 pages** excluding references (supplementary material ships as a separate document or post-reference appendix where allowed).
- **Citations and bibliography**: Use `\cite{...}` with `\bibliographystyle{ieeenat_fullname}`.
- **Figures**: Keep teaser figures, qualitative comparisons, and ablation plots sharp at 300 DPI or vector PDF/SVG; never let subfigure labels overlap or clip against column boundaries.

## Verification Checklist

1. Generate all benchmark metrics and ablation tables from verified `ctx.evidence` claims (`generated/macros.tex`, `generated/table-*.tex`); allow zero literal numbers in tables or headline claims.
2. Confirm `cvpr.sty` is loaded in the `.log` transcript, main body stays within 8 pages, and zero undefined references, citations, or missing glyphs remain.
3. Check double-blind anonymization including `\paperID` and image metadata.
4. Inspect every page with `render(pdf-page)` and `look`, zooming into dense qualitative grids and multi-panel figures to verify zero clipped plots or overlapping captions.
