---
kind: upgrade-guide
description: "Deleting a Session is recorded apart from archiving it, and its unsent text is discarded."
---

# Deleting a Session discards its drafts

English | [中文](guide.zh.md)

## Change

Deleting a Session archived it, and its unsent composer text and unsaved file edits stayed in the browser. The Workspace state now records the deletion in `deletedSessionIds`, the Workspace follow stream carries that field while any Session is deleted, and every window discards those drafts, including a window opened later. Archiving keeps drafts. Unarchiving removes the record; discarded drafts do not return.

Sessions deleted before this release are not recorded and keep their drafts.

## Migration

1. No action is needed.
2. A client that reads the Workspace follow stream can treat an absent `deletedSessionIds` as empty.
