---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-10-duty-triage-source

English | [中文](2026-11-10-duty-triage-source.zh.md)

## Summary

Adds the duty-triage message source for daily resident classification turns.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-10-duty-triage-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-10-duty-trigger-source"
    after: "862cca6b90a72871fc758c9beb75fc00b89f3cdb9d589c0451d69c4a16c03ead"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-10-duty-trigger-source"
    after: "0e569e68b8bbf7e09ca7e9e6b7fec5c33b6e011d84e508a212728d5fd62b6107"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-10-duty-trigger-source"
    after: "6a8c2464e01fc56181f67666a9dbbb393c0e43169c40da1eaac060ea808e146d"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-10-duty-trigger-source"
    after: "0f15f84d82d599658bf846ed340ae767062e97a10994ad0c2438ad09aacecb28"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The existing event discriminators and envelopes carry the source. Older readers fall through unknown merge-extensible MessageSource kinds and preserve the message content. Current readers accept earlier source kinds, and the new source does not convey execution authority.

<a id="verification"></a>
## Verification

The keyless duty-triage Session replay and the TypeScript and Python SDK projections preserve the recorded request and structured response. The retained triage fixture reopens the original Session with its prior event prefix intact.

<a id="dev-note"></a>
## Dev Note

None.
