---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-04-environment-change-failed

English | [中文](2026-12-04-environment-change-failed.zh.md)

## Summary

Adds the reason `failed` to the persisted `environment/changed` event, logged when a new environment cannot be acquired after the previous one was released.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-environment-change-failed
baseline: false
changes:
  - root: "event:environment/changed"
    previous: "2026-12-03-environment-binding-events"
    after: "e2631a577c48f3aff6573c4e8f09f4e611b9b2d67cad6b10499b2575fe1dd534"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records stay valid because no earlier writer produced `failed`. A reader of this version folds the event into the environment binding projection, where `failed` means no environment backs the Session. An older reader that validates the reason rejects the record instead of reading it as another reason, so no reader interprets the value unsafely. Writers in this change log the value only after the old binding is gone, so the log never claims an environment the Agent does not hold.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/environment/tests/binding.spec.ts: the failed-acquire cases log reason failed and project a null current binding with failed set.

<a id="dev-note"></a>
## Dev Note

None.
