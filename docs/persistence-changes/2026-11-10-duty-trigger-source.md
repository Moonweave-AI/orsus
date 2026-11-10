---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-10-duty-trigger-source

English | [中文](2026-11-10-duty-trigger-source.zh.md)

## Summary

Adds the duty-trigger message source for trigger messages delivered to resident duty threads.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-10-duty-trigger-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-09-resident-extraction-source"
    after: "574287047a754b33058bda9fc9c50708592966342a0274ee20de00253472fdcd"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-09-resident-extraction-source"
    after: "46a9baa2e0caf0d577237a8d9e0ca46ed0b354b1635bbb667a0eb3643d75c7cc"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-09-resident-extraction-source"
    after: "8922167bf5b4f43ebd8f3cad7af893937b7af2d3c7082848f230975937a1b6b5"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-09-resident-extraction-source"
    after: "88a3b3f837c8c3beea37db212dc25dd7bb596de326e895d25d24e70ba54bdd45"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The event discriminators and payload envelopes stay the same. MessageSource is a merge-extensible union whose consumers fall through unknown kinds to the documented default, so older readers preserve the content of a message with this source. New readers still accept existing sources. Readers do not branch on the source to interpret trust or origin.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/duty: 28 tests passed, including delivery of trigger messages through resident threads.

<a id="dev-note"></a>
## Dev Note

None.
