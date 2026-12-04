---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-skill-source-trust

English | [中文](2026-12-03-skill-source-trust.zh.md)

## Summary

Adds an optional trust stamp (`'internal' | 'untrusted'`) to the `skill-catalog` and `skill-invocation` message sources so taint can mark skill messages backed by untrusted workspace files.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-skill-source-trust
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-03-bus-envelope-trust"
    after: "d5342b0b03635b2bde53338481266a33a0087e3eac224e01d476ca4b121471bd"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-03-bus-envelope-trust"
    after: "a6c6278ecc2db1813050ffaef2d2d5affa29d90031db14240cb422863c35c7d7"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-03-bus-envelope-trust"
    after: "0442822027b7fa780999941a65edddad38bd9059039cfee1428085dc8cecf11a"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-03-bus-envelope-trust"
    after: "47d9a611fb99c24bb4db9a1d7b4369c4708823ad0621612c41183e2483705c47"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid because `trust` is optional and `source.kind` already discriminates `skill-catalog` and `skill-invocation`. An older reader ignores the unknown optional field; a newer reader treats `trust: 'untrusted'` as untrusted in the taint projection and treats records without `trust` as `internal` Host context as before. No unsafe interpretation occurs in either direction.

<a id="verification"></a>
## Verification

./node_modules/.bin/vitest run packages/experimental/taint/tests/adversarial/s8-1-fix3-attacks.spec.ts --maxWorkers=2: 49 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
