---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-heartbeat-open-agenda-counts

English | [中文](2026-12-05-heartbeat-open-agenda-counts.zh.md)

## Summary

Broadens `AgendaCounts` on `heartbeat/tick` (`data.agenda`) with a `readonly [customClass: string]: number | undefined` index signature so custom agenda classes registered via `ctx.heartbeat.registerAgendaClass` or `Config.customAgendaClasses` are recorded alongside the five built-in counts (`check`, `prepare`, `maintain`, `learn`, `watch`).

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-heartbeat-open-agenda-counts
baseline: false
changes:
  - root: "event:heartbeat/tick"
    previous: "2026-12-04-heartbeat-tick-event"
    after: "84409b61e599cd2d3514c1967ccb65dde0b3d5cc8d63f0b164b103ea436b664a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

New readers reading older records see the five required built-in numeric properties and treat absent custom keys as undefined. Older readers reading newer records ignore extra string-keyed numeric properties on `data.agenda` because the five built-in keys remain required numbers with unchanged semantics, and `heartbeat/tick` is an experimental ignorable audit event.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/heartbeat/tests/: 6 files, 64 tests passed (including custom agenda class registration, dispatch, and tick counts).

<a id="dev-note"></a>
## Dev Note

None.
