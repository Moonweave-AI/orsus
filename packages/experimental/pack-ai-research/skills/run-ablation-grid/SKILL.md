---
name: run-ablation-grid
description: Plan, budget-gate, and execute a controlled baseline-plus-ablation experiment matrix across multiple seeds, tracking runs in MLflow/DVC and recording verified results in research-loop and evidence. Use when running systematic ablations or hyperparameter sweeps.
---

# Run an Ablation Grid

## Objective

Design and execute a disciplined ablation study where every ablation factor is compared against an explicit, controlled `baseline` under identical datasets, evaluation splits, random seeds, and budget caps.

## Workflow

1. **Define the baseline and ablation factors.**
   - Specify the exact `baseline` configuration (model, loss, schedule, optimizer, data pipeline) and the list of ablation factors to vary (either one-at-a-time around the baseline or bounded full-factorial).
   - Verify the plan with `ctx.aiResearchPack.planAblationGrid()` before launching any job so missing baselines, empty ablations, unresolved command template parameters, and budget/run-cap overflows fail loudly up front.

2. **Dispatch into isolated branches.**
   - Convert the validated grid into `ExperimentSpec[]` entries carrying explicit `role: 'baseline'` and `role: 'ablation'` labels and branch isolation (`worktree` or `snapshot`).
   - When a manuscript section triggered the sweep, dispatch through `ctx.researchLoop.spawnAblationFromManuscript()` so the section stays `suspended` until every required run completes and verifies.

3. **Track runs and enforce reproducibility.**
   - Run each matrix cell with its explicit `seed` in MLflow and DVC over `/cache`.
   - Record each finished run in `ctx.evidence` with its complete reproducibility tuple (`commit`, `imageDigest`, `lockfileHash`, `seed`, `command`, `datasetHash`, `metricsHash`, `startedAt`, `endedAt`).

4. **Handle falsifications and retractions cleanly.**
   - If a configuration fails or produces invalid metrics (NaN loss, data leakage, crashed checkpoint), retract its claims via `ctx.researchLoop.retract()` so downstream tables and sections are marked `stale`.
   - If results falsify the active hypothesis, invoke `pivot_framing` rather than silently editing the original question.

5. **Summarize seed-aggregated deltas.**
   - Compute per-variant mean, standard deviation, and delta against the baseline, linking every headline metric to a verified `ClaimId`.
