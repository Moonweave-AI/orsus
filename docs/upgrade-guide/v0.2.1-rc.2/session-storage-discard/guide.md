---
kind: upgrade-guide
description: "SessionPersistence gains the abstract discard method, and the Session Remotes gain storageUsage and prune."
---

# Stored Sessions can be discarded and pruned

English | [中文](guide.zh.md)

## Change

`SessionPersistence` adds the abstract `discard(id, options?)`. It removes one stored session with every format generation, takes write ownership for the call, throws `SessionAlreadyOwnedError` while a writer holds the session, and returns `false` for an absent id. The JSONL backend removes the session directory.

The `session` Remote namespace adds `storageUsage` and `prune`. `prune` selects whole lineages (a root Session and its subagent Sessions) whose last activity is older than `olderThanDays`; live, running, pinned, hidden, and migration-pending Sessions are never selected. With `dryRun: false` it removes them, needs `expectedSessions` from the previewed selection, and accepts only an unrestricted owner Peer. The chat plugin adds the `spaceChat.agentStepPollMs` setting (default 4000, at least 1000). Settings → General gains a **Session storage** row with a preview and a confirmation.

## Migration

1. Add `discard` to every `SessionPersistence` subclass outside this repository, with the ownership refusal above.
2. Add `session/storageUsage` and `session/prune` to Client allowlists that list `session` endpoints; a non-owner Peer can preview but not remove.
3. Rebuild the Client bundle so the new row appears. Stored data needs no conversion.
