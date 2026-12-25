---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-22-session-folder-and-threshold

English | [中文](2026-12-22-session-folder-and-threshold.zh.md)

## Summary

Adds two events that record a Session's own choices: `sandbox/writable-folder` for a folder outside the workspace that a person let the Session write to, and `compaction/threshold` for the automatic compaction threshold a person chose.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-session-folder-and-threshold
baseline: false
changes:
  - root: "event:compaction/threshold"
    previous: null
    after: "f8ac8e50dd3fa71cbafe329c40eead7778a4dfbd8d8f051c57f5a037cef641f8"
    decision: same-version
  - root: "event:sandbox/writable-folder"
    previous: null
    after: "e288ee0ffa58eccd75b11ea9a31b3f78e22471fa2101e0ac7d5268a513ace010"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs stay valid, because no existing event changes. The product writes both events with `ignorable: true`, so an earlier reader skips them. Without `sandbox/writable-folder` the Session writes only inside its workspace; without `compaction/threshold` the backend policy applies.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/sandbox/sandbox-policy/tests/writable-folders.spec.ts packages/compaction/compaction-basic/tests/compaction-basic.spec.ts packages/llm/token-meter/tests/context-breakdown-projection.spec.ts packages/api/session-controller/tests/session-context.host.spec.ts: 166 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
