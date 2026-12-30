---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-29-ssh-profile-owner

English | [中文](2026-12-29-ssh-profile-owner.zh.md)

## Summary

Adds the `ssh-profile` owner variant to `EnvironmentOwner` in `environment/bound` and `environment/changed` events.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-29-ssh-profile-owner
baseline: false
changes:
  - root: "event:environment/bound"
    previous: "2026-12-27-environment-notice"
    after: "32e3c050651e6a830e1dda3c8c75d4898edae4e8db21ba0088d3cbba1a643403"
    decision: same-version
  - root: "event:environment/changed"
    previous: "2026-12-27-environment-notice"
    after: "5e202e67873ecfff2b9a548ea85c76bf5dff4a4ef5871022c5c1741bf5d16383"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing session records with `session`, `agent`, `role`, or `user` owners remain valid without migration. Readers dispatch on the `owner.kind` discriminant; older readers that only inspect known owner kinds safely treat unrecognized SSH profile ownership as non-matching without corrupting session replay.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/environment/tests/environment.spec.ts packages/experimental/environment/tests/binding.spec.ts: all tests passed.

<a id="dev-note"></a>
## Dev Note

None.
