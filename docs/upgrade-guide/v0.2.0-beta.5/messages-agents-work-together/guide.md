---
kind: upgrade-guide
description: "Agents named together now work at the same time, and unfinished turns wait for continueRound after a restart."
---

# Expect agents in one round to work together

English | [中文](guide.zh.md)

## Change

Before, agents in a conversation spoke one at a time. Now up to `agentsAtOnce` of them (default 3) work at once; one waiting for approval frees its place. The `group` entity’s `floorQueue` adds `round` and `agents` with `phase` and `reason`, direct messages have a round too, and `speaking` is absent when nobody runs. `stopChannelAgents` accepts `resident` to stop one agent. The new `continueRound { conv, round, resident? }` restarts interrupted, failed or stopped agents and refuses with `round.superseded` or `round.nothing-to-continue`. After a restart, unfinished turns are `interrupted` and do not restart by themselves. A turn that logs and streams nothing for `turnSilenceMs` (default 180000), or `toolSilenceMs` (default 1800000) while a tool runs, is cancelled and marked failed.

## Migration

1. Set `agentsAtOnce: 1` in the `config` of `@moonweaveai/orsus-experimental-workspace-comms` to keep one agent at a time.
2. Raise `turnSilenceMs` or `toolSilenceMs` there for work that stays quiet longer.
3. Programs that read `floorQueue`: read `agents`, not only `speaking`.
4. Verify by naming two agents in one message: both show as running.
