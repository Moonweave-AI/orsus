---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-29-inbox-decision-and-approval-source

English | [中文](2026-11-29-inbox-decision-and-approval-source.zh.md)

## Summary

Adds the attribution-only message source kind inbox_decision, which carries a human's note on a decided inbox item into the author's resident thread, and the optional by and source fields on approval/decided, which record who or what decided an approval.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-inbox-decision-and-approval-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "89286724bed4df2e04c03da03eefa94820f86667de24993f9ed2a28892a8a7dd"
    decision: same-version
  - root: "event:approval/decided"
    previous: "2026-09-11-initial"
    after: "59845d7e2d196972c57ac621cb207501ba7c4624496ddb2b434c4cc68cbdbf9e"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "7f64542c9f0eabcb07a547443ba94d9792fd2cd651a9ad32ec0da74ada059fab"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "85da35cbf6cc4e5a779ebb98876e78c2d82c7b2eef9a0a8280836867b9766fc0"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-27-user-prompt-owner-entry"
    after: "f5c1729f081fa4e6bb9d673446a65b62e0f35c8025f49aad654000d7c29d5a2b"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid: the new source kind only adds a union member and the two approval fields are optional. A reader that does not know the kind keeps the message as an unknown attribution and does not interpret it; a reader that predates the approval fields ignores them. The inbox writes inbox_decision, and the approval answerers write by and source only when they know the decider. Absence of source does not imply an allowance or a human decision.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/experimental/human-inbox packages/interaction/user-approval packages/experimental/autonomy: tests passed, including note delivery through agent.inject and allowance-sourced approval records.

<a id="dev-note"></a>
## Dev Note

None.
