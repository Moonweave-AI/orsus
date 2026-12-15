---
kind: upgrade-guide
description: "Orsus Memory retires generated observation logs and timeline folding while preserving historical records and source excerpts."
---

# Generated observation logs and timelines

English | [中文](guide.zh.md)

## Change

V8 Retain uses original source excerpts and stops running the parallel Observer. Reflect refreshes profiles, entities, environment models, and topic scenes. Standard Reflect no longer folds observation logs or creates new timeline models.

Already-stored timeline models remain available through authorized browsing. Old prepared Retain plans resume their recorded work and can replay previously prepared observation-log writes. Source withdrawal still removes affected material.

## Migration

1. Remove `observation_log_enabled`, `observer_prior_log_max_tokens`, `observer_prior_log_max_segments`, `observer_coreference_turns`, and `observer_tool_result_max_tokens` from `config.pipeline.retain` in Cordis profiles and overrides.
2. Remove `timeline_max_tokens`, `timeline_fold_max_input_tokens`, `observation_log_max_tokens`, and `timeline_fold_max_attempts` from `config.pipeline.reflect`. Remove `observe_max_output_tokens` from `config.pipeline.runtime`.
3. Remove custom calls to `buildObserveWindowPrompt` and `buildReflectTimelineFoldPrompt`. The corresponding `observe_window` and `reflect_timeline_fold` prompt schemas are retired. Use [source-first Recall](../memory-source-first-recall/guide.md) for reader context.
4. Preserve existing observations, models, prepared plans, receipts, and tombstones. Use the authorized history and model views for older records.
