---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-mcp-apps-call-limits

English | [中文](2026-12-05-mcp-apps-call-limits.zh.md)

## Summary

Adds the refusal codes arguments-too-large, too-many-calls, rate-limited and approval-unavailable to the mcp-apps/call audit event, and an optional suppressed count for coalesced refusals.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-mcp-apps-call-limits
baseline: false
changes:
  - root: "event:mcp-apps/call"
    previous: "2026-12-03-mcp-apps-events"
    after: "858a30e3e164ac9b6e0750e14360d8c8ac01f5ae47728d5a7364b6edcc81e42a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The mcp-apps/call event is always appended with ignorable: true. A new reader reads existing records, whose codes are a subset of the new union and which carry no suppressed field. An older reader that meets a record with a new code or a suppressed count skips the ignorable event; nothing executes or is replayed from it, because the event is an audit record of an MCP App call and no reader rebuilds state from it. SESSION_FORMAT_VERSION is not bumped.

<a id="verification"></a>
## Verification

./node_modules/.bin/vitest run packages/experimental/mcp-apps-host/tests/host.spec.ts: 61 tests passed, including the refusal-code and coalescing cases.

<a id="dev-note"></a>
## Dev Note

None.
