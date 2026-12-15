---
kind: upgrade-guide
description: "Orsus Memory validates observation retries and fact proposals, requires explicit supersession, and restricts job reads by namespace."
---

# Memory REST protocol

English | [中文](guide.zh.md)

## Change

`POST /v1/facts:propose` requires the fields declared by `ProposedKnowledgeAction`, including explicit nullable fields. Invalid or unknown fields return `422 VALIDATION_FAILED` with the field path in `details.field`. A malformed batch stops before processing. The server preserves polarity, deferral and required source references.

`POST /v1/memories:correct` and `MemoryPipeline.correctMemory()` default `change_type` to `corrects`, regardless of the supplied date. State transitions require explicit `supersedes`.

`GET /v1/jobs/{id}` requires read access to the job's namespace. Unknown and inaccessible jobs both return `404 NOT_FOUND`.

`POST /v1/observations` returns `409 IDEMPOTENCY_CONTENT_CONFLICT` when an existing tenant, `source_id`, and `source_event_id` are submitted with a different namespace or session, even if the content matches. Batch ingest reports the conflict for the affected item.

For `remember` or `correct`, ingest acknowledges the raw observation and reports the [Retain fast-path status](../memory-retain-partial-flush/guide.md). A retry reuses the original speaker and directive. `fast_path_job_id` is null.

`POST /v1/feedback` requires a pack issued to the authenticated reader, read access to every receipt scope, and read/write access to the feedback namespace. Each item’s `presented` flag must match the recorded reader presentation. A factual correction must target a fact whose version was displayed. Item and correction feedback require a new pack when its receipt lacks presentation evidence.

Direct PostgreSQL observation listing and segmentation cursor updates now require the session namespace.

## Migration

1. Send the complete [`ProposedKnowledgeAction`](../../../../packages/experimental/memory-pipeline/src/types.ts) with each fact proposal. Use explicit `null` for `target_fact_id`, `valid_from`, or `valid_to` when they have no value. Send the observation ID and `content_sha256` from its ingest receipt as `observation_id` and `source_content_hash`, plus Unicode code-point offsets. Fix any field reported in `details.field` before retrying.
2. Set `change_type: "supersedes"` and the effective `valid_from` for a real state transition. Use `"corrects"` or omit the field for a correction. Confirm the version and validity interval through `GET /v1/memories/{id}/history`.
3. Poll jobs using a principal with read access to the originating namespace. Update custom `MemoryStoragePort.getJob` adapters and direct SQLite calls to accept a request object with `tenant_id`, `job_id`, and `namespaces`. Filter by the supplied namespaces. An empty list grants no access.
4. Retry an observation using its original `namespace`, `session_id`, and content. Use distinct event IDs within a source. Identical retries return the original observation ID. For `remember` and `correct`, check `fast_path_converged` on the ingest receipt. Send deletion requests to `POST /v1/memories:forget`.
5. Use the pack’s `query_id` and `context_pack_id`. Use distinct feedback IDs per pack. Set `items[].presented` from `reader_presented_ids`, and use `utilized: true` only for displayed items. Send a displayed fact as `factual_correction.target_fact_id` with sources in the feedback namespace. Rebuild after scope changes or missing presentation evidence. Custom adapters must retain reader binding, scope `getExposureReceipt` by its request object, and return the duplicate outcome from atomic `recordFeedbackEvent`.
6. Pass `namespace` to `observations.listBySession(ctx, namespace, sessionId, range)` and `observations.advanceSegmentationCursor(ctx, { namespace, sessionId, ... })`. Verify two namespaces using the same session ID maintain independent sequence cursors.
