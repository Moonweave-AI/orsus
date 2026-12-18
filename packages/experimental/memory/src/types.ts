/** Memory requests, records, and results shared by providers, model tools, and clients. Types only. */

import type { ToolCallId } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { EngineSourceObservation, MemoryEpistemicStatus } from './engine-types.ts'
import type {
  ConsolidationRunId, EpisodeId, ExtractionId, FactId, MemoryEdgeId, NotesSnapshotId, ProcedureId, ResidentId,
} from './ids.ts'

export type {
  ConsolidationRunId, EpisodeId, ExtractionId, FactId, MemoryEdgeId, NotesSnapshotId, ProcedureId, ResidentId,
} from './ids.ts'
export type * from './engine-types.ts'

/** Ordered memory scope layers from narrowest (ephemeral) to broadest (cross-space user). */
export type MemoryScopeLayer = 'session' | 'agent' | 'project' | 'space' | 'global'

/** Concrete memory scope pairing one hierarchy layer with its owning identifier. */
export interface MemoryScope {
  readonly layer: MemoryScopeLayer
  readonly id: string
}

/** Category of stored memory record across the layered hierarchy. */
export type MemoryKind = 'fact' | 'episode' | 'procedure' | 'preference'

/** Inline entity-relation triple attached to a fact write. */
export interface MemoryRelationLink {
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
  readonly weight?: number | undefined
  /** When true, multiple active edges may coexist for the same `(scope, sourceEntity, relation)`. */
  readonly multiValued?: boolean | undefined
}

/**
 * How far the origin of a fact is trusted, from most to least trusted.
 *
 * - `verified`: confirmed by a human or read from a system of record.
 * - `internal`: derived from content the harness itself produced or an owner supplied, such as the resident's own
 *   work turns.
 * - `untrusted`: derived from content the harness did not author or verify, such as fetched pages and inbound
 *   messages. Recall down-weights and marks these facts, and they cannot alone justify an action above L1.
 */
export type Trust = 'verified' | 'internal' | 'untrusted'

/** The Session event a fact was derived from; every memory write names one. */
export interface MemorySource {
  readonly session: SessionId
  /** Sequence number of the event within {@link session}. */
  readonly seq: number
}

/**
 * One fact to remember for a resident.
 *
 * `validFrom` is when the statement became true in the world, not when it was written. A provider records the write
 * time separately and never lets a write alter an existing fact's statement.
 */
export interface MemoryWrite {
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

/** A stored fact as listed, without any query-relative score. */
export interface MemoryFact {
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

/** A fact returned by {@link MemoryService.recall} with its query-relative rank. */
export interface MemoryItem extends MemoryFact {
  /** Provider's relevance score. Larger is more relevant within one result. */
  readonly score: number
  /** True exactly when {@link trust} is `untrusted`; consumers must show or forward the marker with the statement. */
  readonly untrustedMarker: boolean
}

/** A recall request as callers write it; omitted fields take the defaults in {@link RecallSpec}. */
export interface RecallQuery {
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
}

/** A {@link RecallQuery} with every default applied; providers search with this value. */
export interface RecallSpec {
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

/** Who invalidated a fact; recorded with the invalidation. */
export type MemoryActor =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: ResidentId }
  | { readonly kind: 'system'; readonly job: MemorySystemJob }

/** Provider-internal jobs that invalidate facts: nightly consolidation and replacement by a superseding write. */
export type MemorySystemJob = 'consolidation' | 'supersession'

/** A commitment extracted from an episode; the resident's commitment ledger, not memory, is its system of record. */
export interface EpisodeCommitment {
  /** Counterparty as extracted, before resolution to a member. */
  readonly to: string
  readonly what: string
  readonly due?: Date
}

/** A summary of a contiguous event range of one Session. */
export interface MemoryEpisode {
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

/** Original text from one eligible appended event in the extraction's own work Session. */
export interface MemoryExtractionSource {
  readonly seq: number
  readonly speaker: string
  readonly speakerIdentityKind?: 'declared' | 'role' | 'unavailable' | undefined
  readonly role: 'user' | 'assistant'
  readonly at: Date
  readonly text: string
}

/** A source event independently authorized for the owning Resident's original work Session. */
export type MemoryWorkSessionSource = MemoryExtractionSource | (Omit<MemoryExtractionSource, 'role'> & {
  readonly role: 'tool'
  readonly toolCallId: ToolCallId
})

/** Original excerpt and fact-specific citations, in extraction fact order. */
export interface MemoryExtractionEvidenceInput {
  readonly sources: readonly MemoryExtractionSource[]
  readonly factSourceSeqs: readonly (readonly number[])[]
}

/** The episode and all facts accepted from one validated extraction. */
export interface MemoryExtraction {
  readonly id: ExtractionId
  readonly episode: MemoryEpisode
  /** Present on source-backed extractions. Omitted inputs are used by previously admitted jobs. */
  readonly evidence?: MemoryExtractionEvidenceInput | undefined
  readonly facts: readonly (Omit<MemoryWrite, 'resident' | 'source' | 'trust'> & { readonly trust: Exclude<Trust, 'verified'> })[]
}

/** Identifies the facts durably written by an extraction, in output order. */
export interface MemoryExtractionReceipt {
  readonly facts: readonly FactId[]
}

/** The creation-time range a consolidation pass covers: from inclusive, to exclusive. */
export interface ConsolidationWindow {
  readonly from: Date
  readonly to: Date
}

/** Optional controls for sleep-time consolidation across a scope hierarchy. */
export interface ConsolidationOptions {
  /** Scope to consolidate; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  /** Destination scope for promoted high-utility records (e.g. session -> project or agent -> space). */
  readonly promoteToScope?: MemoryScope | undefined
  /** Minimum recorded accesses required before a fact qualifies for layer promotion. Defaults to 2. */
  readonly minAccessCountForPromotion?: number | undefined
}

/** What one consolidation pass changed. */
export interface ConsolidationReport {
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

/** Persisted audit record of one sleep-time consolidation run. */
export interface ConsolidationRunRecord {
  readonly id: ConsolidationRunId
  readonly scopeKey: string
  readonly startedAt: Date
  readonly finishedAt: Date
  readonly promotedCount: number
  readonly mergedCount: number
  readonly invalidatedCount: number
  readonly contradictions: readonly MemoryContradiction[]
  readonly summary: string
}

/** A forward page request over an ordered fact list. */
export interface MemoryPageRequest {
  /** Maximum number of items in the page; a positive safe integer. */
  readonly limit: number
  /** The last item of the previous page. Absent for the first page. */
  readonly after?: FactId
}

/** One page of an ordered fact list. */
export interface MemoryPage<T> {
  readonly items: readonly T[]
  /** The `after` value that continues the list; absent when this page is the last. */
  readonly next?: FactId
}

/** What {@link MemoryService.compile} searches for; the instant and the budget travel in {@link CompileOptions}. */
export interface CompileQuery {
  readonly resident: ResidentId
  /** Optional single scope to compile from. */
  readonly scope?: MemoryScope | undefined
  /** Ordered hierarchical scopes to search (e.g. `session -> agent -> project -> space -> global`). */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Restrict compiled records to these scope layers. */
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  /** Restrict compiled records to these kinds. */
  readonly kinds?: readonly MemoryKind[] | undefined
  /** Free text matched against statements and episode summaries. */
  readonly text: string
  /** Entity names offered for exact fact lookup. */
  readonly entities?: readonly string[] | undefined
  /** Maximum number of candidate facts and, separately, candidate episodes considered; a positive safe integer. */
  readonly limit: number
  /** Least trusted level admitted. Defaults to `untrusted`, which admits every level. */
  readonly minTrust?: Trust | undefined
  /** Whether the provider records the use of the facts that fit the budget. Defaults to true. */
  readonly recordUse?: boolean | undefined
  /** Whether to include matching procedures in the compiled prompt bundle. Defaults to true when available. */
  readonly includeProcedures?: boolean | undefined
  /** Optional harness/client attribution id logged on `RECALL` lifecycle events. */
  readonly clientId?: string | undefined
}

/** How {@link MemoryService.compile} evaluates and bounds a bundle. */
export interface CompileOptions {
  /** The instant to evaluate facts and episodes at. Defaults to the current time. */
  readonly asOf?: Date
  /** Knowledge cutoff for facts, invalidations, and episodes; defaults to the resolved `asOf`. See {@link RecallQuery.recordedBy}. */
  readonly recordedBy?: Date
  /** Maximum estimated tokens in the compiled memory, including framing when the provider renders context. */
  readonly tokenBudget: number
}

/** A {@link CompileQuery} with every default applied. */
export interface CompileSpec {
  readonly query: RecallSpec
  readonly tokenBudget: number
}

/** An episode summary returned by {@link MemoryService.compile} with its query-relative rank. */
export interface MemoryEpisodeItem {
  readonly id: EpisodeId
  readonly session: SessionId
  /** First summarized event sequence number, inclusive. */
  readonly fromSeq: number
  /** Last summarized event sequence number, inclusive. */
  readonly toSeq: number
  readonly summary: string
  readonly trust: Trust
  /** When the provider stored the episode; a compile never returns an episode recorded after its knowledge cutoff (`recordedBy`). */
  readonly recordedAt: Date
  /** Relevance after trust weighting; larger is more relevant. Comparable only within one bundle. */
  readonly score: number
  /** True exactly when {@link trust} is `untrusted`. */
  readonly untrustedMarker: boolean
}

/**
 * Current facts that disagree about one single-valued relationship. They stay current because the newer fact is less
 * trusted than the one it would replace, so a consumer must not treat either as settled without the other.
 */
export interface MemoryContradiction {
  /** The shared subject, as written on the {@link preferred} fact. */
  readonly entity: string
  /** The shared predicate, as written on the {@link preferred} fact. */
  readonly predicate: string
  /** The most trusted member; among equally trusted members, the one valid from the latest instant, then the smaller id. */
  readonly preferred: FactId
  /** Every member, including {@link preferred}; each is also in the bundle's `facts`. */
  readonly facts: readonly [FactId, FactId, ...FactId[]]
}

/** A procedure ranked and packed into a compiled {@link MemoryBundle}. */
export interface MemoryProcedureItem {
  readonly id: ProcedureId
  readonly name: string
  readonly skill: string
  readonly description: string
  readonly trust: Trust
  readonly successes: number
  readonly failures: number
  readonly scope?: MemoryScope | undefined
  readonly score: number
  readonly untrustedMarker: boolean
}

/** Per-stage relevance breakdown for one recalled fact. */
export interface RecallScoreBreakdown {
  readonly factId: FactId
  readonly statement: string
  readonly scopeLayer: MemoryScopeLayer
  readonly scopeId: string
  readonly trust: Trust
  /** Multi-hop Personalized PageRank score in [0, 1]. */
  readonly ppr: number
  /** Normalized FTS5 lexical score in [0, 1]. */
  readonly fts: number
  /** Vector cosine similarity in [0, 1]. */
  readonly vector: number
  /** Recency decay score in (0, 1]. */
  readonly recency: number
  /** Exact entity match boost (0 or 1). */
  readonly entityBonus: number
  /** Trust weight factor applied to the item. */
  readonly trustWeight: number
  /** Final combined relevance score. */
  readonly total: number
}

/** One multi-hop entity activation path discovered by Personalized PageRank. */
export interface RetrievalPprPath {
  /** Ordered entities traversed from seed (index 0) to activated target. */
  readonly entities: readonly string[]
  /** Number of graph hops from seed to terminal entity. */
  readonly hops: number
  /** Normalized PageRank activation mass on the terminal entity in (0, 1]. */
  readonly score: number
}

/** Transparent diagnostic trace emitted by hybrid graph, lexical, and vector retrieval. */
export interface RetrievalTrace {
  readonly query: string
  readonly scopesSearched: readonly MemoryScope[]
  readonly seedEntities: readonly string[]
  readonly pprHops: number
  /** Multi-hop entity activation paths illuminated by Personalized PageRank. */
  readonly pprPaths?: readonly RetrievalPprPath[] | undefined
  readonly candidatesEvaluated: number
  readonly scoreBreakdown: readonly RecallScoreBreakdown[]
  readonly contradictionsDetected: number
  readonly tokenBudgetUsed: number
  readonly tokenBudgetMax: number
  /** Estimated tokens packed per scope layer during compile. */
  readonly layerTokenUsage?: Readonly<Partial<Record<MemoryScopeLayer, number>>> | undefined
  readonly durationMs: number
}

/** Result of {@link MemoryService.recallWithTrace}: ranked items plus the full retrieval trace. */
export interface RecallWithTraceResult {
  readonly items: readonly MemoryItem[]
  readonly trace: RetrievalTrace
}

/** A verbatim source excerpt selected for the authorized reader context. */
export interface MemorySourceEvidence {
  /** The memory version exposed in the read receipt. Several excerpts can share this version. */
  readonly memoryVersionId: string
  /** Unique citation label rendered for this slice. */
  readonly ref: string
  readonly observationId: string
  readonly scope: MemoryScope
  readonly text: string
  /** Half-open offsets in Unicode code points of the observation identified by the digest. */
  readonly start: number
  readonly end: number
  readonly sourceContentHash: string
  readonly offsetUnit: 'unicode_code_point'
  readonly sourceCoordinateSpace?: 'canonical_v1' | 'literal_v2' | undefined
  /** Half-open Unicode code-point offsets in the rendered context. */
  readonly renderedStart: number
  readonly renderedEnd: number
  readonly excerptHash: string
  readonly eventTime?: string | undefined
  readonly recordedAt?: string | undefined
  readonly speakerId?: string | undefined
  readonly speakerRole?: string | undefined
  readonly speakerIdentityKind?: MemoryExtractionSource['speakerIdentityKind']
}

/** Identifies an authorized, budgeted memory read and the versions presented to its reader. */
export interface MemoryReaderReceipt {
  readonly contextPackId: string
  readonly queryId: string
  readonly recordedTimeCutoff: string
  readonly presentedIds: readonly string[]
  /** SHA-256 of the emitted reader context. */
  readonly renderedHash?: string | undefined
}

/**
 * The result of {@link MemoryService.compile}: what a resident knows about a query at one instant, within a token
 * budget. A fact in a contradiction is always included together with every other member of that contradiction.
 */
export interface MemoryBundle {
  /** Facts that fit the budget, in rank order; a contradiction's members follow its first-ranked member. */
  readonly facts: readonly MemoryItem[]
  /** Episode summaries that fit the budget after the facts, in rank order. */
  readonly episodes: readonly MemoryEpisodeItem[]
  /** Reusable procedures that fit the budget alongside facts and episodes. */
  readonly procedures?: readonly MemoryProcedureItem[] | undefined
  readonly contradictions: readonly MemoryContradiction[]
  /** The least trusted level among the returned evidence; `verified` for an empty bundle. */
  readonly trustFloor: Trust
  /** Estimated tokens in the rendered context, or in the returned statements, summaries, and procedures when absent. */
  readonly tokens: number
  /** Number of ranked facts (or whole contradictions), episodes, and procedures dropped because they did not fit the budget. */
  readonly omitted: number
  /** Provider-rendered context from the final authorized pack, within the same requested budget. */
  readonly renderedContext?: string | undefined
  /** Verbatim source excerpts selected within the rendered context budget, in display order. */
  readonly sourceEvidence?: readonly MemorySourceEvidence[] | undefined
  /** The receipt for the rendered context, when the provider records reader exposure. */
  readonly readerReceipt?: MemoryReaderReceipt | undefined
  /** Unresolved evidence gaps reported by the memory engine when recall could not close every gap. */
  readonly unresolvedGaps?: readonly string[] | undefined
  /** Structured retrieval pipeline trace emitted by providers that support hybrid graph/vector scoring. */
  readonly trace?: RetrievalTrace | undefined
}

/** The agent's notes file as snapshotted into memory. */
export interface MemoryNotes {
  readonly id: NotesSnapshotId
  readonly resident: ResidentId
  readonly content: string
  /** When the file held this content. */
  readonly takenAt: Date
  readonly trust: Trust
}

/** A notes snapshot to store. */
export interface NotesWrite {
  readonly resident: ResidentId
  /** Complete text of the notes file. */
  readonly content: string
  readonly takenAt: Date
  /** `untrusted` when the notes were written in a turn that read untrusted content. */
  readonly trust: Exclude<Trust, 'verified'>
}

/** Result of storing a notes snapshot. */
export interface NotesReceipt {
  readonly id: NotesSnapshotId
  /** False when the resident's latest snapshot already held this content and no row was added. */
  readonly changed: boolean
}

/** Whether a procedure's learned skill did its job on one use. */
export type ProcedureOutcome = 'success' | 'failure'

/** A procedure to remember: a name for a learned skill and why it exists. */
export interface ProcedureWrite {
  readonly resident: ResidentId
  /** Scope in the 5-layer hierarchy; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  /** Unique per resident; names the situation the skill handles. */
  readonly name: string
  /** The learned skill's name in the skill registry. Memory stores the link and never the skill body. */
  readonly skill: string
  readonly description: string
  readonly source: MemorySource
  readonly trust: Trust
}

/** A stored procedure with the success statistics of its skill. */
export interface MemoryProcedure {
  readonly id: ProcedureId
  readonly resident: ResidentId
  /** Scope layer and id when stored in the layered hierarchy. */
  readonly scope?: MemoryScope | undefined
  readonly name: string
  readonly skill: string
  readonly description: string
  readonly source: MemorySource
  readonly trust: Trust
  readonly successes: number
  readonly failures: number
  /** When the latest outcome was recorded; absent before the first. */
  readonly lastOutcomeAt?: Date | undefined
  readonly recordedAt: Date
}

/** Input to store a bi-temporal entity-relation edge in the memory knowledge graph. */
export interface MemoryEdgeWrite {
  readonly resident: ResidentId
  readonly scope?: MemoryScope | undefined
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
  readonly factId?: FactId | undefined
  readonly weight?: number | undefined
  /** When true, multiple active edges may coexist for the same `(scope, sourceEntity, relation)`. */
  readonly multiValued?: boolean | undefined
  readonly validFrom: Date
  readonly validTo?: Date | undefined
}

/** Stored bi-temporal entity-relation edge with non-destructive invalidation and succession links. */
export interface MemoryEdge {
  readonly id: MemoryEdgeId
  readonly scope: MemoryScope
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
  readonly factId?: FactId | undefined
  readonly weight: number
  /** True when the edge relation allows multiple simultaneous targets per source entity. */
  readonly multiValued?: boolean | undefined
  readonly validFrom: Date
  readonly validTo?: Date | undefined
  readonly recordedAt: Date
  readonly invalidatedAt?: Date | undefined
  /** Transaction-time instant when the invalidation was recorded; used for bi-temporal cutoff queries. */
  readonly invalidationRecordedAt?: Date | undefined
  readonly supersededByEdgeId?: MemoryEdgeId | undefined
}

/** Filter parameters for listing bi-temporal knowledge graph edges. */
export interface MemoryEdgeQuery {
  readonly scope?: MemoryScope | undefined
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  readonly entity?: string | undefined
  readonly includeInvalidated?: boolean | undefined
  /** Optional point-in-time instant (`Date` or ISO timestamp) for bi-temporal edge time travel. */
  readonly asOf?: Date | string | undefined
  /** Optional transaction-time knowledge cutoff; defaults to `asOf` when `asOf` is supplied. */
  readonly recordedBy?: Date | string | undefined
  readonly limit: number
}

/** Filter parameters for listing stored episodes chronologically. */
export interface MemoryEpisodeQuery {
  readonly scope?: MemoryScope | undefined
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  readonly limit: number
}

/** Extended filter parameters for browsing facts across scope layers and archive status. */
export interface MemoryListQuery {
  readonly resident: ResidentId
  readonly scope?: MemoryScope | undefined
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly layers?: readonly MemoryScopeLayer[] | undefined
  readonly kinds?: readonly MemoryKind[] | undefined
  readonly search?: string | undefined
  readonly includeArchived?: boolean | undefined
  /** Whether to include paused facts in Explorer listings; defaults to `true`. */
  readonly includePaused?: boolean | undefined
  /** Optional exact trust tier filter. */
  readonly trust?: Trust | undefined
  /** When true, return only pinned facts. */
  readonly pinnedOnly?: boolean | undefined
  /** When true, return only paused facts. */
  readonly pausedOnly?: boolean | undefined
  /** Optional entity name filter (case-insensitive). */
  readonly entity?: string | undefined
  /** Optional tag filter; matches facts containing at least one requested tag. */
  readonly tags?: readonly string[] | undefined
  /** Optional reality point-in-time cutoff (`As-Of`) for bitemporal browsing. */
  readonly asOf?: Date | undefined
  /** Optional knowledge recording cutoff paired with `asOf`. */
  readonly recordedBy?: Date | undefined
  readonly limit: number
  readonly after?: FactId | undefined
}

/** Inline update request that supersedes an existing fact while preserving history. */
export interface MemoryFactUpdate {
  readonly statement: string
  readonly entities?: readonly string[] | undefined
  readonly scope?: MemoryScope | undefined
  readonly kind?: MemoryKind | undefined
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly tags?: readonly string[] | undefined
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
  readonly at?: Date | undefined
}

/** One completed turn fed into automatic deterministic memory extraction. */
export interface TurnExtractionInput {
  readonly resident: ResidentId
  readonly scope?: MemoryScope | undefined
  readonly session: SessionId
  readonly seq: number
  readonly userText: string
  readonly assistantText: string
  readonly trust?: Exclude<Trust, 'verified'> | undefined
  readonly at?: Date | undefined
  /** Optional principal id for routing global preferences. */
  readonly principalId?: string | undefined
  /** Optional space id for routing space/project facts. */
  readonly spaceId?: string | undefined
  /** Optional project id for routing project decisions. */
  readonly projectId?: string | undefined
  /** Optional working directory used to infer space/project scope. */
  readonly cwd?: string | undefined
  /** Optional harness/client attribution id recorded on extracted lifecycle events. */
  readonly clientId?: string | undefined
}

/** Explicit Mem0 / OpenMemory reconciliation decision emitted when recording a candidate fact. */
export type MemoryReconciliationOperation = 'ADD' | 'UPDATE' | 'DELETE' | 'NOOP'

/** Full lifecycle operation set recorded in `memory_lifecycle_events`. */
export type MemoryLifecycleOperation = MemoryReconciliationOperation | 'PAUSE' | 'RESUME' | 'RECALL'

/** Outcome of running deterministic `ADD | UPDATE | DELETE | NOOP` reconciliation on a candidate fact. */
export interface MemoryReconciliationOutcome {
  readonly operation: MemoryReconciliationOperation
  readonly factId?: FactId | undefined
  readonly supersededFactId?: FactId | undefined
  readonly governanceProposalId?: string | undefined
  readonly reason?: string | undefined
}

/** Persisted lifecycle audit event tracking memory mutations, pauses, and per-client recalls. */
export interface MemoryLifecycleEvent {
  readonly id: string
  readonly spaceId?: string | undefined
  readonly scopeLayer?: MemoryScopeLayer | undefined
  readonly scopeId?: string | undefined
  readonly factId?: FactId | undefined
  readonly operation: MemoryLifecycleOperation
  readonly clientId: string
  readonly previousStatement?: string | undefined
  readonly newStatement?: string | undefined
  readonly reason?: string | undefined
  readonly recordedAt: string
}

/** Filter parameters for listing persisted lifecycle audit events. */
export interface MemoryLifecycleQuery {
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly spaceId?: string | undefined
  readonly clientId?: string | undefined
  readonly operation?: MemoryLifecycleOperation | undefined
  readonly limit: number
}

/** Per-client / harness access and mutation rollup computed from `memory_lifecycle_events`. */
export interface MemoryClientAnalytics {
  readonly clientId: string
  readonly totalEvents: number
  readonly adds: number
  readonly updates: number
  readonly deletes: number
  readonly noops: number
  readonly pauses: number
  readonly recalls: number
  readonly lastActivityAt: string
}

/** Category of pending human-in-the-loop governance proposal. */
export type MemoryGovernanceProposalKind =
  | 'protected-update'
  | 'contradiction'
  | 'deletion-request'
  | 'disputed-fact'
  | 'skill-contract'

/** Resolution state of a governance proposal. */
export type MemoryGovernanceProposalStatus = 'pending' | 'approved' | 'kept-existing' | 'rejected'

/** Human decision applied to resolve a pending governance item. */
export type MemoryGovernanceResolutionAction = 'approve' | 'keep-existing' | 'reject'

/** Persisted governance proposal protecting pinned facts from silent overwrite or deletion. */
export interface MemoryGovernanceProposal {
  readonly id: string
  readonly spaceId?: string | undefined
  readonly scopeLayer?: MemoryScopeLayer | undefined
  readonly scopeId?: string | undefined
  readonly kind: MemoryGovernanceProposalKind
  readonly targetFactId?: FactId | undefined
  readonly candidateStatement?: string | undefined
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly reason?: string | undefined
  readonly status: MemoryGovernanceProposalStatus
  readonly createdAt: string
  readonly resolvedAt?: string | undefined
}

/** Filter parameters for listing persisted governance proposals. */
export interface MemoryGovernanceQuery {
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly spaceId?: string | undefined
  readonly status?: MemoryGovernanceProposalStatus | 'all' | undefined
  readonly limit: number
}

/** Zep / Graphiti entity community cluster detected over bi-temporal edges and facts. */
export interface MemoryCommunity {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly colorIndex: number
  readonly memberEntities: readonly string[]
  readonly factCount: number
  readonly activeEdgeCount: number
}

/** Incrementally maintained Zep-style narrative summary for a known entity in one scope. */
export interface MemoryEntitySummary {
  readonly scopeId: string
  readonly entityName: string
  readonly entityType: string
  readonly summary: string
  readonly mentionCount: number
  readonly updatedAt: string
}

/** Filter parameters for listing synthesized entity narrative summaries. */
export interface MemoryEntitySummaryQuery {
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly scopeIds?: readonly string[] | undefined
  readonly limit?: number | undefined
}

/** Persisted ingestion watermark tracking the latest processed revision of an external workspace source. */
export interface MemoryIngestionWatermark {
  readonly sourceKind: string
  readonly sourceId: string
  readonly revision: string
  readonly ingestedAt: string
}

/** Host-authorized workspace text. Session evidence stays in its original Session scope. */
export type MemoryWorkspaceSource = {
  readonly spaceId: string
  readonly id: string
  readonly text: string
  /** Source recording time, or null when the source has no trusted clock. */
  readonly recordedAt: string | null
  /** Recheck the revision and sharing policy immediately before accepting this source. */
  readonly readable: () => boolean
} & (
  | { readonly kind: 'page' | 'task' | 'project' | 'goal' | 'message' }
  | { readonly kind: 'session'; readonly sessionId: SessionId; readonly role: 'user' | 'assistant'; readonly speaker: string }
)

/** Options for a user-requested workspace memory sync. */
export interface MemoryBackfillOptions {
  /** Rescan unchanged revisions without bypassing retention or duplicating evidence. */
  readonly force?: boolean | undefined
  /** Trusted host source stream. Never accepted from a remote request. */
  readonly sources?: AsyncIterable<MemoryWorkspaceSource> | undefined
  /** Revalidate the invoking peer and Space membership throughout a sync. */
  readonly authorize?: (() => void) | undefined
  readonly signal?: AbortSignal | undefined
  /** Primary Space identifier to associate with workspace records lacking an explicit Space id. */
  readonly spaceId?: string | undefined
  /** Authenticated human principal id used for global preferences and personal sessions. */
  readonly principalId?: string | undefined
  /** Maximum records processed per source category in one pass. */
  readonly maxItemsPerSource?: number | undefined
}

/** Summary of a workspace pass. Newly accepted sources can precede asynchronous extraction. */
export interface MemoryBackfillResult {
  readonly processedSources: number
  readonly ingestedSources?: number | undefined
  readonly skippedSources?: number | undefined
  readonly ingestedFacts: number
  readonly ingestedEdges: number
  readonly ingestedEpisodes: number
  readonly updatedEntities: number
  readonly skippedWatermarks: number
}

/** Receipt describing what automatic post-turn extraction wrote. */
export interface TurnExtractionResult {
  readonly factIds: readonly FactId[]
  readonly edgeIds: readonly MemoryEdgeId[]
  readonly procedureIds: readonly ProcedureId[]
  readonly episodeRecorded: boolean
  readonly skippedDuplicates: number
  /** Per-fact deterministic reconciliation outcomes (`ADD | UPDATE | DELETE | NOOP`). */
  readonly operations?: readonly MemoryReconciliationOutcome[] | undefined
  /** Governance proposal ids queued when candidate updates conflicted with protected (pinned) facts. */
  readonly governanceProposalIds?: readonly string[] | undefined
}

/** Which procedures {@link MemoryService.listProcedures} returns. */
export interface ProcedureQuery {
  /** Maximum number returned; a positive safe integer. */
  readonly limit: number
  /** Only procedures that link this skill. */
  readonly skill?: string
}

/** One idle-time maintenance pass over a resident's memory. */
export interface MaintenanceRequest {
  readonly resident: ResidentId
  /** End of the consolidation window; the window starts where the resident's previous pass ended. */
  readonly at: Date
  /** The notes file as read at idle time; omitted means no snapshot this pass. */
  readonly notes?: Pick<NotesWrite, 'content' | 'trust'>
}

/** What one maintenance pass changed. */
export interface MaintenanceReport {
  readonly resident: ResidentId
  readonly consolidation: ConsolidationReport
  /** Present when the request carried notes. */
  readonly notes?: NotesReceipt
}

/** Exact bi-temporal supersession lineage and lifecycle audit trail for a single fact. */
export interface MemoryFactHistory {
  readonly factId: FactId
  /** Ordered version chain from newest descendant to oldest ancestor. */
  readonly versions: readonly MemoryFact[]
  /** Authorized observations cited by the visible versions, when the provider can supply them. */
  readonly sourceObservations?: readonly EngineSourceObservation[] | undefined
  /** Lifecycle audit events recorded against any version in this lineage. */
  readonly lifecycleEvents: readonly MemoryLifecycleEvent[]
}

/** Supported bulk lifecycle actions over a set of fact ids. */
export type MemoryBatchAction = 'pause' | 'resume' | 'pin' | 'unpin' | 'forget' | 'restore' | 'verify'

/** Result of executing a bulk lifecycle mutation across multiple facts. */
export interface MemoryBatchResult {
  readonly succeeded: readonly FactId[]
  readonly failed: readonly { readonly factId: FactId; readonly reason: string }[]
}

/** Criteria for selective forgetting / soft-archiving across matching active facts. */
export interface MemoryForgetFilter {
  readonly scopes?: readonly MemoryScope[] | undefined
  readonly entity?: string | undefined
  readonly sessionId?: string | undefined
  readonly clientId?: string | undefined
  readonly before?: Date | undefined
  readonly reason?: string | undefined
}

/** Persisted cross-scope entity alias mapping one variant name to its canonical entity. */
export interface MemoryEntityAlias {
  readonly scopeId: string
  readonly alias: string
  readonly canonicalName: string
  readonly createdAt: string
}

/** Editable patch applied to an entity's Zep-style narrative profile. */
export interface MemoryEntitySummaryPatch {
  readonly entityType?: string | undefined
  readonly summary?: string | undefined
}

/** OpenMemory-style per-client / harness access control policy. */
export interface MemoryClientAcl {
  readonly clientId: string
  readonly paused: boolean
  readonly canRead: boolean
  readonly canWrite: boolean
  readonly allowedLayers?: readonly MemoryScopeLayer[] | undefined
  readonly updatedAt: string
}

/** Partial update to one client's access control policy. */
export interface MemoryClientAclUpdate {
  readonly paused?: boolean | undefined
  readonly canRead?: boolean | undefined
  readonly canWrite?: boolean | undefined
  readonly allowedLayers?: readonly MemoryScopeLayer[] | undefined
}

/** Portable backup snapshot of facts, edges, episodes, procedures, summaries, and communities. */
export interface MemoryExportBundle {
  readonly exportedAt: string
  readonly formatVersion: 1
  readonly facts: readonly MemoryFact[]
  readonly edges: readonly MemoryEdge[]
  readonly episodes: readonly MemoryEpisodeItem[]
  readonly procedures: readonly MemoryProcedure[]
  readonly entitySummaries: readonly MemoryEntitySummary[]
  readonly communities: readonly MemoryCommunity[]
}
