---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-04-heartbeat-tick-event

English | [中文](2026-12-04-heartbeat-tick-event.zh.md)

## Summary

Adds the ignorable heartbeat/tick Session event that records how a resident heartbeat tick ended.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-heartbeat-tick-event
baseline: false
changes:
  - root: "event:heartbeat/tick"
    previous: null
    after: "ef25cfc39a5bfa8f8f5cd5ff8479508ace64ce24129c1166117040701f7eecca"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

A new event type with the ignorable flag. A reader that does not know heartbeat/tick skips it, and no earlier reader meets it because only the heartbeat plugin appends it. Existing logs contain no such event. The Session format version is unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/heartbeat: tick resolution tests append the event as ignorable and the real-composition test finds it in the thread Session.

<a id="dev-note"></a>
## Dev Note

None.
