/** Question answers, log-only evidence records, and Memory Explorer Remote DTOs. */

import type { Branded } from '@moonweaveai/orsus-brand'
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
  readonly invalidAt?: string | undefined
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

/** Governance queue item unifying live contradictions and pending protected-fact proposals. */
export interface MemoryExplorerGovernanceItem {
  readonly id: string
  readonly kind: 'contradiction' | 'protected-update' | 'deletion-request'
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
  readonly createdAt: string
}

/** Lifecycle operation tag surfaced in the Operations & Access audit log. */
export type MemoryExplorerLifecycleOperation = 'ADD' | 'UPDATE' | 'DELETE' | 'NOOP' | 'PAUSE' | 'RESUME' | 'RECALL'

/** Serialized lifecycle event row for the Operations & Access tab. */
export interface MemoryExplorerLifecycleEvent {
  readonly id: string
  readonly spaceId?: string | undefined
  readonly scopeLayer?: MemoryExplorerLayer | undefined
  readonly scopeId?: string | undefined
  readonly factId?: string | undefined
  readonly operation: MemoryExplorerLifecycleOperation
  readonly clientId: string
  readonly previousStatement?: string | undefined
  readonly newStatement?: string | undefined
  readonly reason?: string | undefined
  readonly recordedAt: string
}

/** Per-harness / client access analytics summary row. */
export interface MemoryExplorerClientAnalytics {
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
  readonly lifecycleEvents?: readonly MemoryExplorerLifecycleEvent[] | undefined
  readonly clientAnalytics?: readonly MemoryExplorerClientAnalytics[] | undefined
  /** Auto-synthesized narrative summaries for entities in this Space. */
  readonly entitySummaries?: readonly MemoryExplorerEntitySummary[] | undefined
  /** Persisted entity aliases in this Space. */
  readonly entityAliases?: readonly MemoryExplorerEntityAlias[] | undefined
  /** Configured per-client access policies. */
  readonly clientAcls?: readonly MemoryExplorerClientAcl[] | undefined
  /** Superseded / invalidated fact versions used to render bi-temporal history in the detail drawer. */
  readonly archivedHistory?: readonly MemoryExplorerFact[] | undefined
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

/** Request addressing one stored fact by id. */
export interface MemoryExplorerFactRequest {
  readonly factId: string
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

/** Request to resolve one Governance Queue item (`approve`, `keep-existing`, or `reject`). */
export interface MemoryExplorerResolveGovernanceRequest {
  readonly itemId: string
  readonly action: 'approve' | 'keep-existing' | 'reject'
}

/** Request to forget / soft-archive a fact with an optional reason. */
export interface MemoryExplorerForgetRequest {
  readonly factId: string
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
}

/** Exact bi-temporal supersession history and lifecycle audit events for one fact. */
export interface MemoryExplorerFactHistoryResult {
  readonly factId: string
  readonly versions: readonly MemoryExplorerFact[]
  readonly lifecycleEvents: readonly MemoryExplorerLifecycleEvent[]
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
