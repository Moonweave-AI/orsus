---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-25-duty-experiment-role-titles

English | [中文](2026-11-25-duty-experiment-role-titles.zh.md)

## Summary

Lets a duty-trigger experiment identity carry no role title or several role titles.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-25-duty-experiment-role-titles
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "cb30d701983d135520deee7af76c01ceea0bae4291b46d9693f4d4d09b4b52df"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "68779bde889fcb4dd936e1e0a6cfd7b27a75a93173f7718ecdc09c7d1a3f796f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "a64005af06c3dd5c205538e4fe640747c437889355554f47fc25d9c43a3d5284"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-14-duty-trigger-experiment"
    after: "6c257d6e6c7ea1c8a30b4deefee32fd6304da5efb30d0ad535f63bf5600e6232"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records keep their roleTitle and render the same identity text. A new record omits roleTitle for a resident without a role and uses roleTitles for two or more. The field only feeds the resident identity context at delivery time; replay uses the recorded context text. An earlier reader of a new record without roleTitle would render an undefined role in a later identity context and gains no access.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/resident/tests/agent-model.spec.ts packages/experimental/resident/tests/context.spec.ts passed, covering zero, one, and several role titles and a queued experiment identity.

<a id="dev-note"></a>
## Dev Note

None.
