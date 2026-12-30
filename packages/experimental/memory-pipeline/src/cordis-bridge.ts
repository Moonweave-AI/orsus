/**
 * Orsus Cordis service bridge and Release plugin (`OrsusMemoryEnginePlugin`) adapting the verified
 * 8-stage {@link MemoryPipeline} to BOTH Orsus's `ctx.memory` ({@link MemoryService}) capability seam
 * and `ctx.memoryEngine` ({@link OrsusMemoryEngineService}) for Memory Studio UI.
 *
 * Defaults to zero-Docker embedded storage (`@moonweaveai/orsus-experimental-memory-embedded`) with
 * automatic legacy `memory.sqlite` migration, binds directly to Orsus's existing `ctx.llm` and
 * `agentDefaultModel` settings (zero separate API keys), and manages optional compact Tier 1 local
 * retrieval via {@link OrsusLocalModelManager} with composed `ctx.effect` reverse-order teardown.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/cordis-bridge
 */

import { CONTRADICTS_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context, Volatile } from '@moonweaveai/cordis'
import {
  DEFAULT_LAYERED_MEMORY_COMPILE_DEFAULTS,
  EpisodeId,
  FactId,
  MemoryEdgeId,
  MemoryError,
  MemoryService,
  ProcedureId,
  ResidentId,
  conflictPart,
  conflictingGroups,
  defaultScopeForResident,
  isCurrentAt,
  isTrustAtLeast,
  describeConflict,
  leastTrusted,
  resolveCompile,
  resolveLayeredMemoryCompileSpec,
  resolveRecallQuery,
  resolveScopeChain,
  type CompileOptions,
  type CompileQuery,
  type ConsolidationOptions,
  type ConsolidationReport,
  type ConsolidationWindow,
  type EngineBackupResult,
  type EngineBitemporalFactVersion,
  type EngineBitemporalHistoryResult,
  type EngineChronologicalChain,
  type EngineConflictItem,
  type EngineConflictResolutionRequest,
  type EngineDeletionClosureReceipt,
  type EngineDeletionRecord,
  type EngineDeletionClosureRequest,
  type EngineDoctorComponent,
  type EngineDoctorRemediationAction,
  type EngineDoctorReport,
  type EngineEvidenceCandidate,
  type EngineEvidenceSearchResult,
  type EngineExperimentalFlags,
  type EngineFactsAsOfResult,
  type EngineFlushSessionResult,
  type EngineLlmRoleOverrides,
  type EngineLocalModelStatus,
  type EngineLocalTierOption,
  type EngineMigrationStatus,
  type EnginePipelineTuning,
  type EnginePostgresTestResult,
  type EngineProceduralSkillItem,
  type EngineProceduralSkillReviewRequest,
  type EngineProceduralSkillReviewResult,
  type EngineRestoreResult,
  type EngineRetainReceipt,
  type EngineSettingsPatch,
  type EngineSourceCitation,
  type EngineSourceObservation,
  type EngineStatusSnapshot,
  type EngineTokenUsageStats,
  type LayeredMemoryCompileRequest,
  type MemoryActor,
  type MemoryBackfillOptions,
  type MemoryBackfillResult,
  type MemoryBundle,
  type MemoryClientAcl,
  type MemoryClientAclUpdate,
  type MemoryExtractionSource,
  type MemoryWorkSessionSource,
  type MemoryReaderReceipt,
  type MemorySourceEvidence,
  type MemoryEdge,
  type MemoryEdgeQuery,
  type MemoryEdgeWrite,
  type MemoryEntityAlias,
  type MemoryEntitySummary,
  type MemoryEntitySummaryPatch,
  type MemoryEntitySummaryQuery,
  type MemoryEpistemicStatus,
  type MemoryEpisode,
  type MemoryEpisodeItem,
  type MemoryEpisodeQuery,
  type MemoryExtraction,
  type MemoryExtractionEvidence,
  type MemoryExtractionReceipt,
  type MemoryFact,
  type MemoryFactHistory,
  type MemoryFactUpdate,
  type MemoryForgetFilter,
  type MemoryItem,
  type MemoryListQuery,
  type MemoryPage,
  type MemoryPageRequest,
  type MemoryProcedure,
  type MemoryProcedureValidationStatus,
  type MemoryReconciliationOutcome,
  type MemoryScope,
  type MemoryWrite,
  type OrsusMemoryEngineService,
  RECALL_SIZE_MAX_TOKENS,
  RECALL_SIZE_MIN_TOKENS,
  isValidRecallSize,
  recallTokenCeiling,
  type RecallSize,
  type ProcedureOutcome,
  type ProcedureQuery,
  type ProcedureWrite,
  type RecallQuery,
  type RecallSpec,
  type Trust,
} from '@moonweaveai/orsus-experimental-memory'
import {
  findDecidedClaim, LOST_TO_QUALIFIER, readOpenConflicts, renderOpenConflicts, type OpenConflict,
} from './conflicts.ts'
import {
  EMBEDDED_SCHEMA_VERSION,
  type DurableEmbeddedTombstone,
  EmbeddedMemoryError,
  EmbeddedMemoryStorage,
  type EmbeddedStorageThreadLimits,
  selectSufficientAssertionRefs,
  WorkerEmbeddedStorage,
  type FactControls,
  type FactControlSnapshot,
  type RestoreWithTombstoneReplayReport,
  type EmbeddedAngularSearchConfig, applicabilityQualifierNames,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  OrsusLocalModelManager,
  type BackgroundReindexContext,
  type BackgroundReindexHandler,
  type LocalDownloadProgress,
  type LocalManagerDoctorResult,
  type LocalModelManagerStatus,
} from '@moonweaveai/orsus-experimental-memory-models'
import {
  createPgMemoryEngine,
  MEMORY_PG_MIGRATIONS,
  resolveDenseSearchPolicy,
  type PgConnectionConfig,
  type PgDenseSearchConfig,
  type PgMemoryEngine,
} from '@moonweaveai/orsus-experimental-memory-pg'
import { SessionId } from '@moonweaveai/orsus-session'
import z from '@moonweaveai/schemastery'
import { createMemoryMathAdapter } from './adapters/math-adapter.ts'
import {
  createLocalModelManagerRetrievalPort,
  createOrsusCtxLlmAdapter,
  inspectOrsusLlmConfig,
} from './adapters/orsus-ctx-llm.ts'
import { PgStorageAdapter } from './adapters/pg-storage.ts'
import { MemoryClientPolicies } from './client-acl.ts'
import { resolvePipelineConfig } from './config.ts'
type PipelineConfig = ReturnType<typeof resolvePipelineConfig>
import { describeCuaProcedure, forgetCuaProcedure, listCuaProcedures, reviewCuaProcedure } from './cua-procedures.ts'
import { selectEmbeddingSpace } from './embedding-selection.ts'
import { SpaceEntityDirectory } from './entity-directory.ts'
import { MemoryPipelineError } from './errors.ts'
import { buildObservationRecord } from './observation.ts'
import { createModelGate } from './model-budget.ts'
import { MemoryPipeline } from './pipeline.ts'
import type { MemorySearchRequest, RecallCandidateFilter } from './recall.ts'
import { describeRetainProjection } from './retain-projection.ts'
import type { CompleteMemoryStoragePort, MemoryStoragePort } from './ports.ts'
import { proposeStructuredFacts, withoutDecision, workingStateReducer, type RestoreEvidence } from './retain.ts'
import { startRetainWorker } from './retain-worker.ts'
import { SessionFlushLifecycleController, type RetainFlushTimerHost } from './session-flush-lifecycle.ts'
import type {
  MentalModelRecord,
  ChronologicalUpdateChain,
  ContextPack,
  ChronologicalFactVersion,
  FactVersionRecord,
  IngestObservationRequest,
  MentalModelKind,
  ObservationRecord,
  PrincipalContext,
  ProceduralMemoryRecord,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  RetrievalCandidate,
  SourceRef,
} from './types.ts'
import { authorizeNamespace, codePointLength, compareStringsDeterministic, estimateTokensConservative, isFactBitemporallyVisible, normalizeUtcTimestamp, sha256Hex } from './utils.ts'
import { syncWorkspaceSources } from './workspace-sync.ts'

/**
 * Persist a backing raw observation directly in storage for an already-structured explicit write
 * (`remember`, `updateFact`, `commitExtraction`, `recordEpisode`, `resolveConflict`) without pushing
 * it into the conversational `RetainSessionBuffer` (prevents double-extracting already-structured facts
 * while preserving 100% `D_closure` deletion lineage).
 */
async function commitStructuredBackingObservation(
  pipeline: MemoryPipeline,
  principal: PrincipalContext,
  request: IngestObservationRequest,
  nativeSource?: { readonly expectedScopeEpoch: number; readonly recordedAt: string; readonly projectSources: boolean },
  deterministicUuid?: string,
): Promise<ObservationRecord> {
  const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
  const nowIso = new Date().toISOString()
  const observation = buildObservationRecord(request, scope, {
    uuid: deterministicUuid ?? randomUUID(),
    owner_id: principal.principal_id,
    received_at: nowIso,
    source_kind: request.source_kind ?? 'direct_statement',
    metadata: request.metadata ?? {},
  })
  const committed = await pipeline.storage.commitObservation({
    observation,
    source_span_max_codepoints: pipeline.config.retain.source_span_max_codepoints,
    reduce_working_state: workingStateReducer(pipeline.config.retain),
    enqueue_segmentation_job: nativeSource?.projectSources === true,
    ...(nativeSource?.projectSources === true ? { retain_projection: true } : {}),
    ...(nativeSource === undefined ? {} : {
      expected_scope_epoch: nativeSource.expectedScopeEpoch,
      native_source_recorded_at: nativeSource.recordedAt,
    }),
  })
  return committed.observation
}

/** Storage mode selectable in Orsus Memory Settings. */
export type OrsusMemoryStorageMode = 'embedded' | 'postgres'

/** Configuration options for mounting {@link applyMemoryPipelineBridge} directly with an existing pipeline. */
export interface MemoryPipelineCordisBridgeConfig {
  readonly pipeline: MemoryPipeline
  readonly tenantId?: string | undefined
  readonly storageMode?: OrsusMemoryStorageMode | undefined
  readonly embeddedPath?: string | undefined
  readonly postgresHostDisplay?: string | undefined
  /** Source of client permissions imported only for clients without a Host policy. */
  readonly legacyPolicyPath?: string | undefined
  readonly migration?: EngineMigrationStatus | undefined
  readonly localModelManager?: OrsusLocalModelManager | undefined
  /** Reads the active graph expansion setting. */
  readonly graphExpansionEnabled?: (() => boolean) | undefined
  /** Reads the chosen size of the recalled memory block. */
  readonly recallSize?: (() => RecallSize) | undefined
  /** Optional idle duration in milliseconds after `turn/end` before triggering automatic `flushSession` (0 disables idle flush). */
  readonly idleFlushMs?: number | undefined
  /** Optional wait budget in milliseconds for one lifecycle-triggered `flushSession` call. */
  readonly flushDeadlineMs?: number | undefined
  /** Optional timer host override for deterministic fake-clock tests. */
  readonly flushTimerHost?: RetainFlushTimerHost | undefined
  /** Optional notification invoked when work Session sources are adopted for Retain projection. */
  readonly onSessionSourcesAdopted?: ((sessionId: string, resident: ResidentId, scope: MemoryScope) => void) | undefined
  /** Optional teardown hook awaited AFTER `ctx.memory` and `ctx.memoryEngine` consumers have unwound. */
  readonly onDispose?: (() => Promise<void> | void) | undefined
}

/** One consolidated Mental Model reflection page exposed by `ctx.memoryEngine.listMentalModels` (v4). */
export interface EngineMentalModelItem {
  readonly modelId: string
  readonly modelKey: string
  readonly modelKind: MentalModelKind
  readonly title: string
  readonly content: string
  readonly scope: MemoryScope
  readonly sourceFactIds: readonly string[]
  readonly sourceObservationIds: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly updatedAt: string
  /** Number of clustered MemCells assimilated into a vector-clustered `topic` MemScene. */
  readonly clusterCount?: number | undefined
}

/** Result returned by `ctx.memoryEngine.triggerReflect` (v3). */
export interface EngineReflectResult {
  readonly scope: MemoryScope
  readonly updatedModels: readonly EngineMentalModelItem[]
  readonly skippedReason?: string | undefined
}

export type { EngineFlushSessionResult, EngineRetainReceipt } from '@moonweaveai/orsus-experimental-memory'

/** Serializable Cordis configuration fields validated by {@link Config}. */
export interface OrsusMemoryEngineSchemaConfig {
  /** Storage backend (`'embedded'` zero-Docker default via `node:sqlite`, or `'postgres'` for advanced/team PG17). */
  readonly storageMode?: OrsusMemoryStorageMode
  /** Backend chosen in Memory Settings; `'configured'` follows `storageMode`. A PostgreSQL address lives in the credential store. */
  readonly storageChoice?: Volatile<'configured' | OrsusMemoryStorageMode>
  /** Custom file path for the embedded SQLite database (defaults to `<ORSUS_HOME>/memory/agent-memory.sqlite`). */
  readonly path?: string
  /** Optional SQLite angular index search effort. */
  readonly angularSearch?: Readonly<Partial<Record<keyof EmbeddedAngularSearchConfig, number>>>
  /** Explicit legacy path. Defaults to `memory/memory.sqlite`, then `memory.sqlite` under the same Orsus home. */
  readonly legacySqlitePath?: string
  /** Connection URL required for the built-in PostgreSQL storage backend. */
  readonly postgresUrl?: string
  /** Indexed PostgreSQL candidate search and reranking limits. */
  readonly postgresDenseSearch?: Readonly<Partial<Record<keyof PgDenseSearchConfig, number>>>
  /** Tenant identifier (defaults to `'default'`). */
  readonly tenantId?: string
  /** Optional per-role `provider/model` overrides chosen strictly from Orsus's configured LLM catalog. */
  readonly llmRoleOverrides?: Volatile<Readonly<Partial<Record<keyof EngineLlmRoleOverrides, string>>>>
  /** Model requests memory may make per hour, as chosen in Memory settings; zero removes the limit. */
  readonly modelCallsPerHour?: Volatile<number | undefined>
  /** Size of the recalled memory block, as chosen in Memory settings. */
  readonly recallSize?: Volatile<RecallSize | undefined>
  /** Optional validated pipeline tuning overrides persisted by Memory settings. */
  readonly pipelineTuning?: Volatile<{
    /** Idle time in milliseconds after a turn before memory is saved by itself; 0 turns this off. */
    readonly idleFlushMs?: number
    /** Tokens of unprocessed facts that start a consolidation. */
    readonly consolidateTriggerTokens?: number
    /** Largest size in tokens of the memory block added to a request. */
    readonly maxContextTokens?: number
    /** Number of recalled entries the reranker compares. */
    readonly rerankCandidates?: number
    /** Number of follow-up searches when the first recall leaves a gap. */
    readonly maxGapRounds?: number
    /** Time limit in milliseconds for one model request of the pipeline. */
    readonly llmDeadlineMs?: number
    /** Time limit in milliseconds for one reranking. */
    readonly rerankDeadlineMs?: number
    /** Largest number of PostgreSQL connections memory keeps open. */
    readonly pgMaxConnections?: number
    /** Download address used instead of the default source of local models. */
    readonly localModelMirror?: string
    /** Folder that holds the downloaded local models. */
    readonly localModelDir?: string
  }>
  /** Optional local model storage directory for compact Tier 1 GGUF assets. */
  readonly localModelDir?: string
  /** Operational limits and model settings resolved by the pipeline configuration. */
  readonly pipeline?: Readonly<Record<string, unknown>>
  /** Idle delay in ms after `turn/end` before automatic `flushSession` (overrides `pipeline.retain.idle_flush_ms`; 0 disables). */
  readonly idleFlushMs?: number
  /** Wait budget in ms for one lifecycle-triggered `flushSession` call (overrides `pipeline.retain.flush_deadline_ms`). */
  readonly flushDeadlineMs?: number
  /** Optional inspection feature flags (graph & bitemporal inspection). */
  readonly experimental?: {
    /** Enable graph personalized PageRank inspection features. */
    readonly graphPprEnabled?: boolean
    /** Enable bitemporal history view inspection features. */
    readonly bitemporalViewEnabled?: boolean
  }
}

/** Plugin configuration for the zero-Docker Release-ready {@link OrsusMemoryEnginePlugin}. */
export interface OrsusMemoryEnginePluginConfig extends OrsusMemoryEngineSchemaConfig {
  /** Optional storage factory override (primarily for tests or custom embedded engines). */
  readonly storageFactory?: ((input: {
    readonly storageMode: OrsusMemoryStorageMode
    readonly embeddedPath: string
    readonly legacySqlitePath: string | undefined
    readonly postgresUrl: string | undefined
  }) => Promise<{
    readonly storage: CompleteMemoryStoragePort
    readonly migration?: EngineMigrationStatus | undefined
    readonly close: () => Promise<void>
  }>) | undefined
  /** Optional timer host override for deterministic fake-clock tests. */
  readonly flushTimerHost?: RetainFlushTimerHost | undefined
}

/** Profile fields before validation, where the storage choice is a plain value. */
type OrsusMemoryEngineInput = Omit<OrsusMemoryEngineSchemaConfig, 'storageChoice' | 'modelCallsPerHour' | 'recallSize' | 'pipelineTuning'> & {
  readonly storageChoice?: 'configured' | OrsusMemoryStorageMode
  readonly modelCallsPerHour?: number
  readonly recallSize?: RecallSize
  readonly pipelineTuning?: {
    readonly idleFlushMs?: number
    readonly consolidateTriggerTokens?: number
    readonly maxContextTokens?: number
    readonly rerankCandidates?: number
    readonly maxGapRounds?: number
    readonly llmDeadlineMs?: number
    readonly rerankDeadlineMs?: number
    readonly pgMaxConnections?: number
    readonly localModelMirror?: string
    readonly localModelDir?: string
  }
}

/** Schemastery schema for {@link OrsusMemoryEnginePlugin} validated by Cordis at load time. */
export const Config: z<OrsusMemoryEngineInput, OrsusMemoryEngineSchemaConfig> = z.object({
  storageMode: z.union(['embedded', 'postgres'] as const).default('embedded'),
  storageChoice: z.union(['configured', 'embedded', 'postgres'] as const).default('configured').volatile(),
  path: z.string(),
  angularSearch: z.object({
    probesPerSide: z.number().min(1).max(128).step(1),
    candidateLimit: z.number().min(1).max(4096).step(1),
  }),
  legacySqlitePath: z.string(),
  postgresUrl: z.string(),
  postgresDenseSearch: z.object({
    efSearch: z.number().min(1).max(1000).step(1),
    maxScanTuples: z.number().min(1).max(1_000_000).step(1),
    maxCandidates: z.number().min(1).max(4096).step(1),
    candidateMultiplier: z.number().min(1).max(32).step(1),
    maxTopK: z.number().min(1).max(4096).step(1),
  }),
  tenantId: z.string().default('default'),
  llmRoleOverrides: z.object({
    router: z.string(),
    writer: z.string(),
    resolver: z.string(),
    judge: z.string(),
    answer: z.string(),
  }).default({}).volatile(),
  modelCallsPerHour: z.number().min(0).step(1).volatile(),
  recallSize: z.union([
    'auto', 'small', 'medium', 'large',
    z.number().min(RECALL_SIZE_MIN_TOKENS).max(RECALL_SIZE_MAX_TOKENS).step(1),
  ] as const).volatile(),
  pipelineTuning: z.object({
    idleFlushMs: z.number().min(0).step(1),
    consolidateTriggerTokens: z.number().min(1).step(1),
    maxContextTokens: z.number().min(128).step(1),
    rerankCandidates: z.number().min(1).step(1),
    maxGapRounds: z.number().min(0).step(1),
    llmDeadlineMs: z.number().min(100).step(1),
    rerankDeadlineMs: z.number().min(100).step(1),
    pgMaxConnections: z.number().min(1).max(128).step(1),
    localModelMirror: z.string(),
    localModelDir: z.string(),
  }).default({}).volatile(),
  localModelDir: z.string(),
  pipeline: z.dict(z.any<unknown>()),
  idleFlushMs: z.number().min(0).step(1),
  flushDeadlineMs: z.number().min(100).step(1),
  experimental: z.object({
    graphPprEnabled: z.boolean(),
    bitemporalViewEnabled: z.boolean(),
  }),
})

/** Cordis plugin name for {@link OrsusMemoryEnginePlugin}. */
export const name = 'memory-pipeline'

/** Zero required Cordis service dependencies so offline/unconfigured Orsus installs boot cleanly without APIs. */
export const inject: string[] = []

/**
 * Map an Orsus {@link MemoryScope} onto one of the 6 canonical pipeline namespaces.
 * @param scope - Orsus 5-layer memory scope.
 * @returns qualified pipeline namespace.
 */
export function orsusScopeToNamespace(scope: MemoryScope): QualifiedNamespace {
  switch (scope.layer) {
    case 'session':
      return `session:${scope.id}`
    case 'agent':
      return `agent_private:${scope.id}`
    case 'project':
      return `project:${scope.id}`
    case 'space':
      return `team:${scope.id}`
    case 'global':
      return `user:${scope.id}`
  }
}

/**
 * Convert a pipeline {@link QualifiedNamespace} back into an Orsus {@link MemoryScope}.
 * @param namespace - qualified pipeline namespace string.
 * @returns equivalent Orsus {@link MemoryScope}.
 */
export function namespaceToOrsusScope(namespace: QualifiedNamespace): MemoryScope {
  const idx = namespace.indexOf(':')
  const kind = idx >= 0 ? namespace.slice(0, idx) : 'project'
  const id = idx >= 0 ? namespace.slice(idx + 1) : namespace
  switch (kind) {
    case 'session':
      return { layer: 'session', id }
    case 'agent_private':
      return { layer: 'agent', id }
    case 'team':
      return { layer: 'space', id }
    case 'user':
      return { layer: 'global', id }
    default:
      return { layer: 'project', id }
  }
}

function mapTrustToEpistemicKind(trust: Trust): FactVersionRecord['epistemic_kind'] {
  if (trust === 'verified') return 'observed_fact'
  if (trust === 'internal') return 'reported_fact'
  return 'inference'
}

function mapEpistemicStatus(status: FactVersionRecord['epistemic_status']): MemoryEpistemicStatus {
  return status
}

function resolveFactTrust(
  record: {
    readonly epistemic_kind: FactVersionRecord['epistemic_kind']
    readonly qualifiers?: FactVersionRecord['qualifiers'] | undefined
  },
): Trust {
  const trustRaw = record.qualifiers?.['trust']
  if (trustRaw === 'verified' || trustRaw === 'internal' || trustRaw === 'untrusted') return trustRaw
  if (record.epistemic_kind === 'observed_fact' || record.epistemic_kind === 'declared_policy') return 'verified'
  return record.epistemic_kind === 'reported_fact' ? 'internal' : 'untrusted'
}

function mapFactRecordToOrsus(
  record: FactVersionRecord,
  controls?: FactControls,
): MemoryFact {
  const trust = resolveFactTrust(record)

  const sessionRaw = typeof record.qualifiers['source_session'] === 'string'
    ? record.qualifiers['source_session']
    : (record.source_refs[0]?.observation_id ?? 'pipeline')
  const seqRaw = typeof record.qualifiers['source_seq'] === 'number' ? record.qualifiers['source_seq'] : 0
  const entitiesRaw = Array.isArray(record.qualifiers['entities'])
    ? record.qualifiers['entities'].filter((e): e is string => typeof e === 'string')
    : [record.subject_id]
  const kindRaw = record.qualifiers['memory_kind'] ?? record.memory_kind
  const kind: MemoryFact['kind'] =
    kindRaw === 'preference' || kindRaw === 'episode' || kindRaw === 'procedure' ? kindRaw : 'fact'
  const tagsRaw = Array.isArray(record.qualifiers['tags'])
    ? record.qualifiers['tags'].filter((t): t is string => typeof t === 'string')
    : undefined
  const rawMetadata = record.qualifiers['metadata']
  const metadata = isPlainObject(rawMetadata)
    ? Object.fromEntries(Object.entries(rawMetadata).filter((pair): pair is [string, string | boolean | number] =>
      typeof pair[1] === 'string' || typeof pair[1] === 'boolean' || typeof pair[1] === 'number'))
    : undefined
  const pinned = controls?.pinned ?? record.mandatory_constraint
  const paused = controls?.paused === true
  const archivedAt = record.qualifiers['legacy_archived_at']
  const accessCount = record.qualifiers['legacy_access_count']

  return {
    id: FactId(record.fact_id),
    statement: record.statement,
    entities: entitiesRaw,
    entity: record.subject_id,
    ...(record.cardinality === 'single' ? { predicate: record.predicate } : {}),
    scope: namespaceToOrsusScope(record.namespace),
    kind,
    pinned,
    paused,
    validFrom: new Date(record.valid_from),
    ...(record.valid_to === null ? {} : { validTo: new Date(record.valid_to), invalidAt: new Date(record.valid_to) }),
    recordedFrom: new Date(record.recorded_from),
    ...(record.recorded_to === null ? {} : { recordedTo: new Date(record.recorded_to) }),
    epistemicStatus: mapEpistemicStatus(record.epistemic_status),
    revision: record.revision,
    ...(record.retention_status === 'archived'
      ? { archivedAt: new Date(typeof archivedAt === 'string' ? archivedAt : record.recorded_from) }
      : {}),
    ...(typeof accessCount === 'number' ? { accessCount } : {}),
    ...(record.supersedes_fact_id === null ? {} : { supersedesFactId: FactId(record.supersedes_fact_id) }),
    ...(tagsRaw === undefined || tagsRaw.length === 0 ? {} : { tags: tagsRaw }),
    ...(metadata === undefined ? {} : { metadata }),
    source: { session: SessionId(sessionRaw), seq: seqRaw },
    trust,
  }
}

interface StudioCitationSource {
  readonly observation: ObservationRecord
  readonly content: string
  codePoints?: readonly string[]
}

type StudioCitationSources = ReadonlyMap<string, StudioCitationSource>

function inspectionInstant(value: string, field: 'validAt' | 'recordedAt'): string {
  try {
    const result = normalizeUtcTimestamp(value).utc_iso
    if (result !== null) return result
  } catch (error) {
    if (!(error instanceof MemoryPipelineError) || error.code !== 'VALIDATION_FAILED') throw error
  }
  throw new MemoryError(`Memory history requires an ISO timestamp for ${field}.`, 'MEMORY_INVALID_REQUEST')
}

function visibleInspectionFact(fact: FactVersionRecord, recordedAt: string, validAt: string | undefined): boolean {
  return fact.retention_status !== 'purged' && fact.retention_status !== 'tombstoned'
    && (validAt === undefined || fact.epistemic_status !== 'invalidated')
    && isFactBitemporallyVisible(
      fact, validAt === undefined ? { relation: 'any' } : { relation: 'at', at_utc: validAt }, recordedAt,
    )
}

function indexStudioCitationSources(
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  observations: readonly ObservationRecord[],
  recordedAt?: string,
  digestOf: NonNullable<MemoryStoragePort['observationContentDigest']> = sha256Hex,
): StudioCitationSources {
  const allowed = new Set(namespaces)
  const cutoff = recordedAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(recordedAt)
  const sources = new Map<string, StudioCitationSource>()
  for (const observation of observations) {
    const content = observation.content
    const receivedAt = Date.parse(observation.received_at)
    if (observation.tenant_id !== tenantId || !allowed.has(observation.namespace) || content === null
      || !Number.isFinite(receivedAt) || !(receivedAt <= cutoff)
      || (observation.schema_version === 'observation.v2' ? sha256Hex(content) : digestOf(content, observation.object_uri))
        !== observation.content_sha256) continue
    sources.set(observation.observation_id, { observation, content })
  }
  return sources
}

async function readStudioCitationSources(
  storage: MemoryStoragePort,
  tenantId: string,
  namespaces: readonly QualifiedNamespace[],
  items: readonly { readonly source_refs: readonly SourceRef[] }[],
  recordedAt?: string,
): Promise<StudioCitationSources> {
  const ids = [...new Set(items.flatMap(item => item.source_refs.map(ref => ref.observation_id)))]
  const observations = ids.length === 0 ? [] : await storage.getObservationsByIds(tenantId, ids, namespaces)
  return indexStudioCitationSources(tenantId, namespaces, observations, recordedAt, storage.observationContentDigest)
}

function studioSourceCitations(refs: readonly SourceRef[], sources: StudioCitationSources): EngineSourceCitation[] {
  return refs.flatMap((ref, index) => {
    const source = sources.get(ref.observation_id)
    if (source === undefined || ref.source_content_hash !== source.observation.content_sha256
      || !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end)
      || ref.start < 0 || ref.end <= ref.start) return []
    const codePoints = source.codePoints ??= Array.from(source.content)
    if (ref.end > codePoints.length) return []
    return [{
      ref: `O:${ref.observation_id}#${String(index + 1)}`,
      observationId: ref.observation_id,
      excerpt: codePoints.slice(ref.start, ref.end).join(''),
      sourceId: source.observation.original_source_id,
      recordedAt: source.observation.received_at,
    }]
  })
}

function citedStudioObservations(
  sources: StudioCitationSources, citedIds: ReadonlySet<string>,
): EngineSourceObservation[] {
  const result: EngineSourceObservation[] = []
  for (const { observation, content } of sources.values()) {
    if (!citedIds.has(observation.observation_id)) continue
    result.push({
      observationId: observation.observation_id,
      sessionId: observation.session_id,
      speakerRole: observation.speaker_role,
      content,
      eventTime: observation.event_time,
      receivedAt: observation.received_at,
    })
  }
  return result
}

/** Stop at missing or withdrawn versions even when other links in the same chain remain visible. */
function visibleFactLineage(rootId: FactId, rows: readonly FactVersionRecord[]): FactVersionRecord[] {
  const root = rows.find(row => row.fact_id === rootId)
  if (root === undefined) return []
  const scoped = rows.filter(row => row.namespace === root.namespace)
  const byId = new Map(scoped.map(row => [row.fact_id, row]))
  const children = Map.groupBy(scoped, row => row.supersedes_fact_id)
  const selected = new Set([root.fact_id])
  const chain = [root]
  for (const row of chain) {
    for (const next of children.get(row.fact_id) ?? []) {
      if (selected.has(next.fact_id)) continue
      selected.add(next.fact_id)
      chain.push(next)
    }
  }
  chain.reverse()
  let parent = root.supersedes_fact_id
  while (parent !== null && !selected.has(parent)) {
    const prior = byId.get(parent)
    if (prior === undefined) break
    chain.push(prior)
    selected.add(parent)
    parent = prior.supersedes_fact_id
  }
  return chain.map(row => row.supersedes_fact_id === null || selected.has(row.supersedes_fact_id)
    ? row : { ...row, supersedes_fact_id: null })
}

function mapFactToBitemporalVersion(
  record: ChronologicalFactVersion, sources: StudioCitationSources, controls?: FactControls,
): EngineBitemporalFactVersion {
  return {
    factId: record.fact_id,
    revision: record.revision,
    statement: record.statement,
    subjectId: record.subject_id,
    predicate: record.predicate,
    scope: namespaceToOrsusScope(record.namespace),
    epistemicKind: record.epistemic_kind,
    epistemicStatus: mapEpistemicStatus(record.epistemic_status),
    retentionStatus: record.retention_status,
    validFrom: record.valid_from,
    validTo: record.valid_to,
    recordedFrom: record.recorded_from,
    recordedTo: record.recorded_to,
    supersedesFactId: record.supersedes_fact_id,
    mandatoryConstraint: record.mandatory_constraint,
    pinned: controls?.pinned ?? record.mandatory_constraint,
    paused: controls?.paused === true,
    trust: resolveFactTrust(record),
    sourceCitations: studioSourceCitations(record.source_refs, sources),
  }
}

function mapProcedureRecordToEngineItem(proc: ProceduralMemoryRecord): EngineProceduralSkillItem {
  const status: MemoryProcedureValidationStatus = proc.validation_status
  return {
    procedureId: proc.procedure_id,
    revision: proc.revision,
    goalType: proc.goal_type,
    scope: namespaceToOrsusScope(proc.namespace),
    preconditions: proc.preconditions,
    steps: proc.steps,
    postconditions: proc.postconditions,
    failureSignals: proc.failure_signals,
    recovery: proc.recovery,
    environmentFingerprint: proc.environment_fingerprint,
    validationStatus: status,
    validatedByPrincipalId: proc.validated_by_principal_id,
    supportRunsCount: proc.support_runs.length,
    counterexamplesCount: proc.counterexamples.length,
    sourceCitations: [],
    createdAt: proc.created_at,
    updatedAt: proc.updated_at,
  }
}

function sanitizePostgresDisplay(connectionString: string | undefined): string | undefined {
  if (connectionString === undefined || connectionString.trim().length === 0) return undefined
  try {
    const parsed = new URL(connectionString)
    const db = parsed.pathname.replace(/^\//u, '') || 'agent_memory'
    return `${parsed.hostname}:${parsed.port || '5432'}/${db}`
  } catch {
    return 'configured-postgres'
  }
}

function parsePgConnectionConfig(connectionString: string | undefined): PgConnectionConfig {
  if (connectionString === undefined || connectionString.trim().length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Configure postgresUrl before selecting PostgreSQL memory storage.',
    })
  }
  try {
    const parsed = new URL(connectionString)
    if (parsed.hostname.length > 0 && (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:')) {
      const user = decodeURIComponent(parsed.username || 'memory_app')
      const password = decodeURIComponent(parsed.password || '')
      const sslMode = parsed.searchParams.get('sslmode')
      const poolSize = parsed.searchParams.get('pool_max')
      if (parsed.searchParams.getAll('sslmode').length > 1
        || (sslMode !== null && sslMode !== 'disable' && sslMode !== 'prefer' && sslMode !== 'require' && sslMode !== 'verify-full')) {
        throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Choose one supported PostgreSQL TLS mode.' })
      }
      if (parsed.searchParams.getAll('pool_max').length > 1
        || (poolSize !== null && (!/^[1-9]\d*$/u.test(poolSize) || Number(poolSize) > 128))) {
        throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'PostgreSQL pool_max must be an integer from 1 to 128.' })
      }
      return {
        host: parsed.hostname.replace(/^\[|\]$/gu, ''),
        port: parsed.port ? Number(parsed.port) : 5432,
        database: decodeURIComponent(parsed.pathname.replace(/^\//u, '')) || 'agent_memory',
        appUser: user,
        appPassword: password,
        ...(sslMode === null ? {} : { sslMode }),
        ...(poolSize === null ? {} : { maxPoolSize: Number(poolSize) }),
      }
    }
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof URIError)) throw error
    // URL errors may contain the connection string. Report a credential-free validation error below.
  }
  throw new MemoryPipelineError({
    code: 'VALIDATION_FAILED',
    message: 'postgresUrl must be a valid PostgreSQL connection URL with a host.',
  })
}

async function requireReadyPostgres(engine: PgMemoryEngine): Promise<string> {
  const status = await engine.healthReady()
  const applied = new Set(status.schemaMigrations)
  const missingVersions = MEMORY_PG_MIGRATIONS.flatMap(migration => applied.has(migration.version) ? [] : [migration.version])
  if (!status.ready || missingVersions.length > 0) {
    const unmet = [
      ...status.missingRequirements,
      ...(missingVersions.length === 0 ? [] : [`required migrations: ${missingVersions.join(', ')}`]),
    ].join('; ')
    throw new MemoryPipelineError({
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'PostgreSQL memory storage is not ready. Use a non-superuser application role without BYPASSRLS '
        + `and apply pending migrations separately (${unmet}).`,
    })
  }
  return status.serverVersion
}

function defaultOrsusMemoryHome(): string {
  const envHome = process.env['ORSUS_HOME'] ?? process.env['DSH_HOME']
  return envHome !== undefined && envHome.trim().length > 0
    ? resolve(envHome.trim())
    : join(homedir(), '.orsus')
}

function defaultLegacySqlitePath(embeddedPath: string): string | undefined {
  const directory = dirname(resolve(embeddedPath))
  // A profile can choose a different home from the process environment. Do not merge data across homes.
  if (basename(directory) !== 'memory' || basename(embeddedPath) !== 'agent-memory.sqlite') return undefined
  const standard = join(directory, 'memory.sqlite')
  if (existsSync(standard)) return standard
  const historical = join(dirname(directory), 'memory.sqlite')
  return existsSync(historical) ? historical : standard
}

type MigrationOutcome = EngineMigrationStatus | { readonly issue: 'invalid_database' | 'import_failed' }

interface StoredProcedureMeta {
  readonly id: ProcedureId
  readonly resident: ResidentId
  readonly scope: MemoryScope
  readonly name: string
  readonly skill: string
  readonly description: string
  readonly source: MemoryFact['source']
  readonly trust: Trust
  successes: number
  failures: number
  lastOutcomeAt?: Date | undefined
  readonly recordedAt: Date
}

interface StoredExtractionReceipt {
  readonly id: string
  readonly resident: string
  readonly digest: string
  readonly digestVersion?: 1 | 2 | undefined
  readonly session: string
  readonly fromSeq: number
  readonly toSeq: number
  readonly summary?: string | undefined
  readonly commitmentsJson?: string | undefined
  readonly factIds: readonly string[]
  readonly observationIds?: readonly string[] | undefined
  readonly episodeId?: string | undefined
}

function encodeCanonicalCommitments(commitments: MemoryExtraction['episode']['commitments']): string {
  return JSON.stringify(
    commitments.map(c => ({
      to: c.to,
      what: c.what,
      due: c.due === undefined ? null : c.due.toISOString(),
    })),
  )
}

function canonicalizeDigestValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(canonicalizeDigestValue)
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizeDigestValue(value[key])
    }
    return sorted
  }
  return value
}

/** Source of observations that hold the turns of a conversation. */
const CONVERSATION_SOURCE_ID = 'orsus-session'

const EXTRACTION_DIGEST_VERSION = 2

function buildCanonicalExtractionPayload(extraction: MemoryExtraction, includeV2Fields: boolean): Record<string, unknown> {
  return {
    id: String(extraction.id),
    episode: {
      resident: String(extraction.episode.resident),
      scope: extraction.episode.scope ?? null,
      session: String(extraction.episode.session),
      fromSeq: extraction.episode.fromSeq,
      toSeq: extraction.episode.toSeq,
      summary: extraction.episode.summary,
      trust: extraction.episode.trust ?? 'internal',
      commitments: extraction.episode.commitments.map(c => ({
        to: c.to,
        what: c.what,
        due: c.due === undefined ? null : c.due.toISOString(),
      })),
    },
    facts: extraction.facts.map(f => ({
      scope: f.scope ?? null,
      kind: f.kind ?? 'fact',
      pinned: f.pinned ?? false,
      statement: f.statement,
      entities: [...f.entities],
      entity: f.entity ?? null,
      predicate: f.predicate ?? null,
      validFrom: f.validFrom.toISOString(),
      trust: f.trust,
      ...(includeV2Fields ? { clientId: f.clientId ?? null } : {}),
      tags: f.tags === undefined ? null : [...f.tags],
      ...(includeV2Fields ? { metadata: f.metadata === undefined ? null : canonicalizeDigestValue(f.metadata) } : {}),
    })),
    ...(includeV2Fields ? {
      updates: extraction.facts.map(fact => ({
        supersedes: fact.supersedes, retract: fact.retract, relations: fact.relations,
      })),
    } : {}),
  }
}

function computeExtractionDigestV1(extraction: MemoryExtraction): string {
  const canonical = buildCanonicalExtractionPayload(extraction, false)
  if (extraction.evidence === undefined) return sha256Hex(JSON.stringify(canonical))
  return sha256Hex(JSON.stringify({
    ...canonical,
    evidence: {
      sources: extraction.evidence.sources.map(({ seq, speaker, role, at, text }) => ({
        seq, speaker, role, at: at.toISOString(), text,
      })),
      factSourceSeqs: extraction.evidence.factSourceSeqs,
    },
    updates: extraction.facts.map(fact => ({
      supersedes: fact.supersedes, retract: fact.retract, relations: fact.relations,
    })),
  }))
}

function computeExtractionDigest(extraction: MemoryExtraction): string {
  const canonical = buildCanonicalExtractionPayload(extraction, true)
  if (extraction.evidence === undefined) return sha256Hex(JSON.stringify(canonical))
  return sha256Hex(JSON.stringify({
    ...canonical,
    evidence: {
      sources: extraction.evidence.sources.map(({ seq, speaker, speakerIdentityKind, role, at, text }) => ({
        seq, speaker, speakerIdentityKind: speakerIdentityKind ?? null, role, at: at.toISOString(), text,
      })),
      factSourceSeqs: extraction.evidence.factSourceSeqs,
    },
  }))
}

function matchesStoredExtractionDigest(stored: StoredExtractionReceipt, extraction: MemoryExtraction): boolean {
  const expected = stored.digestVersion === EXTRACTION_DIGEST_VERSION
    ? computeExtractionDigest(extraction)
    : computeExtractionDigestV1(extraction)
  return stored.digest === expected
}

const DEFAULT_BRIDGE_TENANT_ID = 'default'
const DEFAULT_FACTS_AS_OF_LIMIT = 100
const DEFAULT_RECOMMENDED_DISK_MB = 1200
const DEFAULT_RECOMMENDED_RAM_MB = 1536

const INTERNAL_PIPELINE_ID_PREFIXES = ['fact_', 'ep_', 'obs_', 'psg_', 'trj_', 'proc_'] as const

function isInternalPipelineObjectId(id: string): boolean {
  for (const prefix of INTERNAL_PIPELINE_ID_PREFIXES) {
    if (id.startsWith(prefix) && id.length > prefix.length) {
      return /^[a-zA-Z0-9_-]+$/u.test(id.slice(prefix.length))
    }
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toEngineMentalModel(mm: MentalModelRecord): EngineMentalModelItem {
  return {
    modelId: mm.model_id,
    modelKey: mm.model_key,
    modelKind: mm.model_kind,
    title: mm.title,
    content: mm.content,
    scope: namespaceToOrsusScope(mm.namespace),
    sourceFactIds: mm.source_fact_ids,
    sourceObservationIds: mm.source_observation_ids,
    version: mm.version,
    dirty: mm.dirty,
    updatedAt: mm.updated_at,
    ...(mm.cluster_count === undefined ? {} : { clusterCount: mm.cluster_count }),
  }
}

/** Doctor and flush-outcome hooks that read the lifecycle controller created after the engine service. */
function retainFlushHooks(lifecycle: () => SessionFlushLifecycleController) {
  return {
    getRetainFlushHealth: (): EngineDoctorComponent => lifecycle().getHealthComponent(),
    getLastRetainSuccessAt: () => lifecycle().getLastSuccessAt(),
    recordManualFlushOutcome: (scope: MemoryScope, sessionId: string, result: EngineFlushSessionResult) => {
      lifecycle().recordManualFlushOutcome(scope, sessionId, result)
    },
  }
}

/** Flush controller callbacks that are the same for every storage composition. */
function flushTargetHooks(ctx: Context, engineService: OrsusMemoryEngineServiceImpl) {
  return {
    executeFlush: (resident: ResidentId, sessionId: string, scope: MemoryScope) =>
      engineService.flushSession(resident, sessionId, scope),
    namespaceToScope: namespaceToOrsusScope,
    reportWarning: (message: string, details: unknown) => {
      ctx.logger.warn(message, details)
    },
  }
}

/** Publish `ctx.memoryEngine` and `ctx.memoryExtractionEvidence` and yield their disposers. */
function* provideEngineServices(
  ctx: Context, engineService: OrsusMemoryEngineServiceImpl, memoryService: MemoryPipelineServiceAdapter,
) {
  yield ctx.provide('memoryEngine', engineService)
  yield ctx.provide('memoryExtractionEvidence', {
    verifyCommittedExtraction: (expected: Parameters<MemoryExtractionEvidence['verifyCommittedExtraction']>[0]) =>
      memoryService.verifyCommittedExtraction(expected),
  })
}

function splitTargetNamespaces(
  namespaces: readonly QualifiedNamespace[],
  fallbackScope: MemoryScope,
): { readonly primary: QualifiedNamespace; readonly additional: readonly QualifiedNamespace[] } {
  const [first, ...rest] = namespaces
  if (first === undefined) {
    return { primary: orsusScopeToNamespace(fallbackScope), additional: [] }
  }
  return { primary: first, additional: rest }
}

function parseStoredExtractionReceipt(raw: unknown): StoredExtractionReceipt | null {
  if (!isPlainObject(raw)) return null
  const observationIds = raw['observationIds']
  const episodeId = raw['episodeId']
  const hasOriginalSources = typeof episodeId === 'string'
    && Array.isArray(observationIds) && observationIds.length > 0
    && observationIds.every((id): id is string => typeof id === 'string')
  if (
    typeof raw['id'] !== 'string'
    || typeof raw['resident'] !== 'string'
    || typeof raw['digest'] !== 'string'
    || typeof raw['session'] !== 'string'
    || typeof raw['fromSeq'] !== 'number'
    || typeof raw['toSeq'] !== 'number'
    || (!hasOriginalSources && (typeof raw['summary'] !== 'string' || typeof raw['commitmentsJson'] !== 'string'))
    || !Array.isArray(raw['factIds'])
    || !raw['factIds'].every(item => typeof item === 'string')
  ) {
    return null
  }
  return {
    id: raw['id'],
    resident: raw['resident'],
    digest: raw['digest'],
    digestVersion: raw['digestVersion'] === EXTRACTION_DIGEST_VERSION ? EXTRACTION_DIGEST_VERSION : 1,
    session: raw['session'],
    fromSeq: raw['fromSeq'],
    toSeq: raw['toSeq'],
    summary: typeof raw['summary'] === 'string' ? raw['summary'] : undefined,
    commitmentsJson: typeof raw['commitmentsJson'] === 'string' ? raw['commitmentsJson'] : undefined,
    factIds: raw['factIds'],
    ...(hasOriginalSources ? { observationIds, episodeId } : {}),
  }
}

function defaultContextBudget(pipeline: MemoryPipeline): number {
  return pipeline.config.recall.max_context_tokens
}

function readProductFactControls(
  pipeline: MemoryPipeline, tenantId: string, namespaces: readonly QualifiedNamespace[], factIds: readonly string[] = [],
): Promise<FactControlSnapshot> {
  return pipeline.storage.readFactControls({
    tenant_id: tenantId,
    namespaces,
    fact_ids: [...new Set(factIds)],
    observation_ids: [],
  })
}

async function readFencedProductFactControls(
  pipeline: MemoryPipeline, tenantId: string, namespaces: readonly QualifiedNamespace[],
  before: FactControlSnapshot, factIds: readonly string[],
): Promise<ReadonlyMap<string, FactControls>> {
  const after = await readProductFactControls(pipeline, tenantId, namespaces, factIds)
  if (before.revision !== after.revision || before.scope_revision !== after.scope_revision) {
    throw new MemoryError('Memory fact controls changed. Retry the read.', 'MEMORY_INVALID_REQUEST')
  }
  return new Map(after.facts.map(fact => [fact.fact_id, fact]))
}

function residentControlNamespaces(resident: ResidentId): readonly QualifiedNamespace[] {
  const home = orsusScopeToNamespace(defaultScopeForResident(resident))
  const [layer, ...parts] = resident.split(':')
  const id = parts.join(':')
  if (id.length === 0) return [home]
  switch (layer) {
    case 'session':
    case 'space':
    case 'project':
    case 'global':
      return [home, orsusScopeToNamespace({ layer, id })]
    default:
      return [home]
  }
}

async function readActionTargets(
  pipeline: MemoryPipeline, tenantId: string, namespaces: readonly QualifiedNamespace[],
  first: FactId, others: readonly FactId[] = [],
): Promise<readonly [FactVersionRecord, ...FactVersionRecord[]]> {
  const rows = await pipeline.storage.getFactsByIds(tenantId, namespaces, [first, ...others], { activeOnly: true })
  const byId = new Map(rows.map(row => [row.fact_id, row]))
  const requireFact = (fact: FactId) => {
    const row = byId.get(fact)
    if (row === undefined) throw new MemoryError('The fact is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
    return row
  }
  return [requireFact(first), ...others.map(requireFact)]
}

function factAction(
  target: FactVersionRecord, kind: 'invalidate' | 'update', validFrom: Date, reason: string,
): ProposedKnowledgeAction {
  if (!Number.isFinite(validFrom.getTime()) || validFrom.getTime() < Date.parse(target.valid_from)) {
    throw new MemoryError('The change precedes the fact.', 'MEMORY_INVALID_INTERVAL', { fact: FactId(target.fact_id) })
  }
  return {
    kind,
    target_fact_id: target.fact_id,
    expected_target_revision: target.revision,
    proposition: {
      subject_id: target.subject_id,
      predicate: target.predicate,
      value: target.value,
      statement: target.statement,
      polarity: target.polarity,
      modality: target.modality,
      qualifiers: target.qualifiers,
      category: target.category,
      cardinality: target.cardinality,
      epistemic_kind: target.epistemic_kind,
    },
    ...(target.cardinality === 'single' ? { applicability_qualifiers: applicabilityQualifierNames(target.qualifiers) } : {}),
    relation_to_prior: kind === 'update' ? 'temporally_supersedes' : 'contradicts',
    valid_from: validFrom.toISOString(),
    valid_to: null,
    time_precision: target.time_precision,
    time_basis: target.time_basis,
    source_refs: target.source_refs,
    reason_code: kind === 'update' ? 'state_change' : 'correction',
    ...(kind === 'update' ? { change_type: 'supersedes' as const } : {}),
    brief_justification: reason,
    uncertainty: 'low',
    mandatory_constraint: target.mandatory_constraint,
  }
}

/** One scope and one transactional action list, guarded by the selected revisions. */
async function commitFactActions(
  pipeline: MemoryPipeline, principal: PrincipalContext, targets: readonly FactVersionRecord[],
  actions: readonly ProposedKnowledgeAction[], inherited?: RestoreEvidence,
  expectedScopeEpoch?: number, decidesDispute?: true,
): Promise<readonly FactVersionRecord[]> {
  const namespace = targets[0]?.namespace
  if (namespace === undefined || targets.some(target => target.namespace !== namespace)) {
    throw new MemoryError('The selected facts must share one scope.', 'MEMORY_INVALID_REQUEST')
  }
  const recordingFloor = targets.reduce((last, row) => Math.max(last, Date.parse(row.recorded_from) + 1), 0)
  const { storage, telemetry, config, models } = pipeline
  const result = await proposeStructuredFacts({
    storage, telemetry, config, models, now: () => new Date(Math.max(Date.now(), recordingFloor)),
  }, principal, { namespace, actions, expected_scope_epoch: expectedScopeEpoch }, [], inherited, decidesDispute)
  for (const target of targets) {
    if (target.source_memcell_id == null) continue
    await storage.markMemCellsSupersededByFact({
      tenant_id: principal.tenant_id, namespace, memcell_ids: [target.source_memcell_id], superseded_fact_id: target.fact_id,
    })
  }
  await storage.markMentalModelsDirtyForSources({
    tenant_id: principal.tenant_id, namespace, fact_ids: targets.map(target => target.fact_id),
    observation_ids: [...new Set(actions.flatMap(action => action.source_refs.map(ref => ref.observation_id)))],
  })
  return result.committed_facts
}

async function editedFactAction(
  pipeline: MemoryPipeline, principal: PrincipalContext, prior: FactVersionRecord, patch: MemoryFactUpdate, reason: string,
): Promise<ProposedKnowledgeAction> {
  const at = patch.at ?? new Date()
  const action = factAction(prior, 'update', at, reason)
  const observation = await commitStructuredBackingObservation(pipeline, principal, {
    idempotency_key: `bridge-update:${prior.fact_id}:${at.toISOString()}`,
    namespace: prior.namespace,
    session_id: 'bridge-update',
    source_id: 'orsus-bridge',
    source_event_id: `update:${prior.fact_id}:${at.getTime()}`,
    event_time: at.toISOString(),
    speaker_id: 'system',
    speaker_role: 'system',
    source_kind: 'imported_record',
    content: patch.statement,
    metadata: { orsus_write_origin: 'declared_write', speaker_identity_kind: 'role' },
  })
  return {
    ...action,
    // An edit that makes the fact single-valued names its applicability like any other single-valued claim.
    ...(patch.entity !== undefined && patch.predicate !== undefined
      ? { applicability_qualifiers: applicabilityQualifierNames(prior.qualifiers) } : {}),
    proposition: {
      ...action.proposition,
      subject_id: patch.entity ?? prior.subject_id,
      predicate: patch.predicate ?? prior.predicate,
      cardinality: patch.entity !== undefined && patch.predicate !== undefined ? 'single' : prior.cardinality,
      value: patch.statement,
      statement: patch.statement,
      modality: patch.kind ?? prior.modality,
      qualifiers: {
        ...prior.qualifiers,
        ...(patch.entities === undefined ? {} : { entities: patch.entities }),
        ...(patch.kind === undefined ? {} : { memory_kind: patch.kind }),
        ...(patch.tags === undefined ? {} : { tags: patch.tags }),
        ...(patch.metadata === undefined ? {} : { metadata: patch.metadata }),
      },
    },
    source_refs: [{
      observation_id: observation.observation_id,
      start: 0,
      end: codePointLength(observation.content ?? ''),
      source_content_hash: observation.content_sha256,
      original_source_id: observation.original_source_id,
      evidence_family_id: observation.evidence_family_id,
    }],
  }
}

/**
 * The other current values of a single-valued claim at an instant. Hypotheses are among them only when a
 * hypothesis is being decided, because one beside a current value does not compete with it.
 */
async function claimPeers(pipeline: MemoryPipeline, target: FactVersionRecord, at: Date): Promise<readonly FactVersionRecord[]> {
  if (target.cardinality !== 'single') return []
  const contradicted = await contradictedBy(pipeline, target, at)
  const slot = await pipeline.storage.listFacts({
    tenant_id: target.tenant_id,
    namespaces: [target.namespace],
    slot_key: target.slot_key,
    valid_time: { relation: 'at', at_utc: at.toISOString() },
    activeOnly: true,
  })
  const peers = slot.filter(row => row.fact_id !== target.fact_id && row.cardinality === 'single'
    && (row.epistemic_status === 'supported' || row.epistemic_status === 'disputed'
      || (target.epistemic_status === 'hypothesis' && row.epistemic_status === 'hypothesis')))
  return withoutRepeats([...peers, ...contradicted])
}

const withoutRepeats = (rows: readonly FactVersionRecord[]): readonly FactVersionRecord[] =>
  [...new Map(rows.map(row => [row.fact_id, row])).values()]

/** Current values an undecided claim was recorded as contradicting; deciding for it withdraws them too. */
async function contradictedBy(
  pipeline: MemoryPipeline, target: FactVersionRecord, at: Date,
): Promise<readonly FactVersionRecord[]> {
  const named: unknown = target.qualifiers[CONTRADICTS_QUALIFIER]
  if (target.epistemic_status !== 'disputed' || !Array.isArray(named)) return []
  const slot = await pipeline.storage.listFacts({
    tenant_id: target.tenant_id,
    namespaces: [target.namespace],
    slot_key: target.slot_key,
    valid_time: { relation: 'at', at_utc: at.toISOString() },
    activeOnly: true,
  })
  return slot.filter(row => row.fact_id !== target.fact_id && named.includes(row.fact_id))
}

const CONFLICT_REASONS: Readonly<Record<OpenConflict['reason'], string>> = {
  'disputed': 'Disputed epistemic candidate conflicting with active slot value',
  'competing-guesses': 'Competing unconfirmed claims with no current value',
  'multiple-current': 'Multiple competing active facts in single slot',
}

/** Open conflicts that involve a recalled fact or a recalled source of one of their statements. */
async function openConflictsAmong(
  pipeline: MemoryPipeline, tenantId: string, namespaces: readonly QualifiedNamespace[], factIds: readonly string[],
  evidence: readonly { readonly observationId: string }[],
): Promise<readonly OpenConflict[]> {
  if (factIds.length === 0 && evidence.length === 0) return []
  const facts = new Set(factIds)
  const sources = new Set(evidence.map(item => item.observationId))
  const open = await readOpenConflicts(pipeline.storage, tenantId, namespaces, new Date())
  return open.filter(conflict => conflict.group.some(fact => facts.has(fact.fact_id)
    || fact.source_refs.some(ref => sources.has(ref.observation_id))))
}

/**
 * What a caller allows one search to use.
 * @param query - the search of the caller.
 * @returns the limits for the pipeline, which takes whole milliseconds and at least 100 of them.
 */
function searchLimits(query: Pick<RecallQuery, 'deadlineMs' | 'modelSteps'>): { deadline_ms?: number; retrieval_model_tokens?: number } {
  return {
    ...(query.deadlineMs === undefined ? {} : { deadline_ms: Math.max(100, Math.trunc(query.deadlineMs)) }),
    ...(query.modelSteps === false ? { retrieval_model_tokens: 0 } : {}),
  }
}

/** A context pack and the conflict warning that together stay within the reader budget. */
interface BudgetedPack {
  readonly pack: ContextPack
  readonly section: string
  readonly warning: string
  readonly open: readonly OpenConflict[]
  /** Tokens of the section and the warning together. */
  readonly tokens: number
}

/**
 * Pack memory so that the open-conflict warning counts toward the budget: the memory is packed again into what the
 * warning leaves. A warning that alone exceeds the budget keeps the conflicts that fit and no other memory.
 */
async function packWithConflicts(
  budget: number,
  build: (memoryTokens: number) => Promise<ContextPack>,
  conflictsIn: (pack: ContextPack) => Promise<readonly OpenConflict[]>,
): Promise<BudgetedPack> {
  const sectionOf = (pack: ContextPack): string => pack.abstention_required === true ? '' : pack.rendered_untrusted_section
  const found = new Map<string, OpenConflict>()
  let pack = await build(budget)
  let memoryTokens = budget
  for (;;) {
    let added = false
    for (const conflict of await conflictsIn(pack)) {
      if (found.has(conflict.first.fact_id)) continue
      found.set(conflict.first.fact_id, conflict)
      added = true
    }
    const open = [...found.values()]
    const warning = renderOpenConflicts(open)
    const cost = estimateTokensConservative(warning)
    const section = sectionOf(pack)
    const tokens = (section === '' ? 0 : pack.token_count) + cost
    if (warning === '' || tokens <= budget) return { pack, section, warning, open, tokens }
    const remaining = Math.max(0, budget - cost)
    // Without a new conflict a second pass over the same room cannot fit either.
    if (remaining === 0 || (!added && remaining >= memoryTokens)) break
    memoryTokens = remaining
    pack = await build(memoryTokens)
  }
  const open = [...found.values()]
  while (open.length > 0 && estimateTokensConservative(renderOpenConflicts(open)) > budget) open.pop()
  const warning = renderOpenConflicts(open)
  return { pack: await build(0), section: '', warning, open: [...found.values()], tokens: estimateTokensConservative(warning) }
}

/** Commit the value a person chose and close the other values of its claim in one transaction. */
async function keepClaim(
  pipeline: MemoryPipeline, principal: PrincipalContext, target: FactVersionRecord, reason: string,
  kept: ReturnType<typeof keptFactCommit>, peers: readonly FactVersionRecord[], at: Date,
): Promise<FactVersionRecord | undefined> {
  return (await commitFactActions(pipeline, principal, [...peers, target], [
    ...peers.map(row => losingAction(row, at, reason, target.statement)), kept.action,
  ], kept.inherited)).at(-1)
}

/** Withdraw a fact; naming the statement kept instead records the decision on the history entry. */
function losingAction(row: FactVersionRecord, at: Date, reason: string, keptInstead?: string): ProposedKnowledgeAction {
  return { ...factAction(row, 'invalidate', at, reason), ...(keptInstead === undefined ? {} : { lost_to: keptInstead }) }
}

/** Record a value as one of several that hold together, which takes it out of its conflict. */
async function keepBothClaim(
  pipeline: MemoryPipeline, principal: PrincipalContext, target: FactVersionRecord, at: Date, reason: string,
): Promise<readonly FactVersionRecord[]> {
  const { action, inherited } = keptFactCommit(target, at, reason)
  const { applicability_qualifiers: _single, ...claim } = action
  return commitFactActions(pipeline, principal, [target], [
    { ...claim, proposition: { ...claim.proposition, cardinality: 'multiple' } },
  ], { ...inherited, cardinality: 'multiple' })
}

/** Successor that records the same claim as verified, reusing its evidence. */
function verifiedFactAction(prior: FactVersionRecord, at: Date, reason: string): ProposedKnowledgeAction {
  const action = factAction(prior, 'update', new Date(Math.max(at.getTime(), Date.parse(prior.valid_from))), reason)
  return {
    ...action,
    proposition: {
      ...action.proposition,
      qualifiers: { ...prior.qualifiers, trust: 'verified' },
      epistemic_kind: 'observed_fact',
    },
    reason_code: 'confirmation',
  }
}

/**
 * Successor for a claim a person keeps. A claim whose kind would be stored as a hypothesis is verified, so that the
 * kept value becomes the supported one.
 */
function keptFactCommit(target: FactVersionRecord, at: Date, reason: string): {
  readonly action: ProposedKnowledgeAction
  readonly inherited: { readonly fact: FactVersionRecord; readonly confirm?: true }
} {
  return target.epistemic_kind === 'inference' || target.epistemic_kind === 'prediction'
    ? { action: verifiedFactAction(target, at, reason), inherited: { fact: target, confirm: true } }
    : { action: factAction(target, 'update', at, reason), inherited: { fact: target } }
}

interface ProductRecallAdmission {
  readonly admitCandidates: RecallCandidateFilter
  readonly factsByVersion: ReadonlyMap<string, MemoryFact>
  readonly assertCurrent: () => void
  readonly admitHistory: (
    chains: readonly ChronologicalUpdateChain[] | undefined,
  ) => readonly ChronologicalUpdateChain[] | undefined
}

function productRecallTime(
  spec: RecallSpec, request: Pick<RecallQuery, 'asOf' | 'recordedBy'>,
): Pick<MemorySearchRequest, 'valid_time' | 'recorded_time_cutoff'> {
  if (request.asOf === undefined && request.recordedBy === undefined) return {}
  return {
    valid_time: { relation: 'at', at_utc: spec.asOf.toISOString() },
    recorded_time_cutoff: spec.recordedBy.toISOString(),
  }
}

function rankedMemoryFacts(
  candidates: readonly RetrievalCandidate[], factsByVersion: ReadonlyMap<string, MemoryFact>,
): readonly { readonly candidate: RetrievalCandidate; readonly fact: MemoryItem }[] {
  return candidates.flatMap((candidate) => {
    const fact = factsByVersion.get(candidate.memory_version_id)
    return fact === undefined ? [] : [{
      candidate,
      fact: { ...fact, score: candidate.final_rank_score, untrustedMarker: fact.trust === 'untrusted' },
    }]
  })
}

function presentedItems(pack: ContextPack) {
  const items = [
    ...(pack.observation_log ?? []),
    ...(pack.mental_models ?? []),
    ...pack.mandatory_constraints,
    ...pack.facts,
    ...pack.episodes,
    ...pack.procedures,
    ...pack.raw_evidence,
    ...pack.conflicts,
  ]
  const byVersion = new Map<string, Map<string, (typeof items)[number]>>()
  for (const item of items) {
    let slices = byVersion.get(item.memory_version_id)
    if (slices === undefined) {
      slices = new Map()
      byVersion.set(item.memory_version_id, slices)
    }
    slices.set(item.source_span?.ref ?? item.memory_version_id, item)
  }
  return pack.reader_presented_ids.flatMap(id => [...(byVersion.get(id)?.values() ?? [])])
}

function readerReceipt(pack: ContextPack): MemoryReaderReceipt {
  return {
    contextPackId: pack.context_pack_id,
    queryId: pack.query_id,
    recordedTimeCutoff: pack.recorded_time_cutoff,
    presentedIds: pack.reader_presented_ids,
    ...(pack.presented_rendered_sha256 === undefined ? {} : { renderedHash: pack.presented_rendered_sha256 }),
  }
}

function presentedSourceEvidence(
  pack: ContextPack,
  presented: ReturnType<typeof presentedItems>,
): readonly MemorySourceEvidence[] {
  const itemsByRef = new Map(presented.map(item => [item.source_span?.ref, item]))
  return (pack.presented_source_spans ?? []).flatMap((span) => {
    const item = itemsByRef.get(span.ref)
    if (item === undefined || item.memory_version_id !== span.memory_version_id) return []
    return [{
      memoryVersionId: span.memory_version_id,
      ref: span.ref,
      observationId: span.observation_id,
      scope: namespaceToOrsusScope(span.namespace),
      text: item.text,
      start: span.start,
      end: span.end,
      sourceContentHash: span.source_content_hash,
      offsetUnit: span.offset_unit,
      ...(span.source_coordinate_space === undefined ? {} : { sourceCoordinateSpace: span.source_coordinate_space }),
      renderedStart: span.rendered_start,
      renderedEnd: span.rendered_end,
      excerptHash: span.excerpt_sha256,
      ...(item.event_time == null ? {} : { eventTime: item.event_time }),
      ...(item.recorded_at == null ? {} : { recordedAt: item.recorded_at }),
      ...(item.speaker_id === undefined ? {} : { speakerId: item.speaker_id }),
      ...(item.speaker_role === undefined ? {} : { speakerRole: item.speaker_role }),
      ...(item.speaker_identity_kind === undefined ? {} : { speakerIdentityKind: item.speaker_identity_kind }),
    }]
  })
}

/**
 * Concrete {@link MemoryService} provider delegating every read, write, invalidation, bitemporal history,
 * graph edge, procedure, episode, extraction receipt, and compile operation to the verified 8-stage {@link MemoryPipeline}.
 */
export class MemoryPipelineServiceAdapter extends MemoryService {
  /** Supports replay-safe extraction receipts and `ctx.memoryExtractionEvidence` verification. */
  override readonly supportsExtraction: boolean = true
  /** @inheritdoc */
  override readonly supportsSourceBackedExtraction: boolean = true
  private pipelineSource: MemoryPipeline | (() => MemoryPipeline)
  private readonly tenantId: string
  private readonly graphExpansionEnabled: () => boolean
  private readonly recallSize: () => RecallSize
  private readonly clientPolicies: MemoryClientPolicies
  private readonly onSessionSourcesAdopted: ((sessionId: string, resident: ResidentId, scope: MemoryScope) => void) | undefined
  private accepting = true
  private readonly workPollMs: number
  private readonly workStorageReady: (() => Promise<void>) | undefined
  private workResidents: (() => readonly ResidentId[]) | undefined
  private readonly localManager: OrsusLocalModelManager | undefined
  private reindexDraining: Promise<void> | undefined
  private stopWorkProjection: (() => Promise<void>) | undefined
  private workProjectionDraining: Promise<void> | undefined
  private workProjectionPaused = false
  private readonly procedureMeta = new Map<string, StoredProcedureMeta>()
  private readonly knownNamespaces = new Set<QualifiedNamespace>([
    'agent_private:default',
    'project:default',
    'team:default',
    'user:default',
    'session:default',
  ])
  private readonly extractionCommits = new Map<string, Promise<MemoryExtractionReceipt>>()

  /**
   * Create the Cordis service adapter without mutating any module-level state.
   * Uses TypeScript `private` fields (not ES `#private`) so Cordis Service `Proxy` dispatch works seamlessly.
   * @param ctx - owning Cordis context.
   * @param config - pipeline instance or a getter that rejects while storage is unavailable, plus the tenant and graph settings.
   */
  constructor(
    ctx: Context,
    config: Omit<MemoryPipelineCordisBridgeConfig, 'pipeline'> & (
      | { readonly pipeline: MemoryPipeline }
      | { readonly pipeline: () => MemoryPipeline; readonly workPollMs: number; readonly workStorageReady: () => Promise<void> }
    ),
  ) {
    super(ctx)
    this.pipelineSource = config.pipeline
    this.workPollMs = 'workPollMs' in config ? config.workPollMs : config.pipeline.config.retain.worker_poll_ms
    this.workStorageReady = 'workStorageReady' in config ? config.workStorageReady : undefined
    this.localManager = config.localModelManager
    this.tenantId = config.tenantId ?? DEFAULT_BRIDGE_TENANT_ID
    this.clientPolicies = new MemoryClientPolicies(ctx, this.tenantId, config.legacyPolicyPath)
    this.graphExpansionEnabled = config.graphExpansionEnabled ?? (() => true)
    this.recallSize = config.recallSize ?? (() => 'auto')
    this.onSessionSourcesAdopted = config.onSessionSourcesAdopted
  }

  /**
   * Replace the underlying {@link MemoryPipeline} after a live settings update.
   * @param nextPipeline - newly constructed pipeline instance.
   */
  setPipeline(nextPipeline: MemoryPipeline): void {
    this.pipelineSource = nextPipeline
  }

  /** @inheritdoc */
  override registerWorkSourceProjection(residents: () => readonly ResidentId[]): () => Promise<void> {
    if (!this.accepting) throw new MemoryError('memory: pipeline provider is shutting down', 'MEMORY_INVALID_REQUEST')
    if (this.workResidents !== undefined) throw new Error('Resident source projection authority is already registered.')
    this.workResidents = residents
    if (this.workProjectionDraining === undefined) this.startWorkProjection()
    else void this.workProjectionDraining.then(() => { this.startWorkProjection() })
    return async () => {
      this.workResidents = undefined
      await this.drainWorkProjection()
    }
  }

  private workPrincipal(resident: ResidentId): PrincipalContext {
    return {
      ...this.principalFor(resident, [orsusScopeToNamespace(defaultScopeForResident(resident))]),
      actor_type: 'service',
      deletable_namespaces: [],
    }
  }

  /**
   * Advance each authorized Resident's durable encoder job after a local model switch.
   * @param context - Selected space, cancellation and Resident progress for this switch.
   */
  async reindexWorkSources(context: BackgroundReindexContext): Promise<void> {
    const previous = this.reindexDraining
    const settled = Promise.withResolvers<undefined>()
    this.reindexDraining = settled.promise
    try {
      await previous
      const { signal, reportProgress, jobId, toSpaceId } = context
      signal.throwIfAborted()
      const residents = this.workResidents
      if (!this.accepting || this.workProjectionPaused) {
        this.localManager?.cancelBackgroundReindex()
        return
      }
      if (residents === undefined) return
      const pipeline = this.pipeline
      const roster = [...new Set(residents())]
      reportProgress(0, roster.length)
      for (const [index, resident] of roster.entries()) {
        const checkGrant = () => {
          signal.throwIfAborted()
          if (this.workResidents !== residents || !residents().includes(resident)) {
            throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Resident indexing access changed.' })
          }
        }
        checkGrant()
        const principal = this.workPrincipal(resident)
        const namespace = orsusScopeToNamespace(defaultScopeForResident(resident))
        let job = await pipeline.scheduleSourceEncodingReindex(principal, namespace)
        if (job === null || job.payload['embedding_space_id'] !== toSpaceId) {
          throw new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Local encoder changed during indexing.' })
        }
        while (job.status !== 'succeeded') {
          checkGrant()
          if (job.status !== 'pending' && job.status !== 'running') {
            throw new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Source indexing could not finish.' })
          }
          if (!await pipeline.processNextRetainJob(principal, jobId, { jobType: 'encode' })) {
            await delay(this.workPollMs, undefined, { signal })
          }
          checkGrant()
          job = await pipeline.getJob(principal, job.job_id)
        }
        reportProgress(index + 1, roster.length)
      }
    } finally {
      if (this.reindexDraining === settled.promise) this.reindexDraining = undefined
      settled.resolve(undefined)
    }
  }

  private startWorkProjection(): void {
    const residents = this.workResidents
    if (!this.accepting || this.workProjectionPaused || residents === undefined
      || this.stopWorkProjection !== undefined || this.workProjectionDraining !== undefined) return
    this.stopWorkProjection = startRetainWorker({
      pipeline: () => this.pipeline,
      pollMs: this.workPollMs,
      principals: () => residents().map(resident => this.workPrincipal(resident)),
      reportFailure: () => { this.ctx.logger.warn('Resident memory source projection could not advance.') },
    })
  }

  private async drainWorkProjection(): Promise<void> {
    if (this.reindexDraining !== undefined) this.localManager?.cancelBackgroundReindex()
    const stop = this.stopWorkProjection
    this.stopWorkProjection = undefined
    if (stop !== undefined) {
      this.workProjectionDraining = stop().finally(() => { this.workProjectionDraining = undefined })
    }
    await Promise.all([this.workProjectionDraining, this.reindexDraining])
  }

  /** Exclude background projection while replacing or restoring storage. */
  async pauseWorkProjection(): Promise<void> {
    this.workProjectionPaused = true
    await this.drainWorkProjection()
  }

  /** Reopen background projection after storage has settled. */
  resumeWorkProjection(): void {
    this.workProjectionPaused = false
    this.startWorkProjection()
  }

  /** Stop admitting new calls and drain the background write before storage closes. */
  async stopAdmission(): Promise<void> {
    this.accepting = false
    await this.drainWorkProjection()
    await this.clientPolicies.close()
  }

  /** @inheritdoc */
  override listClientAcls(): Promise<readonly MemoryClientAcl[]> {
    this.assertOpen()
    return this.clientPolicies.list()
  }

  /** @inheritdoc */
  override setClientAcl(clientId: string, update: MemoryClientAclUpdate): Promise<MemoryClientAcl> {
    this.assertOpen()
    return this.clientPolicies.set(clientId, update)
  }

  private get pipeline(): MemoryPipeline {
    return typeof this.pipelineSource === 'function' ? this.pipelineSource() : this.pipelineSource
  }

  private assertOpen(): void {
    if (!this.accepting) {
      throw new MemoryError('memory: pipeline provider is shutting down', 'MEMORY_INVALID_REQUEST')
    }
    // Validate readiness before operations update any service-local state.
    void this.pipeline
  }

  private principalFor(resident: ResidentId, namespaces: readonly QualifiedNamespace[]): PrincipalContext {
    return {
      tenant_id: this.tenantId,
      principal_id: String(resident),
      actor_type: 'agent',
      allowed_namespaces: namespaces,
      writable_namespaces: namespaces,
      deletable_namespaces: namespaces,
      acl_version: 1,
    }
  }

  /**
   * Resolve product read eligibility before models review the scoped evidence.
   * @param namespaces - namespaces the caller is allowed to search.
   * @param spec - resolved fact constraints for a product read, when applicable.
   * @param allowSources - include source evidence that has no product fact metadata.
   * @param includeProcedures - include procedurally classified source evidence.
   * @returns the request's candidate filter, fact projection, and pause consistency check.
   */
  prepareRecallAdmission(
    namespaces: readonly QualifiedNamespace[], spec?: RecallSpec, allowSources = true, includeProcedures = true,
  ): ProductRecallAdmission {
    this.assertOpen()
    const pipeline = this.pipeline
    const assertCurrent = (): void => {
      if (pipeline !== this.pipeline) throw new MemoryError('Memory storage changed. Retry the read.', 'MEMORY_INVALID_REQUEST')
    }
    const factsByVersion = new Map<string, MemoryFact>()
    const admitCandidates: RecallCandidateFilter = async (candidates, plan) => {
      assertCurrent()
      const factsToHydrate = candidates.filter(candidate => candidate.object_kind === 'fact'
        && !factsByVersion.has(candidate.memory_version_id))
      if (spec !== undefined && factsToHydrate.length > 0) {
        const historical = plan.valid_time.relation !== 'any'
        const rows = !historical
          ? await pipeline.storage.getFactsByIds(this.tenantId, namespaces, factsToHydrate.map(candidate => candidate.object_id))
          : (await Promise.all(factsToHydrate.map(candidate => pipeline.storage.listFacts({
            tenant_id: this.tenantId,
            namespaces: [candidate.namespace],
            fact_id: candidate.object_id,
            valid_time: { relation: 'at', at_utc: spec.asOf.toISOString() },
            recorded_time_cutoff: plan.recorded_time_cutoff,
            include_superseded: true,
          })))).flat()
        const byVersion = new Map(rows.map(row => [`F:${row.fact_id}:v${String(row.revision)}`, row]))
        for (const candidate of factsToHydrate) {
          const row = byVersion.get(candidate.memory_version_id)
          if (row === undefined || row.namespace !== candidate.namespace) continue
          const fact = mapFactRecordToOrsus(row, { fact_id: row.fact_id, pinned: candidate.mandatory_constraint, paused: false })
          if (!isCurrentAt(fact, spec.asOf) || !isTrustAtLeast(fact.trust, spec.minTrust)) continue
          if (spec.kinds !== undefined && spec.kinds.length > 0 && !spec.kinds.includes(fact.kind ?? 'fact')) continue
          factsByVersion.set(candidate.memory_version_id, fact)
        }
      }
      assertCurrent()
      // Statements and sources retired by the recall instant stay in history and are not recalled.
      const at = spec?.asOf.getTime() ?? (plan.valid_time.relation === 'any' ? Date.now() : undefined)
      const retired = (candidate: RetrievalCandidate): boolean =>
        at !== undefined && candidate.valid_to != null && Date.parse(candidate.valid_to) <= at
      return candidates.filter(candidate => candidate.object_kind === 'fact'
        ? (spec === undefined ? !retired(candidate) : factsByVersion.has(candidate.memory_version_id))
        : allowSources && (includeProcedures || candidate.object_kind !== 'procedure')
          && !(candidate.object_kind === 'raw_passage' && retired(candidate)))
    }
    return {
      admitCandidates, factsByVersion, assertCurrent,
      admitHistory: chains => allowSources ? chains : undefined,
    }
  }

  /** @inheritdoc */
  async recall(query: RecallQuery): Promise<readonly MemoryItem[]> {
    this.assertOpen()
    const spec = resolveRecallQuery(query, new Date())
    const scopes = query.scopes?.length === 0 ? [] : resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    const text = spec.text.trim() || spec.entities.join(' ').trim()
    if (scopes.length === 0 || text === '') return []
    const namespaces = scopes.map(orsusScopeToNamespace)
    const target = splitTargetNamespaces(namespaces, defaultScopeForResident(query.resident))
    const principal = this.principalFor(query.resident, namespaces)
    const admission = this.prepareRecallAdmission(namespaces, spec, false)
    query.signal?.throwIfAborted()
    const result = await this.pipeline.search(principal, {
      namespace: target.primary,
      additional_namespaces: target.additional,
      query: text,
      entities: spec.entities,
      ...productRecallTime(spec, query),
      budget: searchLimits(query),
      include_mental_models: false,
      graph_expansion: this.graphExpansionEnabled(),
    }, { referenceTime: spec.asOf, admitCandidates: admission.admitCandidates, evidenceMode: 'fact', signal: query.signal })
    query.signal?.throwIfAborted()
    admission.assertCurrent()
    return rankedMemoryFacts(result.candidates, admission.factsByVersion).slice(0, spec.limit).map(item => item.fact)
  }

  /** @inheritdoc */
  override recallTokenBudget(contextWindow?: number): number {
    return Math.min(recallTokenCeiling(this.recallSize(), contextWindow), defaultContextBudget(this.pipeline))
  }

  /** @inheritdoc */
  override compileLayered(request: LayeredMemoryCompileRequest): Promise<MemoryBundle> {
    const spec = resolveLayeredMemoryCompileSpec(request, {
      ...DEFAULT_LAYERED_MEMORY_COMPILE_DEFAULTS,
      tokenBudget: this.recallTokenBudget(request.contextWindow),
    })
    return this.compile(spec.query, spec.options)
  }

  /** @inheritdoc */
  override async compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    this.assertOpen()
    const started = Date.now()
    const spec = resolveCompile(query, options, new Date(started))
    const pipeline = this.pipeline
    const scopes = query.scopes?.length === 0 ? [] : resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    const text = spec.query.text.trim() || spec.query.entities.join(' ').trim()
    if (scopes.length === 0 || text === '') {
      return { facts: [], episodes: [], contradictions: [], tokens: 0, omitted: 0, trustFloor: 'verified' }
    }
    const namespaces = scopes.map(orsusScopeToNamespace)
    const target = splitTargetNamespaces(namespaces, defaultScopeForResident(query.resident))
    const principal = this.principalFor(query.resident, namespaces)
    const allowSources = spec.query.minTrust === 'untrusted' && (spec.query.kinds?.length ?? 0) === 0
    const admission = this.prepareRecallAdmission(namespaces, spec.query, allowSources, query.includeProcedures !== false)
    const search = await pipeline.search(principal, {
      namespace: target.primary,
      additional_namespaces: target.additional,
      query: text,
      entities: spec.query.entities,
      ...productRecallTime(spec.query, options),
      budget: {
        memory_tokens: spec.tokenBudget,
        ...searchLimits(query),
      },
      include_mental_models: allowSources,
      graph_expansion: this.graphExpansionEnabled(),
    }, {
      referenceTime: spec.query.asOf,
      admitCandidates: admission.admitCandidates,
      evidenceMode: allowSources ? 'source' : 'fact',
      signal: query.signal,
    })
    query.signal?.throwIfAborted()

    const eligibleFacts = rankedMemoryFacts(search.candidates, admission.factsByVersion).slice(0, spec.query.limit)
    const factsByVersion = new Map(eligibleFacts.map(({ candidate, fact }) => [candidate.memory_version_id, fact]))
    const candidates = search.candidates.flatMap((candidate) => {
      if (candidate.object_kind === 'fact') {
        const fact = factsByVersion.get(candidate.memory_version_id)
        return fact === undefined ? [] : [{ ...candidate, mandatory_constraint: fact.pinned === true }]
      }
      return [candidate]
    })
    admission.assertCurrent()
    const shown = (built: ContextPack) => built.abstention_required === true ? [] : presentedItems(built)
    const { pack, section, warning, open, tokens } = await packWithConflicts(spec.tokenBudget, memoryTokens =>
      pipeline.buildContext(principal, {
        namespace: target.primary,
        retrieval: {
          ...search,
          candidates,
          chronological_chains: admission.admitHistory(search.chronological_chains),
        },
        budget: { memory_tokens: memoryTokens },
      }), (built) => {
      const items = shown(built)
      const ids = new Set(items.map(item => item.memory_version_id))
      return openConflictsAmong(pipeline, this.tenantId, namespaces, search.candidates.filter(
        candidate => candidate.object_kind === 'fact' && ids.has(candidate.memory_version_id),
      ).map(candidate => candidate.object_id), allowSources ? presentedSourceEvidence(built, items) : [])
    })
    admission.assertCurrent()
    const presented = shown(pack)
    const sourceEvidence = allowSources ? presentedSourceEvidence(pack, presented) : []
    const presentedIds = new Set(presented.map(item => item.memory_version_id))
    const facts = allowSources
      ? []
      : eligibleFacts.filter(({ candidate }) => presentedIds.has(candidate.memory_version_id)).map(item => item.fact)
    // Undecided statements are marked as such; neither is named the preferred one.
    const undecided = new Set<string>(open.flatMap(conflict => conflict.group.map(fact => fact.fact_id)))
    const contradictions = conflictingGroups(facts).flatMap((group) => {
      const conflict = describeConflict(group)
      return conflict === undefined || conflict.facts.some(id => undecided.has(id)) ? [] : [conflict]
    })
    const renderedContext = [section, warning].filter(part => part !== '').join('\n\n')
    const hasHistory = (pack.chronological_chains?.length ?? 0) > 0
    const trustFloor = leastTrusted([
      hasHistory ? 'untrusted' : 'verified',
      ...presented.map(item => factsByVersion.get(item.memory_version_id)?.trust ?? 'untrusted'),
    ])
    return {
      facts,
      episodes: [],
      contradictions,
      trustFloor,
      tokens,
      omitted: candidates.filter(candidate => !presentedIds.has(candidate.memory_version_id)).length,
      renderedContext,
      sourceEvidence,
      readerReceipt: readerReceipt(pack),
      unresolvedGaps: pack.unresolved,
      trace: {
        query: query.text,
        scopesSearched: scopes,
        seedEntities: spec.query.entities,
        pprHops: 0,
        candidatesEvaluated: candidates.length,
        scoreBreakdown: [],
        contradictionsDetected: contradictions.length,
        tokenBudgetMax: spec.tokenBudget,
        tokenBudgetUsed: tokens,
        durationMs: Date.now() - started,
      },
    }
  }

  /** @inheritdoc */
  async remember(write: MemoryWrite): Promise<FactId> {
    this.assertOpen()
    return this.rememberWithPipeline(this.pipeline, write)
  }

  /**
   * Retain one explicit structured fact through the pipeline and return its full retain receipt.
   * @param write - validated memory write carrying caller trust, source event, and optional scope/relations.
   * @returns structured retain receipt naming the committed fact version and backing observation.
   */
  async retainFact(write: MemoryWrite): Promise<EngineRetainReceipt> {
    this.assertOpen()
    return this.retainFactWithPipeline(this.pipeline, write, 'engine')
  }

  private async rememberWithPipeline(
    pipeline: MemoryPipeline, write: MemoryWrite, origin: 'declared_write' | 'derived_receipt' = 'declared_write',
  ): Promise<FactId> {
    const receipt = await this.retainFactWithPipeline(pipeline, write, origin)
    return receipt.factId
  }

  private async retainFactWithPipeline(
    pipeline: MemoryPipeline, write: MemoryWrite, route: 'declared_write' | 'derived_receipt' | 'engine',
  ): Promise<EngineRetainReceipt> {
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    const namespace = orsusScopeToNamespace(scope)
    const prior = write.supersedes === undefined ? undefined
      : (await readActionTargets(pipeline, this.tenantId, [namespace], write.supersedes))[0]
    if (prior !== undefined) {
      // The procedure reviewer can demote an approved skill after observing drift.
      const procedureReview = route === 'engine' && write.kind === 'procedure' && prior.qualifiers['memory_kind'] === 'procedure'
      if (!procedureReview && !isTrustAtLeast(write.trust, resolveFactTrust(prior))) {
        throw new MemoryError('The replacement has lower trust than the existing fact.', 'MEMORY_FORBIDDEN')
      }
      if (!Number.isFinite(write.validFrom.getTime()) || write.validFrom.getTime() < Date.parse(prior.valid_from)) {
        throw new MemoryError('The change precedes the fact.', 'MEMORY_INVALID_INTERVAL')
      }
    }
    // A claim a person already decided against writes nothing: it is not asked about or recalled again. A person who
    // writes it once more (`verified`) opens the conflict again.
    const decided = prior === undefined && write.trust !== 'verified'
      && write.entity !== undefined && write.predicate !== undefined
      ? await findDecidedClaim(pipeline.storage, this.tenantId, namespace, write.statement) : undefined
    const [source] = decided?.source_refs ?? []
    if (decided !== undefined && source !== undefined) {
      return {
        factId: FactId(decided.fact_id),
        revision: decided.revision,
        observationId: source.observation_id,
        scope,
        operation: 'NOOP',
        recordedAt: decided.recorded_from,
        contentSha256: source.source_content_hash,
        segmentationJobId: null,
        keptInstead: String(decided.qualifiers[LOST_TO_QUALIFIER]),
      }
    }
    const origin = route === 'engine' ? 'declared_write' : route
    this.knownNamespaces.add(namespace)
    const principal = this.principalFor(write.resident, [namespace])
    const obsEventId = `${write.source.session}:${write.source.seq}:${sha256Hex(write.statement).slice(0, 12)}`

    const ingestReceipt = await commitStructuredBackingObservation(pipeline, principal, {
      idempotency_key: `bridge:${obsEventId}`,
      namespace,
      session_id: String(write.source.session),
      source_id: 'orsus-bridge',
      source_event_id: obsEventId,
      event_time: write.validFrom.toISOString(),
      speaker_id: 'system',
      speaker_role: 'system',
      source_kind: origin === 'declared_write' ? 'imported_record' : 'agent_output',
      content: write.statement,
      metadata: { orsus_write_origin: origin, speaker_identity_kind: 'role' },
    }, undefined, sha256Hex(JSON.stringify(['bridge-obs', namespace, obsEventId])))

    const sourceRef: SourceRef = {
      observation_id: ingestReceipt.observation_id,
      start: 0,
      end: codePointLength(ingestReceipt.content ?? ''),
      source_content_hash: ingestReceipt.content_sha256,
      original_source_id: ingestReceipt.original_source_id,
      evidence_family_id: ingestReceipt.evidence_family_id,
    }

    const action = this.buildBackedFact(write, scope, [sourceRef])
    const [committed] = prior === undefined
      ? (await pipeline.proposeFacts(principal, { namespace, actions: [action] })).committed_facts
      : await commitFactActions(pipeline, principal, [prior], [{ ...action, expected_target_revision: prior.revision }])
    if (committed === undefined) {
      throw new MemoryError('memory: fact proposal did not produce a committed fact', 'MEMORY_INVALID_REQUEST')
    }
    const stored = route === 'derived_receipt' || prior !== undefined
      ? committed : await this.raiseReinforcedFact(pipeline, write, committed)
    const factId = FactId(stored.fact_id)
    await this.recordBackedFactRelations(pipeline, write, scope, factId)
    return {
      factId,
      revision: stored.revision,
      observationId: ingestReceipt.observation_id,
      scope,
      operation: write.supersedes !== undefined ? 'UPDATE' : 'ADD',
      recordedAt: stored.recorded_from,
      contentSha256: ingestReceipt.content_sha256,
      segmentationJobId: null,
    }
  }

  /**
   * Carry a write's verified trust and pin over to the earlier fact it reinforced. A disputed fact keeps its trust:
   * verifying it would decide the dispute.
   */
  private async raiseReinforcedFact(
    pipeline: MemoryPipeline, write: MemoryWrite, committed: FactVersionRecord,
  ): Promise<FactVersionRecord> {
    let fact = committed
    if (write.trust === 'verified' && resolveFactTrust(fact) !== 'verified'
      && fact.epistemic_status === 'supported' && fact.valid_to === null) {
      const [verified] = await commitFactActions(pipeline, this.principalFor(write.resident, [fact.namespace]), [fact], [
        verifiedFactAction(fact, write.validFrom, 'Restated by a verified source'),
      ], { fact, confirm: true })
      if (verified === undefined) throw new MemoryError('The fact could not be confirmed.', 'MEMORY_INVALID_REQUEST')
      fact = verified
    }
    if (write.pinned === true && !fact.mandatory_constraint) {
      await this.editFactControl(write.resident, FactId(fact.fact_id), 'pinned', true, write.clientId, [fact.namespace])
    }
    return fact
  }

  private buildBackedFact(
    write: MemoryWrite,
    scope: MemoryScope,
    sourceRefs: readonly SourceRef[],
    extractionDigest?: string,
    extractionOrdinal?: number,
  ): ProposedKnowledgeAction {
    return {
      kind: write.supersedes !== undefined ? 'update' : 'new',
      target_fact_id: write.supersedes !== undefined ? String(write.supersedes) : null,
      proposition: {
        subject_id: write.entity ?? write.entities[0] ?? String(write.resident),
        predicate: write.predicate ?? 'statement',
        value: write.statement,
        statement: write.statement,
        polarity: write.retract === true ? 'negative' : 'positive',
        modality: write.kind ?? 'fact',
        qualifiers: {
          trust: write.trust,
          source_session: String(write.source.session),
          source_seq: write.source.seq,
          ...(write.clientId === undefined ? {} : { client_id: write.clientId }),
          entities: [...write.entities],
          memory_kind: write.kind ?? 'fact',
          ...(extractionDigest === undefined ? {} : { resident_extraction_digest: extractionDigest }),
          ...(extractionOrdinal === undefined ? {} : { resident_extraction_ordinal: extractionOrdinal }),
          ...(write.tags === undefined ? {} : { tags: [...write.tags] }),
          ...(write.metadata === undefined ? {} : { metadata: write.metadata }),
        },
        category: scope.layer,
        cardinality: write.entity !== undefined && write.predicate !== undefined ? 'single' : 'multiple',
        epistemic_kind: mapTrustToEpistemicKind(write.trust),
      },
      relation_to_prior: write.supersedes !== undefined ? 'temporally_supersedes' : 'independent',
      valid_from: write.validFrom.toISOString(),
      valid_to: null,
      time_precision: 'instant',
      time_basis: 'event_timestamp',
      source_refs: sourceRefs,
      reason_code: write.supersedes !== undefined ? 'state_change' : 'new_evidence',
      change_type: write.supersedes !== undefined ? 'supersedes' : undefined,
      brief_justification: 'Committed through Orsus MemoryService bridge',
      // These qualifiers all record the write source, so none separates one single-valued claim from another.
      ...(write.entity !== undefined && write.predicate !== undefined ? { applicability_qualifiers: [] } : {}),
      uncertainty: 'low',
      mandatory_constraint: write.pinned === true,
      ...(write.supersedes === undefined ? { on_conflict: 'record_disputed' as const } : {}),
    }
  }

  private async recordBackedFactRelations(
    pipeline: MemoryPipeline, write: MemoryWrite, scope: MemoryScope, factId: FactId,
  ): Promise<void> {
    if (write.relations !== undefined && write.relations.length > 0) {
      for (const rel of write.relations) {
        if (this.pipeline !== pipeline) {
          throw new MemoryError('memory: the active backend changed during a fact write', 'MEMORY_INVALID_REQUEST')
        }
        await this.recordEdge({
          resident: write.resident,
          scope,
          sourceEntity: rel.sourceEntity,
          relation: rel.relation,
          targetEntity: rel.targetEntity,
          factId,
          ...(rel.weight === undefined ? {} : { weight: rel.weight }),
          ...(rel.multiValued === undefined ? {} : { multiValued: rel.multiValued }),
          validFrom: write.validFrom,
        })
      }
    }
  }

  /** @inheritdoc */
  override async recordFact(write: MemoryWrite): Promise<MemoryReconciliationOutcome> {
    this.assertOpen()
    const { factId, keptInstead } = await this.retainFactWithPipeline(this.pipeline, write, 'declared_write')
    if (keptInstead !== undefined) {
      return { operation: 'NOOP', factId, reason: `A person decided against this claim and kept: ${keptInstead}` }
    }
    return { operation: write.supersedes !== undefined ? 'UPDATE' : 'ADD', factId }
  }

  /** @inheritdoc */
  async invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void> {
    const resident = actor.kind === 'agent' ? actor.resident : ResidentId('system')
    const scopes = actor.kind === 'agent'
      ? [defaultScopeForResident(resident)]
      : [...this.knownNamespaces].map(namespaceToOrsusScope)
    await this.correctFact(resident, id, at, reason, actor, scopes)
  }

  /** @inheritdoc */
  async correctFact(
    resident: ResidentId, fact: FactId, at: Date, reason: string, _actor: MemoryActor, scopes?: readonly MemoryScope[],
  ): Promise<void> {
    this.assertOpen()
    const pipeline = this.pipeline
    const namespaces = scopes?.map(orsusScopeToNamespace) ?? [orsusScopeToNamespace(defaultScopeForResident(resident))]
    const [target] = await readActionTargets(pipeline, this.tenantId, namespaces, fact)
    await commitFactActions(pipeline, this.principalFor(resident, [target.namespace]), [target], [
      factAction(target, 'invalidate', at, reason),
    ])
  }

  /** @inheritdoc */
  override async forgetByFilter(resident: ResidentId, filter: MemoryForgetFilter, _actor: MemoryActor, at: Date): Promise<number> {
    this.assertOpen()
    const namespaces = resolveScopeChain(resident, undefined, filter.scopes).map(orsusScopeToNamespace)
    if (namespaces.length === 0 || filter.scopes?.length === 0) return 0
    const entity = filter.entity?.trim().toLowerCase()
    const sourceSession = filter.sessionId?.trim()
    const clientId = filter.clientId?.trim()
    if (!Number.isFinite(at.getTime()) || (filter.before !== undefined && !Number.isFinite(filter.before.getTime()))
      || (!entity && !sourceSession && !clientId && filter.before === undefined)) {
      throw new MemoryError('Choose a filter and a valid archive time.', 'MEMORY_INVALID_REQUEST')
    }
    const pipeline = this.pipeline
    const recordedAt = new Date().toISOString()
    const names = await new SpaceEntityDirectory(pipeline.storage, this.tenantId).names(namespaces, recordedAt)
    const reason = filter.reason ?? 'Selective archive'
    let archived = 0
    let after: { valid_from: string; fact_id: string } | undefined
    for (;;) {
      const rows = await names.listFacts({
        tenant_id: this.tenantId, namespaces, activeOnly: true, recorded_time_cutoff: recordedAt,
        valid_time: filter.before === undefined ? undefined : { relation: 'before', to_utc: filter.before.toISOString() },
        listing: { entity, source_session: sourceSession, client_id: clientId, exclude_pinned: true, after },
        limit: DEFAULT_FACTS_AS_OF_LIMIT,
      })
      for (const [namespace, targets] of Map.groupBy(rows, row => row.namespace)) {
        const actions = targets.map((row) => {
          const effectiveAt = new Date(Math.max(at.getTime(), Date.parse(row.valid_from)))
          return { ...factAction(row, 'invalidate', effectiveAt, reason), require_unpinned: true as const }
        })
        await commitFactActions(pipeline, this.principalFor(resident, [namespace]), targets, actions)
        archived += targets.length
      }
      const last = rows.at(-1)
      if (last === undefined || rows.length < DEFAULT_FACTS_AS_OF_LIMIT) return archived
      after = { valid_from: last.valid_from, fact_id: last.fact_id }
    }
  }

  /** @inheritdoc */
  async consolidate(
    resident: ResidentId,
    window: ConsolidationWindow,
    options?: ConsolidationOptions,
  ): Promise<ConsolidationReport> {
    this.assertOpen()
    if (window.to.getTime() <= window.from.getTime()) {
      throw new MemoryError('memory: consolidation window must have to > from', 'MEMORY_INVALID_REQUEST')
    }
    const ns = orsusScopeToNamespace(options?.scope ?? defaultScopeForResident(resident))
    const principal = this.principalFor(resident, [ns])
    const reflected = await this.pipeline.reflect(principal, { namespace: ns, force: false })
    return {
      resident,
      window,
      merged: 0,
      invalidated: [],
      decayed: 0,
      promoted: reflected.updated_models.length,
    }
  }

  /** @inheritdoc */
  async listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>> {
    return this.listFacts({ resident, limit: page.limit, after: page.after })
  }

  /** @inheritdoc */
  override async listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>> {
    this.assertOpen()
    if (!Number.isSafeInteger(query.limit) || query.limit <= 0) {
      throw new MemoryError('memory: page.limit must be a positive integer', 'MEMORY_INVALID_REQUEST')
    }
    if (query.scopes?.length === 0 || (query.pausedOnly === true && query.includePaused === false)) return { items: [] }
    const scopes = resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    if (scopes.length === 0) return { items: [] }
    const namespaces = scopes.map(orsusScopeToNamespace)
    const nowIso = new Date().toISOString()
    const recordedCutoff = query.recordedBy?.toISOString() ?? nowIso
    const validFilter = query.asOf === undefined && query.includeArchived === true
      ? { relation: 'any' as const }
      : { relation: 'at' as const, at_utc: query.asOf?.toISOString() ?? nowIso }
    const pipeline = this.pipeline
    const initial = await readProductFactControls(pipeline, this.tenantId, namespaces)
    const scoped = { tenant_id: this.tenantId, namespaces, recorded_time_cutoff: recordedCutoff }
    let after: { valid_from: string; fact_id: string } | undefined
    if (query.after !== undefined) {
      // Resolve within the authorized recording snapshot even if the anchor was unpinned or invalidated.
      const [anchor] = await pipeline.storage.listFacts({ ...scoped, fact_id: query.after, limit: 1 })
      if (anchor === undefined) {
        throw new MemoryError(`memory: unknown cursor fact ${query.after}`, 'MEMORY_FACT_NOT_FOUND', { fact: query.after })
      }
      after = { valid_from: anchor.valid_from, fact_id: anchor.fact_id }
    }
    const names = await new SpaceEntityDirectory(pipeline.storage, this.tenantId).names(namespaces, recordedCutoff)
    const rows = await names.listFacts({
      ...scoped,
      valid_time: validFilter,
      listing: {
        after,
        include_archived: query.includeArchived,
        paused: query.pausedOnly === true ? true : query.includePaused === false ? false : undefined,
        pinned_only: query.pinnedOnly,
        kinds: query.kinds,
        trust: query.trust,
        search: query.search?.trim().toLowerCase(),
        entity: query.entity?.trim().toLowerCase(),
        tags: query.tags?.map(tag => tag.toLowerCase()),
      },
      limit: query.limit + 1,
    })
    const flags = await readFencedProductFactControls(pipeline, this.tenantId, namespaces, initial, rows.map(row => row.fact_id))
    const items = rows.slice(0, query.limit).map(row => names.fact(mapFactRecordToOrsus(row, flags.get(row.fact_id))))
    const next = rows.length > query.limit ? items.at(-1)?.id : undefined
    return { items, ...(next === undefined ? {} : { next }) }
  }

  /** @inheritdoc */
  override async getFactHistory(
    resident: ResidentId,
    factId: FactId,
    scopes?: readonly MemoryScope[],
  ): Promise<MemoryFactHistory> {
    this.assertOpen()
    if (scopes?.length === 0) return { factId, versions: [] }
    const pipeline = this.pipeline
    const namespaces = scopes === undefined ? residentControlNamespaces(resident) : scopes.map(orsusScopeToNamespace)
    const initial = await readProductFactControls(pipeline, this.tenantId, namespaces)
    const revisions = await pipeline.storage.listFacts({
      tenant_id: this.tenantId, namespaces, lineage_of: factId, include_superseded: true,
    })
    const rows = visibleFactLineage(factId, revisions.filter(row => row.recorded_to === null))
    if (rows.length === 0) return { factId, versions: [] }
    const sources = await readStudioCitationSources(pipeline.storage, this.tenantId, namespaces, rows)
    const cited = new Set(rows.flatMap(row => studioSourceCitations(row.source_refs, sources))
      .map(ref => ref.observationId).filter(id => id !== undefined))
    const flags = await readFencedProductFactControls(pipeline, this.tenantId, namespaces, initial, rows.map(row => row.fact_id))
    const versions = rows.map(row => ({
      ...mapFactRecordToOrsus(row, flags.get(row.fact_id)),
      firstRecordedFrom: new Date(Math.min(...revisions.filter(revision => revision.fact_id === row.fact_id)
        .map(revision => Date.parse(revision.recorded_from)))),
    }))
    return { factId, versions, sourceObservations: citedStudioObservations(sources, cited) }
  }

  /**
   * Supersede an existing fact with an updated statement using bitemporal correction.
   * @param resident - owning resident identifier.
   * @param factId - target fact identifier to supersede.
   * @param patch - updated statement, effective time, and optional scope.
   * @returns newly committed fact version identifier.
   */
  override async updateFact(resident: ResidentId, factId: FactId, patch: MemoryFactUpdate): Promise<FactId> {
    this.assertOpen()
    const pipeline = this.pipeline
    const ns = orsusScopeToNamespace(patch.scope ?? defaultScopeForResident(resident))
    const [prior] = await readActionTargets(pipeline, this.tenantId, [ns], factId)
    const principal = this.principalFor(resident, [ns])
    const action = await editedFactAction(pipeline, principal, prior, patch, 'Edited in Orsus')
    const [updated] = await commitFactActions(pipeline, principal, [prior], [action])
    if (updated === undefined) throw new MemoryError('The fact could not be edited.', 'MEMORY_INVALID_REQUEST', { fact: factId })
    return FactId(updated.fact_id)
  }

  /** @inheritdoc */
  override async confirmFact(
    resident: ResidentId, fact: FactId, at: Date, scopes?: readonly MemoryScope[],
  ): Promise<FactId> {
    this.assertOpen()
    if (!Number.isFinite(at.getTime())) throw new MemoryError('Invalid confirmation time.', 'MEMORY_INVALID_REQUEST', { fact })
    const pipeline = this.pipeline
    const namespaces = scopes?.map(orsusScopeToNamespace) ?? [orsusScopeToNamespace(defaultScopeForResident(resident))]
    const [prior] = await pipeline.storage.getFactsByIds(this.tenantId, namespaces, [fact])
    const now = Date.now()
    if (prior === undefined || Date.parse(prior.valid_from) > now || prior.epistemic_status === 'invalidated'
      || (prior.valid_to !== null && Date.parse(prior.valid_to) <= now)) {
      throw new MemoryError('The fact is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    if (prior.valid_to !== null) {
      throw new MemoryError('A fact with a scheduled end cannot be confirmed.', 'MEMORY_INVALID_REQUEST', { fact })
    }
    if (prior.is_latest === false || prior.epistemic_status === 'superseded') {
      throw new MemoryError('The fact is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    const principal = this.principalFor(resident, [prior.namespace])
    const reason = 'Confirmed by a person in Orsus'
    // Confirming a disputed value decides its dispute, as keeping it in review does.
    const decidedAt = new Date()
    const verified = prior.epistemic_status === 'disputed' || prior.epistemic_status === 'hypothesis'
      ? await keepClaim(pipeline, principal, prior, reason, {
        action: verifiedFactAction(prior, decidedAt, reason), inherited: { fact: prior, confirm: true },
      }, await claimPeers(pipeline, prior, decidedAt), decidedAt)
      : (await commitFactActions(pipeline, principal, [prior], [verifiedFactAction(prior, at, reason)], {
        fact: prior, confirm: true,
      }))[0]
    if (verified === undefined) throw new MemoryError('The fact could not be confirmed.', 'MEMORY_INVALID_REQUEST', { fact })
    return FactId(verified.fact_id)
  }

  /** @inheritdoc */
  override async setFactPinned(
    resident: ResidentId, fact: FactId, pinned: boolean, scopes?: readonly MemoryScope[],
  ): Promise<void> {
    await this.editFactControl(resident, fact, 'pinned', pinned, undefined, scopes?.map(orsusScopeToNamespace))
  }

  /** @inheritdoc */
  override async pauseFact(
    resident: ResidentId, fact: FactId, paused: boolean, clientId?: string, scopes?: readonly MemoryScope[],
  ): Promise<void> {
    const namespaces = scopes?.map(orsusScopeToNamespace)
    await this.editFactControl(resident, fact, 'paused', paused, clientId, namespaces)
  }

  private async editFactControl(
    resident: ResidentId, fact: FactId, control: 'paused' | 'pinned', enabled: boolean, clientId = 'orsus',
    namespaces = residentControlNamespaces(resident),
  ): Promise<void> {
    this.assertOpen()
    if (namespaces.length === 0 || !await this.pipeline.storage.writeFactControl({
      tenant_id: this.tenantId,
      namespaces,
      fact_id: fact,
      control,
      enabled,
      actor_id: resident,
      client_id: clientId,
    })) {
      throw new MemoryError('The fact or its source evidence is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
  }

  /** @inheritdoc */
  override async restoreFact(
    resident: ResidentId, fact: FactId, at: Date, scopes?: readonly MemoryScope[],
  ): Promise<FactId> {
    this.assertOpen()
    if (!Number.isFinite(at.getTime())) throw new MemoryError('Invalid fact restoration time.', 'MEMORY_INVALID_REQUEST', { fact })
    const pipeline = this.pipeline
    const namespaces = scopes?.map(orsusScopeToNamespace) ?? residentControlNamespaces(resident)
    if (namespaces.length === 0) throw new MemoryError('The fact is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
    const hist = await pipeline.storage.getMemoryHistory(this.tenantId, namespaces, fact)
    const prior = hist?.versions.find((row): row is FactVersionRecord =>
      'fact_id' in row && row.fact_id === fact && row.recorded_to === null
      && (row.retention_status === 'active' || row.retention_status === 'archived'))
    if (prior === undefined || !namespaces.includes(prior.namespace) || prior.source_refs.length === 0
      || await pipeline.storage.areAnyTombstoned(this.tenantId, [fact])) {
      throw new MemoryError('The fact or its source evidence is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    const recovered = new Set(hist?.source_observations.filter(obs => obs.namespace === prior.namespace).map(obs => obs.observation_id))
    const { sourceRefs } = selectSufficientAssertionRefs(prior.source_refs, ref => !recovered.has(ref.observation_id))
    if (sourceRefs.length === 0) {
      throw new MemoryError('The fact or its source evidence is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    if (prior.retention_status === 'active' && prior.valid_to === null
      && prior.epistemic_status !== 'invalidated' && prior.epistemic_status !== 'superseded') return fact

    const scopeState = await pipeline.storage.getScopeState(this.tenantId, prior.namespace)
    const controls = await readProductFactControls(pipeline, this.tenantId, [prior.namespace], [fact])
    const pinned = controls.facts[0]?.pinned ?? prior.mandatory_constraint
    const previousBoundary = Date.parse(prior.valid_to ?? prior.valid_from)
    const effectiveAt = new Date(Math.max(at.getTime(), previousBoundary))
    // A restored value that disagrees with the current one does not replace it: both wait for a person to decide.
    const decidedAgainst = prior.qualifiers[LOST_TO_QUALIFIER] !== undefined
    const disputed = decidedAgainst && (await pipeline.storage.listFacts({
      tenant_id: this.tenantId, namespaces: [prior.namespace], slot_key: prior.slot_key, activeOnly: true,
      valid_time: { relation: 'at', at_utc: effectiveAt.toISOString() },
    })).some(row => row.fact_id !== prior.fact_id && row.epistemic_status === 'supported'
      && conflictPart(row.statement) !== conflictPart(prior.statement))
    const restoring = factAction(prior, 'update', effectiveAt, 'Restored from retained source evidence')
    const [restored] = await commitFactActions(pipeline, this.principalFor(resident, [prior.namespace]), [prior], [{
      ...restoring,
      proposition: {
        ...restoring.proposition,
        qualifiers: withoutDecision(restoring.proposition.qualifiers),
        ...(disputed ? { cardinality: 'single' as const } : {}),
      },
      source_refs: sourceRefs,
      reason_code: 'new_evidence',
      mandatory_constraint: pinned,
    }], { fact: prior, ...(disputed ? { disputed: true as const, cardinality: 'single' as const } : {}) }, scopeState.deletion_epoch)
    if (restored === undefined) {
      throw new MemoryError('The fact could not be restored.', 'MEMORY_INVALID_REQUEST', { fact })
    }
    return FactId(restored.fact_id)
  }

  /** @inheritdoc */
  override async resolveContradiction(
    resident: ResidentId, winnerFactId: FactId, loserFactIds: readonly FactId[], at: Date,
    actor: MemoryActor, scopes?: readonly MemoryScope[],
  ): Promise<void> {
    this.assertOpen()
    const pipeline = this.pipeline
    const namespaces = scopes?.map(orsusScopeToNamespace) ?? [orsusScopeToNamespace(defaultScopeForResident(resident))]
    const [winner, ...losers] = await readActionTargets(
      pipeline, this.tenantId, namespaces, winnerFactId, [...new Set(loserFactIds)],
    )
    if (winner.cardinality !== 'single' || losers.length === 0 || losers.some(row => row.namespace !== winner.namespace
      || row.fact_id === winner.fact_id || row.cardinality !== 'single' || row.subject_id !== winner.subject_id
      || row.predicate !== winner.predicate)) {
      throw new MemoryError('Choose conflicting facts in one scope.', 'MEMORY_INVALID_REQUEST')
    }
    if (actor.kind === 'agent' && [winner, ...losers].some(row => row.epistemic_status === 'disputed')) {
      throw new MemoryError('Only a person can decide which disputed value is true.', 'MEMORY_FORBIDDEN', { fact: winnerFactId })
    }
    const reason = 'Superseded during contradiction resolution'
    const withdrawals = losers.map(row => losingAction(row, at, reason, winner.statement))
    const principal = this.principalFor(resident, [winner.namespace])
    if (winner.epistemic_status !== 'disputed') {
      await commitFactActions(pipeline, principal, losers, withdrawals)
      return
    }
    const kept = keptFactCommit(winner, at, reason)
    await commitFactActions(pipeline, principal, [...losers, winner], [...withdrawals, kept.action], kept.inherited)
  }

  /** @inheritdoc */
  override async listEntitySummaries(query: MemoryEntitySummaryQuery = {}): Promise<readonly MemoryEntitySummary[]> {
    this.assertOpen()
    return new SpaceEntityDirectory(this.pipeline.storage, this.tenantId).summaries(query)
  }

  /** @inheritdoc */
  override async listEntityAliases(scopeId: string): Promise<readonly MemoryEntityAlias[]> {
    this.assertOpen()
    return new SpaceEntityDirectory(this.pipeline.storage, this.tenantId).aliases(scopeId)
  }

  /** @inheritdoc */
  override async mergeEntities(scopeId: string, canonicalName: string, aliasNames: readonly string[]): Promise<number> {
    this.assertOpen()
    return new SpaceEntityDirectory(this.pipeline.storage, this.tenantId).merge(scopeId, canonicalName, aliasNames)
  }

  /** @inheritdoc */
  override async updateEntitySummary(
    scopeId: string, entityName: string, patch: MemoryEntitySummaryPatch,
  ): Promise<MemoryEntitySummary> {
    this.assertOpen()
    const pipeline = this.pipeline
    const namespace = orsusScopeToNamespace({ layer: 'space', id: scopeId })
    const principal = { ...this.principalFor(ResidentId(`space:${scopeId}`), [namespace]), actor_type: 'user' as const }
    const directory = new SpaceEntityDirectory(pipeline.storage, this.tenantId)
    return directory.update(scopeId, entityName, patch, (profile, expectedScopeEpoch) => {
      const eventId = randomUUID()
      return commitStructuredBackingObservation(pipeline, principal, {
        idempotency_key: eventId, namespace, session_id: `entity:${scopeId}`,
        source_id: 'orsus-entity-profile', source_event_id: eventId, event_time: profile.updatedAt,
        speaker_id: principal.principal_id, speaker_role: 'user', source_kind: 'imported_record',
        content: `${profile.entityName}\n${profile.summary}`,
        metadata: {
          orsus_write_origin: 'declared_write', entity_type: profile.entityType, mention_count: profile.mentionCount,
        },
      }, { expectedScopeEpoch, recordedAt: profile.updatedAt, projectSources: false })
    })
  }

  /** @inheritdoc */
  override async recordEdge(write: MemoryEdgeWrite): Promise<MemoryEdgeId> {
    this.assertOpen()
    const storage = this.pipeline.storage
    const namespace = orsusScopeToNamespace(write.scope ?? defaultScopeForResident(write.resident))
    const source = write.sourceEntity.trim()
    const label = write.relation.trim()
    const target = write.targetEntity.trim()
    const weight = write.weight ?? 1
    if (source.length === 0 || label.length === 0 || target.length === 0 || !Number.isFinite(weight) || weight < 0) {
      throw new MemoryError('memory: an edge requires two entity names, a relation, and a nonnegative weight', 'MEMORY_INVALID_REQUEST')
    }
    const end = write.validTo?.getTime()
    const start = write.validFrom.getTime()
    if (!Number.isFinite(start) || (end !== undefined && (!Number.isFinite(end) || end <= start))) {
      throw new MemoryError('memory: the edge validity interval is invalid', 'MEMORY_INVALID_INTERVAL')
    }
    const factId = write.factId
    const history = factId === undefined ? null : await storage.getMemoryHistory(this.tenantId, [namespace], factId)
    const fact = history?.versions.find((version): version is FactVersionRecord =>
      'fact_id' in version && version.namespace === namespace && version.retention_status === 'active' && version.recorded_to === null)
    if (factId !== undefined) {
      const authorized = new Set(history?.source_observations.filter(observation => observation.namespace === namespace)
        .map(observation => observation.observation_id))
      if (fact === undefined || fact.source_refs.some(ref => !authorized.has(ref.observation_id))) {
        throw new MemoryError('memory: the edge fact and its sources must be retained in the same scope', 'MEMORY_FACT_NOT_FOUND')
      }
    }

    const edgeId = MemoryEdgeId(`edge_${randomUUID().replaceAll('-', '')}`)
    const relation = label === 'contradicts' || label === 'supersedes' || label === 'supports' ? label : 'related_to'
    await storage.getScopeState(this.tenantId, namespace)
    await storage.saveGraphEdge({
      edge_id: edgeId,
      tenant_id: this.tenantId,
      namespace,
      source_id: source,
      target_id: target,
      relation,
      label,
      fact_id: factId,
      multi_valued: write.multiValued,
      weight,
      valid_from: write.validFrom.toISOString(),
      valid_to: write.validTo?.toISOString() ?? null,
      recorded_from: new Date().toISOString(),
      recorded_to: null,
      epistemic_status: 'supported',
      retention_status: 'active',
      source_refs: fact?.source_refs ?? [],
    })
    return edgeId
  }

  /** @inheritdoc */
  override async invalidateEdge(
    resident: ResidentId,
    edgeId: MemoryEdgeId,
    at: Date,
    _reason?: string,
    scopes?: readonly MemoryScope[],
  ): Promise<void> {
    this.assertOpen()
    if (!Number.isFinite(at.getTime())) {
      throw new MemoryError('memory: the edge invalidation time is invalid', 'MEMORY_INVALID_INTERVAL')
    }
    const authorized = scopes ?? [defaultScopeForResident(resident)]
    const found = await this.pipeline.storage.invalidateGraphEdge({
      tenant_id: this.tenantId,
      namespaces: authorized.map(orsusScopeToNamespace),
      edge_id: edgeId,
      invalidated_at: at.toISOString(),
      recorded_at: new Date().toISOString(),
    })
    if (!found) {
      throw new MemoryError(`memory: edge ${edgeId} not found`, 'MEMORY_FACT_NOT_FOUND')
    }
  }

  /** @inheritdoc */
  override async listEdges(resident: ResidentId, query: MemoryEdgeQuery): Promise<readonly MemoryEdge[]> {
    this.assertOpen()
    const namespaces = resolveScopeChain(resident, query.scope, query.scopes, query.layers).map(orsusScopeToNamespace)
    const entity = query.entity?.trim().toLowerCase()
    const asOf = query.asOf === undefined ? undefined : new Date(query.asOf)
    const cutoff = query.recordedBy === undefined ? asOf ?? new Date() : new Date(query.recordedBy)
    if (!Number.isFinite(cutoff.getTime()) || (asOf !== undefined && !Number.isFinite(asOf.getTime()))) {
      throw new MemoryError('memory: the edge query time is invalid', 'MEMORY_INVALID_INTERVAL')
    }
    if (query.limit <= 0 || namespaces.length === 0) return []
    const { storage } = this.pipeline
    const names = await new SpaceEntityDirectory(storage, this.tenantId).names(namespaces, cutoff.toISOString())
    const out: MemoryEdge[] = []
    const seenEdgeIds = new Set<string>()
    const seenFactPairs = new Set<string>()
    type Candidate = Awaited<ReturnType<MemoryStoragePort['listGraphEdgePage']>>['rows'][number]
    const append = (edge: Candidate) => {
      const sourceEntity = names.resolve(edge.namespace, edge.source_id)
      const targetEntity = names.resolve(edge.namespace, edge.target_id)
      if (sourceEntity === targetEntity && edge.source_id !== edge.target_id) return
      if (entity) {
        const filter = names.resolve(edge.namespace, entity).toLowerCase()
        if (sourceEntity.toLowerCase() !== filter && targetEntity.toLowerCase() !== filter) return
      }
      const relation = 'edge_id' in edge ? edge.label ?? edge.relation : edge.relation_label
      const pair = `${edge.fact_id}|${edge.source_id.toLowerCase()}|${relation.toLowerCase()}|${edge.target_id.toLowerCase()}`
      const key = `${edge.namespace}|${pair}`
      if (!('edge_id' in edge)) {
        if (seenFactPairs.has(key)) return
        const id = MemoryEdgeId(`inc_${sha256Hex(key).slice(0, 18)}`)
        if (seenEdgeIds.has(id)) return
        seenFactPairs.add(key)
        seenEdgeIds.add(id)
        out.push({
          id,
          scope: namespaceToOrsusScope(edge.namespace),
          sourceEntity,
          relation,
          targetEntity,
          factId: FactId(edge.fact_id),
          weight: 1,
          validFrom: new Date(edge.valid_from),
          ...(edge.valid_to === null ? {} : { validTo: new Date(edge.valid_to) }),
          recordedAt: new Date(edge.recorded_from),
        })
        return
      }
      if (edge.label === undefined && (isInternalPipelineObjectId(edge.source_id) || isInternalPipelineObjectId(edge.target_id))) return
      const validFrom = new Date(edge.valid_from ?? edge.recorded_from)
      const validTo = edge.valid_to === null ? undefined : new Date(edge.valid_to)
      const invalidationRecorded = edge.invalidation_recorded_at ?? edge.recorded_to ?? undefined
      const invalidationKnown = invalidationRecorded === undefined || Date.parse(invalidationRecorded) <= cutoff.getTime()
      const invalidated = edge.invalidated_at
        ?? (edge.epistemic_status === 'superseded' || edge.epistemic_status === 'invalidated' ? edge.valid_to ?? edge.recorded_from : undefined)
      const invalidatedAt = invalidated === undefined || !invalidationKnown ? undefined : new Date(invalidated)
      const declaredValidTo = invalidated !== undefined && edge.invalidated_at === undefined && !invalidationKnown ? undefined : validTo
      if (asOf !== undefined && (validFrom > asOf
        || (declaredValidTo !== undefined && declaredValidTo <= asOf)
        || (invalidatedAt !== undefined && invalidatedAt <= asOf))) return
      if (asOf === undefined && query.includeInvalidated !== true && invalidatedAt !== undefined) return
      const item: MemoryEdge = {
        id: MemoryEdgeId(edge.edge_id),
        scope: namespaceToOrsusScope(edge.namespace),
        sourceEntity,
        relation: edge.label ?? edge.relation,
        targetEntity,
        ...(edge.fact_id === undefined ? {} : { factId: FactId(edge.fact_id) }),
        ...(edge.multi_valued === undefined ? {} : { multiValued: edge.multi_valued }),
        weight: edge.weight,
        validFrom,
        ...(declaredValidTo === undefined ? {} : { validTo: declaredValidTo }),
        recordedAt: new Date(edge.recorded_from),
        ...(invalidatedAt === undefined ? {} : { invalidatedAt }),
        ...(invalidatedAt === undefined || invalidationRecorded === undefined
          ? {}
          : { invalidationRecordedAt: new Date(invalidationRecorded) }),
      }
      seenEdgeIds.add(edge.edge_id)
      if (edge.fact_id !== undefined) seenFactPairs.add(key)
      out.push(item)
    }
    const input = {
      tenant_id: this.tenantId,
      namespaces,
      entity: entity && names.hasAliases(entity) ? undefined : entity,
      valid_at: asOf?.toISOString(),
      recorded_time_cutoff: cutoff.toISOString(),
      limit: query.limit,
    }
    // Authored labels take precedence over matching V9 pairs. Exhaust recording-time ties before sorting by public ID.
    for (const source of ['authored', 'incidence'] as const) {
      for (let offset = 0; ; offset += query.limit) {
        const page = await storage.listGraphEdgePage({ ...input, source, offset })
        for (const edge of page.rows) append(edge)
        out.sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime() || compareStringsDeterministic(a.id, b.id))
        if (out.length > query.limit) out.length = query.limit
        if (page.nextRecordedAt === undefined) break
        const last = out[query.limit - 1]
        if (last !== undefined && Date.parse(page.nextRecordedAt) < last.recordedAt.getTime()) break
      }
    }
    return out
  }

  /** @inheritdoc */
  override async listEpisodes(resident: ResidentId, query: MemoryEpisodeQuery): Promise<readonly MemoryEpisodeItem[]> {
    this.assertOpen()
    const scopes = resolveScopeChain(resident, query.scope, query.scopes, query.layers)
    const namespaces = scopes.map(orsusScopeToNamespace)
    const rows = await this.pipeline.storage.listEpisodes(this.tenantId, namespaces, query.limit)
    return rows.map((ep, idx) => ({
      id: EpisodeId(ep.episode_id),
      session: SessionId(ep.session_id),
      fromSeq: ep.start_seq,
      toSeq: ep.end_seq,
      summary: ep.summary,
      trust: 'internal',
      recordedAt: new Date(ep.created_at),
      score: Math.max(0.01, 1 - idx * 0.01),
      untrustedMarker: false,
    }))
  }

  /** @inheritdoc */
  override async recordProcedure(write: ProcedureWrite): Promise<ProcedureId> {
    this.assertOpen()
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    const ns = orsusScopeToNamespace(scope)
    const nowIso = new Date().toISOString()
    const procId = ProcedureId(`proc_${randomUUID().replaceAll('-', '').slice(0, 18)}`)
    const record: ProceduralMemoryRecord = {
      procedure_id: String(procId),
      revision: 1,
      tenant_id: this.tenantId,
      namespace: ns,
      goal_type: write.name,
      preconditions: [`skill:${write.skill}`],
      environment_fingerprint: 'orsus-default',
      tool_contract: {},
      steps: write.description.split(/\r?\n/u).filter(step => step.trim().length > 0),
      postconditions: [],
      failure_signals: [],
      recovery: [],
      support_runs: [`${write.source.session}:${write.source.seq}`],
      counterexamples: [],
      validation_status: 'candidate',
      validated_by_principal_id: null,
      cost_estimate: { estimated_tokens: 0, estimated_ms: 0, source: 'manual' },
      policy_requirements: [],
      retention_status: 'active',
      created_at: nowIso,
      updated_at: nowIso,
    }
    await this.pipeline.storage.saveProcedure(record)
    this.procedureMeta.set(String(procId), {
      id: procId,
      resident: write.resident,
      scope,
      name: write.name,
      skill: write.skill,
      description: write.description,
      source: write.source,
      trust: write.trust,
      successes: 0,
      failures: 0,
      recordedAt: new Date(nowIso),
    })
    return procId
  }

  /** @inheritdoc */
  override async recordProcedureOutcome(
    _resident: ResidentId,
    procedure: ProcedureId,
    outcome: ProcedureOutcome,
    at: Date,
  ): Promise<void> {
    this.assertOpen()
    const meta = this.procedureMeta.get(String(procedure))
    if (meta === undefined) {
      throw new MemoryError(`memory: procedure ${procedure} not found`, 'MEMORY_PROCEDURE_NOT_FOUND')
    }
    if (outcome === 'success') meta.successes += 1
    else meta.failures += 1
    meta.lastOutcomeAt = at
    await Promise.resolve()
  }

  /** @inheritdoc */
  override async listProcedures(resident: ResidentId, query: ProcedureQuery): Promise<readonly MemoryProcedure[]> {
    this.assertOpen()
    const ns = orsusScopeToNamespace(defaultScopeForResident(resident))
    const stored = await this.pipeline.storage.listProcedures({
      tenant_id: this.tenantId,
      namespaces: [ns],
      include_unvalidated: true,
    })
    const results: MemoryProcedure[] = []
    for (const proc of stored) {
      const meta = this.procedureMeta.get(proc.procedure_id)
      const skill = meta?.skill ?? proc.preconditions.find(p => p.startsWith('skill:'))?.slice(6) ?? proc.goal_type
      if (query.skill !== undefined && skill !== query.skill) continue
      results.push({
        id: ProcedureId(proc.procedure_id),
        resident,
        scope: namespaceToOrsusScope(proc.namespace),
        name: meta?.name ?? proc.goal_type,
        skill,
        description: meta?.description ?? proc.steps.join('; '),
        source: meta?.source ?? { session: SessionId('procedure'), seq: 0 },
        trust: meta?.trust ?? (proc.validation_status === 'in_use' ? 'verified' : 'internal'),
        successes: meta?.successes ?? proc.support_runs.length,
        failures: meta?.failures ?? proc.counterexamples.length,
        ...(meta?.lastOutcomeAt === undefined ? {} : { lastOutcomeAt: meta.lastOutcomeAt }),
        recordedAt: new Date(proc.created_at),
      })
    }
    return results.slice(0, query.limit)
  }

  /** @inheritdoc */
  override async hasCurrentFact(resident: ResidentId, fact: FactId): Promise<boolean> {
    this.assertOpen()
    const namespace = orsusScopeToNamespace(defaultScopeForResident(resident))
    const at = new Date().toISOString()
    const [row] = await this.pipeline.storage.getFactsByIds(this.tenantId, [namespace], [fact], {
      snapshot: { valid_at_utc: at, recorded_at_utc: at },
    })
    return row !== undefined
  }

  private async loadStoredExtractionReceipt(
    pipeline: MemoryPipeline, extractionId: string,
    namespace: QualifiedNamespace,
  ): Promise<StoredExtractionReceipt | null> {
    const sessionId = `__extraction_receipt__:${extractionId}`
    const rows = await pipeline.storage.listSessionObservations(this.tenantId, namespace, sessionId, 1, 5)
    for (const obs of rows) {
      const parsed = parseStoredExtractionReceipt(obs.metadata['extraction_receipt'])
      if (parsed !== null) return parsed
    }
    return null
  }

  /**
   * Commit a Resident extraction and persist its verification receipt.
   * @param input - Evidence and memory records selected by the Resident extraction.
   * @returns Receipt for the original or matching retried extraction.
   */
  override async commitExtraction(input: MemoryExtraction): Promise<MemoryExtractionReceipt> {
    this.assertOpen()
    const pipeline = this.pipeline
    const extraction = structuredClone(input)
    const scope = extraction.episode.scope ?? defaultScopeForResident(extraction.episode.resident)
    const ns = orsusScopeToNamespace(scope)
    const key = `${ns}|${extraction.id}`
    const previous = this.extractionCommits.get(key)
    const pending = (async () => {
      // A later caller must compare its own input against the durable receipt.
      if (previous !== undefined) await previous.catch(() => undefined)
      return this.commitExtractionInOrder(pipeline, extraction, scope, ns)
    })()
    this.extractionCommits.set(key, pending)
    try {
      return await pending
    } finally {
      if (this.extractionCommits.get(key) === pending) this.extractionCommits.delete(key)
    }
  }

  private async commitExtractionInOrder(
    pipeline: MemoryPipeline, extraction: MemoryExtraction, scope: MemoryScope, ns: QualifiedNamespace,
  ): Promise<MemoryExtractionReceipt> {
    const factsToCheck: readonly { readonly trust: Trust }[] = extraction.facts
    if (factsToCheck.some(fact => fact.trust !== 'untrusted')) {
      throw new MemoryError('memory: extraction facts must have untrusted trust', 'MEMORY_INVALID_REQUEST')
    }
    this.knownNamespaces.add(ns)
    const digest = computeExtractionDigest(extraction)
    const existing = await this.loadStoredExtractionReceipt(pipeline, String(extraction.id), ns)
    if (existing !== null) {
      if (existing.resident === String(extraction.episode.resident) && matchesStoredExtractionDigest(existing, extraction)) {
        if (await this.hasLiveExtractionEvidence(pipeline, existing, ns)) return { facts: existing.factIds.map(FactId) }
        throw new MemoryError('memory: extraction source has been withdrawn', 'MEMORY_INVALID_REQUEST')
      }
      throw new MemoryError(
        `memory: extraction "${extraction.id}" already has different input`,
        'MEMORY_INVALID_REQUEST',
      )
    }

    if (extraction.evidence !== undefined) return this.commitSourceBackedExtraction(pipeline, extraction, scope, ns, digest)

    await this.recordEpisodeWithPipeline(pipeline, extraction.episode)
    const writtenFacts: FactId[] = []
    for (let idx = 0; idx < extraction.facts.length; idx += 1) {
      const item = extraction.facts[idx]
      if (item === undefined) continue
      const factId = await this.rememberWithPipeline(pipeline, {
        ...item,
        resident: extraction.episode.resident,
        ...(item.scope === undefined && extraction.episode.scope !== undefined ? { scope: extraction.episode.scope } : {}),
        source: { session: extraction.episode.session, seq: extraction.episode.toSeq + idx },
        trust: item.trust,
      }, 'derived_receipt')
      writtenFacts.push(factId)
    }

    const receipt: StoredExtractionReceipt = {
      id: String(extraction.id),
      resident: String(extraction.episode.resident),
      digest,
      digestVersion: EXTRACTION_DIGEST_VERSION,
      session: String(extraction.episode.session),
      fromSeq: extraction.episode.fromSeq,
      toSeq: extraction.episode.toSeq,
      summary: extraction.episode.summary,
      commitmentsJson: encodeCanonicalCommitments(extraction.episode.commitments),
      factIds: writtenFacts.map(String),
    }

    const principal = this.principalFor(extraction.episode.resident, [ns])
    await commitStructuredBackingObservation(pipeline, principal, {
      idempotency_key: `extraction-receipt:${extraction.id}`,
      namespace: ns,
      session_id: `__extraction_receipt__:${extraction.id}`,
      source_id: 'orsus-extraction-receipt',
      source_event_id: String(extraction.id),
      speaker_id: 'system',
      speaker_role: 'system',
      source_kind: 'agent_output',
      content: extraction.episode.summary,
      metadata: { extraction_receipt: receipt },
    })
    return { facts: writtenFacts }
  }

  private async assertExtractionIntent(
    pipeline: MemoryPipeline, principal: PrincipalContext, ns: QualifiedNamespace, id: string, digest: string,
  ): Promise<void> {
    const sessionId = `__extraction_receipt__:${id}`
    const sourceId = 'orsus-extraction-intent'
    await commitStructuredBackingObservation(pipeline, principal, {
      idempotency_key: `extraction-intent:${id}`,
      namespace: ns,
      session_id: sessionId,
      source_id: sourceId,
      source_event_id: id,
      speaker_id: principal.principal_id,
      speaker_role: 'system',
      source_kind: 'agent_output',
      content: '',
      metadata: { resident_extraction_digest: digest },
    })
    const [intent] = await pipeline.storage.listSessionObservations(this.tenantId, ns, sessionId, 1, 1)
    if (intent?.source_id !== sourceId || intent.metadata['resident_extraction_digest'] !== digest) {
      throw new MemoryError('memory: Resident extraction already has different input', 'MEMORY_INVALID_REQUEST')
    }
  }

  private async hasLiveExtractionEvidence(
    pipeline: MemoryPipeline, receipt: StoredExtractionReceipt, ns: QualifiedNamespace,
  ): Promise<boolean> {
    if (receipt.observationIds === undefined || receipt.episodeId === undefined) return true
    if (await pipeline.storage.areAnyTombstoned(this.tenantId, [...receipt.factIds, receipt.episodeId])) return false
    const observations = await pipeline.storage.getObservationsByIds(this.tenantId, receipt.observationIds)
    const episode = await pipeline.storage.getEpisode(this.tenantId, receipt.episodeId)
    return observations.length === receipt.observationIds.length
      && observations.every(observation => observation.namespace === ns && observation.session_id === receipt.session)
      && episode?.namespace === ns
      && episode.session_id === receipt.session
  }

  /** @inheritdoc */
  override async backfillWorkspaceMemory(options: MemoryBackfillOptions = {}): Promise<MemoryBackfillResult> {
    if (this.workStorageReady !== undefined) await this.workStorageReady()
    this.assertOpen()
    const pipeline = this.pipeline
    return syncWorkspaceSources(pipeline, options, (scope, session) => {
      const namespace = orsusScopeToNamespace(scope)
      const resident = ResidentId(`${scope.layer}:${scope.id}`)
      this.knownNamespaces.add(namespace)
      return {
        namespace,
        principal: this.principalFor(resident, [namespace]),
        adopted: () => this.onSessionSourcesAdopted?.(session, resident, scope),
      }
    }, () => {
      this.assertOpen()
      if (pipeline !== this.pipeline) throw new MemoryError('Memory storage changed. Retry the sync.', 'MEMORY_INVALID_REQUEST')
    })
  }

  /** @inheritdoc */
  override async hasIngestionWatermarks(spaceId?: string): Promise<boolean> {
    this.assertOpen()
    const pipeline = this.pipeline
    const namespaces = spaceId === undefined ? this.knownNamespaces : [orsusScopeToNamespace({ layer: 'space', id: spaceId })]
    for (const namespace of namespaces) {
      if (!namespace.startsWith('team:')) continue
      const session = `orsus-workspace:${namespace.slice('team:'.length)}`
      const [first] = await pipeline.storage.listSessionObservations(this.tenantId, namespace, session, 1, 1)
      if (first?.source_id === 'orsus-workspace') return true
    }
    return false
  }

  /** @inheritdoc */
  override async adoptWorkSessionSources(
    resident: ResidentId, session: SessionId, sources: readonly MemoryWorkSessionSource[], projectSources: boolean,
  ): Promise<void> {
    if (this.workStorageReady !== undefined) await this.workStorageReady()
    this.assertOpen()
    const pipeline = this.pipeline
    const scope = defaultScopeForResident(resident)
    const namespace = orsusScopeToNamespace(scope)
    const principal = this.principalFor(resident, [namespace])
    const committed = await this.commitOriginalWorkSources(pipeline, principal, namespace, session, sources, {
      skipRevoked: true,
      projectSources,
    })
    if (committed.length > 0 && projectSources) {
      this.onSessionSourcesAdopted?.(session, resident, scope)
    }
  }

  /** @inheritdoc */
  override async retainConversationTurn(
    scope: MemoryScope, session: SessionId, sources: readonly MemoryExtractionSource[],
  ): Promise<void> {
    if (this.workStorageReady !== undefined) await this.workStorageReady()
    this.assertOpen()
    const pipeline = this.pipeline
    const namespace = orsusScopeToNamespace(scope)
    const owner = ResidentId(scope.layer === 'agent' ? scope.id : `${scope.layer}:${scope.id}`)
    const committed = await this.commitOriginalWorkSources(pipeline, this.principalFor(owner, [namespace]), namespace, session, sources, {
      skipRevoked: true,
      projectSources: true,
    })
    if (committed.length > 0) this.onSessionSourcesAdopted?.(session, owner, scope)
  }

  private async commitOriginalWorkSources(
    pipeline: MemoryPipeline, principal: PrincipalContext, namespace: QualifiedNamespace, session: SessionId,
    sources: readonly MemoryWorkSessionSource[],
    options: { readonly skipRevoked: boolean; readonly projectSources: boolean } = { skipRevoked: false, projectSources: false },
  ): Promise<readonly ObservationRecord[]> {
    const observations: ObservationRecord[] = []
    if (sources.length === 0) return observations
    const { deletion_epoch: deletionEpoch } = await pipeline.storage.getScopeState(this.tenantId, namespace)
    this.knownNamespaces.add(namespace)
    for (const source of sources) {
      const sourceEventId = JSON.stringify([session, source.seq])
      const originalSourceId = `orsus-session:${sourceEventId}`
      const recordedAt = source.at.toISOString()
      if (pipeline !== this.pipeline) throw new MemoryError('Memory storage changed. Retry the write.', 'MEMORY_INVALID_REQUEST')
      try {
        const observation = await commitStructuredBackingObservation(pipeline, principal, {
          idempotency_key: originalSourceId,
          namespace,
          session_id: session,
          source_id: CONVERSATION_SOURCE_ID,
          source_event_id: sourceEventId,
          original_source_id: originalSourceId,
          evidence_family_id: originalSourceId,
          event_time: recordedAt,
          time_quality: 'verified_clock',
          speaker_id: source.role === 'assistant' ? principal.principal_id : source.speaker,
          speaker_role: source.role,
          source_kind: source.role === 'tool' ? 'tool_result' : source.role === 'assistant' ? 'agent_output' : 'direct_statement',
          ...(source.role === 'tool' ? { tool_call_id: source.toolCallId } : {}),
          content: source.text,
          metadata: {
            session_event_seq: source.seq,
            ...(source.speakerIdentityKind === undefined ? {} : { speaker_identity_kind: source.speakerIdentityKind }),
            ...(source.ownTextStart === undefined ? {} : { own_text_start: source.ownTextStart }),
          },
        }, { expectedScopeEpoch: deletionEpoch, recordedAt, projectSources: options.projectSources })
        observations.push(observation)
      } catch (error) {
        if (!(error instanceof MemoryPipelineError || error instanceof EmbeddedMemoryError) || error.code !== 'SOURCE_REVOKED') {
          throw error
        }
        if (!options.skipRevoked) {
          throw new MemoryError('memory: Resident extraction source has been withdrawn', 'MEMORY_INVALID_REQUEST')
        }
      }
    }
    return observations
  }

  private async commitSourceBackedExtraction(
    pipeline: MemoryPipeline, extraction: MemoryExtraction, scope: MemoryScope, ns: QualifiedNamespace, digest: string,
  ): Promise<MemoryExtractionReceipt> {
    const { episode, evidence, facts } = extraction
    if (evidence === undefined) throw new Error('Resident source evidence is required.')
    const { sources, factSourceSeqs } = evidence
    const unique = new Set(sources.map(source => source.seq))
    if (scope.layer !== 'agent' || scope.id !== episode.resident
      || sources.length === 0 || factSourceSeqs.length !== facts.length || unique.size !== sources.length
      || sources.some(source => !Number.isSafeInteger(source.seq) || source.seq < episode.fromSeq
        || source.seq > episode.toSeq || source.text.trim() === '')
      || factSourceSeqs.some(seqs => seqs.length === 0 || seqs.some(seq => !unique.has(seq)))
      || facts.some(fact => fact.scope !== undefined && orsusScopeToNamespace(fact.scope) !== ns)) {
      throw new MemoryError('memory: invalid or foreign Resident extraction source evidence', 'MEMORY_INVALID_REQUEST')
    }

    const principal = this.principalFor(episode.resident, [ns])
    const id = String(extraction.id)
    await this.assertExtractionIntent(pipeline, principal, ns, id, digest)
    const session = String(episode.session)
    const episodeId = `ep_${sha256Hex(JSON.stringify(['orsus-resident-extraction', this.tenantId, ns, id])).slice(0, 32)}`
    const ordered = [...sources].sort((a, b) => a.seq - b.seq)
    const observations = await this.commitOriginalWorkSources(pipeline, principal, ns, episode.session, ordered)
    const refs = new Map<number, SourceRef>()
    for (const [index, observation] of observations.entries()) {
      const source = ordered[index]
      if (source === undefined) throw new Error('Stored Resident source has no matching input')
      refs.set(source.seq, {
        observation_id: observation.observation_id,
        start: 0,
        end: codePointLength(observation.content ?? ''),
        source_content_hash: observation.content_sha256,
        original_source_id: observation.original_source_id,
        evidence_family_id: observation.evidence_family_id,
        required_for_derivation: true,
      })
    }
    const observationIds = observations.map(observation => observation.observation_id)
    if ((await pipeline.storage.getObservationsByIds(this.tenantId, observationIds, [ns])).length !== observationIds.length) {
      throw new MemoryError('memory: Resident extraction source has been withdrawn', 'MEMORY_INVALID_REQUEST')
    }
    const allRefs = [...refs.values()]
    const prior = await pipeline.storage.getEpisode(this.tenantId, episodeId)
    if (prior === null) {
      await this.storeEpisode(
        pipeline, episode, ns, episodeId, allRefs, observations[0]?.event_time ?? null, observations.at(-1)?.event_time ?? null,
      )
    } else if (prior.namespace !== ns || prior.summary !== episode.summary
      || JSON.stringify(prior.observation_ids) !== JSON.stringify(observationIds)) {
      throw new MemoryError('memory: Resident extraction episode changed during retry', 'MEMORY_INVALID_REQUEST')
    }

    const writes = facts.map((item, ordinal) => {
      const seqs = factSourceSeqs[ordinal]
      const firstSeq = seqs?.[0]
      if (firstSeq === undefined) throw new Error('Validated Resident fact has no source sequence.')
      const selected = [...new Set(seqs)].map((seq) => {
        const ref = refs.get(seq)
        if (ref === undefined) throw new Error('Validated Resident fact references a missing source sequence.')
        return ref
      })
      const write: MemoryWrite = { ...item, resident: episode.resident, source: { session: episode.session, seq: firstSeq } }
      const factId = `fact_${sha256Hex(JSON.stringify(['resident-extraction', this.tenantId, ns, id, ordinal])).slice(0, 32)}`
      return { factId, write, action: this.buildBackedFact(write, scope, selected, digest, ordinal) }
    })
    // A planned fact that restates an earlier one is stored as that fact, whose ID replaces the planned one.
    const factIds = writes.map(write => write.factId)
    if (await pipeline.storage.areAnyTombstoned(this.tenantId, factIds)) {
      throw new MemoryError('memory: Resident extraction fact has been withdrawn', 'MEMORY_INVALID_REQUEST')
    }
    const missing = []
    for (const write of writes) {
      const priorRows = await pipeline.storage.listFacts({
        tenant_id: this.tenantId, namespaces: [ns], fact_id: write.factId, include_superseded: true,
      })
      if (priorRows.length === 0) {
        missing.push(write)
      } else if (!priorRows.some(fact => fact.qualifiers['resident_extraction_digest'] === digest)) {
        throw new MemoryError('memory: source-backed extraction changed during retry', 'MEMORY_INVALID_REQUEST')
      }
    }
    const storedIds = new Map<(typeof writes)[number] | undefined, string>()
    if (missing.length > 0) {
      const result = await proposeStructuredFacts(
        pipeline, principal, { namespace: ns, actions: missing.map(write => write.action) },
        missing.map(({ factId }) => ({ factId, passageId: undefined })),
      )
      if (result.committed_facts.length !== missing.length) {
        throw new MemoryError('memory: Resident extraction did not commit every fact', 'MEMORY_INVALID_REQUEST')
      }
      // Stores return one revision per new-fact action, in action order.
      for (const [index, fact] of result.committed_facts.entries()) storedIds.set(missing[index], fact.fact_id)
    }
    for (const [index, planned] of writes.entries()) {
      const factId = storedIds.get(planned) ?? planned.factId
      factIds[index] = factId
      await this.recordBackedFactRelations(pipeline, planned.write, scope, FactId(factId))
    }

    const receipt: StoredExtractionReceipt = {
      id, resident: String(episode.resident), digest, digestVersion: EXTRACTION_DIGEST_VERSION, session,
      fromSeq: episode.fromSeq, toSeq: episode.toSeq, factIds,
      episodeId, observationIds,
    }
    if (!await this.hasLiveExtractionEvidence(pipeline, receipt, ns)) {
      throw new MemoryError('memory: Resident extraction source has been withdrawn', 'MEMORY_INVALID_REQUEST')
    }
    await commitStructuredBackingObservation(pipeline, principal, {
      idempotency_key: `extraction-receipt:${id}`,
      namespace: ns,
      session_id: `__extraction_receipt__:${id}`,
      source_id: 'orsus-extraction-receipt',
      source_event_id: id,
      speaker_id: String(episode.resident),
      speaker_role: 'system',
      source_kind: 'agent_output',
      content: '',
      metadata: { extraction_receipt: receipt },
    })
    return { facts: factIds.map(FactId) }
  }

  /**
   * Host-only verification of a committed extraction receipt (`ctx.memoryExtractionEvidence`).
   * Missing, foreign-resident, or unreceipted extractions return `false`; same-resident mismatches throw
   * `MEMORY_EXTRACTION_INCONSISTENT`.
   * @param expected - extraction reconstructed from retained maintenance Session and job.
   * @returns whether the exact resident extraction is durably stored and consistent.
   */
  async verifyCommittedExtraction(expected: MemoryExtraction): Promise<boolean> {
    this.assertOpen()
    const pipeline = this.pipeline
    const scope = expected.episode.scope ?? defaultScopeForResident(expected.episode.resident)
    const ns = orsusScopeToNamespace(scope)
    const stored = await this.loadStoredExtractionReceipt(pipeline, String(expected.id), ns)
    if (stored === null) return false
    if (stored.resident !== String(expected.episode.resident) || !await this.hasLiveExtractionEvidence(pipeline, stored, ns)) return false

    const expectedCommitmentsJson = encodeCanonicalCommitments(expected.episode.commitments)
    const matches = matchesStoredExtractionDigest(stored, expected)
      && stored.session === String(expected.episode.session)
      && stored.fromSeq === expected.episode.fromSeq
      && stored.toSeq === expected.episode.toSeq
      && (stored.episodeId !== undefined || (
        stored.summary === expected.episode.summary && stored.commitmentsJson === expectedCommitmentsJson
      ))
      && stored.factIds.length === expected.facts.length
      // Two extracted facts that restate one claim are stored under one ID.
      && stored.factIds.every(id => id.trim().length > 0)

    if (!matches) {
      throw new MemoryError(
        `memory-pipeline: committed extraction "${expected.id}" disagrees with its retained evidence`,
        'MEMORY_EXTRACTION_INCONSISTENT',
      )
    }
    return true
  }

  /** @inheritdoc */
  async recordEpisode(episode: MemoryEpisode): Promise<void> {
    this.assertOpen()
    await this.recordEpisodeWithPipeline(this.pipeline, episode)
  }

  private async recordEpisodeWithPipeline(pipeline: MemoryPipeline, episode: MemoryEpisode): Promise<void> {
    const scope = episode.scope ?? defaultScopeForResident(episode.resident)
    const ns = orsusScopeToNamespace(scope)
    this.knownNamespaces.add(ns)
    const principal = this.principalFor(episode.resident, [ns])
    const nowIso = new Date().toISOString()
    const ingestReceipt = await commitStructuredBackingObservation(pipeline, principal, {
      idempotency_key: `bridge-ep:${episode.session}:${episode.fromSeq}:${episode.toSeq}`,
      namespace: ns,
      session_id: String(episode.session),
      source_id: 'orsus-bridge',
      source_event_id: `ep:${episode.session}:${episode.fromSeq}:${episode.toSeq}`,
      speaker_id: 'system',
      speaker_role: 'system',
      source_kind: 'agent_output',
      content: episode.summary,
      metadata: { orsus_write_origin: 'derived_receipt', speaker_identity_kind: 'role' },
    })
    if (ingestReceipt.observation_id.length === 0) {
      throw new MemoryError('memory: failed to ingest episode summary', 'MEMORY_INVALID_REQUEST')
    }
    await this.storeEpisode(
      pipeline, episode, ns, `ep_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
      [{
        observation_id: ingestReceipt.observation_id,
        start: 0,
        end: codePointLength(ingestReceipt.content ?? ''),
        source_content_hash: ingestReceipt.content_sha256,
      }],
      nowIso, nowIso, false,
    )
  }

  private async storeEpisode(
    pipeline: MemoryPipeline, episode: MemoryEpisode, ns: QualifiedNamespace, epId: string, refs: readonly SourceRef[],
    firstEventAt: string | null, lastEventAt: string | null, sourceBacked = true,
  ): Promise<void> {
    const nowIso = new Date().toISOString()
    const contentHash = sha256Hex(episode.summary)
    const { id: embeddingSpaceId } = await selectEmbeddingSpace(pipeline.models, pipeline.config)
    await pipeline.storage.commitEpisode(
      {
        episode_id: epId,
        revision: 1,
        tenant_id: this.tenantId,
        namespace: ns,
        session_id: String(episode.session),
        span_id: `span_${epId}`,
        observation_ids: refs.map(ref => ref.observation_id),
        start_seq: episode.fromSeq,
        end_seq: episode.toSeq,
        event_start_time: firstEventAt,
        event_end_time: lastEventAt,
        title: episode.summary.slice(0, 80),
        prediction_cue_title: episode.summary.slice(0, 80),
        summary: episode.summary,
        summary_claims: [{
          text: episode.summary,
          epistemic_kind: sourceBacked ? 'inference' : 'observed_fact',
          source_refs: refs,
        }],
        entities: [],
        key_identifiers: [],
        time_anchors: [],
        unresolved: [],
        search_text: episode.summary,
        content_hash: contentHash,
        chunks: [],
        multimodal_refs: [],
        fsrs_state: null,
        processing_status: 'encoded',
        retention_status: 'active',
        embedding_space_id: embeddingSpaceId,
        model_run_ids: [],
        created_at: nowIso,
      },
      [],
    )
  }
}

const EMBEDDED_TOMBSTONE_TYPES: ReadonlySet<string> = new Set<DurableEmbeddedTombstone['target_type']>([
  'observation', 'episode', 'fact', 'procedure', 'scope', 'feedback', 'passage', 'trajectory', 'memcell', 'mental_model',
])

function isBackupTombstone(value: unknown): value is DurableEmbeddedTombstone {
  if (!isPlainObject(value)) return false
  const namespace = value['namespace']
  return typeof namespace === 'string'
    && /^(agent_private|environment|project|session|team|user):.+$/u.test(namespace)
    && typeof value['tenant_id'] === 'string'
    && typeof value['tombstone_id'] === 'string'
    && typeof value['target_type'] === 'string'
    && EMBEDDED_TOMBSTONE_TYPES.has(value['target_type'])
    && typeof value['target_id'] === 'string'
    && typeof value['deletion_epoch'] === 'number'
    && Number.isSafeInteger(value['deletion_epoch'])
    && value['deletion_epoch'] > 0
    && typeof value['authorized_request_id'] === 'string'
    && typeof value['deleted_at'] === 'string'
    && Number.isFinite(Date.parse(value['deleted_at']))
}

async function readBackupTombstones(backupPath: string): Promise<readonly DurableEmbeddedTombstone[]> {
  const companionPath = `${backupPath}.tombstones.json`
  if (!existsSync(companionPath)) return []
  const parsed: unknown = JSON.parse(await readFile(companionPath, 'utf8'))
  if (!isPlainObject(parsed) || !Array.isArray(parsed['tombstones']) || !parsed['tombstones'].every(isBackupTombstone)) {
    throw new Error('The backup tombstone manifest is invalid.')
  }
  return parsed['tombstones']
}

/** Mutable runtime state controller backing {@link OrsusMemoryEngineServiceImpl}. */
interface EngineRuntimeController {
  getPipeline(): MemoryPipeline
  prepareRecallAdmission(namespaces: readonly QualifiedNamespace[]): ProductRecallAdmission
  retainFact(write: MemoryWrite): Promise<EngineRetainReceipt>
  getRetainFlushHealth?(): EngineDoctorComponent
  getLastRetainSuccessAt?(): string | undefined
  recordManualFlushOutcome?(scope: MemoryScope, sessionId: string, result: EngineFlushSessionResult): void
  getStorageUnavailableReason?(): string | undefined
  getStorageMode(): OrsusMemoryStorageMode
  getEmbeddedPath(): string | undefined
  getPostgresHostDisplay(): string | undefined
  /** Whether a storage choice made in Memory Settings survives a restart; absent means it does not. */
  keepsStorageChoice?(): boolean
  getPostgresOptions?(): Pick<EngineStatusSnapshot, 'postgresSslMode' | 'postgresMaxPoolSize'>
  getMigrationStatus(): EngineMigrationStatus | undefined
  getMigrationIssue?(): string | undefined
  getRoleOverrides(): EngineLlmRoleOverrides
  getExperimentalFlags(): EngineExperimentalFlags
  getRecallSize?(): RecallSize
  getPipelineTuning?(): EnginePipelineTuning
  getLocalModelMirror?(): string | undefined
  getLocalModelManager(): OrsusLocalModelManager | undefined
  reindexWorkSources?: BackgroundReindexHandler
  applySettingsPatch(patch: EngineSettingsPatch): Promise<void>
  restoreEmbeddedStorage?(
    backupPath: string,
    manifestTombstones: readonly DurableEmbeddedTombstone[],
  ): Promise<RestoreWithTombstoneReplayReport>
}

/**
 * Concrete implementation of {@link OrsusMemoryEngineService} mounted on `ctx.memoryEngine`.
 * Exposes bitemporal inspection, conflict & procedural skill review queues, source evidence and gaps,
 * recursive `D_closure` deletion receipts, Orsus-bound LLM settings, and local model management.
 */
export class OrsusMemoryEngineServiceImpl implements OrsusMemoryEngineService {
  private readonly ctx: Context
  private readonly tenantId: string
  private readonly controller: EngineRuntimeController
  private download: { readonly abort: AbortController; readonly settled: Promise<void> } | null = null
  private lastDownloadProgress: LocalDownloadProgress | null = null
  private localInventory: { status: LocalModelManagerStatus; doctor: LocalManagerDoctorResult | null } | undefined
  private downloadState: 'idle' | 'downloading' | 'error' = 'idle'
  private downloadError: string | undefined

  /**
   * Create an {@link OrsusMemoryEngineServiceImpl}.
   * @param ctx - owning Orsus Cordis context.
   * @param tenantId - active tenant identifier.
   * @param controller - runtime controller owning pipeline, settings, and local model manager.
   */
  constructor(ctx: Context, tenantId: string, controller: EngineRuntimeController) {
    this.ctx = ctx
    this.tenantId = tenantId
    this.controller = controller
  }

  private principalFor(
    resident: ResidentId,
    namespaces: readonly QualifiedNamespace[],
    isVerifier = false,
  ): PrincipalContext {
    return {
      tenant_id: this.tenantId,
      principal_id: String(resident),
      actor_type: isVerifier ? 'verifier' : 'user',
      allowed_namespaces: namespaces,
      writable_namespaces: namespaces,
      deletable_namespaces: namespaces,
      acl_version: 1,
      ...(isVerifier ? { is_trusted_verifier: true } : {}),
    }
  }

  private resolveNamespaces(resident: ResidentId, scopes?: readonly MemoryScope[]): readonly QualifiedNamespace[] {
    const resolved = scopes !== undefined && scopes.length > 0
      ? scopes
      : [defaultScopeForResident(resident)]
    return resolved.map(orsusScopeToNamespace)
  }

  /** @inheritdoc */
  async getBitemporalHistory(
    resident: ResidentId,
    factId: string,
    options?: Parameters<OrsusMemoryEngineService['getBitemporalHistory']>[2],
  ): Promise<EngineBitemporalHistoryResult> {
    const pipeline = this.controller.getPipeline()
    const validAt = options?.validAt === undefined ? undefined : inspectionInstant(options.validAt, 'validAt')
    const recordedAt = options?.recordedAt === undefined
      ? (validAt === undefined ? undefined : new Date().toISOString())
      : inspectionInstant(options.recordedAt, 'recordedAt')
    if (options?.scope !== undefined && options.scopes !== undefined) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Specify either scope or scopes for fact history' })
    }
    const scopes = options?.scopes ?? (options?.scope === undefined ? undefined : [options.scope])
    if (scopes?.length === 0) return { factId, versions: [], sourceObservations: [] }
    const namespaces = this.resolveNamespaces(resident, scopes)
    const initial = await readProductFactControls(pipeline, this.tenantId, namespaces)
    let rows: readonly FactVersionRecord[]
    let sources: StudioCitationSources
    if (options?.includeLineage === true && recordedAt !== undefined) {
      const history = await pipeline.storage.listFacts({
        tenant_id: this.tenantId, namespaces, lineage_of: factId, include_superseded: true,
      })
      // A newer edit can identify an older version, but a withdrawn link must never connect them.
      const current = history.filter(row => row.recorded_to === null && namespaces.includes(row.namespace)
        && (row.retention_status === 'active' || row.retention_status === 'archived'))
      const lineage = visibleFactLineage(FactId(factId), current)
      const connected = new Set(lineage.map(row => row.fact_id))
      rows = history.filter(row => row.namespace === lineage[0]?.namespace && connected.has(row.fact_id)
        && visibleInspectionFact(row, recordedAt, validAt))
        .map(row => row.supersedes_fact_id === null || connected.has(row.supersedes_fact_id)
          ? row : { ...row, supersedes_fact_id: null })
      sources = await readStudioCitationSources(pipeline.storage, this.tenantId, namespaces, rows, recordedAt)
    } else {
      const hist = await pipeline.storage.getMemoryHistory(this.tenantId, namespaces, factId)
      if (hist === null) {
        if (recordedAt !== undefined) return { factId, versions: [], sourceObservations: [] }
        throw new MemoryPipelineError({ code: 'NOT_FOUND', message: `Memory "${factId}" not found or inaccessible` })
      }
      sources = indexStudioCitationSources(
        this.tenantId, namespaces, hist.source_observations, recordedAt, pipeline.storage.observationContentDigest,
      )
      rows = hist.versions.filter((row): row is FactVersionRecord =>
        'fact_id' in row && row.fact_id === factId && namespaces.includes(row.namespace)
        && (recordedAt === undefined || visibleInspectionFact(row, recordedAt, validAt)),
      )
    }
    const flags = await readFencedProductFactControls(pipeline, this.tenantId, namespaces, initial, rows.map(row => row.fact_id))
    const versions = rows.map(row => mapFactToBitemporalVersion(row, sources, flags.get(row.fact_id)))
    const citedIds = new Set(versions.flatMap(version => version.sourceCitations)
      .map(ref => ref.observationId).filter(id => id !== undefined))
    return { factId, versions, sourceObservations: citedStudioObservations(sources, citedIds) }
  }

  /** @inheritdoc */
  async queryFactsAsOf(
    resident: ResidentId,
    options: Parameters<OrsusMemoryEngineService['queryFactsAsOf']>[1],
  ): Promise<EngineFactsAsOfResult> {
    const pipeline = this.controller.getPipeline()
    const validAt = inspectionInstant(options.validAt, 'validAt')
    const recordedAt = options.recordedAt === undefined
      ? new Date().toISOString()
      : inspectionInstant(options.recordedAt, 'recordedAt')
    if (options.scopes?.length === 0) return { validAt, recordedAt, facts: [] }
    const namespaces = this.resolveNamespaces(resident, options.scopes)
    const initial = await readProductFactControls(pipeline, this.tenantId, namespaces)
    const rows = await pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: { relation: 'at', at_utc: validAt },
      recorded_time_cutoff: recordedAt,
      subject_id: options.subjectId,
      predicate: options.predicate,
      listing: { search: options.query?.trim().toLowerCase(), include_archived: true },
      limit: options.limit ?? DEFAULT_FACTS_AS_OF_LIMIT,
    })
    const filtered = rows.filter(row =>
      namespaces.includes(row.namespace) && visibleInspectionFact(row, recordedAt, validAt),
    )
    const sources = await readStudioCitationSources(pipeline.storage, this.tenantId, namespaces, filtered, recordedAt)
    const flags = await readFencedProductFactControls(
      pipeline, this.tenantId, namespaces, initial, filtered.map(row => row.fact_id),
    )
    return {
      validAt,
      recordedAt,
      facts: filtered.map(row => mapFactToBitemporalVersion(row, sources, flags.get(row.fact_id))),
    }
  }

  /** @inheritdoc */
  async listConflicts(resident: ResidentId, scopes?: readonly MemoryScope[]): Promise<readonly EngineConflictItem[]> {
    if (scopes?.length === 0) return []
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, scopes)
    const recordedAt = new Date().toISOString()
    const open = await readOpenConflicts(pipeline.storage, this.tenantId, namespaces, new Date(recordedAt))
    const sources = await readStudioCitationSources(
      pipeline.storage, this.tenantId, namespaces,
      open.flatMap(({ first, second }) => second === undefined ? [first] : [first, second]), recordedAt,
    )
    return open.map(({ first, second, group, reason }) => {
      const primary = second ?? first
      return {
        id: `conflict:${primary.fact_id}`,
        targetFactId: primary.fact_id,
        existingFactId: first.fact_id,
        slotKey: primary.slot_key,
        subjectId: primary.subject_id,
        predicate: primary.predicate,
        scope: namespaceToOrsusScope(primary.namespace),
        epistemicStatus: primary.epistemic_status === 'supported' ? 'supported' : 'disputed',
        existingStatement: first.statement,
        existingRecordedAt: first.recorded_from,
        existingCitations: studioSourceCitations(first.source_refs, sources),
        ...(second === undefined ? {} : { candidateStatement: second.statement }),
        competingFactIds: group.map(f => f.fact_id),
        reason: CONFLICT_REASONS[reason],
        createdAt: primary.recorded_from,
        sourceCitations: studioSourceCitations(primary.source_refs, sources),
      }
    })
  }

  /** @inheritdoc */
  async resolveConflict(
    resident: ResidentId,
    request: EngineConflictResolutionRequest,
  ): Promise<{ readonly ok: true; readonly factId?: string | undefined }> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, request.scope === undefined ? undefined : [request.scope])
    const principal = this.principalFor(resident, namespaces)
    const [target] = await readActionTargets(pipeline, this.tenantId, namespaces, FactId(request.targetFactId))
    const at = new Date()
    const reason = request.reason ?? 'Reviewed in Orsus'
    const open = await readOpenConflicts(pipeline.storage, this.tenantId, [target.namespace], at)
    const pair = open.flatMap(({ first, second }) => second === undefined ? [] : [[first, second] as const])
      .find(sides => sides.some(side => side.fact_id === target.fact_id))
    const counterpart = pair?.find(side => side.fact_id !== target.fact_id)

    if (request.resolution === 'keep_both') {
      if (counterpart === undefined) throw new MemoryError('There is no open conflict for this fact.', 'MEMORY_INVALID_REQUEST')
      let kept = target
      for (const side of [counterpart, target]) {
        if (side.cardinality !== 'single') continue
        for (const successor of await keepBothClaim(pipeline, principal, side, at, reason)) {
          if (side === target) kept = successor
        }
      }
      return { ok: true, factId: kept.fact_id }
    }

    if (request.resolution === 'invalidate_fact') {
      await commitFactActions(pipeline, principal, [target], [losingAction(target, at, reason, counterpart?.statement)])
      return { ok: true }
    }

    // The decision covers the two statements a person was shown; a further claim in the slot is asked about next.
    const losers = async (): Promise<readonly FactVersionRecord[]> =>
      counterpart === undefined ? claimPeers(pipeline, target, at)
        : withoutRepeats([counterpart, ...await contradictedBy(pipeline, target, at)])
    if (request.resolution === 'keep_fact' && target.epistemic_status === 'supported') {
      const peers = await losers()
      if (peers.length > 0) {
        await commitFactActions(pipeline, principal, peers, peers.map(row => losingAction(row, at, reason, target.statement)))
      }
      return { ok: true, factId: target.fact_id }
    }

    let successor: FactVersionRecord | undefined
    if (request.resolution === 'keep_fact') {
      successor = await keepClaim(
        pipeline, principal, target, reason, keptFactCommit(target, at, reason), await losers(), at,
      )
    } else {
      const statement = request.statement?.trim()
      if (!statement) throw new MemoryError('A replacement statement is required.', 'MEMORY_INVALID_REQUEST')
      // The replacement is the person's decision: the other values close before it takes the slot.
      const peers = await claimPeers(pipeline, target, at)
      const drafted = await editedFactAction(pipeline, principal, target, { statement, at }, reason)
      // The person's own words are verified, also when the value they replace came from an unverified source.
      const edit = target.epistemic_kind !== 'inference' && target.epistemic_kind !== 'prediction' ? drafted : {
        ...drafted,
        proposition: {
          ...drafted.proposition, epistemic_kind: 'observed_fact' as const,
          qualifiers: { ...drafted.proposition.qualifiers, trust: 'verified' },
        },
      }
      successor = (await commitFactActions(pipeline, principal, [...peers, target], [
        ...peers.map(row => losingAction(row, at, reason, statement)), edit,
      ], undefined, undefined, true)).at(-1)
    }
    if (successor === undefined) throw new MemoryError('The conflict could not be resolved.', 'MEMORY_INVALID_REQUEST')
    return { ok: true, factId: successor.fact_id }
  }

  /** @inheritdoc */
  async listProceduralSkills(
    resident: ResidentId,
    scopes?: readonly MemoryScope[],
  ): Promise<readonly EngineProceduralSkillItem[]> {
    if (scopes?.length === 0) return []
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, scopes)
    const [rows, learned] = await Promise.all([
      pipeline.storage.listProcedures({
        tenant_id: this.tenantId,
        namespaces,
        include_unvalidated: true,
      }),
      listCuaProcedures(this, resident, { scopes }),
    ])
    return [...rows.map(mapProcedureRecordToEngineItem), ...learned.map(describeCuaProcedure)]
  }

  /** @inheritdoc */
  async reviewProceduralSkill(
    resident: ResidentId,
    request: EngineProceduralSkillReviewRequest,
  ): Promise<EngineProceduralSkillReviewResult> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, request.scope === undefined ? undefined : [request.scope])
    const rows = await pipeline.storage.listProcedures({
      tenant_id: this.tenantId,
      namespaces,
      include_unvalidated: true,
    })
    const target = rows.find(p => p.procedure_id === request.procedureId)
    if (target === undefined) {
      const { procedureId, scope, decision, reason } = request
      try {
        if (decision === 'delete') {
          const { receipt } = await forgetCuaProcedure(this, resident, procedureId, { scope, reason })
          return { ok: true, procedureId, validationStatus: 'deprecated', deletionReceipt: receipt }
        }
        const updated = await reviewCuaProcedure(
          this, resident, procedureId, decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'superseded',
          { scope, reason, reviewerId: request.verifierId },
        )
        return { ok: true, procedureId, validationStatus: describeCuaProcedure(updated).validationStatus }
      } catch (error) {
        if (!(error instanceof MemoryPipelineError) || error.code !== 'NOT_FOUND') throw error
        throw new MemoryError(`memoryEngine: procedural skill ${procedureId} not found`, 'MEMORY_PROCEDURE_NOT_FOUND')
      }
    }
    if (request.decision === 'delete') {
      throw new MemoryError('memoryEngine: retire this procedure instead of deleting a learned trajectory', 'MEMORY_INVALID_REQUEST')
    }
    const nextStatus: MemoryProcedureValidationStatus = request.decision === 'approve'
      ? 'in_use'
      : 'deprecated'
    const verifierPrincipal = this.principalFor(ResidentId(request.verifierId), [target.namespace], true)
    const updated = await pipeline.validateProcedure(verifierPrincipal, target, nextStatus)
    return {
      ok: true,
      procedureId: updated.procedure_id,
      validationStatus: updated.validation_status,
    }
  }

  /** @inheritdoc */
  async searchWithEvidenceGaps(
    resident: ResidentId,
    request: {
      readonly query: string
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly validAt?: string | undefined
      readonly recordedAt?: string | undefined
      readonly tokenBudget?: number | undefined
    },
  ): Promise<EngineEvidenceSearchResult> {
    const t0 = Date.now()
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, request.scopes)
    const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(resident))
    const principal = this.principalFor(resident, namespaces)
    const tokenBudget = request.tokenBudget ?? defaultContextBudget(pipeline)

    const admission = this.controller.prepareRecallAdmission(namespaces)
    const searchRes = await pipeline.search(principal, {
      namespace: targetNs.primary,
      additional_namespaces: targetNs.additional,
      query: request.query,
      ...(request.validAt === undefined ? {} : { valid_time: { relation: 'at', at_utc: request.validAt } }),
      ...(request.recordedAt === undefined ? {} : { recorded_time_cutoff: request.recordedAt }),
      budget: { memory_tokens: tokenBudget },
      graph_expansion: this.controller.getExperimentalFlags().graphPprEnabled,
    }, { referenceTime: new Date(t0), admitCandidates: admission.admitCandidates, evidenceMode: 'source' })

    admission.assertCurrent()
    const byVersion = new Map(searchRes.candidates.map(candidate => [candidate.memory_version_id, candidate]))
    const shown = (built: ContextPack) => {
      const items = built.abstention_required === true ? [] : presentedItems(built)
      const sourceEvidence = presentedSourceEvidence(built, items)
      const byRef = new Map(sourceEvidence.map(evidence => [evidence.ref, evidence]))
      const presented = items.flatMap((item) => {
        const candidate = byVersion.get(item.memory_version_id)
        const evidence = item.source_span === undefined ? undefined : byRef.get(item.source_span.ref)
        if (candidate === undefined || (item.source_span !== undefined && evidence === undefined)) return []
        return [{
          ...candidate,
          text: item.text,
          is_counter_evidence: item.is_counter_evidence,
          evidence,
        }]
      })
      return {
        sourceEvidence,
        presented,
        factIds: [...new Set(presented.filter(item => item.object_kind === 'fact').map(item => item.object_id))],
      }
    }
    const { pack, warning, section, tokens } = await packWithConflicts(tokenBudget, memoryTokens => pipeline.buildContext(principal, {
      namespace: targetNs.primary,
      retrieval: { ...searchRes, chronological_chains: admission.admitHistory(searchRes.chronological_chains) },
      budget: { memory_tokens: memoryTokens },
    }), (built) => {
      const { factIds, sourceEvidence } = shown(built)
      return openConflictsAmong(pipeline, this.tenantId, namespaces, factIds, sourceEvidence)
    })
    admission.assertCurrent()

    const mapCandidateObjectKind = (
      kind: RetrievalCandidate['object_kind'],
    ): EngineEvidenceCandidate['objectKind'] => {
      switch (kind) {
        case 'fact':
        case 'episode':
        case 'procedure':
        case 'raw_observation':
          return kind
        case 'raw_passage':
        case 'memcell':
          return 'raw_observation'
        case 'trajectory':
          return 'episode'
        case 'mental_model':
          return 'fact'
      }
    }

    const { sourceEvidence, presented, factIds: presentedFactIds } = shown(pack)
    const chains = pack.abstention_required === true ? [] : (pack.chronological_chains ?? [])
    const sourceItems = [
      ...presented.filter(item => item.evidence === undefined),
      ...chains.flatMap(chain => [chain.current, ...chain.superseded_entries]),
    ]
    const sources = await readStudioCitationSources(
      pipeline.storage, this.tenantId, namespaces, sourceItems, searchRes.plan.recorded_time_cutoff,
    )
    const historicalRead = request.validAt !== undefined || request.recordedAt !== undefined
    const factRows = presentedFactIds.length === 0
      ? []
      : !historicalRead
        ? await pipeline.storage.getFactsByIds(this.tenantId, namespaces, presentedFactIds)
        : (await Promise.all(presentedFactIds.map(factId => pipeline.storage.listFacts({
          tenant_id: this.tenantId,
          namespaces,
          fact_id: factId,
          valid_time: request.validAt === undefined ? { relation: 'any' } : { relation: 'at', at_utc: request.validAt },
          ...(request.recordedAt === undefined ? {} : { recorded_time_cutoff: request.recordedAt }),
          include_superseded: true,
        })))).flat()
    const factTrustByVersion = new Map<string, Trust>(
      factRows.map(row => [`F:${row.fact_id}:v${String(row.revision)}`, resolveFactTrust(row)]),
    )
    admission.assertCurrent()

    const mapCandidate = (c: (typeof presented)[number], isCounter: boolean): EngineEvidenceCandidate => ({
      memoryVersionId: c.memory_version_id,
      objectId: c.object_id,
      objectKind: mapCandidateObjectKind(c.object_kind),
      text: c.text,
      scope: namespaceToOrsusScope(c.namespace),
      epistemicStatus: c.epistemic_status,
      validFrom: c.valid_from,
      validTo: c.valid_to,
      recordedFrom: c.recorded_from,
      score: c.final_rank_score,
      trust: c.object_kind === 'fact' ? (factTrustByVersion.get(c.memory_version_id) ?? 'untrusted') : 'untrusted',
      ...(isCounter ? { isCounterEvidence: true } : {}),
      sourceCitations: c.evidence === undefined
        ? studioSourceCitations(c.source_refs, sources)
        : [{
          ref: c.evidence.ref,
          observationId: c.evidence.observationId,
          excerpt: c.evidence.text,
          recordedAt: c.evidence.recordedAt,
        }],
    })

    const chronologicalChains: EngineChronologicalChain[] = chains.map(chain => ({
      subjectId: chain.current.subject_id,
      predicate: chain.current.predicate,
      entries: [chain.current, ...chain.superseded_entries].map(version => mapFactToBitemporalVersion(version, sources)),
    }))

    const pprPaths = presented
      .filter(c => c.graph_path !== undefined && c.graph_path.length > 1)
      .map(c => ({
        entities: c.graph_path ?? [],
        hops: Math.max(1, (c.graph_path?.length ?? 1) - 1),
        score: c.final_rank_score,
      }))

    const renderedContext = [section, warning].filter(part => part !== '').join('\n\n')
    const trustFloor = leastTrusted([
      chronologicalChains.length > 0 ? 'untrusted' : 'verified',
      ...presented.map(item => factTrustByVersion.get(item.memory_version_id) ?? 'untrusted'),
    ])

    return {
      query: request.query,
      candidates: presented.filter(candidate => candidate.is_counter_evidence !== true)
        .map(candidate => mapCandidate(candidate, false)),
      counterEvidence: presented.filter(candidate => candidate.is_counter_evidence === true)
        .map(candidate => mapCandidate(candidate, true)),
      sourceEvidence,
      renderedContext,
      trustFloor,
      readerReceipt: readerReceipt(pack),
      unresolvedGaps: pack.unresolved,
      chronologicalChains,
      degraded: searchRes.degraded_channels.length > 0,
      degradedChannels: searchRes.degraded_channels,
      abstentionRequired: pack.abstention_required === true,
      ...(pprPaths.length > 0 ? { pprPaths } : {}),
      tokenBudgetUsed: tokens,
      tokenBudgetMax: tokenBudget,
      durationMs: Math.max(0, Date.now() - t0),
    }
  }

  /** @inheritdoc */
  async listDeletionReceipts(
    resident: ResidentId,
    options: { readonly scopes: readonly MemoryScope[]; readonly limit: number },
  ): Promise<readonly EngineDeletionRecord[]> {
    if (options.scopes.length === 0) return []
    const stored = await this.controller.getPipeline().storage.listDeletionReceipts(
      this.tenantId, this.resolveNamespaces(resident, options.scopes), options.limit,
    )
    return stored.map(receipt => ({
      deletionReceiptId: receipt.receipt_id,
      deletionEpoch: receipt.deletion_epoch,
      completedAt: receipt.completed_at,
      factIds: receipt.fact_ids,
      purgedFactsCount: receipt.fact_ids.length,
      purgedEpisodesCount: receipt.episodes_count,
      purgedChunksCount: receipt.chunks_count,
      purgedEdgesCount: receipt.edges_count,
      purgedObservationsCount: receipt.observations_count,
      revalidatedSurvivorsCount: receipt.revalidated_count,
    }))
  }

  /** @inheritdoc */
  async forgetWithClosure(
    resident: ResidentId,
    request: EngineDeletionClosureRequest,
  ): Promise<EngineDeletionClosureReceipt> {
    const pipeline = this.controller.getPipeline()
    let scope = request.scope
    if (request.episodeScopes !== undefined) {
      const episodeId = request.episodeIds?.[0]
      if (scope !== undefined || episodeId === undefined || request.episodeIds?.length !== 1
        || request.observationIds !== undefined || request.factIds !== undefined || request.deleteEntireScope === true) {
        throw new MemoryError('Choose one source episode to forget.', 'MEMORY_INVALID_REQUEST')
      }
      const episode = await pipeline.storage.getEpisode(this.tenantId, episodeId)
      scope = request.episodeScopes.find(candidate => orsusScopeToNamespace(candidate) === episode?.namespace)
      if (scope === undefined) throw new MemoryError('Source episode not found.', 'MEMORY_FACT_NOT_FOUND')
    }
    const namespaces = this.resolveNamespaces(resident, scope === undefined ? undefined : [scope])
    const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(resident))
    const principal = this.principalFor(resident, namespaces)
    const requestId = `del_ui_${randomUUID().replaceAll('-', '').slice(0, 14)}`

    const receipt = await pipeline.forget(principal, {
      request_id: requestId,
      idempotency_key: `forget:${requestId}`,
      namespace: targetNs.primary,
      ...(request.observationIds === undefined ? {} : { target_observation_ids: request.observationIds }),
      ...(request.episodeIds === undefined ? {} : { target_episode_ids: request.episodeIds }),
      ...(request.factIds === undefined ? {} : { target_fact_ids: request.factIds }),
      ...(request.deleteEntireScope === undefined ? {} : { delete_entire_namespace: request.deleteEntireScope }),
      reason: request.reason ?? 'Deleted from Orsus Memory Studio',
    })

    return {
      deletionReceiptId: receipt.deletion_receipt_id,
      deletionEpoch: receipt.deletion_epoch,
      readBarrierActive: receipt.read_barrier_active,
      purgedFactsCount: receipt.closure.fact_ids_to_purge.length,
      purgedEpisodesCount: receipt.closure.episode_ids.length,
      purgedChunksCount: receipt.closure.chunk_ids.length,
      purgedEdgesCount: receipt.closure.relation_edges_purged_count ?? receipt.closure.relation_edge_ids.length,
      purgedObservationsCount: receipt.closure.observation_ids.length,
      revalidatedFactIds: receipt.closure.fact_ids_to_revalidate,
      purgedProjections: ['bm25_index', 'vector_index', 'relation_edges', 'model_cache'],
      backupRetentionNotice: receipt.backup_retention_notice,
      completedAt: receipt.completed_at,
    }
  }

  /** @inheritdoc */
  async runDoctor(): Promise<EngineDoctorReport> {
    const manager = this.controller.getLocalModelManager()
    return this.buildDoctorReport(manager?.runLocalDoctor().catch(() => null))
  }

  private async buildDoctorReport(diagnostics?: Promise<LocalManagerDoctorResult | null>): Promise<EngineDoctorReport> {
    const storageIssue = this.controller.getStorageUnavailableReason?.()
    const retainFlush = this.controller.getRetainFlushHealth?.()
    if (storageIssue !== undefined) {
      return {
        status: 'not_ready',
        checkedAt: new Date().toISOString(),
        raw_events_retained: false,
        database: { ready: false, detail: storageIssue },
        indexes: { ready: false, detail: 'Memory indexes are unavailable until storage opens.' },
        models: { ready: false, degraded: true, code: 'MODEL_UNAVAILABLE', detail: 'Memory model health has not been checked.' },
        ...(retainFlush === undefined ? {} : { retainFlush }),
      }
    }
    const pipeline = this.controller.getPipeline()
    const [health, localDoctor, backlog] = await Promise.all([
      pipeline.checkHealth(),
      diagnostics ?? null,
      pipeline.organisingBacklog(this.tenantId),
    ])
    const canRepairIndexes = !health.components.indexes.ready && isEmbeddedStorage(pipeline.storage)
    const remediationAction: EngineDoctorRemediationAction = canRepairIndexes
      ? 'reindex_storage'
      : (localDoctor?.remediationAction ?? 'none')
    const migrationIssue = health.components.database.ready ? this.controller.getMigrationIssue?.() : undefined
    // Lexical retrieval without local model assets is the chosen tier, not a failure of the dense tier.
    const lexicalByChoice = localDoctor?.activeTier === 'tier0_zero_download' && health.components.models.ready
    const engineStatus = lexicalByChoice && health.status === 'degraded' && health.components.indexes.ready
      ? 'ready'
      : health.status
    const status = engineStatus === 'ready' && (retainFlush?.ready === false || migrationIssue !== undefined)
      ? 'degraded'
      : engineStatus
    const modelsDegraded = lexicalByChoice ? false : health.components.models.degraded
    const modelsCode = lexicalByChoice ? 'OK' : health.components.models.code
    return {
      status,
      checkedAt: health.checked_at,
      raw_events_retained: health.raw_events_retained ?? health.components.database.ready,
      ...(health.pending_derivation_jobs === undefined ? {} : { pending_derivation_jobs: health.pending_derivation_jobs }),
      database: {
        ready: health.components.database.ready,
        latencyMs: health.components.database.latency_ms,
        ...(migrationIssue === undefined ? {} : { degraded: true }),
        detail: migrationIssue ?? health.components.database.detail ?? (health.components.database.ready ? 'ready' : 'unavailable'),
      },
      models: {
        ready: health.components.models.ready,
        degraded: modelsDegraded,
        code: modelsCode,
        // The local tier's summary says nothing about a missing model route, so that failure keeps its own detail.
        detail: localDoctor !== null && health.components.models.ready
          ? localDoctor.summary
          : (health.components.models.detail ?? (health.components.models.ready ? 'ready' : 'degraded')),
      },
      indexes: {
        ready: health.components.indexes.ready,
        detail: health.components.indexes.detail ?? (health.components.indexes.ready ? 'ready' : 'unavailable'),
      },
      ...(retainFlush === undefined ? {} : { retainFlush }),
      remediationAction,
      ...(backlog.rejectedPieces === 0 ? {} : { rejectedPieces: backlog.rejectedPieces }),
      ...(backlog.modelBlockedForMs === 0 ? {} : { modelLimitResumesInMs: backlog.modelBlockedForMs }),
    }
  }

  private async buildTokenUsageStats(): Promise<EngineTokenUsageStats | undefined> {
    if (this.controller.getStorageUnavailableReason?.() !== undefined) return undefined
    const pipeline = this.controller.getPipeline()
    let totalPromptTokens = 0
    let totalCompletionTokens = 0
    let totalCalls = 0
    let estimatedCostUsd = 0
    let lastRunAt: string | undefined

    const runs = await pipeline.storage.listModelRuns?.(this.tenantId, 1000).catch(() => undefined)
    if (runs === undefined) return undefined
    for (const run of runs) {
      const { usage } = run
      totalPromptTokens += usage.input_tokens
      totalCompletionTokens += usage.output_tokens
      if ('estimated_usd' in usage && typeof usage.estimated_usd === 'number' && Number.isFinite(usage.estimated_usd)) {
        estimatedCostUsd += usage.estimated_usd
      }
      totalCalls += 1
      if (lastRunAt === undefined || run.created_at > lastRunAt) lastRunAt = run.created_at
    }

    let salienceConsolidatedCount = 0
    const snapshot = pipeline.telemetry.snapshot()
    for (const metric of snapshot.metrics) {
      if (metric.name === 'memory_v3_retain_windows_total') salienceConsolidatedCount += metric.value
    }

    return {
      totalPromptTokens,
      totalCompletionTokens,
      totalCalls,
      estimatedCostUsd,
      salienceSkippedCount: 0,
      salienceConsolidatedCount,
      ...(lastRunAt === undefined ? {} : { lastRunAt }),
    }
  }

  private buildLocalModelStatus(
    st: LocalModelManagerStatus | undefined,
    localDoc: LocalManagerDoctorResult | null,
  ): EngineLocalModelStatus {
    if (st === undefined) {
      return {
        tier: 'tier0_bm25',
        resolvedHardwareTier: 'tier0_zero_download',
        recommendedHardwareTier: 'tier0_zero_download',
        packName: 'Built-in Instant Lexical BM25',
        diskMb: 0,
        ramMb: 0,
        maxRecommendedDiskMb: DEFAULT_RECOMMENDED_DISK_MB,
        maxRecommendedRamMb: DEFAULT_RECOMMENDED_RAM_MB,
        lowRamProtected: false,
        lowDiskProtected: false,
        platformSupported: true,
        runtimeSource: 'missing',
        runtimeInstalled: false,
        rerankerActive: false,
        remediationAction: 'none',
        state: 'ready',
      }
    }

    const primaryAsset = st.assets.find(a =>
      a.tier === st.resolvedHardwareTier && a.role === 'embedding' && !a.optional)
    const rerankerActive = localDoc?.rerankerHealthy === true && localDoc.rerankerEndpointUrl === st.rerankerEndpointUrl
    const activeReranker = rerankerActive ? st.assets.find(a => a.tier === st.resolvedHardwareTier && a.role === 'reranker') : undefined
    const totalMb = Math.round((primaryAsset?.bytes ?? 0) / (1024 * 1024))
    const diskMb = Math.round(st.installedDiskBytes / (1024 * 1024))
    const isTier1Active = localDoc?.embedderHealthy === true && localDoc.endpointUrl === st.runtimeEndpointUrl
    const ramMb = isTier1Active && st.runtimeState === 'running'
      ? (primaryAsset?.estimatedRamMb ?? 0) + (activeReranker?.estimatedRamMb ?? 0)
      : 0
    const hostRamGb = Math.round((st.recommendation.hostTotalRamMb / 1024) * 10) / 10

    const state: EngineLocalModelStatus['state'] = this.downloadState === 'downloading'
      ? 'downloading'
      : this.downloadState === 'error' || st.runtimeState === 'error'
        ? 'error'
        : st.runtimeState === 'starting'
          ? 'loading'
          : st.resolvedHardwareTier !== 'tier0_zero_download' && primaryAsset?.installed !== true
            ? 'not_downloaded'
            : 'ready'

    const tierOptions: EngineLocalTierOption[] = st.tiers.map((entry) => {
      const pack = st.packs.find(item => item.hardwareTier === entry.tier)
      const diskEntryMb = Math.round(entry.totalDiskBytes / (1024 * 1024))
      let eligible = true
      let ineligibleReason: string | undefined
      if (entry.tier !== 'tier0_zero_download') {
        if (!st.recommendation.platformSupported) {
          eligible = false
          ineligibleReason = st.recommendation.unsupportedReason ?? 'Unsupported platform architecture'
        } else if (entry.tier === 'tier1_eco' && st.recommendation.lowRamProtected) {
          eligible = false
          ineligibleReason = `Requires at least ${st.recommendation.minRamMbForTier1} MiB RAM`
        } else if (entry.tier === 'tier1_balanced' && st.recommendation.hostTotalRamMb < st.recommendation.minRamMbForTier1Balanced) {
          eligible = false
          ineligibleReason = `Requires at least ${st.recommendation.minRamMbForTier1Balanced} MiB RAM`
        } else if (st.recommendation.lowDiskProtected) {
          eligible = false
          ineligibleReason = 'Insufficient free disk space'
        }
      }
      return {
        tier: entry.tier,
        diskMb: diskEntryMb,
        ramMb: entry.estimatedRamMb,
        installed: entry.installed,
        verified: pack?.verified,
        offlineReady: pack?.offlineReady,
        recommended: entry.recommended,
        eligible,
        ...(ineligibleReason === undefined ? {} : { ineligibleReason }),
      }
    })

    return {
      tier: isTier1Active ? 'tier1_local_pack' : 'tier0_bm25',
      resolvedHardwareTier: st.resolvedHardwareTier,
      recommendedHardwareTier: st.recommendation.recommendedHardwareTier,
      ...(primaryAsset === undefined ? { packName: 'Built-in Instant Lexical BM25' } : { packId: primaryAsset.id, packName: primaryAsset.name }),
      diskMb,
      ramMb,
      maxRecommendedDiskMb: DEFAULT_RECOMMENDED_DISK_MB,
      maxRecommendedRamMb: DEFAULT_RECOMMENDED_RAM_MB,
      hostRamGb,
      ...(st.recommendation.hostFreeDiskMb === null ? {} : { hostFreeDiskMb: st.recommendation.hostFreeDiskMb }),
      lowRamProtected: st.recommendation.lowRamProtected,
      lowDiskProtected: st.recommendation.lowDiskProtected,
      platformSupported: st.recommendation.platformSupported,
      ...(st.recommendation.unsupportedReason === null ? {} : { unsupportedReason: st.recommendation.unsupportedReason }),
      runtimeSource: st.runtime.source,
      runtimeInstalled: st.runtime.installed,
      runtimeReleaseTag: st.runtime.releaseTag,
      rerankerActive,
      verified: st.packs.find(pack => pack.active)?.verified,
      reindex: st.reindex,
      remediationAction: localDoc?.remediationAction ?? 'none',
      tiers: tierOptions,
      state,
      ...(this.lastDownloadProgress === null
        ? {}
        : {
          progressPercent: this.lastDownloadProgress.percent,
          downloadedMb: Math.round(this.lastDownloadProgress.completedBytes / (1024 * 1024)),
          totalMb: Math.round(this.lastDownloadProgress.totalBytes / (1024 * 1024)),
        }),
      ...(this.lastDownloadProgress === null ? { totalMb } : {}),
      ...(this.downloadError !== undefined
        ? { errorMessage: this.downloadError }
        : st.lastError !== null
          ? { errorMessage: st.lastError }
          : {}),
    }
  }

  /** @inheritdoc */
  async getLocalModelStatus(): Promise<EngineLocalModelStatus> {
    const manager = this.controller.getLocalModelManager()
    if (manager === undefined) return this.buildLocalModelStatus(undefined, null)
    if (this.localInventory === undefined || this.localInventory.status.resolvedHardwareTier !== manager.activeHardwareTier) {
      const status = await manager.getStatus()
      this.localInventory = { status, doctor: null }
    }
    const { status, doctor } = this.localInventory
    return this.buildLocalModelStatus({ ...status, ...manager.getActivity() }, doctor)
  }

  /** @inheritdoc */
  async getEngineStatus(): Promise<EngineStatusSnapshot> {
    const manager = this.controller.getLocalModelManager()
    const inventory = manager?.getStatus()
    const diagnostics = manager === undefined || inventory === undefined
      ? Promise.resolve(null)
      : inventory.then(status => manager.runLocalDoctor(status)).catch(() => null)
    const [llm, localStatus, localDoctor, doctor, tokenUsage] = await Promise.all([
      inspectOrsusLlmConfig(this.ctx, this.controller.getRoleOverrides()),
      inventory,
      diagnostics,
      this.buildDoctorReport(diagnostics),
      this.buildTokenUsageStats(),
    ])
    if (localStatus !== undefined) this.localInventory = { status: localStatus, doctor: localDoctor }
    const localModel = this.buildLocalModelStatus(localStatus, localDoctor)
    const storageMode = this.controller.getStorageMode()
    const embeddedPath = this.controller.getEmbeddedPath()
    const postgresHostDisplay = this.controller.getPostgresHostDisplay()
    const migration = this.controller.getMigrationStatus()
    const pipelineConfig = this.controller.getStorageUnavailableReason?.() === undefined
      ? this.controller.getPipeline().config
      : undefined
    const lastSuccessAt = this.controller.getLastRetainSuccessAt?.()
    const modelStatus = doctor.models.code
      ?? (!doctor.models.ready || doctor.models.degraded === true ? 'MODEL_UNAVAILABLE' : 'OK')
    return {
      storageMode,
      engine_id: storageMode === 'postgres' ? 'orsus-memory-postgres' : 'orsus-memory-embedded',
      ...(pipelineConfig === undefined ? {} : {
        pipeline_version: pipelineConfig.pipeline_version,
        schema_version: pipelineConfig.schema_version,
        embedding_space_id: pipelineConfig.runtime.embedding_space_id,
      }),
      ...(storageMode === 'embedded' ? { storageSchemaVersion: EMBEDDED_SCHEMA_VERSION } : {}),
      raw_events_retained: doctor.raw_events_retained ?? doctor.database.ready,
      ...(doctor.pending_derivation_jobs === undefined ? {} : { pending_derivation_jobs: doctor.pending_derivation_jobs }),
      ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
      model_status: modelStatus,
      ...(embeddedPath === undefined ? {} : { embeddedPath }),
      postgresConfigured: postgresHostDisplay !== undefined,
      storageChoiceKept: this.controller.keepsStorageChoice?.() === true,
      ...this.controller.getPostgresOptions?.(),
      ...(postgresHostDisplay === undefined ? {} : { postgresHostDisplay }),
      ...(tokenUsage === undefined ? {} : { tokenUsage }),
      ...(migration === undefined ? {} : { migration }),
      llm,
      localModel,
      doctor,
      experimental: this.controller.getExperimentalFlags(),
      recallSize: this.controller.getRecallSize?.() ?? 'auto',
      ...(this.controller.getPipelineTuning === undefined ? {} : { pipelineTuning: this.controller.getPipelineTuning() }),
      ...(this.controller.getStorageUnavailableReason?.() === undefined
        ? { modelUse: this.controller.getPipeline().modelUsage() }
        : {}),
    }
  }

  /**
   * List live Mental Models for Memory Studio, including previously stored timelines.
   * @param resident - owning resident or scope anchor.
   * @param options - optional authorized scopes, model kind filter, and limit.
   * @returns active consolidated Mental Model items.
   */
  async listMentalModels(
    resident: ResidentId,
    options?: {
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly kind?: MentalModelKind | undefined
      readonly limit?: number | undefined
    },
  ): Promise<readonly EngineMentalModelItem[]> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, options?.scopes)
    const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(resident))
    const principal = this.principalFor(resident, namespaces)
    const rows = await pipeline.listMentalModels(principal, {
      namespace: targetNs.primary,
      additional_namespaces: targetNs.additional,
      model_kind: options?.kind,
      limit: options?.limit,
    })
    return rows.map(toEngineMentalModel)
  }

  /**
   * Trigger `Reflect` consolidation to synthesize or refresh `scope_profile`,
   * vector-clustered `topic:*` MemScenes, `entity:*`, and `env:*` Mental Models for one scope
   * (requires configured Orsus LLM; emits `LLM_NOT_CONFIGURED` otherwise).
   * @param resident - owning resident or scope anchor.
   * @param options - optional target scope and `force` flag.
   * @returns updated Mental Models and optional skip reason.
   */
  async triggerReflect(
    resident: ResidentId,
    options?: {
      readonly scope?: MemoryScope | undefined
      readonly force?: boolean | undefined
    },
  ): Promise<EngineReflectResult> {
    const pipeline = this.controller.getPipeline()
    const scope = options?.scope ?? defaultScopeForResident(resident)
    const ns = orsusScopeToNamespace(scope)
    const principal = this.principalFor(resident, [ns])
    // A person asked and is waiting, so the hourly limit on background work does not stop it.
    const res = await pipeline.forPerson(() => pipeline.reflect(principal, {
      namespace: ns,
      force: options?.force ?? true,
    }))
    return {
      scope,
      updatedModels: res.updated_models.map(toEngineMentalModel),
      ...(res.skipped_reason === undefined ? {} : { skippedReason: res.skipped_reason }),
    }
  }

  /** @inheritdoc */
  async pendingRetainSessions(
    scopes: readonly MemoryScope[], sessionIds: readonly string[],
  ): Promise<readonly { scope: MemoryScope; sessionId: string }[]> {
    const pipeline = this.controller.getPipeline()
    const targets = await pipeline.storage.pendingRetainSessions(this.tenantId, scopes.map(orsusScopeToNamespace), sessionIds)
    return targets.map(target => ({ scope: namespaceToOrsusScope(target.namespace), sessionId: target.sessionId }))
  }

  /**
   * Flush pending session observations through Retain.
   * @param resident - owning resident or scope anchor.
   * @param sessionId - session identifier to flush.
   * @param scope - optional scope override.
   * @returns flush receipt with committed counts and unresolved transitions.
   */
  async flushSession(
    resident: ResidentId,
    sessionId: string,
    scope?: MemoryScope,
  ): Promise<EngineFlushSessionResult> {
    const pipeline = this.controller.getPipeline()
    const resolvedScope = scope ?? defaultScopeForResident(resident)
    const ns = orsusScopeToNamespace(resolvedScope)
    const principal = this.principalFor(resident, [ns])
    const res = await pipeline.flushSession(principal, {
      namespace: ns,
      session_id: sessionId,
    })
    const summary = res.session_source_summary
    const flushResult: EngineFlushSessionResult = {
      scope: resolvedScope,
      sessionId,
      memcellsCount: res.memcells.length,
      addedFactsCount: res.added_facts.length,
      updatedFactsCount: res.updated_facts.length,
      extendedFactsCount: res.extended_facts.length,
      invalidatedFactsCount: res.invalidated_fact_ids.length,
      unresolvedTransitionCount: res.unresolved_transition_count,
      sessionUnresolvedTransitionCount: res.session_unresolved_transition_count,
      retainProjection: describeRetainProjection(res),
      ...(res.derivation_failure === undefined ? {} : { derivationFailure: {
        code: res.derivation_failure.code,
        seqStart: res.derivation_failure.seq_start,
        seqEnd: res.derivation_failure.seq_end,
      } }),
      ...(res.source_receipts === undefined ? {} : { sourceReceipts: res.source_receipts.map(receipt => ({
        seqStart: receipt.seq_start,
        seqEnd: receipt.seq_end,
        sourceDispositions: receipt.source_dispositions,
        ...(receipt.schema_version === 'retain-window-sources.v2' ? { schemaVersion: receipt.schema_version } : {}),
      })) }),
      ...(summary === undefined ? {} : { sessionSourceSummary: {
        unknownPrefix: summary.unknown_prefix,
        completedThroughSequence: summary.completed_through_sequence,
        expectedSourceCount: summary.expected_source_count,
        groundedSourceCount: summary.grounded_source_count,
        nonassertionSourceCount: summary.nonassertion_source_count,
        unsupportedSourceCount: summary.unsupported_source_count,
        unresolvedSourceCount: summary.unresolved_source_count,
        ...(summary.schema_version === 'retain-session-sources.v2' ? { sourceOnlySourceCount: summary.source_only_source_count } : {}),
      } }),
    }
    this.controller.recordManualFlushOutcome?.(resolvedScope, sessionId, flushResult)
    return flushResult
  }

  /** @inheritdoc */
  async retainFact(write: MemoryWrite): Promise<EngineRetainReceipt> {
    return this.controller.retainFact(write)
  }

  /** @inheritdoc */
  async updateEngineSettings(patch: EngineSettingsPatch): Promise<EngineStatusSnapshot> {
    await this.controller.applySettingsPatch(patch)
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async testPostgresConnection(pgConfig: { readonly connectionString: string }): Promise<EnginePostgresTestResult> {
    const t0 = Date.now()
    let engine: PgMemoryEngine | undefined
    try {
      const parsed = parsePgConnectionConfig(pgConfig.connectionString)
      engine = createPgMemoryEngine({
        ...parsed,
        maxPoolSize: parsed.maxPoolSize ?? 2,
        statementTimeoutMs: 5000,
      })
      const serverVersion = await requireReadyPostgres(engine)
      return {
        ok: true,
        latencyMs: Math.max(0, Date.now() - t0),
        detail: `Connected to ${serverVersion} (pgvector + pg_search + btree_gist ready)`,
      }
    } catch (err: unknown) {
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - t0),
        detail: err instanceof MemoryPipelineError ? err.message : 'Check the PostgreSQL connection and database access, then retry.',
      }
    } finally {
      if (engine !== undefined) {
        await engine.close().catch(() => {
          // Ignore pool cleanup error after failed probe.
        })
      }
    }
  }

  /** @inheritdoc */
  downloadLocalModelPack(
    options?: {
      readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined
      readonly packId?: string | undefined
      readonly provisionRuntimeIfMissing?: boolean | undefined
      readonly mirror?: string | undefined
    },
  ): Promise<EngineStatusSnapshot> {
    const targetTier: 'tier1_eco' | 'tier1_balanced' = options?.tier
      ?? (options?.packId?.includes('q4_k_m') === true ? 'tier1_eco' : 'tier1_balanced')
    const effectiveMirror = options?.mirror ?? this.controller.getLocalModelMirror?.()
    return this.runLocalDownload(async (manager, signal, onProgress) => {
      await manager.installTier(targetTier, {
        provisionRuntimeIfMissing: options?.provisionRuntimeIfMissing ?? true,
        includeOptionalReranker: targetTier === 'tier1_balanced' || options?.packId?.includes('reranker') === true,
        ...(effectiveMirror === undefined ? {} : { mirror: effectiveMirror }),
        signal,
        onProgress,
      })
      signal.throwIfAborted()
      const fromTier = manager.activeHardwareTier
      if (fromTier !== targetTier) manager.cancelBackgroundReindex()
      await manager.startRuntime({ tier: targetTier, signal })
      signal.throwIfAborted()
      if (fromTier !== targetTier) {
        manager.triggerBackgroundReindex({ fromTier, toTier: targetTier, handler: this.controller.reindexWorkSources })
      }
    })
  }

  private async runLocalDownload(
    transfer: (manager: OrsusLocalModelManager, signal: AbortSignal, progress: (value: LocalDownloadProgress) => void) => Promise<unknown>,
  ): Promise<EngineStatusSnapshot> {
    const manager = this.requireLocalModelManager()
    this.assertDownloadIdle()
    const abort = new AbortController()
    const settled = Promise.withResolvers<undefined>()
    this.download = { abort, settled: settled.promise }
    this.downloadState = 'downloading'
    this.downloadError = undefined
    this.lastDownloadProgress = null
    try {
      await transfer(manager, abort.signal, (progress) => {
        if (!abort.signal.aborted) this.lastDownloadProgress = progress
      })
      this.downloadState = 'idle'
    } catch (err: unknown) {
      this.downloadState = abort.signal.aborted ? 'idle' : 'error'
      if (!abort.signal.aborted) this.downloadError = err instanceof Error ? err.message : String(err)
    } finally {
      this.download = null
      this.lastDownloadProgress = null
      settled.resolve(undefined)
    }
    return this.getEngineStatus()
  }

  /** Stop the active installation and wait for its file and runtime operations to finish. */
  async stopDownload(): Promise<void> {
    const current = this.download
    if (current === null) return
    current.abort.abort()
    this.requireLocalModelManager().cancelDownload()
    await current.settled
  }

  /** @inheritdoc */
  async cancelLocalModelDownload(): Promise<EngineStatusSnapshot> {
    await this.stopDownload()
    return this.getEngineStatus()
  }

  private requireLocalModelManager(): OrsusLocalModelManager {
    const manager = this.controller.getLocalModelManager()
    if (manager === undefined) {
      throw new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Local model management is unavailable.' })
    }
    return manager
  }

  private assertDownloadIdle(): void {
    if (this.download !== null) {
      throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: 'Cancel the current model download first.' })
    }
  }

  private selectedPack(manager: OrsusLocalModelManager): 'tier1_eco' | 'tier1_balanced' {
    const resolvedHardwareTier = manager.activeHardwareTier
    if (resolvedHardwareTier === 'tier0_zero_download') {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Select a local model pack.' })
    }
    return resolvedHardwareTier
  }

  /** @inheritdoc */
  async verifyLocalModelPack(options?: { readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined }): Promise<EngineStatusSnapshot> {
    const manager = this.requireLocalModelManager()
    const tier = options?.tier ?? this.selectedPack(manager)
    this.assertDownloadIdle()
    await manager.verifyTierAssets(tier)
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async removeLocalModelPack(options?: { readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined }): Promise<EngineStatusSnapshot> {
    const manager = this.requireLocalModelManager()
    const tier = options?.tier ?? this.selectedPack(manager)
    this.assertDownloadIdle()
    await manager.removeTierPack(tier)
    this.downloadError = undefined
    this.downloadState = 'idle'
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async cancelLocalModelReindex(): Promise<EngineStatusSnapshot> {
    this.requireLocalModelManager().cancelBackgroundReindex()
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async unloadLocalModelPack(options?: { readonly clearCache?: boolean | undefined }): Promise<EngineStatusSnapshot> {
    const manager = this.requireLocalModelManager()
    await this.stopDownload()
    this.assertDownloadIdle()
    if (options?.clearCache === true) {
      await manager.uninstallTier1()
    } else {
      manager.cancelBackgroundReindex()
      await manager.setActiveTier('tier0_zero_download')
    }
    this.lastDownloadProgress = null
    this.downloadError = undefined
    this.downloadState = 'idle'
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async repairEngine(options: { readonly action: EngineDoctorRemediationAction }): Promise<EngineStatusSnapshot> {
    switch (options.action) {
      case 'none':
        break
      case 'provision_runtime':
        return this.runLocalDownload((manager, signal, onProgress) => manager.provisionRuntime({ signal, onProgress }))
      case 'install_tier1_eco':
        return this.downloadLocalModelPack({ tier: 'tier1_eco', provisionRuntimeIfMissing: true })
      case 'install_tier1_balanced':
        return this.downloadLocalModelPack({ tier: 'tier1_balanced', provisionRuntimeIfMissing: true })
      case 'start_runtime':
      case 'restart_runtime': {
        this.assertDownloadIdle()
        const manager = this.requireLocalModelManager()
        if (options.action === 'restart_runtime') await manager.stopRuntime()
        await manager.startRuntime()
        break
      }
      case 'stay_tier0_low_ram':
      case 'stay_tier0_low_disk':
      case 'stay_tier0_unsupported_platform':
        return this.unloadLocalModelPack()
      case 'reindex_storage': {
        const storage = this.controller.getPipeline().storage
        if (!isEmbeddedStorage(storage)) {
          throw new MemoryPipelineError({ code: 'DEPENDENCY_UNAVAILABLE', message: 'Local index repair requires embedded storage.' })
        }
        await storage.rebuildSearchIndexes()
        break
      }
      case 'retry_rejected_pieces':
        await this.retryRejectedPieces()
        break
    }
    return this.getEngineStatus()
  }

  private async retryRejectedPieces(): Promise<void> {
    const pipeline = this.controller.getPipeline()
    const limit = pipeline.config.maintenance.max_replay_jobs_per_run
    const pieces = await pipeline.storage.listRejectedPieces?.(this.tenantId, limit) ?? []
    const namespaces = [...new Set(pieces.map(piece => piece.namespace))]
    const result = await pipeline.forPerson(() => pipeline.retryRejectedPieces({
      tenant_id: this.tenantId,
      principal_id: 'memory-retry',
      actor_type: 'service',
      allowed_namespaces: namespaces,
      writable_namespaces: namespaces,
      deletable_namespaces: [],
      acl_version: 1,
    }))
    if (result.stopped !== undefined) {
      throw new MemoryPipelineError({
        code: result.stopped === 'LLM_NOT_CONFIGURED' ? 'LLM_NOT_CONFIGURED' : 'DEPENDENCY_UNAVAILABLE',
        message: 'The model could not be asked, so the messages are still not organised. Check the memory model or the hourly limit, then retry.',
      })
    }
  }

  /** @inheritdoc */
  async createBackup(options?: { readonly targetPath?: string | undefined }): Promise<EngineBackupResult> {
    const createdAt = new Date().toISOString()
    const embeddedPath = this.controller.getEmbeddedPath()
    const storage = this.controller.getPipeline().storage
    if (this.controller.getStorageMode() !== 'embedded' || embeddedPath === undefined || !isEmbeddedStorage(storage)) {
      return {
        ok: false,
        backupPath: '',
        bytes: 0,
        tombstonesCount: 0,
        createdAt,
        detail: 'Local SQLite backup requires an active embedded memory database.',
      }
    }

    const stamp = createdAt.replaceAll(':', '-').replaceAll('.', '-')
    const targetPath = options?.targetPath !== undefined && options.targetPath.trim().length > 0
      ? resolve(options.targetPath)
      : join(dirname(embeddedPath), 'backups', `agent-memory-backup-${stamp}.sqlite`)
    if (resolve(storage.getDatabasePath()) === targetPath) {
      return {
        ok: false,
        backupPath: '',
        bytes: 0,
        tombstonesCount: 0,
        createdAt,
        detail: 'Choose a backup path other than the live memory database.',
      }
    }

    await storage.backupToFile(targetPath)
    const tombstones = await storage.exportTombstones()
    await writeFile(`${targetPath}.tombstones.json`, `${JSON.stringify({ createdAt, tombstones }, null, 2)}\n`, 'utf8')
    const fileStats = await stat(targetPath)
    return {
      ok: true,
      backupPath: targetPath,
      bytes: fileStats.size,
      tombstonesCount: tombstones.length,
      createdAt,
      detail: `Created a consistent SQLite backup with ${tombstones.length} tombstones.`,
    }
  }

  /** @inheritdoc */
  async restoreBackup(
    options: { readonly backupPath: string; readonly replayTombstones?: boolean | undefined },
  ): Promise<EngineRestoreResult> {
    const restoredAt = new Date().toISOString()
    const resolvedBackup = resolve(options.backupPath)
    const fail = (detail: string): EngineRestoreResult => ({
      ok: false,
      restoredFromPath: resolvedBackup,
      factsPurgedByTombstones: 0,
      readBarrierLifted: false,
      restoredAt,
      detail,
    })
    if (this.controller.getStorageMode() !== 'embedded' || this.controller.restoreEmbeddedStorage === undefined) {
      return fail('Local SQLite restore requires the embedded memory engine.')
    }
    if (options.replayTombstones === false) {
      return fail('Memory restore requires replay of deletion tombstones.')
    }
    if (!existsSync(resolvedBackup)) return fail(`Backup file not found: ${resolvedBackup}`)

    try {
      const tombstones = await readBackupTombstones(resolvedBackup)
      const replay = await this.controller.restoreEmbeddedStorage(resolvedBackup, tombstones)
      return {
        ok: true,
        restoredFromPath: resolvedBackup,
        factsPurgedByTombstones: replay.factsPurged,
        readBarrierLifted: replay.readBarrierLifted,
        restoredAt,
        detail: `Restored SQLite backup with ${replay.tombstonesReplayed} deletion tombstones replayed.`,
      }
    } catch (error) {
      return fail(`Memory restore failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function mergePipelineTuningIntoConfig(
  base: PipelineConfig,
  tuning: EnginePipelineTuning,
): PipelineConfig {
  const retain = tuning.idleFlushMs === undefined
    ? base.retain
    : { ...base.retain, idle_flush_ms: tuning.idleFlushMs }
  const reflect = tuning.consolidateTriggerTokens === undefined
    ? base.reflect
    : { ...base.reflect, consolidation_trigger_tokens: tuning.consolidateTriggerTokens }
  const recall = {
    ...base.recall,
    ...(tuning.maxContextTokens === undefined ? {} : { max_context_tokens: tuning.maxContextTokens }),
    ...(tuning.rerankCandidates === undefined ? {} : { rerank_candidates: tuning.rerankCandidates }),
    ...(tuning.maxGapRounds === undefined ? {} : { max_gap_rounds: tuning.maxGapRounds }),
  }
  const runtime = {
    ...base.runtime,
    ...(tuning.llmDeadlineMs === undefined ? {} : { llm_deadline_ms: tuning.llmDeadlineMs }),
    ...(tuning.rerankDeadlineMs === undefined ? {} : { rerank_deadline_ms: tuning.rerankDeadlineMs }),
  }
  return resolvePipelineConfig({
    retain,
    reflect,
    recall,
    runtime,
    maintenance: base.maintenance,
  })
}

function validatePipelineTuningPatch(tuning: EnginePipelineTuning): EnginePipelineTuning {
  if (tuning.pgMaxConnections !== undefined
    && (!Number.isSafeInteger(tuning.pgMaxConnections) || tuning.pgMaxConnections < 1 || tuning.pgMaxConnections > 128)) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'pgMaxConnections must be an integer from 1 to 128.',
    })
  }
  const localModelMirror = tuning.localModelMirror === undefined ? undefined : tuning.localModelMirror.trim()
  const localModelDir = tuning.localModelDir === undefined ? undefined : tuning.localModelDir.trim()
  return {
    ...tuning,
    ...(tuning.localModelMirror === undefined ? {} : { localModelMirror }),
    ...(tuning.localModelDir === undefined ? {} : { localModelDir }),
  }
}

function buildPipelineTuningSnapshot(
  config: PipelineConfig,
  extras: {
    readonly pgMaxConnections?: number | undefined
    readonly localModelMirror?: string | undefined
    readonly localModelDir?: string | undefined
  },
): EnginePipelineTuning {
  return {
    idleFlushMs: config.retain.idle_flush_ms,
    consolidateTriggerTokens: config.reflect.consolidation_trigger_tokens,
    maxContextTokens: config.recall.max_context_tokens,
    rerankCandidates: config.recall.rerank_candidates,
    maxGapRounds: config.recall.max_gap_rounds,
    llmDeadlineMs: config.runtime.llm_deadline_ms,
    rerankDeadlineMs: config.runtime.rerank_deadline_ms,
    ...(extras.pgMaxConnections === undefined ? {} : { pgMaxConnections: extras.pgMaxConnections }),
    ...(extras.localModelMirror === undefined || extras.localModelMirror.length === 0 ? {} : { localModelMirror: extras.localModelMirror }),
    ...(extras.localModelDir === undefined || extras.localModelDir.length === 0 ? {} : { localModelDir: extras.localModelDir }),
  }
}

function mergeRetainFlushOverrides(
  pipelineOverrides: Readonly<Record<string, unknown>> | undefined,
  idleFlushMs: number | undefined,
  flushDeadlineMs: number | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (idleFlushMs === undefined && flushDeadlineMs === undefined) return pipelineOverrides
  const base = pipelineOverrides ?? {}
  const rawRetain = Object.hasOwn(base, 'retain') ? base['retain'] : undefined
  if (rawRetain !== undefined && !isPlainObject(rawRetain)) {
    return base
  }
  return {
    ...base,
    retain: {
      ...(rawRetain ?? {}),
      ...(idleFlushMs === undefined ? {} : { idle_flush_ms: idleFlushMs }),
      ...(flushDeadlineMs === undefined ? {} : { flush_deadline_ms: flushDeadlineMs }),
    },
  }
}

/**
 * Cordis function plugin mounting {@link MemoryPipelineServiceAdapter} onto `ctx.memory` and
 * {@link OrsusMemoryEngineServiceImpl} onto `ctx.memoryEngine` with strict reverse-order teardown
 * (lifecycle flush & admission gate -> service withdrawal -> resource cleanup).
 * @param ctx - Cordis plugin context.
 * @param config - pre-constructed pipeline instance and optional resource teardown callback.
 */
export function applyMemoryPipelineBridge(ctx: Context, config: MemoryPipelineCordisBridgeConfig): void {
  const flushTiming = config.idleFlushMs === undefined && config.flushDeadlineMs === undefined
    ? config.pipeline.config.retain
    : resolvePipelineConfig(mergeRetainFlushOverrides(undefined, config.idleFlushMs, config.flushDeadlineMs)).retain
  const idleFlushMs = config.idleFlushMs ?? config.pipeline.config.retain.idle_flush_ms
  const flushDeadlineMs = config.flushDeadlineMs ?? config.pipeline.config.retain.flush_deadline_ms
  const maxTrackedSessions = Math.max(flushTiming.session_hint_capacity, config.pipeline.config.retain.session_hint_capacity)

  ctx.effect(function* () {
    // 1. Register underlying resource teardown first so it runs LAST during reverse disposal.
    yield ctx.effect(() => async () => {
      await config.onDispose?.()
    })

    const activePipeline = config.pipeline
    const tenantId = config.tenantId ?? DEFAULT_BRIDGE_TENANT_ID
    let currentExperimental: EngineExperimentalFlags = {
      fsrsAffectRanking: false,
      graphPprEnabled: true,
      bitemporalViewEnabled: true,
    }
    let roleOverrides: EngineLlmRoleOverrides = {}
    let recallSize: RecallSize = 'auto'
    let currentPgMaxConnections: number | undefined
    let currentLocalModelMirror: string | undefined
    let currentLocalModelDir: string | undefined

    const lifecycleRef: { current?: SessionFlushLifecycleController } = {}

    // 2. Mount `MemoryPipelineServiceAdapter` (extends Cordis `Service` -> registers `ctx.memory`).
    const memoryService = new MemoryPipelineServiceAdapter(ctx, {
      ...config,
      graphExpansionEnabled: () => currentExperimental.graphPprEnabled ?? true,
      recallSize: () => recallSize,
      onSessionSourcesAdopted: (sessionId, resident, scope) => {
        config.onSessionSourcesAdopted?.(sessionId, resident, scope)
        lifecycleRef.current?.noteSessionTarget(sessionId, resident, scope, true)
      },
    })
    const engineService: OrsusMemoryEngineServiceImpl = new OrsusMemoryEngineServiceImpl(ctx, tenantId, {
      getPipeline: () => activePipeline,
      prepareRecallAdmission: namespaces => memoryService.prepareRecallAdmission(namespaces),
      retainFact: write => memoryService.retainFact(write),
      ...retainFlushHooks(() => flushLifecycle),
      getStorageMode: () => config.storageMode ?? 'embedded',
      getEmbeddedPath: () => config.embeddedPath,
      getPostgresHostDisplay: () => config.postgresHostDisplay,
      getMigrationStatus: () => config.migration,
      getRoleOverrides: () => roleOverrides,
      getExperimentalFlags: () => currentExperimental,
      getRecallSize: () => recallSize,
      getPipelineTuning: () => buildPipelineTuningSnapshot(activePipeline.config, {
        pgMaxConnections: currentPgMaxConnections,
        localModelMirror: currentLocalModelMirror,
        localModelDir: currentLocalModelDir,
      }),
      getLocalModelMirror: () => currentLocalModelMirror,
      getLocalModelManager: () => config.localModelManager,
      applySettingsPatch: async (patch) => {
        if (patch.recallSize !== undefined) {
          if (!isValidRecallSize(patch.recallSize)) {
            throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'recallSize must be auto, small, medium, large, or an integer from 64 to 128000.' })
          }
          recallSize = patch.recallSize
        }
        if (patch.modelCallsPerHour !== undefined) {
          if (!Number.isSafeInteger(patch.modelCallsPerHour) || patch.modelCallsPerHour < 0) {
            throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'modelCallsPerHour must be a non-negative integer.' })
          }
          activePipeline.chooseModelLimit(patch.modelCallsPerHour)
          flushLifecycle.retryNow()
        }
        if (patch.pipelineTuning !== undefined) {
          const validated = validatePipelineTuningPatch(patch.pipelineTuning)
          const nextConfig = mergePipelineTuningIntoConfig(activePipeline.config, validated)
          activePipeline.updateConfig(nextConfig)
          if (validated.idleFlushMs !== undefined) flushLifecycle.setIdleFlushMs(nextConfig.retain.idle_flush_ms)
          if (validated.pgMaxConnections !== undefined) currentPgMaxConnections = validated.pgMaxConnections
          if (validated.localModelMirror !== undefined) currentLocalModelMirror = validated.localModelMirror || undefined
          if (validated.localModelDir !== undefined) currentLocalModelDir = validated.localModelDir || undefined
        }
        if (patch.llmRoleOverrides !== undefined) {
          roleOverrides = { ...patch.llmRoleOverrides }
        }
        if (patch.experimental !== undefined) {
          currentExperimental = {
            fsrsAffectRanking: false,
            graphPprEnabled: patch.experimental.graphPprEnabled ?? currentExperimental.graphPprEnabled,
            bitemporalViewEnabled: patch.experimental.bitemporalViewEnabled ?? currentExperimental.bitemporalViewEnabled,
          }
        }
        await Promise.resolve()
      },
    })

    const flushLifecycle: SessionFlushLifecycleController = new SessionFlushLifecycleController({
      idleFlushMs,
      flushDeadlineMs,
      retryMs: config.pipeline.config.retain.worker_retry_ms,
      modelBlockedForMs: () => activePipeline.modelBlockedForMs(),
      maxTrackedSessions,
      listObservedNamespaces: sessionId => activePipeline.listObservedNamespacesForSession(tenantId, sessionId),
      resumeSessionLimit: config.pipeline.config.retain.resume_session_limit,
      listPendingSessions: async limit =>
        activePipeline.storage.recentPendingRetainSessions?.(tenantId, CONVERSATION_SOURCE_ID, limit) ?? [],
      ...flushTargetHooks(ctx, engineService),
      timerHost: config.flushTimerHost,
    })
    lifecycleRef.current = flushLifecycle

    // 3. Expose `ctx.memoryEngine` and `ctx.memoryExtractionEvidence` as scoped Cordis services.
    yield* provideEngineServices(ctx, engineService, memoryService)

    // 4. Attach Session close/idle retain flush lifecycle and tear it down FIRST before service withdrawal and backend close.
    flushLifecycle.attach(ctx)
    yield ctx.effect(() => async () => {
      await flushLifecycle.dispose()
      await engineService.stopDownload()
      await memoryService.stopAdmission()
    })
  })
}

function openEmbeddedStorageSync(
  embeddedPath: string,
  legacySqlitePath: string | undefined,
  tenantId: string,
  angularSearch: EmbeddedAngularSearchConfig | undefined,
  sourceSpanMaxCodePoints: number,
  limits: EmbeddedStorageThreadLimits,
): {
  readonly storage: CompleteMemoryStoragePort
  readonly ready: Promise<void>
  readonly migrationPromise: Promise<MigrationOutcome | undefined>
  readonly close: () => Promise<void>
} {
  const storage = new WorkerEmbeddedStorage({ dbPath: embeddedPath, angularSearch, sourceSpanMaxCodePoints }, limits)
  // Queued before any other call, so nothing reads the database ahead of the import.
  const migrationPromise: Promise<MigrationOutcome | undefined> =
    legacySqlitePath !== undefined && resolve(legacySqlitePath) !== resolve(embeddedPath) && existsSync(legacySqlitePath)
      ? storage.migrateLegacy(legacySqlitePath, {
        tenantId,
        ignoreMissing: true,
      }).then((report): EngineMigrationStatus => ({
        migratedFromLegacy: !report.alreadyMigrated && (report.factsMigrated > 0 || report.episodesMigrated > 0),
        ...(report.backupPath === null ? {} : { legacyBackupPath: report.backupPath }),
        migratedFactsCount: report.factsMigrated,
      })).catch((error: unknown): MigrationOutcome => ({
        issue: error instanceof EmbeddedMemoryError && error.code === 'VALIDATION_FAILED'
          ? 'invalid_database'
          : 'import_failed',
      }))
      : Promise.resolve(undefined)

  return {
    storage,
    ready: storage.ready(),
    migrationPromise,
    close: () => storage.close(),
  }
}

/** Whether the active store is the local SQLite one, on its own thread or given by a storage factory. */
function isEmbeddedStorage(storage: unknown): storage is EmbeddedMemoryStorage | WorkerEmbeddedStorage {
  return storage instanceof WorkerEmbeddedStorage || storage instanceof EmbeddedMemoryStorage
}

/** Optional Host service that stores a change of one profile entry. */
interface ProfileSettingsHost {
  get(key: 'settings'): {
    configure(presentation: { auto?: boolean }, owner: Context['fiber']): () => void
    mutate(entry: string, ops: readonly { readonly op: 'set'; readonly path: string[]; readonly value: unknown }[]): Promise<void>
  } | undefined
}

/** The profile entry the loader records on a fiber it started. */
type ProfileFiber = Context['fiber'] & { readonly entry?: { readonly options: { readonly id: string } } | undefined }

/** Waits for a service that this package does not depend on, so its name is absent from the context's types. */
interface OptionalServiceHost {
  inject(services: string[], callback: (scope: Context) => void): unknown
}

/** Credential reference of a PostgreSQL address entered in Memory Settings. */
const POSTGRES_URL_CREDENTIAL = 'ORSUS_MEMORY_POSTGRES_URL'

/** Optional Host service that stores secrets. */
interface CredentialHost {
  get(key: 'credentials'): {
    resolve(ref: string): Promise<{ readonly value: string } | undefined>
    set(ref: string, value: string): Promise<void>
  } | undefined
}

/** Optional Host service that names the person at this computer. */
interface LocalOwnerHost {
  get(key: 'resolveLocalSpaceOwner'): ((spaceId?: string) => { readonly principalId: string } | undefined) | undefined
}

/**
 * Release-ready Orsus Cordis plugin (`apply`) mounting the verified 8-stage memory engine with
 * zero-Docker embedded storage default, Orsus `ctx.llm` binding (zero separate API keys),
 * compact Tier 0/1 local retrieval management, and both `ctx.memory` + `ctx.memoryEngine`.
 * @param ctx - Orsus Cordis plugin context.
 * @param rawConfig - validated {@link OrsusMemoryEnginePluginConfig}.
 */
export function apply(ctx: Context, rawConfig: OrsusMemoryEnginePluginConfig = {}): void {
  const initialTuning = rawConfig.pipelineTuning?.get()
  const basePipelineConfig = resolvePipelineConfig(
    mergeRetainFlushOverrides(rawConfig.pipeline, rawConfig.idleFlushMs, rawConfig.flushDeadlineMs),
  )
  let pipelineConfig = initialTuning === undefined
    ? basePipelineConfig
    : mergePipelineTuningIntoConfig(basePipelineConfig, validatePipelineTuningPatch(initialTuning))
  const orsusHome = defaultOrsusMemoryHome()
  let configuredPgMaxConnections = initialTuning?.pgMaxConnections
  let configuredLocalModelMirror = initialTuning?.localModelMirror?.trim() || undefined
  let configuredLocalModelDir = initialTuning?.localModelDir?.trim() || rawConfig.localModelDir || join(orsusHome, 'models', 'memory')
  const storageChoice = rawConfig.storageChoice?.get() ?? 'configured'
  let storageMode: OrsusMemoryStorageMode = storageChoice === 'configured' ? rawConfig.storageMode ?? 'embedded' : storageChoice
  const embeddedPath = rawConfig.path ?? join(orsusHome, 'memory', 'agent-memory.sqlite')
  const legacySqlitePath = rawConfig.legacySqlitePath ?? defaultLegacySqlitePath(embeddedPath)
  let postgresUrl = rawConfig.postgresUrl
  const postgresDenseSearch = resolveDenseSearchPolicy(rawConfig.postgresDenseSearch)
  const tenantId = rawConfig.tenantId ?? DEFAULT_BRIDGE_TENANT_ID
  // Set only while no profile stores the choice; it then lasts until the process ends.
  let unsavedRoleOverrides: EngineLlmRoleOverrides | undefined
  const getRoleOverrides = (): EngineLlmRoleOverrides => unsavedRoleOverrides ?? rawConfig.llmRoleOverrides?.get() ?? {}
  const profileHost: ProfileSettingsHost = ctx
  const optionalServices: OptionalServiceHost = ctx
  const profileFiber: ProfileFiber = ctx.fiber
  const saveRoleOverrides = async (chosen: EngineLlmRoleOverrides): Promise<void> => {
    const settings = profileHost.get('settings')
    const entry = profileFiber.entry?.options.id
    if (settings === undefined || entry === undefined) {
      unsavedRoleOverrides = { ...chosen }
      return
    }
    await settings.mutate(entry, [{ op: 'set', path: ['llmRoleOverrides'], value: { ...chosen } }])
  }
  const credentialHost: CredentialHost = ctx
  const canKeepStorage = (): boolean =>
    rawConfig.storageFactory === undefined && profileHost.get('settings') !== undefined
    && credentialHost.get('credentials') !== undefined && profileFiber.entry !== undefined
  const saveStorageChoice = async (enteredUrl: string | undefined): Promise<void> => {
    const entry = profileFiber.entry?.options.id
    if (!canKeepStorage() || entry === undefined) return
    // The address is stored first, so that a stored PostgreSQL choice always finds one.
    if (enteredUrl !== undefined) await credentialHost.get('credentials')?.set(POSTGRES_URL_CREDENTIAL, enteredUrl)
    await profileHost.get('settings')?.mutate(entry, [{ op: 'set', path: ['storageChoice'], value: storageMode }])
  }
  // Memory Settings edits the choice, so no generated settings page is offered.
  optionalServices.inject(['settings'], (scope) => {
    const host: ProfileSettingsHost = scope
    const settings = host.get('settings')
    if (settings !== undefined) scope.effect(() => settings.configure({ auto: false }, ctx.fiber))
  })
  let experimental: EngineExperimentalFlags = {
    fsrsAffectRanking: false,
    graphPprEnabled: rawConfig.experimental?.graphPprEnabled ?? true,
    bitemporalViewEnabled: rawConfig.experimental?.bitemporalViewEnabled ?? true,
  }

  const awaitsStoredUrl = rawConfig.storageFactory === undefined && storageChoice !== 'configured' && postgresUrl === undefined
  if (rawConfig.storageFactory === undefined && !awaitsStoredUrl && (storageMode === 'postgres' || postgresUrl !== undefined)) {
    parsePgConnectionConfig(postgresUrl)
  }

  const localModelManager = new OrsusLocalModelManager({
    storageDir: configuredLocalModelDir,
  })
  const localRetrieval = createLocalModelManagerRetrievalPort(localModelManager)
  const models = createOrsusCtxLlmAdapter({
    ctx,
    getRoleOverrides,
    timeoutMs: pipelineConfig.runtime.llm_deadline_ms,
    getTimeoutMs: () => pipelineConfig.runtime.llm_deadline_ms,
    defaultMaxOutputTokens: pipelineConfig.runtime.retain_max_output_tokens,
    localRetrieval,
  })
  const math = createMemoryMathAdapter()

  const host: LocalOwnerHost = ctx
  let unsavedCallLimit: number | undefined
  let unsavedRecallSize: RecallSize | undefined
  const chosenCallLimit = (): number | undefined => unsavedCallLimit ?? rawConfig.modelCallsPerHour?.get()
  const chosenRecallSize = (): RecallSize => unsavedRecallSize ?? rawConfig.recallSize?.get() ?? 'auto'
  const currentPipelineTuning = (): EnginePipelineTuning => buildPipelineTuningSnapshot(pipelineConfig, {
    pgMaxConnections: configuredPgMaxConnections ?? (postgresUrl === undefined || rawConfig.storageFactory !== undefined
      ? undefined
      : parsePgConnectionConfig(postgresUrl).maxPoolSize),
    localModelMirror: configuredLocalModelMirror,
    localModelDir: configuredLocalModelDir,
  })
  const saveMemoryChoices = async (patch: EngineSettingsPatch): Promise<void> => {
    const settings = profileHost.get('settings')
    const entry = profileFiber.entry?.options.id
    const changes = [
      ...(patch.modelCallsPerHour === undefined ? [] : [{ op: 'set' as const, path: ['modelCallsPerHour'], value: patch.modelCallsPerHour }]),
      ...(patch.recallSize === undefined ? [] : [{ op: 'set' as const, path: ['recallSize'], value: patch.recallSize }]),
      ...(patch.pipelineTuning === undefined ? [] : [{ op: 'set' as const, path: ['pipelineTuning'], value: currentPipelineTuning() }]),
    ]
    if (changes.length === 0) return
    if (settings !== undefined && entry !== undefined) await settings.mutate(entry, changes)
    // Kept in this process too, so the choice applies even where no profile stores it.
    unsavedCallLimit = patch.modelCallsPerHour ?? unsavedCallLimit
    unsavedRecallSize = patch.recallSize ?? unsavedRecallSize
  }
  const modelGate = createModelGate(pipelineConfig, undefined, chosenCallLimit)
  const buildPipelineFor = (storage: CompleteMemoryStoragePort): MemoryPipeline =>
    new MemoryPipeline({
      storage,
      modelGate,
      models,
      math,
      config: pipelineConfig,
      localOwnerSpeaker: (namespace) => {
        const spaceId = namespace.startsWith('team:') ? namespace.slice('team:'.length) : undefined
        const owner = host.get('resolveLocalSpaceOwner')?.(spaceId)
        return owner === undefined ? undefined : `human:${owner.principalId}`
      },
    })

  ctx.effect(function* () {
    let active: {
      readonly pipeline: MemoryPipeline
      readonly close: () => Promise<void>
    } | undefined
    let migrationStatus: MigrationOutcome | undefined
    let startupFailure: string | undefined
    let accepting = true

    const installStorage = (storage: CompleteMemoryStoragePort, close: () => Promise<void>): void => {
      active = { pipeline: buildPipelineFor(storage), close }
      startupFailure = undefined
    }
    const storageIssue = (): string | undefined => {
      if (!accepting) return 'Memory storage is shutting down.'
      if (active !== undefined) return undefined
      return startupFailure ?? 'Memory storage is opening.'
    }
    const describeStorageFailure = (error: unknown): string =>
      rawConfig.storageFactory === undefined && error instanceof MemoryPipelineError
        ? error.message
        : 'Memory storage could not start. Check the configured storage and retry in Orsus Memory Settings.'
    const unavailable = (): MemoryPipelineError => new MemoryPipelineError({
      code: 'DEPENDENCY_UNAVAILABLE',
      message: storageIssue() ?? 'Memory storage is unavailable.',
    })
    const getPipeline = (): MemoryPipeline => {
      if (!accepting || active === undefined) throw unavailable()
      return active.pipeline
    }

    const openEmbedded = () => openEmbeddedStorageSync(
      embeddedPath, legacySqlitePath, tenantId, rawConfig.angularSearch, pipelineConfig.retain.source_span_max_codepoints,
      {
        queueLimit: pipelineConfig.runtime.storage_queue_limit,
        callTimeoutMs: pipelineConfig.runtime.storage_call_timeout_ms,
        onFailure: (error) => { ctx.logger.warn(`Memory storage failed: ${error.message}`) },
      },
    )

    let initPromise: Promise<void> = Promise.resolve()
    if (rawConfig.storageFactory === undefined && storageMode === 'embedded') {
      const opened = openEmbedded()
      installStorage(opened.storage, opened.close)
      // Calls made meanwhile wait in the store's queue. A database that cannot be opened is withdrawn,
      // so that the failure is reported and Memory Settings can retry it.
      initPromise = Promise.all([
        opened.ready.catch(async (error: unknown) => {
          active = undefined
          startupFailure = describeStorageFailure(error)
          await opened.close()
        }),
        opened.migrationPromise,
      ]).then(([, mig]) => {
        migrationStatus = mig
      })
    }

    let storageChange = Promise.resolve()
    const changeStorage = <T>(change: () => Promise<T>): Promise<T> => {
      const pending = storageChange.then(async () => {
        await memoryService.pauseWorkProjection()
        try {
          return await change()
        } finally {
          memoryService.resumeWorkProjection()
        }
      })
      storageChange = pending.then(() => {}, () => {})
      return pending
    }

    const openStorageAsync = async (
      nextMode: OrsusMemoryStorageMode,
      nextPgUrl: string | undefined,
    ): Promise<{
      readonly storage: CompleteMemoryStoragePort
      readonly migration?: MigrationOutcome | undefined
      readonly close: () => Promise<void>
    }> => {
      if (rawConfig.storageFactory !== undefined) {
        return rawConfig.storageFactory({
          storageMode: nextMode,
          embeddedPath,
          legacySqlitePath,
          postgresUrl: nextPgUrl,
        })
      }
      if (nextMode === 'postgres') {
        const pgEngine = createPgMemoryEngine({
          ...parsePgConnectionConfig(nextPgUrl),
          denseSearch: postgresDenseSearch,
          sourceSpanMaxCodePoints: pipelineConfig.retain.source_span_max_codepoints,
        })
        try {
          await requireReadyPostgres(pgEngine)
        } catch (error) {
          await pgEngine.close().catch((_closeError: unknown) => {
            // Preserve the initialization error after attempting to close the failed pool.
          })
          if (error instanceof MemoryPipelineError) throw error
          throw new MemoryPipelineError({
            code: 'DEPENDENCY_UNAVAILABLE',
            message: 'PostgreSQL memory storage could not start. Check the connection in Orsus Memory Settings and retry.',
            cause: error,
          })
        }
        return { storage: new PgStorageAdapter(pgEngine), close: () => pgEngine.close() }
      }
      const opened = openEmbedded()
      try {
        await opened.ready
      } catch (error) {
        await opened.close()
        throw error
      }
      const migration = await opened.migrationPromise
      return { storage: opened.storage, migration, close: opened.close }
    }

    // 1. Register teardown first so storage + local model runtime close LAST during reverse disposal.
    yield ctx.effect(() => async () => {
      await initPromise.catch(() => {
        // Wait for any in-flight initialization before closing handles.
      })
      await storageChange
      await engineService.stopDownload()
      await localModelManager.dispose().catch(() => {
        // Best-effort runtime shutdown.
      })
      await active?.close().catch(() => {
        // Best-effort storage shutdown.
      })
    })

    // 2. Mount `ctx.memory` and `ctx.memoryEngine`.
    const lifecycleRef: { current?: SessionFlushLifecycleController } = {}
    const memoryService = new MemoryPipelineServiceAdapter(ctx, {
      pipeline: getPipeline,
      workPollMs: pipelineConfig.retain.worker_poll_ms,
      workStorageReady: () => initPromise,
      legacyPolicyPath: rawConfig.legacySqlitePath ?? (tenantId === DEFAULT_BRIDGE_TENANT_ID ? legacySqlitePath : undefined),
      graphExpansionEnabled: () => experimental.graphPprEnabled ?? true,
      recallSize: chosenRecallSize,
      onSessionSourcesAdopted: (sessionId, resident, scope) => {
        lifecycleRef.current?.noteSessionTarget(sessionId, resident, scope, true)
      },
      tenantId,
      storageMode,
      embeddedPath,
      postgresHostDisplay: sanitizePostgresDisplay(postgresUrl),
      localModelManager,
    })

    const engineService: OrsusMemoryEngineServiceImpl = new OrsusMemoryEngineServiceImpl(ctx, tenantId, {
      getPipeline,
      prepareRecallAdmission: namespaces => memoryService.prepareRecallAdmission(namespaces),
      retainFact: write => memoryService.retainFact(write),
      ...retainFlushHooks(() => flushLifecycle),
      getStorageUnavailableReason: storageIssue,
      getStorageMode: () => storageMode,
      getEmbeddedPath: () => embeddedPath,
      getPostgresHostDisplay: () => sanitizePostgresDisplay(postgresUrl),
      keepsStorageChoice: canKeepStorage,
      getPostgresOptions: () => {
        if (postgresUrl === undefined || rawConfig.storageFactory !== undefined) return {}
        const { sslMode, maxPoolSize } = parsePgConnectionConfig(postgresUrl)
        return {
          ...(sslMode === undefined ? {} : { postgresSslMode: sslMode }),
          ...(maxPoolSize === undefined ? {} : { postgresMaxPoolSize: maxPoolSize }),
        }
      },
      getMigrationStatus: () => migrationStatus !== undefined && 'issue' in migrationStatus ? undefined : migrationStatus,
      getMigrationIssue: () => {
        if (migrationStatus === undefined || !('issue' in migrationStatus)) return undefined
        return migrationStatus.issue === 'invalid_database'
          ? 'Legacy memory import failed. Check that the selected database is an Orsus memory.sqlite version 1–8 and restart.'
          : 'Legacy memory import failed. Check the old database, file permissions and free disk space, then restart.'
      },
      getRoleOverrides,
      getExperimentalFlags: () => experimental,
      getRecallSize: chosenRecallSize,
      getPipelineTuning: currentPipelineTuning,
      getLocalModelMirror: () => configuredLocalModelMirror,
      getLocalModelManager: () => localModelManager,
      reindexWorkSources: context => memoryService.reindexWorkSources(context),
      restoreEmbeddedStorage: (backupPath, manifestTombstones) => changeStorage(async () => {
        await initPromise
        const activeStorage = getPipeline().storage
        if (storageMode !== 'embedded' || !isEmbeddedStorage(activeStorage)) {
          throw new Error('Local SQLite restore requires an active embedded memory database.')
        }
        if (resolve(activeStorage.getDatabasePath()) !== resolve(embeddedPath)) {
          throw new Error('The active database does not match the configured SQLite restore path.')
        }
        if (resolve(embeddedPath) === backupPath) {
          throw new Error('Choose a backup path other than the live memory database.')
        }
        const staging = await mkdtemp(join(dirname(embeddedPath), '.memory-restore-'))
        try {
          const latest = await activeStorage.closeForRestore()
          try {
            const ledger = new Map<string, DurableEmbeddedTombstone>()
            for (const item of [...manifestTombstones, ...latest.tombstones]) {
              ledger.set(JSON.stringify([item.tenant_id, item.tombstone_id]), item)
            }
            const stagedPath = join(staging, 'restored.sqlite')
            const replay = await EmbeddedMemoryStorage.restoreWithTombstoneReplay({
              backupPath,
              targetPath: stagedPath,
              sourceSpanMaxCodePoints: pipelineConfig.retain.source_span_max_codepoints,
              tombstones: [...ledger.values()],
              factControls: latest.factControls,
            })
            const sidecars = (path: string): boolean =>
              existsSync(`${path}-wal`) || existsSync(`${path}-shm`) || existsSync(`${path}-journal`)
            if (sidecars(embeddedPath) || sidecars(stagedPath)) {
              throw new Error('Close other SQLite connections before replacing the memory database.')
            }
            await rename(stagedPath, embeddedPath)
            return replay
          } finally {
            const opened = openEmbedded()
            installStorage(opened.storage, opened.close)
            await opened.ready
          }
        } finally {
          await rm(staging, { recursive: true, force: true })
        }
      }),
      applySettingsPatch: patch => changeStorage(async () => {
        await initPromise
        if (!accepting) throw unavailable()
        if (patch.recallSize !== undefined && !isValidRecallSize(patch.recallSize)) {
          throw new MemoryPipelineError({
            code: 'VALIDATION_FAILED',
            message: 'recallSize must be auto, small, medium, large, or an integer from 64 to 128000.',
          })
        }
        if (patch.modelCallsPerHour !== undefined && (!Number.isSafeInteger(patch.modelCallsPerHour) || patch.modelCallsPerHour < 0)) {
          throw new MemoryPipelineError({
            code: 'VALIDATION_FAILED',
            message: 'modelCallsPerHour must be a non-negative integer.',
          })
        }
        const validatedTuning = patch.pipelineTuning === undefined ? undefined : validatePipelineTuningPatch(patch.pipelineTuning)
        const nextPipelineConfig = validatedTuning === undefined
          ? undefined
          : mergePipelineTuningIntoConfig(pipelineConfig, validatedTuning)
        const nextMode = patch.storageMode ?? storageMode
        const nextPgUrl = patch.postgresUrl ?? postgresUrl
        const retarget = nextMode !== storageMode || (nextMode === 'postgres' && nextPgUrl !== postgresUrl)
        const retry = active === undefined && (patch.storageMode !== undefined || patch.postgresUrl !== undefined)
        if (retarget || retry) {
          if (retry && !retarget) startupFailure = undefined
          const opened = await openStorageAsync(nextMode, nextPgUrl).catch((error: unknown) => {
            if (retry && !retarget) startupFailure = describeStorageFailure(error)
            throw error
          })
          const previous = active
          installStorage(opened.storage, opened.close)
          migrationStatus = opened.migration
          storageMode = nextMode
          postgresUrl = nextPgUrl
          await previous?.close().catch(() => {
            // Best-effort close of previous storage backend.
          })
        } else if (patch.postgresUrl !== undefined) {
          if (rawConfig.storageFactory === undefined) parsePgConnectionConfig(patch.postgresUrl)
          postgresUrl = patch.postgresUrl
        }
        if (nextPipelineConfig !== undefined && validatedTuning !== undefined) {
          pipelineConfig = nextPipelineConfig
          active?.pipeline.updateConfig(pipelineConfig)
          if (validatedTuning.idleFlushMs !== undefined) flushLifecycle.setIdleFlushMs(pipelineConfig.retain.idle_flush_ms)
          if (validatedTuning.pgMaxConnections !== undefined) configuredPgMaxConnections = validatedTuning.pgMaxConnections
          if (validatedTuning.localModelMirror !== undefined) configuredLocalModelMirror = validatedTuning.localModelMirror || undefined
          if (validatedTuning.localModelDir !== undefined) {
            configuredLocalModelDir = validatedTuning.localModelDir || join(orsusHome, 'models', 'memory')
          }
        }
        if (patch.storageMode !== undefined || patch.postgresUrl !== undefined) await saveStorageChoice(patch.postgresUrl)
        if (patch.llmRoleOverrides !== undefined) await saveRoleOverrides(patch.llmRoleOverrides)
        await saveMemoryChoices(patch)
        if (patch.modelCallsPerHour !== undefined) flushLifecycle.retryNow()
        if (patch.experimental !== undefined) {
          experimental = {
            fsrsAffectRanking: false,
            graphPprEnabled: patch.experimental.graphPprEnabled ?? experimental.graphPprEnabled,
            bitemporalViewEnabled: patch.experimental.bitemporalViewEnabled ?? experimental.bitemporalViewEnabled,
          }
        }
      }),
    })

    const flushLifecycle: SessionFlushLifecycleController = new SessionFlushLifecycleController({
      idleFlushMs: pipelineConfig.retain.idle_flush_ms,
      flushDeadlineMs: pipelineConfig.retain.flush_deadline_ms,
      retryMs: pipelineConfig.retain.worker_retry_ms,
      modelBlockedForMs: () => modelGate.blockedForMs(),
      maxTrackedSessions: pipelineConfig.retain.session_hint_capacity,
      listObservedNamespaces: (sessionId) => {
        if (!accepting || active === undefined) return []
        return active.pipeline.listObservedNamespacesForSession(tenantId, sessionId)
      },
      resumeSessionLimit: pipelineConfig.retain.resume_session_limit,
      listPendingSessions: async limit =>
        active?.pipeline.storage.recentPendingRetainSessions?.(tenantId, CONVERSATION_SOURCE_ID, limit) ?? [],
      ...flushTargetHooks(ctx, engineService),
      timerHost: rawConfig.flushTimerHost,
    })
    lifecycleRef.current = flushLifecycle

    yield* provideEngineServices(ctx, engineService, memoryService)

    // 3. Complete async initialization when custom factory or postgres mode was requested.
    const openAtStart = (): Promise<void> => openStorageAsync(storageMode, postgresUrl).then((opened) => {
      installStorage(opened.storage, opened.close)
      migrationStatus = opened.migration
    }, (error: unknown) => {
      startupFailure = describeStorageFailure(error)
    })
    if (awaitsStoredUrl) {
      if (storageMode === 'postgres') startupFailure = 'The stored PostgreSQL address is not available. Enter it again in Orsus Memory Settings.'
      // The credential service may start after this plugin.
      optionalServices.inject(['credentials'], (scope) => {
        const host: CredentialHost = scope
        const credentials = host.get('credentials')
        if (credentials === undefined || postgresUrl !== undefined) return
        initPromise = initPromise.then(async () => {
          postgresUrl ??= (await credentials.resolve(POSTGRES_URL_CREDENTIAL))?.value
          if (storageMode === 'postgres' && active === undefined && postgresUrl !== undefined) await openAtStart()
        })
      })
    } else if (rawConfig.storageFactory !== undefined || storageMode === 'postgres') {
      initPromise = openAtStart()
    }

    flushLifecycle.attach(ctx)
    yield ctx.effect(() => async () => {
      await flushLifecycle.dispose()
      accepting = false
      await memoryService.stopAdmission()
    })
  })
}

/** Named Cordis plugin bundle ready for `org-system-profile` `cordis.patch.yml`. */
export const OrsusMemoryEnginePlugin = {
  name,
  inject,
  Config,
  apply,
} as const

export default OrsusMemoryEnginePlugin
