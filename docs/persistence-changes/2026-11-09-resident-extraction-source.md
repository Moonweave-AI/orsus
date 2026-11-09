---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-09-resident-extraction-source

English | [中文](2026-11-09-resident-extraction-source.zh.md)

## Summary

Adds the resident-extraction message source for logged episode maintenance inputs.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-09-resident-extraction-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "21bd0cb9e4fb673b90934a3cb200f3a010d217d7160a3151ead2927614beaa3d"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "a2e741cb40a4389f51042c80696f20fd68e109ae334aa572620694e8cdcac095"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "fd11f8b8e5f699c85c4241ed20096ac3d3cca873590041c060b58928f9587482"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-07-native-context-cost-and-provider-events"
    after: "dc99df9edd0ff8ab00ad271ed506ba9c9df8d5989b2d5049058b05c6f37f4472"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The event discriminators and payload envelopes stay the same. Older readers accept nonempty source kinds on user and developer messages and preserve the content. New readers still accept existing sources. An unknown source kind does not activate an extraction job, which requires a resident-owned durable job.

<a id="verification"></a>
## Verification

Focused resident and SQLite runs passed 61 tests. The composed Host reads maintenance Session JSONL on restart and matches the recorded input by its message id before committing or reconciling a receipt.

<a id="dev-note"></a>
## Dev Note

None.
