---
kind: upgrade-guide
description: "Session turn/end gains the step-cap reason and blocked codes, tool results carry an effect kind, and the context breakdown projection splits file tokens."
---

# Session turn details

English | [中文](guide.zh.md)

## Change

- `turn/end` reason `blocked` may carry a `code`, and the new reason `step-cap` carries the `limit` that ended the turn. Both are same-version additions; readers must handle unknown reasons.
- `tool/result` events may carry `effectKind` (`read`, `search`, `write`, or `run`) for tools that attest it.
- The `contextBreakdown` projection is at state version 7 and adds `filesTokens`.
- The agent-loop config key `maxStepsPerTurn` (unset by default) caps model requests per turn. SDK consumers map `step-cap` to their own stop reason: ACP reports `max_turn_requests`.
- `GET /api/profile.export` downloads all visible Sessions as one ZIP.

## Migration

1. Add `step-cap` to any exhaustive switch over `turn/end` reasons.
2. Read `filesTokens` from `contextBreakdown` instead of deriving file tokens from tool results.
3. To limit steps, set `maxStepsPerTurn` for the agent-loop plugin in `cordis.yml`.
