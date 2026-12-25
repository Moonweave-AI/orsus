---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-21-workspace-restore-notices

English | [中文](2026-12-21-workspace-restore-notices.zh.md)

## Summary

Adds two attribution-only message sources, `checkpoint-restored` and `workspace-restored`, for the notice an Agent receives after its workspace files were restored.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-21-workspace-restore-notices
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-19-z01-event-unions"
    after: "267fe52c5446dfb84d3234b0ca9f88c67af4091e8f207c134154cef1fea18db5"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-19-z01-event-unions"
    after: "8b391edd33d2da208542aea8739212d67a5d371f40606888746793025ddc5eb0"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-19-z01-event-unions"
    after: "65011c7558e6590b40d331c3fe5c198c7ce9d467f7a93b7f794569836715dae1"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-19-z01-event-unions"
    after: "eb5b0082a2c7eb3da91688505ad7e93d97d890e30f2deb3add5e74bad7dbd672"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. Both kinds label a message whose text is stored in full, so a reader that does not know a kind still replays the same model input. No reader branches on either kind, and the restore itself is recorded elsewhere.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/deliverables/workspace-changes/tests/restore.spec.ts packages/experimental/workspace-comms/tests/checkpoint-restore.spec.ts packages/experimental/client-ui-session-workbench/tests/snapshots.host.spec.ts: 54 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
