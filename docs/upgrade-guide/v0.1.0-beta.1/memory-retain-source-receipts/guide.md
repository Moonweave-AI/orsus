---
kind: upgrade-guide
description: "Orsus Memory records how Retain handled each input observation in a completed window."
---

# Orsus Memory Retain source receipts

English | [中文](guide.zh.md)

## Change

With `retain_window.v15`, Retain derives the per-source receipt from anchored claims and blocked decisions. It records `source_only` after a successful writer response leaves a source without a claim, evidence contribution, or blocker. This outcome leaves derived construction partial. The earlier `nonassertion`, `grounded`, `unsupported`, and `unresolved` dispositions retain their meanings. Retain can report `cause: "invalid_model_result"` for structurally unusable output. An independently authored assertion can still be deferred by the atomic slot guard.

`POST /v1/sessions:flush` and `MemoryPipeline.flushSession()` return `source_receipts` for accounted windows completed or replayed in that call. V15 keeps `retain-window-sources.v2` and `retain-session-sources.v2`. The session summary separately counts `source_only_source_count` through the last completed interval of the current scope generation. Missing receipts and earlier gaps remain unknown. The ingest receipt's optional `source_materialization` independently reports verified `searchable_text` or `locator_only` even when derivation is pending. Count raw coverage from these ingest outcomes. Cordis exposes the window and summary through `sourceReceipts` and `sessionSourceSummary`.

## Migration

1. Follow the [indexed retrieval guide](../memory-indexed-retrieval/guide.md) to upgrade storage before starting the service. Keep the existing scope, checkpoint, and tombstone data.
2. Update custom Writer adapters from V14 aliases to the numeric V15 schema. Current spans occupy the first handles, beginning at `0`. In each claim, use a current span for `anchor`, `exclusive_at`, `transition.witness`, and `transition.successor` when supplied. Blockers also use current `anchor` values. `support` and an explicit speaker `subject.ref` may reference any visible span when its text supplies the evidence or attribution.
3. If span `0` says “My wrench is in the top drawer,” use `"anchor": 0` and `"subject": {"kind": "speaker", "ref": null}` to bind the claim to that span’s recorded speaker. Omit `ref` for the same attribution. An explicitly attributed speaker on visible span `2` uses `"ref": 2`. Use integers rather than quoted numbers. Span handles apply only to that Writer request. The resolver still uses decimal strings for stored and staged references in `reconcile_facts.v12`.
4. Implement `commitRetainFallback` and `getRetainWindowSourceReceipt` in custom storage adapters. Persist the window’s receipt version and scope. Return a receipt only for the requested live interval or sequence.
5. Handle both source receipt versions. Confirm that retrying a completed window returns its original outcome and leaves older missing receipts unknown. Keep source-only counts separate from grounded and nonassertion counts.
6. Set `runtime.writer_diagnostic_max_rows` if you need a different sample limit from the default of 64. Keep complete error counts separate from sampled trace rows.
