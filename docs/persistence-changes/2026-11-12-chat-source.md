---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-12-chat-source

English | [中文](2026-11-12-chat-source.zh.md)

## Summary

Adds the chat message source for a space-chat channel message delivered into a resident thread.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-12-chat-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-12-bus-envelope-source"
    after: "9c5e4ef9cb663e2330a7511104f1f47bd694ef408562d22699defd02b0bfa0f2"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-12-bus-envelope-source"
    after: "ab14341400e350ec465ba77a8280624275da022841af1d72c015dcd4be58a75d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-12-bus-envelope-source"
    after: "67fcc3f58b36675e88825088035439acf79d96ee5d3e4ed3f00a3518e488dac3"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-12-bus-envelope-source"
    after: "3fd60eda4475642679677c3ed3f05e0fbc159890e269ff9f22aa871f1b157a9e"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The event discriminators and payload envelopes stay the same. MessageSource is a merge-extensible union whose consumers fall through unknown kinds to the documented default, so an older reader keeps the content of a message with this source. A new reader still accepts every existing source. Readers do not branch on this source to interpret trust or origin.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/space-chat/tests/space-chat.spec.ts --coverage --coverage.include='packages/experimental/space-chat/src/**/*.ts' --coverage.reportsDirectory=packages/experimental/space-chat/coverage: 40 tests passed, with 100% statements, branches, functions, and lines on the new src files.

<a id="dev-note"></a>
## Dev Note

None.
