---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-28-workspace-restore-point-events

English | [中文](2026-11-28-workspace-restore-point-events.zh.md)

## Summary

Adds the ignorable log-only workspace/restore-point and workspace/restored events that record restorable workspace states and the audit of a restore.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-28-workspace-restore-point-events
baseline: false
changes:
  - root: "event:workspace/restore-point"
    previous: null
    after: "10fa657628c0fb12a2b508bcfabaef3c9e9922f09364d75ea90280326fbff8be"
    decision: same-version
  - root: "event:workspace/restored"
    previous: null
    after: "c38f5f2edb9a73272002c534b0a41943b486cb8f8a2b432e8552bdddc533c448"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Two new roots in the same Session format version, both appended with the envelope's ignorable marker. Existing logs contain neither event and stay valid. A reader that predates them retains and skips the records, so a log carrying them reads as before, and resume and fork carry them with the rest of the log. The events are appended only by the workspace-changes plugin and the Session Controller restore path, are never model-visible, and the snapshot a point names stays on the Host, so a point read after a restart is listed but not restorable.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/deliverables/workspace-changes packages/api/session-controller/tests/checkpoints.host.spec.ts: 82 tests passed, with 100 percent coverage of packages/deliverables/workspace-changes/src and packages/api/session-controller/src/checkpoints.ts.

<a id="dev-note"></a>
## Dev Note

None.
