---
kind: upgrade-guide
description: "Orsus Memory search defaults to verbatim source evidence and requires callers to distinguish ranked candidates from the evidence displayed to a reader."
---

# Source-first memory recall

English | [中文](guide.zh.md)

## Change

`POST /v1/memory:search` defaults to `evidence_mode: "source"`. Source mode ranks original passages, including eligible text from accepted observations that have yet to produce facts. Use `evidence_mode: "fact"` to query derived fact versions directly. Raw observation and passage candidates carry `epistemic_kind: "source_record"` and `epistemic_status: "unassessed"`. Those labels describe the authentic excerpt. The truth of statements within it requires separate assessment.

Resident work captured by the native provider contributes authorized source excerpts to the standard V8 derivation flow even when separate `episodeExtraction` is unset.

Search ranks candidates. A Context Pack lists evidence actually displayed in `reader_presented_ids` and removes the former `retrieved_ids` alias. Its HTTP receipt retains IDs, time, scope epochs, and presented IDs. The displayed `presented_source_spans` identify observations, exact ranges, and digests. HTTP `source_observation_ids` comes from these displayed spans. Use `reader_presented_ids` for feedback. `supporting_navigation_ids` records retrieval lineage.

V8 search returns one `candidates` list. Read its `execution.stop_reason` and `execution.remaining_budget` for the actual resource outcome. Use `plan.required_evidence` to inspect the caller’s requested evidence. Search omits the former duplicate `evidence_state` and semantic sufficiency verdict.

## Migration

1. Send `valid_time` and `budget` as JSON objects when supplied. Use recognized time relations and finite numeric limits. Replace `valid_time.anchor_fact_id` with explicit times in `at_utc`, `from_utc`, or `to_utc` as appropriate. Fix invalid fields identified by `VALIDATION_FAILED`.
2. Remove `intent`, `task_family`, `preconditions`, `environment_id`, `rewrites`, `bypass_fsrs_activation`, and budgets `max_rounds` and `stall_limit`. Set `retrieval_mode` to `hybrid`, `bm25_only`, or `dense_only`. Compatible `channels` aliases are `bm25`, `dense`, and `graph_ppr`.
3. Pass `evidence_mode: "fact"` in search requests whose consumers require fact versions. For ordinary reader context, keep source mode and configure the native resolver route. Recall checks the route before retrieval and makes no generative request.
4. Send the search `query_id` to `POST /v1/context:build` with the namespace and the reader’s budget. Use the resulting rendered pack and its `reader_presented_ids` for display, citations, and feedback. Accept a shorter list after authorization, source, and budget checks.
5. Check a scoped query for text from a newly accepted observation before its Retain batch finishes. Source mode can return the exact stored span, and fact mode requires an eligible derived fact.
6. Replace direct calls to `renderCleanContextSection` and `renderObservationLog` with `MemoryPipeline.buildContext()`. Use the issued pack’s rendered text and receipt so the result reflects the requested scope, time, and budget.
7. For MCP `trace_memory`, read metadata from `structuredContent`. When the provider has rendered a pack, the text part contains that pack. Legacy providers can still return JSON text.
8. Remove `nli` from custom `MemoryModelPort` implementations and delete calls through that port. Use `ModelGateway.nliTriage(request)` for an explicit natural language inference request with a configured gateway.
9. Inspect older bridge-generated observations through their linked fact or episode. Earlier bridge rows whose source origin is ambiguous stay out of original-passage ranking and keep their stored IDs and links.
