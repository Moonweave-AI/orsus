---
kind: upgrade-guide
description: "Workspace references become ownership-aware relations and generated verification pages leave ordinary navigation."
---

# Workspace relations and verification history

English | [中文](guide.zh.md)

## Change

Ordinary page trees and default task lists exclude system verification subtrees. Project verification history retains those pages, execution attempts, and exact report versions. Stable milestone and delivery targets are shared across project runs; frozen evidence and policy identify a verification case. Cancelling one run detaches its request without deleting another run’s shared verification.

Reference reads return one canonical relation per complete source, destination, kind, version and anchor. Each registration retains an owner claim and optional occurrence. Previous reference IDs resolve to their original claims. Removing a manual reference cannot retract candidate or acceptance claims. Backlinks group visible relations by source after permission checks; counts distinguish source pages from relation claims.

Current task outputs come from the selected immutable candidate or retained acceptance. Historical versions are paginated separately; opening either preserves its exact revision. A newer working head does not silently replace accepted evidence. Project Graph overview defaults to current facts; use `history: true` for retained versions. Existing graph cursors and observations belong to their original view: start a fresh overview after upgrading.

Automatic verification state now includes `completed`. A delivery receipt that still matches the current evidence and decision remains completed after project archival; archival continues to prevent new execution. Consumers must handle the new state instead of presenting an archived, delivered project as waiting for verification. Sparse historical receipts expose report versions only when their candidate or acceptance baseline establishes the exact evidence.

## Migration

1. Stop the previous Desktop host and back up its complete home directory, including storage and Session files. Do not delete old verification pages, cancelled runs, references, or acceptance receipts.
2. Keep storage on a provider that supports atomic version migration. Restart the updated supported Desktop profile. Unsupported migration providers fail before allowing writes; fix the provider or restore the backup instead of clearing data.
3. Review migration diagnostics. Unambiguous historical task mappings and reference registrations are retained with aliases; ambiguous verification associations remain unresolved and must not be adopted by title similarity.
4. Confirm that the ordinary project tree contains business pages and tasks, while verification history exposes retained system cases. Compare all accepted candidate IDs, milestone receipts and the final delivery baseline with the backup. Repeated startup must not create another case, page or claim.
5. Update reference consumers to use canonical relations and ownership claims. Use selected task outputs for current evidence and explicit history for earlier versions. Do not interpret relation counts as source-page counts or switch a pinned link to the working head.
6. Older writers must not open the upgraded storage. To roll back, stop the new host and restore the complete pre-upgrade backup with its matching application version.
