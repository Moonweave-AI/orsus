/**
 * Explicit adapter ports separating the 8-stage pipeline from concrete storage (`memory-pg`),
 * model runtime (`memory-models`), and math (`memory-math`) implementations.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/ports
 */

import type {
  BitemporalAsOfSpec,
  ChronologicalSupersessionRecord,
  ChronologicalTimelineResult,
  ChronologicalTimelineSpec,
  EvidenceGapCoverageResult,
  EvidenceGapSlot,
  EvidenceSlotObservation,
  GapCoverageQuantity,
  MemR3ControllerSpec,
  MemR3LoopState,
  MemR3RoundProgressResult,
  MemR3StopDecision,
  MultiLayerRankedItem,
  MultiLayerRankedList,
  MultiLayerRrfFusedEntry,
  MultiLayerRrfSpec,
} from '@moonweaveai/orsus-experimental-memory-math'
import type {
  DeletionClosure,
  EpisodeChunk,
  EpisodeRecord,
  EpisodeSpan,
  ExposureReceipt,
  FactVersionRecord,
  FeedbackEvent,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  HealthReadinessReport,
  MemCellRecord,
  MemoryJobRecord,
  MemoryUtilityRecord,
  MentalModelKind,
  MentalModelRecord,
  ModelRunRecord,
  ObservationRecord,
  ProceduralMemoryRecord,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  RawPassageRecord,
  RetrievalCandidate,
  ReviewHistoryEntry,
  TrajectoryOutcome,
  TrajectoryRecord,
  ValidTimeFilter,
  WatermarkSnapshot,
  WorkingState,
  WritePolicyRecord,
} from './types.ts'

/** Ranked search hit returned by a lexical (BM25) or dense vector index adapter. */
export interface StorageSearchHit {
  readonly memory_version_id: string
  readonly object_id: string
  readonly revision: number
  readonly object_kind: 'fact' | 'episode' | 'procedure' | 'raw_passage' | 'trajectory' | 'memcell' | 'mental_model'
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly chunk_offset?: { readonly start: number; readonly end: number } | undefined
}

/** Ranked v3 MemCell search hit returned by BM25 or dense vector search. */
export interface MemCellSearchHit {
  readonly memory_version_id: string
  readonly memcell_id: string
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly memcell: MemCellRecord
}

/** Ranked v3 MentalModel search hit returned by BM25 or dense vector search. */
export interface MentalModelSearchHit {
  readonly memory_version_id: string
  readonly model_id: string
  readonly model_key: string
  readonly model_kind: MentalModelKind
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly model: MentalModelRecord
}

/** Result of committing one v3 MemCell idempotently by `(tenant_id, namespace, content_hash)`. */
export interface CommitMemCellResult {
  readonly memcell: MemCellRecord
  readonly dedup_hit: boolean
}

/** Input passed when attaching or refreshing dense vectors on v3 MemCells. */
export interface UpsertMemCellEmbeddingsInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly embedding_space_id: string
  readonly model_fingerprint: string
  readonly embeddings: readonly {
    readonly memcell_id: string
    readonly vector: readonly number[]
  }[]
}

/** Input for lexical (BM25/FTS) search over active, non-tombstoned v3 MemCells. */
export interface MemCellBm25SearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
}

/** Input for dense vector search over active, non-tombstoned v3 MemCells bound to one embedding space. */
export interface MemCellDenseSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
}

/** Input for listing consolidated Mental Models in authorized scopes. */
export interface ListMentalModelsInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly model_kind?: MentalModelKind | undefined
  readonly model_key?: string | undefined
  readonly dirty_only?: boolean | undefined
  readonly limit?: number | undefined
}

/** Input for lexical (BM25/FTS) search over active, non-tombstoned v3 Mental Models. */
export interface MentalModelBm25SearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly model_kind?: MentalModelKind | undefined
}

/** Input for dense vector search over active, non-tombstoned v3 Mental Models bound to one embedding space. */
export interface MentalModelDenseSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly model_kind?: MentalModelKind | undefined
}

/** Input for marking Mental Models dirty when any referenced fact, MemCell, or observation changes. */
export interface MarkMentalModelsDirtyInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly fact_ids?: readonly string[] | undefined
  readonly memcell_ids?: readonly string[] | undefined
  readonly observation_ids?: readonly string[] | undefined
}

/** Input for closing `valid_to` on conflicting active entity graph edges (Graphiti Edge Invalidation). */
export interface InvalidateGraphEdgesInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly source_id: string
  readonly relation?: string | undefined
  readonly valid_to: string
  readonly now_iso: string
}

/**
 * Required v3 MemCell and MentalModel storage contract implemented by
 * InMemory, Embedded `node:sqlite` (schema v3), and PostgreSQL 17 (migration `004`) adapters.
 * Every adapter must also support `MC:<memcell_id>:v1` and `MM:<model_id>:v1` inside
 * `verifyLiveCandidates`, `finalizeReadLinearization`, and `executeDeletionClosure`.
 */
export interface V3MemCellAndMentalModelStoragePort {
  /** Commit one coherent multi-turn MemCell idempotently by `(tenant_id, namespace, content_hash)`. */
  commitMemCell(record: MemCellRecord): Promise<CommitMemCellResult>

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

  /** Upsert one evolving Mental Model keyed by `(tenant_id, namespace, model_key)`, incrementing version monotonically. */
  upsertMentalModel(record: MentalModelRecord): Promise<MentalModelRecord>

  /** List active, non-tombstoned Mental Models filtered by optional kind, key, or dirty flag. */
  listMentalModels(input: ListMentalModelsInput): Promise<readonly MentalModelRecord[]>

  /** Execute BM25/FTS lexical search over active, non-tombstoned Mental Models. */
  searchMentalModelsBm25(input: MentalModelBm25SearchInput): Promise<readonly MentalModelSearchHit[]>

  /** Execute dense vector search over active, non-tombstoned Mental Models matching `embedding_space_id`. */
  searchMentalModelsDense(input: MentalModelDenseSearchInput): Promise<readonly MentalModelSearchHit[]>

  /** Mark any Mental Models citing any of the specified source IDs as `dirty: true`. */
  markMentalModelsDirtyForSources(input: MarkMentalModelsDirtyInput): Promise<number>

  /** Fetch exact latest visible fact versions by `fact_id` in authorized namespaces (no recency cap). */
  getFactsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    factIds: readonly string[],
    options?: { readonly activeOnly?: boolean | undefined },
  ): Promise<readonly FactVersionRecord[]>

  /** Close `valid_to` on active conflicting entity graph edges for Graphiti-style Edge Invalidation. */
  invalidateGraphEdges(input: InvalidateGraphEdgesInput): Promise<number>
}

/** Ranked Layer 0 passage search hit returned by BM25 or dense passage search. */
export interface PassageSearchHit {
  readonly memory_version_id: string
  readonly passage_id: string
  readonly observation_id: string
  readonly session_id: string
  readonly sequence: number
  readonly passage_ordinal: number
  readonly namespace: QualifiedNamespace
  readonly raw_score: number
  readonly rank: number
  readonly passage: RawPassageRecord
}

/** Input passed when committing deterministic Layer 0 passages for an observation. */
export interface CommitRawPassagesInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly observation_id: string
  readonly passages: readonly RawPassageRecord[]
}

/** Result of committing Layer 0 passages idempotently. */
export interface CommitRawPassagesResult {
  readonly committed: readonly RawPassageRecord[]
  readonly inserted_count: number
  readonly dedup_count: number
}

/** Input passed when asynchronously attaching dense vectors to committed Layer 0 passages. */
export interface UpsertPassageEmbeddingsInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly embedding_space_id: string
  readonly model_fingerprint: string
  readonly embeddings: readonly {
    readonly passage_id: string
    readonly vector: readonly number[]
  }[]
}

/** Input for lexical (BM25/FTS) search over Layer 0 raw passages. */
export interface PassageBm25SearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
}

/** Input for dense vector search over Layer 0 raw passages bound to one embedding space. */
export interface PassageDenseSearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query_vector: readonly number[]
  readonly embedding_space_id: string
  readonly valid_time: ValidTimeFilter
  readonly recorded_time_cutoff: string
  readonly limit: number
  readonly session_id?: string | undefined
}

/** Input for fetching `±window_radius` neighboring passages around a session sequence anchor. */
export interface FetchPassageWindowInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly session_id: string
  readonly center_sequence: number
  readonly window_radius: number
  readonly recorded_time_cutoff: string
  readonly max_passages: number
}

/** Input for structured environment/workflow trajectory retrieval. */
export interface TrajectorySearchInput {
  readonly tenant_id: string
  readonly namespaces: readonly QualifiedNamespace[]
  readonly query: string
  readonly environment_id?: string | undefined
  readonly domain?: string | undefined
  readonly outcome?: TrajectoryOutcome | undefined
  readonly preconditions?: readonly string[] | undefined
  readonly recorded_time_cutoff: string
  readonly limit: number
}

/**
 * Required Layer 0 raw-passage and trajectory persistence contract implemented by
 * InMemory, Embedded SQLite, and PostgreSQL 17 storage adapters.
 */
export interface Layer0AndTrajectoryStoragePort {
  /** Commit Layer 0 passages synchronously and idempotently by ordinal and `content_hash`. */
  commitRawPassages(input: CommitRawPassagesInput): Promise<CommitRawPassagesResult>

  /** Attach or update dense embeddings on existing Layer 0 passages bound to `(embedding_space_id, model_fingerprint)`. */
  upsertPassageEmbeddings(input: UpsertPassageEmbeddingsInput): Promise<number>

  /** Run synchronous BM25/FTS lexical search over active, non-tombstoned Layer 0 passages. */
  searchPassagesBm25(input: PassageBm25SearchInput): Promise<readonly PassageSearchHit[]>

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

/** Input passed when atomically committing one observation in Stage 1. */
export interface AtomicIngestCommitInput {
  readonly observation: ObservationRecord
  readonly working_state: WorkingState
  readonly enqueue_segmentation_job: boolean
  readonly fast_path_instruction?: 'remember' | 'correct' | 'forget' | undefined
}

/** Result of an atomic observation commit transaction. */
export interface AtomicIngestCommitResult {
  readonly observation: ObservationRecord
  readonly dedup_hit: boolean
  readonly watermarks: WatermarkSnapshot
  readonly segmentation_job_id: string | null
  readonly fast_path_job_id: string | null
  readonly working_state_version: number
}

/** Input passed when committing Stage 4 consolidation actions atomically. */
export interface AtomicConsolidationCommitInput {
  readonly tenant_id: string
  readonly namespace: QualifiedNamespace
  readonly episode_id: string | null
  readonly episode_revision?: number | undefined
  readonly pipeline_version: string
  readonly expected_scope_epoch: number
  readonly source_observation_ids: readonly string[]
  readonly actions: readonly {
    readonly action: ProposedKnowledgeAction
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

/** Storage port satisfied by PostgreSQL (`memory-pg`) or the deterministic in-memory adapter for unit tests. */
export interface MemoryStoragePort {
  /** Ensure a `scope_state` control row exists and return its current deletion epoch and ACL version. */
  getScopeState(tenantId: string, namespace: QualifiedNamespace): Promise<{
    readonly deletion_epoch: number
    readonly acl_version: number
    readonly read_barrier_until: string | null
  }>

  /** Atomically commit an observation, session sequence, namespace log position, outbox, and optional jobs. */
  commitObservation(input: AtomicIngestCommitInput): Promise<AtomicIngestCommitResult>

  /** Fetch current Working State for a session (returns null before the first observation). */
  getWorkingState(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<WorkingState | null>

  /** Upsert Working State for a session. */
  saveWorkingState(state: WorkingState): Promise<WorkingState>

  /** Fetch the active write policy for a namespace, if configured. */
  getWritePolicy(tenantId: string, namespace: QualifiedNamespace): Promise<WritePolicyRecord | null>

  /** Save or update a versioned write policy for a namespace. */
  saveWritePolicy(policy: WritePolicyRecord): Promise<void>

  /** Fetch observations by explicit IDs within a tenant (excluding tombstoned/purged rows). */
  getObservationsByIds(tenantId: string, observationIds: readonly string[]): Promise<readonly ObservationRecord[]>

  /** Fetch ordered session observations starting at `fromSeq` up to `limit` (inclusive). */
  listSessionObservations(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    fromSeq: number,
    limit: number,
  ): Promise<readonly ObservationRecord[]>

  /** Fetch surrounding raw observation window around one anchor observation for `expand_source`. */
  expandObservationWindow(
    tenantId: string,
    namespace: QualifiedNamespace,
    observationId: string,
    windowRadius: number,
  ): Promise<readonly ObservationRecord[]>

  /** Read and advance the session segmentation cursor and provisional tail buffer. */
  getSegmentationCursor(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
  ): Promise<{ readonly next_segment_start_seq: number; readonly provisional_span: EpisodeSpan | null }>

  /** Atomically persist finalized/provisional spans, advance cursor, and enqueue Stage 3 encode jobs. */
  commitSegmentation(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly session_id: string
    readonly finalized_spans: readonly EpisodeSpan[]
    readonly provisional_span: EpisodeSpan | null
    readonly next_segment_start_seq: number
    readonly late_revisions: readonly EpisodeSpan[]
  }): Promise<{ readonly encode_job_ids: readonly string[] }>

  /** List finalized spans already committed for a session (for late-message revision checks). */
  listFinalizedSpans(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<readonly EpisodeSpan[]>

  /** Persist an encoded episode record, its chunks, evidence edges, and enqueue consolidation. */
  commitEpisode(episode: EpisodeRecord, chunks: readonly EpisodeChunk[]): Promise<void>

  /** Retrieve an episode by ID (latest non-tombstoned revision). */
  getEpisode(tenantId: string, episodeId: string): Promise<EpisodeRecord | null>

  /** List active episodes in authorized namespaces. */
  listEpisodes(tenantId: string, namespaces: readonly QualifiedNamespace[], limit: number): Promise<readonly EpisodeRecord[]>

  /** List facts visible under bitemporal cutoffs and authorized namespaces. */
  listFacts(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time?: ValidTimeFilter | undefined
    readonly recorded_time_cutoff?: string | undefined
    readonly include_superseded?: boolean | undefined
    readonly include_tombstoned?: boolean | undefined
    /** When true, restrict strictly to active current-state rows (`valid_to IS NULL` and `is_latest !== false`). */
    readonly activeOnly?: boolean | undefined
    readonly subject_id?: string | undefined
    readonly slot_key?: string | undefined
    readonly fact_id?: string | undefined
    readonly limit?: number | undefined
  }): Promise<readonly FactVersionRecord[]>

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
  commitConsolidation(input: AtomicConsolidationCommitInput): Promise<readonly FactVersionRecord[]>

  /** Execute real BM25 lexical search over authorized facts, episodes, and procedures. */
  searchBm25(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    /** When true, filter out superseded/invalidated facts (`valid_to IS NULL` and `is_latest !== false`). */
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]>

  /** Execute real dense vector search strictly within one `embedding_space_id`. */
  searchDense(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_vector: readonly number[]
    readonly embedding_space_id: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    /** When true, filter out superseded/invalidated facts (`valid_to IS NULL` and `is_latest !== false`). */
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]>

  /** Authoritatively re-verify live versions, ACL, lineage, and tombstones for candidate IDs. */
  verifyLiveCandidates(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    candidateVersionIds: readonly string[],
    validTime: ValidTimeFilter,
    recordedCutoffIso: string,
  ): Promise<ReadonlyMap<string, RetrievalCandidate>>

  /** Execute the final read linearization gate transaction and persist exposure receipt (Ch. 19.5). */
  finalizeReadLinearization(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_id: string
    readonly context_pack_id: string
    readonly retrieved_ids: readonly string[]
    readonly presented_ids: readonly string[]
    readonly candidate_namespaces?: Readonly<Record<string, QualifiedNamespace>> | undefined
    readonly now_iso: string
  }): Promise<ExposureReceipt>

  /** Check whether an exposure receipt exists and return its recorded presented/retrieved IDs. */
  getExposureReceipt(tenantId: string, queryId: string, contextPackId: string): Promise<ExposureReceipt | null>

  /** Persist a graph relation edge. */
  saveGraphEdge(edge: GraphRelationEdge): Promise<void>

  /** Query authorized subgraph edges (filtering ACL/time/status BEFORE propagation per Ch. 15.8). */
  listAuthorizedGraphEdges(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    /** When true, return only currently active edges (`valid_to IS NULL`). */
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly GraphRelationEdge[]>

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

  /** Check whether `(feedback_event_id, revision)` was already processed. */
  isFeedbackProcessed(tenantId: string, feedbackEventId: string, revision: number): Promise<boolean>

  /** Persist a feedback event revision atomically. */
  recordFeedbackEvent(event: FeedbackEvent): Promise<void>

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

  /** Enqueue or fetch a durable background job by `(tenant_id, job_type, idempotency_key)`. */
  enqueueJob(job: Omit<MemoryJobRecord, 'job_id' | 'attempts' | 'fence' | 'leased_until' | 'lease_owner' | 'result_ref'>): Promise<MemoryJobRecord>

  /** Read a background job by ID for `GET /v1/jobs/{id}`. */
  getJob(tenantId: string, jobId: string): Promise<MemoryJobRecord | null>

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

  /** Optional Layer 0 passage commit (required by `Layer0AndTrajectoryStoragePort`). */
  commitRawPassages?: Layer0AndTrajectoryStoragePort['commitRawPassages'] | undefined

  /** Optional Layer 0 dense embedding attachment (required by `Layer0AndTrajectoryStoragePort`). */
  upsertPassageEmbeddings?: Layer0AndTrajectoryStoragePort['upsertPassageEmbeddings'] | undefined

  /** Optional Layer 0 BM25/FTS lexical search (required by `Layer0AndTrajectoryStoragePort`). */
  searchPassagesBm25?: Layer0AndTrajectoryStoragePort['searchPassagesBm25'] | undefined

  /** Optional Layer 0 dense vector search (required by `Layer0AndTrajectoryStoragePort`). */
  searchPassagesDense?: Layer0AndTrajectoryStoragePort['searchPassagesDense'] | undefined

  /** Optional Layer 0 passage batch lookup (required by `Layer0AndTrajectoryStoragePort`). */
  getPassagesByIds?: Layer0AndTrajectoryStoragePort['getPassagesByIds'] | undefined

  /** Optional Layer 0 `±n` neighbor window fetch (required by `Layer0AndTrajectoryStoragePort`). */
  fetchPassageNeighborWindow?: Layer0AndTrajectoryStoragePort['fetchPassageNeighborWindow'] | undefined

  /** Optional trajectory record persistence (required by `Layer0AndTrajectoryStoragePort`). */
  saveTrajectory?: Layer0AndTrajectoryStoragePort['saveTrajectory'] | undefined

  /** Optional trajectory search (required by `Layer0AndTrajectoryStoragePort`). */
  searchTrajectories?: Layer0AndTrajectoryStoragePort['searchTrajectories'] | undefined

  /** Optional v3 MemCell commit (required by `V3MemCellAndMentalModelStoragePort`). */
  commitMemCell?: V3MemCellAndMentalModelStoragePort['commitMemCell'] | undefined

  /** Optional v3 MemCell dense embedding attachment (required by `V3MemCellAndMentalModelStoragePort`). */
  upsertMemCellEmbeddings?: V3MemCellAndMentalModelStoragePort['upsertMemCellEmbeddings'] | undefined

  /** Optional v3 MemCell BM25/FTS lexical search (required by `V3MemCellAndMentalModelStoragePort`). */
  searchMemCellsBm25?: V3MemCellAndMentalModelStoragePort['searchMemCellsBm25'] | undefined

  /** Optional v3 MemCell dense vector search (required by `V3MemCellAndMentalModelStoragePort`). */
  searchMemCellsDense?: V3MemCellAndMentalModelStoragePort['searchMemCellsDense'] | undefined

  /** Optional v3 MemCell batch lookup (required by `V3MemCellAndMentalModelStoragePort`). */
  getMemCellsByIds?: V3MemCellAndMentalModelStoragePort['getMemCellsByIds'] | undefined

  /** Optional v3 Mental Model upsert (required by `V3MemCellAndMentalModelStoragePort`). */
  upsertMentalModel?: V3MemCellAndMentalModelStoragePort['upsertMentalModel'] | undefined

  /** Optional v3 Mental Model list (required by `V3MemCellAndMentalModelStoragePort`). */
  listMentalModels?: V3MemCellAndMentalModelStoragePort['listMentalModels'] | undefined

  /** Optional v3 Mental Model BM25/FTS lexical search (required by `V3MemCellAndMentalModelStoragePort`). */
  searchMentalModelsBm25?: V3MemCellAndMentalModelStoragePort['searchMentalModelsBm25'] | undefined

  /** Optional v3 Mental Model dense vector search (required by `V3MemCellAndMentalModelStoragePort`). */
  searchMentalModelsDense?: V3MemCellAndMentalModelStoragePort['searchMentalModelsDense'] | undefined

  /** Optional v3 Mental Model dirty-marking on source mutations (required by `V3MemCellAndMentalModelStoragePort`). */
  markMentalModelsDirtyForSources?: V3MemCellAndMentalModelStoragePort['markMentalModelsDirtyForSources'] | undefined

  /** Optional v3 batch fetch of exact latest visible facts by `fact_id` (required by `V3MemCellAndMentalModelStoragePort`). */
  getFactsByIds?: V3MemCellAndMentalModelStoragePort['getFactsByIds'] | undefined

  /** Optional Graphiti-style active graph edge invalidation (required by `V3MemCellAndMentalModelStoragePort`). */
  invalidateGraphEdges?: V3MemCellAndMentalModelStoragePort['invalidateGraphEdges'] | undefined
}

/** Model runtime port satisfied by `@moonweaveai/orsus-experimental-memory-models` or deterministic test adapters. */
export interface MemoryModelPort {
  /** Embed query or document texts strictly following the model's paired encoding protocol. */
  embed(input: {
    readonly texts: readonly string[]
    readonly role: 'query' | 'document'
    readonly embedding_space_id: string
    readonly deadline_ms?: number | undefined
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

  /** Optional NLI triage returning normalized probabilities keyed dynamically by label. */
  nli?(input: {
    readonly pairs: readonly { readonly premise: string; readonly hypothesis: string }[]
  }): Promise<readonly { readonly entailment: number; readonly contradiction: number; readonly neutral: number }[]>

  /** Structured JSON generation for a named role (`router_llm` | `writer_llm` | `resolver_llm` | `judge_llm`). */
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- callers specify the typed JSON schema response.
  generateJson<T>(input: {
    readonly role: 'router_llm' | 'writer_llm' | 'resolver_llm' | 'judge_llm'
    readonly task_type: string
    readonly prompt_version: string
    readonly schema_version: string
    readonly system: string
    readonly user: string
    readonly input_source_ids: readonly string[]
    readonly max_output_tokens?: number | undefined
    readonly deadline_ms?: number | undefined
  }): Promise<{
    readonly data: T
    readonly model_run: Omit<ModelRunRecord, 'tenant_id'>
  }>

  /** Exact token counter for the target answer model (falls back to conservative CJK estimator if omitted). */
  countTokens?(text: string): number

  /** Invalidate model response caches associated with deleted object IDs (Ch. 18.4, 20.4). */
  purgeCacheForObjects?(tenantId: string, objectIds: readonly string[]): Promise<number>

  /** Check model gateway readiness without exposing API keys. */
  checkHealth(): Promise<HealthReadinessReport['components']['models']>
}

/** Mathematical primitives port bound directly to `@moonweaveai/orsus-experimental-memory-math`. */
export interface MemoryMathPort {
  /** Compute RRF score from 1-based channel ranks with explicit `k` (`30` or `60`). */
  computeRrf(ranks: readonly { readonly rank: number; readonly weight: number }[], k: number): number

  /** Compute cosine similarity between two unit-normalized vectors (rejecting non-finite / near-zero). */
  cosineSimilarity(a: readonly number[], b: readonly number[]): number

  /** Compute FSRS-6 retrievability `R_6(deltaDays, stabilityDays)`. */
  fsrsRetrievability(deltaDays: number, stabilityDays: number): number

  /** Apply FSRS-6 state transition from OLD `(S, D)` and rating `G in {1,2,3,4}`. */
  fsrsStep(input: {
    readonly state: FsrsMemoryState | null
    readonly rating: 1 | 2 | 3 | 4
    readonly elapsed_days: number
    readonly same_day_enabled: boolean
    readonly surprise_boost?: number | undefined
  }): {
    readonly stability_days: number
    readonly difficulty: number
    readonly retrievability: number
    readonly parameter_hash: string
  }

  /** Apply FSRS activation gate `s_base * [epsilon + (1 - epsilon) * R]^gamma` rejecting negative `s_base`. */
  applyFsrsActivationGate(
    baseScore: number,
    retrievability: number,
    epsilon: number,
    gamma: number,
  ): number

  /** Compute authorized subgraph Personalized PageRank (`RET-08`) with dangling mass return to `seedDist`. */
  runAuthorizedPpr(input: {
    readonly node_ids: readonly string[]
    readonly edges: readonly { readonly from: string; readonly to: string; readonly weight: number }[]
    readonly seed_weights: ReadonlyMap<string, number>
    readonly damping: number
    readonly max_iterations: number
    readonly tolerance: number
  }): { readonly scores: ReadonlyMap<string, number>; readonly converged: boolean; readonly iterations: number }

  /** Compute task-family utility EMA update `(1 - eta) * u_old + eta * r` (`MATH-015`, `FB-02`). */
  updateUtilityEma(currentEstimate: number, reward: number, learningRate: number): number

  /** Compute replay priority score `s_replay` (`LIFE-01`). */
  computeReplayPriority(input: {
    readonly importance: number
    readonly gap_value: number
    readonly conflict_value: number
    readonly drift_value: number
    readonly cost_estimate: number
  }): number

  /** Compute BOCPD boundary changepoint probability over a sequence of adjacent topic distances. */
  detectChangepointIndices(topicDistances: readonly number[], threshold?: number): readonly number[]

  /** Convert a cosine similarity in `[-1, 1]` to normalized novelty `(1 - s) / 2` in `[0, 1]` (MATH-018). */
  noveltyFromCosine(cosine: number): number

  /** Fuse N weighted ranked lists across memory layers with explicit dedup key (B-06, MATH-052 / RET-04). */
  fuseMultiLayerRrf<T>(
    lists: readonly MultiLayerRankedList<T>[],
    spec: MultiLayerRrfSpec,
    getDedupKey: (item: MultiLayerRankedItem<T>, listId: string) => string,
  ): readonly MultiLayerRrfFusedEntry<T>[]

  /** Evaluate weighted MemR3 evidence-gap coverage and unresolved required slot set (MATH-010, Ch. 15.9). */
  evaluateEvidenceGapCoverage(
    slots: readonly EvidenceGapSlot[],
    evidenceItems: readonly EvidenceSlotObservation[],
    spec: MemR3ControllerSpec,
  ): EvidenceGapCoverageResult

  /** Compute round-to-round marginal coverage progress and stall counter update (MATH-011 / MATH-013). */
  evaluateMemR3RoundProgress(
    previousCoverage: GapCoverageQuantity,
    currentCoverage: GapCoverageQuantity,
    newlyAcceptedEvidenceCount: number,
    previousStallRounds: number,
    spec: MemR3ControllerSpec,
  ): MemR3RoundProgressResult

  /** Evaluate deterministic MemR3 stopping condition `Stop_k` and MATH-012 action recommendation. */
  evaluateMemR3Stop(state: MemR3LoopState, spec: MemR3ControllerSpec): MemR3StopDecision

  /** Sort and classify bitemporal supersession records at an As-Of point `(validAtMs, recordedAtMs)` (MATH-030 / MATH-031). */
  orderChronologicalTimeline<T extends ChronologicalSupersessionRecord>(
    records: readonly T[],
    asOf: BitemporalAsOfSpec,
    spec: ChronologicalTimelineSpec,
  ): ChronologicalTimelineResult<T>
}
