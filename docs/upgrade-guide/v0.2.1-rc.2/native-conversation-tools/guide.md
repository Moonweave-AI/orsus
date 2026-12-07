---
kind: upgrade-guide
description: Custom native-tool embeddings require personnel, review, and project execution callbacks and the system prompt service.
---

# Native conversation tools

English | [中文](guide.zh.md)

## Change

`@moonweaveai/cantilune-cantilune-tools` exposes twenty-two operations. Its `CantiluneExecution` interface now requires `teamQuery`, `teamApply`, `reviewRequest`, and `projectRun`; its registry requires `systemPrompt` as well as `tools`.

Background review and verification require retained authority and independent decisions.

## Migration

1. Add authorized `teamQuery`, `teamApply`, `reviewRequest`, and `projectRun` callbacks to custom `CantiluneExecution` implementations. Use `createNativeTeamExecution` for personnel operations with current scope and permission checks. Review and project execution require a trusted runtime with persisted authorization; explicitly reject unsupported operations instead of granting ordinary conversations acceptance authority.
2. Provide the `systemPrompt` service before installing the native registry. Keep the tools and workflow guidance scoped to the owning Agent.
3. Verify that an ordinary authorized conversation receives `canti_team_query`, `canti_team_apply`, and native workflow guidance, and that delegated conversations retain their narrower access. See the [native tool package](../../../../packages/workspace/cantilune-tools/README.md).
4. Custom project schedulers implement `ProjectRunHost.nextMilestone`, `createMilestone`, `acceptMilestone`, and `repair`, and retain `ProjectRunRecord.milestoneTasks` and `sourceRepairReceipts` (legacy default `[]`). Handle pending `repair` without replaying uncertain writes. Handle a null `initiatorSessionId` for explicitly authorized GUI execution. Include original tasks, mapped milestone verifications, and final delivery in `projectMaxTasks`.
5. Set `autoReview: false` on `@moonweaveai/cantilune-api-space-controller` to retain explicit-only review admission. Otherwise configure `autoReviewMaxParallel` (default `2`) and inspect the actual independent review Session and outcome in the task view.
6. Set `autoVerifyCompletedProjects: false` to require explicit project admission. Otherwise inspect `nativeProjectState.automatic` and the actual verification reports. Unmapped milestones use all accepted business outputs without changing plan mappings. Existing project-run defaults are `verificationOnly:false`, `verificationSourceDigest:null`, and `verificationSources:{}`; missing automatic-admission tables start empty. Fresh explicit starts exclude closed historical attempts with `taskAttemptBaselines` (legacy default `{}`); adopted open attempts count once. Request replay preserves the budget.

7. Review `maxReviewDecisionContinuations` (default `1`; `0` disables continuation). A completed reviewer without a decision or invalid tool JSON can continue once in the same retained Session; acceptance still requires a valid durable decision. Inspect structured `failureCode` and continuation progress. Historical failed reviews without a recovery reservation remain failed. New reviews retain original execution inputs plus explicit admission-time `currentInputPins`, and can inspect changes predating review; changes during review still require a fresh review. Older receipts default that field to `null` and keep their original checks. `maxReviewsPerTask` now applies per source attempt, so corrected attempts retain their own admission allowance.

8. Configure `maxProducerContinuations` (default `1`; `0` disables). Project producers ending at `max-tokens` can continue in the same Session/attempt under retained authority and a bounded durable reservation. Unknown delivery or exhausted allowance stops execution; native submission and independent review remain required.

9. Unversioned whole-page `outputRefs` declare writable destinations and resolve `outputPageId`; multiple targets require an explicit primary. Candidates must cover every target page. For read-only output evidence, supply its revision or block. Existing pinned references remain evidence.

`canti_task_query.reviewId` identifies the independent receipt; use `submittedAttemptId` for its producer. `independentReview` exposes status and failures. Session logs need no migration.
