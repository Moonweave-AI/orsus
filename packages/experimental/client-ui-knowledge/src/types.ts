/** Question answers, log-only evidence records, and Memory Explorer Remote DTOs. */

import type { Branded } from '@moonweaveai/orsus-brand'
import type {
  EngineLocalModelStatus, EnginePipelineTuning, EngineStatusSnapshot, MemoryReaderReceipt, MemorySourceEvidence, RecallSize,
} from '@moonweaveai/orsus-experimental-memory'
import type { KnowledgePublicationLanguage } from './publication-locales.ts'

/** Deployment limits. Every field is a positive integer validated at load. */
export interface KnowledgeConfig {
  /** Maximum question length in UTF-16 code units, measured before trimming. */
  readonly maxQuestionChars: number
  /** Maximum page citations kept after the charter and read checks. */
  readonly maxPageHits: number
  /** Maximum Session citations kept after the binding check. */
  readonly maxSessionHits: number
  /** Maximum fact citations kept after the source-session check. */
  readonly maxFactHits: number
  /** Maximum excerpt length in UTF-16 code units. */
  readonly excerptChars: number
  /** Maximum number of retained evidence records in the Host. */
  readonly maxThreads: number
}

/** One source that passed the asker's current read checks. */
export type KnowledgeCitation =
  | { readonly kind: 'page'; readonly pageId: string; readonly revisionId: string; readonly title?: string | undefined; readonly excerpt: string }
  | { readonly kind: 'session'; readonly sessionId: string; readonly seq: number; readonly excerpt: string }
  | { readonly kind: 'fact'; readonly factId: string; readonly excerpt: string }

/** Request to answer one question. The Host rejects any other field. */
export interface KnowledgeAskRequest {
  readonly question: string
}

/** Request to save one thread. The Host rejects any other field. */
export interface KnowledgeThreadRequest {
  readonly threadId: string
}

/** Request to turn a thread into a draft task. The Host rejects other fields. */
export interface KnowledgeTaskRequest extends KnowledgeThreadRequest {
  /** Language for the task and any new Inbox project. Omit for English. */
  readonly language?: KnowledgePublicationLanguage | undefined
}

/** Extractive answer for one question. */
export interface KnowledgeAnswer {
  /** Space containing the verified asker and cited evidence. */
  readonly spaceId: Branded<'SpaceId'>
  readonly threadId: string
  readonly question: string
  readonly answer: string
  readonly citations: readonly KnowledgeCitation[]
  /** Present when the profile opts out of indexing bound Sessions. */
  readonly sessionSearchDisabled?: true | undefined
}

/** Page created from a question thread. */
export interface KnowledgeWriteResult {
  readonly pageId: string
}

/** Five-layer memory scope level surfaced by the Memory Explorer. */
export type MemoryExplorerLayer = 'session' | 'agent' | 'project' | 'space' | 'global'

/** Scope layer filter accepted by Memory Explorer listing calls. */
export type MemoryExplorerLayerFilter = 'all' | MemoryExplorerLayer

/** Memory record category surfaced by the Memory Explorer. */
export type MemoryExplorerKind = 'fact' | 'episode' | 'procedure' | 'preference'

/** Trust tier of a stored memory item. */
export type MemoryExplorerTrust = 'verified' | 'internal' | 'untrusted'

/** Epistemic lifecycle state of one bitemporal fact version. */
export type MemoryExplorerEpistemicStatus =
  | 'hypothesis'
  | 'supported'
  | 'disputed'
  | 'superseded'
  | 'invalidated'

/** Trusted-verifier validation status of a procedural skill contract. */
export type MemoryExplorerProcedureValidationStatus =
  | 'candidate'
  | 'sandbox_validated'
  | 'in_use'
  | 'deprecated'

/** Grounded source citation linked to a fact, conflict, or procedural skill. */
export interface MemoryExplorerSourceCitation {
  readonly ref: string
  readonly excerpt: string
  readonly sourceId?: string | undefined
  readonly recordedAt?: string | undefined
}

/** Source observation backing a bitemporal fact version chain. */
export interface MemoryExplorerSourceObservation {
  readonly observationId: string
  readonly sessionId: string
  readonly speakerRole: string
  readonly content: string
  readonly eventTime?: string | undefined
  readonly receivedAt: string
}

/** Structured host and desktop application environment fingerprint attached to a CUA procedure. */
export interface MemoryExplorerEnvironmentFingerprint {
  readonly os?: string | undefined
  readonly arch?: string | undefined
  readonly appBundleId?: string | undefined
  readonly appName?: string | undefined
  readonly appVersion?: string | undefined
  readonly displayScale?: string | number | undefined
  readonly raw: string
}

/** Structured procedural skill contract awaiting human or verifier review. */
export interface MemoryExplorerSkillContract {
  readonly procedureId: string
  readonly goalType: string
  readonly preconditions: readonly string[]
  readonly steps: readonly string[]
  readonly postconditions: readonly string[]
  readonly failureSignals?: readonly string[] | undefined
  readonly recovery?: readonly string[] | undefined
  readonly validationStatus: MemoryExplorerProcedureValidationStatus
  readonly validatedByPrincipalId?: string | undefined
  readonly supportRunsCount?: number | undefined
  readonly counterexamplesCount?: number | undefined
  readonly environmentFingerprint?: string | undefined
  readonly parsedEnvironment?: MemoryExplorerEnvironmentFingerprint | undefined
}

/** Full CUA learned procedural skill returned in the Memory Explorer snapshot. */
export interface MemoryExplorerProceduralSkill {
  /** Only retained CUA trajectories support recursive deletion. */
  readonly backedByCuaFact?: boolean | undefined
  readonly procedureId: string
  readonly scopeLayer: MemoryExplorerLayer
  readonly scopeId: string
  readonly goalType: string
  readonly preconditions: readonly string[]
  readonly steps: readonly string[]
  readonly postconditions: readonly string[]
  readonly failureSignals: readonly string[]
  readonly recovery: readonly string[]
  readonly environmentFingerprint?: string | undefined
  readonly parsedEnvironment?: MemoryExplorerEnvironmentFingerprint | undefined
  readonly validationStatus: MemoryExplorerProcedureValidationStatus
  readonly validatedByPrincipalId?: string | undefined
  readonly supportRunsCount: number
  readonly counterexamplesCount: number
  readonly revision: number
  readonly sourceCitations?: readonly MemoryExplorerSourceCitation[] | undefined
  readonly createdAt: string
  readonly updatedAt: string
}

/** Summary receipt returned after recursive `D_closure` deletion and survivor revalidation. */
export interface MemoryExplorerDeletionReceipt {
  readonly deletionReceiptId?: string | undefined
  readonly deletionEpoch?: number | undefined
  readonly purgedFactsCount: number
  readonly purgedEpisodesCount: number
  readonly purgedChunksCount: number
  readonly purgedEdgesCount: number
  readonly purgedObservationsCount: number
  readonly revalidatedSurvivorsCount: number
  readonly purgedProjections: readonly string[]
  readonly backupRetentionNotice?: string | undefined
}

/** Serialized fact row presented in the Memory Explorer. */
export interface MemoryExplorerFact {
  readonly id: string
  readonly statement: string
  readonly entities: readonly string[]
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly scopeLayer: MemoryExplorerLayer
  readonly scopeId: string
  readonly kind: MemoryExplorerKind
  readonly trust: MemoryExplorerTrust
  readonly pinned: boolean
  readonly paused?: boolean | undefined
  readonly pausedAt?: string | undefined
  readonly accessCount: number
  readonly validFrom: string
  /** Optional explicit end of reality validity (`valid_to`); absent while open-ended. */
  readonly validTo?: string | undefined
  readonly invalidAt?: string | undefined
  /** Knowledge recording start instant (`recorded_from`) of this revision. */
  readonly recordedFrom?: string | undefined
  /** Instant the fact was first recorded, before later revisions; only version histories carry it. */
  readonly firstRecordedFrom?: string | undefined
  /** Knowledge recording end instant (`recorded_to`); absent while still current in storage. */
  readonly recordedTo?: string | undefined
  /** Epistemic validity status (`supported`, `disputed`, `superseded`, `invalidated`). */
  readonly epistemicStatus?: MemoryExplorerEpistemicStatus | undefined
  /** Monotonic bitemporal version revision number. */
  readonly revision?: number | undefined
  readonly archivedAt?: string | undefined
  readonly supersedesFactId?: string | undefined
  readonly tags?: readonly string[] | undefined
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
  readonly sourceSessionId: string
  /** Latest readable source conversation title; absent for deleted or unnamed sources. */
  readonly sourceTitle?: string | undefined
  readonly sourceSeq: number
}

/** Serialized episodic timeline item presented in the Memory Explorer. */
export interface MemoryExplorerEpisode {
  readonly id: string
  readonly sessionId: string
  /** Latest readable source conversation title; independent of the historical episode text. */
  readonly sourceTitle?: string | undefined
  readonly fromSeq: number
  readonly toSeq: number
  readonly summary: string
  readonly trust: MemoryExplorerTrust
  readonly recordedAt: string
}

/** Serialized procedural playbook item presented in the Memory Explorer. */
export interface MemoryExplorerProcedure {
  readonly id: string
  readonly name: string
  readonly skill: string
  readonly description: string
  readonly trust: MemoryExplorerTrust
  readonly scopeLayer: MemoryExplorerLayer
  readonly scopeId: string
  readonly successes: number
  readonly failures: number
  readonly lastOutcomeAt?: string | undefined
  readonly recordedAt: string
}

/** Serialized bi-temporal knowledge graph edge presented in the Memory Explorer. */
export interface MemoryExplorerEdge {
  readonly id: string
  readonly scopeLayer: MemoryExplorerLayer
  readonly scopeId: string
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
  readonly factId?: string | undefined
  readonly weight: number
  readonly validFrom: string
  readonly validTo?: string | undefined
  readonly recordedAt: string
  readonly invalidatedAt?: string | undefined
  readonly supersededByEdgeId?: string | undefined
}

/** Serialized contradiction group awaiting resolution in the Memory Explorer. */
export interface MemoryExplorerContradiction {
  readonly entity: string
  readonly predicate: string
  readonly preferred: string
  readonly facts: readonly string[]
}

/** Serialized sleep-time consolidation run record. */
export interface MemoryExplorerConsolidationRun {
  readonly id: string
  readonly scopeKey: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly promotedCount: number
  readonly mergedCount: number
  readonly invalidatedCount: number
  readonly contradictions: readonly MemoryExplorerContradiction[]
  readonly summary: string
}

/** Query parameters for loading the Memory Explorer snapshot. */
export interface MemoryExplorerListRequest {
  /** Continue after the last fact in the previous page. */
  readonly after?: Branded<'FactId'> | undefined
  readonly layer?: MemoryExplorerLayerFilter | undefined
  readonly layers?: readonly MemoryExplorerLayer[] | undefined
  readonly kinds?: readonly MemoryExplorerKind[] | undefined
  readonly trust?: MemoryExplorerTrust | undefined
  readonly pinnedOnly?: boolean | undefined
  readonly pausedOnly?: boolean | undefined
  /** Include paused facts in browsing; defaults to true. */
  readonly includePaused?: boolean | undefined
  readonly entity?: string | undefined
  readonly search?: string | undefined
  readonly includeArchived?: boolean | undefined
  /** Optional reality point-in-time (`As-Of`) ISO instant for bitemporal workspace browsing. */
  readonly asOf?: string | undefined
  /** Optional knowledge recording cutoff ISO instant paired with `asOf`. */
  readonly recordedBy?: string | undefined
  readonly limit?: number | undefined
  /** When true, skip recomputing auxiliary analytics/vaults/history for fast pagination. */
  readonly lite?: boolean | undefined
}

/** Isolation policy badge for one Sovereign Vault card. */
export type MemoryExplorerVaultIsolationMode = 'strict-space' | 'inheritable'

/** Summary metrics for one of the five Sovereign Vaults (`global`, `space`, `project`, `agent`, `session`). */
export interface MemoryExplorerVault {
  readonly layer: MemoryExplorerLayer
  readonly activeCount: number
  readonly pausedCount: number
  readonly protectedCount: number
  readonly usedTokens: number
  readonly budgetTokens: number
  readonly isolationMode: MemoryExplorerVaultIsolationMode
}

/** Zep / Graphiti entity community cluster surfaced in the Control Room graph view. */
export interface MemoryExplorerCommunity {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly colorIndex: number
  readonly memberEntities: readonly string[]
  readonly factCount: number
  readonly activeEdgeCount: number
}

/** Governance queue item unifying live contradictions, disputed facts, skill contracts, and protected-fact proposals. */
export interface MemoryExplorerGovernanceItem {
  readonly id: string
  readonly kind: 'contradiction' | 'protected-update' | 'deletion-request' | 'disputed-fact' | 'skill-contract'
  readonly status: 'pending' | 'approved' | 'kept-existing' | 'rejected'
  readonly scopeLayer?: MemoryExplorerLayer | undefined
  readonly scopeId?: string | undefined
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly targetFactId?: string | undefined
  readonly existingStatement?: string | undefined
  readonly candidateStatement?: string | undefined
  readonly preferredFactId?: string | undefined
  readonly factIds?: readonly string[] | undefined
  readonly reason?: string | undefined
  /** When the first statement of an open conflict was recorded; `createdAt` dates the second. */
  readonly existingRecordedAt?: string | undefined
  /** Sources of the first statement of an open conflict; `sourceCitations` are those of the second. */
  readonly existingCitations?: readonly MemoryExplorerSourceCitation[] | undefined
  /** Grounded source citations backing this review item. */
  readonly sourceCitations?: readonly MemoryExplorerSourceCitation[] | undefined
  /** Structured procedural skill contract details when `kind === 'skill-contract'`. */
  readonly skillContract?: MemoryExplorerSkillContract | undefined
  readonly createdAt: string
}

/** Zep-style incrementally maintained entity narrative summary surfaced in the Memory Explorer. */
export interface MemoryExplorerEntitySummary {
  readonly entityName: string
  readonly entityType: string
  readonly summary: string
  readonly mentionCount: number
  readonly updatedAt: string
}

/** Persisted cross-scope entity alias surfaced in the Memory Explorer. */
export interface MemoryExplorerEntityAlias {
  readonly alias: string
  readonly canonicalName: string
  readonly createdAt: string
}

/** OpenMemory per-client access control entry surfaced in Memory Settings. */
export interface MemoryExplorerClientAcl {
  readonly clientId: string
  readonly paused: boolean
  readonly canRead: boolean
  readonly canWrite: boolean
  readonly allowedLayers?: readonly MemoryExplorerLayer[] | undefined
  readonly updatedAt: string
}

/** Complete Memory Explorer payload for the authenticated Space member. */
export interface MemoryExplorerSnapshot {
  /** Stored summaries, on a first page; absent when they could not be read with the list. */
  readonly mentalModels?: readonly MemoryExplorerMentalModel[] | undefined
  /** Cursor for the next fact page; absent after the last page. */
  readonly next?: Branded<'FactId'> | undefined
  readonly spaceId: Branded<'SpaceId'>
  readonly facts: readonly MemoryExplorerFact[]
  readonly episodes: readonly MemoryExplorerEpisode[]
  readonly procedures: readonly MemoryExplorerProcedure[]
  readonly edges: readonly MemoryExplorerEdge[]
  readonly contradictions: readonly MemoryExplorerContradiction[]
  readonly consolidationRuns: readonly MemoryExplorerConsolidationRun[]
  readonly vaults?: readonly MemoryExplorerVault[] | undefined
  readonly communities?: readonly MemoryExplorerCommunity[] | undefined
  readonly governanceQueue?: readonly MemoryExplorerGovernanceItem[] | undefined
  /** Forgotten facts from the engine's deletion receipts: when each went and what went with it. */
  readonly deletionReceipts?: readonly {
    readonly factId: string
    readonly at: string
    readonly receipt: MemoryExplorerDeletionReceipt
  }[] | undefined
  /** Auto-synthesized narrative summaries for entities in this Space. */
  readonly entitySummaries?: readonly MemoryExplorerEntitySummary[] | undefined
  /** Persisted entity aliases in this Space. */
  readonly entityAliases?: readonly MemoryExplorerEntityAlias[] | undefined
  /** Configured per-client access policies. */
  readonly clientAcls?: readonly MemoryExplorerClientAcl[] | undefined
  /** Full CUA learned procedural skills (candidate, sandbox validated, approved, and deprecated). */
  readonly proceduralSkills?: readonly MemoryExplorerProceduralSkill[] | undefined
  /** Superseded / invalidated fact versions used to render bi-temporal history in the detail drawer. */
  readonly archivedHistory?: readonly MemoryExplorerFact[] | undefined
  /** Display names of the Space scope and its agents' scopes, keyed by `<layer>:<id>`. */
  readonly scopeNames?: Readonly<Record<string, string>> | undefined
}

/** Request to create a new memory record from the Memory Explorer UI. */
export interface MemoryExplorerCreateRequest {
  readonly statement: string
  readonly layer: MemoryExplorerLayer
  readonly kind: MemoryExplorerKind
  readonly entities: readonly string[]
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly relationSource?: string | undefined
  readonly relationName?: string | undefined
  readonly relationTarget?: string | undefined
  readonly pinned?: boolean | undefined
  readonly tags?: readonly string[] | undefined
}

/** Request to inline-edit a fact (superseding it while preserving valid-time history). */
export interface MemoryExplorerUpdateRequest {
  readonly factId: string
  readonly statement: string
  readonly entities?: readonly string[] | undefined
  readonly layer?: MemoryExplorerLayer | undefined
  readonly kind?: MemoryExplorerKind | undefined
  readonly tags?: readonly string[] | undefined
}

/** Request addressing one stored fact by id, with optional bitemporal inspection instants. */
export interface MemoryExplorerFactRequest {
  readonly factId: string
  readonly validAt?: string | undefined
  readonly recordedAt?: string | undefined
}

/** Request to toggle the pinned state on a fact. */
export interface MemoryExplorerPinRequest {
  readonly factId: string
  readonly pinned: boolean
}

/** Request to pause or resume prompt injection and recall on one fact. */
export interface MemoryExplorerPauseRequest {
  readonly factId: string
  readonly paused: boolean
}

/** Request to resolve one Governance Queue item (`approve`, `keep-existing`, `keep-both`, or `reject`). */
export interface MemoryExplorerResolveGovernanceRequest {
  readonly itemId: string
  /** `keep-both` is accepted only on a `conflict:` item: both statements hold in different situations or times. */
  readonly action: 'approve' | 'keep-existing' | 'keep-both' | 'reject'
  /** Replaces the disputed statement; accepted only with `approve` on a `conflict:` item. */
  readonly statement?: string | undefined
}

/** Decision supported when reviewing or managing one CUA learned procedural skill. */
export type MemoryExplorerProcedureReviewDecision = 'approve' | 'reject' | 'deprecate' | 'supersede' | 'delete'

/** Request to approve, reject, deprecate, supersede, or delete one CUA learned procedural skill. */
export interface MemoryExplorerReviewProcedureRequest {
  readonly procedureId: string
  readonly decision: MemoryExplorerProcedureReviewDecision
  readonly reason?: string | undefined
  readonly replacementSteps?: readonly string[] | undefined
}

/** Request to flush active or named conversation buffers into durable memory. */
export interface MemoryExplorerFlushSessionRequest {
  /** Optional explicit session id; when omitted, flushes active authorized Space sessions. */
  readonly sessionId?: string | undefined
}

/** Structured receipt returned after flushing one or more conversations into durable memory. */
export interface MemoryExplorerFlushSessionResult {
  readonly ok: boolean
  readonly flushedSessions: number
  readonly memcellsWritten: number
  readonly factsExtracted: number
  readonly projectionStatus: 'ready' | 'pending' | 'degraded'
  readonly derivationFailure?: string | undefined
}

/** Request to forget / soft-archive a fact with an optional reason. */
export interface MemoryExplorerForgetRequest {
  readonly factId: string
  readonly reason?: string | undefined
}

/** Request to forget an ingested source episode through recursive `D_closure` cleanup. */
export interface MemoryExplorerForgetSourceRequest {
  readonly episodeId: string
  readonly reason?: string | undefined
}

/** Request to resolve a contradiction in favor of one winning fact. */
export interface MemoryExplorerResolveConflictRequest {
  readonly winnerFactId: string
  readonly loserFactIds: readonly string[]
}

/** Request to trigger immediate sleep-time consolidation from the Memory Explorer. */
export interface MemoryExplorerConsolidateRequest {
  readonly layer?: MemoryExplorerLayer | undefined
  readonly promoteToLayer?: Exclude<MemoryExplorerLayer, 'session'> | undefined
}

/** Receipt returned after mutating a memory record. */
export interface MemoryExplorerMutationResult {
  readonly ok: true
  readonly factId?: string | undefined
  readonly edgeId?: string | undefined
  readonly operation?: 'ADD' | 'UPDATE' | 'DELETE' | 'NOOP' | undefined
  readonly governanceProposalId?: string | undefined
  /** Real `D_closure` purge and survivor-revalidation summary when deletion ran through the verified engine. */
  readonly deletionReceipt?: MemoryExplorerDeletionReceipt | undefined
}

/** Exact bi-temporal supersession history for one fact. */
export interface MemoryExplorerFactHistoryResult {
  readonly factId: string
  readonly versions: readonly MemoryExplorerFact[]
  /** Backing source observations when returned by the verified bitemporal engine. */
  readonly sourceObservations?: readonly MemoryExplorerSourceObservation[] | undefined
}

/** Server-side bi-temporal knowledge graph query parameters. */
export interface MemoryExplorerGraphQueryRequest {
  readonly asOf?: string | undefined
  readonly layer?: MemoryExplorerLayerFilter | undefined
  readonly layers?: readonly MemoryExplorerLayer[] | undefined
  readonly entity?: string | undefined
  readonly includeInvalidated?: boolean | undefined
  readonly limit?: number | undefined
}

/** Server-side bi-temporal knowledge graph query result. */
export interface MemoryExplorerGraphQueryResult {
  readonly edges: readonly MemoryExplorerEdge[]
  readonly communities: readonly MemoryExplorerCommunity[]
  readonly entitySummaries: readonly MemoryExplorerEntitySummary[]
}

/** Bulk lifecycle action supported on selected memory rows. */
export type MemoryExplorerBatchAction = 'pause' | 'resume' | 'pin' | 'unpin' | 'forget' | 'restore' | 'verify'

/** Request to apply one lifecycle action to multiple fact ids. */
export interface MemoryExplorerBatchRequest {
  readonly factIds: readonly string[]
  readonly action: MemoryExplorerBatchAction
  readonly reason?: string | undefined
}

/** Result of executing one bulk memory action. */
export interface MemoryExplorerBatchResult {
  readonly succeeded: readonly string[]
  readonly failed: readonly { readonly factId: string; readonly reason: string }[]
}

/** Request to create a direct knowledge graph edge between two entities. */
export interface MemoryExplorerCreateEdgeRequest {
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
  readonly layer?: MemoryExplorerLayer | undefined
  readonly factId?: string | undefined
  readonly multiValued?: boolean | undefined
}

/** Request to non-destructively invalidate one knowledge graph edge. */
export interface MemoryExplorerInvalidateEdgeRequest {
  readonly edgeId: string
}

/** Request to edit an entity's Zep-style narrative profile. */
export interface MemoryExplorerUpdateEntityRequest {
  readonly entityName: string
  readonly entityType?: string | undefined
  readonly summary?: string | undefined
}

/** Request to merge one or more duplicate entity names into a canonical entity. */
export interface MemoryExplorerMergeEntitiesRequest {
  readonly canonicalName: string
  readonly aliasNames: readonly string[]
}

/** Result of merging entity aliases. */
export interface MemoryExplorerMergeEntitiesResult {
  readonly ok: true
  readonly updatedReferences: number
}

/** Request to trigger incremental or full workspace memory backfill. */
export interface MemoryExplorerBackfillRequest {
  readonly force?: boolean | undefined
}

/** Summary returned after triggering workspace memory backfill. */
export interface MemoryExplorerBackfillResult {
  readonly processedSources: number
  readonly ingestedSources?: number | undefined
  readonly skippedSources?: number | undefined
  readonly ingestedFacts: number
  readonly ingestedEdges: number
  readonly ingestedEpisodes: number
  readonly updatedEntities: number
  readonly skippedWatermarks: number
}

/** Request to export memories as portable JSON or Markdown. */
export interface MemoryExplorerExportRequest {
  readonly format: 'json' | 'markdown'
  readonly layer?: MemoryExplorerLayerFilter | undefined
  readonly includeArchived?: boolean | undefined
}

/** Exported portable memory bundle ready for download or copy. */
export interface MemoryExplorerExportResult {
  readonly format: 'json' | 'markdown'
  readonly filename: string
  readonly content: string
  readonly factCount: number
  readonly edgeCount: number
}

/** Request to update one OpenMemory per-client access control policy. */
export interface MemoryExplorerSetClientAclRequest {
  readonly clientId: string
  readonly paused?: boolean | undefined
  readonly canRead?: boolean | undefined
  readonly canWrite?: boolean | undefined
  readonly allowedLayers?: readonly MemoryExplorerLayer[] | undefined
}

/** Diff report returned after triggering immediate sleep-time consolidation. */
export interface MemoryExplorerConsolidateResult {
  readonly runId?: string | undefined
  readonly promoted: number
  readonly merged: number
  readonly invalidatedCount: number
  readonly decayed: number
  readonly contradictions: readonly MemoryExplorerContradiction[]
  readonly summary: string
}

/** Query parameters for the interactive Retrieval & Scoring Trace sandbox. */
export interface MemoryExplorerTraceRequest {
  readonly query: string
  readonly layer?: MemoryExplorerLayerFilter | undefined
  /** One scope of `layer`; the search reads that scope only. Requires a concrete `layer`. */
  readonly scopeId?: string | undefined
  readonly entities?: readonly string[] | undefined
  readonly tokenBudget?: number | undefined
  readonly limit?: number | undefined
}

/** One HippoRAG multi-hop entity activation path illuminated during retrieval. */
export interface MemoryExplorerPprPath {
  readonly entities: readonly string[]
  readonly hops: number
  readonly score: number
}

/** Per-candidate hybrid scoring breakdown `[PPR | FTS5 | Vector | Recency | Trust -> Total]`. */
export interface MemoryExplorerScoreBreakdown {
  readonly factId: string
  readonly statement: string
  readonly scopeLayer: MemoryExplorerLayer
  readonly scopeId: string
  readonly trust: MemoryExplorerTrust
  readonly ppr: number
  readonly fts: number
  readonly vector: number
  readonly recency: number
  readonly entityBonus: number
  readonly trustWeight: number
  readonly total: number
  /** True when the candidate fit within the compiled token budget. */
  readonly packed: boolean
}

/** Complete diagnostic trace and conversational answer returned by `knowledgePage/traceRecall`. */
export interface MemoryExplorerTraceResult {
  readonly query: string
  /** Synthesized conversational answer assembled from top RRF+MMR+PPR retrieved facts. */
  readonly answer?: string | undefined
  readonly scopesSearched: readonly { readonly layer: MemoryExplorerLayer; readonly id: string }[]
  readonly seedEntities: readonly string[]
  readonly pprHops: number
  readonly pprPaths: readonly MemoryExplorerPprPath[]
  readonly candidatesEvaluated: number
  /** Supported facts selected by the evidence reader, independent of optional ranking diagnostics. */
  readonly evidenceFacts?: readonly { readonly factId: string; readonly statement: string }[] | undefined
  readonly scoreBreakdown: readonly MemoryExplorerScoreBreakdown[]
  readonly contradictions: readonly MemoryExplorerContradiction[]
  readonly tokenBudgetUsed: number
  readonly tokenBudgetMax: number
  readonly layerTokenUsage: Readonly<Partial<Record<MemoryExplorerLayer, number>>>
  readonly durationMs: number
  readonly compiledFactsCount: number
  readonly compiledEpisodesCount: number
  readonly compiledProceduresCount: number
  readonly recentConsolidations: readonly MemoryExplorerConsolidationRun[]
  /** Requested evidence gaps that remain unresolved. */
  readonly unresolvedGaps?: readonly string[] | undefined
  /** Count of grounded evidence items verified against current storage. */
  readonly verifiedEvidenceCount?: number | undefined
  /** Verbatim source excerpts from the authorized reader context. */
  readonly sourceEvidence?: readonly MemorySourceEvidence[] | undefined
  /** Audit identity of that same context. */
  readonly readerReceipt?: MemoryReaderReceipt | undefined
  /** True when the verified engine recommends abstaining due to missing or deleted evidence. */
  readonly abstentionRequired?: boolean | undefined
  /** Retrieval channels degraded during this query (e.g. offline vector fallback). */
  readonly degradedChannels?: readonly string[] | undefined
  /** Counter-evidence candidates surfaced alongside supporting facts. */
  readonly counterEvidence?: readonly { readonly objectId: string; readonly text: string }[] | undefined
  /** Chronological causal/event chains assembled during multi-hop temporal retrieval. */
  readonly chronologicalChains?: readonly { readonly entity: string; readonly steps: readonly string[] }[] | undefined
}

/** Empty object request accepted by parameterless Memory Studio Remote calls. */
export interface MemoryExplorerEmptyRequest {
  readonly _unused?: undefined
}

/** One configured Orsus LLM option shown in Memory Settings (zero credentials). */
export interface MemoryExplorerConfiguredModelOption {
  readonly provider: string
  readonly model: string
  readonly label?: string | undefined
}

/** Optional per-role model overrides chosen strictly from Orsus's configured models. */
export interface MemoryExplorerLlmRoleOverrides {
  readonly router?: string | undefined
  readonly writer?: string | undefined
  readonly resolver?: string | undefined
  readonly judge?: string | undefined
  readonly answer?: string | undefined
}

/** Subsystem readiness status reported by the memory engine `doctor`. */
export interface MemoryExplorerDoctorComponent {
  readonly ready: boolean
  readonly degraded?: boolean | undefined
  readonly code?: 'OK' | 'MODEL_UNAVAILABLE' | undefined
  readonly latencyMs?: number | undefined
  readonly detail: string
}

/** Hardware-adaptive local retrieval tier identifier. */
export type MemoryExplorerHardwareTierId = 'tier0_zero_download' | 'tier1_eco' | 'tier1_balanced'

/** Consolidated Mental Model category synthesized by the Reflect primitive. */
export type MemoryExplorerMentalModelKind = 'profile' | 'entity' | 'topic' | 'timeline' | 'environment'

/** One consolidated Mental Model reflection page rendered in Memory Studio. */
export interface MemoryExplorerMentalModel {
  readonly modelId: string
  readonly modelKey: string
  readonly modelKind: MemoryExplorerMentalModelKind
  readonly title: string
  readonly content: string
  readonly scopeLayer: MemoryExplorerLayer
  readonly scopeId: string
  readonly sourceFactCount: number
  /** Facts the summary was built from. */
  readonly sourceFactIds?: readonly string[] | undefined
  readonly sourceObservationCount: number
  readonly version: number
  readonly dirty: boolean
  readonly clusterCount?: number | undefined
  readonly updatedAt: string
}

/** Request to list consolidated Mental Models across authorized scopes. */
export interface MemoryExplorerListMentalModelsRequest {
  readonly kind?: MemoryExplorerMentalModelKind | undefined
  readonly limit?: number | undefined
}

/** Response carrying consolidated Mental Models for the active Space. */
export interface MemoryExplorerListMentalModelsResult {
  readonly models: readonly MemoryExplorerMentalModel[]
}

/** Request to trigger LLM-native Reflect consolidation for the active Space. */
export interface MemoryExplorerTriggerReflectRequest {
  readonly force?: boolean | undefined
}

/** Result returned after triggering LLM-native Reflect consolidation. */
export interface MemoryExplorerTriggerReflectResult {
  readonly updatedModels: readonly MemoryExplorerMentalModel[]
  readonly skippedReason?: string | undefined
  readonly llmNotConfigured?: boolean | undefined
  /** `true` when the model's answer did not have the requested summary format; nothing was changed. */
  readonly unusableAnswer?: boolean | undefined
  /** Why nothing was refreshed, when the model or the store failed. */
  readonly failure?: MemoryExplorerRefreshFailure | undefined
}

/** Cause of a failed summary refresh, each with its own advice to the person. */
export type MemoryExplorerRefreshFailure =
  | 'hourly_limit' | 'timeout' | 'credential' | 'quota' | 'provider_busy' | 'network' | 'model_unknown'
  | 'model_failed' | 'busy'

/** Actionable remediation command recommended by `doctor` or local runtime diagnostics. */
export type MemoryExplorerDoctorRemediationAction =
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
export interface MemoryExplorerTokenUsageStats {
  readonly totalPromptTokens: number
  readonly totalCompletionTokens: number
  readonly totalCalls: number
  readonly estimatedCostUsd: number
  readonly lastRunAt?: string | undefined
}

/** PostgreSQL TLS/SSL verification mode configurable in Memory Settings. */
export type MemoryExplorerPostgresSslMode = 'disable' | 'prefer' | 'require' | 'verify-full'

/** Non-blocking background reindex status reported after switching local embedding packs. */
export interface MemoryExplorerReindexStatus {
  readonly jobId: string | null
  readonly phase: 'idle' | 'running' | 'completed' | 'cancelled' | 'error'
  readonly fromTier: MemoryExplorerHardwareTierId | null
  readonly toTier: MemoryExplorerHardwareTierId | null
  readonly fromSpaceId: string | null
  readonly toSpaceId: string | null
  readonly processedItems: number
  readonly totalItems: number
  readonly percent: number
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly error: string | null
}

/** One hardware-adaptive local retrieval tier option displayed in Memory Settings. */
export interface MemoryExplorerLocalTierOption {
  readonly tier: MemoryExplorerHardwareTierId
  readonly diskMb: number
  readonly ramMb: number
  readonly installed: boolean
  readonly verified?: boolean | undefined
  readonly offlineReady?: boolean | undefined
  readonly recommended: boolean
  readonly eligible: boolean
  readonly ineligibleReason?: string | undefined
}

/** Structured readiness (`doctor`) report across database, models, indexes, and durable retain flush. */
export interface MemoryExplorerDoctorReport {
  readonly status: 'ready' | 'degraded' | 'not_ready'
  readonly checkedAt: string
  readonly raw_events_retained?: boolean | undefined
  readonly pending_derivation_jobs?: number | undefined
  readonly database: MemoryExplorerDoctorComponent
  readonly models: MemoryExplorerDoctorComponent
  readonly indexes: MemoryExplorerDoctorComponent
  readonly retainFlush?: MemoryExplorerDoctorComponent | undefined
  readonly remediationAction?: MemoryExplorerDoctorRemediationAction | undefined
  /** Intervals of conversation that were not organised and can be retried; absent when there are none. */
  readonly rejectedPieces?: number | undefined
  /** Time until the hourly model limit lets organising continue; absent while it is not used up. */
  readonly modelLimitResumesInMs?: number | undefined
}

/** One backup file that exists on disk. */
export interface MemoryExplorerStoredBackup {
  readonly backupPath: string
  readonly bytes: number
  readonly createdAt: string
  /** Deletion records beside the file; absent when that companion file cannot be read. */
  readonly tombstonesCount?: number | undefined
}

/** Local model facts the page shows as the engine reports them. */
type MemoryExplorerLocalModelFacts = Pick<EngineLocalModelStatus,
  'resolvedHardwareTier' | 'recommendedHardwareTier' | 'packId' | 'packName' | 'diskMb' | 'ramMb'
  | 'maxRecommendedDiskMb' | 'maxRecommendedRamMb' | 'hostRamGb' | 'hostFreeDiskMb'
  | 'lowRamProtected' | 'lowDiskProtected' | 'platformSupported' | 'unsupportedReason'
  | 'runtimeSource' | 'runtimeInstalled' | 'runtimeReleaseTag' | 'rerankerActive' | 'verified'>

/** Complete status and runtime settings snapshot for the Orsus Memory Settings panel. */
export interface MemoryExplorerEngineStatus extends Pick<EngineStatusSnapshot,
  'storageMode' | 'engine_id' | 'pipeline_version' | 'schema_version' | 'storageSchemaVersion'
  | 'embedding_space_id' | 'raw_events_retained' | 'pending_derivation_jobs' | 'lastSuccessAt'
  | 'model_status' | 'embeddedPath' | 'storageChoiceKept'> {
  /** Backup files found beside the embedded database, newest first. */
  readonly backups?: readonly MemoryExplorerStoredBackup[] | undefined
  readonly postgresConfigured: boolean
  readonly postgresHostDisplay?: string | undefined
  readonly postgresSslMode?: MemoryExplorerPostgresSslMode | undefined
  readonly postgresMaxPoolSize?: number | undefined
  readonly tokenUsage?: MemoryExplorerTokenUsageStats | undefined
  readonly migration?: {
    readonly migratedFromLegacy: boolean
    readonly legacyBackupPath?: string | undefined
    readonly migratedFactsCount?: number | undefined
  } | undefined
  /** Model requests of the last hour and the limit in force. */
  readonly modelUse?: EngineStatusSnapshot['modelUse']
  /** Chosen size of the memory block added to a request. */
  readonly recallSize?: EngineStatusSnapshot['recallSize']
  /** Active advanced pipeline tuning values exposed for Memory Settings. */
  readonly pipelineTuning?: MemoryExplorerPipelineTuning | undefined
  readonly llm: {
    readonly configured: boolean
    readonly defaultProvider?: string | undefined
    readonly defaultModel?: string | undefined
    readonly availableModels: readonly MemoryExplorerConfiguredModelOption[]
    readonly roleOverrides: MemoryExplorerLlmRoleOverrides
    readonly offlineFallbackActive: boolean
  }
  readonly localModel: MemoryExplorerLocalModelFacts & {
    readonly tier: 'tier0_bm25' | 'tier1_local_pack'
    readonly remediationAction?: MemoryExplorerDoctorRemediationAction | undefined
    readonly tiers?: readonly MemoryExplorerLocalTierOption[] | undefined
    readonly reindex?: MemoryExplorerReindexStatus | undefined
    readonly state: 'ready' | 'not_downloaded' | 'downloading' | 'loading' | 'error'
    readonly progressPercent?: number | undefined
    readonly downloadedMb?: number | undefined
    readonly totalMb?: number | undefined
    readonly errorMessage?: string | undefined
  }
  readonly doctor: MemoryExplorerDoctorReport
}

/** Advanced pipeline tuning overrides accepted by Memory Settings. */
export type MemoryExplorerPipelineTuning = EnginePipelineTuning

/** Request to update non-secret Orsus memory engine settings (zero API keys). */
export interface MemoryExplorerUpdateEngineSettingsRequest {
  readonly storageMode?: 'embedded' | 'postgres' | undefined
  readonly postgresUrl?: string | undefined
  readonly sslMode?: MemoryExplorerPostgresSslMode | undefined
  readonly maxPoolSize?: number | undefined
  readonly llmRoleOverrides?: MemoryExplorerLlmRoleOverrides | undefined
  /** Model requests memory may make per hour; zero removes the limit. */
  readonly modelCallsPerHour?: number | undefined
  /** Size of the memory block added to a request (`'auto'`, preset, or custom token budget `64..128000`). */
  readonly recallSize?: RecallSize | undefined
  /** Optional validated advanced pipeline tuning overrides. */
  readonly pipelineTuning?: MemoryExplorerPipelineTuning | undefined
}

/** Request to test connectivity to a PostgreSQL + ParadeDB instance. */
export interface MemoryExplorerTestPostgresRequest {
  readonly connectionString: string
  readonly sslMode?: MemoryExplorerPostgresSslMode | undefined
  readonly maxPoolSize?: number | undefined
}

/** Result of probing a PostgreSQL + ParadeDB connection string (credentials are always redacted). */
export interface MemoryExplorerTestPostgresResult {
  readonly ok: boolean
  readonly latencyMs?: number | undefined
  readonly sanitizedHostDisplay?: string | undefined
  readonly detail: string
}

/** Lifecycle action for the optional compact Tier 1 local retrieval model pack and managed runtime. */
export interface MemoryExplorerLocalModelActionRequest {
  readonly action: 'download' | 'cancel' | 'unload' | 'clear-cache' | 'verify' | 'remove-pack' | 'cancel-reindex'
  readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined
  readonly packId?: string | undefined
  readonly provisionRuntimeIfMissing?: boolean | undefined
  readonly mirror?: string | undefined
}

/** Request to create a consistent local backup of the embedded memory store. */
export interface MemoryExplorerBackupRequest {
  readonly targetPath?: string | undefined
}

/** Result of creating a local memory backup alongside durable tombstones. */
export interface MemoryExplorerBackupResult {
  readonly ok: boolean
  readonly backupPath: string
  readonly bytes: number
  readonly tombstonesCount: number
  readonly createdAt: string
  readonly detail: string
}

/** Request to restore a local memory backup with tombstone replay (non-resurrection). */
export interface MemoryExplorerRestoreRequest {
  readonly backupPath: string
  readonly replayTombstones?: boolean | undefined
}

/** Result of restoring a local memory backup with tombstone replay. */
export interface MemoryExplorerRestoreResult {
  readonly ok: boolean
  readonly restoredFromPath: string
  readonly factsPurgedByTombstones: number
  readonly readBarrierLifted: boolean
  readonly restoredAt: string
  readonly detail: string
}

/** Request to execute a self-healing remediation action recommended by `doctor`. */
export interface MemoryExplorerRepairEngineRequest {
  readonly action: MemoryExplorerDoctorRemediationAction
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No current verified Space member. */
    'knowledge/unauthenticated': {}
    /** The question is missing, blank, too long, or accompanied by extra fields. */
    'knowledge/bad-question': {}
    /** A save, task, or memory explorer request has an invalid field. */
    'knowledge/bad-request': {}
    /** No single safe knowledge assistant is available, or a source read failed. */
    'knowledge/unavailable': { readonly stage: 'assistant' | 'session-search' | 'memory-search' | 'evidence' | 'publication' }
    /** The asker cannot create a page or mutate the target memory. */
    'knowledge/forbidden': {}
    /** The thread or memory record is absent or belongs to another member. */
    'knowledge/not-found': {}
  }
}
