---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-04-capability-installed-event

English | [中文](2026-12-04-capability-installed-event.zh.md)

## Summary

Adds the capability/installed Session event that logs which catalog capability a person approved for an Agent and where it was installed.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-capability-installed-event
baseline: false
changes:
  - root: "event:capability/installed"
    previous: null
    after: "8fa6475b97a4f442d7922b77101a746bb874f617a91593dbd70fe9d81522caac"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Logs without installs are unchanged, so new readers read all existing records. The event is required on read and carries no ignorable marker, because it decides which tools the Agent has. An older reader that meets the type is not in the known event vocabulary; validateStoredEvents refuses the log with SessionFormatUnsupportedError before adopting any event, so nothing executes, mutates or is truncated as corruption recovery. Sessions that never install a capability stay readable by older readers. SESSION_FORMAT_VERSION is not bumped.

<a id="verification"></a>
## Verification

./node_modules/.bin/vitest run packages/experimental/capability-catalog --maxWorkers=2: 105 tests passed, including the integration spec that logs the event through the real approval service and plugin manager. The refusal of unknown non-ignorable event types is covered by packages/session/session-persistence/tests/storage-contract.spec.ts.

<a id="dev-note"></a>
## Dev Note

None.
