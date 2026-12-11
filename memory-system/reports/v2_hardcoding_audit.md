# Orsus Agent Memory v2 — Hardcoding & Assertion-Style Code Audit

- **Audit Date**: `2026-12-10`
- **Auditor**: `spec-ledger` (read-only across worker packages)
- **Worktree / Branch**: `.worktrees/s2-integration` (`s2/integration`)
- **Rule Authority**: Coordinator directive `#102` (zero hardcoding, zero language-keyword regex decision logic, explicit `resolve(config): Spec` defaults, no non-const `as` casts / non-null `!` / `[0]`-assumptions / benchmark strings in new code) and `AGENTS.md`.
- **Mechanical Gate**: `memory-system/scripts/check_no_hardcoding.py` + `memory-system/scripts/no_hardcoding_allowlist.json` (wired into `node memory-system/scripts/memory-ctl.mjs check-coverage --mode=full`).

---

## Summary by Package & Owner

| Package (`src/`) | Owner | Language Regex / Keyword Logic | Non-Const `as` Casts | Non-Null `!` | `[0]` Assumptions | Inline `??` / Magic Defaults | Benchmark Strings |
|---|---|---:|---:|---:|---:|---:|---:|
| `memory-pipeline` (excl. `pg-storage.ts`) | `@pipeline-api-2` | **36** (`P0`) | **27** (`P1`) | 0 | **6** (`P1`) | **12+** (`P2`) | **1** (`P1`) |
| `memory-pipeline/src/adapters/pg-storage.ts` | `@pg-infra` | 0 | **15** (`P1`) | 0 | **1** (`P1`) | **6** (`P2`) | 0 |
| `memory-embedded` | `@pg-infra` | **4** (`P0`) | **97** (`P1`) | 0 | 0 | **1** (`P2`) | 0 |
| `memory-pg` | `@pg-infra` | 0 | **3** (`P1`) | 0 | 0 (guarded) | **3** (`P2`) | 0 |
| `memory-models` | `@model-runtime` | 0 | **6** (`P1`) | 0 | 0 (guarded) | **11** (`P2`) | 0 |
| `memory-math` | `@math-kernel` | 0 | 0 | 0 | 0 | **16** (`P2`) | 0 |
| `memory` | `@desktop-ui` | 0 | 0 | 0 | 0 | **3** (`P2`) | 0 |
| `client-ui-knowledge` (memory parts) | `@desktop-ui` | **11** (`P0`) | **17** (`P1`) | 0 | 0 | 0 (UI display) | 0 |
| `memory-system/eval/runner` | `@eval-verifier` | 0 | — | — | — | **2** (`P2`) | loader dispatch only |

> Note: `packages/experimental/memory-pipeline/src/prompts.ts` was audited in full (lines 1–239) and contains **zero** baked entity names, answers, or benchmark-specific examples. `memory-models/src/validator.ts:78-91` is the verbatim spec Ch. 9.5.1 Chinese system prompt (no baked examples). `memory-models/src/doctor.ts:144-590` contains bilingual zh/en diagnostic self-test probes (not runtime decision logic; recommended to move to a data fixture).

---

## 1. `@pipeline-api-2` (`packages/experimental/memory-pipeline/src/**` except `adapters/pg-storage.ts`)

### P0 — Language Keyword Lists & Regex Decision Logic (MUST Replace in v2)
1. **`src/stages/stage1-ingest.ts:39-42, 138, 171-172`**:
   - `L39` `EXPLICIT_REMEMBER_RE = /(?:请记住|记住这一点|以后统一|从今天开始|remember\s+this|always\s+remember|don't\s+forget)/iu`
   - `L40` `EXPLICIT_CORRECT_RE = /(?:纠正|更正|不对|其实不是|实际上是|actually,?\s+|correction:|that's\s+wrong|instead\s+of)/iu`
   - `L41` `QUOTE_MARKERS_RE = /^(?:>|“|「|quoted\s+from|引文[:：]|转发[:：])/iu`
   - `L42` `CONSTRAINT_MARKERS_RE = /(?:必须|严禁|禁止|不得|约束|规则|要求|must\s+not|must\s+|never\s+|constraint:|rule:)/iu`
   - `L138` goal detection regex `/(?:目标|goal[:：]|任务[:：]|we need to|let's)/iu`
   - `L171-172` error-state regex `/(?:error|failed|exception|exit code [1-9]|超时|失败)/iu`
   - **Remediation**: Derive salience/write decisions from `WritePolicy` (`MATH-009` novelty, BOCPD surprise, structural schema fields like `speaker_role`/`tool_status`/`exit_code`, and optional `ctx.llm` structured classification).
2. **`src/stages/stage2-segment.ts:212`**:
   - `if (/(?:纠正|更正|correction:|actually,?\s+|不对)/iu.test(joined)) return 'correction'`
   - **Remediation**: Derive episode class from BOCPD/structural signals or `ctx.llm` structured segmenter output.
3. **`src/stages/stage3-encode.ts:148, 152-154, 159`**:
   - `L148` user confirmation regex `/(?:确认|同意|已通过|verified|confirmed|approved)/iu`
   - `L152-154` failure/pass regexes `/(?:failed|error|...|失败)/iu` and `/(?:connection\s+verified|health\s+check\s+passed|连接验证通过|验证通过|test.*passed)/iu`
   - `L159` plan/suggestion regex `/(?:建议|计划|打算|准备|propose|plan\s+to|suggest|draft|尚未运行)/iu`
   - **Remediation**: Derive execution status from structured tool observation metadata (`exit_code`, `outcome_status`, `speaker_role`) and `ctx.llm` structured summarizer.
4. **`src/stages/stage4-consolidate.ts:220, 528, 544`**:
   - `L220`, `L528`: polarity keyword regex `/(?:not|never|禁止|不要|不得|不是|不再)/iu`
   - `L544`: mandatory constraint regex `/(?:必须|严禁|禁止|must\s+not|mandatory)/iu`
   - **Remediation**: Require explicit structured `polarity` and `epistemic_kind` fields from the calibrator schema (defaulting structurally to `'positive'` / `'reported_fact'` when no LLM is configured).
5. **`src/stages/stage5-retrieve.ts:65-73, 91-94, 209, 213, 229`**:
   - `L65-73`: hardcoded zh/en intent classification regexes (`exact_quote`, `historical`, `procedural`, `preference`, `multi_hop`).
   - `L91-94`: hardcoded zh/en slot extraction regexes (`historical_state`, `decision_reason`, `current_state`, `raw_verbatim_source`).
   - `L209`: rationale regex `/(?:因为|原因|为了|由于|because|for\s+|reason|rationale|并发|事务|test|latency|cost)/iu`.
   - `L213`: **Benchmark/worked-example leakage!** `/(?:sqlite|之前|以前|formerly|previous)/iu` literally hardcodes `sqlite` from the Ch. 24 worked example!
   - `L229`: hardcoded Chinese stopword array (`'请问', '什么', '哪里', ...`).
   - **Remediation**: Replace with MemR3 `ctx.llm` structured query-plan decomposition + language-agnostic structural fallback (IDF/token statistics, date anchors, entity overlap, bitemporal history check).
6. **`src/stages/stage6-context.ts:551-555`**:
   - `L551-552` negation regex `/(?:not|never|禁止|不是|尚未)/iu`
   - `L554-555` completion/plan regexes `/(?:已完成|已迁移|already\s+migrated|completed|succeeded)/iu`, `/(?:计划|尚未|planned|not\s+yet)/iu`
   - **Remediation**: Use NLI verifier / structured `epistemic_kind` + `polarity` metadata instead of surface keyword matching.
7. **`src/adapters/orsus-ctx-llm.ts:133-135`**:
   - `L133-134` model-name heuristic regexes `FAST_MODEL_RE` / `HEAVY_MODEL_RE`
   - `L135` `NEGATION_RE = /\b(?:not|never|no|none|without|cannot|can't|won't|disabled|false)\b|禁止|不是|没有|未|尚未|取消/iu` (used for offline NLI heuristic!)
   - **Remediation**: Use explicit model capability metadata/config overrides for role routing; return explicit `'neutral' / unavailable` NLI status when no real NLI worker/model is configured rather than keyword negation guessing.
8. **`src/utils.ts:367, 371, 376`**:
   - `L367` hardcoded unit suffix list; `L371` Chinese-only date regex `\d{1,2}月\d{1,2}日`; `L376` hardcoded Chinese negation list `'不|没|没有|未|非|禁止|严禁|不得|不要|不可|不再|尚未'`.
   - **Remediation**: Use language-agnostic ISO/numeric token extraction or maintained multilingual date library; remove keyword negation list.

### P1 — Benchmark Strings, `[0]` Assumptions & Non-Const `as` Casts
- **Benchmark string**: `src/cli.ts:279` hardcodes `['--suite', 'zh_heldout']` as default eval suite -> require explicit `--suite` or read from eval manifest config.
- **`[0]`-assumptions**: `src/cordis-bridge.ts:612, 982, 1560, 1673, 1806, 1929` (`const primaryNs = namespaces[0] ?? ...`) -> pass full authorized namespace set or explicitly select target write scope from request rather than assuming `namespaces[0]`.
- **Non-const `as` casts (27)**:
  - `src/adapters/orsus-ctx-llm.ts:138, 143, 425` (especially `L425`: `JSON.parse(...) as T` without schema validation!).
  - `src/api/server.ts:155, 198, 210-212, 227, 279, 298, 305, 697, 795` (wire-boundary request body fields cast directly to domain union types without typed parser guards!).
  - `src/cli.ts:102, 120`, `src/cordis-bridge.ts:509, 2242, 2455`, `src/live-server.ts:113`, `src/stages/stage4-consolidate.ts:127`, `src/stages/stage5-retrieve.ts:615, 625, 629, 640, 656` (use typed empty constant `const EMPTY_HITS: readonly StorageSearchHit[] = []`), `src/utils.ts:39`.

### P2 — Inline Magic `??` Defaults Outside `resolvePipelineConfig`
- `src/stages/stage6-context.ts:331` (`mmr_lambda ?? 0.7`), `src/pipeline.ts:496-497` (`max_hops ?? 2` clamped `4`, `max_nodes ?? 50` clamped `200`), `src/adapters/model-gateway.ts:124` & `src/adapters/orsus-ctx-llm.ts:414` (`max_output_tokens ?? 1024`), `src/api/server.ts:516` (`maxCachedQueries ?? 256`), `src/telemetry.ts:98` (`maxRetained ?? 2000`), `src/cordis-bridge.ts:571, 644, 1598, 2003, 2306`.

---

## 2. `@pg-infra` (`memory-embedded`, `memory-pg`, `memory-pipeline/src/adapters/pg-storage.ts`)

### P0 — Duplicated Language Keyword / Assignment-Tail Regex
- **`packages/experimental/memory-embedded/src/legacy-migration.ts:72, 83, 94, 109, 122`**:
  - Hardcoded zh/en entity-prefix & assignment-tail regexes (`Task|Project|...|任务|项目|...`, `指派给|负责人为?|分配给|...`).
  - **Remediation**: Replace with general structured UUID / `orsus://` URI / opaque identifier sanitization (language-agnostic, matching `#111`).

### P1 — Non-Const `as` Casts & `[0]` Fallback
- **`packages/experimental/memory-embedded/src/storage.ts`** (92 casts: `.get(...) as Record<string, unknown> | undefined`, `.all(...) as Record<string, unknown>[]`, `JSON.parse(raw) as T` at `L151`, enum casts at `L474-513`):
  - **Remediation**: Add two tiny runtime boundary helpers (`asRow(raw: unknown): Record<string, unknown> | undefined`, `asRows(raw: unknown): Record<string, unknown>[]`, plus enum validator helpers) — eliminates ~92 casts cleanly!
- **`packages/experimental/memory-embedded/src/legacy-migration.ts:215, 260, 263, 339`** and **`src/lexical.ts:43`** (5 casts).
- **`packages/experimental/memory-pg/src/connection.ts:74`**, **`src/hashing.ts:24`**, **`src/repos/feedback.ts:343`** (3 casts).
- **`packages/experimental/memory-pipeline/src/adapters/pg-storage.ts:162, 179-180, 371-373, 423, 432, 695, 704, 1028, 1058, 1328, 1488, 1830`** (15 casts on DB row mapping) + **`L1405`** (`const fallbackScope = input.namespaces[0] ?? 'project:default'` — fail with structured error or require explicit candidate scope instead of falling back to `'project:default'`).

### P2 — Inline Magic `??` Defaults (Including Cross-Backend Drift!)
- **Inconsistency caught**: `memory-embedded/src/storage.ts:2802` uses `input.learningRate ?? 0.25` while `memory-pg/src/repos/feedback.ts:297` uses `item.learningRate ?? 0.2`! Both MUST take the resolved Config value from `resolve(config): Spec` with zero silent default drift!
- Other inline defaults: `memory-pg/src/connection.ts:129` (`maxPoolSize ?? 20`), `memory-pg/src/repos/jobs.ts:106` (`priority ?? 100`), `pg-storage.ts:777` (`limit ?? 500`), `pg-storage.ts:869, 894, 902, 918` (`expectedRevision ?? 1`).

---

## 3. `@model-runtime` (`packages/experimental/memory-models/src/**`)

### P1 — Non-Const `as` Casts (6)
- `src/doctor.ts:815` (`argv[i + 1] as NamedProfileId` without checking valid profile set -> validate against registry keys!).
- `src/gateway.ts:225, 598` (cached value cast `as StructuredGenerationResult<T>` / `as EmbedBatchResult` -> store typed cache partitions or runtime validate).
- `src/local-manager.ts:193` (`chunk as Buffer` -> narrow with `Buffer.isBuffer(chunk)` / `Uint8Array`).
- `src/model_registry.ts:1131` (`roleKey as keyof ModelProfile['roles']` -> iterate typed tuple of role keys).
- `src/validator.ts:519` (`parsed as T` -> validate via typed decoder or return `unknown` to caller's typed parser).

### P2 — Inline Magic `??` Defaults Outside `resolve(config): Spec`
- `src/adapters.ts:472, 854, 963, 1047` (`outputDimensionality ?? 1024`, `maxInputTokens ?? 2048`, `maxPairTokens ?? 2048`, `maxTokens ?? 512`).
- `src/budget_and_cache.ts:110, 295-296` (`framingOverheadTokens ?? 24`, `defaultTtlMs ?? 600_000`, `maxEntries ?? 2000`).
- `src/gateway.ts:110` (`maxSyntaxSchemaRepairs ?? 1`).
- `src/local-manager.ts:566, 569, 844` (`idleEvictMs ?? 600_000`, `probeTimeoutMs ?? 4000`, `ctxSize ?? 2048`).
- `src/doctor.ts:144-590`: bilingual diagnostic probe strings (acceptable as self-test probes, not decision logic; consider externalizing to a JSON probe fixture).

---

## 4. `@math-kernel` (`packages/experimental/memory-math/src/**`)

- **Clean on casts, `!`, regexes, and benchmark strings**: `0` non-const `as` casts, `0` non-null `!`, `0` keyword/regex decision logic, `0` benchmark strings.
- **P2 — Inline `??` Defaults in Pure Functions (16)**:
  - `src/fsrs6.ts:437` (`boostCoefficient ?? 0.5`), `L606` (`cooldownDays ?? 1`).
  - `src/fsrs7.ts:509-512` (`toleranceDays ?? 1e-7`, `toleranceRetention ?? 1e-10`, `maxIntervalDays ?? 365000`, `maxIterations ?? 128`).
  - `src/retrieval.ts:425-426` (`k1 ?? 1.2`, `b ?? 0.75`), `L615` (`weight ?? 1`), `L849` (`toleranceL1 ?? 1e-9`).
  - `src/segmentation.ts:366, 410, 412, 641-642, 905` (`logitClipEps ?? 1e-6`, `minSegmentLength ?? 1`, `maxRunLength ?? 512`, `minPosteriorMass ?? 1e-12`, `discountWeight ?? 1`).
  - **Remediation**: Keep all new v2 functions (`WritePolicy`, `Stop_k`, multi-layer RRF, chronological comparator) strictly default-free per `#105`, and tighten existing optional config fields via explicit `resolve*Config()` helpers where feasible without breaking callers.

---

## 5. `@desktop-ui` (`packages/experimental/memory/src/**` & `packages/experimental/client-ui-knowledge/src/**`)

### P0 — Hardcoded Language Prefix / Assignment Heuristics
1. **`packages/experimental/client-ui-knowledge/src/text-sanitize.ts:30, 43, 56, 62-66, 81, 129`** (also flagged in `#111`):
   - Hardcoded zh/en entity-prefix regex (`Task|Project|Page|Goal|Channel|Session|Document|Doc|任务|项目|页面|文档|目标|频道|会话`) and Chinese assignment-tail list (`指派给|负责人为?|分配给|归属于|属于项目|位于项目|来自会话|关联任务`).
   - **Remediation**: Use general structured ref handling (typed entity metadata / `orsus://` URI parsing / generic UUID/opaque-ID token stripping) rather than hardcoded per-language keyword heuristics.
2. **`packages/experimental/client-ui-knowledge/src/client/memory/components/MemoryList.tsx:105-109`**:
   - Hardcoded Chinese bracket prefix checks (`hint.startsWith('[文档]')`, `'[对话]'`, `'[项目]'`, `'[任务]'`, `'[目标]'`) used to choose source chips.
   - **Remediation**: Derive source chip strictly from structured `sourceSessionId` prefix or typed `sourceKind` metadata, never localized display brackets.

### P1 — Non-Const `as` Casts (17 in `client-ui-knowledge/src/`)
- `src/client/MemoryExplorer.tsx:210, 814`, `src/client/entity-adapters.tsx:92`, `src/client/index.ts:170`, `src/client/memory/components/MemoryCreateDialog.tsx:123, 136`, `src/client/memory/components/MemorySettingsDialog.tsx:647, 661`, `src/client/memory/components/MemoryToolbar.tsx:120, 371, 446, 459`, `src/client/memory/state/model.ts:681`, `src/controller.ts:2482, 2486, 2490, 2494`.
- **Remediation**: Use small typed narrowing guards (`parseMemoryExplorerLayer`, `parseGraphColorMode`, `instanceof Node`, etc.) instead of `as` casts.

### P2 — Inline Magic Defaults in `packages/experimental/memory/src/`
- `src/scope-resolver.ts:232-233` (`limit ?? 16`, `tokenBudget ?? 1200`), `src/semantics.ts:347` (`halfLifeDays ?? 30`).

---

## 6. `@eval-verifier` (`memory-system/eval/runner/**`)

- **Clean on scoring logic**: Suite branches in `eval_runner.py:883-895` and `run_local_retrieval_ablations.py:173-175` are dataset-loader dispatch only, not benchmark-specific scoring hacks.
- **P2 — Inline Loader Caps**: `eval_runner.py:892` (`max_questions=max_items or 12`) and `L895` (`max_contexts=2, max_q_per_context=max_items or 10`) -> drive split sizes from the frozen evaluation plan / split manifest instead of inline literals.
