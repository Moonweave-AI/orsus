---
kind: upgrade-guide
description: "Memory tools route recall, retain, and approved closure forget through ctx.memoryEngine when mounted, expanding tool schemas and persisted result metadata."
---

# Memory tools on the Orsus Memory engine

English | [中文](guide.zh.md)

## Change

When `ctx.memoryEngine` (`OrsusMemoryEngineService`) is mounted, `@moonweaveai/orsus-experimental-tool-memory` routes `memory_recall`, `memory_remember`, and `memory_request_forget` through the full Orsus Memory engine while keeping existing trust, taint, and confirmation rules intact.

`memory_recall` accepts `asOf` as either an ISO 8601 timestamp string or a bitemporal `{ validAt?, recordedAt? }` object, and accepts `withGaps: boolean`. On `ctx.memoryEngine`, `asOf` calls route through `queryFactsAsOf`, and composed or `withGaps` calls route through `searchWithEvidenceGaps` so results include composed context, source receipts, and `unresolvedGaps`. Persisted `tool/result.meta` now includes `recalledFactIds`, `recalledFacts`, `sourceReceiptCount`, `unresolvedGapCount`, and optional `asOf` and `unresolvedGaps`.

`memory_remember` routes writes through `ctx.memoryEngine.retainFact` when available and returns a structured `retainReceipt` alongside `id`, `source`, and `trust` (still capped at `internal` unless a human confirms verification). Persisted `tool/result.meta` now also carries `factId`, `statement`, and optional `observationId` and `retainReceipt`.

`memory_request_forget` integrates with `ctx.approval` (including Human Inbox routing for residents) with `freshApproval: true` when `ctx.memoryEngine` is mounted. Approving the prompt executes `ctx.memoryEngine.forgetWithClosure` and returns `status: "forgotten"` with a structured `deletionReceipt` in both the tool result and `tool/result.meta`. Rejecting, cancelling, or lacking an available approver fails closed with `MEMORY_TOOL_FORGET_DENIED` or `MEMORY_TOOL_APPROVAL_UNAVAILABLE` without deleting memory; residents without `ctx.approval` retain pending forget requests.

## Migration

1. Update any strict caller or schema check on `memory_recall` to accept `asOf` as either a string or `{ validAt?, recordedAt? }`, optional `withGaps`, and the new `asOf` and `unresolvedGaps` output fields.
2. Update any caller checking `memory_remember` output or `tool/result.meta` to accept the optional `retainReceipt`, `factId`, `observationId`, and `statement` fields.
3. Update `memory_request_forget` consumers and approval handlers to accept `status: "forgotten"` with `deletionReceipt`, and to handle `MEMORY_TOOL_FORGET_DENIED` and `MEMORY_TOOL_APPROVAL_UNAVAILABLE` when `ctx.memoryEngine` is active. For Work Sessions using `ctx.memoryEngine`, mount an approval provider (`ctx.approval`) if closure deletion should be permitted.
4. Keep reading `memory_recall` and `memory_remember` without changes on profiles that mount only `ctx.memory` without `ctx.memoryEngine`.
