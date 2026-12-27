---
kind: upgrade-guide
description: "Automation runs now end when the agent's turn ends, and scheduled rules skip a due time while busy."
---

# Read automation run outcomes anew

English | [中文](guide.zh.md)

## Change

Before, an `ask-resident` step counted as done once the request was delivered. The run now stays `running` until the agent's turn ends and fails with a reason code such as `interrupted`, `declined` or `model-error`. A step that names a page succeeds only if the page changed; otherwise it fails as `page-not-written`, unless the agent called the new tool `automation_nothing_new`, which records `nothing-new: <reason>`.

A schedule rule without `overlap` now defaults to `skip` (before: `queue`): a due time during an open run, or while a run waits for the member, is recorded as `skipped`.

## Migration

1. Update programs that read `runs()` or `onRun`: treat `running` as unfinished and read the receipt detail.
2. To keep queueing, set `overlap: queue` on the schedule rule.
3. Verify with a short test schedule: the run reaches a final outcome only after the agent finishes.
