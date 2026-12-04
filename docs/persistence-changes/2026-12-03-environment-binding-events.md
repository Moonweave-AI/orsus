---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-environment-binding-events

English | [中文](2026-12-03-environment-binding-events.zh.md)

## Summary

Adds the environment/bound and environment/changed Session events that log which environment an Agent's tools run in.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-environment-binding-events
baseline: false
changes:
  - root: "event:environment/bound"
    previous: null
    after: "e4c7a4c5912554f9e4582961bfd75706c8e81050170ffb993c8f7075e5cc82d7"
    decision: same-version
  - root: "event:environment/changed"
    previous: null
    after: "28fd22f54aede0fa83908b1ce67cd075ef4d96d83a9347f8fb863b28250bd6d9"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Logs without environment binding are unchanged, so new readers read all existing records. The events are required on read and carry no ignorable marker, because the facts decide which world the model's tools run in. An older reader that meets either type is not in the known event vocabulary; validateStoredEvents refuses the log with SessionFormatUnsupportedError before adopting any event, so nothing executes, mutates or is truncated as corruption recovery. Sessions that never bind an environment stay readable by older readers.

<a id="verification"></a>
## Verification

./node_modules/.bin/vitest run packages/experimental/environment packages/core/session --maxWorkers=2: 60 files, 1175 tests passed. The refusal of unknown non-ignorable event types is covered by packages/session/session-persistence/tests/storage-contract.spec.ts.

<a id="dev-note"></a>
## Dev Note

None.
