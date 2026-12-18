---
kind: upgrade-guide
description: "Memory tools route recall, retain, and approved closure forget through ctx.memoryEngine when mounted, expanding tool schemas and persisted result metadata."
---

# Memory tools on the Orsus Memory engine

English | [中文](guide.zh.md)

## Change

When `ctx.memoryEngine` (`OrsusMemoryEngineService`) is mounted, `@moonweaveai/orsus-experimental-tool-memory` routes `memory_recall`, `memory_remember`, and `memory_request_forget` through the full Orsus Memory engine while keeping existing trust, taint, and confirmation rules intact.

`memory_recall` accepts an ISO 8601 timestamp or `{ validAt?, recordedAt? }` for `asOf`. Calls with `entities`, `kinds`, or `minTrust` use `ctx.memory.compile` before presenting evidence. Other dated calls use `queryFactsAsOf`, or a single `searchWithEvidenceGaps` when `withGaps` is true. The chat card can show `recalledFacts`, `sourceEvidenceCount`, and `unresolvedGaps` from `tool/result.meta` even when no scoring breakdown was recorded.

`memory_remember` routes writes through `ctx.memoryEngine.retainFact` when available and returns a structured `retainReceipt` alongside `id`, `source`, and `trust` (still capped at `internal` unless a human confirms verification). Persisted `tool/result.meta` now also carries `factId`, `statement`, and optional `observationId` and `retainReceipt`.

With `ctx.memoryEngine`, `memory_request_forget` requests fresh approval and rechecks ownership and the target version before deletion. A successful deletion returns `status: "forgotten"` and a `deletionReceipt`. The `requestId` equals `deletionReceipt.deletionReceiptId`. A live approval provider leaves no duplicate pending request. Without an approval provider a resident can still queue a request.

## Migration

1. Update any strict caller or schema check on `memory_recall` to accept `asOf` as either a string or `{ validAt?, recordedAt? }`, optional `withGaps`, and the new `asOf` and `unresolvedGaps` output fields.
2. Update any caller checking `memory_remember` output or `tool/result.meta` to accept the optional `retainReceipt`, `factId`, `observationId`, and `statement` fields.
3. Update `memory_request_forget` consumers and approval handlers to accept `status: "forgotten"` with `deletionReceipt`, and to handle `MEMORY_TOOL_FORGET_DENIED` and `MEMORY_TOOL_APPROVAL_UNAVAILABLE` when `ctx.memoryEngine` is active. For Work Sessions using `ctx.memoryEngine`, mount an approval provider (`ctx.approval`) if closure deletion should be permitted.
4. Keep reading `memory_recall` and `memory_remember` without changes on profiles that mount only `ctx.memory` without `ctx.memoryEngine`.
5. Bind the calling Session to its Space. Write and promotion targets must match the host’s configured scope for the selected layer. Omit `scopeId` to use this ID automatically.
6. Configure MCP identity and scope grants on the server. Callers can narrow the layer selection. The server checks client permissions on each call, including pause and archive actions. Mount `storageDomain` for durable policy updates. Use `internal` or `untrusted` for `add_memory`, and request human confirmation separately for verification.
