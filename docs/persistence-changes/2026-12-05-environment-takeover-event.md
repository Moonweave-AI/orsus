---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-environment-takeover-event

English | [中文](2026-12-05-environment-takeover-event.zh.md)

## Summary

Adds the environment/takeover Session event that logs when a human takes over an Agent's environment and when control returns.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-environment-takeover-event
baseline: false
changes:
  - root: "event:environment/takeover"
    previous: null
    after: "9c03ece443724c6403844ef98fa16d1d580c3ad8af3828ea7a063febd973b9ef"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Logs without takeovers are unchanged, so new readers read all existing records. The event is required on read and carries no ignorable marker, because a returned record reports that the environment changed outside the Agent's own actions and a later change builds the model-visible takeover summary on it. An older reader that meets the type is not in the known event vocabulary; validateStoredEvents refuses the log with SessionFormatUnsupportedError before adopting any event, so nothing executes, mutates or is truncated as corruption recovery. A started record without a returned record means the Host stopped during the takeover. Sessions that never see a takeover stay readable by older readers.

<a id="verification"></a>
## Verification

./node_modules/.bin/vitest run packages/experimental/client-ui-environment-view/tests/takeover.host.spec.ts packages/experimental/client-ui-environment-view/tests/controller.host.spec.ts --maxWorkers=2: 2 files, 45 tests passed. The refusal of unknown non-ignorable event types is covered by packages/session/session-persistence/tests/storage-contract.spec.ts.

<a id="dev-note"></a>
## Dev Note

None.
