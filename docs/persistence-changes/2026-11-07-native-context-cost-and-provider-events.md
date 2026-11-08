---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-07-native-context-cost-and-provider-events

English | [中文](2026-11-07-native-context-cost-and-provider-events.zh.md)

## Summary

Adds native context and native attempt attribution, optional provider cost, ignorable page and space audit events, and Cantilune provider event identifiers while retaining the released DeepSeek identifiers for reads.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-07-native-context-cost-and-provider-events
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-13-user-rpc-principal"
    after: "0cb42e87f2c8900f8cc8bd4f864ecab74e85d519c5fe32f679e8b828a3cf4ee4"
    decision: same-version
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "39aea4918333186466d0ef13e5e330d432c2e5f679709684037119207b9ec39a"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-09-16-session-format-v4"
    after: "b33384cad1bb37fde7462b897a6147555998e990aeff8240758b606bee2ba568"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-09-16-session-format-v4"
    after: "b2200ff436821da1fac464f76fa7e4b90dd3b4def5a5aa906562850dde0b1314"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "064f70985342c76dbe1688ecf3c42de2ab8e9e6a7a677f2bd07cc3f77f966f1a"
    decision: same-version
  - root: "event:page/used"
    previous: null
    after: "af6307498d64a36801903e10bc9a3a420f8e5fa867469c12f23b992e713708f4"
    decision: same-version
  - root: "event:session-log-cantilune/delivery-accepted"
    previous: null
    after: "85bc3e5fcae38d0446a33d13ab1703a0dadfe2d01e06b189800e21027321e98f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-13-user-rpc-principal"
    after: "0ec5a154c6a52141c6558f873e6f496f09bd71ccc9d2800dbde512aca55d23ef"
    decision: same-version
  - root: "event:space/context"
    previous: null
    after: "cdcdc7107c5af7d1dccce1e4249940e654a9ddb4d129865d5493859c7d8aab69"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-13-user-rpc-principal"
    after: "ae34b133c5876d09c73fa6863f5e185dc11b6023428140a51641fbf0a94326dc"
    decision: same-version
  - root: "event:web/cantilune-search-llm-request"
    previous: null
    after: "656edf989c581ae942c2d53eeec5264920c88808ff3fd9fe50dcbb5b49213492"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Current readers accept existing records with absent costUsd and retain released provider identifiers through V0–V4 restoration. The two historical provider event declarations keep their accepted payload schemas. Current writers use the new Cantilune identifiers; both delivery identifiers fold into the same watermark only for the exact Session and format generation. Native attribution records retain message text and metadata without loading their producer; unrecognized attribution kinds do not confer execution or page access authority. Optional costUsd does not change token accounting or message projection. The page/used and space/context producers mark their audit events ignorable, so readers without these event types retain and skip them. The new delivery and search events are required: readers without their discriminators reject them before generation recovery or mutation. This safe refusal keeps Session format 4 but provides no downgrade guarantee. The refusal tests model the prior recognized-event set using the current storage implementation; they do not execute an older released binary. Committed generation bytes and accepted historical schemas are preserved.

<a id="verification"></a>
## Verification

Direct Vitest, one worker: V0–V4 format packages, format catalog, mixed legacy/current watermark tests, and JSONL required-event refusal tests passed: 45 files, 1218 tests. The tests include producer-free native attribution, retained ignorable audit rows, optional fractional costs, exact active delivery ownership, legacy system-prompt producer identity, mixed watermark recovery, and unchanged generation bytes on unsupported required events for read and read/write opens. The summary-cost fixture was then narrowed to typed optional usage and its five-case owning suite passed. Historical corpus ownership passed 3 cases; independent replay evidence covers 19 legacy generations and 8 headless scenarios. The final fixture receipt verifies 598 protected committed generations against HEAD and preserves 20 pre-existing new counterparts.

<a id="dev-note"></a>
## Dev Note

None.
