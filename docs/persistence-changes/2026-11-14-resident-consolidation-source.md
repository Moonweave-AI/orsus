---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-14-resident-consolidation-source

English | [中文](2026-11-14-resident-consolidation-source.zh.md)

## Summary

Adds the resident-consolidation message source for nightly self-summary turns.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-14-resident-consolidation-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-12-chat-source"
    after: "e48c90595573bc9813289f17e0e16864c41a87bf3720f0456a8407f0045f148c"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-12-chat-source"
    after: "37b0309a16174dbe8aac4d243a8dc8b25fc62fb7061387d67bb5b5cae7682d3f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-12-chat-source"
    after: "dfe04d4c22c2bd013bd08f2566079a7846e8edd05d1002b1da046109e7b5d418"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-12-chat-source"
    after: "c93faacbf54a8d66af8f0f89c068ab6f837790120d876844046e174d19686dae"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The existing event discriminators and envelopes carry the source. Older readers fall through unknown merge-extensible MessageSource kinds and preserve the message content. Current readers accept earlier source kinds, and the new source conveys no execution authority.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/memory-sqlite packages/experimental/memory packages/experimental/resident: 502 tests in 29 files passed, including the self-summary turn that logs a resident-consolidation user message.

<a id="dev-note"></a>
## Dev Note

None.
