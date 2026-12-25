---
kind: upgrade-guide
description: "Blocked tasks, goal progress and waiting items are counted by new rules."
---

# Blocked tasks, goal progress and waiting items are counted differently

English | [中文](guide.zh.md)

## Change

- A task counts as blocked when it carries the blocked mark and is neither done nor canceled. Adding a dependency while a blocker is open, or reopening a blocker, sets the mark; closing the last open blocker clears it. A dependency recorded with `blocked: false` is not counted.
- Goal progress is the mean of its key results, weighted by key result weight (equal by default), and 0 without key results. Tasks of linked projects and the achieved status no longer change the figure. The goal entity carries `progress`, and so does each of its key results.
- The organization page counts as waiting every open item an agent raised other than information and mentions, including alerts and snoozed items.

Stored data is not rewritten.

## Migration

1. A goal that relied on linked project tasks for its figure needs a key result that measures that work.
2. A task that should count as blocked without a new dependency change needs the mark set on the task.
