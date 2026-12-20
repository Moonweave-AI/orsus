/** Strongly-typed domain records, transaction options, and repository contracts for PostgreSQL memory storage. */

import type { PgAtomicDiscourseSpan } from './discourse.ts'

/** Structural disposition of one source observation in a completed Retain interval. */
export interface RetainSourceDisposition {
  readonly sequence: number
  /** Source-only means the current writer recorded no claim, evidence contribution, or blocker for this source. */
  readonly disposition: 'grounded' | 'nonassertion' | 'unsupported' | 'unresolved' | 'source_only'
  /** Model validation made an unresolved source ineligible for consolidation. */
  readonly cause?: 'invalid_model_result'
}

/** Durable authored-source outcomes, keyed by the enclosing scoped Retain window. */
export interface RetainWindowSourceReceipt {
  readonly schema_version: 'retain-window-sources.v1' | 'retain-window-sources.v2'
  readonly seq_start: number
  readonly seq_end: number
  readonly source_dispositions: readonly RetainSourceDisposition[]
}

interface RetainSessionSourceCounts {
  readonly unknown_prefix: boolean
  readonly completed_through_sequence: number
  /** Number of authored sources accounted for by instrumented completions. */
  readonly expected_source_count: number
  readonly grounded_source_count: number
  readonly nonassertion_source_count: number
  readonly unsupported_source_count: number
  readonly unresolved_source_count: number
}

/** Counted dispositions through the last completed interval in the active scope epoch. */
export type RetainSessionSourceSummary = RetainSessionSourceCounts & (
  | { readonly schema_version: 'retain-session-sources.v1' }
  | { readonly schema_version: 'retain-session-sources.v2'; readonly source_only_source_count: number }
)

/** Scoped Retain cursor. A null passage list means the reserved source interval is incomplete. */
export interface RetainCheckpoint {
  readonly tenant_id: string
  readonly namespace: string
  readonly session_id: string
  readonly seq_start: number
  readonly seq_end: number
  readonly passage_target_tokens: number
  readonly passage_max_tokens: number
  readonly prepared_plan?: string | undefined
  readonly prepared_scope_epoch?: number | undefined
  /** Attempt-scoped owner token holding an incomplete reservation. */
  readonly reservation_owner?: string | undefined
  /** ISO-8601 expiry after which another writer may reclaim an incomplete reservation. */
  readonly reservation_expires_at?: string | undefined
  readonly completed_memcell_ids: readonly string[] | null
  readonly completed_source_receipt?: RetainWindowSourceReceipt | undefined
  readonly completed_source_summary?: RetainSessionSourceSummary | undefined
  /** Cumulative unresolved transitions from completed instrumented windows in the current scope epoch. */
  readonly unresolved_transition_count?: number | undefined
  /** Unresolved transitions finalized in the last completed interval. */
  readonly window_unresolved_transition_count?: number | undefined
}

/** Allowed memory namespace categories per Specification Section 10.3 & 21. */
export type NamespaceKind =
  | 'user'
  | 'project'
  | 'session'
  | 'team'
  | 'agent_private'
  | 'environment'

/** Typed object categories registered in `memory.memory_object_versions`. */
export type MemoryObjectType = 'observation' | 'episode' | 'fact' | 'procedure'

/** Lifecycle retention states separated from processing and epistemic states (Section 18.2). */
export type RetentionStatus = 'active' | 'archived' | 'tombstoned' | 'purged'

/** Processing pipeline stages for observations and episodes (Section 18.2). */
export type ObservationProcessingStatus =
  | 'buffered'
  | 'provisional'
  | 'finalized'
  | 'encoded'
  | 'consolidated'

/** Time granularity carried on observations and facts (Section 10.1 & 10.2). */
export type TimePrecision =
  | 'instant'
  | 'minute'
  | 'hour'
  | 'day'
  | 'month'
  | 'year'
  | 'interval'
  | 'unknown'

/** Quality classification of a source-claimed timestamp (Section 10.1). */
export type TimeQuality =
  | 'exact'
  | 'approximate'
  | 'client_clock'
  | 'imported'
  | 'inferred'
  | 'unknown'

/** Speaker roles for observations (Section 10.1). */
export type SpeakerRole = 'user' | 'assistant' | 'tool' | 'system' | 'external'

/** Source kind classifications for observations (Section 11.1, v4 Phase E). */
export type SourceKind =
  | 'direct_statement'
  | 'quote'
  | 'tool_result'
  | 'tool_output'
  | 'agent_output'
  | 'document'
  | 'imported_record'
  | 'external_event'
  | 'explicit_correction'

/** Input modality for an observation (Section 10.1). */
export type Modality = 'text' | 'image' | 'audio' | 'video' | 'structured' | 'multimodal'

/** Fact cardinality determining whether single-value slot exclusion applies (Section 14.3 & 19.4). */
export type FactCardinality = 'single' | 'multiple'

/** Proposition polarity (Section 10.2, v4 Phase C dual-polarity). */
export type Polarity = 'positive' | 'negative' | 'neutral'

/** Epistemic classification separating observed/reported facts from inferences and plans (Section 14.4). */
export type EpistemicKind =
  | 'reported_fact'
  | 'observed_fact'
  | 'inference'
  | 'opinion'
  | 'plan'
  | 'prediction'
  | 'hypothesis'
  | 'decision'

/** Epistemic lifecycle status of a fact version (Sections 14.5 & 18.2). */
export type EpistemicStatus =
  | 'supported'
  | 'disputed'
  | 'invalidated'
  | 'superseded'
  | 'deferred'
  | 'pending_revalidation'
  | 'unsupported'

/** Job lifecycle statuses in `memory.jobs` (Section 19.3 & 19.8). */
export type JobStatus = 'pending' | 'running' | 'retry' | 'succeeded' | 'dead' | 'cancelled'

/** Evidence edge relation types (Sections 15.8 & 19.2). */
export type EvidenceRelation =
  | 'supports'
  | 'refutes'
  | 'derived_from'
  | 'mentions'
  | 'supersedes'
  | 'corrects'
  | 'same_source'
  | 'related_to'
  | 'included_in'

/** Graph projection relation types (Section 15.8). */
export type GraphRelationType =
  | 'mentions'
  | 'supports'
  | 'contradicts'
  | 'supersedes'
  | 'updates'
  | 'extends'
  | 'derives'
  | 'derived_from'
  | 'same_source'
  | 'related_to'

/** Supported physical vector storage routes in `memory.embedding_records` (Section 9.6.2). */
export type EmbeddingStorageType = 'vector_1024' | 'halfvec_2048' | 'vector_generic'

/** Deployment limits for pgvector candidate retrieval and exact candidate reranking. */
export interface PgDenseSearchConfig {
  /** HNSW initial search effort, from 1 to 1000. Default 64. */
  readonly efSearch?: number
  /** Approximate ANN iteration visit budget, excluding the initial search. Default 20000. */
  readonly maxScanTuples?: number
  /** Candidate count as a multiple of the requested result count. Default 4. */
  readonly candidateMultiplier?: number
  /** Maximum number of candidates scored exactly. Default 512. */
  readonly maxCandidates?: number
  /** Maximum result count accepted per dense query. Default 128 or a smaller candidate limit. */
  readonly maxTopK?: number
}

/** PostgreSQL connection settings for migrator and least-privilege application roles. */
export interface PgConnectionConfig {
  /** Hostname or IP address of PostgreSQL server. */
  readonly host: string
  /** TCP port of PostgreSQL server. */
  readonly port: number
  /** Target database name. */
  readonly database: string
  /** Non-owner, NOBYPASSRLS application role name (e.g. `memory_app`). */
  readonly appUser: string
  /** Password for the application role. */
  readonly appPassword: string
  /** Schema-owner migration role name (e.g. `memory_migrator`). */
  readonly migratorUser?: string
  /** Password for the migration role. */
  readonly migratorPassword?: string
  /** Maximum pool size for the application pool. */
  readonly maxPoolSize?: number
  /** Explicit TLS mode for both pools. Enabled modes require a trusted server certificate. */
  readonly sslMode?: 'disable' | 'prefer' | 'require' | 'verify-full'
  /** Statement timeout in milliseconds for short operational transactions. */
  readonly statementTimeoutMs?: number
  /** Indexed dense retrieval limits applied to all four PostgreSQL stores. */
  readonly denseSearch?: PgDenseSearchConfig
  /** Maximum Unicode code points per source span for ingestion and backfill. */
  readonly sourceSpanMaxCodePoints?: number
}

/** Tenant and optional scope restriction bound transaction-locally for RLS (Section 22.5). */
export interface TenantContext {
  /** Authenticated tenant identifier bound to `app.tenant_id`. */
  readonly tenantId: string
  /** Optional list of authorized scopes bound to `app.scope_set`. Omit for full-tenant worker contexts. */
  readonly scopeSet?: readonly string[]
}

/** Scope control record from `memory.scope_state` (Section 19.5). */
export interface ScopeStateRecord {
  readonly tenantId: string
  readonly scopeId: string
  readonly namespaceKind: NamespaceKind
  readonly deletionEpoch: number
  readonly aclVersion: number
  readonly readBarrierUntil: Date | null
  readonly ingestionEnabled: boolean
  readonly nextLogPosition: number
  readonly createdAt: Date
  readonly updatedAt: Date
}

/** Unicode code-point span referencing an authoritative observation (Sections 10.2 & 13). */
export interface SourceOffsetRef {
  readonly observationId: string
  readonly passageId?: string | undefined
  /** Membership in complete alternative assertion bundles. */
  readonly derivationGroups?: readonly { readonly id: string; readonly memberCount: number }[] | undefined
  readonly start?: number
  readonly end?: number
  readonly sourceContentHash?: string
  readonly sourceCoordinateSpace?: 'canonical_v1' | 'literal_v2'
  readonly originalSourceId?: string
  readonly evidenceFamilyId?: string
  /** Revoking this observation purges the fact that depends on it. */
  readonly requiredForDerivation?: true | undefined
  readonly toolPath?: string
}

/** Sources associated with working-state fields in array order. */
export interface WorkingStateSourceIds {
  readonly activeGoal: string | null
  readonly constraints: readonly string[]
  readonly pendingActions: readonly string[]
  readonly unresolvedQuestions: readonly string[]
}

/** Working state fields and their exact observation lineage inside the ingest transaction. */
export interface WorkingStateProjection {
  readonly activeGoal: string | null
  readonly constraints: readonly unknown[]
  readonly pendingActions: readonly unknown[]
  readonly unresolvedQuestions: readonly unknown[]
  readonly sourceIds: WorkingStateSourceIds
  readonly recentObservationIds: readonly string[]
}

/** Working state projected from the authorized session after checking its source observations. */
export interface WorkingStateRecord extends WorkingStateProjection {
  readonly tenantId: string
  readonly sessionId: string
  readonly namespace: string
  readonly recentObservations: readonly ObservationRecord[]
  readonly version: number
  readonly updatedAt: Date
}

/** Input payload for Stage 1 observation ingestion (Section 11 & 25.9). */
export interface IngestObservationInput {
  readonly observationId?: string
  readonly namespace: string
  readonly ownerId: string
  readonly sessionId: string
  readonly sourceId: string
  readonly sourceEventId: string
  readonly eventTime?: Date | string | null
  readonly rawEventTime?: string | null
  /** Optional ingestion timestamp (for deterministic/simulated clocks); defaults to PG `now()`. */
  readonly receivedAt?: Date | string | null
  readonly timePrecision?: TimePrecision
  readonly timeBasis?: string
  readonly timeQuality?: TimeQuality
  readonly speakerId: string
  readonly speakerRole: SpeakerRole
  readonly sourceKind: SourceKind
  readonly modality?: Modality
  readonly content: string | null
  readonly objectUri?: string | null
  readonly parentObservationId?: string | null
  readonly toolExecutionId?: string | null
  readonly retentionPolicyId?: string
  readonly metadata?: Readonly<Record<string, unknown>>
  /** Whether to enqueue a per-`(scope, session, target_seq)` segmentation job. Default true. */
  readonly enqueueSegmentation?: boolean
  readonly retainProjection?: true
  /** Resolved code-point limit for this new original observation. */
  readonly sourceSpanMaxCodePoints?: number | undefined
  /** Pre-computed ICU UAX #29 discourse spans for L0 source passage materialization. */
  readonly sourceDiscourseSpans?: readonly PgAtomicDiscourseSpan[] | undefined
  /** Authorized scope epoch for native Session adoption. */
  readonly expectedScopeEpoch?: number | undefined
  /** Trusted Session recording instant, or null for unknown. Omit for ordinary ingest. */
  readonly nativeSourceRecordedAt?: string | null | undefined
  /** Enqueue extraction for an explicit instruction in the observation transaction. */
  readonly fastPathInstruction?: 'remember' | 'correct' | 'forget'
  /** Optional working state updates applied atomically for read-your-writes. */
  readonly workingStateUpdate?: {
    readonly activeGoal?: string | null
    readonly constraints?: readonly unknown[]
    readonly pendingActions?: readonly unknown[]
    readonly unresolvedQuestions?: readonly unknown[]
  }
  /** Run a pure projection update against the stored state and the sequenced observation. */
  readonly reduceWorkingState?: (
    previous: WorkingStateRecord | null,
    observation: ObservationRecord,
  ) => WorkingStateProjection
}

/** Stored observation record from `memory.observations`. */
export interface ObservationRecord {
  readonly tenantId: string
  readonly observationId: string
  readonly namespace: string
  readonly ownerId: string
  readonly sessionId: string
  readonly seq: number
  readonly sourceId: string
  readonly sourceEventId: string
  readonly dedupKey: string
  readonly eventTime: Date | null
  readonly rawEventTime: string | null
  readonly receivedAt: Date
  readonly timePrecision: TimePrecision
  readonly timeBasis: string
  readonly timeQuality: TimeQuality
  readonly speakerId: string
  readonly speakerRole: SpeakerRole
  readonly sourceKind: SourceKind
  readonly modality: Modality
  readonly content: string | null
  readonly objectUri: string | null
  readonly contentSha256: string
  /** The exact-text generation. Absent for legacy rows with canonical coordinates. */
  readonly contentCoordinateSpace?: 'literal_v2'
  readonly parentObservationId?: string | null
  readonly toolExecutionId?: string | null
  readonly retentionPolicyId?: string
  readonly aclVersion: number
  readonly processingStatus: ObservationProcessingStatus
  readonly retentionStatus: RetentionStatus
  readonly namespaceLogPosition: number | null
  readonly metadata: Readonly<Record<string, unknown>>
}

/** Watermark snapshot returned with ingestion receipts (Section 11.1). */
export interface IngestionWatermarks {
  readonly committedSequence: number
  readonly namespaceLogPosition: number
  readonly knowledgeWatermark: number
  readonly indexWatermark: number
}

/** Receipt returned by Stage 1 observation ingestion (Section 11.1 & 25.9). */
export interface IngestObservationReceipt {
  readonly observation: ObservationRecord
  /** Independently committed original source availability. */
  readonly sourceMaterialization?: 'searchable_text' | 'locator_only' | undefined
  readonly deduplicated: boolean
  readonly segmentationJobId: string | null
  /** Durable dense projection job for a committed searchable source atom. */
  readonly sourceEmbeddingJobId?: string | undefined
  readonly segmentationIdempotencyKey: string | null
  readonly fastPathJobId: string | null
  readonly workingStateVersion: number
  readonly watermarks: IngestionWatermarks
}

/** Stored fact version row from `memory.fact_versions` (Sections 10.2, 10.4, 19.3). */
export interface FactVersionRecord {
  readonly tenantId: string
  readonly namespace: string
  readonly factId: string
  readonly revision: number
  readonly slotKey: string
  readonly propositionKey: string
  readonly cardinality: FactCardinality
  readonly subjectId: string
  readonly predicate: string
  readonly value: unknown
  readonly qualifiers: Readonly<Record<string, unknown>>
  readonly polarity: Polarity
  readonly modality: string
  readonly category: string
  readonly epistemicKind: EpistemicKind
  readonly epistemicStatus: EpistemicStatus
  readonly retentionStatus: RetentionStatus
  readonly statement: string
  readonly validFrom: Date
  readonly validTo: Date | null
  readonly timePrecision: string
  readonly timeBasis: string
  readonly recordedFrom: Date
  readonly recordedTo: Date | null
  readonly sourceRefs: readonly SourceOffsetRef[]
  /** Exact source spans supporting this revision's dated end or retraction. */
  readonly closureSourceRefs: readonly SourceOffsetRef[]
  readonly confidence: number | null
  readonly confidenceKind: string
  readonly judgeConfidence: number | null
  readonly supersedesFactId: string | null
  readonly supersedesRevision: number | null
  readonly relationToPrior: string | null
  readonly mandatoryConstraint: boolean
  readonly modelRunId: string | null
  readonly fsrsState: Readonly<Record<string, unknown>> | null
  readonly fsrsVersion: number
  readonly isLatest?: boolean
  readonly sourceMemcellId?: string | null
  readonly memoryKind?: 'fact' | 'preference' | 'experience' | 'constraint' | null
  readonly relationKind?: 'updates' | 'extends' | 'derives' | null
}

/** Evidence link metadata attached to a fact action during consolidation. */
export interface FactEvidenceLink {
  readonly parentType: MemoryObjectType
  readonly parentId: string
  readonly parentRevision: number
  readonly relation: EvidenceRelation
  readonly originalSourceId: string
  readonly evidenceFamilyId: string
  readonly sourceOffsets?: SourceOffsetRef
  readonly weight?: number
}

/** Candidate `new` fact action for transactional consolidation commit (Sections 14.5 & 19.4). */
export interface NewFactAction {
  readonly kind: 'new'
  readonly factId?: string
  readonly namespace: string
  readonly cardinality: FactCardinality
  readonly subjectId: string
  readonly predicate: string
  readonly value: unknown
  readonly qualifiers?: Readonly<Record<string, unknown>>
  /** Authored qualifiers when Retain adds a generated qualifier for physical fact identity. */
  readonly canonicalClaimQualifiers?: Readonly<Record<string, unknown>>
  readonly polarity?: Polarity
  readonly modality?: string
  readonly category?: string
  readonly epistemicKind: EpistemicKind
  readonly epistemicStatus?: 'supported' | 'disputed' | 'deferred'
  readonly statement: string
  readonly validFrom: Date | string
  readonly validTo?: Date | string | null
  readonly timePrecision?: string
  readonly timeBasis?: string
  readonly recordedAt?: Date | string
  readonly sourceRefs: readonly SourceOffsetRef[]
  readonly evidenceLinks: readonly FactEvidenceLink[]
  readonly confidence?: number | null
  readonly confidenceKind?: string
  readonly judgeConfidence?: number | null
  readonly mandatoryConstraint?: boolean
  readonly modelRunId?: string | null
  readonly sourceMemcellId?: string | null
  readonly memoryKind?: 'fact' | 'preference' | 'experience' | 'constraint' | null
  readonly relationKind?: 'updates' | 'extends' | 'derives' | null
  /**
   * Defaults to `'convert_to_reinforce'`. Using `'create_distinct'` requires
   * a supplied fact ID and either `'multiple'` cardinality or explicit `'deferred'` status.
   */
  readonly onEquivalentExists?: 'convert_to_reinforce' | 'reject' | 'create_distinct'
  /** Policy when a conflicting value overlaps in a single-value slot. Default `'reject'`. */
  readonly onConflictValue?: 'reject' | 'record_disputed'
}

/**
 * Candidate bitemporal `update` action closing old `recorded_to`, writing revised
 * `valid_to`, and inserting the replacement fact (Section 14.5 & 24.3).
 */
export interface UpdateFactAction {
  readonly kind: 'update'
  readonly targetFactId: string
  /** Pin the current revision. Omit to select the target inside the locked write transaction. */
  readonly expectedRevision?: number | undefined
  readonly newFactId?: string
  readonly namespace: string
  readonly cardinality: FactCardinality
  readonly subjectId: string
  readonly predicate: string
  readonly value: unknown
  readonly qualifiers?: Readonly<Record<string, unknown>>
  /** Authored qualifiers when Retain adds a generated qualifier for physical fact identity. */
  readonly canonicalClaimQualifiers?: Readonly<Record<string, unknown>>
  /** Preserve the predecessor's claim identity when replaying a same-slot legacy update. */
  readonly inheritCanonicalClaimSlot?: true
  readonly polarity?: Polarity
  readonly modality?: string
  readonly category?: string
  readonly epistemicKind: EpistemicKind
  readonly epistemicStatus?: 'supported' | 'disputed' | 'deferred'
  readonly statement: string
  /** Replacement's validity start. A supersession also ends the prior interval at or before this time. */
  readonly changeValidAt: Date | string
  readonly newValidTo?: Date | string | null
  readonly timePrecision?: string
  readonly timeBasis?: string
  /** System observation time for the bitemporal revision (`recorded_to` of old row, `recorded_from` of revised + new rows). */
  readonly recordedAt?: Date | string
  readonly relationToPrior: 'supersedes' | 'corrects'
  readonly sourceRefs: readonly SourceOffsetRef[]
  /** Independent evidence for closing the predecessor revision. */
  readonly closureSourceRefs?: readonly SourceOffsetRef[] | undefined
  readonly evidenceLinks: readonly FactEvidenceLink[]
  readonly mandatoryConstraint?: boolean
  readonly modelRunId?: string | null
  readonly sourceMemcellId?: string | null
  readonly memoryKind?: 'fact' | 'preference' | 'experience' | 'constraint' | null
  readonly relationKind?: 'updates' | 'extends' | 'derives' | null
}

/** Candidate `reinforce` action attaching new independent evidence without overwriting content (Section 14.5). */
export interface ReinforceFactAction {
  readonly kind: 'reinforce'
  readonly targetFactId: string
  /** Pin the current revision. Omit to select the target inside the locked write transaction. */
  readonly expectedRevision?: number | undefined
  readonly namespace: string
  readonly recordedAt?: Date | string
  readonly modelRunId?: string | null
  readonly evidenceLinks: readonly FactEvidenceLink[]
}

/** Fact retraction or dated end that preserves transaction-time history (Section 14.5). */
export interface InvalidateFactAction {
  readonly kind: 'invalidate'
  readonly targetFactId: string
  /** Reject a filtered withdrawal if its target was pinned after selection. */
  readonly requireUnpinned?: true | undefined
  /** Pin the current revision. Omit to select the target inside the locked write transaction. */
  readonly expectedRevision?: number | undefined
  readonly namespace: string
  /** Effective end of the claim. An absent date retracts the whole claim. */
  readonly changeValidAt?: Date | string
  readonly recordedAt?: Date | string
  readonly reason: string
  /** Independent evidence for closing the target revision. */
  readonly closureSourceRefs?: readonly SourceOffsetRef[] | undefined
  readonly evidenceLinks?: readonly FactEvidenceLink[]
}

/** Discriminated union of transactional fact commit actions. */
export type ConsolidationFactAction =
  | NewFactAction
  | UpdateFactAction
  | ReinforceFactAction
  | InvalidateFactAction

/** Snapshot preconditions verified inside the consolidation commit transaction (Sections 19.4, 19.5, 25.9). */
export interface ConsolidationCommitRequest {
  /** Expected `deletion_epoch` for every scope read during the snapshot phase. */
  readonly expectedScopeEpochs: Readonly<Record<string, number>>
  /** Expected ACL versions for Retain writes authorized before model inference. */
  readonly expectedAclVersions?: Readonly<Record<string, number>>
  /** Identifies a prepared Retain write in one epoch-fenced scope. */
  readonly retainActionKey?: string
  /** Check overlap before a replayable Retain write. Ordinary assertions may cite live observations without text. */
  readonly guardRetainFallback?: true | 'assertion'
  /** Optional job lease verified under row lock with `clock_timestamp()` until COMMIT. */
  readonly jobLease?: {
    readonly jobId: string
    readonly workerId: string
    readonly fence: number
  }
  /** Source objects that must not be tombstoned at commit time. */
  readonly requiredSources?: readonly {
    readonly objectType: MemoryObjectType
    readonly objectId: string
  }[]
  /** Optional episode completion marker recorded atomically with the commit. */
  readonly consolidationCompletion?: {
    readonly episodeId: string
    readonly episodeRevision: number
    readonly pipelineVersion: string
    readonly scopeId: string
  }
  /** Validated candidate actions to apply atomically. */
  readonly actions: readonly ConsolidationFactAction[]
  /** Actor identity recorded in `audit_log`. */
  readonly actorId: string
  /** Optional deterministic barrier hooks for concurrency verification tests. */
  readonly hooks?: TransactionBarrierHooks
}

/** Result of one action inside a consolidation commit transaction. */
export interface AppliedFactActionResult {
  readonly requestedKind: ConsolidationFactAction['kind']
  readonly appliedKind: 'new' | 'reinforce' | 'update' | 'invalidate' | 'disputed'
  readonly factId: string
  readonly revision: number
  readonly supersededFactId?: string
  readonly supersededRevisedRevision?: number
  /** Exact predecessor of a newly recorded corroboration, absent for a receipt replay of an older in-place corroboration. */
  readonly corroboratedPreviousRevision?: number
  readonly independentEvidenceAdded: number
}

/** Receipt returned after a consolidation transaction commits. */
export interface ConsolidationCommitResult {
  /** Durable overlap outcome of a guarded Retain fallback. */
  readonly fallbackDeferral?: 'slot_overlap' | 'legacy_occurrence_unknown'
  readonly results: readonly AppliedFactActionResult[]
  readonly outboxEventIds: readonly string[]
  readonly namespaceLogPositions: Readonly<Record<string, number>>
}

/** Durable job record from `memory.jobs` (Section 19.8). */
export interface JobRecord {
  readonly tenantId: string
  readonly jobId: string
  readonly scopeId: string
  readonly jobType: string
  readonly idempotencyKey: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly priority: number
  readonly status: JobStatus
  readonly availableAt: Date
  readonly leasedUntil: Date | null
  readonly leaseOwner: string | null
  readonly fence: number
  readonly attempts: number
  readonly maxAttempts: number
  readonly lastError: string | null
  readonly resultRef: Readonly<Record<string, unknown>> | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

/** Contiguous projection watermark record from `memory.projection_offsets` (Section 19.6). */
export interface ProjectionOffsetRecord {
  readonly tenantId: string
  readonly indexName: string
  readonly scopeId: string
  readonly contiguousPosition: number
  readonly completedPositions: readonly number[]
  readonly failedPositions: readonly number[]
  readonly lastError: string | null
  readonly updatedAt: Date
}

/** Embedding space definition from `memory.embedding_spaces` (Section 9.10). */
export interface EmbeddingSpaceRecord {
  readonly tenantId: string
  readonly embeddingSpaceId: string
  readonly modelId: string
  readonly modelRevision: string
  readonly tokenizerRevision: string
  readonly dimensions: number
  readonly storageType: EmbeddingStorageType
  readonly pooling: string
  readonly normalize: boolean
  readonly queryTemplateVersion: string
  readonly documentTemplateVersion: string
  readonly maxInputTokens: number
  readonly outputDtype: 'float32' | 'float16' | 'bfloat16'
  readonly distanceMetric: 'cosine' | 'inner_product' | 'l2'
  readonly status: 'shadow' | 'active' | 'draining' | 'retired'
}

/** Candidate hit returned by ParadeDB BM25, OpenSearch BM25, or pgvector dense search. */
export interface SearchCandidateHit {
  readonly objectType: MemoryObjectType
  readonly objectId: string
  readonly objectRevision: number
  readonly chunkIndex: number
  readonly scopeId: string
  readonly score: number
  readonly rank: number
  readonly engine: 'paradedb_bm25' | 'opensearch_bm25' | 'pgvector_hnsw'
  readonly embeddingSpaceId?: string
}

/** Candidate item submitted to the Final Read Linearization Gate (Section 19.5 & 25.10). */
export interface ReadGateCandidate {
  readonly objectType: MemoryObjectType
  readonly objectId: string
  readonly objectRevision: number
  readonly scopeId: string
  readonly bm25Rank?: number | null
  readonly denseRank?: number | null
  readonly rrfRank?: number | null
  readonly rerankRank?: number | null
  readonly rerankScore?: number | null
  readonly presented: boolean
  readonly presentedIfLogUnavailable?: boolean
  readonly presentedTokens: number
  /** Preserve the previously verified fact-proof snapshot under the scope log lock. */
  readonly proofLogPosition?: number | undefined
  /** Whether removing this item creates an unfulfilled mandatory evidence gap. */
  readonly mandatoryEvidenceSlot?: string | null
  /** Optional lineage ancestor IDs that must remain non-tombstoned. */
  readonly lineageSources?: readonly {
    readonly objectType: MemoryObjectType
    readonly objectId: string
  }[]
}

/** Authenticated reader and primary scope of a Context Pack. */
export interface ContextPackReader {
  readonly principalId: string
  readonly actorType: 'user' | 'agent' | 'service' | 'verifier'
  readonly primaryScopeId: string
}

/** Durable receipt for the exact evidence selected for one reader’s Context Pack. */
export interface ContextPackExposureReceipt {
  readonly receiptId: string
  readonly queryId: string
  readonly contextPackId: string
  readonly linearizedAt: Date
  readonly scopeEpochs: Readonly<Record<string, number>>
  readonly retrievedIds: readonly string[]
  readonly presentedIds: readonly string[]
  readonly readerPresentedIds?: readonly string[] | undefined
  /** Validated by the pipeline reader adapter. */
  readonly readerEvidence?: unknown
  readonly removedIds: readonly string[]
}

/** Request to the Final Read Linearization Gate transaction (Section 19.5). */
export interface ReadLinearizationRequest {
  readonly queryId: string
  /** When supplied, use immutable receipt and exposure keys specific to this pack. */
  readonly contextPack?: {
    readonly contextPackId: string
    readonly reader: ContextPackReader
    readonly retrievedIds: readonly string[]
    readonly rejectedIds: readonly string[]
    readonly resolveReaderPresentedIds?: ((admittedIds: readonly string[]) => readonly string[]) | undefined
    readonly resolveReaderEvidence?: ((admittedIds: readonly string[]) => {
      readonly reader_presented_ids: readonly string[]
      readonly supporting_navigation_ids: readonly string[]
      readonly presented_source_groups: readonly {
        readonly anchor_memory_version_id: string
        readonly member_memory_version_ids: readonly string[]
      }[]
    }) | undefined
  } | undefined
  readonly scopeSet: readonly string[]
  readonly rawQuery: string
  readonly parsedPlan: Readonly<Record<string, unknown>>
  readonly policyVersion: string
  readonly budget: Readonly<Record<string, unknown>>
  readonly watermarks?: Readonly<Record<string, number>>
  readonly expectedScopeEpochs?: Readonly<Record<string, number>>
  readonly expectedAclVersions?: Readonly<Record<string, number>>
  readonly degraded?: boolean
  readonly candidates: readonly ReadGateCandidate[]
  /** Retrieved passages, trajectories, and retained excerpts fenced by the same scope locks as core candidates. */
  readonly derivedObjects?: readonly {
    readonly key: string
    readonly objectType: 'passage' | 'trajectory' | 'memcell'
    readonly objectId: string
    readonly scopeId?: string | undefined
    readonly presented?: boolean | undefined
    readonly presentedIfLogUnavailable?: boolean | undefined
  }[]
  readonly derivedRecordedBefore?: string
  /** A required model was unavailable before its stored revision could be checked. */
  readonly completePresentationMissing?: boolean
  readonly mentalModels?: readonly {
    readonly key: string
    readonly modelId: string
    readonly scopeId?: string | undefined
    readonly requiredRevision?: number | undefined
    readonly requiredForCompletePresentation?: boolean
    readonly presented: boolean
    readonly presentedIfLogUnavailable: boolean
  }[]
  /** V9 multi-scale nodes (`L1:`, `L2:`, `L3:`) verified inside the same scope-locked read gate. */
  readonly v9Nodes?: readonly {
    readonly key: string
    readonly scopeId?: string | undefined
    readonly presented: boolean
    readonly presentedIfLogUnavailable: boolean
  }[]
  readonly hooks?: TransactionBarrierHooks
}

/** Linearized read receipt returned by the Final Read Linearization Gate. */
export interface ReadLinearizationReceipt {
  readonly queryId: string
  readonly contextPack?: ContextPackExposureReceipt | undefined
  readonly linearizedAt: Date
  readonly scopeEpochs: Readonly<Record<string, number>>
  readonly acceptedPresented: readonly ReadGateCandidate[]
  readonly filteredOut: readonly {
    readonly candidate: ReadGateCandidate
    readonly reason: string
  }[]
  readonly unresolvedGaps: readonly string[]
  readonly readBarrierTriggered: boolean
  readonly usedFallback: boolean
  readonly derivedObjects?: {
    readonly liveKeys: readonly string[]
    readonly rejectedKeys: readonly string[]
  }
  readonly mentalModels?: {
    readonly presentedKeys: readonly string[]
    readonly rejectedKeys: readonly string[]
    readonly usedFallback: boolean
  }
}

/** Deletion target specification for Stage 8 Deletion Closure (`D_closure`, Section 18.4). */
export interface DeletionTarget {
  readonly scopeId: string
  readonly targetType: 'observation' | 'episode' | 'fact' | 'procedure' | 'scope' | 'feedback'
  readonly targetId: string
  readonly targetRevision?: number | null
}

/** Deletion receipt returned by `executeDeletionClosure` (Section 18.4). */
export interface DeletionReceiptRecord {
  readonly tenantId: string
  readonly receiptId: string
  readonly authorizedRequestId: string
  readonly scopeIds: readonly string[]
  readonly tombstoneIds: readonly string[]
  readonly deletionEpochs: Readonly<Record<string, number>>
  readonly status: 'tombstoned' | 'propagating' | 'completed' | 'completed_with_survivors'
  readonly purgedCounts: Readonly<Record<string, number>>
  readonly revalidatedFactIds: readonly string[]
  readonly backupRetentionNotice: string
  readonly externalControlBoundaryNotice: string
  readonly createdAt: Date
  readonly completedAt: Date | null
}

/**
 * Optional deterministic synchronization hooks injected exclusively by concurrency
 * tests to pause a transaction at exact lock acquisition or pre-commit checkpoints.
 */
export interface TransactionBarrierHooks {
  /** Called immediately after acquiring `scope_state` locks in sorted order. */
  readonly afterScopeLock?: () => Promise<void>
  /** Called immediately after acquiring the job row lock and checking its lease/fence. */
  readonly afterJobLock?: () => Promise<void>
  /** Called immediately after acquiring sorted slot/source/feedback advisory locks. */
  readonly afterAdvisoryLock?: () => Promise<void>
  /** Called immediately before COMMIT after all mutations have executed. */
  readonly beforeCommit?: () => Promise<void>
}

/** A live model revision and its refresh state. */
export interface MentalModelRevisionMatch {
  readonly model_id: string
  readonly version: number
  readonly dirty: boolean
}

/** Expected live evidence and target for an atomic Reflect commit. */
export interface MentalModelWriteFence {
  readonly scope_epoch: number
  /** Require the authorizing scope revision for this projection. */
  readonly scope_acl_version?: number | undefined
  /** Null expects no active target model for the key. */
  readonly previous_model: MentalModelRevisionMatch | null
  readonly source_models: readonly MentalModelRevisionMatch[]
  readonly source_facts: readonly { readonly fact_id: string; readonly revision: number }[]
}
