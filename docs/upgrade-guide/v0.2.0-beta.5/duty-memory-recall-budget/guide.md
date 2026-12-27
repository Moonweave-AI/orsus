---
kind: upgrade-guide
description: "A duty turn now starts without recalled memory when recall takes longer than memoryRecallBudgetMs."
---

# Set how long a turn waits for memory

English | [中文](guide.zh.md)

## Change

Before, a resident turn waited for memory recall without a limit of its own. Now recall is cancelled after `memoryRecallBudgetMs` (default 15000, at least 100), the turn starts without recalled memory, and the Session records a `memory-recall` message that says so. The admission result and the round entry carry `withoutMemory: true`.

## Migration

1. For a slow memory engine, raise `memoryRecallBudgetMs` in the `config` of `@moonweaveai/orsus-experimental-duty`.
2. Verify in the Session log: no message says that memory did not answer in time.
