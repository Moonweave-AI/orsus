---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-04-user-model-message-source

English | [中文](2026-12-04-user-model-message-source.zh.md)

## Summary

Adds the user_model message source kind for personalization context injected from the user model.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-04-user-model-message-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-03-skill-source-trust"
    after: "9f4249a22e9a1f7112a55a765ae52d744a6b5555ee8fba71553823a0f3b3251b"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-03-skill-source-trust"
    after: "53a76e3a77e55c5b20f1888691469b36a9ecbe3a6b503e1845bd25f43aec7163"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-03-skill-source-trust"
    after: "045872e0c15b27e9cdad9aa89ec968bdcde6b155028deb2e49c3728e31f37737"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-03-skill-source-trust"
    after: "42dc4edc950bf67c5d057faa8733264af76a9fe18b98c52d7ff5ef4f02f9ce80"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

An attribution-only source kind. A reader that does not know user_model keeps the message content and treats the source as an unknown kind, as it does for every merge-extensible source. Existing logs contain no such source, and only the user model plugin writes it. The Session format version is unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/user-model: the injection tests find the user/message event with source kind user_model whose text equals the injected text.

<a id="dev-note"></a>
## Dev Note

None.
