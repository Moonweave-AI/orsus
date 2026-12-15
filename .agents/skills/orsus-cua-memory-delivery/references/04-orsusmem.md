# 04 orsusMem: the newest memory engine, truly used

orsusMem is the Orsus Agent Memory system: schema `memory-system.v3`, pipeline `pipeline.v9`. This chapter says what it is, how the product uses it today, what "truly used" means, and the work to get there.

Paths are in the product checkout. Line numbers were taken on 2026-12-15 from the uncommitted working tree; re-check them after the Q1 baseline commit.

## Contents

- [Sources to read](#sources-to-read)
- [What the engine is](#what-the-engine-is)
- [Services and API](#services-and-api)
- [Configuration](#configuration)
- [How the product uses it today](#how-the-product-uses-it-today)
- [What "truly used" means](#what-truly-used-means)
- [Work packages](#work-packages)
- [Memory UI alignment](#memory-ui-alignment)
- [Quality gates and evaluation](#quality-gates-and-evaluation)

## Sources to read

| Read | Why |
|---|---|
| `memory-system/docs/ORSUS_MEMORY_ULTIMATE_REFERENCE_EN.md` | The consolidation mandate and claimed state. Treat its counts and scores as claims until a gate reproduces them. |
| `memory-system/docs/RUNBOOK_AND_ARCHITECTURE.md` | Architecture, REST contracts, operations. Its "v8" wording is stale. |
| `docs/subsystems/memory.md` (and `.zh.md`) | Product-level semantics: trust, kinds, invalidation and actors, the Cordis API |
| `packages/experimental/memory/src/engine-types.ts` | `OrsusMemoryEngineService` and every request and response type |
| `packages/experimental/memory/src/index.ts` | `MemoryService` (`ctx.memory`) and the Cordis service typing |
| `packages/experimental/memory-pipeline/src/cordis-bridge.ts`, `src/config.ts`, `README.md` | The plugin, its Config and defaults (the code wins over the README) |
| `packages/experimental/tool-memory/src/tools.ts`, `mcp-bridge.ts`, `README.md` | Model-facing tools and the MCP bridge |
| `packages/experimental/client-ui-knowledge/src/controller.ts`, `src/client/` | Memory Studio |
| `docs/upgrade-guide/v0.1.0-beta.1/memory-*` | Nineteen guides describing what changed and what was retired |
| `memory-system/eval/README.md`, `memory-system/eval/*.freeze.json` | Evaluation protocol and frozen plans |
| `apps/desktop/scripts/memory-release-smoke.mjs`, `.github/workflows/memory-release-matrix.yml` | Release smoke and its CI matrix |

## What the engine is

- **Four primitives.** Retain, Reflect, Recall and Compose.
- **Layers.**
  - L0: lossless discourse units with exact code-point offsets.
  - L1: episodic narratives.
  - L2: bitemporal assertions with entity incidences.
  - L3: community summaries and a rolling scope summary, shown as Mental Models.
  - MemCells, passages and trajectories stay in the storage port.
- **Mental Models.** Five kinds: profile, entity, topic, timeline and environment.
- **Retain.** Ingest commits the observation, its source spans and durable jobs in one transaction. A background worker derives facts in sequence per Session, in checkpointed windows with source receipts. Without a configured model the derivation fails as `LLM_NOT_CONFIGURED`, and the source stays searchable.
- **Facts are bitemporal.** `validFrom/validTo` is when something was true; `recordedFrom/recordedTo` is when we knew it. Supersession never destroys. Reconciliation uses ADD, UPDATE, EXTENDS, INVALIDATE and NOOP. Conflicts carry an epistemic status.
- **Recall is source-first.** It runs dense, BM25, temporal and graph discovery; then a cross-encoder rerank; then a bounded evidence-gap loop.
- **Compose.** Selects under a token budget with source receipts and a final read gate.
- **Forgetting with closure.** It purges recursively, applies a deletion epoch and a read barrier, and leaves tombstones. Forgotten memory never comes back on backup restore. Facts with independent support are revalidated.
- **Storage.**

  | Mode | What it is | Requirements |
  |---|---|---|
  | Embedded (default) | `node:sqlite` with FTS5 and an angular dense index | No Docker, no Python |
  | PostgreSQL (optional) | PostgreSQL 17 + pgvector + ParadeDB BM25, row-level security through a non-BYPASSRLS `memory_app` role | A database the owner runs |

- **Local model tiers.**

  | Tier | Contents |
  |---|---|
  | `tier0_zero_download` | Lexical search only |
  | `tier1_eco` | Qwen3-Embedding-0.6B Q4_K_M, about 378 MiB |
  | `tier1_balanced` | Q8_0 embedding plus bge-reranker-v2-m3 |

  The runtime is a managed `llama.cpp` for six OS and architecture targets (`memory-models`). The Python worker in `memory-system/model-worker` is for development and evaluation only.
- **Isolation.** Orsus scopes map to engine namespaces:

  | Orsus scope | Engine namespace |
  |---|---|
  | session | `session:` |
  | agent | `agent_private:` |
  | project | `project:` |
  | space | `team:` |
  | global | `user:` |

  Each resident is its own principal, and its default scope is its agent scope.
- **Hard rules of the engine.** One LLM-native engine; no local-only fallback; no semantic gates written as code. `python3 memory-system/scripts/check_no_hardcoding.py --check` enforces them.

## Services and API

The plugin `memory-pipeline` (`cordis-bridge.ts`) registers:

- `ctx.memory`, the `MemoryService` surface implemented by an adapter over the pipeline: recall, compile, remember, correctFact, listFacts, pin, pause, procedures, edges, episodes and extraction;
- `ctx.memoryEngine`, `OrsusMemoryEngineService`;
- `ctx.memoryExtractionEvidence`.

`OrsusMemoryEngineService` (line numbers in `engine-types.ts`):

| Method | Line | Meaning |
|---|---|---|
| `getBitemporalHistory` | 498 | A fact's version chain and source observations |
| `queryFactsAsOf` | 515 | Facts true at `validAt`, optionally as known at `recordedAt` |
| `listConflicts` | 532 | Open conflicts: existing versus candidate, with citations |
| `resolveConflict` | 540 | `keep_fact`, `invalidate_fact` or `supersede_with_statement` |
| `listProceduralSkills` | 551 | Learned procedures: preconditions, steps, postconditions, failure signals, recovery, environment fingerprint, status |
| `reviewProceduralSkill` | 559 | Approve, reject or deprecate a procedure |
| `searchWithEvidenceGaps` | 570 | Evidence, counter-evidence, source evidence, reader receipt, unresolved gaps, chronological chains |
| `forgetWithClosure` | 587 | Delete by observation, episode, fact or scope; returns a receipt with counts, revalidated survivors, read barrier and backup notice |
| `getEngineStatus` | 593 | Storage mode, model bindings, local model, doctor, token use, migration |
| `updateEngineSettings` | 600 | Storage mode, PostgreSQL URL, per-role model overrides, experimental switches |
| `testPostgresConnection` | 607 | ok, latency, detail |
| `downloadLocalModelPack` / `cancelLocalModelDownload` / `unloadLocalModelPack` | 615 / 628 / 635 | Tier 1 packs |
| `runDoctor` / `repairEngine` | 641 / 649 | Health report and remediation |
| `createBackup` / `restoreBackup` | 656 / 663 | Backups; restore replays tombstones |
| `listMentalModels` / `triggerReflect` | 673 / 688 | Summaries and refreshing them |
| `flushSession` | 700 | Turn pending turns into memory and reconcile now |

The REST protocol (development and self-hosting) is listed in the runbook. Examples:

- `/v1/observations`
- `/v1/memory:search`
- `/v1/context:build`
- `/v1/memories:forget`
- `/v1/sessions:flush`
- `/v1/health/ready`

## Configuration

The Config schema is in `cordis-bridge.ts`, and the defaults are in `memory-pipeline/src/config.ts`.

| Key | Default | Notes |
|---|---|---|
| `storageMode` | `embedded` | `postgres` needs `postgresUrl` |
| `path` | `<ORSUS_HOME>/memory/agent-memory.sqlite` | |
| `legacySqlitePath` | `<ORSUS_HOME>/memory.sqlite` | Migrated on first start |
| `postgresUrl` | — | Non-superuser without BYPASSRLS; bad URLs fail at load |
| `llmRoleOverrides` | follow Orsus | router, writer, resolver, judge, answer, each `provider/model` from the catalog |
| `localModelDir` | `<ORSUS_HOME>/models/memory` | |
| `pipeline.retain.window_target_tokens` / `window_max_tokens` | 6000 / 12000 | |
| `pipeline.retain.max_parallel_windows` | 8 | |
| `pipeline.reflect.consolidation_trigger_tokens` | 24000 | |
| `pipeline.recall.rerank_candidates` | 96 | |
| `pipeline.recall.max_context_tokens` | 48000 | |
| `pipeline.recall.max_gap_rounds` | 3 | |
| `pipeline.runtime.llm_deadline_ms` / `rerank_deadline_ms` | 180000 / 15000 | |
| `pipeline.maintenance.archive_inactive_days` | 90 | |
| `experimental.graphPprEnabled`, `bitemporalViewEnabled` | true, true | |

The organization layer (`packages/experimental/org-system-profile/cordis.patch.yml`) sets embedded mode, the paths and the local model directory.

## How the product uses it today

| Area | Today | Gap |
|---|---|---|
| Composition | Desktop default bundles include the organization layer, which loads `memory-pipeline`, `tool-memory` and `client-ui-knowledge` | The legacy `memory-sqlite` still ships in the desktop runtime package set |
| Model tools | `memory_recall`, `memory_remember`, `memory_request_forget`, `memory_consolidate` call `ctx.memory` | No as-of questions; evidence gaps and receipts are not surfaced to the person; a forget request records a pending item and never reaches `forgetWithClosure` |
| Turn lifecycle | Retain ingests observations; a background worker derives facts | Nothing calls `flushSession` at Session end or idle; verify whether the bridge does it internally |
| People | Memory Studio calls almost every engine method | Heavy UI, label drift ("Mental Models v3"), engine settings inside the page, graph physics in the default flow, `flushSession` unused |
| Conversations | Tool rows show recall and remember as ordinary tools | No quiet memory chips linking to facts |
| Computer use | `cua_compile_skill` records verified GUI trajectories | They do not become reviewable procedures in orsusMem |
| Settings | Engine settings live in a Studio dialog | No Settings › Memory under the avatar menu |
| Docs | Several drifts (chapter 00) | Fix first |

## What "truly used" means

All of these must hold. Items 1–3 and 5–7 are checked at gate G4 and item 4 at gate G6 (chapter 09):

1. Every agent turn in the desktop app recalls through orsusMem, and the composed context with its source receipts is in the logged tool result.
2. Every remember, correct and forget goes through the engine. Corrections use `resolveConflict` or supersession; forgetting uses `forgetWithClosure` after the approval the policy requires.
3. Retained Sessions reach facts without a manual step: flush at Session end and after idle; never blocking a reply.
4. Conflicts, procedures, summaries and history are visible and actionable in the Memory page, and every action calls the engine.
5. Computer-use procedures and the person's "how you like things done" live in orsusMem and are recalled in full-screen runs.
6. No second memory store is loaded in the shipped desktop app.
7. The engine's own gates pass in CI: release smoke on six targets, no-hardcoding, ledgers and config catalog.

## Work packages

**MM-1 Tools on the full engine** (`tool-memory`, `memory-pipeline`)

- `memory_recall`:
  - optional `asOf` (`validAt`, `recordedAt`) and `withGaps`;
  - results carry the composed context, source receipts and unresolved gaps;
  - result metadata lists fact ids for chips.
- `memory_remember` returns the retain receipt.
- `memory_request_forget` becomes a forget request that, once approved through the Inbox, calls `forgetWithClosure` and logs the receipt.
- Keep trust and taint rules exactly as documented in `tool-memory/README.md`: stored trust is the least trusted input and never above `internal`; `verified` only through human confirmation.
- Update the recorded-session snapshot `snapshots/session/memory-tools` and the SDK expected outputs if events change.

**MM-2 Retain lifecycle** (`memory-pipeline`, Session lifecycle extension point)

- Find whether the bridge flushes on Session close. If not, subscribe to the Session close and idle lifecycle events and call `flushSession` asynchronously with a deadline.
- Report failures as a quiet Memory health line, never as a turn failure.
- Fake-clock tests for idle flush; e2e that a fact derived from turn N is recallable in a new Session.

**MM-3 Memory chips data** (`tool-memory`, `client/ui-tool` presenters)

- Pure presenters turn `memory_recall` and `memory_remember` results into chips: "Recalled 3 facts" and "Remembered: …".
- A click opens the fact in the Memory page overlay.

**MM-4 Preferences for computer use** (`screen-session`, settings, `memory-pipeline`)

- "How you like things done" in Settings › Computer use is stored as pinned preference facts in the person's global scope. Editing supersedes; clearing forgets with closure.
- At screen session open, a context provider recalls those preferences and the person's profile summary, and injects them as logged context.
- Remove any plain-settings path that would bypass memory.

**MM-5 Procedures learned from computer use** (`cua`, `memory-pipeline`)

- When `cua_compile_skill` records a verified trajectory, ingest it as a procedural skill candidate with an environment fingerprint: OS, app identity and version, display scale. Use the engine's trajectory and procedure path: find it in `memory/src/index.ts` (procedures) and the pipeline storage port; do not add a parallel store.
- Candidates appear in Needs review. Approved procedures are recalled for matching tasks and used by teach and do.
- Track successful replays as support runs and failures as counterexamples.

**MM-6 One store** (`apps/desktop` package set, `memory-sqlite`)

- Find how `memory-sqlite` enters the desktop runtime package set. That set is generated, not hand-written: it appears in the build output `apps/desktop/.desktop-build/development/project/desktop-runtime.json`, which is produced through `apps/desktop/src/core-package-set.ts`, `apps/desktop/scripts/prepare-installed-update-runtime.ts` and the release families in `scripts/release/`.
- Remove `memory-sqlite` from that set unless the legacy migration needs it at runtime. If it does, load it only inside the migration step. Update `scripts/gen-doc-graphs.ts` and `scripts/release/families.spec.ts` if they list it.
- Keep `memory-release-smoke.mjs` covering migration from a seeded legacy database.
- Write an upgrade guide.

**MM-7 Better search on this computer** (`memory-models`, Settings › Memory)

- Settings offers Off (Tier 0), Eco and Balanced. Downloads show progress and can be cancelled, are checksummed from the pinned manifest, and are stored under `localModelDir`.
- Eco and Balanced use separate embedding spaces (upgrade guide `memory-local-model-space`). Switching reindexes in the background, with progress shown on the health line.

**MM-8 PostgreSQL for teams and self-hosting** (settings, docs, `memory-system/infra`)

- Settings › Memory › Storage: "On this computer", or "PostgreSQL" with a URL field and Test connection. Switching explains migration and keeps the old store until verified.
- Self-hosting documentation:
  - `memory-system/infra/docker-compose.yml` (image `paradedb/paradedb:0.28.0-pg17`, port 5439);
  - the roles (`memory_migrator`, `memory_app`, `memory_readonly`);
  - `backup.sh` and `restore_with_tombstones.sh`.

**MM-9 Engine gates in CI and docs** (`memory-system`, `docs/config-catalog.md`, READMEs)

- Classify `memory-pipeline` as a plugin with Config in the catalog and regenerate it.
- Regenerate the README defaults from `config.ts`.
- Replace "v8" in the runbook.
- Fix the "Mental Models v3" label.
- Mark `memory-system/progress.json` historical.
- Make sure `memory-release-matrix.yml` triggers on every package this delivery touches in memory.

## Memory UI alignment

Chapter 01 has the experience and chapter 05 the client work. The binding points:

- Design in the lab first (MU-1). There is no memory design today; the lab route `#/memory` is a stub.
- Every UI action calls exactly one engine method, as chapter 01 maps. Every engine capability that matters to a person has exactly one home:
  - Remembered;
  - Needs review;
  - History;
  - the Health line;
  - Settings › Memory.
- Check the client port (`client-ui-knowledge/src/client/port.ts`) exposes every method the new UI calls. It marks several as optional today.
- Keep the Studio's locale content (`src/client/locales.ts`, English and Chinese) as the source for strings, and rename to the plain words in chapter 01.
- Performance diagnostics exist in `apps/web/tests/memory-studio.perf.ts`. Keep the new page within the budgets in chapter 06.

## Quality gates and evaluation

Keyless and required for every memory change:

- `pnpm run test` (memory packages);
- `pnpm run test:snapshot -t memory`;
- `python3 memory-system/scripts/check_no_hardcoding.py --check`;
- `node memory-system/scripts/memory-ctl.mjs check-coverage`;
- `node apps/desktop/scripts/memory-release-smoke.mjs`.

Evaluation:

- The frozen plans in `memory-system/eval/` are fixed. Never edit a frozen plan; add a new version-named plan instead.
- Reported results so far are claims to reproduce:
  - frozen v4 pooled accuracy 0.704 against 0.142 without memory and 0.563 with long context;
  - LongMemEval-S 0.806 on PostgreSQL and 0.750 embedded;
  - LoCoMo about 0.67–0.75;
  - Conflict Resolution 0.350, the weakest suite.
- Paid evaluation runs wait for the owner's cap (Q2). Within the cap, the first run to make is a regression check of the shipped embedded configuration on the frozen v5 plan subset. Do it before and after MM-1, so tool changes do not lower recall quality.
- Conflict resolution is the weakest area and drives the Needs review queue. Track the MAB Conflict Resolution score as the memory quality metric for this delivery.
