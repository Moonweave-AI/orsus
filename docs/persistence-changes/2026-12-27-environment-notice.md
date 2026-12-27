---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-27-environment-notice

English | [中文](2026-12-27-environment-notice.zh.md)

## Summary

Adds an optional notice to the environment facts, which tells the Agent about a limit of its environment before its first command.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-27-environment-notice
baseline: false
changes:
  - root: "event:environment/bound"
    previous: "2026-12-15-w1-screen-and-takeover-events"
    after: "5b6bb72a4227ffd360081c3a4e4b5bd859f0ab17fc80e0dc98354f485d4a932d"
    decision: same-version
  - root: "event:environment/changed"
    previous: "2026-12-15-w1-screen-and-takeover-events"
    after: "ca8587aa41fb78d22534803c88de0aec5e3f39b95e09e7b707dbe88d3a121ffc"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The format version stays the same. Existing records have no notice and stay valid; the runtime context then shows the environment lines without an extra one. An older release ignores the unknown property when it reads a newer log and shows the same lines, so the Agent learns of the limit only from the error of a refused command. No stored field changes its meaning.

<a id="verification"></a>
## Verification

The binding tests format environment facts with and without the notice. The SSH tests connect to a server without a suitable Node.js and check that the notice names the limit and carries no text of the server.

<a id="dev-note"></a>
## Dev Note

None.
