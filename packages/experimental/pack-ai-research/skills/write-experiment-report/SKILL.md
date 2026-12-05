---
name: write-experiment-report
description: Generate an evidence-backed experiment report and LaTeX macro fragments where every reported number traces to a verified claim and complete MLflow/DVC reproducibility tuple. Use when writing technical experiment reports, tables, or manuscript results sections.
---

# Write an Experiment Report

## Objective

Produce a clear, auditable experiment report (Markdown and/or LaTeX macro + table fragments) in which zero headline or table numbers are hand-typed, every quantitative claim links to a complete run tuple, and negative or retracted results are disclosed transparently.

## Workflow

1. **Audit run reproducibility tuples first.**
   - Validate every MLflow/DVC run referenced by the report using `ctx.aiResearchPack.validateReproducibilityTuple()`.
   - Exclude any run missing `commit`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, or `endedAt`, and exclude any claim whose status is `retracted` or `contradicted`.

2. **Aggregate metrics and generate LaTeX macros from data.**
   - Call `ctx.aiResearchPack.generateExperimentReport()` to compute baseline vs. ablation summaries, verify linked `ClaimId` entries, and emit deterministic `\newcommand` macro definitions (for example `generated/metrics.tex`) alongside the `claims` map.
   - Never type raw literal numbers into LaTeX `tabular` cells or the `abstract`; reference the generated macros exclusively.

3. **State methodology, uncertainty, and cutoff disclosures.**
   - Include seed counts, mean ± standard deviation, hardware/variant (`cpu` or `cuda`), and exact evaluation split hashes.
   - When the campaign has an `asOf` point-in-time cutoff, include the mandatory cutoff disclosure noting that model pretraining weights may still contain later knowledge.

4. **Verify consistency before handoff.**
   - Run `latex-claim-consistency` against the manuscript files, generated macro file, and claim map.
   - Resolve every literal-number, unverified-macro, or retracted-claim finding before marking the report ready.
