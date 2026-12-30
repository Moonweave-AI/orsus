/**
 * Extended Service Definition types for the Orsus verified memory engine (`ctx.memoryEngine`).
 * Shared between the engine provider (`@moonweaveai/orsus-experimental-memory-pipeline`) and
 * host consumers (`@moonweaveai/orsus-experimental-client-ui-knowledge`) so neither side
 * depends directly on the other's implementation.
 * @module @moonweaveai/orsus-experimental-memory/engine-types
 */

import type { FactId, ResidentId } from './ids.ts'
import type { MemoryReaderReceipt, MemoryReconciliationOperation, MemoryScope, MemorySourceEvidence, MemoryWrite, Trust } from './types.ts'

/** Epistemic lifecycle state of one bitemporal fact version. */
export type MemoryEpistemicStatus =
  | 'hypothesis'
  | 'supported'
  | 'disputed'
  | 'superseded'
  | 'invalidated'

/** Retention lifecycle state of one stored memory record. */
export type MemoryRetentionStatus = 'active' | 'archived' | 'tombstoned' | 'purged'

/** Trusted-verifier validation status of a procedural skill contract. */
export type MemoryProcedureValidationStatus =
  | 'candidate'
  | 'sandbox_validated'
  | 'in_use'
  | 'deprecated'

/** One grounded source citation linked to a fact, conflict, or procedural skill. */
export interface EngineSourceCitation {
  readonly ref: string
  readonly observationId?: string | undefined
  /** Text from the cited source span. */
  readonly excerpt: string
  readonly sourceId?: string | undefined
  /** When the provider recorded the source observation. */
  readonly recordedAt?: string | undefined
}

/** Source observation backing one or more derived facts in bitemporal history. */
export interface EngineSourceObservation {
  readonly observationId: string
  readonly sessionId: string
  readonly speakerRole: string
  readonly content: string
  readonly eventTime: string | null
  readonly receivedAt: string
}

/** One bitemporal fact version exposing both reality validity and recording intervals. */
export interface EngineBitemporalFactVersion {
  readonly factId: string
  readonly revision: number
  readonly statement: string
  readonly subjectId: string
  readonly predicate: string
  readonly scope: MemoryScope
  readonly epistemicKind: string
  readonly epistemicStatus: MemoryEpistemicStatus
  readonly retentionStatus: MemoryRetentionStatus
  readonly validFrom: string
  readonly validTo: string | null
  readonly recordedFrom: string
  readonly recordedTo: string | null
  readonly supersedesFactId: string | null
  readonly pinned?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly mandatoryConstraint: boolean
  /** Stored trust tier of this fact version when resolved from engine qualifiers or epistemic kind. */
  readonly trust?: Trust | undefined
  readonly sourceCitations: readonly EngineSourceCitation[]
}

/** Full bitemporal version lineage and backing observations for one fact. */
export interface EngineBitemporalHistoryResult {
  readonly factId: string
  readonly versions: readonly EngineBitemporalFactVersion[]
  readonly sourceObservations: readonly EngineSourceObservation[]
}

/** Point-in-time (`As-Of`) snapshot of facts valid and recorded at the queried instants. */
export interface EngineFactsAsOfResult {
  readonly validAt: string
  readonly recordedAt: string
  readonly facts: readonly EngineBitemporalFactVersion[]
}

/** Disputed or conflicting fact item awaiting review in the Memory Studio Review Queue. */
export interface EngineConflictItem {
  readonly id: string
  /** The second statement; keeping it keeps this fact, and `invalidate_fact` withdraws it. */
  readonly targetFactId: string
  /** The first statement, which `existingStatement` quotes. Equals `targetFactId` without a counterpart. */
  readonly existingFactId: string
  readonly slotKey: string
  readonly subjectId: string
  readonly predicate: string
  readonly scope: MemoryScope
  readonly epistemicStatus: 'disputed' | 'supported'
  readonly existingStatement: string
  /** When the first statement was recorded. */
  readonly existingRecordedAt: string
  /** Sources of the first statement; `sourceCitations` are those of the second. */
  readonly existingCitations: readonly EngineSourceCitation[]
  readonly candidateStatement?: string | undefined
  readonly competingFactIds: readonly string[]
  readonly reason?: string | undefined
  readonly sourceCitations: readonly EngineSourceCitation[]
  readonly createdAt: string
}

/** Human resolution applied to a conflicting or disputed fact. */
export interface EngineConflictResolutionRequest {
  readonly targetFactId: string
  /** `keep_both` records that both statements hold, in different situations or at different times. */
  readonly resolution: 'keep_fact' | 'keep_both' | 'invalidate_fact' | 'supersede_with_statement'
  readonly statement?: string | undefined
  readonly scope?: MemoryScope | undefined
  readonly reason?: string | undefined
}

/** Native or learned computer-use procedure available for human or verifier review. */
export interface EngineProceduralSkillItem {
  readonly procedureId: string
  /** A learned trajectory can be forgotten with its retained fact revisions. */
  readonly backedByCuaFact?: boolean | undefined
  readonly revision: number
  readonly goalType: string
  readonly scope: MemoryScope
  readonly preconditions: readonly string[]
  readonly steps: readonly string[]
  readonly postconditions: readonly string[]
  readonly failureSignals: readonly string[]
  readonly recovery: readonly string[]
  readonly environmentFingerprint: string
  readonly validationStatus: MemoryProcedureValidationStatus
  readonly validatedByPrincipalId: string | null
  readonly supportRunsCount: number
  readonly counterexamplesCount: number
  readonly sourceCitations: readonly EngineSourceCitation[]
  readonly createdAt: string
  readonly updatedAt: string
}

/** Review decision applied to a pending procedural skill contract. */
export interface EngineProceduralSkillReviewRequest {
  readonly procedureId: string
  /** Deletion requires a learned trajectory with retained facts. */
  readonly decision: 'approve' | 'reject' | 'deprecate' | 'delete'
  readonly verifierId: string
  readonly reason?: string | undefined
  readonly scope?: MemoryScope | undefined
}

/** Result returned after reviewing a procedural skill contract. */
export interface EngineProceduralSkillReviewResult {
  readonly ok: true
  readonly procedureId: string
  readonly validationStatus: MemoryProcedureValidationStatus
  /** Present when deletion of a learned trajectory completed. */
  readonly deletionReceipt?: EngineDeletionClosureReceipt | undefined
}

/** One presented candidate in an authorized evidence search. */
export interface EngineEvidenceCandidate {
  readonly memoryVersionId: string
  readonly objectId: string
  readonly objectKind: 'fact' | 'episode' | 'procedure' | 'raw_observation'
  readonly text: string
  readonly scope: MemoryScope
  /** Raw evidence has no fact lifecycle assessment. */
  readonly epistemicStatus: MemoryEpistemicStatus | 'unassessed'
  readonly validFrom: string | null
  readonly validTo: string | null
  readonly recordedFrom: string
  readonly score: number
  /** Resolved trust tier for fact candidates; non-fact evidence defaults to `'untrusted'`. */
  readonly trust?: Trust | undefined
  readonly isCounterEvidence?: boolean | undefined
  readonly sourceCitations: readonly EngineSourceCitation[]
}

/** Chronological update chain for one `(subjectId, predicate)` slot. */
export interface EngineChronologicalChain {
  readonly subjectId: string
  readonly predicate: string
  readonly entries: readonly EngineBitemporalFactVersion[]
}

/** Authorized evidence and unresolved gaps from one reader context. */
export interface EngineEvidenceSearchResult {
  readonly query: string
  readonly answer?: string | undefined
  readonly candidates: readonly EngineEvidenceCandidate[]
  readonly counterEvidence: readonly EngineEvidenceCandidate[]
  /** Exact authorized source excerpts in reader order. */
  readonly sourceEvidence?: readonly MemorySourceEvidence[] | undefined
  /** Composed reader context rendered within the requested token budget. */
  readonly renderedContext?: string | undefined
  /** Least trusted level among presented evidence (`'verified'` when empty). */
  readonly trustFloor?: Trust | undefined
  /** Identifies the reader context used for this result. */
  readonly readerReceipt?: MemoryReaderReceipt | undefined
  readonly unresolvedGaps: readonly string[]
  readonly chronologicalChains: readonly EngineChronologicalChain[]
  readonly degraded: boolean
  readonly degradedChannels: readonly string[]
  readonly abstentionRequired: boolean
  readonly pprPaths?: readonly { readonly entities: readonly string[]; readonly hops: number; readonly score: number }[] | undefined
  readonly tokenBudgetUsed: number
  readonly tokenBudgetMax: number
  readonly durationMs: number
}

/** Request to delete targets through recursive `D_closure` dependency propagation. */
export interface EngineDeletionClosureRequest {
  /** Authorized scopes for resolving one episode by ID when its namespace is not known. */
  readonly episodeScopes?: readonly MemoryScope[] | undefined
  readonly scope?: MemoryScope | undefined
  readonly observationIds?: readonly string[] | undefined
  readonly episodeIds?: readonly string[] | undefined
  readonly factIds?: readonly string[] | undefined
  readonly deleteEntireScope?: boolean | undefined
  readonly reason?: string | undefined
}

/** Summary receipt produced by recursive `D_closure` deletion and survivor revalidation. */
export interface EngineDeletionClosureReceipt {
  readonly deletionReceiptId: string
  readonly deletionEpoch: number
  readonly readBarrierActive: boolean
  readonly purgedFactsCount: number
  readonly purgedEpisodesCount: number
  readonly purgedChunksCount: number
  readonly purgedEdgesCount: number
  readonly purgedObservationsCount: number
  readonly revalidatedFactIds: readonly string[]
  readonly purgedProjections: readonly string[]
  readonly backupRetentionNotice: string
  readonly completedAt: string
}

/** One deletion the engine has recorded. The engine keeps no record of who asked for it. */
export interface EngineDeletionRecord {
  readonly deletionReceiptId: string
  readonly deletionEpoch: number
  readonly completedAt: string
  /** Facts the deletion purged. */
  readonly factIds: readonly string[]
  readonly purgedFactsCount: number
  readonly purgedEpisodesCount: number
  readonly purgedChunksCount: number
  readonly purgedEdgesCount: number
  readonly purgedObservationsCount: number
  readonly revalidatedSurvivorsCount: number
}

/** One model entry already configured in Orsus Settings (never carrying credentials). */
export interface EngineConfiguredModelOption {
  readonly provider: string
  readonly model: string
  readonly label?: string | undefined
}

/** Optional per-role model overrides chosen strictly from Orsus's configured models. */
export interface EngineLlmRoleOverrides {
  readonly router?: string | undefined
  readonly writer?: string | undefined
  readonly resolver?: string | undefined
  readonly judge?: string | undefined
  readonly answer?: string | undefined
}

/** Read-only summary of Orsus's configured LLM bindings used by the memory engine. */
export interface EngineLlmStatus {
  readonly configured: boolean
  readonly defaultProvider?: string | undefined
  readonly defaultModel?: string | undefined
  readonly availableModels: readonly EngineConfiguredModelOption[]
  readonly roleOverrides: EngineLlmRoleOverrides
  readonly offlineFallbackActive: boolean
}

/** Hardware-adaptive local retrieval tier identifier (aligned with OrsusLocalModelManager). */
export type EngineHardwareTierId = 'tier0_zero_download' | 'tier1_eco' | 'tier1_balanced'

/** Consolidated Mental Model category synthesized by the Reflect primitive. */
export type EngineMentalModelKind = 'profile' | 'entity' | 'topic' | 'timeline' | 'environment'

/** One consolidated Mental Model reflection page exposed by `ctx.memoryEngine.listMentalModels`. */
export interface EngineMentalModelItem {
  readonly modelId: string
  readonly modelKey: string
  readonly modelKind: EngineMentalModelKind
  readonly title: string
  readonly content: string
  readonly scope: MemoryScope
  readonly sourceFactIds: readonly string[]
  readonly sourceObservationIds: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly clusterCount?: number | undefined
  readonly updatedAt: string
}

/** Result returned by `ctx.memoryEngine.triggerReflect`. */
export interface EngineReflectResult {
  readonly scope: MemoryScope
  readonly updatedModels: readonly EngineMentalModelItem[]
  readonly skippedReason?: string | undefined
}

/** Authored disposition for each source in a completed session interval. */
export interface EngineRetainWindowSourceReceipt {
  /** Current receipt generation when the writer can report source-only observations. */
  readonly schemaVersion?: 'retain-window-sources.v2'
  readonly seqStart: number
  readonly seqEnd: number
  readonly sourceDispositions: readonly {
    readonly sequence: number
    readonly disposition: 'grounded' | 'nonassertion' | 'unsupported' | 'unresolved' | 'source_only'
    readonly cause?: 'invalid_model_result'
  }[]
}

/** Cumulative observed sources in the current deletion generation. */
export interface EngineRetainSessionSourceSummary {
  readonly unknownPrefix: boolean
  readonly completedThroughSequence: number
  readonly expectedSourceCount: number
  readonly groundedSourceCount: number
  readonly nonassertionSourceCount: number
  readonly unsupportedSourceCount: number
  readonly unresolvedSourceCount: number
  /** Sources accounted for without an authored claim under the current writer. */
  readonly sourceOnlySourceCount?: number
}

/** Structured receipt returned when explicitly retaining a fact through `ctx.memoryEngine.retainFact`. */
export interface EngineRetainReceipt {
  readonly factId: FactId
  readonly revision: number
  readonly observationId: string
  readonly scope: MemoryScope
  readonly operation: MemoryReconciliationOperation
  readonly recordedAt: string
  readonly contentSha256: string
  readonly segmentationJobId?: string | null | undefined
  readonly governanceProposalId?: string | undefined
  /** Statement a person kept when they decided against this claim. Present only with `NOOP`: nothing was written. */
  readonly keptInstead?: string | undefined
}

/** Result returned by `ctx.memoryEngine.flushSession`. */
export interface EngineFlushSessionResult {
  readonly scope: MemoryScope
  readonly sessionId: string
  readonly memcellsCount: number
  readonly addedFactsCount: number
  readonly updatedFactsCount: number
  readonly extendedFactsCount: number
  readonly invalidatedFactsCount: number
  /** Unresolved transitions reported by the processed or replayed windows. */
  readonly unresolvedTransitionCount: number
  /** Cumulative unresolved transitions in the current session projection. */
  readonly sessionUnresolvedTransitionCount: number
  /** Session completeness and a fixed reason when incomplete. */
  readonly retainProjection:
    | { readonly status: 'complete' }
    | {
      readonly status: 'partial'
      readonly reason: 'unresolved_transition' | 'unresolved_source' | 'unsupported_source' | 'source_only' | 'derivation_failed'
    }
    | { readonly status: 'unknown'; readonly reason: 'source_disposition_unknown' }
  readonly sourceReceipts?: readonly EngineRetainWindowSourceReceipt[]
  readonly sessionSourceSummary?: EngineRetainSessionSourceSummary
  /** Deferred derivation of an accepted interval for which no projection was committed. */
  readonly derivationFailure?: {
    readonly code: 'LLM_NOT_CONFIGURED' | 'MODEL_UNAVAILABLE' | 'MODEL_OUTPUT_REJECTED'
    readonly seqStart: number
    readonly seqEnd: number
  }
}

/** Actionable remediation command suggested by `doctor` or `OrsusLocalModelManager`. */
export type EngineDoctorRemediationAction =
  | 'none'
  | 'provision_runtime'
  | 'install_tier1_eco'
  | 'install_tier1_balanced'
  | 'start_runtime'
  | 'restart_runtime'
  | 'reindex_storage'
  | 'retry_rejected_pieces'
  | 'stay_tier0_low_ram'
  | 'stay_tier0_low_disk'
  | 'stay_tier0_unsupported_platform'

/** Live memory LLM token usage telemetry aggregated from `model_runs`. */
export interface EngineTokenUsageStats {
  readonly totalPromptTokens: number
  readonly totalCompletionTokens: number
  readonly totalCalls: number
  readonly estimatedCostUsd: number
  readonly salienceSkippedCount?: number | undefined
  readonly salienceConsolidatedCount?: number | undefined
  readonly lastRunAt?: string | undefined
}

/** One hardware-adaptive local retrieval tier option displayed in Memory Settings. */
export interface EngineLocalTierOption {
  readonly tier: EngineHardwareTierId
  readonly diskMb: number
  readonly ramMb: number
  readonly installed: boolean
  readonly verified?: boolean | undefined
  readonly offlineReady?: boolean | undefined
  readonly recommended: boolean
  readonly eligible: boolean
  readonly ineligibleReason?: string | undefined
}

/** Background indexing progress for a change of local document encoder. */
export interface EngineLocalReindexStatus {
  readonly jobId: string | null
  readonly phase: 'idle' | 'running' | 'completed' | 'cancelled' | 'error'
  readonly fromTier: EngineHardwareTierId | null
  readonly toTier: EngineHardwareTierId | null
  readonly fromSpaceId: string | null
  readonly toSpaceId: string | null
  readonly processedItems: number
  readonly totalItems: number
  readonly percent: number
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly error: string | null
}

/** Readiness and compact resource budget status of local retrieval models. */
export interface EngineLocalModelStatus {
  readonly tier: 'tier0_bm25' | 'tier1_local_pack'
  /** Granular hardware-adaptive tier when reported by the v2 local runtime manager. */
  readonly resolvedHardwareTier?: EngineHardwareTierId | undefined
  readonly recommendedHardwareTier?: EngineHardwareTierId | undefined
  readonly packId?: string | undefined
  readonly packName?: string | undefined
  readonly diskMb: number
  readonly ramMb: number
  readonly maxRecommendedDiskMb: number
  readonly maxRecommendedRamMb: number
  readonly hostRamGb?: number | undefined
  readonly hostFreeDiskMb?: number | undefined
  readonly lowRamProtected: boolean
  readonly lowDiskProtected?: boolean | undefined
  readonly platformSupported?: boolean | undefined
  readonly unsupportedReason?: string | undefined
  readonly runtimeSource?: 'explicit' | 'prebundled' | 'provisioned' | 'env' | 'path' | 'missing' | undefined
  readonly runtimeInstalled?: boolean | undefined
  readonly runtimeReleaseTag?: string | undefined
  readonly rerankerActive?: boolean | undefined
  readonly verified?: boolean | undefined
  readonly reindex?: EngineLocalReindexStatus | undefined
  readonly remediationAction?: EngineDoctorRemediationAction | undefined
  readonly tiers?: readonly EngineLocalTierOption[] | undefined
  readonly state: 'ready' | 'not_downloaded' | 'downloading' | 'loading' | 'error'
  readonly progressPercent?: number | undefined
  readonly downloadedMb?: number | undefined
  readonly totalMb?: number | undefined
  readonly errorMessage?: string | undefined
}

/** Readiness check status for one memory engine subsystem. */
export interface EngineDoctorComponent {
  readonly ready: boolean
  readonly degraded?: boolean | undefined
  readonly code?: 'OK' | 'MODEL_UNAVAILABLE' | undefined
  readonly latencyMs?: number | undefined
  readonly detail: string
}

/** Structured `doctor` readiness report across storage, models, indexes, and automatic retain flush health. */
export interface EngineDoctorReport {
  readonly status: 'ready' | 'degraded' | 'not_ready'
  readonly checkedAt: string
  readonly raw_events_retained?: boolean | undefined
  readonly pending_derivation_jobs?: number | undefined
  readonly database: EngineDoctorComponent
  readonly models: EngineDoctorComponent
  readonly indexes: EngineDoctorComponent
  readonly retainFlush?: EngineDoctorComponent | undefined
  readonly remediationAction?: EngineDoctorRemediationAction | undefined
  /**
   * Source intervals whose organising was given up and can be tried again with the `retry_rejected_pieces`
   * action, counted up to the size of one retry. Absent when there are none.
   */
  readonly rejectedPieces?: number | undefined
  /** Time until the hourly model limit lets organising continue. Absent while it is not used up. */
  readonly modelLimitResumesInMs?: number | undefined
}

/** Optional legacy capability flags retained solely for transition compatibility. */
export interface EngineExperimentalFlags {
  readonly fsrsAffectRanking?: boolean | undefined
  readonly graphPprEnabled?: boolean | undefined
  readonly bitemporalViewEnabled?: boolean | undefined
}

/** Legacy `memory.sqlite` automatic migration telemetry. */
export interface EngineMigrationStatus {
  readonly migratedFromLegacy: boolean
  readonly legacyBackupPath?: string | undefined
  readonly migratedFactsCount?: number | undefined
}

/** Complete status and runtime configuration snapshot for Memory Settings UI. */
export interface EngineStatusSnapshot {
  readonly storageMode: 'embedded' | 'postgres'
  /** Canonical active engine identifier (`orsus-memory-embedded` or `orsus-memory-postgres`). */
  readonly engine_id?: 'orsus-memory-embedded' | 'orsus-memory-postgres' | undefined
  /** Active pipeline revision (for example `pipeline.v9`). */
  readonly pipeline_version?: string | undefined
  /** Active memory-system schema identifier (for example `memory-system.v3`). */
  readonly schema_version?: string | undefined
  /** Numeric embedded SQLite schema version when `storageMode === 'embedded'`. */
  readonly storageSchemaVersion?: number | undefined
  /** Active pinned embedding-space identifier isolating dense vectors. */
  readonly embedding_space_id?: string | undefined
  /** True when raw events and text remain durably readable regardless of model availability. */
  readonly raw_events_retained?: boolean | undefined
  /** Scoped unfinished derivation job count when supplied by an authorized caller. */
  readonly pending_derivation_jobs?: number | undefined
  /** ISO timestamp of the latest successful automatic retain flush, when recorded. */
  readonly lastSuccessAt?: string | undefined
  /** Model subsystem availability status distinguishing offline/degraded models from intact storage. */
  readonly model_status?: 'OK' | 'MODEL_UNAVAILABLE' | undefined
  readonly embeddedPath?: string | undefined
  readonly postgresConfigured: boolean
  /** True when a storage choice made in Memory Settings survives a restart. */
  readonly storageChoiceKept?: boolean | undefined
  /** Sanitized PostgreSQL host/database display label without credentials. */
  readonly postgresHostDisplay?: string | undefined
  readonly postgresSslMode?: 'disable' | 'prefer' | 'require' | 'verify-full' | undefined
  readonly postgresMaxPoolSize?: number | undefined
  /** Aggregated token usage telemetry from `model_runs`. */
  readonly tokenUsage?: EngineTokenUsageStats | undefined
  readonly migration?: EngineMigrationStatus | undefined
  readonly llm: EngineLlmStatus
  /** Model requests of the last hour and the limit in force. */
  readonly modelUse?: EngineModelUse | undefined
  /** Chosen size of the memory block added to a request. */
  readonly recallSize?: RecallSize | undefined
  /** Active pipeline tuning overrides and defaults exposed for Memory Settings. */
  readonly pipelineTuning?: EnginePipelineTuning | undefined
  readonly localModel: EngineLocalModelStatus
  readonly doctor: EngineDoctorReport
  readonly experimental?: EngineExperimentalFlags | undefined
}

/**
 * How much recalled memory one request may carry: `'auto'` follows the model's context window,
 * named presets select standard ceilings, and a positive integer sets a custom token budget.
 */
export type RecallSize = 'auto' | 'small' | 'medium' | 'large' | number

/** Optional validated pipeline tuning overrides applied to the active memory engine. */
export interface EnginePipelineTuning {
  /** Idle delay in ms after a turn ends before automatic retain flush (`0` disables). */
  readonly idleFlushMs?: number | undefined
  /** Token threshold triggering background Reflect consolidation. */
  readonly consolidateTriggerTokens?: number | undefined
  /** Recall context packing ceiling in estimated tokens. */
  readonly maxContextTokens?: number | undefined
  /** Candidate count sent to the cross-encoder reranker. */
  readonly rerankCandidates?: number | undefined
  /** Maximum multi-hop agentic recall gap-filling rounds (`0` disables). */
  readonly maxGapRounds?: number | undefined
  /** Per-step LLM call timeout in milliseconds. */
  readonly llmDeadlineMs?: number | undefined
  /** Per-step reranker timeout in milliseconds. */
  readonly rerankDeadlineMs?: number | undefined
  /** PostgreSQL connection pool ceiling (`1..128`). */
  readonly pgMaxConnections?: number | undefined
  /** Optional mirror URL used when downloading local retrieval model packs. */
  readonly localModelMirror?: string | undefined
  /** Local filesystem directory storing compact retrieval model packs. */
  readonly localModelDir?: string | undefined
}

/** What memory asked its models for in the last sixty minutes. */
export interface EngineModelUse {
  /** Requests allowed per hour; zero means no limit. */
  readonly limit: number
  readonly requests: number
  readonly tokens: number
  /** Requests by the task they served. */
  readonly byTask: Readonly<Record<string, number>>
}

/** Mutable Memory Settings patch (zero separate API keys; LLM binds to Orsus Settings). */
export interface EngineSettingsPatch {
  readonly storageMode?: 'embedded' | 'postgres' | undefined
  readonly postgresUrl?: string | undefined
  /** Replaces role overrides when supplied. Omit one role to restore its default route. */
  readonly llmRoleOverrides?: EngineLlmRoleOverrides | undefined
  readonly experimental?: EngineExperimentalFlags | undefined
  /** Model requests memory may make per hour; zero removes the limit. */
  readonly modelCallsPerHour?: number | undefined
  /** Size of the memory block added to a request. */
  readonly recallSize?: RecallSize | undefined
  /** Optional advanced pipeline tuning overrides. */
  readonly pipelineTuning?: EnginePipelineTuning | undefined
}

/** Receipt returned after creating a consistent local SQLite backup snapshot. */
export interface EngineBackupResult {
  readonly ok: boolean
  readonly backupPath: string
  readonly bytes: number
  readonly tombstonesCount: number
  readonly createdAt: string
  readonly detail: string
}

/** Receipt returned after restoring a backup with durable tombstone replay (non-resurrection). */
export interface EngineRestoreResult {
  readonly ok: boolean
  readonly restoredFromPath: string
  readonly factsPurgedByTombstones: number
  readonly readBarrierLifted: boolean
  readonly restoredAt: string
  readonly detail: string
}

/** Connection test receipt for optional PostgreSQL + ParadeDB storage. */
export interface EnginePostgresTestResult {
  readonly ok: boolean
  readonly latencyMs?: number | undefined
  readonly detail: string
}

/**
 * Extended Cordis service (`ctx.memoryEngine`) exposing bitemporal inspection, conflict and
 * procedural skill review, source evidence search, `D_closure` deletion, local retrieval
 * model management, and Orsus-bound engine settings.
 */
export interface OrsusMemoryEngineService {
  /**
   * Read the full bitemporal version lineage and backing source observations for one fact.
   * @param resident - owning resident or scope anchor.
   * @param factId - target fact identifier.
   * @param options - independent validity and recording cutoffs. Specify either one readable scope
   * or a list of readable scopes. With neither, use the resident's default scope. An empty list grants no access.
   * @returns bitemporal versions and their backing observations. A timed read with no matching
   * version returns an empty result.
   */
  getBitemporalHistory(
    resident: ResidentId,
    factId: string,
    options?: {
      readonly validAt?: string | undefined
      readonly recordedAt?: string | undefined
      /** At a given cutoff include linked edits within the same readable scope. Stop at withdrawn links. */
      readonly includeLineage?: boolean | undefined
      readonly scope?: MemoryScope | undefined
      readonly scopes?: readonly MemoryScope[] | undefined
    },
  ): Promise<EngineBitemporalHistoryResult>

  /**
   * Query facts as they held at one reality timestamp and optional knowledge recording cutoff.
   * @param resident - owning resident or scope anchor.
   * @param options - `validAt` instant, optional `recordedAt`, exact subject and predicate, search text, scopes, and limit.
   * @returns point-in-time fact versions.
   */
  queryFactsAsOf(
    resident: ResidentId,
    options: {
      readonly validAt: string
      readonly recordedAt?: string | undefined
      readonly subjectId?: string | undefined
      readonly predicate?: string | undefined
      readonly query?: string | undefined
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly limit?: number | undefined
    },
  ): Promise<EngineFactsAsOfResult>

  /**
   * List disputed and conflicting facts awaiting review across authorized scopes.
   * @param resident - owning resident or scope anchor.
   * @param scopes - authorized scopes to inspect.
   * @returns disputed and conflicting fact records with citations.
   */
  listConflicts(resident: ResidentId, scopes?: readonly MemoryScope[]): Promise<readonly EngineConflictItem[]>

  /**
   * Resolve one disputed or conflicting fact version.
   * @param resident - owning resident or scope anchor.
   * @param request - resolution mode, target fact id, and optional superseding statement.
   * @returns resolution receipt naming the surviving fact id when applicable.
   */
  resolveConflict(
    resident: ResidentId,
    request: EngineConflictResolutionRequest,
  ): Promise<{ readonly ok: true; readonly factId?: string | undefined }>

  /**
   * List native and learned computer-use procedures across authorized scopes.
   * @param resident - owning resident or scope anchor.
   * @param scopes - authorized scopes to inspect.
   * @returns procedural skill contracts with preconditions, steps, postconditions, and citations.
   */
  listProceduralSkills(resident: ResidentId, scopes?: readonly MemoryScope[]): Promise<readonly EngineProceduralSkillItem[]>

  /**
   * Review a candidate or active procedural skill contract.
   * @param resident - owning resident or scope anchor.
   * @param request - procedure id, review decision, verifier identity, and optional reason.
   * @returns updated validation status and, for deletion, a receipt for the retained revisions.
   */
  reviewProceduralSkill(
    resident: ResidentId,
    request: EngineProceduralSkillReviewRequest,
  ): Promise<EngineProceduralSkillReviewResult>

  /**
   * Retrieve authorized source evidence within the requested reader budget.
   * @param resident - owning resident or scope anchor.
   * @param request - query text, authorized scopes, optional bitemporal cutoffs, and token budget.
   * @returns presented evidence, unresolved gaps, and any authorized update chains.
   */
  searchWithEvidenceGaps(
    resident: ResidentId,
    request: {
      readonly query: string
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly validAt?: string | undefined
      readonly recordedAt?: string | undefined
      readonly tokenBudget?: number | undefined
    },
  ): Promise<EngineEvidenceSearchResult>

  /**
   * Delete facts, episodes, or observations through recursive `D_closure` dependency propagation.
   * @param resident - owning resident or scope anchor.
   * @param request - target ids, optional scope, and deletion reason.
   * @returns honest `D_closure` deletion and survivor revalidation receipt.
   */
  forgetWithClosure(resident: ResidentId, request: EngineDeletionClosureRequest): Promise<EngineDeletionClosureReceipt>

  /**
   * List recorded deletions whose namespaces the caller can read, newest first.
   * @param resident - owning resident or scope anchor.
   * @param options - scopes to read and the most records to return; an empty scope list reads none.
   * @returns ids and counts of what each deletion removed, without any deleted text.
   */
  listDeletionReceipts?(
    resident: ResidentId,
    options: { readonly scopes: readonly MemoryScope[]; readonly limit: number },
  ): Promise<readonly EngineDeletionRecord[]>

  /**
   * Read active storage mode, Orsus LLM bindings, local retrieval model status, doctor report, and toggles.
   * @returns current engine status snapshot free of secrets.
   */
  getEngineStatus(): Promise<EngineStatusSnapshot>

  /**
   * Poll local download and indexing progress without checking storage, model providers or usage history.
   * @returns Live progress with inventory and health from the most recent engine snapshot.
   */
  getLocalModelStatus?(): Promise<EngineLocalModelStatus>

  /**
   * Update non-secret engine settings (storage mode, role model overrides, experimental switches).
   * @param patch - partial settings update.
   * @returns refreshed engine status snapshot.
   */
  updateEngineSettings(patch: EngineSettingsPatch): Promise<EngineStatusSnapshot>

  /**
   * Test connectivity and extensions of a PostgreSQL + ParadeDB connection string without persisting it.
   * @param pgConfig - connection parameters to probe.
   * @returns connection test verdict and latency.
   */
  testPostgresConnection(pgConfig: { readonly connectionString: string }): Promise<EnginePostgresTestResult>

  /**
   * Start downloading or activating an optional compact Tier 1 local retrieval tier (provisioning
   * the managed `llama-server` binary automatically when missing).
   * @param options - optional hardware tier (`tier1_eco` or `tier1_balanced`), pack id, runtime provision toggle, and mirror URL.
   * @returns updated engine status snapshot.
   */
  downloadLocalModelPack?(
    options?: {
      readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined
      readonly packId?: string | undefined
      readonly provisionRuntimeIfMissing?: boolean | undefined
      readonly mirror?: string | undefined
    },
  ): Promise<EngineStatusSnapshot>

  /**
   * Cancel an in-progress local retrieval model download.
   * @returns updated engine status snapshot.
   */
  cancelLocalModelDownload?(): Promise<EngineStatusSnapshot>

  /**
   * Recompute the on-disk SHA-256 checks for a downloaded pack without network access.
   * @param options - tier to check, defaulting to the selected local pack.
   * @returns refreshed status with integrity results for each tier.
   */
  verifyLocalModelPack?(options?: { readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined }): Promise<EngineStatusSnapshot>

  /**
   * Remove a single pack, switching to lexical retrieval if it was selected.
   * @param options - tier to remove, defaulting to the selected local pack.
   * @returns refreshed installation and runtime status.
   */
  removeLocalModelPack?(options?: { readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined }): Promise<EngineStatusSnapshot>

  /**
   * Cancel the current local encoder reindex without removing installed packs.
   * @returns refreshed status including the last reindex outcome.
   */
  cancelLocalModelReindex?(): Promise<EngineStatusSnapshot>

  /**
   * Unload the active local retrieval worker and optionally clear cached model files.
   * @param options - pass `clearCache: true` to reclaim disk space and revert to Tier 0 BM25.
   * @returns updated engine status snapshot.
   */
  unloadLocalModelPack?(options?: { readonly clearCache?: boolean | undefined }): Promise<EngineStatusSnapshot>

  /**
   * Execute a live readiness (`doctor`) probe across storage, models, and indexes.
   * @returns updated doctor report.
   */
  runDoctor?(): Promise<EngineDoctorReport>

  /**
   * Execute one self-healing remediation action recommended by `doctor` (e.g. provision runtime,
   * start/restart local server, or reindex FTS5).
   * @param options - remediation action identifier.
   * @returns refreshed engine status snapshot.
   */
  repairEngine?(options: { readonly action: EngineDoctorRemediationAction }): Promise<EngineStatusSnapshot>

  /**
   * Create a consistent backup snapshot of the embedded memory store alongside durable tombstones.
   * @param options - optional destination path; defaults to a timestamped file under the memory backup directory.
   * @returns backup file path, size, and tombstone count.
   */
  createBackup?(options?: { readonly targetPath?: string | undefined }): Promise<EngineBackupResult>

  /**
   * Restore a backup snapshot while replaying durable tombstones so forgotten memories never resurrect.
   * @param options - Backup file path. Restore requires tombstone replay and rejects an explicit `false` flag.
   * @returns restore verification receipt.
   */
  restoreBackup?(
    options: { readonly backupPath: string; readonly replayTombstones?: boolean | undefined },
  ): Promise<EngineRestoreResult>

  /**
   * List active consolidated Mental Models (`profile`, `timeline`, `topic`, `entity`, `environment`) across authorized scopes.
   * @param resident - owning resident or scope anchor.
   * @param options - optional scopes, kind filter, and result limit.
   * @returns consolidated Mental Model pages grounded in facts and observations.
   */
  listMentalModels?(
    resident: ResidentId,
    options?: {
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly kind?: EngineMentalModelKind | undefined
      readonly limit?: number | undefined
    },
  ): Promise<readonly EngineMentalModelItem[]>

  /**
   * Trigger LLM-native Reflect consolidation to refresh Profile, Timeline, Topic MemScene, Entity, and Environment Mental Models.
   * @param resident - owning resident or scope anchor.
   * @param options - optional scope and force refresh flag.
   * @returns updated Mental Models or skipped reason.
   */
  triggerReflect?(
    resident: ResidentId,
    options?: { readonly scope?: MemoryScope | undefined; readonly force?: boolean | undefined },
  ): Promise<EngineReflectResult>

  /**
   * List unprocessed Session and scope pairs in an authorized selection.
   * @param scopes - Current reader's permitted scopes.
   * @param sessionIds - Explicitly authorized Session identifiers.
   * @returns Scoped sessions with live journal sources awaiting Retain.
   */
  pendingRetainSessions?(
    scopes: readonly MemoryScope[], sessionIds: readonly string[],
  ): Promise<readonly { scope: MemoryScope; sessionId: string }[]>

  /**
   * Flush pending turns in one session into coherent MemCells and run batched LLM Retain reconciliation.
   * @param resident - owning resident or scope anchor.
   * @param sessionId - target session identifier.
   * @param scope - optional scope override.
   * @returns counts of committed MemCells, reconciled facts, and unresolved transitions.
   */
  flushSession?(
    resident: ResidentId,
    sessionId: string,
    scope?: MemoryScope,
  ): Promise<EngineFlushSessionResult>

  /**
   * Retain one explicit structured fact through the engine, returning its backing observation,
   * committed fact version, and durable job receipt while preserving trust and deletion lineage.
   * @param write - validated memory write carrying caller trust, source event, and optional scope/relations.
   * @returns structured retain receipt naming the committed fact and backing observation.
   */
  retainFact?(write: MemoryWrite): Promise<EngineRetainReceipt>
}
