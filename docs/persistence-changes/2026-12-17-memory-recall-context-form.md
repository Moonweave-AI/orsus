---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-memory-recall-context-form

English | [中文](2026-12-17-memory-recall-context-form.zh.md)

## Summary

Lets a `memory-recall` message source declare a context form, so every-turn memory recall is logged as a `snapshot` context message with its recalled text as one section.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-memory-recall-context-form
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "465ef5a3bc48d48a20581cbd1dd8048a3147f7d28782dab1c308123488a4782d"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "217e3dc0c002541f75b355b5cd5a685b9b36732edd28e019ca2e49cdedc9dcb3"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "7aeafd462663c827459f7ad9062da7d160731ad1f9c945f8f21743a65b6e6c66"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-05-research-loop-cutoff-source"
    after: "18dd1083cd66b6fcfc7869d17a55fdc22e8ea55e8c0875aa03d8d029ef09c3b7"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing `memory-recall` records carry no `form` and remain valid under the undeclared-form alternative. New records keep `kind` and `trust`, so Autonomy input-trust classification reads both the same way, and the added `form: 'snapshot'` with `sections` lets conversation projections treat the message as context instead of a new prompt. The Session format version stays the same because `kind` still identifies the source and `form` selects among already released context presentations.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/tool-memory packages/experimental/duty/tests/direct-message.spec.ts packages/experimental/autonomy/tests/permissions.spec.ts packages/experimental/autonomy/tests/adversarial/adv-06-laundering.spec.ts packages/experimental/memory-pipeline/tests/engine-settings.spec.ts packages/experimental/memory-pipeline/tests/session-flush-integration.spec.ts: 14 files, 218 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
