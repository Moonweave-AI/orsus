/**
 * Adapter ports for memory orchestration over concrete storage (`memory-pg` or `memory-embedded`),
 * model runtime (`memory-models`), and math (`memory-math`) implementations.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/ports
 */

import type {
  AdjacentMemCellsInput,
  AtomicIngestCommitInput,
  ClaimRetainJobInput,
  ClaimedRetainJob,
  AtomicIngestCommitResult,
  CommitMemCellResult,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  EmbeddedMemoryStorage,
  EntityAliasResult,
  EntityAliasRow,
  FactByIdReadOptions,
  FactControlRead,
  FactControlSnapshot,
  FactControlWrite,
  FetchPassageWindowInput,
  InvalidateGraphEdgesInput,
  ListActiveFactsBySubjectInput,
  ListFactsInput,
  ListMentalModelsInput,
  MarkMemCellsSupersededInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellSearchHit,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelSearchHit,
  MentalModelWriteFence,
  PassageBm25SearchInput,
  SourceEmbeddingPageInput,
  SourceEmbeddingPageRow,
  SourcePassageLookupInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  ReaderFeedbackEffects,
  ReaderEvidenceReceipt,
  RetainFallbackCommitResult,
  RetainMemCellFence,
  RetainScopeFence,
  SettleRetainJobInput,
  StorageBm25SearchInput,
  StorageDenseSearchInput,
  StorageSearchHit,
  TimeRangeSearchInput,
  TimeRangeSearchResult,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  UpsertPassageEmbeddingsInput,
  V9ActiveConsolidationGraph,
  V9CommitWindowInput,
  V9CommitWindowResult,
  V9EligibleIncidenceMatch,
  V9ListEligibleIncidencesInput,
  V9SynthesisRecord,
  V9TemporalWindow,
  V9UnifiedBm25SearchInput,
  V9UnifiedDenseSearchInput,
  V9UnifiedStorageHit,
  V9UnifiedTemporalSearchInput,
  V9UpsertSynthesisInput,
} from '@moonweaveai/orsus-experimental-memory-embedded'

import type { JsonSchemaNode, ManagedEmbeddingSpace } from '@moonweaveai/orsus-experimental-memory-models'
import type {
  DeletionClosure,
  EpisodeChunk,
  EpisodeRecord,
  ExposureReceipt,
  ExposureReceiptReader,
  FactVersionRecord,
  FeedbackEvent,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  HealthReadinessReport,
  MemCellRecord,
  EnqueueMemoryJobInput,
  MemoryJobRecord,
  MemoryUtilityRecord,
  MentalModelRecord,
  ModelRunRecord,
  ObservationRecord,
  ProceduralMemoryRecord,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  RawPassageRecord,
  RetainCheckpoint,
  RetainWindowSourceReceipt,
  SourceRef,
  RetrievalCandidate,
  ReviewHistoryEntry,
  TrajectoryRecord,
  ValidTimeFilter,
  WatermarkSnapshot,
  WorkingState,
} from './types.ts'

export type {
  AdjacentMemCellsInput,
  AtomicDiscourseSpan,
  AtomicIngestCommitInput,
  AtomicIngestCommitResult,
  CommitMemCellResult,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  FactByIdReadOptions,
  FactReadSnapshot,
  FetchPassageWindowInput,
  InvalidateGraphEdgesInput,
  ListActiveFactsBySubjectInput,
  ListMentalModelsInput,
  MarkMemCellsSupersededInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellSearchHit,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelRevisionMatch,
  MentalModelSearchHit,
  MentalModelWriteFence,
  PassageBm25SearchInput,
  SourceEmbeddingPageInput,
  SourceEmbeddingPageRow,
  SourcePassageLookupInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  RetainMemCellFence,
  RetainScopeFence,
  StorageBm25SearchInput,
  StorageDenseSearchInput,
  StorageSearchHit,
  TimeRangeSearchInput,
  TimeRangeSearchResult,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  UpsertPassageEmbeddingsInput,
  V9ActiveConsolidationGraph,
  V9CommitEpisodeInput,
  V9CommitWindowInput,
  V9CommitWindowResult,
  V9EligibleIncidenceMatch,
  V9EntityIncidenceRecord,
  V9EpisodeRecord,
  V9ListEligibleIncidencesInput,
  V9MemoryGranularity,
  V9ReconcileCommitAction,
  V9RelationTriple,
  V9SynthesisRecord,
  V9TemporalWindow,
  V9UnifiedBm25SearchInput,
  V9UnifiedDenseSearchInput,
  V9UnifiedSearchBaseInput,
  V9UnifiedStorageHit,
  V9UnifiedTemporalSearchInput,
  V9UpsertSynthesisInput,
} from '@moonweaveai/orsus-experimental-memory-embedded'

/** Temporal search, adjacent passages, exact subject lookup, and stale-evidence tracking. */
export interface V4StoragePort extends V3MemCellAndMentalModelStoragePort {
  /** Query non-tombstoned MemCells and facts overlapping `[start_utc, end_utc]` within authorized scopes. */
  searchByTimeRange(input: TimeRangeSearchInput): Promise<TimeRangeSearchResult>

  /** Fetch `±radius` immediately preceding/following non-tombstoned MemCells in the same session. */
  getAdjacentMemCells(input: AdjacentMemCellsInput): Promise<readonly MemCellRecord[]>

  /** List ALL active (`is_latest=true`, `valid_to IS NULL`, `recorded_to IS NULL`) facts matching exact normalized `subject_ids`. */
  listActiveFactsBySubject(input: ListActiveFactsBySubjectInput): Promise<readonly FactVersionRecord[]>

  /** Idempotently append `superseded_fact_id` onto `memcells.superseded_fact_ids` for Compose pollution shielding. */
  markMemCellsSupersededByFact(input: MarkMemCellsSupersededInput, fence?: RetainScopeFence): Promise<number>
}

/**
 * Passage and Mental Model storage, including Retain checkpoints. Implementations exposing
 * these records support `MC:<memcell_id>:v1` and `MM:<model_id>:v1` during verification,
 * read finalization, and deletion.
 */
export interface V3MemCellAndMentalModelStoragePort {
  /**
   * Commit one passage idempotently and add any newly completed Retain batch identities.
   * @param record - passage and completion metadata.
   * @param fence - optional scope epoch and source observations to verify in the write transaction.
   * @returns persisted passage and content deduplication status.
   */
  commitMemCell(record: MemCellRecord, fence?: RetainMemCellFence): Promise<CommitMemCellResult>

  /**
   * Read the last retained or pending source interval for one session.
   * @param tenantId - owning tenant.
   * @param namespace - target namespace.
   * @param sessionId - target session.
   * @returns durable checkpoint, when an interval has been reserved.
   */
  getRetainCheckpoint(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<RetainCheckpoint | null>

  /**
   * Read a completed source disposition for this scope's active deletion epoch.
   * @param tenantId - owning tenant.
   * @param namespace - target namespace.
   * @param sessionId - target session.
   * @param sequenceOrStart - authored sequence, or start of an exact interval.
   * @param seqEnd - inclusive end of an exact interval. Omit for point lookup.
   * @returns recorded receipt or null for an uninstrumented, missing or revoked interval.
   */
  getRetainWindowSourceReceipt(
    tenantId: string, namespace: QualifiedNamespace, sessionId: string, sequenceOrStart: number, seqEnd?: number,
  ): Promise<RetainWindowSourceReceipt | null>

  /**
   * Reserve the next interval or complete the pending interval under its source deletion fence.
   * @param checkpoint - source interval and optional completion IDs.
   * @param fence - scope epoch and participating source observation IDs.
   * @returns authoritative checkpoint, including an existing reservation on retry.
   */
  saveRetainCheckpoint(checkpoint: RetainCheckpoint, fence: RetainMemCellFence): Promise<RetainCheckpoint>

  /**
   * Seek bounded MemCell identities intersecting one source in its exact completed Retain interval.
   * @param tenantId - owning tenant.
   * @param namespace - one authorized namespace.
   * @param sessionId - source session.
   * @param windowStart - start sequence of the durable window receipt.
   * @param sequence - source sequence to project.
   * @param limit - maximum identities to return.
   * @returns candidate MemCell identities for authorized hydration.
   */
  getRetainSourceMemCellIds(
    tenantId: string, namespace: QualifiedNamespace, sessionId: string, windowStart: number, sequence: number, limit: number,
  ): Promise<readonly string[]>

  /** Attach or update dense embeddings on existing active MemCells bound to `(embedding_space_id, model_fingerprint)`. */
  upsertMemCellEmbeddings(input: UpsertMemCellEmbeddingsInput): Promise<number>

  /** Execute BM25/FTS lexical search over active, non-tombstoned MemCells. */
  searchMemCellsBm25(input: MemCellBm25SearchInput): Promise<readonly MemCellSearchHit[]>

  /** Execute dense vector search over active, non-tombstoned MemCells matching `embedding_space_id`. */
  searchMemCellsDense(input: MemCellDenseSearchInput): Promise<readonly MemCellSearchHit[]>

  /** Fetch active, non-tombstoned MemCells by ID within authorized scope. */
  getMemCellsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memcellIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly MemCellRecord[]>

  /**
   * List live passages by newest recorded arrival within the authorized namespaces.
   * @param tenantId - owning tenant.
   * @param namespaces - authorized namespaces.
   * @param limit - maximum matching passages.
   * @param recordedTimeCutoff - include passages recorded through this instant.
   * @param offset - number of live ordered matches to skip.
   * @returns live matching passages ordered by recorded arrival.
   */
  listRecentMemCells(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    limit: number,
    recordedTimeCutoff: string,
    offset?: number,
  ): Promise<readonly MemCellRecord[]>

  /**
   * Upsert one evolving Mental Model by tenant, namespace, and model key.
   * @param record - model and its source dependencies.
   * @param expectedScopeEpoch - when supplied, reject a changed scope epoch or tombstoned dependencies.
   * @returns the persisted model with its assigned identity and version.
   */
  upsertMentalModel(record: MentalModelRecord, expectedScopeEpoch?: number, expectedAclVersion?: number): Promise<MentalModelRecord>

  /**
   * Commit Reflect output atomically while every expected revision remains current.
   * @param record - derived model and source dependencies.
   * @param fence - scope epoch, expected target, and exact source revisions.
   * @returns the persisted model, or null when a same-epoch revision changed.
   */
  upsertMentalModelIfCurrent(record: MentalModelRecord, fence: MentalModelWriteFence): Promise<MentalModelRecord | null>

  /**
   * Commit all scoped scene memberships and selections as one fenced transaction.
   * @param changes - ordered records and the expected pre-commit target and evidence revisions.
   * @returns matching committed rows in input order, or null if a competing write won.
   */
  commitSceneModels(changes: readonly {
    readonly record: MentalModelRecord
    readonly fence: MentalModelWriteFence
  }[]): Promise<readonly MentalModelRecord[] | null>

  /** List active, non-tombstoned Mental Models filtered by optional kind, key, or dirty flag. */
  listMentalModels(input: ListMentalModelsInput): Promise<readonly MentalModelRecord[]>

  /** Execute BM25/FTS lexical search over active, non-tombstoned Mental Models. */
  searchMentalModelsBm25(input: MentalModelBm25SearchInput): Promise<readonly MentalModelSearchHit[]>

  /** Execute dense vector search over active, non-tombstoned Mental Models matching `embedding_space_id`. */
  searchMentalModelsDense(input: MentalModelDenseSearchInput): Promise<readonly MentalModelSearchHit[]>

  /** Mark any Mental Models citing any of the specified source IDs as `dirty: true`. */
  markMentalModelsDirtyForSources(input: MarkMentalModelsDirtyInput, fence?: RetainScopeFence): Promise<number>

  /** Fetch exact latest visible fact versions by `fact_id` in authorized namespaces (no recency cap). */
  getFactsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    factIds: readonly string[],
    options?: FactByIdReadOptions,
  ): Promise<readonly FactVersionRecord[]>

  /** Close `valid_to` on active conflicting entity graph edges for Graphiti-style Edge Invalidation. */
  invalidateGraphEdges(input: InvalidateGraphEdgesInput): Promise<number>
}

/**
 * Required Layer 0 raw-passage and trajectory persistence contract implemented by
 * InMemory, Embedded SQLite, and PostgreSQL 17 storage adapters.
 */
export interface Layer0AndTrajectoryStoragePort {
  /** Commit Layer 0 passages synchronously and idempotently by ordinal and `content_hash`. */
  commitRawPassages(input: CommitRawPassagesInput): Promise<CommitRawPassagesResult>

  /** Read a bounded keyset of canonical source spans and the selected space's existing encodings. */
  getSourceEmbeddingPage(input: SourceEmbeddingPageInput): Promise<readonly SourceEmbeddingPageRow[]>

  /** Attach or update dense embeddings on existing Layer 0 passages bound to `(embedding_space_id, model_fingerprint)`. */
  upsertPassageEmbeddings(input: UpsertPassageEmbeddingsInput): Promise<number>

  /** Run synchronous BM25/FTS lexical search over active, non-tombstoned Layer 0 passages. */
  searchPassagesBm25(input: PassageBm25SearchInput): Promise<readonly PassageSearchHit[]>

  /** Seek live canonical source passages by scoped observation ID and optional exact span overlap. */
  getSourcePassages(input: SourcePassageLookupInput): Promise<readonly RawPassageRecord[]>

  /** Run dense cosine/vector search over active, non-tombstoned Layer 0 passages matching `embedding_space_id`. */
  searchPassagesDense(input: PassageDenseSearchInput): Promise<readonly PassageSearchHit[]>

  /** Fetch active, non-tombstoned Layer 0 passages by ID within authorized scope. */
  getPassagesByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    passageIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly RawPassageRecord[]>

  /** Fetch `±window_radius` neighbor passages within `(tenant_id, namespace, session_id)` in sequence order. */
  fetchPassageNeighborWindow(input: FetchPassageWindowInput): Promise<readonly RawPassageRecord[]>

  /** Save a structured environment/workflow trajectory record idempotently by `content_hash`. */
  saveTrajectory(record: TrajectoryRecord): Promise<{ readonly trajectory_id: string; readonly dedup_hit: boolean }>

  /** Retrieve active, non-tombstoned trajectories matching scope, environment/domain, preconditions, and query terms. */
  searchTrajectories(input: TrajectorySearchInput): Promise<readonly TrajectoryRecord[]>
}

export type { RetainFallbackCommitResult } from '@moonweaveai/orsus-experimental-memory-embedded'

/** Internal action receipt metadata for an exact same-fact corroboration. */
export const retainCorroboratedPreviousRevision = Symbol('retainCorroboratedPreviousRevision')

/** Committed fact revision with an optional certified corroboration predecessor. */
export type ConsolidatedFactVersion = FactVersionRecord & {
  readonly [retainCorroboratedPreviousRevision]?: number
}

/** Input passed when committing Stage 4 consolidation actions atomically. */
export interface AtomicConsolidationCommitInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly episode_id: string | null
  readonly episode_revision?: number | undefined
  readonly pipeline_version: string
  readonly expected_scope_epoch: number
  readonly expected_acl_version?: number | undefined
  /** Identifies the same prepared Retain write across retries within the authorized scope. */
  readonly retain_action_key?: string | undefined
  readonly source_observation_ids: readonly string[]
  readonly actions: readonly {
    readonly action: ProposedKnowledgeAction
    /** Stable ID for a newly created fact or successor when the caller owns replay. */
    readonly new_fact_id?: string | undefined
    /** Authored qualifiers when Retain adds a generated qualifier for physical fact identity. */
    readonly canonical_claim_qualifiers?: Readonly<Record<string, unknown>>
    /** Preserve the predecessor’s claim identity when replaying a same-slot legacy update. */
    readonly inherit_canonical_claim_slot?: true
    /** Preserve a newly authored hypothesis without treating it as a supported claim. */
    readonly new_epistemic_status?: 'hypothesis'
    /** Keep a plan-owned multiple-cardinality or hypothesized fact distinct from equivalent propositions. */
    readonly on_equivalent_exists?: 'create_distinct' | 'reject'
    /** Evidence for closing the predecessor, separate from the successor assertion. */
    readonly closure_source_refs?: readonly SourceRef[]
    /** Check a new successor's slot without creating a closure witness for a historical assertion. */
    readonly enforce_successor_slot?: true
    readonly slot_key: string
    readonly proposition_key: string
    readonly independent_families: readonly string[]
    readonly embedding_space_id?: string | null | undefined
    readonly embedding_vector?: readonly number[] | undefined
    readonly model_run_id: string | null
    /** Optional originating v3 MemCell identifier for durable lineage and `D_closure` tracking. */
    readonly source_memcell_id?: string | null | undefined
    /** Optional v3 semantic memory kind (`fact`, `preference`, `experience`, `constraint`). */
    readonly memory_kind?: FactVersionRecord['memory_kind']
    /** Optional v3 relation kind (`updates`, `extends`, `derives`) when modifying a prior fact. */
    readonly relation_kind?: FactVersionRecord['relation_kind']
  }[]
  readonly now_iso: string
}

/**
 * OrsusMem V9 Unified CLS multi-scale storage operations implemented identically by
 * Embedded SQLite (`EmbeddedMemoryStorage`) and PostgreSQL 17 (`PgStorageAdapter`).
 */
export interface V9UnifiedClsStoragePort {
  /**
   * Read scoped aliases or replace selected mappings under a scope lock.
   * @param tenantId - owning tenant.
   * @param namespace - authorized namespace.
   * @param edit - synchronous update returning the replacement rows for their normalized names.
   * @returns the current directory on read, or edited aliases and their affected reference count.
   */
  transactEntityAliases(
    tenantId: string,
    namespace: QualifiedNamespace,
    edit?: (rows: readonly EntityAliasRow[]) => readonly EntityAliasRow[],
  ): Promise<EntityAliasResult>

  /** Commit one Phase 1-2 extraction and reconciliation window atomically with scope epoch fencing. */
  commitV9ExtractionAndReconciliation(input: V9CommitWindowInput): Promise<V9CommitWindowResult>

  /** Execute space-isolated dense vector search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records. */
  searchUnifiedDense(input: V9UnifiedDenseSearchInput): Promise<readonly V9UnifiedStorageHit[]>

  /** Execute multilingual CJK + code BM25 search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records. */
  searchUnifiedBm25(input: V9UnifiedBm25SearchInput): Promise<readonly V9UnifiedStorageHit[]>

  /** Execute first-class temporal interval overlap search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records. */
  searchUnifiedTemporal(input: V9UnifiedTemporalSearchInput): Promise<readonly V9UnifiedStorageHit[]>

  /** Hydrate homogeneous V9 records by canonical `node_id` (`L0:`, `L1:`, `L2:`, `L3:`). */
  getV9NodesByIds(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly node_ids: readonly string[]
    readonly temporal_window: V9TemporalWindow
    readonly recorded_time_cutoff: string
    readonly embedding_space_id?: string | undefined
  }): Promise<ReadonlyMap<string, V9UnifiedStorageHit>>

  /** Query symmetric forward and reverse entity incidences satisfying bitemporal eligibility `E`. */
  listEligibleIncidencesByEntities(input: V9ListEligibleIncidencesInput): Promise<readonly V9EligibleIncidenceMatch[]>

  /** Load the active scope graph (`L1`, `L2`, incidences, and existing syntheses) for Phase 3 consolidation. */
  listActiveGraphForConsolidation(tenantId: string, namespace: QualifiedNamespace): Promise<V9ActiveConsolidationGraph>

  /** List active latest L3 `v9_syntheses` across authorized namespaces. */
  listV9Syntheses(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    communityKey?: string,
    dirtyOnly?: boolean,
  ): Promise<readonly V9SynthesisRecord[]>

  /** Commit a new revision of an L3 community synthesis or scope rolling summary atomically. */
  upsertV9Synthesis(input: V9UpsertSynthesisInput): Promise<V9SynthesisRecord>
}

type StorageCapabilities = Layer0AndTrajectoryStoragePort & V4StoragePort & V9UnifiedClsStoragePort
type RetainCheckpointMethod = 'getRetainCheckpoint' | 'saveRetainCheckpoint'

// Custom adapters can explicitly set an unavailable operation to undefined.
type OptionalStorageCapabilities = {
  [Method in Exclude<keyof StorageCapabilities, RetainCheckpointMethod>]?: StorageCapabilities[Method] | undefined
}

/** Core storage operations for consumers that do not construct a complete memory engine. */
export interface MemoryStoragePort extends Pick<StorageCapabilities, RetainCheckpointMethod>, OptionalStorageCapabilities {
  /** Exact ID and subject lookup support independent valid-time and recorded-time cutoffs. */
  readonly supportsFactReadSnapshots?: true

  /**
   * Compute the stored digest of an observation with text. Absent for adapters that hash the stored text directly.
   * @param content - Stored observation text.
   * @param objectUri - Stored optional object reference.
   * @returns Lowercase hexadecimal SHA-256 for comparison with the ingest receipt.
   */
  readonly observationContentDigest?: ((content: string, objectUri: string | null) => string) | undefined

  /** Ensure the managed space exists before a storage search or write that requires registration. */
  ensureManagedEmbeddingSpace?(tenantId: string, space: ManagedEmbeddingSpace): Promise<void>

  /** Ensure a `scope_state` control row exists and return its current deletion epoch and ACL version. */
  getScopeState(tenantId: string, namespace: QualifiedNamespace): Promise<{
    readonly deletion_epoch: number
    readonly acl_version: number
    readonly read_barrier_until: string | null
  }>

  /**
   * Commit an observation and return its existing receipt on an identical source identity retry.
   * @param input - Observation, working state, and job options.
   * @returns Authoritative observation and session watermarks.
   * @throws An identity conflict if the original observation has different content, namespace, or session.
   */
  commitObservation(input: AtomicIngestCommitInput): Promise<AtomicIngestCommitResult>

  /** Fetch current Working State for a session (returns null before the first observation). */
  getWorkingState(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<WorkingState | null>

  /** Fetch live observations by ID in requested order, restricted to the supplied namespaces when present. */
  getObservationsByIds(
    tenantId: string,
    observationIds: readonly string[],
    namespaces?: readonly QualifiedNamespace[],
  ): Promise<readonly ObservationRecord[]>

  /** List authorized Session and namespace pairs with unprocessed Retain sources. */
  pendingRetainSessions: EmbeddedMemoryStorage['pendingRetainSessions']

  /** Return observation IDs whose Retain segmentation job was explicitly cancelled. */
  listCancelledRetainObservationIds: EmbeddedMemoryStorage['listCancelledRetainObservationIds']

  /** Report whether a committed Retain window source receipt records a disposition for a sequence. */
  hasRetainSourceReceiptForSequence: EmbeddedMemoryStorage['hasRetainSourceReceiptForSequence']

  /** Fetch ordered session observations starting at `fromSeq` up to `limit` (inclusive). */
  listSessionObservations(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    fromSeq: number,
    limit: number,
  ): Promise<readonly ObservationRecord[]>

  /** Persist an encoded episode record, its chunks, evidence edges, and enqueue consolidation. */
  commitEpisode(episode: EpisodeRecord, chunks: readonly EpisodeChunk[]): Promise<void>

  /** Read scoped pin/pause policy and paused-fact evidence matches in a single storage snapshot. */
  readFactControls(input: FactControlRead): Promise<FactControlSnapshot>

  /** Persist an idempotent scoped flag and audit record. Returns false if the fact or its evidence is unavailable. */
  writeFactControl(input: FactControlWrite): Promise<boolean>

  /** Retrieve an episode by ID (latest non-tombstoned revision). */
  getEpisode(tenantId: string, episodeId: string): Promise<EpisodeRecord | null>

  /** List active episodes in authorized namespaces. */
  listEpisodes(tenantId: string, namespaces: readonly QualifiedNamespace[], limit: number): Promise<readonly EpisodeRecord[]>

  /** List authorized visible revisions, in recording order by default or by validity for fact browsing. */
  listFacts(input: ListFactsInput): Promise<readonly FactVersionRecord[]>

  /** Return all bitemporal revisions of a single fact (or episode) for `GET /v1/memories/{id}/history`. */
  getMemoryHistory(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memoryId: string,
    asOfUtc?: string,
  ): Promise<{
    readonly object_kind: 'fact' | 'episode' | 'procedure'
    readonly versions: readonly (FactVersionRecord | EpisodeRecord | ProceduralMemoryRecord)[]
    readonly source_observations: readonly ObservationRecord[]
  } | null>

  /** Atomically validate slot locks, scope epoch, and source tombstones, then commit Stage 4 actions. */
  commitConsolidation(input: AtomicConsolidationCommitInput): Promise<readonly ConsolidatedFactVersion[]>

  /**
   * Commit one sourced Retain fallback if no incompatible current claim overlaps its authored slot and valid interval.
   * @param input - Single new action with a reserved fact ID, source observations, and a replay key.
   * @param evidence - The ordinary assertion path can cite a live observation without text.
   * @returns The exact committed fact or a durable deferral receipt.
   */
  commitRetainFallback(
    input: AtomicConsolidationCommitInput, evidence?: 'assertion',
  ): Promise<RetainFallbackCommitResult>

  /** Execute real BM25 lexical search over authorized facts, episodes, and procedures. */
  searchBm25(input: StorageBm25SearchInput): Promise<readonly StorageSearchHit[]>

  /** Execute real dense vector search strictly within one `embedding_space_id`. */
  searchDense(input: StorageDenseSearchInput): Promise<readonly StorageSearchHit[]>

  /** Authoritatively re-verify live versions, ACL, lineage, and tombstones for candidate IDs. */
  verifyLiveCandidates(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    candidateVersionIds: readonly string[],
    validTime: ValidTimeFilter,
    recordedCutoffIso: string,
  ): Promise<ReadonlyMap<string, RetrievalCandidate>>

  /**
   * Validate proposed retrieved versions against current storage and persist the exposure receipt.
   * @param input - At least one authorized scope, proposed versions, and optional candidate assertions.
   * @returns Receipt with versions admitted for presentation and proposed versions removed during finalization.
   */
  finalizeReadLinearization(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_id: string
    readonly context_pack_id: string
    readonly reader: ExposureReceiptReader
    readonly retrieved_ids: readonly string[]
    readonly presented_ids: readonly string[]
    /** Render the admitted selection and identify exactly the versions delivered to the reader. */
    readonly resolve_reader_presented_ids?: ((admittedIds: readonly string[]) => readonly string[]) | undefined
    /** Resolve exact reader output only from versions admitted under the final read locks. */
    readonly resolve_reader_evidence?: ((admittedIds: readonly string[]) => ReaderEvidenceReceipt) | undefined
    /** Each fact proof remains valid only while the log position at its checked scope is unchanged. */
    readonly proof_candidate_log_positions?: Readonly<Record<string, number>> | undefined
    /** Scope claimed by the retrieval candidate. Absent entries use the stored scope. */
    readonly candidate_namespaces?: Readonly<Record<string, QualifiedNamespace>> | undefined
    /** Revision claimed by the retrieval candidate. For stable Mental Model IDs this is the stored model version. */
    readonly candidate_revisions?: Readonly<Record<string, number>> | undefined
    /** Present the primary selection only if every required mental-model revision is live. */
    readonly complete_presentation?: {
      readonly mental_model_revisions: Readonly<Record<string, number>>
      readonly fallback_presented_ids: readonly string[]
    } | undefined
    readonly now_iso: string
  }): Promise<ExposureReceipt>

  /**
   * Read an exact Context Pack receipt bound to its reader, primary namespace, and readable scopes.
   * @param input - Tenant, query and pack identifiers, authenticated reader, and currently readable namespaces.
   * @returns The receipt, or null when absent, unbound, or inaccessible.
   */
  getExposureReceipt(input: {
    readonly tenant_id: string
    readonly query_id: string
    readonly context_pack_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly reader: ExposureReceiptReader
  }): Promise<ExposureReceipt | null>

  /** Persist a graph relation edge once per tenant and edge ID, rejecting deleted sources. */
  saveGraphEdge(edge: GraphRelationEdge, fence?: RetainScopeFence): Promise<void>

  /** Record the first invalidation of a live edge within the authorized namespaces. */
  invalidateGraphEdge(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly edge_id: string
    readonly invalidated_at: string
    readonly recorded_at: string
  }): Promise<boolean>

  /** Query authorized subgraph edges at a single time. Range predicates are unsupported. */
  listAuthorizedGraphEdges(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    /** When true, return only currently active edges (`valid_to IS NULL`). */
    readonly activeOnly?: boolean | undefined
    /** Retain invalidated and ended edges for entity graph history. */
    readonly include_history?: boolean | undefined
  }): Promise<readonly GraphRelationEdge[]>

  /** Page authored edges or paired V9 endpoints in descending recording time, including a lookahead for ties. */
  listGraphEdgePage: EmbeddedMemoryStorage['listGraphEdgePage']

  /** Build a bounded graph projection for `GET /v1/graph`. */
  getGraphProjection(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly center_id: string | null
    readonly max_hops: number
    readonly max_nodes: number
  }): Promise<GraphProjectionResult>

  /** Save or update a procedural skill record. */
  saveProcedure(procedure: ProceduralMemoryRecord): Promise<void>

  /** List authorized procedural memories filtered by goal type and environment fingerprint. */
  listProcedures(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly goal_type?: string | undefined
    readonly environment_fingerprint?: string | undefined
    readonly include_unvalidated?: boolean | undefined
  }): Promise<readonly ProceduralMemoryRecord[]>

  /**
   * Persist a scoped feedback revision without changing a committed duplicate or another namespace’s feedback.
   * @param event - Authorized feedback event.
   * @param effects - Exact reader effects and scope epochs selected by the pipeline.
   * @returns True when the revision was already committed, false after a new commit.
   */
  recordFeedbackEvent(event: FeedbackEvent, effects: ReaderFeedbackEffects): Promise<boolean>

  /** Fetch task-family utility state for one memory. */
  getMemoryUtility(
    tenantId: string,
    memoryId: string,
    taskFamily: string,
    environmentVersion: string,
  ): Promise<MemoryUtilityRecord | null>

  /** Save updated task-family utility state. */
  saveMemoryUtility(record: MemoryUtilityRecord): Promise<void>

  /** Fetch review history for one memory (used for deterministic replay on late/corrected feedback). */
  listReviewHistory(tenantId: string, memoryId: string): Promise<readonly ReviewHistoryEntry[]>

  /** Commit a logical FSRS review (or revision replacement + checkpoint replay) with CAS version check. */
  commitFsrsReview(input: {
    readonly tenant_id: string
    readonly memory_id: string
    readonly expected_state_version: number
    readonly new_state: FsrsMemoryState
    readonly entry: ReviewHistoryEntry
    readonly superseded_revisions?: readonly { readonly review_id: string; readonly revision: number }[] | undefined
  }): Promise<void>

  /** Fetch current FSRS state of a memory object. */
  getFsrsState(tenantId: string, memoryId: string): Promise<FsrsMemoryState | null>

  /** Enqueue or fetch a durable job by idempotency key. Omit availability for immediate work on the storage clock. */
  enqueueJob(job: EnqueueMemoryJobInput): Promise<MemoryJobRecord>

  /** Claim one ready or expired Retain trigger in the worker's authorized scopes. */
  claimRetainJob(input: ClaimRetainJobInput): Promise<ClaimedRetainJob | null>

  /** Apply one scoped, fenced Retain worker settlement. */
  settleRetainJob(input: SettleRetainJobInput): Promise<void>

  /**
   * Read a background job by ID within the supplied tenant and namespaces.
   * @param input - Authenticated tenant, job identifier, and readable namespaces. An empty list grants no access.
   * @returns Job record or null when absent or inaccessible.
   */
  getJob(input: {
    readonly tenant_id: string
    readonly job_id: string
    readonly namespaces: readonly QualifiedNamespace[]
  }): Promise<MemoryJobRecord | null>

  /** Optional count of unfinished (`pending`, `running`, `retry`) derivation jobs in authorized namespaces. */
  countPendingJobs?(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
  }): Promise<number>

  /** Optional atomic manual retry/cancel transition on the shared durable `jobs` queue. */
  transitionJobStatus?(input: {
    readonly tenant_id: string
    readonly job_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly action: 'retry' | 'cancel'
    readonly now_iso: string
  }): Promise<MemoryJobRecord | null>

  /** Update retention status (`active` | `archived`) on a memory object. */
  setRetentionStatus(tenantId: string, memoryId: string, status: 'active' | 'archived'): Promise<void>

  /** Execute atomic deletion tombstone + epoch bump + dependency closure purge + survivor revalidation. */
  executeDeletionClosure(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly request_id: string
    readonly observation_ids: readonly string[]
    readonly episode_ids: readonly string[]
    readonly fact_ids: readonly string[]
    readonly delete_entire_namespace: boolean
    readonly now_iso: string
  }): Promise<{
    readonly deletion_epoch: number
    readonly closure: DeletionClosure
    readonly cancelled_job_ids: readonly string[]
    readonly revalidated_fact_ids: readonly string[]
  }>

  /** Check whether any of the given IDs are tombstoned/purged. */
  areAnyTombstoned(tenantId: string, ids: readonly string[]): Promise<boolean>

  /** Persist an audited ModelRun record (Ch. 20.3). */
  recordModelRun(run: ModelRunRecord): Promise<void>

  /** Optional read of recent audited ModelRun records for token usage telemetry (Ch. 20.3). */
  listModelRuns?(tenantId: string, limit?: number): Promise<readonly ModelRunRecord[]>

  /** Get current namespace watermarks. */
  getWatermarks(tenantId: string, namespace: QualifiedNamespace): Promise<WatermarkSnapshot>

  /** Check database & index readiness without leaking credentials (Ch. 20.1). */
  checkHealth(): Promise<HealthReadinessReport['components']['database'] & { readonly index_ready: boolean }>
}

/** Storage required to construct the memory engine, including passage and reflection operations. */
export type CompleteMemoryStoragePort = MemoryStoragePort & StorageCapabilities

/** Settlement state for a structured model call that did not return a validated response. */
export type StructuredFailureSettlement = 'not_dispatched' | 'dispatched_unacknowledged' | 'model_rejected'

/** Input for preflight structured request budget negotiation against the live bound model. */
export interface PlanStructuredModelRequestInput {
  readonly role: 'router_llm' | 'writer_llm' | 'resolver_llm' | 'judge_llm' | 'answer_llm'
  readonly task_type: string
  readonly prompt_version: string
  readonly schema_version: string
  readonly response_schema?: JsonSchemaNode | undefined
  readonly system: string
  readonly user: string
  readonly max_output_tokens?: number | undefined
}

/** Redacted per-request token budget plan returned by {@link MemoryModelPort.planStructuredRequest}. */
export interface StructuredModelRequestPlan {
  readonly system_tokens: number
  readonly user_tokens: number
  readonly schema_tokens: number
  readonly reserve_output_tokens: number
  readonly framing_tokens: number
  readonly total_tokens: number
  readonly serve_limit_tokens: number
  readonly available_user_tokens: number
  readonly within_budget: boolean
}

/** Model runtime port satisfied by `@moonweaveai/orsus-experimental-memory-models` or deterministic test adapters. */
export interface MemoryModelPort {
  /** Report the managed encoding space at the start of a new memory operation. */
  currentEmbeddingSpace?(): ManagedEmbeddingSpace | undefined

  /**
   * Refresh a managed route if needed before an operation pins its encoder.
   * @returns The active managed space, or undefined when it is unavailable.
   */
  resolveEmbeddingSpace?(): Promise<ManagedEmbeddingSpace | undefined>

  /** Pinned document encoder identity for fixed model routes, if available in this space. */
  documentEmbeddingEncoder?(spaceId: string): {
    readonly modelId: string
    readonly modelRevision: string
    readonly documentTemplateVersion: string
    readonly maxInputTokens: number
  } | undefined

  /**
   * Assert that a configured LLM is available even when a request can finish without a model call.
   * @param role - LLM role used by the operation.
   */
  assertLlmConfigured?(role: 'resolver_llm' | 'writer_llm'): Promise<void>

  /** Embed query or document texts strictly following the model's paired encoding protocol. */
  embed(input: {
    readonly texts: readonly string[]
    readonly role: 'query' | 'document'
    readonly embedding_space_id: string
    readonly deadline_ms?: number | undefined
    /** Avoid caching vectors derived from uncommitted source-dependent content. */
    readonly bypass_cache?: boolean | undefined
  }): Promise<{
    readonly vectors: readonly (readonly number[])[]
    readonly embedding_space_id: string
    readonly model_id: string
    readonly model_revision: string
    readonly tokens_used: number
    readonly latency_ms: number
    readonly cache_hit: boolean
  }>

  /** Cross-encoder rerank bounded candidates against a query (NEVER cosine similarity!). */
  rerank(input: {
    readonly query: string
    readonly candidates: readonly { readonly id: string; readonly text: string }[]
    readonly deadline_ms?: number | undefined
  }): Promise<{
    readonly scores: readonly { readonly id: string; readonly raw_logit: number; readonly normalized_score: number }[]
    readonly score_type: 'raw_logit_difference'
    readonly model_id: string
    readonly model_revision: string
    readonly tokens_used: number
    readonly latency_ms: number
  }>

  /**
   * Plan token usage for a structured JSON request against the bound model's real context limit and output reserve.
   * Never dispatches a network call or throws on input overflow.
   * @param input - role, task metadata, prompt text, optional response schema, and output ceiling.
   * @returns redacted token accounting, available user-token headroom, and `within_budget` flag.
   */
  planStructuredRequest?(
    input: PlanStructuredModelRequestInput,
  ): Promise<StructuredModelRequestPlan> | StructuredModelRequestPlan

  /**
   * Generate structured JSON for a named model role and validate its schema. Retain requests use the anchored v14 claim envelope.
   * @param input - prompt, response schema, source IDs, and model budget.
   * @returns schema-validated JSON for the caller to narrow and the model run metadata.
   */
  generateJson(input: {
    readonly role: 'router_llm' | 'writer_llm' | 'resolver_llm' | 'judge_llm' | 'answer_llm'
    readonly task_type: string
    readonly prompt_version: string
    readonly schema_version: string
    /** Structured response fields tied to the candidates offered in this request. */
    readonly response_schema?: JsonSchemaNode
    readonly system: string
    readonly user: string
    readonly input_source_ids: readonly string[]
    /** Caller output ceiling. A bound role may use a smaller configured reserve when the mandatory input cannot fit. */
    readonly max_output_tokens?: number | undefined
    readonly deadline_ms?: number | undefined
  }): Promise<{
    readonly data: unknown
    readonly model_run: Omit<ModelRunRecord, 'tenant_id'>
  }>

  /**
   * Count text for internal budgets and for reader text when no reader encoding is configured.
   * @param text - text whose tokens count against the relevant budget.
   * @returns token count or estimate. If omitted, the pipeline estimates the count.
   */
  countTokens?(text: string): number
  /** Built-in approximate counter identity. An unlabeled model-port count is reported as unspecified. */
  readonly countTokensMeasurement?: 'estimated:conservative-cjk' | undefined

  /** Invalidate model response caches associated with deleted object IDs (Ch. 18.4, 20.4). */
  purgeCacheForObjects?(tenantId: string, objectIds: readonly string[]): Promise<number>

  /** Check model gateway readiness without exposing API keys. */
  checkHealth(): Promise<HealthReadinessReport['components']['models']>
}

/** Mathematical primitives port bound directly to `@moonweaveai/orsus-experimental-memory-math`. */
export interface MemoryMathPort {
  /**
   * Compute RRF score for one candidate.
   * @param ranks - one weighted 1-based rank per contributing channel.
   * @param k - positive smoothing constant resolved from Recall configuration.
   * @returns the sum of weighted reciprocal ranks.
   */
  computeRrf(ranks: readonly { readonly rank: number; readonly weight: number }[], k: number): number

  /** Compute authorized subgraph Personalized PageRank (`RET-08`) with dangling mass return to `seedDist`. */
  runAuthorizedPpr(input: {
    readonly node_ids: readonly string[]
    readonly edges: readonly { readonly from: string; readonly to: string; readonly weight: number }[]
    readonly seed_weights: ReadonlyMap<string, number>
    readonly damping: number
    readonly max_iterations: number
    readonly tolerance: number
  }): { readonly scores: ReadonlyMap<string, number>; readonly converged: boolean; readonly iterations: number }

  /** Compute replay priority score `s_replay` (`LIFE-01`). */
  computeReplayPriority(input: {
    readonly importance: number
    readonly gap_value: number
    readonly conflict_value: number
    readonly drift_value: number
    readonly cost_estimate: number
  }): number
}
