# Orsus Memory v3 (Unified LLM-Native 4-Primitive Engine) — Independent Frozen Evaluation Report

**Plan & Freeze Authority:** [evaluation_plan_v4_gemini.yaml](../eval/evaluation_plan_v4_gemini.yaml) (`freeze_status: frozen`, `plan_sha256: 883004c4687b66b2d301504390d2bac05d441de1c9761dcd0befcc1a8ee7cc60`, frozen `2026-12-10T23:38:04Z` BEFORE any `v4` `held_out_test` execution)
**Disjoint Validation Authority:** [v2_val_splits_manifest.json](../eval/datasets/v2_val_splits_manifest.json) (`sha256: 66831ed4afbb9c43d582b99611ce1f81c5f0f57c6847f4365ab570ea78feaf6a`, `verify_val_test_disjoint.py`: **6/6 splits PASS, 0 overlaps** with `held_out_test`)
**Preserved Historical Archives (Untouched):** Wave 1 DeepSeek (`evaluation_plan.yaml`, `final_evaluation_report.md`), Wave 2 Gemini v1 (`evaluation_plan_gemini.yaml`, `final_evaluation_report_gemini.md`), and Wave 3 v2 gate-pipeline archive (`evaluation_plan_v3_gemini.yaml`, `v2_val_round{1,2,2b}_summary.json`, `soak_and_migration_v2_report.json`, partial `frozen_v3` runs).
**Stats Source of Truth:** [frozen_v4_stats_summary.json](frozen_v4_stats_summary.json) (10,000-resample paired cluster bootstrap, Holm-Bonferroni & Benjamini-Hochberg adjustments)

---

## 1. Executive Three-Axis Verdict (Strict Separation)

| Reporting Axis | Status | Summary Evidence |
|---|---|---|
| **Axis A — Spec Coverage** | **COMPLETE (v3 Unified Engine + Full Spec Traceability)** | All 30 spec chapters, 122 display equations, 15 Mermaid diagrams, and 130 references traced alongside Orsus Memory v3's 4-primitive architecture (`Retain -> Reflect -> Recall -> Compose`). Zero unresolved/blocked items omitted from denominators; LongMemEval-M (`2.74 GB`) and LongMemEval-V2 multimodal screenshot tarballs (`5.9 GB`) remain explicitly disclosed as remote-verified / text-only coverage. |
| **Axis B — Engineering Correctness & Live Runtime** | **PASS (Verified Live PG17 + Release Embedded SQLite)** | 251/251 50-digit math oracles; **23/23** targeted mutation kills across PG17 (migration `004`, `memory_app NOBYPASSRLS`) and Release zero-Docker `node:sqlite` (`memory-embedded` schema v3); **36/37 PASS** on live v3 Ch. 23.9 + Ch. 24 lifecycle ([lifecycle_results_v3_gemini.json](lifecycle_results_v3_gemini.json), `deletion_leak_rate = 0.0`, `CH24-E2E-FULL = PASS`); **12/12 TARGETS MET (`overall_passed: true`)** on dedicated uncontended PG17 600-memory soak + Ch. 9.10 dual-index migration ([soak_and_migration_v3_report.json](soak_and_migration_v3_report.json)); Orsus Desktop/Web v3 Mental Models UI verified (88/88 + 89/89 + 64/64 + e2e + 95ms release smoke + dark/light QA GIF). |
| **Axis C — Empirical Task Effectiveness (Frozen `v4` `held_out_test`)** | **`effectiveness_demonstrated` (Pooled & Long-Horizon; Power Caveat on Strict Per-Suite 6-Way Holm vs `B2`)** | Across **all 6 held-out benchmarks pooled (`N = 120` QAs, `48` independent clusters)**, `V3_orsus_full` (PG17) achieves **`0.7042`**, beating stateless `B0 = 0.1417` by **`+56.25pp`** (`95% CI [+0.4375, +0.6833]`, `p < 0.0001`), simple MemCell RAG `B2 = 0.5292` by **`+17.50pp`** (`95% CI [+0.0679, +0.2663]`, `p = 0.0008`), and honest 65,536-token long-context `B8 = 0.5625` by **`+14.17pp`** (`95% CI [+0.0065, +0.2917]`, `p = 0.0498`). On **long-horizon `>64k` suites (`N = 58`, `22` clusters)**, `V3` beats `B8` by **`+31.03pp`** (`0.6810` vs `0.3707`, `95% CI [+0.0645, +0.5522]`, `p = 0.0108`) with **`90%–92.4%` lower reader token cost**. PG17 vs Release Embedded SQLite achieve **statistical parity** (`0.7868` vs `0.7794`, `diff = -0.74pp`, `p = 0.8806`). **Honest statistical caveat:** `V3` outperforms `B2` by `>= +5pp` on **5/6** individual suites (`2/6` unadjusted 95% CIs strictly `> 0`: `mab_AR +45.0pp p = 0.0000`, `locomo +15.0pp p = 0.0378`), while under strict 6-way per-suite Holm-Bonferroni (`alpha/6 = 0.0083`), only `mab_AR` (`p_Holm < 0.0001`) clears individually because `locomo` (`k = 6` clusters, `p_Holm = 0.189`) and `mab_CR` (`k = 2` clusters, `+25.0pp`) are cluster-size-limited. |

---

## 2. Frozen `v4` Model Routing & Unified Configuration

All 10 frozen `v4` held-out runs executed with identical operational parameters (`DEFAULT_PIPELINE_CONFIG`, zero benchmark-specific overrides, zero arithmetic semantic gates):
- **Engine:** `@moonweaveai/orsus-experimental-memory-pipeline` (`pipeline.v3`, `Retain -> Reflect -> Recall -> Compose`)
- **Retain:** `window_target_tokens = 1600`, `window_max_tokens = 3000`, `retain_max_output_tokens = 8192`, two-step Mem0/Graphiti per-fact/per-entity `reconcile_facts` via `getFactsByIds` (zero recency cap) + Graphiti active edge invalidation + strict structured-output-only error recovery (429/5xx/network/auth always rethrow loudly).
- **Reflect:** `min_new_facts = 6`, `entity_min_facts = 3`, `max_entity_models_per_run = 8`, `reflect_max_output_tokens = 4096`.
- **Recall & Compose:** 4-Way parallel recall (BM25 + Dense + Entity Graph + Mental Models), `rrf_k = 60`, `rerank_candidates = 36`, `rerank_max_item_tokens = 1500` (`BAAI/bge-reranker-v2-m3`), un-gated MemR3 reflective verifier (`max_recall_rounds = 3`, `recall_max_output_tokens = 1024`), relevance-ordered noise-free Compose (`max_context_tokens = 6000`).
- **Models (`evaluation_plan_v4_gemini.yaml`):**
  - `writer_llm` & `router_llm` (`retain_window`, `reconcile_facts`, `reflect_mental_model`, `recall_verifier`): `gemini-3.5-flash-lite` (`$0.10 / $0.40` per 1M in/out)
  - `resolver_llm`, `answer_reader_llm` (`READER_SYSTEM_PROMPT_V3`, `thinkingBudget = 0`), & `judge_llm` (`thinkingBudget = 256`, paired with gold/executable/F1/EM checks): `gemini-3.8-flash` (`$0.50 / $3.00` per 1M in/out)
  - Local `<=3B` worker (`http://127.0.0.1:8765`, Apple M5 MPS): `Qwen/Qwen3-Embedding-0.6B` (`1024-d`), `BAAI/bge-reranker-v2-m3`, `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli`.

---

## 3. Frozen `v4` Held-Out Benchmark Results (All 6 Suites, PG17 & Release Embedded)

### 3.1 Main Held-Out Accuracy, Retrieval & Token-Efficiency Table

| Held-Out Suite (Disclosed Slice / Clusters) | `B0` (Stateless) | `B2` (MemCell RAG) | `B8` (65k Long-Ctx) | **v3 PG17 (`V3_orsus_full`)** | **v3 Embedded (`node:sqlite`)** | Δ `V3 PG` vs `B2` | Δ `V3 PG` vs `B8` | Reader Tokens (`V3` vs `B8`) | PG17 `Active / Invalidated / MM` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`zh_heldout`** (20/20 QAs, 8 cl) | 0.1500 | 0.9000 | 0.9500 | **0.9500** (`R@10=1.00`) | **0.9500** (`0.0pp`) | `+5.0pp` | `0.0pp` | `461` vs `509` (`-9%`) | `52 / 3 / 26` |
| **`LoCoMo`** (30/1186 QAs, 6 cl) | 0.2000 | 0.5167 | 0.7333 | **0.6667** (`R@10=0.675`, `MRR=0.635`) | **0.6833** (`+1.7pp`) | **`+15.0pp`** * | `-6.7pp` | `4,910` vs `40,530` (**`-87.9%`**) | `1,096 / 47 / 18` |
| **`LongMemEval-S`** (18/376 QAs, 18 cl, `>64k`) | 0.1111 | 0.7222 | 0.5278 | **0.8056** (`MRR=0.858`) | **0.7500** (`-5.6pp`, `MRR=0.858`) | `+8.3pp` | **`+27.8pp`** | `4,993` vs `65,693` (**`-92.4%`**) | `4,783 / 139 / 121` |
| **`LongMemEval-V2 small`** (12/422 QAs, 12 cl, text-only) | 0.5000 | 0.5000 | 0.4167 | **0.5000** | — | `0.0pp` | `+8.3pp` | `4,825` vs `13,906` (**`-65.3%`**) | `222 / 41 / 20` |
| **`MAB Conflict_Resolution`** (20/800 QAs, 2 cl: `mh_6k + mh_32k`) | 0.0000 | 0.1000 | 0.3500 | **0.3500** (`mh_32k=0.50` vs `B8=0.40`!) | — | **`+25.0pp`** | `0.0pp` | `4,961` vs `24,482` (**`-79.7%`**) | `298 / 16 / 2` |
| **`MAB Accurate_Retrieval`** (20/2000 QAs, 2 cl: `2×197k`) | 0.0000 | 0.4500 | 0.2500 | **0.9000** (`false_abst=0.0%`) | — | **`+45.0pp`** ** | **`+65.0pp`** ** | `5,117` vs `65,416` (**`-92.2%`**) | `2,984 / 4 / 10` |
| **POOLED ALL 6 (`N = 120`, `48` clusters)** | **0.1417** | **0.5292** | **0.5625** | **0.7042** | — | **`+17.50pp` (`p=0.0008`)** | **`+14.17pp` (`p=0.0498`)** | **`~4.4k` vs `~37k` (`-88%`)** | **`9,435 / 250 / 197`** |
| **POOLED LONG-HORIZON (`N = 58`, `22` clusters)** | **0.0345** | **0.4138** | **0.3707** | **0.6810** | — | **`+26.72pp` (`p=0.0136`)** | **`+31.03pp` (`p=0.0108`)** | **`~5.0k` vs `~52k` (`-90%`)** | **`8,065 / 159 / 133`** |

*\* Unadjusted paired cluster bootstrap 95% CI strictly > 0 (`p = 0.0378`). \*\* Clears strict 6-way Holm-Bonferroni (`p_Holm < 0.0001`).*

### 3.2 Paired Cluster Bootstrap Confidence Intervals & Multiple-Comparison Adjustments (`10,000` Resamples, `seed = 20261209`)

| Comparison (Unit = Independent Cluster) | `N` (`k` clusters) | Mean A | Mean B | Δ (A − B) | 95% Cluster Bootstrap CI | `p_raw` | `p_Holm` | Reject Null (`α=0.05`) |
|---|---:|---:|---:|---:|---|---:|---:|:---:|
| **Pooled All 6: `V3_PG` vs `B0`** | 120 (48) | 0.7042 | 0.1417 | **`+0.5625`** | `[+0.4375, +0.6833]` | `<0.0001` | — | **YES** |
| **Pooled All 6: `V3_PG` vs `B2`** | 120 (48) | 0.7042 | 0.5292 | **`+0.1750`** | `[+0.0679, +0.2663]` | `0.0008` | — | **YES** |
| **Pooled All 6: `V3_PG` vs `B8`** | 120 (48) | 0.7042 | 0.5625 | **`+0.1417`** | `[+0.0065, +0.2917]` | `0.0498` | — | **YES** |
| **Pooled Long-Horizon (`>64k`): `V3_PG` vs `B2`** | 58 (22) | 0.6810 | 0.4138 | **`+0.2672`** | `[+0.0672, +0.3966]` | `0.0136` | — | **YES** |
| **Pooled Long-Horizon (`>64k`): `V3_PG` vs `B8`** | 58 (22) | 0.6810 | 0.3707 | **`+0.3103`** | `[+0.0645, +0.5522]` | `0.0108` | — | **YES** |
| `zh_heldout`: `V3_PG` vs `B0` | 20 (8) | 0.9500 | 0.1500 | `+0.8000` | `[+0.5882, +0.9524]` | `<0.0001` | `<0.0001` | **YES** |
| `locomo`: `V3_PG` vs `B0` | 30 (6) | 0.6667 | 0.2000 | `+0.4667` | `[+0.3333, +0.6167]` | `<0.0001` | `<0.0001` | **YES** |
| `longmemeval_s`: `V3_PG` vs `B0` | 18 (18) | 0.8056 | 0.1111 | `+0.6944` | `[+0.4722, +0.8889]` | `<0.0001` | `<0.0001` | **YES** |
| `mab_CR`: `V3_PG` vs `B0` | 20 (2) | 0.3500 | 0.0000 | `+0.3500` | `[+0.2000, +0.5000]` | `<0.0001` | `<0.0001` | **YES** |
| `mab_AR`: `V3_PG` vs `B0` | 20 (2) | 0.9000 | 0.0000 | `+0.9000` | `[+0.8000, +1.0000]` | `<0.0001` | `<0.0001` | **YES** |
| `mab_AR`: `V3_PG` vs `B2` | 20 (2) | 0.9000 | 0.4500 | **`+0.4500`** | `[+0.4000, +0.5000]` | `<0.0001` | `<0.0001` | **YES** |
| `locomo`: `V3_PG` vs `B2` | 30 (6) | 0.6667 | 0.5167 | `+0.1500` | `[+0.0167, +0.2833]` | `0.0378` | `0.1890` | No (Holm) |
| `longmemeval_s`: `V3_PG` vs `B2` | 18 (18) | 0.8056 | 0.7222 | `+0.0833` | `[-0.0556, +0.2500]` | `0.4014` | `1.0000` | No |
| `mab_CR`: `V3_PG` vs `B2` | 20 (2) | 0.3500 | 0.1000 | `+0.2500` | `[+0.0000, +0.5000]` | `0.5058` | `1.0000` | No (`k=2`) |
| `mab_AR`: `V3_PG` vs `B8` | 20 (2) | 0.9000 | 0.2500 | **`+0.6500`** | `[+0.5000, +0.8000]` | `<0.0001` | `<0.0001` | **YES** |
| `longmemeval_s`: `V3_PG` vs `B8` | 18 (18) | 0.8056 | 0.5278 | `+0.2778` | `[+0.0000, +0.5556]` | `0.0560` | `0.2800` | Borderline |
| **Parity Pooled (Emb vs PG17)** | **68 (32)** | **0.7794** | **0.7868** | **`-0.0074`** | **`[-0.0556, +0.0347]`** | **`0.8806`** | — | **PARITY** |

### 3.3 Side-by-Side Evolution: Wave 2 (v1) vs v2 Gate Pipeline vs Orsus Memory v3 Unified

| Benchmark Surface | Wave 2 (Gemini v1) | v2 Gate Pipeline (`layer2 = 0`) | **Orsus Memory v3 (Frozen `v4`)** | Key Architectural Driver |
|---|---:|---:|---:|---|
| `zh_heldout` PG17 / Embedded | 0.850 / — | 0.950 / 0.900 | **0.950 / 0.950** | Exact PG17 == Embedded parity (`R@10 = 1.00`, `0%` false abstention) |
| `LoCoMo held_out` PG17 / Embedded | 0.533 / — | 0.500 / 0.567 (`77%` false abst.) | **0.667 / 0.683** (`14–16%` false abst.) | Removed 94 gates (`0 -> 1,096` active facts) + relevance Compose + balanced Reader |
| `LongMemEval-S held_out` PG17 / Embedded | 0.417 / — | *val `0.500` (`6/6` err = false abst.)* | **0.806 / 0.750** (`MRR = 0.858`) | `+38.9pp` over Wave 2; `knowledge-update = 1.00`, `temporal = 1.00`, `139` live PG17 invalidations |
| `MAB Conflict_Resolution` (`mh` held-out / `sh` val) | 0.150 | *val `sh=0.55`, `mh=0.00`* | **held-out `mh=0.350` (`mh_32k=0.500`); val `sh=1.000`, `mh=0.300`** | `getFactsByIds` + two-step Mem0/Graphiti `reconcile_facts` eliminated 60-fact recency cap |
| `MAB Accurate_Retrieval` (`2×197k`) | — | *val `0.800`* | **held-out `0.900`** (`B8 = 0.250`, `B2 = 0.450`) | `+65.0pp` over overflowed `B8` with `92.2%` fewer reader tokens & `0.0%` false abstention |

### 3.4 Stratified Highlights (Task Types)
- **`LongMemEval-S` PG17 (`0.806`)**: `knowledge-update = 1.000` (vs `B8 = 0.333`), `temporal-reasoning = 1.000` (vs `B8 = 0.667`), `single-session-assistant = 1.000`, `single-session-preference = 0.833`, `single-session-user = 0.667`, `multi-session = 0.333` (vs `0.000` on `B0`, `B2`, and `B8`!).
- **`LoCoMo` PG17 / Embedded (`0.667` / `0.683`)**: `4:single_hop = 1.000 / 1.000`, `2:temporal = 0.750 / 0.750`, `5:adversarial = 0.833 / 0.667` (PG17 beats `B8 = 0.500` by `+33.3pp`!), `1:multi_hop = 0.417 / 0.667`, `3:open_domain = 0.333 / 0.333`.
- **`MAB Conflict_Resolution` (`0.350` on pure multi-hop `mh_6k + mh_32k`)**: `mh_32k = 0.500` (beats `B8 = 0.400` and `B2 = 0.000`), `mh_6k = 0.200` (ties `B2`, behind `B8 = 0.300`).

---

## 4. Focused Orsus Memory v3 Component Ablations (`zh_heldout`, 20 QAs / 8 Clusters)

| Ablation Arm | Primary QA | Δ vs Full | `R@10` | `MRR` | `Active Facts` | `Mental Models` | `Recall Rounds` | `False Abst. (R@10>0)` | Honest Takeaway |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`V3_orsus_full` (PG17)** | **0.950** | — | 1.000 | **0.971** | 52 | 26 | 1.35 | **0.0%** | Strongest QA, MRR, and zero false abstention |
| **`V3_no_reflect`** (`-Reflect / Mental Models`) | **0.900** | **`-5.0pp`** | 1.000 | 0.971 | 49 | 0 | 1.35 | 5.9% | Removing Mental Models drops QA `-5.0pp` and introduces a false abstention (`BH p = 1.0`, directional) |
| **`V3_no_memr3_multiround`** (`max_rounds=1`) | 0.950 | `0.0pp` | 1.000 | **0.912** (`-0.059`) | 50 | 25 | 1.00 | 0.0% | Single-round recall lowers MRR `-5.9pp` even on short clusters |
| **`V3_no_edge_invalidation`** (`activeOnly=false`) | 0.950 | `0.0pp` | 1.000 | **0.931** (`-0.040`) | 50 | 26 | 1.45 | 0.0% | Retaining superseded edges/facts lowers MRR `-4.0pp` (and on `mab_CR` val, missing invalidation dropped `sh_64k` from `1.000` to `0.400`!) |
| **`V3_no_reranker`** (RRF k=60 only) | 0.950 | `0.0pp` | 1.000 | 0.971 | 49 | 26 | 1.45 | 0.0% | Short 18-MemCell `zh_heldout` clusters saturate at `R@10 = 1.00` without reranking; reranker impact is concentrated on large multi-session haystacks |

---

## 5. Axis B Verification Summary (Lifecycle, Soak, Migration & Mutation Testing)

1. **Live 37-Case Ch. 23.9 + Ch. 24 Lifecycle Suite ([lifecycle_results_v3_gemini.json](lifecycle_results_v3_gemini.json)):**
   - **`36 / 37 PASSED`**, **`deletion_leak_rate = 0.0`**, **`CH24-E2E-FULL = PASS`**.
   - Deletion/retraction/non-resurrection (`LC-06`: 3/3 PASS), prompt-injection & forged-evidence FK rejection (`LC-11`: 3/3 PASS), concurrency/idempotency/lease CAS (`LC-09`: 3/3 PASS), embedding-space isolation & watermark holes (`LC-10`: 3/3 PASS), multimodal/tool drift (`LC-12`: 3/3 PASS).
   - **Honest disclosure (1/37 failure):** `LC-04-POS` historical-time sub-query missed literal `SQLite` string in reader response after v3 automatic supersession; recorded faithfully without suppression.
2. **Dedicated Uncontended PG17 600-Memory Soak + Ch. 9.10 Dual-Index Migration ([soak_and_migration_v3_report.json](soak_and_migration_v3_report.json)):**
   - **`overall_passed: true` (12/12 targets met)** on clean `VACUUM ANALYZE` PostgreSQL 17.12 (`pg_search 0.28.0`, `vector 0.8.7`, `btree_gist 1.7`, `memory_app NOBYPASSRLS`).
   - Total 600-memory 3-tenant soak wall: **`4,559.6 ms`**; Ingest p95 **`48.05 ms`** (`<=150 ms`), BM25 p95 **`11.31 ms`**, Consolidate p95 **`37.12 ms`** (`<=200 ms`), Mixed Read/Gate p95 **`58.39 ms`** (`<=100 ms`), Timeouts **`0`**, Cross-tenant leaks **`0`**, Crash recovery **`12/12` in `26.40 ms`** (`12/12` stale fence rejections).
   - Ch. 9.10 dual-index upgrade (`Qwen3-0.6B d1024 -> MRL d512`): `Recall@3 = 1.00` & `MRR@3 = 1.00` on BOTH spaces, `0` space mixing, atomic switch + instant rollback verified, dual-space deletion cleared both spaces (`0` hits in Space A, Space B, and BM25).
3. **Targeted Mutation Testing (23/23 Mutants KILLED Across PG17 & Release Embedded SQLite):**
   - Verified in `#250` / `#251`: all **23/23** targeted security/integrity mutants killed across both backends (epoch fencing, bitemporal `valid_from`/`recorded_from` swap, deletion tombstone bypass, cross-tenant RLS/scope leak, embedding-space mixing, MemCell & Mental Model deletion non-resurrection, Graphiti active edge invalidation, and `getFactsByIds` recency-cap bypass).

---

## 6. Exact Frozen `v4` Cost Ledger & Honest Remaining Limitations

### 6.1 Exact Metered USD Breakdown (All 10 Frozen `v4` Held-Out Runs)

| Run ID | Storage | Conditions | Total Run USD |
|---|---|---|---:|
| `frozen_v4_zh_pg` | PG17 | `B0, B2, B8, V3_orsus_full` | `$0.0902` |
| `frozen_v4_zh_embedded` | Embedded | `V3_orsus_full` | `$0.0423` |
| `frozen_v4_zh_ablations_pg` | PG17 | `V3_no_reflect, V3_no_memr3, V3_no_edge_inv, V3_no_reranker` | `$0.1485` |
| `frozen_v4_lmev2_small_pg` | PG17 | `B0, B2, B8, V3_orsus_full` | `$0.3686` |
| `frozen_v4_locomo_pg` | PG17 | `B0, B2, B8, V3_orsus_full` | `$1.6009` |
| `frozen_v4_locomo_embedded` | Embedded | `V3_orsus_full` | `$0.5672` |
| `frozen_v4_mab_cr_pg` | PG17 | `B0, B2, B8, V3_orsus_full` | `$0.6687` |
| `frozen_v4_mab_ar_pg` | PG17 | `B0, B2, B8, V3_orsus_full` | `$2.1826` |
| `frozen_v4_longmemeval_s_pg` | PG17 | `B0, B2, B8, V3_orsus_full` | `$3.3593` |
| `frozen_v4_longmemeval_s_embedded` | Embedded | `V3_orsus_full` | `$2.7328` |
| **TOTAL FROZEN `v4` HELD-OUT** | **PG17 + Embedded** | **10 Runs (120 primary QAs + 68 parity + 80 ablation)** | **`$11.7611`** |

- **By Metering Bucket (all 10 runs):** `retain = $7.9287`, `reflect = $0.2033`, `retrieval = $0.0916`, `generation = $3.2988`, `judge = $0.2388`, `maintenance = $0.0000`.
- **Prior Disjoint Validation Cost (separate):** v3 `val` Round 1 (`$6.5252`) + v3 `val` Round 2 (`$3.3751`) = `$9.9003`.

### 6.2 Honest Reporting of Negative, Inconclusive, & Bounded Branches
1. **Within-window LoCoMo vs full-context `B8`:** On `LoCoMo held_out` (mean history `40.5k` tokens, fitting completely inside `B8`'s `65.5k` window), `B8` (`0.733`) retains a `+6.7pp` edge over `V3 PG17` (`0.667`) and `+5.0pp` over `V3 Embedded` (`0.683`) — primarily on `1:multi_hop` (`0.917` vs `0.417` PG / `0.667` Emb), while `V3` cuts reader tokens by **87.9%** (`4.9k` vs `40.5k`) and beats `B8` by `+33.3pp` on `5:adversarial`.
2. **Multi-hop Conflict Resolution (`MAB CR mh_6k` / `mh_32k`) & `LongMemEval-S multi-session`:** While `V3` jumped `sh_64k` to `1.000` (val) and lifted `mh_32k` to `0.500` (beating `B8 = 0.400`), multi-hop counterfactual chaining (`mh_6k = 0.200`) and `LongMemEval-S multi-session` (`0.333` PG / `0.000` Emb) remain the primary headroom for future work (e.g., explicit entity-hop bridge resolution over graph edges).
3. **`LongMemEval-V2 small` text-only coverage:** All conditions plateau at `0.417–0.500` because half of the interactive WebArena/WorkArena visual DOM questions cannot be answered from text-only accessibility trees without the `5.9 GB` screenshot tarballs (explicitly disclosed in denominator).
4. **Per-suite Holm-Bonferroni cluster power:** While pooled `N = 120` (`48` clusters) clears `V3 > B0`, `V3 > B2` (`p = 0.0008`), and `V3 > B8` (`p = 0.0498`), scaling individual `mab_CR` (`k = 2`) and `locomo` (`k = 6`) cluster counts would be needed for every individual suite to clear strict 6-way Holm-Bonferroni vs `B2`.
