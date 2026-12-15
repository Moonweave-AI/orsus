---
kind: upgrade-guide
description: "Orsus Memory retires legacy pipeline APIs, binds context query IDs to their caller and namespace, and omits earlier graph edges without verifiable source links."
---

# Orsus Memory pipeline API changes

English | [中文](guide.zh.md)

## Change

`@moonweaveai/orsus-experimental-memory-pipeline` removes the `/cli` subpath and the `runMemoryPipelineCli` export. It also removes six storage methods from `MemoryStoragePort` and its pipeline adapters and limits `MemoryMathPort` and `createMemoryMathAdapter()` to reciprocal rank fusion, PageRank, and replay priority. The storage packages still own the database migration history.

SQLite and PostgreSQL omit earlier pipeline edges whose stored fields cannot establish an authoring origin or a source citation. The databases keep those rows for maintenance. New manually authored edges retain their labels, same-scope fact links, and invalidation times across restarts.

`POST /v1/context:build` now binds cached query IDs to the caller and primary namespace. The legacy inline `retrieval` field accepts a previous search response. If it is no longer cached, the server reruns the search from its plan and returns a new query ID. Context and citations come from the server search result.

SQLite backup restore requires tombstone replay. A restore request with `replayTombstones: false` fails before changing the live store.

Cordis memory returns `DEPENDENCY_UNAVAILABLE` until storage is ready. PostgreSQL uses one application URL and a separately migrated database.

## Migration

1. In a repository checkout, run `node memory-system/scripts/memory-ctl.mjs <command>` for the former dispatcher commands, including `doctor`, `verify-math`, and `verify-lifecycle`. To embed an HTTP server in TypeScript, import `createMemoryHttpServer` or `startLiveMemoryServer` from the main pipeline package.
2. Remove `getWritePolicy`, `saveWritePolicy`, `expandObservationWindow`, `getSegmentationCursor`, `commitSegmentation`, and `listFinalizedSpans` from custom pipeline adapters. Feed observations through `MemoryPipeline.ingest()` and finish a session batch with `flushSession()`. For direct maintenance of an existing embedded store, the driver still exposes those six methods and exports `WritePolicyRecord`, `EpisodeSpan`, and `SpanInformationClass`.
3. Remove `fsrsRetrievability`, `applyFsrsActivationGate`, `detectChangepointIndices`, `noveltyFromCosine`, `evaluateEvidenceGapCoverage`, `evaluateMemR3RoundProgress`, `evaluateMemR3Stop`, and `orderChronologicalTimeline` from custom math adapters. For independent calculations import the primitives from `@moonweaveai/orsus-experimental-memory-math`. The first four use `fsrs6Retrievability`, `applyFsrsActivationGate`, `BocpdDetector`, and `noveltyFromCosineSimilarity`, respectively. The last four use the same names in the math package.
4. Import `cosineSimilarity`, `updateUtilityEma`, and `fuseMultiLayerRrf` from the math package. Read cosine and EMA scores from `.value`. Construct EMA inputs with `createExpectedUtility`. Replace `fsrsStep` with `fsrs6Step`, passing prior state and an explicit review timestamp.
5. On PostgreSQL, recreate any needed associations from retained sources or enter them again through your integration. Query the graph to confirm the recreated associations appear.
6. For REST clients, pass the `query_id` returned by `POST /v1/memory:search` to `POST /v1/context:build` with the same caller and namespace. Use the context response’s `query_id` and `context_pack_id` when recording feedback.
7. Typecheck your integration against the updated packages, then ingest and flush a test session and confirm that recall returns its expected evidence.
8. For SQLite restores, omit `replayTombstones` or set it to `true`. Confirm that the restore succeeds and content deleted since the backup remains absent.
9. Apply PostgreSQL migrations as the database migrator. Set `postgresUrl` to a non-superuser application URL without `BYPASSRLS`. Check readiness in Memory Settings.
