---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-27-user-prompt-owner-entry

English | [中文](2026-11-27-user-prompt-owner-entry.zh.md)

## Summary

Adds the optional ownerEntry flag to the user prompt message source.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-user-prompt-owner-entry
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "d07736d9387eb77ae03a0f9d39ba4640ea19ca82f0398e198ffbe432a1d9ea71"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "eb2812712a4cf354fc2d579fd37fb7dfc13d789fde588a27ac7be92a7231d2b9"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "0433df629b98048e34675db87981850d9bb06461a7d5b7f1ba822cd48671ce41"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-duty-experiment-role-titles"
    after: "32b06c9420ffb8254cbfcb4cbcc13902960d706efd2e24db77b52c20ff8ac0b8"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. A reader that does not know the field ignores it. Only the autonomy policy reads it, and a record without it counts as unverified input, so an older log is never granted more authority. The Session Controller writes it only for resident-bound Sessions when an unrestricted owner Peer calls session/prompt directly.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/api/session-controller packages/experimental/autonomy: all tests passed, including the owner-entry cases in remote-access.host.spec.ts and the restored-Session case in permissions.spec.ts.

<a id="dev-note"></a>
## Dev Note

None.
