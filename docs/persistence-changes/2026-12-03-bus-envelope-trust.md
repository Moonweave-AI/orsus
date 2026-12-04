---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-bus-envelope-trust

English | [中文](2026-12-03-bus-envelope-trust.zh.md)

## Summary

Adds an optional trust stamp to the bus_envelope message source, written by the agent bus from the sender's taint.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-bus-envelope-trust
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "b4ef921993a029c468d732ce4411f1a0535605ad8bd3674e162b5e5f85508203"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "7844d1d1e9957f811c68a22b509fd2e92bf92ada03e38d406ed555810f4cf03a"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "7612469b87e0ee66a39fbf41702aa90971b2b65d521d472a440cb1693b129fab"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-03-chat-trust-and-memory-recall-source"
    after: "f9363e884c52065f8a6344959bab959ed9f3056d7cc571df10f9ba0e18c679d4"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records stay valid because the field is optional and the source kind already discriminates. An older reader ignores an unknown optional field and keeps treating the envelope as unstamped, which the taint reader reads as untrusted; a newer reader treats a record without the stamp as untrusted. The stamp can only keep or raise caution, so no unsafe interpretation results in either direction.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/agent-bus/tests/trust.spec.ts packages/experimental/taint/tests/adversarial/adv-12-bus.spec.ts packages/experimental/taint/tests/message-trust.spec.ts: all tests passed.

<a id="dev-note"></a>
## Dev Note

None.
