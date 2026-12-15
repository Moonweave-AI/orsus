---
kind: upgrade-guide
description: "Orsus Memory validates pipeline configuration versions and resumes existing Retain plans under their original version."
---

# Orsus Memory configuration versions

English | [中文](guide.zh.md)

## Change

Orsus Memory V8 identifies the algorithm as `pipeline.v8` with `schema_version: memory-system.v3`. Overrides pinned to an earlier algorithm identifier require an update.

Memory profile configuration and calls to `resolvePipelineConfig` previously ignored supplied `schema_version` and `pipeline_version` values. They now report `VALIDATION_FAILED` when a supplied value differs from the running engine’s version.

Built-in and custom Writer ports use `retain_window.v15` and save `retain-plan.v7` for new work. Remove `retain_writer_protocol` from custom adapters. Update V14 `claims` and `blocked` references to the numeric span handles in the [Retain source receipt guide](../memory-retain-source-receipts/guide.md). Prepared plans from `retain-plan.v1` through `retain-plan.v6` resume with their original behavior, action keys, and receipts.

Remove `related_facts_top_k`, `single_obs_split_min_chars`, `single_obs_max_text_split_depth`, and `session_hint_page_size` from `retain`. Worker scans use `worker_observation_page_size`. V8 removes the separate observation-log budget and generative Recall verifier. Remove `observation_log_context_tokens`, `observation_log_max_segments`, `max_recall_rounds`, `evidence_gap_state_enabled`, `verifier_max_candidates`, `verifier_max_item_tokens`, `verifier_max_gaps`, `verifier_max_focus_entities`, `verifier_max_time_ranges`, `verifier_max_adjacent_ids`, `max_follow_up_queries`, `follow_up_query_max_tokens`, and `max_consecutive_reflects` from `recall`. Remove `runtime.recall_max_output_tokens`. The prompt exports `buildRecallVerifierPrompt` and `PROMPT_VERSIONS.recall_verifier` are removed. Explicit verification of an answer against an issued Context Pack remains available.

The readiness response also drops the legacy constant `profile` and its exported `AlgorithmProfileId` type.

## Migration

1. Omit `schema_version` and `pipeline_version` from `config.pipeline` in `cordis.yml` and from programmatic overrides. If an integration must pin the configuration, use `schema_version: memory-system.v3` and `pipeline_version: pipeline.v8`. Forward resolved values only to the same engine version.
2. Use `recall.max_context_tokens` for the rendered memory section and `recall.max_retrieval_model_tokens` for retrieval model work. Each defaults to 48,000 tokens. Search requests override them with `budget.memory_tokens` and `budget.retrieval_model_tokens` respectively. Rename `recall.adjacent_memcell_radius` to `recall.source_neighbor_radius`. Set it to `0` to disable source neighbors. Start the profile and confirm that memory reports ready.
3. Read `pipeline_version` from `GET /v1/health/ready` and confirm it is `pipeline.v8`. Use a fresh validation run ID for this version. Public readiness includes component availability and timing. Use the Host doctor for adapter diagnostics.
4. Preserve existing Retain checkpoints and receipts. Let the upgraded engine resume them using their stored plan version. Custom storage adapters must honor `new_fact_id` with `on_equivalent_exists: "create_distinct"` and return the committed fact for the reserved ID. When resuming a prepared batch, verify that already committed actions reuse their receipts.
5. Custom storage adapters must handle `commitRetainFallback(input, "assertion")` for ordinary supported single-value assertions. Check occupied slots under the write lock and return committed or deferred receipts. For verified live observations in the action’s scope, accept zero-length references to empty or non-text content in assertion mode. When the second argument is omitted, require valid quoted spans for transitions.
6. With scenes enabled, custom model ports return `reflect_scene_memberships.v3` scene groups. Each group lists new MemCell members and their source cue IDs, plus selected cue IDs for future navigation. One cell may join several groups when its assigned original intervals are disjoint.
