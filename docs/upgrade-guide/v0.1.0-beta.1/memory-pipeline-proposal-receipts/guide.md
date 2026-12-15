---
kind: upgrade-guide
description: "Orsus Memory removes unused proposal response fields and their legacy pipeline types."
---

# Orsus Memory proposal receipts

English | [中文](guide.zh.md)

## Change

`POST /v1/facts:propose`, `POST /v1/memories:correct`, and their TypeScript counterparts return `committed_facts`, `deferred_actions`, `noop_count`, and `protocol: 'inductive'`. The old `episode_id`, `prediction`, `rejected_actions`, and `model_run_ids` fields were always null or empty. The pipeline package also removes unused legacy types, the `sliceByCodePoints` helper, and the separate working-state setter from pipeline adapters.

## Migration

1. Use the committed facts and deferred actions on a successful response. Handle an invalid batch through its HTTP or typed TypeScript error. For example, `SOURCE_REVOKED` means a cited observation is unavailable.
2. Remove imports of `AcceptGatesResult`, `ConsolidationProtocol`, `PredictionRecord`, and `FsrsGateCheckResult`. Use `ConsolidationResult` for successful proposal receipts and the `memory-math` package for FSRS calculations. Remove reads of the unused `IngestReceipt.write_policy_salience` field.
3. For direct SQLite maintenance, use `EmbeddedMemoryStorage.saveWorkingState()`. For custom text slicing, validate Unicode code-point offsets against `codePointLength` and slice the code points from `Array.from(text)`. Typecheck the integration and submit a valid and an invalid fact proposal to verify both paths.
