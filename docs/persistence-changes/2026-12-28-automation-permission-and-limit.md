---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-28-automation-permission-and-limit

English | [中文](2026-12-28-automation-permission-and-limit.zh.md)

## Summary

Records two facts of triggered work on its first message: the permission a person chose for the automation rule, and the token limit of the whole run.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-28-automation-permission-and-limit
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "dd90d72cca86efefa1c5df55970cdbd2d274f582b5f7186a183e43ca055d1e1f"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "a447f63d64d3a4034469b59eb89787d81a80adf5b71418119ccb19db85c036f9"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "0abfa5bad14a5dafb0cd32ba35554ecc0c7c0595a0da2e8e0170c36cba8b8866"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-26-cli-workers-and-work-sessions"
    after: "f5c51943db01b8dad5d413c7eab9ad1f054bea57cbad4a75a9a8af6035ae43e9"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The format version stays the same. Existing records have neither property and stay valid: the work then follows the level of its duty and the budget opened at admission, as before. An older release ignores both unknown properties when it reads a newer log and applies its own duty level, which allows less than a chosen permission, never more. With the limit in the log, a restarted Host continues to count the same run. No stored field changes its meaning.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/duty/tests packages/experimental/autonomy/tests packages/experimental/automations/tests: the tests cover triggered messages with and without the permission and the limit, a restart in the middle of a run, and a run that reaches its limit.

<a id="dev-note"></a>
## Dev Note

None.
