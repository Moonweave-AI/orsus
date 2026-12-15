---
kind: upgrade-guide
description: "Orsus Memory preserves separate closure evidence for fact revisions and applies independent validity and recording cutoffs to history reads."
---

# Orsus Memory fact closure evidence and history

English | [中文](guide.zh.md)

## Change

A dated replacement or retraction records its supporting observation separately from the predecessor’s assertion evidence. Removing that observation withdraws the revision that used it to close the fact. Retained revisions may still answer earlier recorded-time queries when their own evidence remains readable. Older data without a closure witness keeps its original records.

A fact revision can record several independently sufficient groups of original spans. Every distinct exact member must survive for its group to count. Withdrawing one member makes that group insufficient. The revision can stay readable through another complete group, such as a later independent assertion. Existing ungrouped records keep their previous source requirements. Closure witnesses continue to govern the revision that ended or retracted the predecessor.

With no time arguments, `ctx.memoryEngine.getBitemporalHistory()` returns the authorized history for the exact fact ID. `recordedAt` selects the half-open recorded interval. `validAt` independently selects the half-open validity interval and uses the invocation time as the recorded cutoff when a caller omits `recordedAt`. Timed reads can return empty when the requested slice is unavailable. Memory Studio keeps that empty result.

PostgreSQL reinforcement that adds eligible evidence now returns a new recorded revision of the same fact. The validity interval stays the same. A repeat with the same evidence can return the existing revision.

For structured reinforcement, replacement, and retraction, omit `expected_target_revision` to apply the action to the current recorded revision selected inside the write transaction. Pass a revision when the operation depends on the exact version read earlier. A stale explicit revision fails.

## Migration

1. Upgrade storage as described in the [Retain source receipts guide](../memory-retain-source-receipts/guide.md). Keep the durable tombstone ledger with backups. Follow the [PostgreSQL package reference](../../../../packages/experimental/memory-pg/README.md#capabilities) when restoring a snapshot that predates the migration.
2. Remove any fallback from an empty timed history result to unfiltered history. Pass both `validAt` and `recordedAt` when reproducing a decision made with the knowledge available at an earlier instant.
3. Check a replacement across its validity boundary and its recorded boundary. After withdrawing the closure’s source observation, confirm the withdrawn revision no longer appears and a recorded cutoff before the closure can still read eligible earlier evidence.
4. Custom storage adapters should persist `closure_source_refs` separately from the predecessor’s assertion references. Apply revocation to the exact witnessed revision and carry its prior-revision cutoff through backup replay.
5. Carry the returned revision into the next operation when pinning a version. Supply an explicit recorded cutoff when replaying a historical evidence query.
6. Custom storage adapters must preserve `derivation_groups` membership and counts. Confirm that removing a required span invalidates its group and that an independent complete group still supports the exact eligible revision. Repeat after restoring a backup and replaying tombstones.
7. Use `presented_source_groups[].assertion` to identify a displayed support group by its exact fact revision, group ID, and source intervals.
