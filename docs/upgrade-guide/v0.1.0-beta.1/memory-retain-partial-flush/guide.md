---
kind: upgrade-guide
description: "Orsus Memory moves ordinary observation derivation to durable jobs and reports a failed projection separately from raw acceptance."
---

# Orsus Memory partial Retain results

English | [中文](guide.zh.md)

## Change

`POST /v1/sessions:flush` returns any completed prefix and `derivation_failure` when model work leaves an interval pending. A missing model route continues to return HTTP 503 with this receipt. Other model failures and completed partial results return HTTP 200. Inspect `retain_projection.status` for `complete`, `partial`, or `unknown`. Result reasons distinguish failed derivation, unresolved transitions, unresolved sources, unsupported sources, source-only results, and unavailable source accounting. Cordis exposes the corresponding status as `retainProjection`.

Ordinary observation ingest previously ran Retain when the accumulating window reached its target. It now commits the raw source, lexical index, and work triggers together. It returns HTTP 202 for a new observation or 200 for an identical retry. A synchronous directive still attempts Retain and reports `fast_path_status` and any `derivation_failure`. Batch ingest counts incomplete derivations independently of raw acceptance.

## Migration

1. Treat a successful ingest status as acknowledgment of raw storage. For a synchronous directive, check `fast_path_status` before reporting derived memory as complete.
2. Remove `retain.session_hint_page_size` from pipeline overrides. Use `retain.worker_observation_page_size` to configure the maximum observations read per new worker window.
3. Configure `retainWorkerPrincipals` on standalone server hosts that service custom tenant or scope grants. A fresh receipt with `derivation_scheduling: "worker_unavailable"` has a retrievable raw source and still needs worker coverage or an authorized flush. Read the returned job IDs via `GET /v1/jobs/{id}` for durable progress.
4. Read `retain_projection.reason` and `derivation_failure` on flush responses. Keep the per-call unresolved windows distinct from cumulative counts and [source receipts](../memory-retain-source-receipts/guide.md). Verify a missing writer with an accepted, searchable observation and a visibly incomplete flush.
