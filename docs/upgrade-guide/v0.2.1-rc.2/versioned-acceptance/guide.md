---
kind: upgrade-guide
description: "Acceptance requires atomic domain batches and retains immutable version-specific decisions."
---

# Versioned acceptance

English | [中文](guide.zh.md)

## Change

Acceptance atomically commits decisions, selectors, execution ends, output references and receipts. Space storage requires SQLite or single-file JSON with `KvUnit.batch`; unsupported backends reject before writes. Revalidation appends decisions without reopening execution. Historical generated tasks stay outside new business cohorts.

Submissions select immutable candidates with exact output/input revisions. Acceptance applies to that candidate. Declared task/phase dependencies follow accepted artifacts; other references stay frozen. Working-copy review requires explicit output selection and `expectedCandidateId`. Legacy adoption needs retained independent evidence and grants no approval.

New `task_evidence_candidates`, `task_evidence_reads`, native-review `observed_reads`, delivery and acceptance-event tables retain independent records. Optional additions preserve legacy records. Recovery projection 3 rebuilds cancellation and interrupted-read evidence from Session events. Proven interrupted graph reads reuse the same reviewer within its retained allowance.

Native content/Data Tree reads retain exact sources, versions, digests, ranges and tool-call identities. Candidates freeze producer-read identities; reviewer reads stay separate. Acceptance requires exact-version file retention through bounded Data Tree capture.

Automatic trash expiry preserves content referenced by immutable acceptance decisions or delivery baselines, including protected descendants of trashed parents. Explicit permanent purge remains destructive.

New reviews use decision protocol 2: each captured task criterion retains a passed, failed, or undetermined result and exact evidence references. Approval requires complete passing coverage. Legacy reviews retain protocol 1 and are not backfilled with invented criterion results. Project-wide completion criteria stay with project or milestone verification rather than becoming requirements of every business task.

Review limits follow the current authorization and evidence version. Bounded recovery reuses the reviewer Session and consumes an admission slot without resetting continuations. Valid verdicts persist independently of execution budget. `maxReworksPerTask` is removed and rejected at load; use project attempt limits for correction scheduling.

Project-filtered task queries use the canonical business cohort. Non-get rows now contain compact status, review IDs/counts and detail-query descriptors. Scripted consumers must use `canti_task_query view:get` for full findings, criteria, read records and basis. Progress totals precede pagination.

## Migration

1. Stop the previous Desktop host before updating and preserve its storage directory. Existing space and review records remain migration inputs; do not clear acceptance fields or delete cancelled runs.
2. Keep the `space` storage route on SQLite or single-file JSON. Custom backend providers must implement the atomic batch guarantees documented in [storage](../../../subsystems/storage.md); sequential writes are unsupported.
3. Restart Desktop. Recovery restores only uniquely verified missing associations, preserves unresolved decisions, and reconciles known generated verification tasks. Changes to selected evidence or its declared dependencies request independent revalidation; editing a working page alone does not replace selected evidence or rerun accepted business work.
4. Check historical acceptance and current applicability separately. Unknown decisions or unavailable evidence remain explicit blockers. Downgrading an updated ledger to an older writer is unsupported; restore a complete pre-upgrade backup with that version instead.
5. Remove `maxReworksPerTask` from space-controller configuration. `projectMaxAttemptsPerTask` limits project execution; `maxReviewsPerTask` limits reviewer admissions. Valid verdicts remain durable.
