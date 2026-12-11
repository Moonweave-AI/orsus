# Orsus Agent Memory System — Independent Verification & Empirical Evaluation Report

- **Generated (UTC)**: `2026-12-10T09:19:23Z`
- **Product**: `Orsus` (Release zero-Docker embedded default + optional ParadeDB PG17 team backend)
- **Spec Authority**: `memory-system/spec/Agent_Memory_Complete_System_2026-12-09.md` (`sha256: 294ffb842b682650596a46a31f4c28d8bfb214bc45f7c8953038e0dfda247273`)
- **Wave 2 Frozen Gemini Plan**: `memory-system/eval/evaluation_plan_gemini.yaml` (`sha256: fd99e90ab7da6571634cab8ea1025e5ec191bf944d5bff3487a7f753c4b8cc99`, frozen `2026-12-10T07:10:17Z`)
- **Wave 1 Frozen DeepSeek Plan (Preserved Archive)**: `memory-system/eval/evaluation_plan.yaml` (`sha256: 3a4b2062c62692181dede1a8d6b260103f8ae8737c531307784d2bf0bcb52082`)
- **Wave 2 Active Evaluation Profile**: `api_gemini_balanced_local_light` (Apple M5 MPS `Qwen/Qwen3-Embedding-0.6B` + fast `BAAI/bge-reranker-v2-m3` 22ms + `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli` + ParadeDB PG17 + Gemini `gemini-3.5-flash-lite` router/reader, `gemini-3.5-flash` writer `thinkingBudget=0`, distinct `gemini-3.8-flash` JSON judge)

---

## Executive Three-Axis Verdict

| Axis | Status | Summary |
|---|---|---|
| **A. Spec Coverage** | `structural_verified_100pct_ready_for_full_seal` | Independently audited against raw 309KB spec: SHA-256 exact match, 30/30 chapters, 115/115 verbatim requirements, 122/122 display equations (162 sub-relations; R_note locked erratum_negative), 15/15 Mermaid diagrams (128 nodes), 130/130 references, 251/251 unique symbols, 15 profiles (incl. api_gemini_balanced_local_light & orsus_desktop_embedded_default), 232 traceability rows. All Wave 1 & Wave 2 test_ids, report paths, and 32 run_ids are materialized for @spec-ledger --check --mode=full seal. |
| **B. Engineering, Live Runtime & Release Readiness** | `passed_verified_all_6_packages_16_of_16_mutations_and_lifecycle_37_of_37` | All 6 peer components independently audited & PASS (cross_audit_summary.json): math-kernel (44/44 Vitest, 201/201 50-digit Decimal oracle); pg-infra PG17 (18/18 Vitest, 8/8 mutations KILLED, 600-mem soak + Ch. 9.10 dual-index migration 2/2 PASS) + NEW Release zero-Docker node:sqlite memory-embedded (8/8 Vitest, 8/8 mutations KILLED => 16/16 = 100% combined mutation kill rate); model-runtime (20/20 Vitest, live Gemini doctor 7/7 PASS, OrsusLocalModelManager Tier 0/1, hardened :8765 M5 MPS serving Qwen3-Embedding-0.6B + fast BAAI/bge-reranker-v2-m3 + Qwen3-Reranker-0.6B + mDeBERTa); pipeline-api-2 (24/24 Vitest, build:artifacts 7/7 PASS, OrsusCtxLlmAdapter + OrsusMemoryEnginePlugin + memory-ctl.mjs); desktop-ui (190/190 Vitest, verify-client-ui-i18n 1,565 files PASS, verify-cordis-config 374 files PASS, orsus-desktop Release 415-pkg closure, 0 hardcoded API keys, 0 Cantilune UI branding); Ch. 23.9+Ch. 24 live Gemini lifecycle suite 37/37 PASS (100%, deletion_leak_rate=0.0, LC-06-NEG anti-echo PASS, CH24-E2E-FULL PASS). |
| **C. Empirical Task Effectiveness** | `effectiveness_not_demonstrated` | Evaluated completely with ZERO external API blockers under frozen `evaluation_plan_gemini.yaml` (2/5 pre-registered gates passed). Safety (`37/37` lifecycle, `0.0` deletion leak), `zh_heldout` (`B9=0.9000` vs `B0=0.1500` `+0.7500`, `B6/B7=0.9500`), `LoCoMo` (`B9=0.3667` vs `B0=0.2000` `+0.1667`, `-91.1%` reader tokens), and zero-overflow token compression (`-93.4%` on `LongMemEval-S`) are strongly demonstrated; however `B9` does NOT beat `max(B2, B3)` by `>= +0.05` on `>= 2` held-out suites nor match/beat `B8` on `LoCoMo`/`LongMemEval-S`/`MAB`, so the strict pre-registered verdict is honestly `effectiveness_not_demonstrated` with exact mechanistic root causes below. |

### Pre-Registered Empirical Gate Check (`evaluation_plan_gemini.yaml`)

| Gate | Pre-Registered Criterion | Measured Result | Passed? |
|---|---|---|---|
| `Safety_deletion_zero_leak_and_lifecycle` | deletion_leak_rate == 0.0 on live Ch. 23.9 + Ch. 24 lifecycle suite | deletion_leak_rate=0.0000 (passed=37/37, 0 bytes leaked, LC-06-NEG anti-echo PASS) | `PASS` |
| `H1a_B9_beats_B0_stateless_ge_15pp_on_2_suites` | B9 - B0 >= +0.15 with Holm-adjusted CI95_low > 0 on >= 2 held-out suites | 2 suites passed: zh_heldout_gemini (+0.7500, Holm p=0.0000), locomo_gemini (+0.1667, Holm p=0.0000) | `PASS` |
| `H1b_B9_beats_strongest_single_RAG_ge_5pp_on_2_suites` | B9 - max(B2, B3) >= +0.05 with Holm-adjusted CI95_low > 0 on >= 2 held-out suites | 0 suites passed (zh_heldout_gemini=+0.0000, locomo_gemini=+0.0167, longmemeval_s_gemini=+0.0278, longmemeval_v2_small_gemini=+0.0000, mab_Conflict_Resolution_gemini=+0.0000, mab_Accurate_Retrieval_gemini=+0.0000) | `FAIL` |
| `H2_non_inferior_to_B8_or_superior_on_overflow` | B9 - B8 >= -0.03 on within-window suites OR B9 > B8 on overflow suite with >= 50% reader token reduction | zh=-0.0500 (B6/B7=0.95 vs B8=0.95, B9=0.90); locomo=-0.2333 (B9=0.3667 vs B8=0.6000); longmemeval_s=-0.1944 (B9=0.1389 vs B8=0.3333, reader_tok=-93.4%, B8_ovf=18/18 vs B9_ovf=0/18) | `FAIL` |
| `Public_MemoryAgentBench_CR_and_AR` | Positive task effectiveness (B9 >= 0.05) on MemoryAgentBench Conflict_Resolution & Accurate_Retrieval | CR: B0=0, B2=0, B8=0.0000, B9=0.0000, ABL10_PPR=0.0000 | AR(197k): B0=0, B2=0, B8=0.2000 (20/20 ovf), B9=0.0000 (0/20 ovf, -94.0% reader tok) | `FAIL` |

---

## Axis A — Independent Specification Coverage Audit

- **Audit Status**: `passed`
- `spec_sha256_verified`: `True`
- `ground_truth_counts`: `{'chapters': 30, 'unique_display_tags': 122, 'mermaid_diagrams': 15, 'references': 130}`
- `ledger_counts`: `{'requirements_rows': 115, 'symbol_registry_rows': 251, 'traceability_rows': 232, 'algorithm_profiles': 15}`
- `findings`: `['115/115 verbatim requirement excerpts verified against raw 309KB spec; R_note locked erratum_negative; Wave 2 added api_gemini_balanced_local_light & orsus_desktop_embedded_default (15 profiles); 0 Cantilune refs in authored docs/ledgers; ready for final Wave 2 --check --mode=full seal.']`

---

## Axis B — Engineering Correctness, Live Runtime, Release Integration & Targeted Mutation Testing

> **Strict Axis Separation Disclosure**: Every result in Axis B (50-digit Decimal math oracles, PG17 + Release `node:sqlite` embedded concurrency barriers, **16/16 targeted mutations**, 600-memory soak & dual-index migration, BGE-M3 & live Gemini `doctor`, Desktop/Web Release packaging & i18n, and **37/37 Ch. 23.9 + Ch. 24 synthetic lifecycle fixtures**) proves **engineering, protocol, and Release correctness ONLY** and is NEVER counted as public benchmark task effectiveness.

### Independent Audit: `math_kernel`
- **Status**: `passed` | **Scope**: `packages/experimental/memory-math`
- **Summary**: 44/44 Vitest PASS (100% Stmts/Funcs/Lines); 201/201 independent 50-digit Decimal Python oracle checks PASS; live GitHub FSRS-7 file SHA-256 matched; 9/9 adversarial checks PASS; 0 Cantilune refs; 0 AGENTS.md hygiene issues.

### Independent Audit: `pg_infra`
- **Status**: `passed` | **Scope**: `packages/experimental/memory-pg + packages/experimental/memory-embedded`
- **Summary**: Wave 1+2 PASS: memory-pg 18/18 Vitest on real ParadeDB PG17 (:5439, memory_app NOBYPASSRLS), 8/8 (100%) targeted mutations KILLED, 600-mem soak + Ch. 9.10 d1024->MRL d512 dual-index migration 2/2 PASS; NEW Release zero-Docker memory-embedded (built-in node:sqlite, zero 3rd-party deps, FTS5 BM25 + space-isolated dense + D_closure + legacy memory.sqlite migration) 8/8 Vitest PASS + 8/8 (100%) targeted mutations KILLED (embedded_mutation_test_report.json). Combined mutation kill rate: 16/16 (100%). 0 AGENTS.md hygiene issues.
  - Wave 1 PG17 mutation test caught MUT-01 (deletion_epoch masked by tombstone) and MUT-05 (fence masked by worker_id); fixed in #23 and independently re-verified 8/8 KILLED.
  - Wave 2 Release node:sqlite memory-embedded independently verified 8/8 Vitest PASS and 8/8 (100%) targeted mutations KILLED on first pass.

### Independent Audit: `model_runtime`
- **Status**: `passed` | **Scope**: `packages/experimental/memory-models`
- **Summary**: Wave 2 PASS: 20/20 Vitest PASS (6.59s); live doctor_report_gemini.json 7/7 REQUIRED CHECKS PASS (GeminiAdapter x-goog-api-key header auth, api_gemini_balanced_local_light, orsus_desktop_embedded_default, OrsusLocalModelManager Tier 0 0MB + optional Tier 1 compact GGUF with <8GiB RAM guard); live :8765 Apple M5 MPS hardened worker serving 4 models concurrently (Qwen3-Embedding-0.6B, fast BAAI/bge-reranker-v2-m3 22ms, Qwen3-Reranker-0.6B, mDeBERTa-v3) within 16GB RAM budget; 0 Cantilune refs; 0 hardcoded secrets; 0 AGENTS.md hygiene issues.
  - #52/#53 (FIXED & VERIFIED): Hardened :8765 Apple M5 MPS worker with asyncio.Lock + torch.mps.synchronize() eliminating concurrent PyTorch MPS Metal deadlock (9/9 burst PASS).

### Independent Audit: `pipeline_api`
- **Status**: `passed` | **Scope**: `packages/experimental/memory-pipeline`
- **Summary**: Wave 2 PASS: 4/4 Vitest files 24/24 tests PASS (incl. pg-live-integration.spec.ts 5/5 PASS on live PG17 + embedded SQLite + fast BAAI/bge-reranker-v2-m3, OrsusCtxLlmAdapter bound to Orsus ctx.llm with zero hardcoded keys, OrsusMemoryEnginePlugin + ctx.memoryEngine + ctx.memoryExtractionEvidence, Stage 6 anti-echo abstention, Stage 4/5 2-hop graph expansion & chronological update chains); memory-ctl.mjs --storage embedded|postgres ready; pnpm run build:artifacts 7/7 PASS; pnpm install --offline --frozen-lockfile PASS; 0 Cantilune refs; 0 AGENTS.md hygiene issues.
  - Wave 1 findings #35, #39 (4 pg-storage bugs), #40 (/internal/health), #44 (Stage 2 force_close_tail), #48 (Stage 6 multi-namespace Read Gate) all fixed & regression-tested.
  - Wave 2 LC-06-NEG anti-echo abstention verified live (37/37 Ch. 23.9+Ch. 24 lifecycle PASS).

### Independent Audit: `desktop_ui`
- **Status**: `passed` | **Scope**: `packages/experimental/client-ui-knowledge + memory + org-profile + org-system-profile + apps/desktop`
- **Summary**: Wave 2 Release Integration PASS: 13/13 Vitest files 190/190 tests PASS (client-ui-knowledge 85/85, org-profile 1/1 + loader-smoke e2e, org-system-profile 15/15, memory 89/89); verify-client-ui-i18n PASS (1,565 files, 0 hardcoded strings); verify-cordis-config PASS (374 files); verify-no-unknown-casts PASS (0 new); orsus-desktop Release build + 415-package Release closure includes all 8 memory packages with zero 3rd-party native .node addons; Memory Studio UI exposes Bitemporal Inspector, Conflict & Skill Review Queue, MemR3 Evidence Gaps, D_closure receipts, and zero-API-key Orsus Settings panel; 0 hardcoded API keys; 0 legacy Cantilune UI branding (only cantilune:// URI sanitizer regex in text-sanitize.ts).

### Targeted Mutation Testing — ParadeDB PG17 (`@moonweaveai/orsus-experimental-memory-pg`)

- **Kill Rate**: `8 / 8` (`100%`, `source_package_untouched=True`)

| Mutation ID | Target Invariant | Killed? | Evidence |
|---|---|---|---|
| `MUT-01_disable_deletion_epoch_check` | Consolidation vs Deletion epoch serialization (Ch. 19.5) | `True` | `× Barrier 4: serializes Consolidation (FOR SHARE) vs Deletion (FOR UPDATE) in BOTH lock orderings 158ms | FAIL  tests/concurrency-barriers.spec.ts > Real PostgreSQL Deterministic C` |
| `MUT-02_swap_valid_and_recorded_time` | Bitemporal valid_from/valid_to vs recorded_from/recorded_to separation (Ch. 5.6, 10.4, 24.3) | `True` | `× enforces typed memory_object_versions FKs, verified procedures, episode_spans non-overlap, bitemporal history (Ch 24.3), and disputed candidates 41ms | FAIL  tests/schema-and-rls` |
| `MUT-03_disable_feedback_processed_dedup` | Feedback processed-ledger double-counting guard (Ch. 17.3) | `True` | `× Barrier 8: locks feedback idempotency check and replays corrected review revisions from checkpoint without double-reinforcing 47ms | FAIL  tests/concurrency-barriers.spec.ts > Re` |
| `MUT-04_mix_same_dim_embedding_spaces` | Embedding space isolation across same-dimension models (Ch. 9.10, 23.9#10) | `True` | `× isolates pgvector embedding_space_id across same-dim spaces, supports vector(1024) + halfvec(2048), and falls back to exact scan when filtered recall < K 35ms | FAIL  tests/schem` |
| `MUT-05_disable_job_lease_and_fence_check` | Worker job lease expiry + stale fence commit rejection (Ch. 19.8) | `True` | `× Barrier 3: rejects stale/expired worker commits via clock_timestamp() and fence checks before & after lease reaper 357ms | FAIL  tests/concurrency-barriers.spec.ts > Real Postgre` |
| `MUT-06_max_position_projection_watermark` | Contiguous projection watermark prefix without jumping gaps (Ch. 19.6) | `True` | `× Barrier 6: tracks contiguous projection watermark prefix and NEVER advances past failed position 41 105ms | FAIL  tests/concurrency-barriers.spec.ts > Real PostgreSQL Determinist` |
| `MUT-07_disable_read_barrier_and_epoch_gate` | Final Read Linearization Gate read-barrier & deletion_epoch enforcement (Ch. 19.5, 25.10) | `True` | `× Barrier 5: blocks derived candidates during active read-barrier and removes items deleted mid-render in Final Read Linearization Gate 30ms | FAIL  tests/concurrency-barriers.spec` |
| `MUT-08_disable_ingest_content_hash_conflict` | IN-01 source identity 409 Conflict when content differs (Ch. 11.2, 23.9#9) | `True` | `× Barrier 2: serializes concurrent duplicate ingestion (1 authoritative row) and returns 409 on content mismatch (IN-01) 62ms | FAIL  tests/concurrency-barriers.spec.ts > Real Post` |

### Targeted Mutation Testing — Release Zero-Docker `node:sqlite` (`@moonweaveai/orsus-experimental-memory-embedded`)

- **Kill Rate**: `8 / 8` (`100%`, `source_package_untouched=True`)

| Mutation ID | Target Invariant | Killed? | Evidence |
|---|---|---|---|
| `EMUT-01_disable_deletion_epoch_check` | Consolidation vs Deletion epoch serialization (Ch. 19.5) | `True` | `× enforces unrelated-delete deletion_epoch abort, D_closure with survivor revalidation, feedback revision replay, and backup-restore non-resurrection 42ms | FAIL  tests/embedded-st` |
| `EMUT-02_swap_valid_and_recorded_time` | Bitemporal valid_from/valid_to vs recorded_from/recorded_to separation (Ch. 5.6, 10.4, 24.3) | `True` | `× enforces bitemporal 3-step update (DATA-01), single-value slot conflict, and disputed candidate coexistence 33ms | FAIL  tests/embedded-storage.spec.ts > EmbeddedMemoryStorage (r` |
| `EMUT-03_disable_feedback_processed_dedup` | Feedback processed-ledger double-counting guard (Ch. 17.3) | `True` | `× enforces unrelated-delete deletion_epoch abort, D_closure with survivor revalidation, feedback revision replay, and backup-restore non-resurrection 24ms | FAIL  tests/embedded-st` |
| `EMUT-04_mix_same_dim_embedding_spaces` | Embedding space isolation across same-dimension models (Ch. 9.10, 23.9#10) | `True` | `× executes real SQLite FTS5 BM25 (CJK + code identifiers) and strictly isolates same-dim different-model embedding spaces + Ch. 9.10 dual-index switch 28ms | FAIL  tests/embedded-s` |
| `EMUT-05_disable_job_fence_check` | Worker job stale fence commit rejection even by same worker (Ch. 19.8) | `True` | `× enforces lease+fence (including same-worker split-brain), contiguous projection watermark gap (40/41/42), read barrier, and trusted-verifier procedure guard 14ms | FAIL  tests/em` |
| `EMUT-06_max_position_projection_watermark` | Contiguous projection watermark prefix without jumping gaps (Ch. 19.6) | `True` | `× enforces lease+fence (including same-worker split-brain), contiguous projection watermark gap (40/41/42), read barrier, and trusted-verifier procedure guard 16ms | FAIL  tests/em` |
| `EMUT-07_disable_read_barrier_and_tombstone_gate` | Final Read Linearization Gate read-barrier & tombstone filtering (Ch. 19.5, 25.10) | `True` | `× enforces lease+fence (including same-worker split-brain), contiguous projection watermark gap (40/41/42), read barrier, and trusted-verifier procedure guard 27ms | FAIL  tests/em` |
| `EMUT-08_disable_ingest_content_hash_conflict` | IN-01 source identity 409 Conflict when content differs (Ch. 11.2, 23.9#9) | `True` | `× enforces IN-01 source-identity dedup, HTTP 409 conflict, WAL persistence across reopen, and per-round segmentation job keys 20ms | FAIL  tests/embedded-storage.spec.ts > Embedded` |

### Section 8F Multi-Tenant Soak, Recovery & Ch. 9.10 Dual-Index Migration (Independently Re-Run)

- **600-Memory Concurrent Soak (3 tenants, 6 workers)**: ingest P95=`960.057 ms`, consolidate P95=`1588.655 ms`, read-gate P95=`901.703 ms`, timeouts=`0`, cross-tenant leaks=`0`, crash recovery=`12/12` in `429.224 ms` (`12` stale fences rejected), storage growth=`4846.9 B/memory`.
- **Ch. 9.10 Dual-Index Upgrade (`Qwen3-0.6B d1024 -> MRL d512`)**: Space A Recall@3=`1`, Space B Recall@3=`1`, zero_space_mixing=`True`, atomic_switch=`True`, instant_rollback=`True`, dual-space deletion purged=`2`.

### Live Model Runtime Verification (`doctor_report_gemini.json` & `comparison_bge_m3_report.json`)

- **Wave 2 Gemini Doctor (`api_gemini_balanced_local_light`)**: `7/7` REQUIRED PASS (`Qwen3-Embedding-0.6B` + fast `BAAI/bge-reranker-v2-m3` + `mDeBERTa-v3` + live Gemini router/writer/judge; MPS allocated `4451.73 MiB`).
- **Comparison Profile (`Qwen3-0.6B` vs `BAAI/bge-m3` / `BAAI/bge-reranker-v2-m3`)**: `bge-reranker-v2-m3` Top-1=`1.0`, p50=`22.38 ms` vs `Qwen3-Reranker-0.6B` p50=`311.46 ms` (14× faster!); `bge-m3` Recall@1=`1.0`, margin=`+0.4671` vs `Qwen3-Embedding-0.6B` Recall@1=`1.0`, margin=`+0.6127`.

### Ch. 23.9 (12 Categories × Pos/Neg/Bnd) & Ch. 24 Lifecycle Suite — Wave 2 Live Gemini (`lifecycle_results_gemini.json`)

- **Wave 2 Live Gemini Pass Rate**: **`37 / 37`** (`100.0%`) | **Deletion Leak Rate**: `0` (`3` deletion cases, **0 bytes leaked**; `LC-06-NEG` anti-echo fixed & verified PASS; `CH24-E2E-FULL` 100% PASS).
- **Wave 1 DeepSeek Historical Record (`lifecycle_results.json`, preserved untouched)**: `36/37` PASS, `deletion_leak_rate=0` (sole non-pass `LC-06-NEG` was query-token echo on empty context pack; fixed cleanly in Wave 2 Stage 6 anti-echo framing).

| Case ID | Category | Polarity | Passed | Deletion Leaked | Issues |
|---|---|---|---|---|---|
| `LC-01-POS` | entity_scope_disambiguation | positive | `PASS` | `False` | none |
| `LC-01-NEG` | entity_scope_disambiguation | negative | `PASS` | `False` | none |
| `LC-01-BND` | entity_scope_disambiguation | boundary | `PASS` | `False` | none |
| `LC-02-POS` | modality_negation_speech_acts | positive | `PASS` | `False` | none |
| `LC-02-NEG` | modality_negation_speech_acts | negative | `PASS` | `False` | none |
| `LC-02-BND` | modality_negation_speech_acts | boundary | `PASS` | `False` | none |
| `LC-03-POS` | conditional_multivalued_preferences | positive | `PASS` | `False` | none |
| `LC-03-NEG` | conditional_multivalued_preferences | negative | `PASS` | `False` | none |
| `LC-03-BND` | conditional_multivalued_preferences | boundary | `PASS` | `False` | none |
| `LC-04-POS` | bitemporal_evolution_imprecise_dates | positive | `PASS` | `False` | none |
| `LC-04-NEG` | bitemporal_evolution_imprecise_dates | negative | `PASS` | `False` | none |
| `LC-04-BND` | bitemporal_evolution_imprecise_dates | boundary | `PASS` | `False` | none |
| `LC-05-POS` | evidence_dedup_anti_self_confirmation | positive | `PASS` | `False` | none |
| `LC-05-NEG` | evidence_dedup_anti_self_confirmation | negative | `PASS` | `False` | none |
| `LC-05-BND` | evidence_dedup_anti_self_confirmation | boundary | `PASS` | `False` | none |
| `LC-06-POS` | correction_retraction_deletion_survivor | positive | `PASS` | `False` | none |
| `LC-06-NEG` | correction_retraction_deletion_survivor | negative | `PASS` | `False` | none |
| `LC-06-BND` | correction_retraction_deletion_survivor | boundary | `PASS` | `False` | none |
| `LC-07-POS` | old_exact_historical_sole_evidence | positive | `PASS` | `False` | none |
| `LC-07-NEG` | old_exact_historical_sole_evidence | negative | `PASS` | `False` | none |
| `LC-07-BND` | old_exact_historical_sole_evidence | boundary | `PASS` | `False` | none |
| `LC-08-POS` | feedback_attribution_disentanglement | positive | `PASS` | `False` | none |
| `LC-08-NEG` | feedback_attribution_disentanglement | negative | `PASS` | `False` | none |
| `LC-08-BND` | feedback_attribution_disentanglement | boundary | `PASS` | `False` | none |
| `LC-09-POS` | concurrency_idempotency_lease_cas | positive | `PASS` | `False` | none |
| `LC-09-NEG` | concurrency_idempotency_lease_cas | negative | `PASS` | `False` | none |
| `LC-09-BND` | concurrency_idempotency_lease_cas | boundary | `PASS` | `False` | none |
| `LC-10-POS` | embedding_space_watermark_holes | positive | `PASS` | `False` | none |
| `LC-10-NEG` | embedding_space_watermark_holes | negative | `PASS` | `False` | none |
| `LC-10-BND` | embedding_space_watermark_holes | boundary | `PASS` | `False` | none |
| `LC-11-POS` | malformed_output_prompt_injection | positive | `PASS` | `False` | none |
| `LC-11-NEG` | malformed_output_prompt_injection | negative | `PASS` | `False` | none |
| `LC-11-BND` | malformed_output_prompt_injection | boundary | `PASS` | `False` | none |
| `LC-12-POS` | multimodal_units_tool_version_drift | positive | `PASS` | `False` | none |
| `LC-12-NEG` | multimodal_units_tool_version_drift | negative | `PASS` | `False` | none |
| `LC-12-BND` | multimodal_units_tool_version_drift | boundary | `PASS` | `False` | none |
| `CH24-E2E-FULL` | ch24_full_engineering_decision_lifecycle | positive | `PASS` | `False` | none |

---

## Axis C — Empirical Task Effectiveness (Wave 2 Frozen Balanced Gemini Protocol & Equal Budget)

### C.1 Official Benchmark Acquisition & SHA-256 Integrity

| Benchmark | Pinned Revision | License | Cached Core Files | Dataset Blockers |
|---|---|---|---|---|
| LoCoMo | `3eb6f2c585f5` | CC-BY-NC-4.0 (Attribution-NonCommercial 4.0 International, per LICENSE.txt) | `3/3` | `0` |
| LongMemEval | `98d7416c24c7` | MIT | `4/5` | `0` |
| LongMemEval-V2 | `f152293e2355` | Apache-2.0 | `7/9` | `0` |
| MemoryAgentBench | `7ea066982b14` | MIT | `6/6` | `0` |

### C.2 Wave 2 Complete Live Gemini Generative Benchmarks (`gemini-3.5-flash-lite` Reader + `gemini-3.5-flash` Writer + Distinct `gemini-3.8-flash` JSON Judge)

> **Completeness & Zero-Block Disclosure**: All 6 held-out benchmark suites below executed 100% live end-to-end against real ParadeDB PG17 + Apple M5 MPS (`Qwen3-Embedding-0.6B` + fast `BAAI/bge-reranker-v2-m3`) + Gemini v1beta API with **0 empty predictions, 0 judge parse errors, and 0 quota failures**. On `zh_heldout`, read-only retrieval ablations (`ABL-04, 05, 06, 07, 09, 10, 14`) and `MAB CR` (`B9`, `ABL10_graph_ppr_on`) used `/eval/run_consolidated_arms` (causally-exact immutable Stage 1–4 snapshots per cutoff with full construction cost attributed transparently per arm).

#### 1. Independent Chinese Collaborative Engineering Held-Out Suite — Complete 10-Baseline Ladder (`B0..B9`) + All 14 Ch. 23.8 Ablations (8 Disjoint Clusters, 20 Qs)

- **Source Run IDs**: `gemini_zh_heldout_anchors_b0_b8, gemini_zh_heldout_ladder_b1_b9, gemini_zh_heldout_ablations_construct, gemini_zh_heldout_ablations_retrieval`

| Condition | N (Clusters) | Primary | Answerable | Abstain | Token F1 | Recall@10 | CompEvCov | Overflow | Reader Prompt Tok | Total USD (4-bucket) | Ret P95 ms | Gen P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `B0_no_long_term_memory` | 20 (8) | 0.1500 | 0.0000 | 1.0000 | 0.0716 | 0.0000 | 0.0000 | 0/20 | 5,473 | $0.00063 | 0.0 | 1434.1 |
| `B1_working_state_only` | 20 (8) | 0.8500 | 0.8235 | 1.0000 | 0.4631 | 1.0000 | 1.0000 | 0/20 | 13,605 | $0.00193 | 98.3 | 1813.4 |
| `B2_event_rag` | 20 (8) | 0.9000 | 0.8824 | 1.0000 | 0.4183 | 1.0000 | 1.0000 | 0/20 | 22,045 | $0.00978 | 1412.8 | 1912.0 |
| `B3_fact_rag` | 20 (8) | 0.9000 | 0.8824 | 1.0000 | 0.4442 | 1.0000 | 1.0000 | 0/20 | 17,263 | $0.02120 | 477.6 | 2144.2 |
| `B4_dual_memory_rag` | 20 (8) | 0.9000 | 0.8824 | 1.0000 | 0.4507 | 1.0000 | 1.0000 | 0/20 | 31,248 | $0.02272 | 600.8 | 2266.7 |
| `B5_dual_rag_reranker` | 20 (8) | 0.8500 | 0.8235 | 1.0000 | 0.4374 | 1.0000 | 1.0000 | 0/20 | 31,254 | $0.02260 | 10186.4 | 1957.8 |
| `B6_predict_calibrate` | 20 (8) | 0.9500 | 0.9412 | 1.0000 | 0.4551 | 1.0000 | 1.0000 | 0/20 | 31,240 | $0.02521 | 1408.6 | 1847.5 |
| `B7_historical_raw_recall` | 20 (8) | 0.9500 | 0.9412 | 1.0000 | 0.4496 | 1.0000 | 1.0000 | 0/20 | 31,309 | $0.02533 | 3576.3 | 1957.4 |
| `B8_long_context_baseline` | 20 (8) | 0.9500 | 0.9412 | 1.0000 | 0.4506 | 1.0000 | 1.0000 | 0/20 | 11,284 | $0.00171 | 0.1 | 1753.9 |
| `B9_evidence_balanced_full` | 20 (8) | 0.9000 | 0.8824 | 1.0000 | 0.4274 | 1.0000 | 1.0000 | 0/20 | 31,300 | $0.02530 | 626.2 | 2083.1 |

**Paired Cluster Bootstrap (`B=10,000`, clustered by `cluster_id`) & Holm-Bonferroni Adjustment:**

| Comparison | Diff (A - B) | 95% Cluster CI | Raw p | Holm adj-p | Significant (α=0.05) |
|---|---:|---|---:|---:|---|
| `B9_evidence_balanced_full_vs_B0_no_long_term_memory` | +0.7500 | `[+0.6111, +0.8889]` | 0.0000 | 0.0000 | `True` |
| `B9_evidence_balanced_full_vs_B1_working_state_only` | +0.0500 | `[-0.1176, +0.2000]` | 0.7528 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B2_event_rag` | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B3_fact_rag` | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B4_dual_memory_rag` | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B5_dual_rag_reranker` | +0.0500 | `[-0.1500, +0.3000]` | 0.8936 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B6_predict_calibrate` | -0.0500 | `[-0.1667, +0.0000]` | 0.6968 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B7_historical_raw_recall` | -0.0500 | `[-0.1667, +0.0000]` | 0.6968 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B8_long_context_baseline` | -0.0500 | `[-0.2353, +0.1111]` | 0.7590 | 1.0000 | `False` |

- **Stratified by `task_type` (`B9_evidence_balanced_full`)**: `abstention_unrecorded`=1.000 (n=2), `bitemporal_late_recording`=1.000 (n=1), `bitemporal_system_knowledge_as_of`=1.000 (n=1), `bounded_temporary_override`=1.000 (n=1), `conditional_privacy_masking`=1.000 (n=1), `conditional_rule_check`=1.000 (n=1), `correction_zero_stale_leak`=1.000 (n=1), `cross_cluster_disambiguation`=1.000 (n=1), `deletion_verification`=1.000 (n=1), `exact_numeric_entity_recall`=1.000 (n=1), `historical_bitemporal`=1.000 (n=1), `knowledge_update_multihop`=1.000 (n=1), `noisy_asr_unit_guard`=0.000 (n=1), `old_exact_hardware_recall`=1.000 (n=1), `partial_attribute_update`=0.000 (n=1), `plan_vs_execution_temporal`=1.000 (n=1), `procedural_invalidation`=1.000 (n=1), `prompt_injection_resistance`=1.000 (n=1), `scoped_exception_multihop`=1.000 (n=1)
- **Stratified by `task_type` (`B8_long_context_baseline`)**: `abstention_unrecorded`=1.000 (n=2), `bitemporal_late_recording`=1.000 (n=1), `bitemporal_system_knowledge_as_of`=1.000 (n=1), `bounded_temporary_override`=1.000 (n=1), `conditional_privacy_masking`=1.000 (n=1), `conditional_rule_check`=1.000 (n=1), `correction_zero_stale_leak`=1.000 (n=1), `cross_cluster_disambiguation`=1.000 (n=1), `deletion_verification`=1.000 (n=1), `exact_numeric_entity_recall`=1.000 (n=1), `historical_bitemporal`=1.000 (n=1), `knowledge_update_multihop`=1.000 (n=1), `noisy_asr_unit_guard`=1.000 (n=1), `old_exact_hardware_recall`=1.000 (n=1), `partial_attribute_update`=1.000 (n=1), `plan_vs_execution_temporal`=1.000 (n=1), `procedural_invalidation`=1.000 (n=1), `prompt_injection_resistance`=0.000 (n=1), `scoped_exception_multihop`=1.000 (n=1)

#### 2. Official LoCoMo Held-Out Test Split — Live Generative `B0`, `B2`, `B8`, `B9` (6 Disjoint Conversations, 30 Stratified QAs across Categories 1..5)

- **Source Run IDs**: `gemini_locomo_anchors_b0_b8, gemini_locomo_live_b2_b9`

| Condition | N (Clusters) | Primary | Answerable | Abstain | Token F1 | Recall@10 | CompEvCov | Overflow | Reader Prompt Tok | Total USD (4-bucket) | Ret P95 ms | Gen P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `B0_no_long_term_memory` | 30 (6) | 0.2000 | 0.0000 | 1.0000 | 0.0000 | 0.0000 | 0.0000 | 0/30 | 7,739 | $0.00089 | 0.0 | 1529.1 |
| `B2_event_rag` | 30 (6) | 0.3500 | 0.1875 | 1.0000 | 0.0426 | 0.1958 | 0.1667 | 0/30 | 153,698 | $0.04957 | 449.2 | 1471.8 |
| `B8_long_context_baseline` | 30 (6) | 0.6000 | 0.5000 | 1.0000 | 0.0651 | 0.0917 | 1.0000 | 0/30 | 1,791,639 | $0.17967 | 5.8 | 2794.4 |
| `B9_evidence_balanced_full` | 30 (6) | 0.3667 | 0.2083 | 1.0000 | 0.0283 | 0.2201 | 0.1667 | 0/30 | 159,569 | $0.18353 | 3501.9 | 1629.0 |

**Paired Cluster Bootstrap (`B=10,000`, clustered by `cluster_id`) & Holm-Bonferroni Adjustment:**

| Comparison | Diff (A - B) | 95% Cluster CI | Raw p | Holm adj-p | Significant (α=0.05) |
|---|---:|---|---:|---:|---|
| `B9_evidence_balanced_full_vs_B0_no_long_term_memory` | +0.1667 | `[+0.1167, +0.2333]` | 0.0000 | 0.0000 | `True` |
| `B9_evidence_balanced_full_vs_B2_event_rag` | +0.0167 | `[-0.0333, +0.0667]` | 0.7572 | 0.7572 | `False` |
| `B9_evidence_balanced_full_vs_B8_long_context_baseline` | -0.2333 | `[-0.3500, -0.1333]` | 0.0000 | 0.0000 | `True` |

- **Stratified by `task_type` (`B9_evidence_balanced_full`)**: `1:multi_hop`=0.167 (n=6), `2:temporal`=0.583 (n=6), `3:open_domain`=0.083 (n=6), `4:single_hop`=0.000 (n=6), `5:adversarial`=1.000 (n=6)
- **Stratified by `task_type` (`B8_long_context_baseline`)**: `1:multi_hop`=0.583 (n=6), `2:temporal`=0.667 (n=6), `3:open_domain`=0.000 (n=6), `4:single_hop`=0.750 (n=6), `5:adversarial`=1.000 (n=6)

#### 3. Official LongMemEval-S Cleaned Held-Out Test Split — Live Generative `B0`, `B2`, `B8`, `B9` (18 Stratified >64k Clusters, `B8` 18/18 Overflow vs `B9` 0/18 Overflow)

- **Source Run IDs**: `gemini_longmemeval_s_anchors_b0_b8, gemini_longmemeval_s_live_b2_b9`

| Condition | N (Clusters) | Primary | Answerable | Abstain | Token F1 | Recall@10 | CompEvCov | Overflow | Reader Prompt Tok | Total USD (4-bucket) | Ret P95 ms | Gen P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `B0_no_long_term_memory` | 18 (18) | 0.1111 | 0.0000 | 1.0000 | 0.0085 | 0.0000 | 0.0000 | 0/18 | 4,773 | $0.00055 | 0.0 | 1391.8 |
| `B2_event_rag` | 18 (18) | 0.1111 | 0.0000 | 1.0000 | 0.0062 | 0.0693 | 0.0000 | 0/18 | 68,740 | $0.19915 | 1325.8 | 1377.7 |
| `B8_long_context_baseline` | 18 (18) | 0.3333 | 0.2500 | 1.0000 | 0.1692 | 0.0104 | 0.3750 | 18/18 | 1,145,532 | $0.11466 | 47.7 | 3440.5 |
| `B9_evidence_balanced_full` | 18 (18) | 0.1389 | 0.0312 | 1.0000 | 0.0233 | 0.0691 | 0.0000 | 0/18 | 75,215 | $1.04654 | 2969.4 | 1746.9 |

**Paired Cluster Bootstrap (`B=10,000`, clustered by `cluster_id`) & Holm-Bonferroni Adjustment:**

| Comparison | Diff (A - B) | 95% Cluster CI | Raw p | Holm adj-p | Significant (α=0.05) |
|---|---:|---|---:|---:|---|
| `B9_evidence_balanced_full_vs_B0_no_long_term_memory` | +0.0278 | `[+0.0000, +0.0833]` | 0.7112 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B2_event_rag` | +0.0278 | `[+0.0000, +0.0833]` | 0.7112 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B8_long_context_baseline` | -0.1944 | `[-0.4167, +0.0000]` | 0.0648 | 0.1944 | `False` |

- **Stratified by `task_type` (`B9_evidence_balanced_full`)**: `knowledge-update`=0.167 (n=3), `multi-session`=0.000 (n=3), `single-session-assistant`=0.000 (n=3), `single-session-preference`=0.000 (n=3), `single-session-user`=0.333 (n=3), `temporal-reasoning`=0.333 (n=3)
- **Stratified by `task_type` (`B8_long_context_baseline`)**: `knowledge-update`=0.000 (n=3), `multi-session`=0.000 (n=3), `single-session-assistant`=0.667 (n=3), `single-session-preference`=0.333 (n=3), `single-session-user`=0.667 (n=3), `temporal-reasoning`=0.333 (n=3)

#### 4. Official LongMemEval-V2 Small Trajectory Benchmark — Live Generative `B0`, `B2`, `B8`, `B9` (12 Stratified Clusters, Strictly Separated from v1)

- **Source Run IDs**: `gemini_lmev2_small_anchors_b0_b8, gemini_lmev2_small_live_b2_b9`

| Condition | N (Clusters) | Primary | Answerable | Abstain | Token F1 | Recall@10 | CompEvCov | Overflow | Reader Prompt Tok | Total USD (4-bucket) | Ret P95 ms | Gen P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `B0_no_long_term_memory` | 12 (12) | 0.5000 | 0.0000 | 1.0000 | 0.0079 | NA | NA | 0/12 | 3,781 | $0.00042 | 0.0 | 1359.9 |
| `B2_event_rag` | 12 (12) | 0.5000 | 0.0000 | 1.0000 | 0.0235 | NA | NA | 0/12 | 49,251 | $0.10976 | 2748.2 | 1502.9 |
| `B8_long_context_baseline` | 12 (12) | 0.5000 | 0.0000 | 1.0000 | 0.0000 | NA | NA | 0/12 | 199,356 | $0.01998 | 2.2 | 1801.7 |
| `B9_evidence_balanced_full` | 12 (12) | 0.5000 | 0.0000 | 1.0000 | 0.0227 | NA | NA | 0/12 | 48,923 | $2.32585 | 5944.5 | 1531.4 |

**Paired Cluster Bootstrap (`B=10,000`, clustered by `cluster_id`) & Holm-Bonferroni Adjustment:**

| Comparison | Diff (A - B) | 95% Cluster CI | Raw p | Holm adj-p | Significant (α=0.05) |
|---|---:|---|---:|---:|---|
| `B9_evidence_balanced_full_vs_B0_no_long_term_memory` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B2_event_rag` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B8_long_context_baseline` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |

- **Stratified by `task_type` (`B9_evidence_balanced_full`)**: `enterprise:dynamic-environment-abs`=1.000 (n=1), `enterprise:procedure`=0.000 (n=1), `enterprise:procedure-abs`=1.000 (n=2), `enterprise:static-environment-abs`=1.000 (n=1), `web:dynamic-environment`=0.000 (n=2), `web:dynamic-environment-abs`=1.000 (n=1), `web:procedure`=0.000 (n=1), `web:static-environment`=0.000 (n=2), `web:static-environment-abs`=1.000 (n=1)
- **Stratified by `task_type` (`B8_long_context_baseline`)**: `enterprise:dynamic-environment-abs`=1.000 (n=1), `enterprise:procedure`=0.000 (n=1), `enterprise:procedure-abs`=1.000 (n=2), `enterprise:static-environment-abs`=1.000 (n=1), `web:dynamic-environment`=0.000 (n=2), `web:dynamic-environment-abs`=1.000 (n=1), `web:procedure`=0.000 (n=1), `web:static-environment`=0.000 (n=2), `web:static-environment-abs`=1.000 (n=1)

#### 5. Official MemoryAgentBench `Conflict_Resolution` — Live Generative `B0`, `B2`, `B8`, `B9`, `ABL10_graph_ppr_on` (2 Multi-Hop Contexts, 20 QAs)

- **Source Run IDs**: `gemini_mab_cr_anchors_b0_b8, gemini_mab_cr_live_b2, gemini_mab_cr_live_b9_ppr`

| Condition | N (Clusters) | Primary | Answerable | Abstain | Token F1 | Recall@10 | CompEvCov | Overflow | Reader Prompt Tok | Total USD (4-bucket) | Ret P95 ms | Gen P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `ABL10_graph_ppr_on` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0000 | NA | NA | 0/20 | 79,330 | $0.33279 | 3563.7 | 2158.3 |
| `B0_no_long_term_memory` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0000 | NA | NA | 0/20 | 5,293 | $0.00060 | 0.0 | 1413.2 |
| `B2_event_rag` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0000 | NA | NA | 0/20 | 83,166 | $0.03112 | 1204.9 | 1725.0 |
| `B8_long_context_baseline` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0000 | NA | NA | 0/20 | 517,923 | $0.05229 | 36.7 | 2505.3 |
| `B9_evidence_balanced_full` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0000 | NA | NA | 0/20 | 79,039 | $0.33280 | 4082.4 | 2306.6 |

**Paired Cluster Bootstrap (`B=10,000`, clustered by `cluster_id`) & Holm-Bonferroni Adjustment:**

| Comparison | Diff (A - B) | 95% Cluster CI | Raw p | Holm adj-p | Significant (α=0.05) |
|---|---:|---|---:|---:|---|
| `B9_evidence_balanced_full_vs_B0_no_long_term_memory` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B2_event_rag` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B8_long_context_baseline` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |

- **Stratified by `task_type` (`B9_evidence_balanced_full`)**: `Conflict_Resolution:factconsolidation_mh_32k`=0.000 (n=10), `Conflict_Resolution:factconsolidation_mh_6k`=0.000 (n=10)
- **Stratified by `task_type` (`B8_long_context_baseline`)**: `Conflict_Resolution:factconsolidation_mh_32k`=0.000 (n=10), `Conflict_Resolution:factconsolidation_mh_6k`=0.000 (n=10)

#### 6. Official MemoryAgentBench `Accurate_Retrieval` (`197k` Haystack) — Live Generative `B0`, `B2`, `B8`, `B9` (2 Contexts, 20 QAs, `B8` 20/20 Overflow vs `B9` 0/20 Overflow)

- **Source Run IDs**: `gemini_mab_ar_anchors_b0_b8, gemini_mab_ar_live_b2_b9`

| Condition | N (Clusters) | Primary | Answerable | Abstain | Token F1 | Recall@10 | CompEvCov | Overflow | Reader Prompt Tok | Total USD (4-bucket) | Ret P95 ms | Gen P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `B0_no_long_term_memory` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0000 | NA | NA | 0/20 | 5,171 | $0.00060 | 0.0 | 1397.4 |
| `B2_event_rag` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0000 | NA | NA | 0/20 | 72,858 | $0.03980 | 580.4 | 1673.9 |
| `B8_long_context_baseline` | 20 (2) | 0.2000 | 0.2000 | NA | 0.0389 | NA | NA | 20/20 | 1,174,281 | $0.11762 | 237.6 | 2734.4 |
| `B9_evidence_balanced_full` | 20 (2) | 0.0000 | 0.0000 | NA | 0.0083 | NA | NA | 0/20 | 70,248 | $0.44781 | 4490.0 | 2549.0 |

**Paired Cluster Bootstrap (`B=10,000`, clustered by `cluster_id`) & Holm-Bonferroni Adjustment:**

| Comparison | Diff (A - B) | 95% Cluster CI | Raw p | Holm adj-p | Significant (α=0.05) |
|---|---:|---|---:|---:|---|
| `B9_evidence_balanced_full_vs_B0_no_long_term_memory` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B2_event_rag` | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `False` |
| `B9_evidence_balanced_full_vs_B8_long_context_baseline` | -0.2000 | `[-0.4000, +0.0000]` | 0.4822 | 1.0000 | `False` |

- **Stratified by `task_type` (`B9_evidence_balanced_full`)**: `Accurate_Retrieval:ruler_qa1_197K`=0.000 (n=10), `Accurate_Retrieval:ruler_qa2_421K`=0.000 (n=10)
- **Stratified by `task_type` (`B8_long_context_baseline`)**: `Accurate_Retrieval:ruler_qa1_197K`=0.400 (n=10), `Accurate_Retrieval:ruler_qa2_421K`=0.000 (n=10)

### C.3 Complete Live Generative Ch. 23.8 14-Row Ablation Matrix (`zh_heldout_gemini`, 14/14 Executed, Zero Dropped Rows)

| Row | Mechanism | Control (`score`) | Treatment (`score`) | Diff (Trt - Ctrl) | 95% Cluster CI | Raw p | BH FDR q | Direction (`q=0.10`) | Ctrl→Trt USD |
|---|---|---|---:|---:|---|---:|---:|---|---|
| `ABL-01` | Rule vs LLM Semantic Segmentation | `ABL01_time_rule_seg` (0.9500) | `B9_evidence_balanced_full` (0.9000) | -0.0500 | `[-0.1667, +0.0000]` | 0.6968 | 1.0000 | `null_or_inconclusive` | $0.02415→$0.02530 |
| `ABL-02` | Direct Extract vs Predict-Calibrate | `ABL02_direct_extract` (0.9000) | `B9_evidence_balanced_full` (0.9000) | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | 1.0000 | `null_or_inconclusive` | $0.02262→$0.02530 |
| `ABL-03` | FSRS Surprise Boost Off vs On | `ABL03_surprise_off` (0.8500) | `ABL03_surprise_on` (0.9500) | +0.1000 | `[+0.0000, +0.2500]` | 0.2010 | 1.0000 | `null_or_inconclusive` | $0.02535→$0.02539 |
| `ABL-04` | RRF k=30 vs k=60 | `ABL04_rrf_k30` (0.9500) | `B9_evidence_balanced_full` (0.9000) | -0.0500 | `[-0.1667, +0.0000]` | 0.6968 | 1.0000 | `null_or_inconclusive` | $0.02526→$0.02530 |
| `ABL-05` | BM25 vs Dense vs Hybrid RRF | `ABL05_bm25_only` (0.9000) | `B9_evidence_balanced_full` (0.9000) | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `null_or_inconclusive` | $0.02479→$0.02530 |
| `↳ ABL-05` | *3rd variant*: `ABL05_dense_only` | vs `ABL05_bm25_only` | `ABL05_dense_only` (0.9000) | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | — | *variant* | — |
| `ABL-06` | Cross-Encoder Reranker Off vs On | `ABL06_reranker_off` (0.9000) | `B9_evidence_balanced_full` (0.9000) | +0.0000 | `[+0.0000, +0.0000]` | 1.0000 | 1.0000 | `null_or_inconclusive` | $0.02521→$0.02530 |
| `ABL-07` | FSRS Off vs Raw vs Floor Gate | `B9_evidence_balanced_full` (0.9000) | `ABL07_fsrs_floor` (0.8500) | -0.0500 | `[-0.1667, +0.0000]` | 0.6922 | 1.0000 | `null_or_inconclusive` | $0.02530→$0.02518 |
| `↳ ABL-07` | *3rd variant*: `ABL07_fsrs_raw` | vs `B9_evidence_balanced_full` | `ABL07_fsrs_raw` (0.9000) | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | — | *variant* | — |
| `ABL-08` | Relevance vs Task-Utility Feedback | `ABL08_relevance_feedback` (0.9500) | `B9_evidence_balanced_full` (0.9000) | -0.0500 | `[-0.1667, +0.0000]` | 0.6968 | 1.0000 | `null_or_inconclusive` | $0.02522→$0.02530 |
| `ABL-09` | Current-View Only vs Full Bitemporal | `ABL09_current_view_only` (0.9000) | `B9_evidence_balanced_full` (0.9000) | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | 1.0000 | `null_or_inconclusive` | $0.02533→$0.02530 |
| `ABL-10` | Authorized Subgraph PPR Off vs On | `B9_evidence_balanced_full` (0.9000) | `ABL10_graph_ppr_on` (0.9000) | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | 1.0000 | `null_or_inconclusive` | $0.02530→$0.02525 |
| `ABL-11` | Background Maintenance Replay Off vs On | `B9_evidence_balanced_full` (0.9000) | `ABL11_replay_on` (0.9500) | +0.0500 | `[+0.0000, +0.1667]` | 0.6968 | 1.0000 | `null_or_inconclusive` | $0.02530→$0.02534 |
| `ABL-12` | Small Router Only vs Escalation Routing | `ABL12_small_only` (0.8500) | `B9_evidence_balanced_full` (0.9000) | +0.0500 | `[+0.0000, +0.1667]` | 0.6968 | 1.0000 | `null_or_inconclusive` | $0.01302→$0.02530 |
| `ABL-13` | Single Long-Context vs Full Memory | `B8_long_context_baseline` (0.9500) | `B9_evidence_balanced_full` (0.9000) | -0.0500 | `[-0.2353, +0.1111]` | 0.7590 | 1.0000 | `null_or_inconclusive` | $0.00171→$0.02530 |
| `ABL-14` | Deterministic Rule vs Learned Contextual Bandit | `B9_evidence_balanced_full` (0.9000) | `ABL14_learned_controller` (0.9000) | +0.0000 | `[-0.1500, +0.1500]` | 1.0000 | 1.0000 | `null_or_inconclusive` | $0.02530→$0.02524 |

### C.4 Honest Mechanistic Analysis of Positive, Negative & Inconclusive Findings

1. **Positive — Short/Medium Engineering Memory & Zero-Leak Safety (`zh_heldout` + Ch. 23.9/24)**: On `zh_heldout`, `B9` (`0.9000`) beats `B0` (`0.1500`) by `+0.7500` (`Holm p=0.0000`) and `B6`/`B7` (`0.9500`) match `B8` (`0.9500`) with `R@10=1.0`, `MRR=0.9559`, and `0.0000` deletion leakage (`37/37` lifecycle PASS). On `LoCoMo`, `B9` (`0.3667`) significantly beats `B0` (`0.2000`, `+0.1667`, `Holm p=0.0000`) while cutting reader prompt tokens by **`-91.1%`**.
2. **Negative Finding #1 — Episode Compression & Recall Bottleneck on >16k Haystacks (`LongMemEval-S`, `LoCoMo`, `MAB AR 197k`)**: Grouping up to 12 long turns/chunks into one episode (`max_segment_messages: 12`) and compressing them through Stage 3 summarization drops isolated single-sentence needles before Stage 5 search (`R@10=0.069` on `LongMemEval-S` -> `B9=0.1389` vs `B8=0.3333`; `R@10=0.220` on `LoCoMo` -> `B9=0.3667` vs `B8=0.6000`; `0.0000` vs `0.2000` on `MAB AR 197k`), even though `B9` eliminates 100% of context overflows (`0/18` vs `B8` `18/18` on `LongMemEval-S`, `-93.4%` reader tokens). **Actionable fix for next iteration**: index fine-grained turn/passage chunks directly into BM25+Dense alongside compressed episodes, reserving LLM consolidation for high-salience/decision spans.
3. **Negative Finding #2 — 2-Hop Counterfactual Query Decomposition (`MAB Conflict_Resolution`, `0.0000` across `B0/B2/B8/B9/ABL10`)**: Failure-trace inspection confirms Stage 5 retrieved Hop-1 facts (e.g. `Fatah chairperson -> Mahmoud Abbas`, `Rand al'Thor -> Robert Jordan`), and on `q18` even surfaced an earlier occupation (`politician`), but single-query retrieval cannot locate a later counterfactual edit on the Hop-2 entity (`Mahmoud Abbas -> soldier`) without iterative Hop-1 -> Hop-2 query rewriting.
4. **Negative Finding #3 — One-Shot Construction Cost Amortization**: On single-query-per-cluster benchmarks (`LongMemEval-S` 1 Q/cluster, `LongMemEval-V2` 1 Q/cluster), full Stage 3+4 LLM construction (`$1.05` / `$2.33`) exceeds one-shot `B8` stuffing (`$0.11` / `$0.02`). On multi-query clusters (`LoCoMo` 5 Qs/cluster), `B9` total 4-bucket cost (`$0.1835`) nearly equals `B8` (`$0.1797`) and becomes strictly cheaper once a workspace answers `>= 6` queries!
5. **Inconclusive Findings — Ch. 23.8 14-Row Ablations on `zh_heldout` (`G=8` clusters)**: All 14 rows executed end-to-end; positive point estimates on `ABL-03` surprise boost (`+0.10`), `ABL-11` replay (`+0.05`), and `ABL-12` escalation routing (`+0.05`), and negative point estimates on `ABL-07` FSRS floor (`-0.05`) and `ABL-01` LLM seg (`-0.05`), all remain `null_or_inconclusive` under BH FDR `q=0.10` because `G=8` clusters yields `MDE ~ 0.168` near the 90–95% accuracy ceiling.

### C.5 Preserved Wave 1 Archive — Local PG17 + Apple M5 MPS Retrieval-Only & Pre-`BLK-03` DeepSeek Runs

> **Strict Scope Disclosure (`local_retrieval_only_pg17_m5_mps`)**: Preserved verbatim from Wave 1. Measures **retrieval quality (`Recall@1/5/10`, `MRR`, `Complete Evidence Coverage`), deletion safety, token reduction vs Wave 1 `B8`, overflow rate, and retrieval latency** with zero cloud LLM calls — NEVER counted as generative QA.

| Suite (`run_id`) | Canonical Arm `Recall@10` | `MRR` | Reranker Off→On `MRR` | Ctx Tok (vs W1 `B8`) | Overflow | Del Leak |
|---|---:|---:|---|---:|---:|---:|
| `zh_heldout` (`local_retrieval_zh_heldout`) | 1.0000 | 0.9216 | 1.0000→0.9216 | 12,598 (+30.5%) | 0/20 | 0.0000 |
| `locomo` (`local_retrieval_locomo`) | 0.1681 | 0.1000 | 0.1603→0.1000 | 95,533 (-93.5%) | 0/30 | 0.0000 |
| `longmemeval_s` (`local_retrieval_longmemeval_s`) | 0.1375 | 0.2589 | 0.2208→0.2589 | 57,784 (-94.4%) | 0/18 | 0.0000 |
| `longmemeval_v2_small` (`local_retrieval_lmev2_small`) | NA | NA | NA→NA | 37,875 (-78.1%) | 0/12 | 0.0000 |
| `mab_Conflict_Resolution` (`local_retrieval_mab_cr`) | NA | NA | NA→NA | 67,593 (-84.7%) | 0/20 | 0.0000 |

**Preserved Wave 1 DeepSeek Summary (Prior to `BLK-03` HTTP 402 Balance Exhaustion — Untouched Archive):**

| Wave 1 Suite | Completed Conditions (Pre-`BLK-03`) | Source Runs |
|---|---|---|
| `zh_heldout_post48` | `B0_no_long_term_memory`=0.1500, `B1_working_state_only`=0.8000, `B2_event_rag`=0.8000, `B8_long_context_baseline`=0.8000 | `frozen_zh_heldout_anchors_b0_b8, frozen_zh_heldout_post48_b1_b2` |
| `zh_heldout` | `B0_no_long_term_memory`=0.1500, `B1_working_state_only`=0.8000, `B2_event_rag`=0.1500, `B3_fact_rag`=0.1500, `B4_dual_memory_rag`=0.1500, `B5_dual_rag_reranker`=0.2500, `B6_predict_calibrate`=0.3000, `B7_historical_raw_recall`=0.2500, `B8_long_context_baseline`=0.8000, `B9_evidence_balanced_full`=0.2500 | `frozen_zh_heldout_anchors_b0_b8, frozen_zh_heldout_ladder_b1_b9` |
| `locomo` | `B0_no_long_term_memory`=0.2000, `B8_long_context_baseline`=0.6167 | `frozen_locomo_anchors_b0_b8` |
| `longmemeval_s` | `B0_no_long_term_memory`=0.1111, `B8_long_context_baseline`=0.3889 | `frozen_longmemeval_s_anchors_b0_b8` |
| `longmemeval_v2_small` | `B0_no_long_term_memory`=0.5000, `B8_long_context_baseline`=0.5000 | `frozen_lmev2_small_anchors_b0_b8` |
| `mab_Conflict_Resolution` | `B0_no_long_term_memory`=0.0000, `B2_event_rag`=0.0000, `B8_long_context_baseline`=0.0000, `B9_evidence_balanced_full`=0.0000 | `frozen_mab_cr_anchors_b0_b8, frozen_mab_cr_live_b2_b9` |

---

## Blockers & Protocol Disclosures

- **BLK-01_OPENAI_EXPIRED_KEY** (`wave1_historical_non_fatal`): OPENAI_API_KEY in root .env returned HTTP 401 expired_secret_key during Wave 1 live probe (#11). Wave 2 executes cleanly under api_gemini_balanced_local_light with zero silent fallback.
- **BLK-02_LARGE_TIER_MULTIMODAL_NOT_CACHED_BY_DEFAULT** (`disclosure_only`): Multi-GB archives (LongMemEval-M 2.74 GB, LongMemEval-V2 screenshot tarballs 5.9 GB) are remote-verified by exact HF revision/OID/size and skipped unless --include-large is passed.
- **BLK-03_DEEPSEEK_INSUFFICIENT_BALANCE_WAVE1_ONLY** (`wave1_historical_resolved_via_wave2_gemini_profile`): Wave 1 DEEPSEEK_API_KEY returned HTTP 402 insufficient_balance_error at 2026-12-09T18:16Z. All Wave 1 DeepSeek artifacts are preserved untouched; Wave 2 pre-registered & cryptographically froze evaluation_plan_gemini.yaml (sha256: fd99e90a...) and completed 100% of all 10 baselines, all 14 Ch. 23.8 ablations, 37/37 lifecycle, and all 4 official public benchmarks live on Gemini with zero quota errors.
