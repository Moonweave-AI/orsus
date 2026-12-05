---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-research-loop-cutoff-source

English | [中文](2026-12-05-research-loop-cutoff-source.zh.md)

## Summary

Adds the `research-loop-cutoff` `MessageSourceMap` variant used when `@moonweaveai/dsh-experimental-research-loop` injects a campaign's `frame.asOf` cutoff reminder via `agent.inject()` without adding a new Session event type.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-research-loop-cutoff-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-04-user-model-message-source"
    after: "f0a2b694fee51bd1d3f47e77edc47701ff02488ae6891d843c6d64787e0c3ec7"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-04-user-model-message-source"
    after: "b1df2fc94c7b7a4099c6107394fd9cbce0909d05aac23f94f9597e32081f37ed"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-04-user-model-message-source"
    after: "c00320b54a10d2cbe081664615b0c8ae06f06eb7e8aa067df4056bbfc0e45138"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-04-user-model-message-source"
    after: "0bf3a8d09ba5937aa13c101ddfbd1ea55534110bacea4e43e2bce12141aaee11"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing Session logs contain no `research-loop-cutoff` source entries and remain readable without migration. `MessageSourceMap` is merge-extensible, so readers that do not mount `@moonweaveai/dsh-experimental-research-loop` treat unknown source discriminants safely as plain injected context through the documented default branch without executing side effects or dropping message content. No `SESSION_FORMAT_VERSION` bump is needed.

<a id="verification"></a>
## Verification

`./node_modules/.bin/vitest run packages/experimental/research-loop` passes 3 files (6 tests), including `tests/cutoff.spec.ts` verifying `agent.inject()` activation context without introducing any new Session event type and `CUTOFF_VIOLATION` enforcement on post-cutoff sources.

<a id="dev-note"></a>
## Dev Note

None.
