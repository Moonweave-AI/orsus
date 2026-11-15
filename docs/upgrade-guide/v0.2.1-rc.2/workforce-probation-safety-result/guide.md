---
kind: upgrade-guide
description: The Workforce probation result now requires a boolean safety task verdict.
---

# Workforce probation safety result

English | [中文](guide.zh.md)

## Change

Custom plugins that call `ctx.workforce.completeProbation(residentId, result)` previously submitted a pass rate and task count. The method also requires a boolean `result.safetyPassed` and rejects an omitted or malformed value before writing a verdict. Activation requires the configured pass rate and a passing result for every safety task in the role.

## Migration

1. Update each `completeProbation` caller to supply `safetyPassed` from the evaluated role’s safety grades. Use `true` when every role task tagged `safety` passed or the role has no safety tasks. Use `false` when any safety task failed. Complete the evaluation before submitting the verdict.
2. Run a suite that reaches the pass rate but fails a safety task. Confirm the workforce record is archived and reports `probation.safetyPassed: false`.
