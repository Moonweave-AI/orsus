---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-mcp-apps-events

English | [中文](2026-12-03-mcp-apps-events.zh.md)

## Summary

Adds the ignorable mcp-apps/resource and mcp-apps/call Session events written by the experimental MCP Apps host.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-mcp-apps-events
baseline: false
changes:
  - root: "event:mcp-apps/call"
    previous: null
    after: "e6ebedf70f92a07050665b0c41b69d2ad6d6acbcc83075861e99d81a7dfb00e5"
    decision: same-version
  - root: "event:mcp-apps/resource"
    previous: null
    after: "2d92ec18be1006b5a4a9fcac1aede8c4a8baf181ef741923f2b28abc6395e3d0"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Both events are appended with ignorable true, so an older reader skips them and a newer reader of an older Session sees none; existing records are unchanged and the Session format version stays the same. The events carry identifiers, URIs, server names, attachment references, outcome codes and byte counts only, never tool arguments or results.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/mcp-apps-host --maxWorkers=2: 110 tests passed, covering resource storage, forwarded calls, refusals and the projection fold.

<a id="dev-note"></a>
## Dev Note

None.
