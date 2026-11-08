---
kind: upgrade-guide
description: "Workspace snapshots omit unreferenced historical document bodies; consumers load revision metadata and details on demand."
---

# On-demand workspace revision history

English | [中文](guide.zh.md)

## Change

`space.snapshot().revisions` includes readable page heads and the fixed revisions required by visible comments, attachments, runs, grants, references, and citations. It also retains readable direct predecessors for pinned comparisons. Other historical document bodies remain stored but are omitted from workspace refreshes. Consumers cannot treat this array as a page's complete revision history.

## Migration

1. Load history with `space.pageRevisions({ pageId, actorId, beforeSequence })`. Omit the cursor for the newest metadata page and continue with `nextBeforeSequence`. The metadata excludes `text` and `blocks`; concurrent new edits do not shift the sequence cursor.
2. Request `space.pageRevision({ pageId, revisionId, actorId })` when expanding a historical version. Keep the actor and exact revision identity with the request. Current grants govern metadata and body access, including fixed-version grants.
3. Build pin selectors from paginated revision metadata. Compare a cited version with its `predecessorId`, rather than inferring adjacency from the sparse snapshot array. Confirm normal edits refresh only the readable head and required pins, while the history panel can still load and restore an older version. See the [space ledger reference](../../../../packages/workspace/space/README.md).
