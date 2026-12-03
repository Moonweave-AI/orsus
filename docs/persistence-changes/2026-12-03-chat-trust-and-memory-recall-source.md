---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-chat-trust-and-memory-recall-source

English | [中文](2026-12-03-chat-trust-and-memory-recall-source.zh.md)

## Summary

Adds an optional trust field to chat message sources and a memory-recall message source for memory recalled into an idle resident thread.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-chat-trust-and-memory-recall-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "1e4984944cc1a8d1bdb482f948cb1c852be9913f6e9a4ec4c0fd6dcf9bb294d8"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "5dce1cb97141f3b56b33a9a297ea0caa50b2073b2c2575e68fa433baae968adb"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "5b1eb4d922d0bc9b5baefe00236d654abacee427c065ecdd944f2d3f4fe37d4c"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-29-inbox-decision-and-approval-source"
    after: "d8582649301a37bced04da15e560ff29130a954c71bada12ac1ef20cc87716c1"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

MessageSourceMap is merge-extensible and consumers fall through unknown kinds. An older reader classifies an unknown memory-recall source as untrusted input and never as owner input, so it fails closed. A newer reader treats a chat source without trust as untrusted, which is stricter than before and needs no rewrite of existing logs; the resident input trust projection moves to state version 6, so cached projections are recomputed from the log. Recalled memory written before this change keeps its user source without an owner entry, which both readers already classify as untrusted. Same-version is safe because no reader interprets either change as more trusted than the writer intended.

<a id="verification"></a>
## Verification

./node_modules/.bin/vitest run packages/experimental/duty packages/experimental/space-chat packages/experimental/autonomy packages/experimental/memory packages/experimental/memory-sqlite packages/experimental/tool-memory packages/experimental/human-inbox: 71 files, 1092 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
