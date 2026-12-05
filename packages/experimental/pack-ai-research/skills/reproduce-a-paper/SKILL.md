---
name: reproduce-a-paper
description: Reproduce an empirical AI/ML paper end-to-end inside an isolated environment, verifying code, dataset, lockfile, random seeds, and metrics against published claims in the evidence ledger. Use when tasked with reproducing a paper or PaperBench/ScienceAgentBench baseline.
---

# Reproduce a Paper

## Objective

Reconstruct a paper's experimental pipeline from its TeX/PDF specification and reference code (or clean-room implementation) with a complete reproducibility tuple in `ctx.evidence`, comparing reproduced metrics against the paper's stated baseline without fabricating or smoothing numbers.

## Workflow

1. **Ingest the paper and extract claims.**
   - Fetch metadata and TeX source (or PDF) via `ctx.scholar` or the `scholar` MCP server.
   - Record every target metric, dataset split, hyperparameter, and hardware note as claims in `ctx.evidence` with `arxiv` or `doi` sources carrying exact section, table, or figure locators.
   - If the campaign sets an `asOf` date, verify no post-cutoff checkpoint or paper leaks into the reproduction.

2. **Pin the environment and data.**
   - Resolve dependencies with `pixi run -e cpu` or `pixi run -e cuda` over `/cache`, and record the lockfile hash (`pixi.lock`) and environment image digest (`sha256:...`).
   - Download or stage datasets via DVC or Hugging Face Hub (`HF_HOME=/cache/huggingface`), computing and recording the dataset SHA-256 hash.

3. **Implement or patch the training and evaluation code.**
   - Use coding subagents (`subagent-*`) in an isolated branch or worktree when building missing modules from the paper's pseudocode and equations.
   - Keep random seeds explicit (`--seed`), log every run to MLflow (`MLFLOW_TRACKING_URI`), and emit machine-readable metrics JSON.

4. **Record the full reproducibility tuple.**
   - For each run, record `commit`, optional `patchHash`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, and `endedAt` via `ctx.evidence.recordRun()`.
   - Never attach a `result` claim to an incomplete run tuple.

5. **Compare against published numbers and diagnose gaps.**
   - Report mean and standard deviation across at least three seeds when compute permits.
   - Classify each claim as `supported`, `contradicted`, or `unverified` with explicit variance analysis (hardware precision, library versions, missing preprocessing details) and store the report artifact.
