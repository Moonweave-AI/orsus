---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-12-bus-envelope-source

English | [中文](2026-11-12-bus-envelope-source.zh.md)

## Summary

Adds the bus_envelope message source for an agent-bus envelope delivered into a resident thread.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-12-bus-envelope-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-10-duty-triage-source"
    after: "1e7c63977b6a79f8c3ae4450ab1dda0b567ad4b0f858a3406586aa4f3e343eb2"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-10-duty-triage-source"
    after: "8ee0021e6a179458308eea9d3c8c858207d9e612222921b41e8c622b83672c99"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-10-duty-triage-source"
    after: "64d0ed1dc7ffcaa963034f255889b4f0d5adf6652317da35ec827cf72692c12a"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-10-duty-triage-source"
    after: "643640cc3414ca7c97b77b7ef24c0f11ece419dd1d2fa482ab62bc8f09d69d17"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The event discriminators and payload envelopes stay the same. MessageSource is a merge-extensible union whose consumers fall through unknown kinds to the documented default, so an older reader keeps the content of a message with this source. A new reader still accepts every existing source. Readers do not branch on this source to interpret trust or origin. The service fills hop and causedBy; they are not fields of the message source.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/agent-bus packages/experimental/tool-agent-bus --coverage: 4 files, 23 tests passed, with 100% statements, branches, functions, and lines on the new src files.

<a id="dev-note"></a>
## Dev Note

None.
