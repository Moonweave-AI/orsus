---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-team-swarm-events

English | [中文](2026-12-03-team-swarm-events.zh.md)

## Summary

Adds the Team swarm events team/wave, team/span, team/handoff, team/insight, and team/state, and optional Org identity fields and model on the team/member roster record.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-team-swarm-events
baseline: false
changes:
  - root: "event:team/handoff"
    previous: null
    after: "6339386fe5d1af1449a90f164dcaf856e87ebd462d0c4a992a6bbf00cdc74a0f"
    decision: same-version
  - root: "event:team/insight"
    previous: null
    after: "38d0d9f5c2645a1a935d11e03883ca8e7c69815ee295e7fc182063b508823186"
    decision: same-version
  - root: "event:team/member"
    previous: "2026-09-11-initial"
    after: "4ef11b5e95c0d8a8dbe3170cbe891837e7618f7cc804c40555c2d75a70276930"
    decision: same-version
  - root: "event:team/span"
    previous: null
    after: "2dc01c911f09b5437b89cfa7cb32ba8fd69330153b561258ca9be361a58bc371"
    decision: same-version
  - root: "event:team/state"
    previous: null
    after: "11dfd7da49ce6b6477accb711933de33dbae2f57e1f98fa54065415a690e43ab"
    decision: same-version
  - root: "event:team/wave"
    previous: null
    after: "c987a33ca24ea2e013bcd4781bc05dabce410df494267cab08861bb76f623ce5"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

New roots are ignorable events that older readers skip, and no existing event is reinterpreted. The added team/member fields are optional, so records without them stay valid and readers treat absence as no Org identity. Older writers never emit the new events, and the Team replay selects records by TeamId and keeps the roster, task board, and mailbox state unchanged when swarm records are absent.

<a id="verification"></a>
## Verification

pnpm run verify-persistence-changes accepts the recorded changes; the Team replay of logs without swarm events is covered by the existing agent-team tests.

<a id="dev-note"></a>
## Dev Note

None.
