# Memory

English | [中文](memory.zh.md)

The experimental memory Service Definition stores what a resident knows as valid-time facts and episode summaries. This page records the shared types and semantics from [`packages/experimental/memory/src/types.ts`](../../packages/experimental/memory/src/types.ts) and [`semantics.ts`](../../packages/experimental/memory/src/semantics.ts), and [`compile.ts`](../../packages/experimental/memory/src/compile.ts); the [Resident agents Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) owns the decisions. `ctx.memory` is an abstract service: providers store and index, and consumers recall and write.

## Identities

`FactId` and `ResidentId` are [branded](core.md#branded-ids) strings. A `FactId` is unique across residents and stays valid after its fact is invalidated, because invalidation never deletes a row. `ResidentId` is declared in this package under the brand name `ResidentId` instead of being imported, because the resident package depends on memory and an import back would form a package cycle; values from either declaration are interchangeable. The principal of a `human` actor is a plain `string`.

## Facts and trust

A fact holds from `validFrom` inclusive until `invalidAt` exclusive. Every fact names the Session event it was derived from and carries one trust level.

```ts type-equiv
/**
 * How far the origin of a fact is trusted, from most to least trusted.
 *
 * - `verified`: confirmed by a human or read from a system of record.
 * - `internal`: derived from content the harness itself produced or an owner supplied, such as the resident's own
 *   work turns.
 * - `untrusted`: derived from content the harness did not author or verify, such as fetched pages and inbound
 *   messages. Recall down-weights and marks these facts, and they cannot alone justify an action above L1.
 */
type Trust = 'verified' | 'internal' | 'untrusted'
```

`recall` sets `untrustedMarker` on `untrusted` facts. The pipeline provider preserves the retrieval rank across trust levels. `minTrust` admits facts at that level or more trusted; omitted, it admits every level. The `memory_remember` tool stores a fact at the least trusted of the turn's admitted inputs and the tool results the call cites, never above `internal`; a `memory_recall` bundle whose `trustFloor` is `untrusted` marks the turn untrusted, which caps its autonomy at L1. `verified` is reached only through `confirmFact`, which replaces a current fact with a `verified` copy after a human approved it.

```ts type-equiv
/** The Session event a fact was derived from; every memory write names one. */
interface MemorySource {
  readonly session: SessionId
  /** Sequence number of the event within {@link session}. */
  readonly seq: number
}
```

```ts type-equiv
/**
 * One fact to remember for a resident.
 *
 * `validFrom` is when the statement became true in the world, not when it was written. A provider records the write
 * time separately and never lets a write alter an existing fact's statement.
 */
interface MemoryWrite {
  readonly resident: ResidentId
  /** Target scope in the 5-layer hierarchy; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  /** Memory record kind; defaults to `fact`. */
  readonly kind?: MemoryKind | undefined
  readonly statement: string
  /** Names the statement is about; providers match entities exactly, case-insensitively. */
  readonly entities: readonly string[]
  /** Explicit subject and single-valued predicate; both are required for conflict detection. */
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly validFrom: Date
  readonly source: MemorySource
  readonly trust: Trust
  /** Whether the fact starts pinned (Mnemosyne Protected) in the Memory Explorer and prompt priority. */
  readonly pinned?: boolean | undefined
  /** Optional bi-temporal entity-relation edges linked to this fact. */
  readonly relations?: readonly MemoryRelationLink[] | undefined
  /** Optional custom tags for Mem0/OpenMemory categorization and filtering. */
  readonly tags?: readonly string[] | undefined
  /** Optional flat key-value metadata attached to the fact. */
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
  /** Optional harness/client attribution id (defaults to `'orsus'`, e.g. `'mcp'`, `'codex'`, `'antigravity'`). */
  readonly clientId?: string | undefined
  /** Optional Space identifier associated with this write for lifecycle and governance auditing. */
  readonly spaceId?: string | undefined
  /** When true, treat this write as an explicit retraction/negation targeting matching active facts in the scope. */
  readonly retract?: boolean | undefined
  /**
   * An earlier fact that this one replaces. `remember` requires the same resident; `recordFact` requires the same
   * write scope and permits other contributors only in shared scopes. The provider invalidates it at {@link validFrom}
   * as part of the same write, with the system actor and job `supersession`. The write must be at least as trusted
   * as the replaced fact; otherwise the provider rejects it with `MEMORY_FORBIDDEN`.
   */
  readonly supersedes?: FactId | undefined
}
```

```ts type-equiv
/** A stored fact as listed, without any query-relative score. */
interface MemoryFact {
  readonly id: FactId
  readonly statement: string
  readonly entities: readonly string[]
  /** Explicit subject and single-valued predicate; both are required for conflict detection. */
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  /** Scope layer and id when scoped beyond the legacy resident default. */
  readonly scope?: MemoryScope | undefined
  /** Record kind (`fact`, `preference`, `episode`, or `procedure`). */
  readonly kind?: MemoryKind | undefined
  /** Whether the fact is pinned (Mnemosyne Protected) by a human or workflow. */
  readonly pinned?: boolean | undefined
  /** Whether the fact is paused (OpenMemory Paused) and excluded from prompt injection and recall. */
  readonly paused?: boolean | undefined
  /** Instant when the fact was paused, when paused. */
  readonly pausedAt?: Date | undefined
  /** Number of recorded recalls that surfaced this fact. */
  readonly accessCount?: number | undefined
  /** First instant at which the fact holds. */
  readonly validFrom: Date
  /** Optional explicit end of reality validity; absent while still open-ended. */
  readonly validTo?: Date | undefined
  /** First instant at which the fact no longer holds; absent while it has not been invalidated. */
  readonly invalidAt?: Date | undefined
  /** Instant when this fact version was recorded in knowledge storage. */
  readonly recordedFrom?: Date | undefined
  /**
   * Instant when this fact was first recorded, before a later revision gave it an end or confirmed it. Set by
   * {@link MemoryService.getFactHistory} of engines that keep revisions.
   */
  readonly firstRecordedFrom?: Date | undefined
  /** Instant when knowledge of this version was superseded or retracted; absent while current. */
  readonly recordedTo?: Date | undefined
  /** Epistemic status tracked by bitemporal engines (`supported`, `disputed`, `superseded`, `invalidated`). */
  readonly epistemicStatus?: MemoryEpistemicStatus | undefined
  /** Monotonic version revision number when persisted by a versioned engine. */
  readonly revision?: number | undefined
  /** Instant when the fact was soft-archived, if archived. */
  readonly archivedAt?: Date | undefined
  /** Direct predecessor fact id when this fact superseded an earlier version. */
  readonly supersedesFactId?: FactId | undefined
  /** Optional custom tags attached to the fact. */
  readonly tags?: readonly string[] | undefined
  /** Optional flat key-value metadata attached to the fact. */
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
  readonly source: MemorySource
  readonly trust: Trust
}
```

```ts type-equiv
/** A fact returned by {@link MemoryService.recall} with its query-relative rank. */
interface MemoryItem extends MemoryFact {
  /** Provider's relevance score. Larger is more relevant within one result. */
  readonly score: number
  /** True exactly when {@link trust} is `untrusted`; consumers must show or forward the marker with the statement. */
  readonly untrustedMarker: boolean
}
```

## As-of recall

```ts type-equiv
/** A recall request as callers write it; omitted fields take the defaults in {@link RecallSpec}. */
interface RecallQuery {
  readonly resident: ResidentId
  /** Optional single scope to query; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  /** Ordered hierarchical scopes to search (e.g. `session -> agent -> project -> space -> global`). */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Restrict recalled records to these scope layers. */
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  /** Restrict recalled records to these kinds. */
  readonly kinds?: readonly MemoryKind[] | undefined
  /** Free text matched against statements. */
  readonly text: string
  /** Entity names offered for exact fact lookup. */
  readonly entities?: readonly string[] | undefined
  /** The instant to evaluate facts at. Defaults to the current time. */
  readonly asOf?: Date | undefined
  /**
   * Knowledge cutoff: only facts and invalidations the provider had recorded by this instant count, so a fact learned
   * after `asOf` with an earlier `validFrom` stays hidden. Defaults to the resolved `asOf`, so an as-of query never
   * sees later knowledge; pass a later instant to ask what held at `asOf` according to what is known by then.
   */
  readonly recordedBy?: Date | undefined
  /** Maximum number of items returned; a positive safe integer. */
  readonly limit: number
  /** Least trusted level admitted. Defaults to `untrusted`, which admits every fact. */
  readonly minTrust?: Trust | undefined
  /**
   * Whether the provider records that the returned facts were used, which a provider may count against their
   * decay. False asks it to change no stored state. Defaults to true.
   */
  readonly recordUse?: boolean | undefined
  /** Optional harness/client attribution id logged on `RECALL` lifecycle events (defaults to `'orsus'`). */
  readonly clientId?: string | undefined
  /** Aborted when the caller stops waiting. A provider should then stop working and may reject. */
  readonly signal?: AbortSignal | undefined
  /** Time in milliseconds after which the caller stops waiting, for a provider that can bound its own work. */
  readonly deadlineMs?: number | undefined
  /**
   * Whether the search may ask a language model, for example which time span the text means. Each question takes
   * seconds, so a search that a prompt waits for passes false. Defaults to true.
   */
  readonly modelSteps?: boolean | undefined
}
```

```ts type-equiv
/** A {@link RecallQuery} with every default applied; providers search with this value. */
interface RecallSpec {
  readonly resident: ResidentId
  readonly scope?: MemoryScope | undefined
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  readonly kinds?: readonly MemoryKind[] | undefined
  readonly text: string
  readonly entities: readonly string[]
  readonly asOf: Date
  readonly recordedBy: Date
  readonly limit: number
  readonly minTrust: Trust
  readonly recordUse: boolean
  readonly clientId?: string | undefined
}
```

`resolveRecallQuery` turns a `RecallQuery` into a `RecallSpec` with `asOf`, `recordedBy` (default `asOf`), `entities`, `minTrust`, and `recordUse` filled in, and rejects a `limit` that is not a positive safe integer and an invalid `asOf` or `recordedBy`. The pipeline provider returns eligible facts in retrieval order and uses the caller’s original timestamp fields to distinguish current reads from explicit time slices. Providers that calculate their own scores can use `scoreFact` and `selectRecall`.

`selectRecall` keeps an item only when `validFrom <= asOf` and (`invalidAt` is absent or `invalidAt > asOf`), and its trust meets `minTrust`. It orders items by descending `score`, then later `validFrom`, then smaller `FactId`, and keeps at most `limit`. A recall with a past `asOf` therefore returns a fact that was later invalidated, and a recall at or after `invalidAt` does not.

Time has two axes. `asOf` selects a validity instant and `recordedBy` selects the knowledge cutoff: a fact the provider recorded after it is hidden even when its `validFrom` is earlier, and an invalidation recorded after it is ignored. With the default cutoff an as-of query reproduces what the memory knew then, so a backtest cannot look ahead; a later `recordedBy` asks what held at `asOf` according to what is known by then.

## Invalidation and actors

`invalidate(id, at, reason, actor)` sets `invalidAt` to `at`, which may be past or future and must not precede `validFrom`. The first invalidation is kept. A `MemoryWrite` that carries `supersedes` invalidates the named fact at its own `validFrom` in the same step, only when the write is at least as trusted as the named fact.

The Orsus Retain pipeline can retain source passages and report a partial result when an extracted change cannot be committed. Its [package reference](../../packages/experimental/memory-pipeline/README.md) explains source receipts and reconciled writes.

`correctFact(resident, fact, at, reason, actor)` is the human correction path. It invalidates the fact only when it belongs to the addressed resident and holds at `at`, in one update, and reports missing, foreign, and already invalid facts with the same `MEMORY_FACT_NOT_FOUND` error. Correcting a fact that already has a scheduled future `invalidAt` overwrites that earlier invalidation and its attribution. The corrected fact is absent from `recall` and `listCurrent` from `at` on.

`confirmFact(resident, fact, at)` is the human confirmation path. It replaces a current fact of the addressed resident with a copy at trust `verified` valid from `max(at, fact.validFrom)` (clamped so clock skew cannot reject a human approval), with the same statement, entities, and source; the original is invalidated at that same instant as a supersession. It finds the fact through `listCurrent`, so every provider supports it, and it reports a missing, foreign, or inactive fact with `MEMORY_FACT_NOT_FOUND`. `leastTrusted(levels)` combines the trust of several origins into the trust of a derived fact.

```ts type-equiv
/** Who invalidated a fact; recorded with the invalidation. */
type MemoryActor =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: ResidentId }
  | { readonly kind: 'system'; readonly job: MemorySystemJob }
```

```ts type-equiv
/** Provider-internal jobs that invalidate facts: nightly consolidation and replacement by a superseding write. */
type MemorySystemJob = 'consolidation' | 'supersession'
```

`formatActor` renders an actor as `human:<principal>`, `agent:<resident>`, or `system:<job>`. An agent actor may invalidate only its own resident's facts.

## Listing, episodes, and consolidation

`MemoryListQuery` limits the visible revisions by scope, time, literal text, trust, kind and controls before pagination. The cursor follows descending validity time and ascending fact ID. A paused memory remains inspectable but is excluded from recall. `MemoryFactHistory` follows visible revisions in the same scope and stops at withdrawn evidence. [Workspace sync](../../packages/experimental/client-ui-knowledge/README.md#memory-explorer) records authorized sources separately from model extraction.

`listCurrent` returns facts that hold now, ordered by later `validFrom` then smaller `FactId`. Its page request names the last item of the previous page in `after`; the order does not depend on the listing instant, so the cursor stays valid when a listed fact is invalidated between pages.

```ts type-equiv
/** A forward page request over an ordered fact list. */
interface MemoryPageRequest {
  /** Maximum number of items in the page; a positive safe integer. */
  readonly limit: number
  /** The last item of the previous page. Absent for the first page. */
  readonly after?: FactId
}
```

```ts type-equiv
/** One page of an ordered fact list. */
interface MemoryPage<T> {
  readonly items: readonly T[]
  /** The `after` value that continues the list; absent when this page is the last. */
  readonly next?: FactId
}
```

```ts type-equiv
/** A commitment extracted from an episode; the resident's commitment ledger, not memory, is its system of record. */
interface EpisodeCommitment {
  /** Counterparty as extracted, before resolution to a member. */
  readonly to: string
  readonly what: string
  readonly due?: Date
}
```

```ts type-equiv
/** A summary of a contiguous event range of one Session. */
interface MemoryEpisode {
  readonly resident: ResidentId
  /** Scope in the 5-layer hierarchy; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  readonly session: SessionId
  /** First summarized event sequence number, inclusive. */
  readonly fromSeq: number
  /** Last summarized event sequence number, inclusive. */
  readonly toSeq: number
  readonly summary: string
  readonly commitments: readonly EpisodeCommitment[]
  /**
   * Trust of the content the summary was derived from. Omitted means `internal`: the resident's own work turns.
   * A provider stores the level and weights `untrusted` episodes like `untrusted` facts at compile.
   */
  readonly trust?: Trust | undefined
}
```

`recordEpisode` stores the summary of the event range `fromSeq` to `toSeq` of one Session. The extracted commitments travel with the episode; the resident's commitment ledger is their system of record.

```ts type-equiv
/** The creation-time range a consolidation pass covers: from inclusive, to exclusive. */
interface ConsolidationWindow {
  readonly from: Date
  readonly to: Date
}
```

```ts type-equiv
/** What one consolidation pass changed. */
interface ConsolidationReport {
  readonly resident: ResidentId
  readonly window: ConsolidationWindow
  /** Number of duplicate facts folded into a surviving fact. */
  readonly merged: number
  /** Facts invalidated because a newer fact contradicts them. */
  readonly invalidated: readonly FactId[]
  /** Number of unused facts whose recall weight was reduced. */
  readonly decayed: number
  /** The resident's regenerated self-summary; absent when the pass did not write one. */
  readonly selfSummary?: string | undefined
  /** Persisted run id when logged to `consolidation_runs`. */
  readonly runId?: ConsolidationRunId | undefined
  /** Number of high-utility facts promoted to a broader scope layer. */
  readonly promoted?: number | undefined
  /** Unresolved contradictions detected during consolidation for human review. */
  readonly contradictions?: readonly MemoryContradiction[] | undefined
  /** Human-readable summary of consolidation changes. */
  readonly summary?: string | undefined
}
```

An extraction joins one episode, its facts, and an extraction id. A supporting provider commits the batch atomically and returns the fact ids. The same id and input return the same receipt. Reusing an id with different input fails.

## Compiled recall

`compile(query, { asOf?, recordedBy?, tokenBudget })` replaces a ranked list with one bundle: the facts and episode summaries that fit a token budget, the contradictions among the returned facts, and the least trusted level present.

| Bundle field | Meaning |
|---|---|
| `facts` | `MemoryItem` values in rank order. Every member of a returned contradiction is among them, with score `0` when it was not itself a match. |
| `episodes` | Episode summaries recorded at or before `recordedBy`, ranked by text match, `untrusted` ones weighted like `untrusted` facts. |
| `contradictions` | `MemoryContradiction` values: `entity`, `predicate`, the `preferred` fact id, and the ids of all members. |
| `trustFloor` | The least trusted level among the returned evidence; `verified` for an empty bundle. A consumer that taints a turn by recalled trust reads this field. |
| `tokens`, `omitted` | Estimated tokens used, and the number of facts, contradictions, and episodes dropped because they did not fit. |
| `sourceEvidence` | Optional, verbatim source spans displayed in a pipeline Context Pack. A span identifies the source observation, scope, and content hash. It carries Unicode code-point offsets for both the original observation and the displayed excerpt, plus the excerpt digest. |
| `readerReceipt` | Optional. The pack and query IDs, recorded-time cutoff, evidence IDs in display order, and an optional hash of the rendered reader text. |

`resolveCompile` applies the recall defaults and rejects a `tokenBudget` that is not a positive safe integer. A token estimate is `ceil(length / charsPerToken)` of each statement or summary; the provider configures `charsPerToken`. `packBundle` places facts first, each contradiction as one unit with all members, then episodes. A unit that does not fit is dropped whole and later, smaller units are still tried, so `tokens` never exceeds the budget. A fact is never returned without the rest of its contradiction.

`CompileQuery` carries `resident`, `text`, optional `entities`, a candidate `limit` applied to facts and episodes separately, `minTrust`, and `recordUse`; `CompileOptions` carries `asOf`, `recordedBy`, and `tokenBudget`. `MemoryBundle`, `MemoryContradiction`, and `MemoryEpisodeItem` are the result types in [`types.ts`](../../packages/experimental/memory/src/types.ts).

## Contradictions

A fact with both `entity` and `predicate` states one single-valued relationship; the two are compared after Unicode normalization, whitespace collapse, and case folding. A write that states something else about a relationship closes the current older facts of that relationship at its own `validFrom` only when its trust is at least as high as theirs, with the system actor `supersession`. A newer, at-least-as-trusted fact that already exists ends a backdated write where it begins. When the new fact is less trusted, both facts stay current and `compile` reports the conflict.

`preferred` is the most trusted member, then the one valid from the latest instant, then the smaller `FactId`. Consolidation resolves the remaining conflicts, such as those revealed by entity aliases, by the same trust rule. Facts without both fields never conflict, and facts that repeat a statement are duplicates, not contradictions.

## Procedures and notes

`recordProcedure` links a per-resident unique `name` to a learned skill by the skill's `skill` name and stores no skill body. `recordProcedureOutcome` counts a `success` or `failure` with the time it ended, and `listProcedures` returns procedures with their statistics, most recently used first. A `MemoryProcedure` carries its source event and trust like a fact.

With `ctx.memoryEngine`, [CUA recordings](../../packages/experimental/cua/README.md) belong to the bound agent or the current Session. Replay checks approval, scope and the recorded environment. Replacing a procedure with text creates a candidate for review. Executable steps require a recorded trajectory.

`snapshotNotes` stores the text of the agent's notes file (`/home/agent/NOTES.md`) with the instant it was read and a trust level. A snapshot with the same content and trust as the resident's latest adds no row. `latestNotes(resident, asOf)` returns the snapshot taken at or before `asOf`. Notes and procedures are read through these methods, not through `compile`.

## Maintenance

`maintain({ resident, at, notes? })` is one idle-time pass: it snapshots the notes when given, then consolidates every fact and episode created since the resident's previous pass and up to `at`. The provider keeps each resident's window end, so a failed pass is retried over the same window. A scheduler such as the heartbeat `maintain` agenda class calls it within its idle budget. A provider may also run its own nightly job; it is the fallback when no scheduler calls `maintain`.

## Failures

`MemoryError` carries a stable `code` and, when a fact is addressed, `fact`. Every code leaves stored facts unchanged.

| Code | Raised when |
|---|---|
| `MEMORY_INVALID_REQUEST` | A limit, page, date, or window is out of range |
| `MEMORY_INVALID_INTERVAL` | `at` precedes the fact's `validFrom` |
| `MEMORY_FACT_NOT_FOUND` | A fact id, including `supersedes` or `after`, is unknown |
| `MEMORY_FACT_ALREADY_INVALID` | The fact already has an `invalidAt` |
| `MEMORY_FORBIDDEN` | The actor may not change the fact |
| `MEMORY_PROCEDURE_NOT_FOUND` | A procedure id is unknown or belongs to another resident |

## Storage backends and self-hosting

The Orsus profile runs [orsusMem v9](../../packages/experimental/memory-pipeline/README.md) on embedded SQLite at `<ORSUS_HOME>/memory/agent-memory.sqlite`. Startup checks `memory/memory.sqlite` and then `memory.sqlite` in that home. It imports one legacy database (versions 1–8) after backing it up. Use `legacySqlitePath` to choose another source.

Teams and self-hosted deployments can switch to external PostgreSQL 17 with `pgvector`, ParadeDB `pg_search` BM25, and `btree_gist` using [`memory-system/infra/docker-compose.yml`](../../memory-system/infra/docker-compose.yml). The reference container runs `paradedb/paradedb:0.28.0-pg17` on host port `5439` and initializes three roles through [`01-extensions-and-roles.sql`](../../memory-system/infra/init/01-extensions-and-roles.sql): `memory_migrator` for DDL migrations, `memory_app` with `NOBYPASSRLS` and `FORCE ROW LEVEL SECURITY` for tenant-isolated runtime queries, and `memory_readonly` for diagnostics.

In **Settings → Memory**, test the PostgreSQL URL before switching. [TLS and pool settings](../../packages/experimental/memory-pg/README.md) apply to both the probe and the active connection. Switching leaves each store’s data in place. Storage and model selections apply to the current process. A restart reads the startup profile and keeps downloaded packs. Embedded restore replays deletion records before reads resume.

## Local retrieval model packs

`packages/experimental/memory-models` provides three hardware-adaptive local retrieval packs managed through **Settings → Memory** without requiring Python or external model servers.

| Quality tier | Hardware tier id | Included local models | Disk / RAM footprint | Retrieval behavior |
|---|---|---|---|---|
| `Off` | `tier0_zero_download` | None (built-in lexical) | 0 MB / ~0 MB | Instant offline FTS5 BM25 and subword retrieval |
| `Eco` | `tier1_eco` | `Qwen3-Embedding-0.6B` Q4_K_M GGUF | ~395 MB / ~550 MB | Hybrid lexical + dense semantic retrieval for 8 GB hosts |
| `Balanced` | `tier1_balanced` | `Qwen3-Embedding-0.6B` Q8_0 GGUF + `bge-reranker-v2-m3` Q4_0 GGUF | ~1.0 GB / ~1.1 GB | Full dense semantic retrieval + cross-encoder reranking for 16 GB+ hosts |

The [local model manager](../../packages/experimental/memory-models/README.md) verifies downloaded archives and weights against the pinned manifest. Settings distinguishes installed files, active retrieval mode and reindex progress. Built-in lexical retrieval requires no pack. Language-model extraction, reflection and synthesis use the configured Orsus provider.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmemory--memoryservice-abstract-seam"></a>

### `ctx.memory` — `MemoryService` (abstract seam)

Abstract resident memory service. Subclass, implement the abstract methods, and load the subclass as a plugin; it registers as `ctx.memory` (one provider per context).

Facts carry a validity interval: a fact holds from `validFrom` inclusive until `invalidAt` exclusive. Invalidating a fact sets `invalidAt` and keeps the row, so history stays readable and a wrong fact is withdrawn without erasure. Every fact names the Session event it came from and carries a Trust level.

Implementations must honor these semantics:

- recall evaluates facts at `asOf` (default: now) and never returns a fact with `validFrom > asOf` or `invalidAt <= asOf`. It also applies a knowledge cutoff, `recordedBy` (default: `asOf`): a fact the provider recorded after the cutoff is hidden, and an invalidation recorded after it is ignored, so an as-of query never sees later knowledge. Results follow the provider's relevance ranking. `untrusted` facts carry `untrustedMarker: true`, and `minTrust` removes less trusted facts.
- Recall and listing return only the addressed resident's facts. Facts never move between residents.
- remember never alters an existing statement. A write carrying `supersedes` invalidates the named fact at the new fact's `validFrom` in the same atomic step, and only when the new fact is at least as trusted as the named one.
- invalidate never deletes. It rejects with a MemoryError and changes nothing when the fact is unknown, already invalidated, addressed by an agent of another resident, or `at` precedes its `validFrom`.
- correctFact withdraws a currently valid fact of the addressed resident, rejecting missing, foreign, and inactive facts uniformly.
- listCurrent lists facts that hold now in the order of compareListedFacts.
- remember closes a current fact of the same `entity` and `predicate` that states something else, at the new fact's `validFrom`, only when the new fact is at least as trusted. Otherwise both stay current and compile reports the conflict.

The service holds four kinds of memory: facts (remember, recall), episodes (recordEpisode), procedures (recordProcedure), and notes (snapshotNotes). compile reads facts and episodes; procedures and notes have their own reads.

```ts cordis-catalog
/**
 * Find facts relevant to a query, as they held at one instant.
 * @param query - resident, optional scope chain, text, optional entities, instant, limit, and minimum trust.
 * @returns at most `limit` items that hold at the resolved `asOf`, best first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or an invalid `asOf`.
 */
abstract recall(query: RecallQuery): Promise<readonly MemoryItem[]>

/**
 * Recall relevant facts and return the full retrieval pipeline trace alongside them.
 * Providers that compute multi-stage graph/vector scores override this to report exact per-stage breakdowns.
 * @param query - recall request.
 * @returns ranked items and diagnostic trace metadata.
 */
async recallWithTrace(query: RecallQuery): Promise<RecallWithTraceResult>

/**
 * Compile what the resident knows about a query at one instant into a bundle within a token budget.
 * @param query - resident, text, optional entities, candidate limit, and minimum trust.
 * @param options - the instant to evaluate at (default: now) and the token budget.
 * @returns facts and episodes that fit the budget, the contradictions among the returned facts, and the least
 * trusted level present. Every member of a returned contradiction is among the facts.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or `tokenBudget`, an invalid `asOf`, or a
 * provider without compiled recall.
 */
compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle>

/**
 * Compile budgeted 5-layer memory across the canonical `session -> agent -> project -> space -> global` scope chain.
 * @param request - runtime identity coordinates, query text, limits, and token budget.
 * @returns compiled bundle packed within the budget alongside retrieval trace and contradictions.
 */
compileLayered(request: LayeredMemoryCompileRequest): Promise<MemoryBundle>

/**
 * Store one fact.
 * @param write - the fact, its source event, and its trust level.
 * @returns the id of the stored fact.
 * @throws {MemoryError} when `supersedes` cannot be invalidated at `validFrom` (`MEMORY_FACT_NOT_FOUND`,
 * `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or `MEMORY_FORBIDDEN` for another resident's fact, or
 * for a `supersedes` target more trusted than the write); no fact is stored.
 */
abstract remember(write: MemoryWrite): Promise<FactId>

/**
 * Withdraw a fact from recall at an instant, keeping its history.
 * @param id - the fact to invalidate.
 * @param at - the first instant at which the fact no longer holds; it may be in the past or the future.
 * @param reason - why the fact is withdrawn, recorded with the invalidation.
 * @param actor - who withdraws it, recorded with the invalidation.
 * @returns after the invalidation is durable.
 * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND`, `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or
 * `MEMORY_FORBIDDEN`; no fact changes.
 */
abstract invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void>

/**
 * Withdraw one resident's currently valid fact from recall, enforcing resident fact ownership.
 * @param resident - resident that owns the fact.
 * @param fact - fact id to invalidate.
 * @param at - first instant at which the fact no longer holds.
 * @param reason - why the fact is withdrawn, recorded with the invalidation.
 * @param actor - who withdraws it, recorded with the invalidation.
 * @param scopes - scopes authorized for this withdrawal. Omit for resident ownership.
 * @returns after the invalidation is durable.
 * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is inactive.
 */
abstract correctFact( resident: ResidentId, fact: FactId, at: Date, reason: string, actor: MemoryActor, scopes?: readonly MemoryScope[], ): Promise<void>

/**
 * Raise one currently valid fact to `verified` after a human confirmed it. The fact is replaced, at `at` (clamped
 * to at least the fact's `validFrom` so clock skew cannot reject an approval), by a copy with the same statement,
 * entities, and source whose trust is `verified`; the original keeps its history.
 * @param resident - resident that owns the fact.
 * @param fact - fact id to confirm.
 * @param at - requested instant at which the verified copy holds; clamped to at least the fact's `validFrom`.
 * @param scopes - scopes authorized for confirmation. An empty list admits no facts.
 * @returns the id of the verified copy.
 * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is not
 * current; `MEMORY_INVALID_REQUEST` when `at` is an invalid date or the fact has a scheduled end (`invalidAt` in the
 * future), which a verified copy could not keep. Nothing changes.
 */
async confirmFact(resident: ResidentId, fact: FactId, at: Date, scopes?: readonly MemoryScope[]): Promise<FactId>

/**
 * Merge duplicates, invalidate contradicted facts, decay unused facts, promote high-utility items, and refresh the self-summary.
 * @param resident - whose memory to consolidate.
 * @param window - the creation-time range of facts and episodes to examine.
 * @param options - optional scope and promotion settings for sleep-time consolidation.
 * @returns what the pass changed.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the window is empty or reversed.
 */
abstract consolidate( resident: ResidentId, window: ConsolidationWindow, options?: ConsolidationOptions, ): Promise<ConsolidationReport>

/**
 * List the facts that hold now.
 * @param resident - whose facts to list.
 * @param page - page size and continuation.
 * @returns one page ordered by {@link compareListedFacts}.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit`; `MEMORY_FACT_NOT_FOUND` for an unknown
 * `after`.
 */
abstract listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>>

/**
 * Check one resident's fact at the provider's current time without changing memory.
 * @param resident - resident whose fact may be checked.
 * @param fact - the exact fact id.
 * @returns true when the fact belongs to the resident and holds at the sampled time; false for a missing,
 * foreign, future, or invalid fact.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support exact current-fact lookup.
 */
hasCurrentFact(resident: ResidentId, fact: FactId): Promise<boolean>

/**
 * Record the summary of a Session event range.
 * @param episode - the resident, the Session range, the summary, and the extracted commitments.
 * @returns after the episode is durable.
 */
abstract recordEpisode(episode: MemoryEpisode): Promise<void>

/**
 * Publish original durable work events in the owning Resident's private memory before extraction.
 * @param resident - owner established by the Host's retained work thread.
 * @param session - original Session whose authoritative events were read.
 * @param sources - eligible original events in Session sequence order.
 * @param projectSources - queue normal memory derivation when no other writer owns this Session range.
 * @returns after the events are independently available for source retrieval or excluded by deletion.
 */
adoptWorkSessionSources?( resident: ResidentId, session: SessionId, sources: readonly MemoryWorkSessionSource[], projectSources: boolean, ): Promise<void>

/**
 * Start the normal source projection worker using the Host's current Resident authority.
 * @param residents - returns the currently admitted Resident owners for their private namespaces.
 * @returns a disposer that retires the worker and waits for its claimed step before dependency teardown.
 */
registerWorkSourceProjection?(residents: () => readonly ResidentId[]): () => Promise<void>

/**
 * Most tokens a recall should use when its caller names none. Absent on a provider without a setting.
 * @param contextWindow - context window of the model that will read the result, when known.
 * @returns the ceiling in estimated tokens.
 */
recallTokenBudget?(contextWindow?: number): number

/**
 * Publish the original text of one completed conversation turn in `scope` and queue normal memory derivation for it.
 * The provider derives facts from the published text later, in the same scope.
 * @param scope - scope that owns the published text and the facts derived from it.
 * @param session - Session whose committed events supplied the sources.
 * @param sources - the turn's eligible user and assistant events in Session sequence order.
 * @returns after the sources are durable or excluded by an earlier deletion.
 */
retainConversationTurn?(scope: MemoryScope, session: SessionId, sources: readonly MemoryExtractionSource[]): Promise<void>

/**
 * Confirm an episode and its facts under a stable extraction key. A matching retry resumes an
 * interrupted commit or returns its receipt. A changed input or withdrawn original evidence is refused.
 * Providers can publish source-backed records individually before issuing the receipt.
 * @param extraction - the validated source range, episode, facts and original sources when supported.
 * @returns the original or newly committed receipt.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider cannot commit extractions or the key conflicts.
 */
commitExtraction(extraction: MemoryExtraction): Promise<MemoryExtractionReceipt>

/**
 * Store the agent's notes file as it stands. A snapshot identical to the resident's latest one adds no row.
 * @param notes - the resident, complete file text, and the instant it was read.
 * @returns the snapshot id and whether a row was added.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for an invalid date, text over the provider's limit, or a provider
 * without notes.
 */
snapshotNotes(notes: NotesWrite): Promise<NotesReceipt>

/**
 * Read the notes snapshot that was current at an instant.
 * @param resident - whose notes.
 * @param asOf - instant to evaluate; the snapshot with the latest `takenAt` not after it.
 * @returns the snapshot, or undefined when none was taken by then.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for an invalid date or a provider without notes.
 */
latestNotes(resident: ResidentId, asOf: Date): Promise<MemoryNotes | undefined>

/**
 * Remember that a learned skill handles a situation.
 * @param write - resident, unique name, skill link, and origin.
 * @returns the id of the stored procedure.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the resident already has a procedure of that name or the
 * provider has no procedures.
 */
recordProcedure(write: ProcedureWrite): Promise<ProcedureId>

/**
 * Count one use of a procedure's skill.
 * @param resident - resident that owns the procedure.
 * @param procedure - the procedure used.
 * @param outcome - whether the skill did its job.
 * @param at - when the use ended.
 * @returns after the count is durable.
 * @throws {MemoryError} `MEMORY_PROCEDURE_NOT_FOUND` when the procedure is unknown or another resident's;
 * `MEMORY_INVALID_REQUEST` for an invalid date or a provider without procedures.
 */
recordProcedureOutcome(resident: ResidentId, procedure: ProcedureId, outcome: ProcedureOutcome, at: Date): Promise<void>

/**
 * List a resident's procedures, most recently used first, then most recently recorded.
 * @param resident - whose procedures.
 * @param query - size and optional skill filter.
 * @returns at most `limit` procedures.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or a provider without procedures.
 */
listProcedures(resident: ResidentId, query: ProcedureQuery): Promise<readonly MemoryProcedure[]>

/**
 * Run one idle-time pass: snapshot the notes when given, then consolidate everything since the resident's previous
 * pass. A scheduler such as a heartbeat calls this; the provider's own nightly job is the fallback when none does.
 * @param request - resident, window end, and optional notes.
 * @returns the consolidation report and the notes receipt.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when `at` does not follow the previous pass or the provider has no
 * maintenance pass.
 */
maintain(request: MaintenanceRequest): Promise<MaintenanceReport>

/**
 * Record a bi-temporal entity-relation edge in the memory knowledge graph.
 * @param write - edge endpoints, relation label, optional fact link, weight, and valid interval.
 * @returns the created edge id.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support graph edges.
 */
recordEdge(write: MemoryEdgeWrite): Promise<MemoryEdgeId>

/**
 * List bi-temporal entity-relation edges matching the requested scope and filter.
 * @param resident - resident scope fallback.
 * @param query - scope filter, optional entity filter, history flag, and limit.
 * @returns matching graph edges ordered newest first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support graph edges.
 */
listEdges(resident: ResidentId, query: MemoryEdgeQuery): Promise<readonly MemoryEdge[]>

/**
 * List stored episodes in reverse chronological order.
 * @param resident - resident scope fallback.
 * @param query - scope filter and maximum count.
 * @returns matching episodes ordered newest first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support episode listing.
 */
listEpisodes(resident: ResidentId, query: MemoryEpisodeQuery): Promise<readonly MemoryEpisodeItem[]>

/**
 * List facts across scope layers, kinds, search terms, and optional archived history.
 * @param query - resident, scope filters, search text, archive toggle, and pagination.
 * @returns one page of matching facts.
 */
listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>>

/**
 * Update a fact by creating a superseding version that preserves full valid-time history.
 * @param resident - owner resident.
 * @param fact - fact id to supersede.
 * @param update - updated statement, entities, kind, or scope.
 * @returns id of the superseding fact.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support inline updates.
 */
updateFact(resident: ResidentId, fact: FactId, update: MemoryFactUpdate): Promise<FactId>

/**
 * Pin or unpin a stored fact for priority visibility.
 * @param resident - owning Resident or authorized scope anchor.
 * @param fact - fact id to toggle.
 * @param pinned - desired pinned flag.
 * @param _scopes - scopes authorized for pinning or unpinning. Omit for resident ownership.
 * @returns after the flag is persisted.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support pinning.
 */
setFactPinned(resident: ResidentId, fact: FactId, pinned: boolean, _scopes?: readonly MemoryScope[]): Promise<void>

/**
 * Restore a soft-archived or invalidated fact by recording an active copy linked to its original source.
 * @param resident - owning Resident or authorized scope anchor.
 * @param fact - archived fact id to restore.
 * @param at - instant the restored copy holds from.
 * @param _scopes - scopes authorized for restoration. Omit for resident ownership.
 * @returns id of the restored active fact.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support restoration.
 */
restoreFact(resident: ResidentId, fact: FactId, at: Date, _scopes?: readonly MemoryScope[]): Promise<FactId>

/**
 * Resolve a contradiction by keeping one winning fact and invalidating its conflicting siblings.
 * @param resident - owner resident.
 * @param winnerFactId - chosen surviving fact.
 * @param loserFactIds - conflicting facts to withdraw.
 * @param at - invalidation instant.
 * @param actor - actor recording the resolution.
 * @param _scopes - scopes authorized for the winner and every loser. Omit for resident ownership.
 * @returns after the resolution is committed.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support conflict resolution.
 */
resolveContradiction( resident: ResidentId, winnerFactId: FactId, loserFactIds: readonly FactId[], at: Date, actor: MemoryActor, _scopes?: readonly MemoryScope[], ): Promise<void>

/**
 * List persisted sleep-time consolidation run records newest first.
 * @param resident - owner resident.
 * @param limit - maximum records to return.
 * @param scope - optional scope filter.
 * @returns audit records of completed consolidation runs.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist consolidation logs.
 */
listConsolidationRuns( resident: ResidentId, limit: number, scope?: MemoryScope, ): Promise<readonly ConsolidationRunRecord[]>

/**
 * Deterministically extract high-signal preferences, decisions, entity-relation edges, procedures, and episodic
 * summaries from one completed conversation turn without duplicating existing facts.
 * @param input - completed turn messages and scope metadata.
 * @returns receipt naming every newly written record and duplicate skip count.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support turn extraction.
 */
extractFromTurn(input: TurnExtractionInput): Promise<TurnExtractionResult>

/**
 * Persist a candidate fact through explicit deterministic `ADD | UPDATE | DELETE | NOOP` reconciliation.
 * Providers supporting Mem0 / Mnemosyne lifecycle semantics override this method; the default delegates to
 * {@link remember} as an `ADD` operation. Explicit targets must be active in the write scope; shared-scope
 * providers may reconcile other contributors, while private agent/session targets require the same resident.
 * Weaker candidates cannot replace or retract more trusted facts; protected targets may queue proposals.
 * @param write - candidate fact write with optional conflict metadata, retraction flag, and client attribution.
 * @returns reconciliation decision naming affected fact or queued governance proposal ids.
 */
async recordFact(write: MemoryWrite): Promise<MemoryReconciliationOutcome>

/**
 * Toggle OpenMemory `Paused` state on one stored fact. Paused facts remain persisted and visible in Explorer
 * listings, while recall and prompt compilation strictly exclude them.
 * @param resident - owning Resident or authorized scope anchor.
 * @param fact - fact id to pause or resume.
 * @param paused - true to pause prompt injection and recall; false to resume.
 * @param clientId - optional harness/client attribution id (defaults to `'orsus'`).
 * @param scopes - scopes explicitly authorized for this mutation by the Host caller. Omit for the owner's scope.
 * @returns after the state change and audit event are persisted.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support pausing facts.
 */
pauseFact( resident: ResidentId, fact: FactId, paused: boolean, clientId?: string, scopes?: readonly MemoryScope[], ): Promise<void>

/**
 * List persisted Mnemosyne governance proposals (for example protected-fact update proposals).
 * @param query - optional scope, space, status filter, and limit.
 * @returns matching governance proposals newest first.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist governance proposals.
 */
listGovernanceProposals(query: MemoryGovernanceQuery): Promise<readonly MemoryGovernanceProposal[]>

/**
 * Resolve a pending governance proposal (`approve`, `keep-existing`, or `reject`).
 * @param resident - owner resident.
 * @param proposalId - governance proposal id.
 * @param action - human decision.
 * @param actor - actor recording the decision.
 * @param at - resolution instant.
 * @returns the newly created active fact id when `approve` supersedes a protected fact, otherwise `undefined`.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support governance resolution.
 */
resolveGovernanceProposal( resident: ResidentId, proposalId: string, action: MemoryGovernanceResolutionAction, actor: MemoryActor, at: Date, ): Promise<FactId | undefined>

/**
 * List incrementally maintained Zep-style narrative summaries for entities in the requested scopes.
 * Providers without entity summary storage return an empty array.
 * @param _query - optional scope filter and maximum count.
 * @returns entity summaries ordered by mention count and freshness.
 */
async listEntitySummaries(_query?: MemoryEntitySummaryQuery): Promise<readonly MemoryEntitySummary[]>

/**
 * Sync host-authorized workspace sources on explicit request.
 * Providers without workspace ingestion return a zero-count summary.
 * @param _options - Space, verified caller, authorized source stream and cancellation.
 * @returns summary counts of ingested records and skipped watermarks.
 */
async backfillWorkspaceMemory(_options?: MemoryBackfillOptions): Promise<MemoryBackfillResult>

/**
 * Check whether at least one workspace ingestion watermark has been recorded.
 * @param _spaceId - limit the check to shared workspace evidence for this Space.
 * @returns true when workspace evidence has been recorded.
 */
async hasIngestionWatermarks(_spaceId?: string): Promise<boolean>

/**
 * Read authorized versions and lifecycle events for one fact. Every traversed version must be readable;
 * inaccessible roots return empty history. Providers may bound chain depth and event count.
 * @param _resident - private-fact owner; also restricts shared facts when scopes are absent.
 * @param factId - target fact id.
 * @param _scopes - caller-authorized scopes; empty admits none. Shared scopes may include other contributors.
 * @returns ordered readable versions and associated lifecycle events, excluding unauthorized chain references.
 */
async getFactHistory(_resident: ResidentId, factId: FactId, _scopes?: readonly MemoryScope[]): Promise<MemoryFactHistory>

/**
 * Apply a bulk lifecycle action (`pause`, `resume`, `pin`, `unpin`, `forget`, `restore`, `verify`) to multiple facts.
 * @param resident - owner resident context.
 * @param factIds - fact ids to mutate.
 * @param action - bulk action to apply.
 * @param actor - actor recorded on invalidation or audit events.
 * @param at - operation instant.
 * @param reason - optional withdrawal reason when `action` is `'forget'`.
 * @param scopes - scopes authorized for each action. Omit for resident ownership.
 * @returns lists of succeeded and failed fact ids.
 */
async batchMutateFacts( resident: ResidentId, factIds: readonly FactId[], action: MemoryBatchAction, actor: MemoryActor, at: Date, reason?: string, scopes?: readonly MemoryScope[], ): Promise<MemoryBatchResult>

/**
 * Soft-archive active facts matching a filter (entity, source session, client, or cutoff time).
 * @param _resident - owner resident context.
 * @param _filter - selective forgetting criteria.
 * @param _actor - actor recorded on invalidation.
 * @param _at - invalidation instant.
 * @returns number of facts soft-archived.
 */
async forgetByFilter( _resident: ResidentId, _filter: MemoryForgetFilter, _actor: MemoryActor, _at: Date, ): Promise<number>

/**
 * Merge one or more entity aliases into a canonical entity name within a scope.
 * @param _scopeId - target Space or scope id.
 * @param _canonicalName - surviving canonical entity display name.
 * @param _aliasNames - duplicate or variant entity names to merge.
 * @returns count of rewritten entity/edge references.
 */
async mergeEntities( _scopeId: string, _canonicalName: string, _aliasNames: readonly string[], ): Promise<number>

/**
 * List persisted entity aliases within one scope.
 * @param _scopeId - target Space or scope id.
 * @returns alias records mapping variants to canonical entity names.
 */
async listEntityAliases(_scopeId: string): Promise<readonly MemoryEntityAlias[]>

/**
 * Update or create an entity's Zep-style narrative profile summary and type.
 * @param scopeId - target Space or scope id.
 * @param entityName - entity display name.
 * @param patch - updated entity type and/or narrative summary.
 * @returns updated entity summary record.
 */
async updateEntitySummary( scopeId: string, entityName: string, patch: MemoryEntitySummaryPatch, ): Promise<MemoryEntitySummary>

/**
 * Non-destructively invalidate one bi-temporal knowledge graph edge.
 * @param resident - owner resident context.
 * @param edgeId - edge id to invalidate.
 * @param at - invalidation instant.
 * @param reason - optional reason note.
 * @param _scopes - scopes already authorized by the caller. Providers default to the resident's agent scope.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support edge invalidation.
 */
invalidateEdge(resident: ResidentId, edgeId: MemoryEdgeId, at: Date, reason?: string, _scopes?: readonly MemoryScope[]): Promise<void>

/**
 * List OpenMemory per-client access control policies.
 * @returns configured client ACL entries.
 */
async listClientAcls(): Promise<readonly MemoryClientAcl[]>

/**
 * Create or update an OpenMemory per-client access control policy.
 * @param clientId - harness or MCP client identifier.
 * @param update - pause/read/write/layer permissions.
 * @returns persisted client ACL entry.
 */
async setClientAcl(clientId: string, update: MemoryClientAclUpdate): Promise<MemoryClientAcl>

/**
 * List persisted Zep/Graphiti community clusters when supported by the provider.
 * @param _scopeKey - optional scope key filter.
 * @returns stored semantic community summaries.
 */
async listCommunities(_scopeKey?: string): Promise<readonly MemoryCommunity[]>
```

Types: [ResidentId](resident.md) · [SessionId](core.md)

Source: [`packages/experimental/memory/src/index.ts`](../../packages/experimental/memory/src/index.ts)

<a id="ctxmemoryextractionevidence--memoryextractionevidence"></a>

### `ctx.memoryExtractionEvidence` — `MemoryExtractionEvidence`

Host-only verification of extraction evidence reconstructed from durable source records. A positive result verifies storage, while the caller remains responsible for approving any action.

```ts cordis-catalog
/**
 * Verify the exact episode and atomic receipt for a previously committed extraction.
 * @param expected - original extraction reconstructed from the retained maintenance Session and job.
 * @returns whether the resident's exact extraction is durably stored. Missing, foreign, and unreceipted
 * episodes return false.
 * @throws {MemoryError} `MEMORY_EXTRACTION_INCONSISTENT` when a same-resident episode and receipt disagree
 * with the expected extraction or are malformed.
 */
verifyCommittedExtraction(expected: MemoryExtraction): Promise<boolean>
```

Source: [`packages/experimental/memory/src/index.ts`](../../packages/experimental/memory/src/index.ts)
<!-- END GENERATED cordis-surface -->
