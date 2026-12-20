---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-19-z01-event-unions

English | [中文](2026-12-19-z01-event-unions.zh.md)

## Summary

Acknowledges three union transitions on the current session format: adding `'inline'` to `ApprovalDecisionSource` on `approval/decided`, adding `'agent-plugins-1.1.0'` to `HookDialect` on `hook/invoked`, and removing the `resident-consolidation` declaration from `MessageSourceMap` when `memory-sqlite` was retired (affecting `agent/inbox/spliced`, `developer/message`, `user/message`, and `session/title-llm-request`).

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-19-z01-event-unions
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-17-memory-recall-context-form"
    after: "719fd58c0d0eb2e8d6bdd0a83cdff4368aa07f2da750ebe486196dcacba2af05"
    decision: same-version
  - root: "event:approval/decided"
    previous: "2026-12-15-w1-screen-and-takeover-events"
    after: "126ba1d8f384452a76d11bf52f8de0b3d0e1a7e0761be19491757acc3bfd2870"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-17-memory-recall-context-form"
    after: "acc7ae88778e9c1a2f54bb3b31f7e4ac8f642107327a78f71aa68be1ec3e3167"
    decision: same-version
  - root: "event:hook/invoked"
    previous: "2026-09-11-initial"
    after: "e3c5bd2afdcf7ec6c2c618e6618a5ab7e948979b513a34aa7c17e924b5a8840d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-17-memory-recall-context-form"
    after: "5f84cec31aac06e5c9b75cac4184500c5f2193c3cf7dbd4471dc8af97f893624"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-17-memory-recall-context-form"
    after: "80753ca352d7022734e54cd049b7c014d0069d3bae0e4bf38a76e57fdcfdba6a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Safe under `SESSION_FORMAT_VERSION` 4 without migrating committed v0-v4 session logs. Both `'inline'` on `approval/decided.data.source` and `'agent-plugins-1.1.0'` on `hook/invoked.data.dialect` are additive discriminated union variants; existing logs never contained them and readers that do not branch on them keep valid structural fields. `MessageSourceMap` is merge-extensible, `packages/client/ui-chat/src/client/conversation-nodes/event-projection.ts` and `packages/client/ui-trajectory/src/client/trajectory-event-projection.ts` fall through unknown message source kinds by keeping their durable kind label, and `packages/experimental/resident/src/context.ts` continues narrowing `resident-consolidation` strings safely, so historical session logs remain readable.

<a id="verification"></a>
## Verification

Ran `VITEST_MAX_THREADS=2 ./node_modules/.bin/vitest run packages/interaction/user-approval/tests packages/experimental/hook-protocol/tests packages/experimental/resident/tests/maintenance.spec.ts` (10 test files, 139 tests passed: `hook-protocol` 83/83 including `events.spec.ts` 11/11 and `portable.spec.ts` 3/3; `user-approval` 49/49; `resident/tests/maintenance.spec.ts` 7/7). Also checked `packages/interaction/user-approval/src/types.ts`, `packages/experimental/hook-protocol/src/types.ts`, and `packages/experimental/resident/src/context.ts` against `docs/persistence-schema.json`.

<a id="dev-note"></a>
## Dev Note

None.
