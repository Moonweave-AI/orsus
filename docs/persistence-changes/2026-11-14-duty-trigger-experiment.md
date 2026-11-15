---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-14-duty-trigger-experiment

English | [中文](2026-11-14-duty-trigger-experiment.zh.md)

## Summary

Adds an optional experiment identity on the duty-trigger message source.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-14-duty-trigger-experiment
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-14-resident-consolidation-source"
    after: "392eaea267a4a9765d16b92d0acbe37c8281b2ffbff9bf1690f258cae36e3d84"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-14-resident-consolidation-source"
    after: "ef409dda21253ea4ce831508d1b7c49e25569d7afb38c2fc675087816ec76718"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-14-resident-consolidation-source"
    after: "4fd8ed5c6f4509246116ebce71abd2f991270e93093ce5d493dc68cd64494e32"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-14-resident-consolidation-source"
    after: "31dcc32a8db5eef13301b0e36d5d96e10fde81ec249141ab004e30b4b7089615"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing duty-trigger messages omit experiment and remain valid. A current reader renders the live charter when the field is absent. The source kind is unchanged. An older reader keeps the message and ignores the optional field. The turn that consumes the message also stores the rendered resident:identity text. New experiment assignment rows include appliedAt. A row that omits appliedAt still parses, and the reader uses at. New assignment rows also store the resident identity fields applied for the trigger. A row that omits them still parses; replaying such an assignment is refused instead of falling back to the live charter. The experiment domain remains version 1.

<a id="verification"></a>
## Verification

pnpm exec vitest run --coverage --coverage.include=packages/experimental/duty/src/**/*.ts --coverage.include=packages/experimental/resident/src/**/*.ts --coverage.include=packages/experimental/workforce/src/**/*.ts packages/experimental/duty packages/experimental/resident packages/experimental/workforce: 53 files, 997 tests passed, with 100% statements, branches, functions, and lines.

<a id="dev-note"></a>
## Dev Note

None.
