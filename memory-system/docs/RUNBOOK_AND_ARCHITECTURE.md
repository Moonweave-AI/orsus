# Orsus Agent Memory System — Architecture, API Contracts & Operations Runbook

- **Product Name**: **Orsus** (`orsus`)
- **Frozen Specification**: `memory-system/spec/Agent_Memory_Complete_System_2026-12-09.md` (`SHA-256: 294ffb842b682650596a46a31f4c28d8bfb214bc45f7c8953038e0dfda247273`, 30 chapters, 122 display equations, 15 Mermaid diagrams, 130 references)
- **Workspace Branch**: `s2/integration` (`memory-system/` + `packages/experimental/{memory,memory-math,memory-pg,memory-embedded,memory-models,memory-pipeline,tool-memory,client-ui-knowledge,org-profile,org-system-profile}/`)
- **Active production pipeline** uses `pipeline.v9` (`schema_version: 'memory-system.v3'`). Ingest segments observations on ICU UAX #29 sentence boundaries into verifiable `L0` discourse units and commits lexical source spans with the observation. Retain extracts `L1` episodic narratives and `L2` bitemporal assertions in bounded parallel windows (`retain.max_parallel_windows: 8`) and folds windows in causal sequence (`reconcile_state.v9`). Reflect consolidates entity-incidence communities into `L3` summaries across all five Mental Model kinds (`profile`, `entity`, `topic`, `timeline`, `environment`). Recall runs four-way `L0`–`L3` discovery with cross-encoder reranking (`recall.rerank_candidates: 96`) and bounded evidence-gap reflection (`recall.max_gap_rounds: 3`). Compose selects exact sources via CELF submodular packing under the reader budget (`recall.max_context_tokens: 48000`).
- **Desktop default** uses embedded `node:sqlite` (schema 18) and Orsus Model Settings (`ctx.llm`). Storage commits and indexes original text without inference. Recall checks for a configured Orsus model route and runs bounded temporal routing (`resolve_query_time.v9`) and evidence-gap reflection (`assess_evidence_gap.v9`) within `recall.max_retrieval_model_tokens` (`48000`); set `recall.max_gap_rounds: 0` to disable LLM reflection during recall. Required derivation stays pending with `LLM_NOT_CONFIGURED` when its model is missing. Configured local embedding and reranking can supplement lexical retrieval. PostgreSQL 17 with ParadeDB (migrations `001`–`035`) remains an optional deployment.
- **Historical Wave 2 verification profile** used Gemini Flash for structured tasks and independent judging, with local embedding, reranking, and NLI models. Wave 1 and specification reference profiles remain archived with their original settings.

> Specification coverage, engineering correctness, and empirical effectiveness require separate evidence. The archived measurements below concern their named generations and run conditions.

---

## 1. Modular Package & Runtime Topology

All TypeScript packages use pure-ESM (`"type": "module"`), strict TypeScript, zero native Node addons, and the pure-JS `pg@8.23.1` driver so they execute across all 6 OS×Arch targets (`darwin`/`linux`/`win32` × `arm64`/`x64`).

| Package / Directory | Canonical Name / Role | Primary Responsibility |
|---|---|---|
| `packages/experimental/memory/` | `@moonweaveai/orsus-experimental-memory` | Cordis `MemoryService` (`ctx.memory`) and `OrsusMemoryEngineService` (`ctx.memoryEngine`) service definitions, scope chains, bitemporal history, conflicts, procedural skills, and 5-kind Mental Model types (`profile`, `entity`, `topic`, `timeline`, `environment`). |
| `packages/experimental/memory-math/` | `@moonweaveai/orsus-experimental-memory-math` | Branded quantities (`Probability`, `Logit`, `Similarity`, `ActivationWeight`, `SourceTrust`, `ExpectedUtility`, `SalienceScore`, `GapCoverage`), `WritePolicy` salience (`salience.ts`, `MATH-009`), historical MemR3 `Stop_k` oracle (`memr3.ts`, `MATH-010..013`), chronological timeline comparator (`temporal.ts`, `MATH-030..031`), multi-layer weighted RRF (`retrieval.ts`, `MATH-052`), FSRS-6/7, isolated errata (`R_note`), BOCPD, PPR/MMR, LOO/Shapley/POMDP/VOI/IPS/DR, calibration & ops |
| `packages/experimental/memory-embedded/` | `@moonweaveai/orsus-experimental-memory-embedded` | Built-in `node:sqlite`, schema 18, source passage and bounded angular indexes, bitemporal history, read barriers, and tombstone-safe restore. |
| `packages/experimental/memory-pg/` | `@moonweaveai/orsus-experimental-memory-pg` | PostgreSQL 17 with `pgvector` and ParadeDB BM25, migrations `001`–`035`, scoped RLS, ordered locks, bitemporal history, and read and write receipts. |
| `packages/experimental/memory-models/` | `@moonweaveai/orsus-experimental-memory-models` | Named model profiles (`orsus_desktop_embedded_default`, `api_gemini_balanced_local_light`, `api_deepseek_local_06b`, `api_gpt_deepseek_local_06b`), real HTTP adapters (Gemini, DeepSeek, OpenAI, vLLM, llama.cpp, local worker), 6-arch `runtime-manifest.json` (`ggml-org/llama.cpp` `b13132`), `OrsusLocalModelManager` (3 hardware-adaptive tiers: Tier 0 zero-download, Tier 1-Eco `Q4_K_M`, Tier 1-Balanced `Q8_0` + `bge-reranker-v2-m3` `Q4_0`, managed dual `llama-server` with Range 206 resume & idle unload), 4-layer structured validator, `MATH-079` budget pre-check, `COMM-01` cache key, `doctor` CLI |
| `packages/experimental/memory-pipeline/` | `@moonweaveai/orsus-experimental-memory-pipeline` | Unified `pipeline.v9` (`memory-system.v3`) Retain (`L0`–`L2`), Reflect (`L3` community summaries), four-way `L0`–`L3` Recall with bounded gap reflection, and CELF Compose. Cordis exposes `ctx.memory`, `ctx.memoryEngine`, and `ctx.memoryExtractionEvidence` and routes required model tasks through Orsus Model Settings. |
| `packages/experimental/tool-memory/` | `@moonweaveai/orsus-experimental-tool-memory` | Model-facing memory tools (`memory_recall`, `memory_remember`, `memory_request_forget`, `memory_consolidate`) and MCP bridge respecting trust and taint ceilings. |
| `packages/experimental/client-ui-knowledge/` | `@moonweaveai/orsus-experimental-client-ui-knowledge` | Orsus Memory Studio with scoped source evidence, 5-kind Summaries/Mental Models (`profile`, `entity`, `topic`, `timeline`, `environment`), bitemporal inspection, conflict and skill review, Memory Settings, Doctor, and backup and restore. |
| `memory-system/model-worker/` | Local `<=3B` Python 3.12 (`uv`) FastAPI worker (`:8765`) | Real local weights (`cuda -> mps -> cpu` auto-select, serialized `asyncio.Lock` + `torch.mps.synchronize()` MPS guard, lock-free `/internal/health` reporting `inference_busy`, LRU RAM guard): `Qwen3-Embedding-0.6B`, `Qwen3-Reranker-0.6B`, `mDeBERTa-v3-base-mnli-xnli`, comparison `BAAI/bge-m3` & `bge-reranker-v2-m3`, lazy multimodal (`Qwen3-VL-2B`, Whisper, OCR) |
| `memory-system/infra/` | Container & Backup/Restore Infra (`:5439`) | `docker-compose.yml` (`paradedb/paradedb:0.28.0-pg17` + optional `opensearch` profile), `init/01-extensions-and-roles.sql`, `backup.sh`, `restore_with_tombstones.sh` |
| `memory-system/spec/` & `ledgers/` | Frozen Spec & Bidirectional Ledgers | Verbatim spec copy, `spec_fingerprint.json`, `requirements.jsonl`, `math_inventory.json`, `symbol_registry.json`, `algorithm_profiles.yaml`, `diagrams_map.json`, `traceability.jsonl`, `reference_adoption.md`, CI gate `scripts/extract_and_verify_ledgers.py` |
| `memory-system/oracles/` & `eval/` | Independent Oracles & Causal Eval Harness | 50-digit Decimal Python math oracles (`verify_math_oracles.py`), frozen `evaluation_plan.yaml`, official benchmark manifests (`LoCoMo`, `LongMemEval`, `LongMemEval-V2`, `MemoryAgentBench`), Ch. 23.9 37-case lifecycle suite, Chinese held-out suite, 14-row ablation runner |

### Runtime Architecture & Transaction Topology

```mermaid
flowchart TD
  Client["Agent Runtime / Orsus Memory Studio UI (text-sanitize.ts)"] --> Bridge["Orsus Cordis Bridge / REST API (:8787)"]
  Bridge --> S1["Ingest: scoped observation + lossless L0 discourse & lexical spans"]
  Bridge --> S5["Recall: 4-way L0-L3 discovery, rerank & bounded gap reflection"]
  S1 --> Storage["Storage Engine: Embedded node:sqlite (Default) | PG17+RLS (:5439 Advanced)"]
  Storage --> Queue["Serialized Jobs & Outbox (namespace_change_log)"]
  Queue --> S234["Retain (L1-L2 extract & reconcile) & Reflect (L3 community summaries)"]
  S234 --> Storage
  S5 --> Search["FTS5/ParadeDB BM25 + Isolated embedding_space_id Vectors"]
  Search --> S5
  S5 --> S6["Compose: CELF submodular packing, reader budget & read receipt"]
  S6 --> Storage
  S6 --> Client
  Client --> S7["Feedback: 5-Tuple Rewards, FSRS-6 & Checkpoint Replay"]
  S7 --> Storage
  Queue --> S8["Lifecycle (stage8-lifecycle.ts): Budgeted Replay, Archival & D_closure Deletion"]
  S8 --> Storage
  S234 --> MG["Model Gateway (zero DB write permission)"]
  S5 --> MG
  S7 --> MG
  MG --> OrsusLLM["Orsus ctx.llm (User Settings) | Eval Gemini/DeepSeek API"]
  MG --> LocalMgr["OrsusLocalModelManager (Tier 0 Lexical | Tier 1 <=600MB Pack | Dev :8765)"]
  Bridge --> OTel["Cardinality-Safe OTel Traces, Logs & Metrics"]
```

### Canonical Lock Order & Concurrency Serialization (Ch. 19.4–19.8)

Every transactional mutation obeys one strict global lock ordering to eliminate deadlocks and races:

1. **Pre-created `scope_state` rows** (sorted by `(tenant_id, scope_id)`):
   - Consolidation commit & Final Read Linearization Gate take `SELECT ... FOR SHARE` and assert `deletion_epoch == expected_epoch` and zero active tombstones/read-barriers.
   - Deletion (`POST /v1/memories:forget`) takes `SELECT ... FOR UPDATE`, increments `deletion_epoch`, sets `read_barrier_until`, writes `tombstones` + `outbox`, and commits.
2. **`jobs` row (`FOR UPDATE`, held until `COMMIT`)**:
   - Verifies `status = 'running'`, `leased_until > clock_timestamp()` (never transaction-start `now()`!), `fence = claimed_fence`, and `lease_owner = worker_id`.
3. **Sorted `pg_advisory_xact_lock` on value-free `slot_key` (`DB-01`)**:
   - Serializes concurrent conflicting `NEW` writes into empty single-value slots; backed by PostgreSQL `btree_gist` exclusion constraint on `recorded_to IS NULL AND epistemic_status = 'supported' AND cardinality = 'single'`.
4. **Domain rows & `namespace_log_counters`** (updated atomically with `outbox`, consolidation completion marker, and `projection_offsets` contiguous prefix tracking).
5. **No LLM, embedding, reranker, or external search I/O ever executes inside a database transaction.**

```mermaid
sequenceDiagram
  participant W as Consolidation Worker
  participant MG as Model Gateway
  participant DB as PostgreSQL (scope_state / jobs / facts)
  participant DEL as Deletion Request
  W->>DB: Claim job (SKIP LOCKED, lease + fence++) & snapshot priors + scope_epochs
  DB-->>W: Snapshot & release TX
  W->>MG: Predict-Calibrate / Validate (outside DB locks)
  MG-->>W: 4-layer validated actions + embeddings
  par Consolidation Commit vs Concurrent Deletion
    W->>DB: TX: scope_state FOR SHARE -> job FOR UPDATE (clock_timestamp & fence) -> sorted slot locks
  and
    DEL->>DB: TX: scope_state FOR UPDATE -> deletion_epoch++ -> tombstone + read_barrier + outbox
  end
  alt Deletion committed first
    DB-->>W: DeletionEpochConflictError (stale LLM output rejected)
  else Consolidation committed first
    DB-->>W: Facts + completion + outbox committed (visible to D_closure)
  end
```

---

## 2. Runtime Roles and Historical Model Profiles

| Component | Release Default (`orsus_desktop_embedded_default`) | Wave 2 Balanced Eval (`api_gemini_balanced_local_light`) | Wave 1 / Spec Reference Pin |
|---|---|---|---|
| `router_llm` / `answer_llm` | The host chooses models through Orsus Settings (`ctx.llm`). Recall runs bounded `resolve_query_time.v9` temporal routing and `assess_evidence_gap.v9` evidence-gap reflection within `recall.max_retrieval_model_tokens` (`48000`) and `recall.max_gap_rounds` (`3`). | Gemini `gemini-3.5-flash-lite` (non-thinking) | Wave 1: DeepSeek `deepseek-flash`; Spec ref: `Qwen/Qwen3-4B-Instruct-2507` / `Qwen3.5-9B` |
| `writer_llm` | Orsus Settings `ctx.llm` (`agentDefaultModel`) | Gemini `gemini-3.5-flash` (`thinkingBudget: 0`, strict `responseSchema`) | Wave 1: DeepSeek `deepseek-v4-pro`; Spec ref: `Qwen/Qwen3.5-9B` |
| `resolver_llm` / `judge_llm` | Orsus Settings `ctx.llm` (user-configured) | Resolver `gemini-3.5-flash` (thinking); Judge `gemini-3.8-flash` (independent from answer) | Wave 1: DeepSeek `deepseek-v4-pro` (thinking); Spec ref: `Qwen/Qwen3.6-27B` |
| `embedding_text` (`<=3B` local) | Tier 0: Zero-download lexical hybrid (`0 MB`); Optional Tier 1: `Qwen3-Embedding-0.6B` Q4_K_M (`~395 MB`, `<8 GB` RAM guard) | `Qwen/Qwen3-Embedding-0.6B` rev `97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3` (`1024`-dim, `last_valid_token`, `emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d1024-last_valid_token-ab1a3beade`) | Comparison: `BAAI/bge-m3` rev `5617a9f61b028005a4858fdac845db406aefb181` (`cls_token`, `emb-baai-bge-m3-r5617a9f61b02-d1024-cls_token-2c9af112bd`, no query instruction, `bge_m3_learned_lexical` sparse); optional `gemini-embedding-2` (isolated space) |
| `reranker_text` (`<=3B` local) | Tier 0: none; Tier 1: optional compact quantized reranker | Fast default: `BAAI/bge-reranker-v2-m3` rev `953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e` (`22 ms` p50) + `Qwen/Qwen3-Reranker-0.6B` rev `e61197ed45024b0ed8a2d74b80b4d909f1255473` | `Qwen/Qwen3-Reranker-0.6B` (`yes/no` `raw_logit_difference`, `311 ms` p50) |
| `nli_triage` (`<=3B` local) | Optional configured model capability | `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli` rev `8adb042d524ecd5c26d3e3ba0e3fbcf7e2d0864c` (`float32`, dynamic `id2label`) | Optional multimodal: `Qwen3-VL-Embedding-2B` (`9f2f7e71...`), `Qwen3-VL-Reranker-2B` (`4bd860ac...`) |
| FSRS-6 (`record-only` default) | Rust `fsrs 5.2.0` (`cab5f80c...0ddc2e`, param fingerprint `ea036da8...44f908f4`, `G>=3` same-day clamp) | Same (`evidence_balanced` default OFF in ranking) | FSRS-7 isolated: `srs-benchmark` `b4b02549fdf2...46ca5d2` (`9f6a9bf9...3d14754`, 34 params); Erratum `R_note` blocked in production (`errata.ts`) |
| Database & Search | `@moonweaveai/orsus-experimental-memory-embedded` (`node:sqlite`, WAL + FTS5/BM25, zero Docker) | `paradedb/paradedb:0.28.0-pg17` (PG `17.12`, `vector 0.8.7`, `pg_search 0.28.0`, `btree_gist 1.7`) + embedded parity | Optional `opensearchproject/opensearch:2.19.1` BM25 adapter |

---

## 3. Ch. 20.1 HTTP REST API Contract (`packages/experimental/memory-pipeline/src/api/server.ts`)

Request fields vary by endpoint. Fact proposals, corrections, and job lookups use the authenticated principal’s tenant and namespace permissions. See the [pipeline package reference](../../packages/experimental/memory-pipeline/README.md#rest-api).

`POST /v1/context:build` resolves a prior search under the same principal and primary namespace. A cache miss for the legacy inline `retrieval` form runs a new authorized search and returns its `query_id`. The final read checks and renders selected source spans or eligible fact versions.

| Endpoint | Semantics & Key Inputs | Output & Watermarks | Idempotency / Error Codes |
|---|---|---|---|
| `GET /v1/working-state` | `namespace`, `session_id` query parameters | Current session `working_state` (goals, constraints, pending actions, unresolved questions) | Read-only; `422` when required query parameters are missing |
| `POST /v1/observations` | Normalized observation, scope, `source_id`, `source_event_id`, `event_time` | Receipt with `observation_id`, `content_sha256`, `sequence`, and `watermarks` | Same identity and content hash return the existing receipt. A different hash returns `409`. |
| `POST /v1/observations:batch` | Ordered batch, `source_id`, `import_id` | Per-item receipt/status & watermarks | Partial failures recorded item-by-item without silent drops |
| `POST /v1/memory:search` | `query`, authorized scope, `valid_time`, `recorded_time_cutoff`, budget, optional `evidence_mode` | Ranked source candidates by default, or fact versions on request | Search returns candidates. The Context Pack receipt identifies displayed evidence. |
| `POST /v1/context:build` | Primary namespace, context budget, and an authenticated search `query_id` | Rendered Context Pack, exposure receipt, and exact displayed evidence metadata | Missing or mismatched IDs return 404. The final read transaction seals the displayed evidence. |
| `POST /v1/sessions:flush` | `namespace`, `session_id`, optional `tenant_id` | Processed windows, `retain_projection`, and `source_receipts` | Returns `503` when derivation fails with `LLM_NOT_CONFIGURED`; raw observations remain searchable |
| `POST /v1/reflect` | `namespace`, optional `tenant_id`, optional `force` | Updated `L3` summaries / Mental Models and `model_run_ids` | Consolidates active entity-incidence communities; fails loud with `LLM_NOT_CONFIGURED` if unconfigured |
| `GET /v1/mental-models` | `namespace`, optional `model_kind` (`profile`/`entity`/`topic`/`timeline`/`environment`), `model_key`, `limit` | Authorized active consolidated Mental Model items | Read-only; scoped to the caller's authorized namespace |
| `POST /v1/feedback` | `feedback_id`, `revision`, `task_id`, presented versions, 5-tuple `(r,p,u,v,y_t)` | Feedback receipt & routing actions (revalidation / utility / gated FSRS) | Double-checked lock idempotency on `(feedback_id, revision)` |
| `POST /v1/facts:propose` | Complete structured candidate actions with grounded `source_refs` for writes | `committed_facts`, `deferred_actions`, `noop_count`, and `protocol: 'inductive'` | Invalid fields return `422` with the field path. Missing sources and slot or version conflicts return `409`. |
| `GET /v1/memories/{id}/history` | Object ID, optional `valid_at` / `recorded_at` (`as_of`), scope | Bitemporal version chain + source lineage | Read-only; `404` hides cross-tenant existence |
| `POST /v1/memories:correct` | `target_fact_id`, `corrected_statement`, and `source_observation_ids` | Bitemporal revision with `change_type` defaulting to `corrects` | Use `supersedes` for a state transition. Recorded history remains available. |
| `POST /v1/memories:forget` | Exact source/object/scope target + `request_id` | `202` deletion receipt disclosing controllable scope & backup policy | Immediate `tombstone` + `deletion_epoch++` + `read_barrier` + async `D_closure` purge |
| `GET /v1/jobs/{id}` | Job ID | Status (`pending`/`running`/`retry`/`succeeded`/`dead`/`cancelled`), attempts, fence, and `result_ref` | Unknown jobs and jobs outside the caller's readable namespaces return `404`. |
| `GET /v1/graph` | Scope, seed ID, `max_nodes`, `max_hops` | Authorized subgraph projection (separating `contradicts`) | Read-only; excludes revoked/unauthorized edges pre-traversal |
| `GET /v1/health/ready` | None | PG17, migrations, local model worker, and projection watermark readiness | Read-only; never leaks secrets or credentials |

**HTTP Error Semantics (Ch. 20.2)**: `400`/`422` invalid schema/time/dimension/refs (do not blindly retry); `401`/`403` auth/scope denied; `404` missing or unauthorized (anti-enumeration); `409` version/slot/content-hash conflict (reload snapshot and re-evaluate); `429` quota exceeded (honor `Retry-After` within deadline); `503`/`504` dependency unavailable/timeout (bounded jittered backoff or declared degradation); `202` async job accepted (never rendered as already indexed).

---

## 4. Operations Runbook

### 4.1 One-Click Control Commands (`memory-system/scripts/memory-ctl.mjs`)

```sh
# 1. Start/verify PG17 ParadeDB (:5439), local <=3B worker (:8765 /internal/health), and HTTP API (:8787)
node memory-system/scripts/memory-ctl.mjs start --port 8787
# Readiness self-check without blocking:
node memory-system/scripts/memory-ctl.mjs start --port 18789 --check-only

# 2. Run live model, embedding space, reranker direction, NLI & fault-injection probes
node memory-system/scripts/memory-ctl.mjs doctor

# 3. Verify mathematical core (44 Vitest + 201 independent 50-digit Decimal Python oracles)
node memory-system/scripts/memory-ctl.mjs verify-math

# 4. Verify live PostgreSQL 17 RLS, concurrency barriers, soak/migration & pipeline integration
node memory-system/scripts/memory-ctl.mjs verify-integration

# 5. Execute Ch. 23.9 37-case lifecycle suite + Ch. 24 end-to-end decision timeline
node memory-system/scripts/memory-ctl.mjs verify-lifecycle

# 8. Generate consolidated 3-plane verification & evaluation report
node memory-system/scripts/memory-ctl.mjs report

# 9. Run CI bidirectional spec-to-evidence ledger gate + zero-hardcoding gate (--mode=full)
node memory-system/scripts/memory-ctl.mjs check-coverage
node memory-system/scripts/memory-ctl.mjs check-coverage --mode=full

# Check the current release lifecycle and PostgreSQL soak reports.
node memory-system/scripts/memory-ctl.mjs check-coverage --mode=full --lifecycle-report "$LIFECYCLE_REPORT" --postgres-soak-report "$PG_SOAK_REPORT"
# Direct invocations:
python3.12 memory-system/scripts/extract_and_verify_ledgers.py --check --mode=full
python3.12 memory-system/scripts/check_no_hardcoding.py --check

# 10. Run 6-arch Desktop Release cold-start/migration/write-read-delete/restore smoke
node apps/desktop/scripts/memory-release-smoke.mjs
```

For steps 6 and 7, supply the [explicit split and freeze options](../eval/README.md) to `run-bench` or `run-ablation`. Archived V6 conditions used the v5 reader by default. The reader reconciles evidence as of the question date, checks counts and dates across records, and emits only the answer. `V6_reader_v4` pins the earlier instructions for a reader-only comparison. The manifest records the effective prompt and model settings, and `--resume` requires those settings and the selected questions to match.

Final engineering acceptance uses the built-artifact [eval config](../eval/tsconfig.artifacts.json) with `run_live_lifecycle.ts --provider openai --openai-model-snapshot gpt-4.1-mini-2025-04-14 --out <new-path>`. The runner preserves existing reports and records model roles and known usage. Set `MEMORY_SOAK_REPORT_OUT` to a new path for the PG soak and dual-index test. Run that test without other builds, benchmarks, or model-worker activity. The full ledger accepts both outputs through `--lifecycle-report` and `--postgres-soak-report` and marks historic empirical measurements as archived.

The archived V7 validation bridge used `--val-receipts <private-directory>` to retain settled model metering even when the bridge response is unavailable. The V7 runner records request intent and known usage in each run directory. [Receipt aggregation](../eval/runner/summarize_validation_receipts.py) reports costs for completed and interrupted runs. A missing receipt leaves the request outcome and any provider charge unknown.

The strict score remains the primary outcome. With `--with-judge`, use `--comparison-protocols` to buy a second grade for each existing answer under a [supported rubric](../eval/runner/comparison_protocols.py). LoCoMo supports the EverMemOS public three-vote config and Hindsight's single-vote Agent Memory Benchmark rubric, both on categories 1–4. LongMemEval-S supports the question-specific rubrics used by Mastra and Zep. The report includes the selected, graded, excluded, and unreadable counts and compares the secondary and strict scores on the same questions when every vote is usable.

Published scores describe their original datasets, answer models, and judge settings. The local comparisons use label-only prompts and the selected Orsus answers. In particular, the EverMemOS ACL result averages three judge models, while its public LoCoMo config takes the majority of three calls to GPT-4o-mini. [EverMemOS evaluation protocol](https://aclanthology.org/2026.acl-long.2125.pdf)

Ranked Recall@10 and MRR use retrieval order before context selection. Presented source overlap measures which gold source IDs contributed to the final reader context. A matching source can contribute a summary or excerpt, so overlap alone cannot establish that the reader received the gold fact.

### 4.2 Database Startup, Backup & Non-Resurrection Restore (`memory-system/infra/`)

```sh
# Bring up real ParadeDB PG17 (:5439) with vector, pg_search BM25, btree_gist & least-privilege roles
docker compose -f memory-system/infra/docker-compose.yml up -d
# Optional OpenSearch BM25 profile:
docker compose -f memory-system/infra/docker-compose.yml --profile opensearch up -d

# Take consistent backup + external tombstone ledger + SHA-256 manifest
memory-system/infra/backup.sh /path/to/backup_dir

# Restore with mandatory read-barrier + external tombstone replay + recursive D_closure purge + REINDEX
memory-system/infra/restore_with_tombstones.sh /path/to/backup_dir/dump.pgdump /path/to/tombstones.jsonl
```

**Backup Non-Resurrection Guarantee (Ch. 18.4, 22.4)**: Restoring an older `pg_dump` snapshot MUST always run `restore_with_tombstones.sh`, which elevates `read_barrier_until`, replays all tombstones recorded after the backup timestamp, purges transitive descendants (`D_closure`) across `observations`, `episodes`, `fact_versions`, `embedding_records`, `search_documents`, `relation_edges`, and caches, resets contiguous `projection_offsets`, and runs `REINDEX SCHEMA memory` before lifting the read barrier.

### 4.3 Dual-Index Embedding Upgrade, Shadow Read & Rollback (Ch. 9.10, `fig-05`)

1. Register a new `embedding_space_id` row in `memory.embedding_spaces` with exact pinned `model_id`, `model_revision`, `dimensions`, `pooling`, `normalize`, and template versions (placeholder `RESOLVE_AND_PIN_BEFORE_DEPLOYMENT` is rejected at DB/boot level).
2. Enable dual-write so all new commits and all deletion tombstones propagate to BOTH the old and new spaces.
3. Backfill historical records strictly by re-encoding authorized live source text (never approximating new vectors from old vectors); verify counts, `content_sha256`, ACLs, and tombstones.
4. Run shadow reads comparing `Recall@K`, temporal accuracy, latency, and cost against the live space.
5. Switch the active alias only after shadow gates pass; keep the old space warm for the rollback window while propagating all deletions to BOTH spaces.
6. **Rollback**: Repoint the active alias back to the old `embedding_space_id` (zero data loss since dual-writes and dual-deletions stayed synchronized); drop the old index only after the rollback window closes.

### 4.4 Failure Degradation Matrix (Ch. 9.9.3 & Ch. 22.4)

| Fault | Immediate Safe Behavior | Forbidden Action |
|---|---|---|
| Embedding worker unavailable / invalid vector | Keep the committed source lexically searchable. Leave the embedding work pending when eligible. | Writing zero vectors or vectors into the wrong embedding space |
| Reranker timeout | Preserve RRF order and emit `degraded=true`, `degraded_rrf_order` | Fabricating scores or dropping all candidates as zero relevance |
| Missing or failed derivation model | Keep the original source and the pending checkpoint in storage. Return typed `derivation_failure`, including `LLM_NOT_CONFIGURED` without inference for an unconfigured model. | Guessing derived facts or replaying an uncertain model request as a new attempt |
| Expired worker lease / stale fence | Commit TX locks `jobs` and rejects via `clock_timestamp()` + `fence` + `lease_owner` | Allowing stale returning RPC to advance session cursor or commit facts |
| Concurrent deletion during consolidation | Consolidation holds `FOR SHARE` on `scope_state`, sees `deletion_epoch` mismatch, aborts | Committing stale model outputs referencing deleted sources |
| Filtered ANN returns fewer than requested | Return the eligible short list. | Relaxing scope or tombstone filters to fill Top-K |

---

## 5. Orsus Release End-User Integration, Memory Studio UI & Task UUID Sanitizer

- **Zero-Docker Default Release Experience (`orsus_desktop_embedded_default`)**:
  - **Storage**: `org-profile` and `org-system-profile` default to embedded `node:sqlite` schema 18. Original text and lexical spans commit together. Source citations and search use the original receipt and valid-time cutoffs. PostgreSQL 17 with ParadeDB is available after applying migrations through `035`.
  - **LLM binding**: Required memory tasks use Orsus `ctx.llm` and the configured model catalog. The storage layer accepts and indexes original text independently of inference. Product Recall checks for a configured Orsus model route and executes bounded temporal routing (`resolve_query_time.v9`) and evidence-gap reflection (`assess_evidence_gap.v9`) within the retrieval-model budget. A missing model reports `LLM_NOT_CONFIGURED` when a task needs it.
  - **3-Tier Hardware-Adaptive Local Retrieval & Managed Runtime Provisioner (`OrsusLocalModelManager`, `runtime-manifest.json`)**:
    - **Tier 0 (`tier0_zero_download`, Default)**: Instant zero-download `node:sqlite` FTS5 BM25 + lexical hybrid (`0 MB` disk/RAM).
    - **Tier 1-Eco (`tier1_eco`, 8 GB+ RAM / 600 MB disk)**: `mradermacher/Qwen3-Embedding-0.6B-GGUF` `Q4_K_M` (`396,475,040 B` / `~378 MiB`, `~550 MiB` RAM).
    - **Tier 1-Balanced (`tier1_balanced`, 16 GB+ RAM / 1.5 GB disk)**: `Qwen/Qwen3-Embedding-0.6B-GGUF` `Q8_0` (`639,150,592 B`) + fast `gpustack/bge-reranker-v2-m3-GGUF` `Q4_0` (`422,156,704 B`).
    - Auto-provisions official pinned `ggml-org/llama.cpp` `b13132` binaries across all 6 OS×Arch targets (Range 206 resume, streaming SHA-256, tar-slip guard, process-group teardown, 10-min idle unload, `<8 GB` RAM protection).
- **Cordis bridge** registers `ctx.memory`, `ctx.memoryEngine`, and `ctx.memoryExtractionEvidence`. It exposes scoped source receipts, model usage, and backup, restore, and Doctor operations. [Pipeline reference](../../packages/experimental/memory-pipeline/README.md)
- **Orsus Memory Studio** exposes source excerpts, 5-kind Summaries/Mental Models (`profile`, `entity`, `topic`, `timeline`, `environment`), historical inspection, and runtime and storage settings. The release workflow defines the six target architectures. [Release workflow](../../.github/workflows/memory-release-matrix.yml)

---

## 6. Archived V3 Cross-Platform Matrix

The entries below record the V3 release verification, including the platforms where only static checks were recorded.

All 5 TypeScript packages (`memory-math`, `memory-embedded`, `memory-pg`, `memory-models`, `memory-pipeline`) use zero native addons (`node:sqlite` built-in for default Release + pure-JS `pg` for optional PG17 team mode) across `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, and `win32-arm64`. End users require zero Docker and zero Python out-of-the-box; the optional local Python 3.12 dev/eval worker (`memory-system/model-worker/`) dynamically selects `cuda -> mps -> cpu` with explicit memory ceilings (`memory-system/model-worker/CROSS_PLATFORM_AND_MODEL_OPS.md`):

- **`darwin-arm64`**: Executed live end-to-end (Apple M5 16GB RAM, Node ESM + PG17 ParadeDB `linux/arm64` + Python 3.12 MPS worker + `llama-server 1.1.0`).
- **`linux-arm64`**: Executed live built `@moonweaveai/orsus-experimental-memory-models/lib/index.js` inside `node:22-alpine` Docker (Node `v22.23.5`); `uv.lock` `manylinux_aarch64` wheels verified.
- **`linux-x64` & `win32-x64`**: Statically verified pure-ESM TS core (zero native addons or POSIX shell assumptions) + `uv.lock` wheel audit (`torch 2.15.0`, `numpy`, `psutil`, `sentencepiece`, `pydantic-core`).
- **`darwin-x64` & `win32-arm64`**: Statically verified pure-ESM TS core; upstream PyPI `torch 2.15.0` omits `macosx_x86_64` / `win_arm64` wheels -> use native `llama-server` (`llamacpp_cross_platform` profile) or a containerized/remote HTTP `memory-model-worker`.

---

## 7. Archived Architectural Decision Record (ADR-v3): Retiring the 94-Knob Serial Gate Pipeline

The decision and implementation details below describe the V3 generation.

### Context & Forensic Evidence
Forensic inspection of the partial v2 held-out run (`task-1958`) uncovered two structural defects caused by layering arithmetic semantic gates over LLM extraction and retrieval:
1. **Zero Layer 2 Extraction on Public Benchmarks**: Serial arithmetic salience thresholds (`propose_fact_threshold`, `baseline_state_change_signal`, `WritePolicy` multi-weight scoring) suppressed **100%** of Layer 2 fact extraction (`layer2 = 0`) across `LoCoMo`, `LongMemEval-S`, and `MAB`, leaving retrieval with no structured bitemporal facts or entity supersession edges.
2. **False Abstentions on Rank #1 Gold Evidence**: Stage 6 re-sorted unrelated passages chronologically (labeling the Rank #1 cross-encoder hit `[EARLIER]`) and emitted empty `## Valid Facts: (none)` headers, inducing **10/13 LoCoMo** and **6/6 LongMemEval-S** errors to be false abstentions even when Rank #1 literally contained the answer.

### Decision (Enforced by Rule 5 in `check_no_hardcoding.py`)
Retire the 94-knob 8-stage gate maze (`src/layer0.ts`, `src/stages/stage1-ingest.ts`..`stage7-feedback.ts`, `local_only` degraded fallback, and experimental UI gate toggles) in favor of **ONE unified 4-primitive LLM-native engine**:
1. **`Retain` (`retain.ts`)**: Accumulates contiguous turns per `(tenant, namespace, session)` into coherent **MemCells** (`window_target_tokens = 600`), stores them verbatim with BM25 + dense embeddings, and executes batched structured LLM extraction + Mem0/Graphiti two-step targeted conflict reconciliation (`getFactsByIds(..., { activeOnly: true })` with zero recency cap -> `reconcile_facts` -> `ADD | UPDATE | EXTENDS | INVALIDATE | NOOP` + `invalidateGraphEdges`). Missing LLM raises explicit `LLM_NOT_CONFIGURED` (`503`) guiding users to Orsus Model Settings.
2. **`Reflect` (`reflect.ts`)**: Consolidates accumulated facts into evolving **`scope_profile`** and recurring **`entity:<canonical>`** Mental Models grounded in `source_fact_ids`, `source_memcell_ids`, and `source_observation_ids` so `D_closure` covers every derived synthesis.
3. **`Recall` (`recall.ts`)** combines authorized lexical, dense, temporal, adjacent-passage, and graph results by reciprocal rank fusion and cross-encoder rank. The passage graph follows recorded fact relations and can add weighted neighbors for restart entities from admitted facts in the same namespace. A request-local vantage-point tree queries learned name vectors in the active embedding space. Passage and fact restart weights use positive dense cosine scores with source incidence supplying passage weights when no dense score is available. Learned edges only guide retrieval. Each presented item still needs its own live source evidence. Set `ppr_synonymy_max_neighbors: 0` to disable learned edges. [Mnemonist vantage-point tree](https://github.com/Yomguithereal/mnemonist/blob/0.40.8/vp-tree.js) · [HippoRAG 2](https://openreview.net/pdf?id=LWH8yn4HS2)
4. **`Compose` (`compose.ts`)**: Runs mandatory `finalizeReadLinearization` Security Gate -> `ExposureReceipt`, strictly preserves cross-encoder relevance order, omits empty sections completely, strips internal IDs from natural prose, and renders inline `↳ updated from [YYYY-MM-DD]:` ONLY for genuine same-fact `updates` chains.

### Invariants Preserved Untouched
Code enforces strictly the **4 hard engineering invariants**: (a) tenant/namespace ACL + non-owner `NOBYPASSRLS` RLS + Final Read Linearization Gate, (b) transactional idempotency/locks/bitemporal columns + monotonic forward-only migrations (Embedded v3 / PG `004`), (c) recursive `D_closure` + `v3_tombstones` backup non-resurrection across Facts, MemCells, and Mental Models (**23/23 = 100%** targeted mutations killed), and (d) operational bounds (~18 Config fields, loud HTTP `429`/`5xx`/network propagation). Mechanical gate `check_no_hardcoding.py` (Rule 5) prevents re-introduction of `local_only` or retired arithmetic semantic gates (`0/45` legacy occurrences remaining).

---

## 8. Archived V3 and V4 Engineering and Empirical Measurements

These measurements retain the original dates, model settings, and evaluation scope.

- **Multi-Tenant Soak, Crash Recovery & Ch. 9.10 Dual-Index Migration (`memory-system/reports/soak_and_migration_v3_report.json`)**:
  - Dedicated uncontended v3 run (`2026-12-11T02:44:28Z`, **12/12 targets MET, `overall_passed = true`**): 600-memory soak (`3` tenants × `2` sessions × `100` obs, `120` fenced consolidated facts, `90` mixed BM25 + Read Linearization Gate reads) hit Ingest `P95 = 48.05 ms` (`<= 150 ms`), Consolidate `P95 = 37.12 ms` (`<= 200 ms`), Read+Gate `P95 = 58.39 ms` (`<= 100 ms`), `0` timeouts, `0` cross-tenant leaks, `0` duplicate commits; `12/12` crashed jobs reaped & recovered in `26.40 ms` (`<= 2000 ms`) with `12/12` stale-fence rejections.
  - Dual-index live upgrade (`Qwen3-Embedding-0.6B` `d1024` active -> MRL `d512` shadow): `Recall@1 = 1.00`, `Recall@3 = 1.00`, `MRR@3 = 1.00` on both spaces; cross-space mixing rejected (`EmbeddingSpaceError`); atomic switch + instant rollback verified; deletion purged `2/2` embeddings across BOTH spaces + BM25 (`0` remaining hits).
- **Live `Qwen3-0.6B` vs `BAAI/bge-m3` & `BAAI/bge-reranker-v2-m3` (`memory-system/model-worker/comparison_bge_m3_report.json`)**:
  - `Qwen/Qwen3-Embedding-0.6B`: `Recall@1 = 1.00`, avg margin `+0.6127`, `paired_query_doc_cosine = 0.820438` (`memory-query-v1`), warm `p50 = 91.53 ms`.
  - `BAAI/bge-m3`: `Recall@1 = 1.00`, avg margin `+0.4671`, `paired_query_doc_cosine = 1.0000` (no query instruction verified), typed `bge_m3_learned_lexical` sparse weights verified, warm `p50 = 150.81 ms`, MPS cleanly evicted back to `0.0 MiB`.
  - Rerankers: `Qwen3-Reranker-0.6B` `Top-1 = 1.00` (`raw_logit_difference`, warm `p50 = 311.46 ms`) vs `BAAI/bge-reranker-v2-m3` `Top-1 = 1.00` (`cross_encoder_logit`, warm `p50 = 22.38 ms`).
- **Empirical Task Effectiveness (Plane C) & Final v3 Frozen `v4` Three-Axis Summary (`memory-system/reports/v3_evaluation_report.md`, `memory-system/reports/frozen_v4_stats_summary.json`, historical pre-v9 `memory-system/progress.json`)**:
  - **Axis A (Spec Coverage)**: `node memory-system/scripts/memory-ctl.mjs check-coverage --mode=full` **PASS** (`115/115` reqs `verified`, `251/251` unique symbols across `15` homonym groups, `122/122` display eqs / `162` sub-relations / `R_note` locked negative-only, `395/395` inline+table TeX, `15/15` Mermaid diagrams, `130/130` refs, `15` profiles, `232/232` traceability rows `verified`, `42/42` active eval run dirs on disk, and `check_no_hardcoding.py` Rules 1–5 PASS with `0/45` retired v2 gates).
  - **Axis B (Engineering, Live Runtime & Release Readiness)**: **6/6 peer components reviewed & PASS**, **23/23 (100%) combined targeted storage mutations killed** (PG17 + Release `node:sqlite` + Layer 0 + v3 MemCell/MentalModel `D_closure`), **12/12 uncontended PG17 soak & dual-index targets MET** (`soak_and_migration_v3_report.json`), **7/7 live Gemini `doctor` PASS**, **6-arch `llama.cpp` `b13132` runtime provisioner live-verified** (`darwin-arm64` + `linux-arm64` Docker), **241+ Desktop/UI/Profile/Resident/Autonomy Vitest PASS** + `verify-client-ui-i18n` (`1,566` files) + `memory-release-smoke.mjs` (`95 ms`) + `.github/workflows/memory-release-matrix.yml` + dark/light real-host QA GIF (`orsus-memory-v3-demo.gif`), and **36/37 live v3 Ch. 23.9 + Ch. 24 lifecycle PASS** (`lifecycle_results_v3_gemini.json`, `deletion_leak_rate = 0.0`, `CH24-E2E-FULL = PASS`, 1/37 `LC-04-POS` historical literal miss disclosed; Wave 2 `lifecycle_results_gemini.json` 37/37 & Wave 1 `lifecycle_results.json` 36/37 archived untouched).
  - **Axis C (Empirical Task Effectiveness — Frozen `evaluation_plan_v4_gemini.yaml` `SHA-256: 883004c4687b66b2d301504390d2bac05d441de1c9761dcd0befcc1a8ee7cc60`, `$11.7611` across 10 held-out runs, 0 errors)**: **`effectiveness_demonstrated` on pooled (`N=120 / 48 cl`) and long-horizon (`>64k`, `N=58 / 22 cl`) memory effectiveness** (Wave 1 `3a4b2062...` & Wave 2 `fd99e90a...` archives preserved untouched):
    - **Pooled All 6 Held-Out Suites (`N=120`)**: Orsus v3 PG17 **`0.704`** vs `B0 = 0.142` (`+56.3pp`, `p < 0.0001`), vs `B2 MemCell RAG = 0.529` (`+17.5pp`, `p = 0.0008`), vs `B8 65k Long-Context = 0.563` (`+14.2pp`, `p = 0.0498`), `-88%` reader tokens (`9,435` active facts / `250` invalidated / `197` Mental Models).
    - **Pooled Long-Horizon `>64k` (`N=58`)**: Orsus v3 PG17 **`0.681`** vs `B2 = 0.414` (`+26.7pp`, `p = 0.0136`), vs `B8 = 0.371` (`+31.0pp`, `p = 0.0108`), `-90%` reader tokens (`LongMemEval-S`: `0.806` PG / `0.750` Embedded, `MRR = 0.858`, `-92.4%` tokens; `MAB AR 2×197k`: `0.900` vs `B8 = 0.250`, `+65.0pp`, `p_Holm < 0.0001`, `-92.2%` tokens, `0%` false abstention; `LoCoMo`: `0.667` PG / `0.683` Embedded, `+15.0pp` vs `B2`, `-87.9%` tokens; `MAB CR`: `0.350`, `mh_32k = 0.50`, `+25.0pp` vs `B2`, `-79.7%` tokens; `zh_heldout`: `0.950` PG = `0.950` Embedded).
    - **PG17 vs Release Embedded `node:sqlite` Parity (`N=68 / 32 cl`)**: Embedded **`0.7794`** vs PG17 **`0.7868`** (`diff = -0.74pp`, 95% CI `[-0.056, +0.035]`, `p = 0.8806` — statistical parity).
    - **Explicit Per-Suite Power Caveat**: Under strict 6-way Holm-Bonferroni correction vs `B2` (`alpha/6 = 0.0083`), `1/6` suite (`mab_AR`, `p_Holm < 0.0001`) clears individually while `locomo` (`+15.0pp`, `p_raw = 0.038`, `p_Holm = 0.189` at `k=6`) and `mab_CR` (`+25.0pp`, `k=2`) are cluster-size-limited.
