---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-15-w1-screen-and-takeover-events

English | [中文](2026-12-15-w1-screen-and-takeover-events.zh.md)

## Summary

Adds screen/opened and screen/closed full-screen Session events, generalizes environment/takeover into computer/takeover across host, environment, and browser tab targets, and records the additive approval/decided, approval/policy, environment/bound, and environment/changed persistence fields on s2/integration.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-15-w1-screen-and-takeover-events
baseline: false
changes:
  - root: "event:approval/decided"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "afbeed2bc457ee7c8bfe1d0b0611008a149d7f6793c98167a66040708af35da1"
    decision: same-version
  - root: "event:approval/policy"
    previous: "2026-09-11-initial"
    after: "cbb22a51cf11bbf45350236bb0d0aca11cb4b478f440b3a85e3b13cd17ec252a"
    decision: same-version
  - root: "event:computer/takeover"
    previous: null
    after: "00ac0d14a08d157cc82a43a317ea2fdc312ab6f838c9fa1457fd5739dd1afd2e"
    decision: same-version
  - root: "event:environment/bound"
    previous: "2026-12-03-environment-binding-events"
    after: "c1c2dd806c33c63980ae4adcf945df24c23c1913c037ba28a0a9f9c8c8a68cac"
    decision: same-version
  - root: "event:environment/changed"
    previous: "2026-12-04-environment-change-failed"
    after: "e0a4abec1894800359068beeeac4275bbbf6a7f2f31ed649e0fee1abc4ecb462"
    decision: same-version
  - root: "event:environment/takeover"
    previous: "2026-12-05-environment-takeover-event"
    after: null
    decision: same-version
  - root: "event:screen/closed"
    previous: null
    after: "77dc97f8d2592d36b62a805b86ad3eb3dc3a08bdff87f2809af20142d485ce1f"
    decision: same-version
  - root: "event:screen/opened"
    previous: null
    after: "77362fa64ee15ec1b9953ca7610bf460c93a6edc6064081d23e9c291e560c838"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

All existing released V4 Session logs remain readable without migration because no published release wrote environment/takeover, screen/opened, screen/closed, or the new optional fields. The new events screen/opened, screen/closed, and computer/takeover are required on read and omit ignorable so older readers that lack them in KNOWN_SESSION_EVENT_TYPES refuse the log with SessionFormatUnsupportedError instead of misinterpreting or truncating screen or takeover state. Removing pre-release environment/takeover fails closed the same way if an older pre-release log is opened. Additive optional fields (scope, degradedReason) and extended approval policy/source variants preserve backwards reading of existing V4 records.

<a id="verification"></a>
## Verification

vitest run packages/experimental/screen-session packages/experimental/client-ui-environment-view/tests/takeover.host.spec.ts packages/sdk/client/tests/screen-session-projection.spec.ts packages/sdk/client/tests/takeover-projection.spec.ts and pytest python/sdk/tests/test_screen_session_projection.py python/sdk/tests/test_takeover_projection.py passed.

<a id="dev-note"></a>
## Dev Note

None.
