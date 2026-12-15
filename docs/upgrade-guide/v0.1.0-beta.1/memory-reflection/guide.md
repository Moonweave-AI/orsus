---
kind: upgrade-guide
description: "Orsus Memory removes the old fact-count and similarity thresholds from Reflect configuration."
---

# Orsus Memory reflection settings

English | [中文](guide.zh.md)

## Change

Reflect removes `min_new_facts`, `entity_min_facts`, `memscene_similarity_threshold`, and `memscene_min_memcells` from pipeline configuration. Reflect uses changed sources to refresh the existing views. New topic scenes are grouped by session. Previously stored topic scenes and raw passages remain readable. New entity and environment model keys use hashes of exact identifiers. Environment views require explicit `environment_id` metadata on a source observation. Reflect defers writes if the target or any evidence revision changes during synthesis.

## Migration

1. Remove those four keys from the pipeline's `reflect` config in your profile or overlay.
2. To disable new session scene generation, set `reflect.session_scenes_enabled` to `false`.
3. Refresh any saved entity or environment model keys from `listMentalModels`. Supply `environment_id` on source observations when an environment view is required.
4. For a custom storage adapter, implement `upsertMentalModelIfCurrent` to publish Reflect models. It compares target and evidence revisions in the same transaction as the write.
5. Ingest and flush a test session, then run Reflect and confirm that its topic scene links to that session's passages.
