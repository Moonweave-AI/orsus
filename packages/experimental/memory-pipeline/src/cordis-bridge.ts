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

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@moonweaveai/cordis'
import {
  DEFAULT_LAYERED_MEMORY_COMPILE_DEFAULTS,
  EpisodeId,
  FactId,
  MemoryEdgeId,
  MemoryError,
  MemoryService,
  ProcedureId,
  ResidentId,
  compareListedFacts,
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
  type MemoryBundle,
  type MemoryWorkSessionSource,
  type MemoryReaderReceipt,
  type MemorySourceEvidence,
  type MemoryEdge,
  type MemoryEdgeQuery,
  type MemoryEdgeWrite,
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
  type ProcedureOutcome,
  type ProcedureQuery,
  type ProcedureWrite,
  type RecallQuery,
  type RecallSpec,
  type Trust,
} from '@moonweaveai/orsus-experimental-memory'
import {
  createEmbeddedMemoryStorage,
  type DurableEmbeddedTombstone,
  EmbeddedMemoryError,
  EmbeddedMemoryStorage,
  migrateLegacyMemorySqlite,
  selectSufficientAssertionRefs,
  type FactControls,
  type FactControlSnapshot,
  type RestoreWithTombstoneReplayReport,
  type EmbeddedAngularSearchConfig,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { OrsusLocalModelManager, type LocalDownloadProgress } from '@moonweaveai/orsus-experimental-memory-models'
import {
  createPgMemoryEngine,
  MEMORY_PG_MIGRATIONS,
  resolveDenseSearchPolicy,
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
import { resolvePipelineConfig } from './config.ts'
import { selectEmbeddingSpace } from './embedding-selection.ts'
import { MemoryPipelineError } from './errors.ts'
import { buildObservationRecord } from './observation.ts'
import { MemoryPipeline } from './pipeline.ts'
import type { MemorySearchRequest, RecallCandidateFilter } from './recall.ts'
import { describeRetainProjection } from './retain-projection.ts'
import type { CompleteMemoryStoragePort, MemoryStoragePort } from './ports.ts'
import { proposeStructuredFacts, workingStateReducer } from './retain.ts'
import { startRetainWorker } from './retain-worker.ts'
import { SessionFlushLifecycleController, type RetainFlushTimerHost } from './session-flush-lifecycle.ts'
import type {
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
import { authorizeNamespace, codePointLength, isFactBitemporallyVisible, normalizeUtcTimestamp, sha256Hex } from './utils.ts'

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
): Promise<ObservationRecord> {
  const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
  const nowIso = new Date().toISOString()
  const observation = buildObservationRecord(request, scope, {
    uuid: randomUUID(),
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
  readonly migration?: EngineMigrationStatus | undefined
  readonly localModelManager?: OrsusLocalModelManager | undefined
  /** Reads the active graph expansion setting. */
  readonly graphExpansionEnabled?: (() => boolean) | undefined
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
  /** Custom file path for the embedded SQLite database (defaults to `<ORSUS_HOME>/memory/agent-memory.sqlite`). */
  readonly path?: string
  /** Optional SQLite angular index search effort. */
  readonly angularSearch?: Readonly<Partial<Record<keyof EmbeddedAngularSearchConfig, number>>>
  /** Optional legacy `memory.sqlite` path to migrate automatically on first boot. */
  readonly legacySqlitePath?: string
  /** Connection URL required for the built-in PostgreSQL storage backend. */
  readonly postgresUrl?: string
  /** Indexed PostgreSQL candidate search and reranking limits. */
  readonly postgresDenseSearch?: Readonly<Partial<Record<keyof PgDenseSearchConfig, number>>>
  /** Tenant identifier (defaults to `'default'`). */
  readonly tenantId?: string
  /** Optional per-role `provider/model` overrides chosen strictly from Orsus's configured LLM catalog. */
  readonly llmRoleOverrides?: Readonly<Partial<Record<keyof EngineLlmRoleOverrides, string>>>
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

/** Schemastery schema for {@link OrsusMemoryEnginePlugin} validated by Cordis at load time. */
export const Config: z<OrsusMemoryEngineSchemaConfig> = z.object({
  storageMode: z.union(['embedded', 'postgres'] as const).default('embedded'),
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
  }),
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
  const kindRaw = record.qualifiers['memory_kind']
  const kind: MemoryFact['kind'] =
    kindRaw === 'preference' || kindRaw === 'episode' || kindRaw === 'procedure' ? kindRaw : 'fact'
  const tagsRaw = Array.isArray(record.qualifiers['tags'])
    ? record.qualifiers['tags'].filter((t): t is string => typeof t === 'string')
    : undefined
  const pinned = controls?.pinned ?? record.mandatory_constraint
  const paused = controls?.paused === true

  return {
    id: FactId(record.fact_id),
    statement: record.statement,
    entities: entitiesRaw,
    entity: record.subject_id,
    predicate: record.predicate,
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
    ...(record.retention_status === 'archived' ? { archivedAt: new Date(record.recorded_from) } : {}),
    ...(record.supersedes_fact_id === null ? {} : { supersedesFactId: FactId(record.supersedes_fact_id) }),
    ...(tagsRaw === undefined || tagsRaw.length === 0 ? {} : { tags: tagsRaw }),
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

function parsePgConnectionConfig(connectionString: string | undefined): {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly appUser: string
  readonly appPassword: string
} {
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
      return {
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 5432,
        database: parsed.pathname.replace(/^\//u, '') || 'agent_memory',
        appUser: user,
        appPassword: password,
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

function computeExtractionDigest(extraction: MemoryExtraction): string {
  const canonical = {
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
      tags: f.tags === undefined ? null : [...f.tags],
    })),
  }
  if (extraction.evidence === undefined) return sha256Hex(JSON.stringify(canonical))
  return sha256Hex(JSON.stringify({
    ...canonical,
    evidence: {
      sources: extraction.evidence.sources.map(({ seq, speaker, role, at, text }) => ({ seq, speaker, role, at: at.toISOString(), text })),
      factSourceSeqs: extraction.evidence.factSourceSeqs,
    },
    updates: extraction.facts.map(fact => ({
      supersedes: fact.supersedes, retract: fact.retract, relations: fact.relations,
    })),
  }))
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

function provideScopedService(ctx: Context, key: string, value: unknown): (() => void) | undefined {
  const provider: unknown = Reflect.get(ctx, 'provide')
  if (typeof provider === 'function') {
    const disposer: unknown = Reflect.apply(provider, ctx, [key, value])
    return typeof disposer === 'function' ? () => { Reflect.apply(disposer, undefined, []) } : undefined
  }
  return undefined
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
  private readonly onSessionSourcesAdopted: ((sessionId: string, resident: ResidentId, scope: MemoryScope) => void) | undefined
  private accepting = true
  private readonly workPollMs: number
  private readonly workStorageReady: (() => Promise<void>) | undefined
  private workResidents: (() => readonly ResidentId[]) | undefined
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
    this.tenantId = config.tenantId ?? DEFAULT_BRIDGE_TENANT_ID
    this.graphExpansionEnabled = config.graphExpansionEnabled ?? (() => true)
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

  private startWorkProjection(): void {
    const residents = this.workResidents
    if (!this.accepting || this.workProjectionPaused || residents === undefined
      || this.stopWorkProjection !== undefined || this.workProjectionDraining !== undefined) return
    this.stopWorkProjection = startRetainWorker({
      pipeline: () => this.pipeline,
      pollMs: this.workPollMs,
      principals: () => residents().map(resident => ({
        ...this.principalFor(resident, [orsusScopeToNamespace(defaultScopeForResident(resident))]),
        actor_type: 'service',
        deletable_namespaces: [],
      })),
      reportFailure: () => { this.ctx.logger.warn('Resident memory source projection could not advance.') },
    })
  }

  private async drainWorkProjection(): Promise<void> {
    const stop = this.stopWorkProjection
    this.stopWorkProjection = undefined
    if (stop !== undefined) {
      this.workProjectionDraining = stop().finally(() => { this.workProjectionDraining = undefined })
    }
    await this.workProjectionDraining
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
      return candidates.filter(candidate => candidate.object_kind === 'fact'
        ? spec === undefined || factsByVersion.has(candidate.memory_version_id)
        : allowSources && (includeProcedures || candidate.object_kind !== 'procedure'))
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
    const result = await this.pipeline.search(principal, {
      namespace: target.primary,
      additional_namespaces: target.additional,
      query: text,
      entities: spec.entities,
      ...productRecallTime(spec, query),
      include_mental_models: false,
      graph_expansion: this.graphExpansionEnabled(),
    }, { referenceTime: spec.asOf, admitCandidates: admission.admitCandidates, evidenceMode: 'fact' })
    admission.assertCurrent()
    return rankedMemoryFacts(result.candidates, admission.factsByVersion).slice(0, spec.limit).map(item => item.fact)
  }

  /** @inheritdoc */
  override compileLayered(request: LayeredMemoryCompileRequest): Promise<MemoryBundle> {
    const spec = resolveLayeredMemoryCompileSpec(request, {
      ...DEFAULT_LAYERED_MEMORY_COMPILE_DEFAULTS,
      tokenBudget: defaultContextBudget(this.pipeline),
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
      budget: { memory_tokens: spec.tokenBudget },
      include_mental_models: allowSources,
      graph_expansion: this.graphExpansionEnabled(),
    }, {
      referenceTime: spec.query.asOf,
      admitCandidates: admission.admitCandidates,
      evidenceMode: allowSources ? 'source' : 'fact',
    })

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
    const pack = await pipeline.buildContext(principal, {
      namespace: target.primary,
      retrieval: {
        ...search,
        candidates,
        chronological_chains: admission.admitHistory(search.chronological_chains),
      },
      budget: { memory_tokens: spec.tokenBudget },
    })
    admission.assertCurrent()
    const presented = pack.abstention_required === true ? [] : presentedItems(pack)
    const sourceEvidence = allowSources ? presentedSourceEvidence(pack, presented) : []
    const presentedIds = new Set(presented.map(item => item.memory_version_id))
    const facts = allowSources
      ? []
      : eligibleFacts.filter(({ candidate }) => presentedIds.has(candidate.memory_version_id)).map(item => item.fact)
    const contradictions = conflictingGroups(facts).flatMap((group) => {
      const conflict = describeConflict(group)
      return conflict === undefined ? [] : [conflict]
    })
    const renderedContext = pack.abstention_required === true ? '' : pack.rendered_untrusted_section
    const tokens = renderedContext === '' ? 0 : pack.token_count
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
    return this.retainFactWithPipeline(this.pipeline, write)
  }

  private async rememberWithPipeline(
    pipeline: MemoryPipeline, write: MemoryWrite, origin: 'declared_write' | 'derived_receipt' = 'declared_write',
  ): Promise<FactId> {
    const receipt = await this.retainFactWithPipeline(pipeline, write, origin)
    return receipt.factId
  }

  private async retainFactWithPipeline(
    pipeline: MemoryPipeline, write: MemoryWrite, origin: 'declared_write' | 'derived_receipt' = 'declared_write',
  ): Promise<EngineRetainReceipt> {
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    const namespace = orsusScopeToNamespace(scope)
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
    })

    const sourceRef: SourceRef = {
      observation_id: ingestReceipt.observation_id,
      start: 0,
      end: codePointLength(ingestReceipt.content ?? ''),
      source_content_hash: ingestReceipt.content_sha256,
      original_source_id: ingestReceipt.original_source_id,
      evidence_family_id: ingestReceipt.evidence_family_id,
    }

    const result = await pipeline.proposeFacts(principal, {
      namespace, actions: [this.buildBackedFact(write, scope, [sourceRef])],
    })
    const committed = result.committed_facts[0]
    if (committed === undefined) {
      throw new MemoryError('memory: fact proposal did not produce a committed fact', 'MEMORY_INVALID_REQUEST')
    }
    const factId = FactId(committed.fact_id)
    await this.recordBackedFactRelations(pipeline, write, scope, factId)
    return {
      factId,
      revision: committed.revision,
      observationId: ingestReceipt.observation_id,
      scope,
      operation: write.supersedes !== undefined ? 'UPDATE' : 'ADD',
      recordedAt: committed.recorded_from,
      contentSha256: ingestReceipt.content_sha256,
      segmentationJobId: null,
    }
  }

  private buildBackedFact(
    write: MemoryWrite, scope: MemoryScope, sourceRefs: readonly SourceRef[], extractionDigest?: string,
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
          entities: [...write.entities],
          memory_kind: write.kind ?? 'fact',
          ...(extractionDigest === undefined ? {} : { resident_extraction_digest: extractionDigest }),
          ...(write.tags === undefined ? {} : { tags: [...write.tags] }),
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
      uncertainty: 'low',
      mandatory_constraint: write.pinned === true,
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
    const factId = await this.remember(write)
    return { operation: write.supersedes !== undefined ? 'UPDATE' : 'ADD', factId }
  }

  private async invalidateInNamespaces(
    id: FactId,
    candidateNamespaces: readonly QualifiedNamespace[],
    at: Date,
    reason: string,
  ): Promise<void> {
    const searchNamespaces = [...new Set([...candidateNamespaces, ...this.knownNamespaces])]
    const rows = await this.pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces: searchNamespaces,
      fact_id: String(id),
      include_superseded: false,
      limit: 5,
    })
    const target = rows.find(r => r.recorded_to === null)
    if (target === undefined) {
      throw new MemoryError(`memory: fact ${id} not found`, 'MEMORY_FACT_NOT_FOUND', { fact: id })
    }
    if (at.getTime() < Date.parse(target.valid_from)) {
      throw new MemoryError('memory: invalidation time precedes validFrom', 'MEMORY_INVALID_INTERVAL', { fact: id })
    }
    const principal = this.principalFor(ResidentId('system'), [target.namespace])
    await this.pipeline.proposeFacts(principal, {
      namespace: target.namespace,
      actions: [{
        kind: 'invalidate',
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
        relation_to_prior: 'contradicts',
        valid_from: at.toISOString(),
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: target.source_refs,
        reason_code: 'correction',
        brief_justification: reason,
        uncertainty: 'low',
      }],
    })
  }

  /** @inheritdoc */
  async invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void> {
    this.assertOpen()
    const extra: QualifiedNamespace[] = actor.kind === 'agent'
      ? [orsusScopeToNamespace(defaultScopeForResident(actor.resident))]
      : []
    await this.invalidateInNamespaces(id, extra, at, reason)
  }

  /** @inheritdoc */
  async correctFact(
    resident: ResidentId,
    fact: FactId,
    at: Date,
    reason: string,
    _actor: MemoryActor,
  ): Promise<void> {
    this.assertOpen()
    const scope = defaultScopeForResident(resident)
    const ns = orsusScopeToNamespace(scope)
    this.knownNamespaces.add(ns)
    const existing = await this.pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces: [ns],
      fact_id: String(fact),
      include_superseded: false,
      limit: 5,
    })
    if (existing.length === 0) {
      throw new MemoryError(`memory: fact ${fact} not found for resident ${resident}`, 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    await this.invalidateInNamespaces(fact, [ns], at, reason)
  }

  /** @inheritdoc */
  async consolidate(
    resident: ResidentId,
    window: ConsolidationWindow,
    _options?: ConsolidationOptions,
  ): Promise<ConsolidationReport> {
    this.assertOpen()
    if (window.to.getTime() <= window.from.getTime()) {
      throw new MemoryError('memory: consolidation window must have to > from', 'MEMORY_INVALID_REQUEST')
    }
    const ns = orsusScopeToNamespace(defaultScopeForResident(resident))
    const principal = this.principalFor(resident, [ns])
    const reflected = await this.pipeline.reflect(principal, { namespace: ns, force: true })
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
    this.assertOpen()
    if (!Number.isSafeInteger(page.limit) || page.limit <= 0) {
      throw new MemoryError('memory: page.limit must be a positive integer', 'MEMORY_INVALID_REQUEST')
    }
    const pipeline = this.pipeline
    const namespaces = [orsusScopeToNamespace(defaultScopeForResident(resident))]
    const initial = await readProductFactControls(pipeline, this.tenantId, namespaces)
    const nowIso = new Date().toISOString()
    const rows = await pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: { relation: 'at', at_utc: nowIso },
      recorded_time_cutoff: nowIso,
      include_superseded: false,
      limit: 1000,
    })
    const flags = await readFencedProductFactControls(pipeline, this.tenantId, namespaces, initial, rows.map(row => row.fact_id))
    const sorted = rows
      .map(row => mapFactRecordToOrsus(row, flags.get(row.fact_id)))
      .sort(compareListedFacts)
    let startIdx = 0
    if (page.after !== undefined) {
      const idx = sorted.findIndex(f => f.id === page.after)
      if (idx === -1) {
        throw new MemoryError(`memory: unknown cursor fact ${page.after}`, 'MEMORY_FACT_NOT_FOUND', { fact: page.after })
      }
      startIdx = idx + 1
    }
    const items = sorted.slice(startIdx, startIdx + page.limit)
    const next = startIdx + page.limit < sorted.length ? items.at(-1)?.id : undefined
    return { items, ...(next === undefined ? {} : { next }) }
  }

  /** @inheritdoc */
  override async listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>> {
    this.assertOpen()
    const scopes = resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    const namespaces = scopes.map(orsusScopeToNamespace)
    const nowIso = new Date().toISOString()
    const validFilter = query.asOf !== undefined
      ? { relation: 'at' as const, at_utc: query.asOf.toISOString() }
      : { relation: 'any' as const }
    const recordedCutoff = (query.recordedBy ?? query.asOf)?.toISOString() ?? nowIso
    const pipeline = this.pipeline
    const initial = await readProductFactControls(pipeline, this.tenantId, namespaces)
    const rows = await pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: validFilter,
      recorded_time_cutoff: recordedCutoff,
      include_superseded: query.includeArchived === true,
      limit: Math.max(query.limit * 4, 250),
    })

    const searchLower = query.search?.trim().toLowerCase()
    const entityLower = query.entity?.trim().toLowerCase()
    const flags = await readFencedProductFactControls(pipeline, this.tenantId, namespaces, initial, rows.map(row => row.fact_id))
    const mapped = rows
      .map(row => mapFactRecordToOrsus(row, flags.get(row.fact_id)))
      .filter((f) => {
        if (query.includePaused === false && f.paused === true) return false
        if (query.pausedOnly === true && f.paused !== true) return false
        if (query.pinnedOnly === true && f.pinned !== true) return false
        if (query.trust !== undefined && f.trust !== query.trust) return false
        if (query.kinds !== undefined && query.kinds.length > 0 && !query.kinds.includes(f.kind ?? 'fact')) return false
        if (entityLower !== undefined && entityLower.length > 0) {
          const hit = f.entities.some(e => e.toLowerCase() === entityLower) || f.entity?.toLowerCase() === entityLower
          if (!hit) return false
        }
        if (query.tags !== undefined && query.tags.length > 0) {
          const fTags = new Set((f.tags ?? []).map(t => t.toLowerCase()))
          if (!query.tags.some(t => fTags.has(t.toLowerCase()))) return false
        }
        if (searchLower !== undefined && searchLower.length > 0) {
          const hay = `${f.statement} ${f.entity ?? ''} ${f.predicate ?? ''} ${f.entities.join(' ')}`.toLowerCase()
          if (!hay.includes(searchLower)) return false
        }
        return true
      })
      .sort(compareListedFacts)

    let startIdx = 0
    if (query.after !== undefined) {
      const idx = mapped.findIndex(f => f.id === query.after)
      if (idx !== -1) startIdx = idx + 1
    }
    const items = mapped.slice(startIdx, startIdx + query.limit)
    const next = startIdx + query.limit < mapped.length ? items.at(-1)?.id : undefined
    return { items, ...(next === undefined ? {} : { next }) }
  }

  /** @inheritdoc */
  override async getFactHistory(
    resident: ResidentId,
    factId: FactId,
    scopes?: readonly MemoryScope[],
  ): Promise<MemoryFactHistory> {
    this.assertOpen()
    if (scopes?.length === 0) return { factId, versions: [], lifecycleEvents: [] }
    const pipeline = this.pipeline
    const namespaces = scopes === undefined ? residentControlNamespaces(resident) : scopes.map(orsusScopeToNamespace)
    const initial = await readProductFactControls(pipeline, this.tenantId, namespaces)
    const principal = this.principalFor(resident, namespaces)
    let hist = await pipeline.storage.getMemoryHistory(this.tenantId, namespaces, String(factId))
    if (hist === null) {
      const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(resident))
      hist = await pipeline.getMemoryHistory(principal, targetNs.primary, String(factId))
    }
    const rows = hist.versions.filter((row): row is FactVersionRecord => 'fact_id' in row && namespaces.includes(row.namespace))
    const flags = await readFencedProductFactControls(pipeline, this.tenantId, namespaces, initial, rows.map(row => row.fact_id))
    const versions = rows.map(row => mapFactRecordToOrsus(row, flags.get(row.fact_id)))
    return { factId, versions, lifecycleEvents: [] }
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
    const at = patch.at ?? new Date()
    const ns = orsusScopeToNamespace(patch.scope ?? defaultScopeForResident(resident))
    const principal = this.principalFor(resident, [ns])
    const ingestReceipt = await commitStructuredBackingObservation(this.pipeline, principal, {
      idempotency_key: `bridge-update:${factId}:${at.toISOString()}`,
      namespace: ns,
      session_id: 'bridge-update',
      source_id: 'orsus-bridge',
      source_event_id: `update:${factId}:${at.getTime()}`,
      event_time: at.toISOString(),
      speaker_id: 'system',
      speaker_role: 'system',
      source_kind: 'imported_record',
      content: patch.statement,
      metadata: { orsus_write_origin: 'declared_write', speaker_identity_kind: 'role' },
    })
    const res = await this.pipeline.correctMemory(principal, {
      namespace: ns,
      target_fact_id: String(factId),
      corrected_statement: patch.statement,
      change_type: 'supersedes',
      valid_from: at.toISOString(),
      source_observation_ids: [ingestReceipt.observation_id],
      reason: 'Updated via Orsus MemoryService bridge',
    })
    const updated = res.committed_facts[0]
    if (updated === undefined) {
      throw new MemoryError(`memory: failed to update fact ${factId}`, 'MEMORY_INVALID_REQUEST', { fact: factId })
    }
    return FactId(updated.fact_id)
  }

  /** @inheritdoc */
  override async setFactPinned(resident: ResidentId, fact: FactId, pinned: boolean): Promise<void> {
    await this.editFactControl(resident, fact, 'pinned', pinned)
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
    if (!await this.pipeline.storage.writeFactControl({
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
  override async restoreFact(resident: ResidentId, fact: FactId, at: Date): Promise<FactId> {
    this.assertOpen()
    if (!Number.isFinite(at.getTime())) throw new MemoryError('Invalid fact restoration time.', 'MEMORY_INVALID_REQUEST', { fact })
    const pipeline = this.pipeline
    const namespaces = residentControlNamespaces(resident)
    const scopeStates = await Promise.all(namespaces.map(namespace => pipeline.storage.getScopeState(this.tenantId, namespace)))
    const hist = await pipeline.storage.getMemoryHistory(this.tenantId, namespaces, fact)
    const prior = hist?.versions.find((row): row is FactVersionRecord =>
      'fact_id' in row && row.fact_id === fact && row.recorded_to === null
      && (row.retention_status === 'active' || row.retention_status === 'archived'))
    const scopeState = prior === undefined ? undefined : scopeStates[namespaces.indexOf(prior.namespace)]
    if (prior === undefined || scopeState === undefined || prior.source_refs.length === 0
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

    const controls = await readProductFactControls(pipeline, this.tenantId, [prior.namespace], [fact])
    const pinned = controls.facts[0]?.pinned ?? prior.mandatory_constraint
    const previousBoundary = Date.parse(prior.valid_to ?? prior.valid_from)
    const result = await proposeStructuredFacts(pipeline, this.principalFor(resident, [prior.namespace]), {
      namespace: prior.namespace,
      expected_scope_epoch: scopeState.deletion_epoch,
      actions: [{
        kind: 'update',
        target_fact_id: prior.fact_id,
        expected_target_revision: prior.revision,
        proposition: {
          subject_id: prior.subject_id,
          predicate: prior.predicate,
          value: prior.value,
          statement: prior.statement,
          polarity: prior.polarity,
          modality: prior.modality,
          qualifiers: prior.qualifiers,
          category: prior.category,
          cardinality: prior.cardinality,
          epistemic_kind: prior.epistemic_kind,
        },
        relation_to_prior: 'temporally_supersedes',
        valid_from: new Date(Math.max(at.getTime(), previousBoundary)).toISOString(),
        valid_to: null,
        time_precision: prior.time_precision,
        time_basis: prior.time_basis,
        source_refs: sourceRefs,
        reason_code: 'new_evidence',
        change_type: 'supersedes',
        brief_justification: 'Restored from retained source evidence',
        uncertainty: 'low',
        mandatory_constraint: pinned,
      }],
    }, [], { fact: prior })
    const restored = result.committed_facts[0]
    if (restored === undefined) {
      throw new MemoryError('The fact could not be restored.', 'MEMORY_INVALID_REQUEST', { fact })
    }
    return FactId(restored.fact_id)
  }

  /** @inheritdoc */
  override async resolveContradiction(
    resident: ResidentId,
    _winnerFactId: FactId,
    loserFactIds: readonly FactId[],
    at: Date,
    _actor: MemoryActor,
  ): Promise<void> {
    this.assertOpen()
    const ns = orsusScopeToNamespace(defaultScopeForResident(resident))
    this.knownNamespaces.add(ns)
    for (const loserId of loserFactIds) {
      await this.invalidateInNamespaces(loserId, [ns], at, 'Superseded during contradiction resolution')
    }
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
    const storageEdges = await this.pipeline.storage.listAuthorizedGraphEdges({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: { relation: 'any' },
      recorded_time_cutoff: cutoff.toISOString(),
      include_history: true,
    })
    const out: MemoryEdge[] = []
    for (const edge of storageEdges) {
      if (edge.label === undefined && (isInternalPipelineObjectId(edge.source_id) || isInternalPipelineObjectId(edge.target_id))) continue
      if (entity && edge.source_id.toLowerCase() !== entity && edge.target_id.toLowerCase() !== entity) continue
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
        || (invalidatedAt !== undefined && invalidatedAt <= asOf))) continue
      if (asOf === undefined && query.includeInvalidated !== true && invalidatedAt !== undefined) continue
      out.push({
        id: MemoryEdgeId(edge.edge_id),
        scope: namespaceToOrsusScope(edge.namespace),
        sourceEntity: edge.source_id,
        relation: edge.label ?? edge.relation,
        targetEntity: edge.target_id,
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
      })
    }
    const seenEdgeIds = new Set(out.map(e => String(e.id)))
    const seenFactPairs = new Set(
      out
        .filter(e => e.factId !== undefined)
        .map(e => `${String(e.factId)}|${e.sourceEntity.toLowerCase()}|${e.relation.toLowerCase()}|${e.targetEntity.toLowerCase()}`),
    )
    const consolidationGraphs = await Promise.all(
      namespaces.map(ns => this.pipeline.storage.listActiveGraphForConsolidation(this.tenantId, ns)),
    )
    for (const graph of consolidationGraphs) {
      const factById = new Map(graph.facts.map(f => [f.fact_id, f]))
      const byMemory = new Map<string, {
        readonly sources: string[]
        readonly targets: string[]
        relation: string
        namespace: QualifiedNamespace
        validFrom: string
        validTo: string | null
        recordedFrom: string
      }>()
      for (const inc of graph.incidences) {
        if (Date.parse(inc.recorded_from) > cutoff.getTime()) continue
        let bucket = byMemory.get(inc.fact_id)
        if (bucket === undefined) {
          bucket = {
            sources: [],
            targets: [],
            relation: inc.relation_label,
            namespace: inc.namespace,
            validFrom: inc.valid_from,
            validTo: inc.valid_to,
            recordedFrom: inc.recorded_from,
          }
          byMemory.set(inc.fact_id, bucket)
        }
        if (inc.endpoint_role === 'source') {
          if (!bucket.sources.includes(inc.entity_display)) bucket.sources.push(inc.entity_display)
        } else {
          if (!bucket.targets.includes(inc.entity_display)) bucket.targets.push(inc.entity_display)
        }
      }
      for (const [memoryId, bucket] of byMemory.entries()) {
        const fact = factById.get(memoryId)
        const validFrom = new Date(fact?.valid_from ?? bucket.validFrom)
        const validToIso = fact !== undefined ? fact.valid_to : bucket.validTo
        const validTo = validToIso === null ? undefined : new Date(validToIso)
        if (asOf !== undefined && (validFrom > asOf || (validTo !== undefined && validTo <= asOf))) continue
        if (asOf === undefined && query.includeInvalidated !== true && validTo !== undefined) continue
        for (const src of bucket.sources) {
          for (const tgt of bucket.targets) {
            if (entity && src.toLowerCase() !== entity && tgt.toLowerCase() !== entity) continue
            const pairKey = `${memoryId}|${src.toLowerCase()}|${bucket.relation.toLowerCase()}|${tgt.toLowerCase()}`
            if (seenFactPairs.has(pairKey)) continue
            const edgeId = `inc_${sha256Hex(`${bucket.namespace}|${pairKey}`).slice(0, 18)}`
            if (seenEdgeIds.has(edgeId)) continue
            seenFactPairs.add(pairKey)
            seenEdgeIds.add(edgeId)
            out.push({
              id: MemoryEdgeId(edgeId),
              scope: namespaceToOrsusScope(bucket.namespace),
              sourceEntity: src,
              relation: bucket.relation,
              targetEntity: tgt,
              factId: FactId(memoryId),
              weight: 1,
              validFrom,
              ...(validTo === undefined ? {} : { validTo }),
              recordedAt: new Date(fact?.recorded_from ?? bucket.recordedFrom),
            })
          }
        }
      }
    }
    out.sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime() || a.id.localeCompare(b.id))
    return out.slice(0, query.limit)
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
      steps: [write.description],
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
    const page = await this.listCurrent(resident, { limit: 1000 })
    return page.items.some(f => f.id === fact && f.invalidAt === undefined)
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
    this.knownNamespaces.add(ns)
    const digest = computeExtractionDigest(extraction)
    const existing = await this.loadStoredExtractionReceipt(pipeline, String(extraction.id), ns)
    if (existing !== null) {
      if (existing.resident === String(extraction.episode.resident) && existing.digest === digest) {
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
          source_id: 'orsus-session',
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
      return { factId, write, action: this.buildBackedFact(write, scope, selected, digest) }
    })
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
    if (missing.length > 0) {
      const result = await proposeStructuredFacts(
        pipeline, principal, { namespace: ns, actions: missing.map(write => write.action) },
        missing.map(({ factId }) => ({ factId, passageId: undefined })),
      )
      const committed = new Set(result.committed_facts.map(fact => fact.fact_id))
      if (missing.some(write => !committed.has(write.factId))) {
        throw new MemoryError('memory: Resident extraction did not commit every fact', 'MEMORY_INVALID_REQUEST')
      }
    }
    for (const { write, factId } of writes) await this.recordBackedFactRelations(pipeline, write, scope, FactId(factId))

    const receipt: StoredExtractionReceipt = {
      id, resident: String(episode.resident), digest, session,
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

    const expectedDigest = computeExtractionDigest(expected)
    const expectedCommitmentsJson = encodeCanonicalCommitments(expected.episode.commitments)
    const uniqueNonEmptyFactIds = new Set(stored.factIds.filter(id => id.trim().length > 0))
    const matches = stored.digest === expectedDigest
      && stored.session === String(expected.episode.session)
      && stored.fromSeq === expected.episode.fromSeq
      && stored.toSeq === expected.episode.toSeq
      && (stored.episodeId !== undefined || (
        stored.summary === expected.episode.summary && stored.commitmentsJson === expectedCommitmentsJson
      ))
      && stored.factIds.length === expected.facts.length
      && uniqueNonEmptyFactIds.size === expected.facts.length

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
  recordManualFlushOutcome?(scope: MemoryScope, sessionId: string, result: EngineFlushSessionResult): void
  getStorageUnavailableReason?(): string | undefined
  getStorageMode(): OrsusMemoryStorageMode
  getEmbeddedPath(): string | undefined
  getPostgresHostDisplay(): string | undefined
  getMigrationStatus(): EngineMigrationStatus | undefined
  getRoleOverrides(): EngineLlmRoleOverrides
  getExperimentalFlags(): EngineExperimentalFlags
  getLocalModelManager(): OrsusLocalModelManager | undefined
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
  private downloadAbort: AbortController | null = null
  private lastDownloadProgress: LocalDownloadProgress | null = null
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
    const hist = await pipeline.storage.getMemoryHistory(this.tenantId, namespaces, factId)
    if (hist === null) {
      if (recordedAt !== undefined) return { factId, versions: [], sourceObservations: [] }
      throw new MemoryPipelineError({ code: 'NOT_FOUND', message: `Memory "${factId}" not found or inaccessible` })
    }
    const sources = indexStudioCitationSources(
      this.tenantId, namespaces, hist.source_observations, recordedAt, pipeline.storage.observationContentDigest,
    )
    const rows = hist.versions.filter((row): row is FactVersionRecord =>
      'fact_id' in row && row.fact_id === factId && namespaces.includes(row.namespace)
      && (recordedAt === undefined || visibleInspectionFact(row, recordedAt, validAt)),
    )
    const flags = await readFencedProductFactControls(pipeline, this.tenantId, namespaces, initial, rows.map(row => row.fact_id))
    const versions = rows.map(row => mapFactToBitemporalVersion(row, sources, flags.get(row.fact_id)))
    const citedIds = new Set(versions.flatMap(version => version.sourceCitations.map(citation => citation.observationId)))
    const sourceObservations: EngineSourceObservation[] = []
    for (const { observation, content } of sources.values()) {
      if (!citedIds.has(observation.observation_id)) continue
      sourceObservations.push({
        observationId: observation.observation_id,
        sessionId: observation.session_id,
        speakerRole: observation.speaker_role,
        content,
        eventTime: observation.event_time,
        receivedAt: observation.received_at,
      })
    }
    return { factId, versions, sourceObservations }
  }

  /** @inheritdoc */
  async queryFactsAsOf(
    resident: ResidentId,
    options: {
      readonly validAt: string
      readonly recordedAt?: string | undefined
      readonly query?: string | undefined
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly limit?: number | undefined
    },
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
      include_superseded: true,
      limit: options.limit ?? DEFAULT_FACTS_AS_OF_LIMIT,
    })
    const query = options.query?.trim().toLowerCase()
    const filtered = rows.filter(row =>
      namespaces.includes(row.namespace) && visibleInspectionFact(row, recordedAt, validAt)
      && (query === undefined || query === '' || `${row.subject_id} ${row.predicate} ${row.statement}`.toLowerCase().includes(query)),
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
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, scopes)
    const recordedAt = new Date().toISOString()
    const rows = await pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: { relation: 'any' },
      recorded_time_cutoff: recordedAt,
      include_superseded: false,
      limit: 500,
    })
    const bySlot = new Map<string, FactVersionRecord[]>()
    for (const row of rows) {
      if (row.retention_status !== 'active' || row.recorded_to !== null) continue
      const list = bySlot.get(row.slot_key) ?? []
      list.push(row)
      bySlot.set(row.slot_key, list)
    }

    const conflicts: { readonly primary: FactVersionRecord; readonly item: Omit<EngineConflictItem, 'sourceCitations'> }[] = []
    for (const [slotKey, group] of bySlot.entries()) {
      const disputed = group.filter(f => f.epistemic_status === 'disputed')
      const activeSupported = group.filter(f => f.epistemic_status === 'supported' && f.valid_to === null)
      if (disputed.length === 0 && activeSupported.length < 2) continue

      const primary = disputed[0] ?? activeSupported[0]
      if (primary === undefined) continue
      const counterpart = activeSupported.find(f => f.fact_id !== primary.fact_id) ?? group.find(f => f.fact_id !== primary.fact_id)
      conflicts.push({
        primary,
        item: {
          id: `conflict:${primary.fact_id}`,
          targetFactId: primary.fact_id,
          slotKey,
          subjectId: primary.subject_id,
          predicate: primary.predicate,
          scope: namespaceToOrsusScope(primary.namespace),
          epistemicStatus: primary.epistemic_status === 'disputed' ? 'disputed' : 'supported',
          existingStatement: counterpart?.statement ?? primary.statement,
          ...(counterpart !== undefined ? { candidateStatement: primary.statement } : {}),
          competingFactIds: group.map(f => f.fact_id),
          reason: disputed.length > 0 ? 'Disputed epistemic candidate conflicting with active slot value' : 'Multiple competing active facts in single slot',
          createdAt: primary.recorded_from,
        },
      })
    }
    const sources = await readStudioCitationSources(
      pipeline.storage, this.tenantId, namespaces, conflicts.map(c => c.primary), recordedAt,
    )
    return conflicts.map(({ primary, item }) => ({
      ...item,
      sourceCitations: studioSourceCitations(primary.source_refs, sources),
    }))
  }

  /** @inheritdoc */
  async resolveConflict(
    resident: ResidentId,
    request: EngineConflictResolutionRequest,
  ): Promise<{ readonly ok: true; readonly factId?: string | undefined }> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, request.scope === undefined ? undefined : [request.scope])
    const principal = this.principalFor(resident, namespaces)

    if (request.resolution === 'keep_fact') {
      return { ok: true, factId: request.targetFactId }
    }

    let hist = await pipeline.storage.getMemoryHistory(this.tenantId, namespaces, request.targetFactId)
    if (hist === null) {
      const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(resident))
      hist = await pipeline.getMemoryHistory(principal, targetNs.primary, request.targetFactId)
    }
    const target = hist.versions.find((v): v is FactVersionRecord => 'fact_id' in v && v.recorded_to === null)
      ?? hist.versions.find((v): v is FactVersionRecord => 'fact_id' in v)
    if (target === undefined) {
      throw new MemoryError(`memoryEngine: conflict target ${request.targetFactId} not found`, 'MEMORY_FACT_NOT_FOUND')
    }

    if (request.resolution === 'invalidate_fact') {
      await pipeline.proposeFacts(principal, {
        namespace: target.namespace,
        actions: [{
          kind: 'invalidate',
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
          relation_to_prior: 'contradicts',
          valid_from: new Date().toISOString(),
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: target.source_refs,
          reason_code: 'correction',
          brief_justification: request.reason ?? 'Invalidated in Memory Studio conflict review',
          uncertainty: 'low',
        }],
      })
      if (
        target.source_memcell_id != null
      ) {
        await pipeline.storage.markMemCellsSupersededByFact({
          tenant_id: this.tenantId,
          namespace: target.namespace,
          memcell_ids: [target.source_memcell_id],
          superseded_fact_id: target.fact_id,
        })
      }
      return { ok: true }
    }

    const statement = request.statement?.trim()
    if (statement === undefined || statement.length === 0) {
      throw new MemoryError('memoryEngine: supersede_with_statement requires a non-empty statement', 'MEMORY_INVALID_REQUEST')
    }
    const nowIso = new Date().toISOString()
    const obs = await commitStructuredBackingObservation(pipeline, principal, {
      idempotency_key: `conflict-resolve:${target.fact_id}:${nowIso}`,
      namespace: target.namespace,
      session_id: 'memory-studio-review',
      source_id: 'orsus-review-queue',
      source_event_id: `resolve:${target.fact_id}:${Date.now()}`,
      event_time: nowIso,
      speaker_id: 'system',
      speaker_role: 'system',
      source_kind: 'imported_record',
      content: statement,
      metadata: { orsus_write_origin: 'administrative', speaker_identity_kind: 'role' },
    })
    const res = await pipeline.correctMemory(principal, {
      namespace: target.namespace,
      target_fact_id: target.fact_id,
      expected_revision: target.revision,
      corrected_statement: statement,
      change_type: 'supersedes',
      valid_from: nowIso,
      source_observation_ids: [obs.observation_id],
      reason: request.reason ?? 'Resolved in Memory Studio conflict review',
    })
    return { ok: true, factId: res.committed_facts[0]?.fact_id ?? target.fact_id }
  }

  /** @inheritdoc */
  async listProceduralSkills(
    resident: ResidentId,
    scopes?: readonly MemoryScope[],
  ): Promise<readonly EngineProceduralSkillItem[]> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, scopes)
    const rows = await pipeline.storage.listProcedures({
      tenant_id: this.tenantId,
      namespaces,
      include_unvalidated: true,
    })
    return rows.map(mapProcedureRecordToEngineItem)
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
      throw new MemoryError(`memoryEngine: procedural skill ${request.procedureId} not found`, 'MEMORY_PROCEDURE_NOT_FOUND')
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
    const pack = await pipeline.buildContext(principal, {
      namespace: targetNs.primary,
      retrieval: { ...searchRes, chronological_chains: admission.admitHistory(searchRes.chronological_chains) },
      budget: { memory_tokens: tokenBudget },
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

    const byVersion = new Map(searchRes.candidates.map(candidate => [candidate.memory_version_id, candidate]))
    const items = pack.abstention_required === true ? [] : presentedItems(pack)
    const sourceEvidence = presentedSourceEvidence(pack, items)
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
    const chains = pack.abstention_required === true ? [] : (pack.chronological_chains ?? [])
    const sourceItems = [
      ...presented.filter(item => item.evidence === undefined),
      ...chains.flatMap(chain => [chain.current, ...chain.superseded_entries]),
    ]
    const sources = await readStudioCitationSources(
      pipeline.storage, this.tenantId, namespaces, sourceItems, searchRes.plan.recorded_time_cutoff,
    )
    const presentedFactIds = [...new Set(
      presented.filter(item => item.object_kind === 'fact').map(item => item.object_id),
    )]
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

    const renderedContext = pack.abstention_required === true ? '' : pack.rendered_untrusted_section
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
      tokenBudgetUsed: pack.token_count,
      tokenBudgetMax: tokenBudget,
      durationMs: Math.max(0, Date.now() - t0),
    }
  }

  /** @inheritdoc */
  async forgetWithClosure(
    resident: ResidentId,
    request: EngineDeletionClosureRequest,
  ): Promise<EngineDeletionClosureReceipt> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, request.scope === undefined ? undefined : [request.scope])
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
    const storageIssue = this.controller.getStorageUnavailableReason?.()
    const retainFlush = this.controller.getRetainFlushHealth?.()
    if (storageIssue !== undefined) {
      return {
        status: 'not_ready',
        checkedAt: new Date().toISOString(),
        database: { ready: false, detail: storageIssue },
        indexes: { ready: false, detail: 'Memory indexes are unavailable until storage opens.' },
        models: { ready: false, degraded: true, detail: 'Memory model health has not been checked.' },
        ...(retainFlush === undefined ? {} : { retainFlush }),
      }
    }
    const pipeline = this.controller.getPipeline()
    const manager = this.controller.getLocalModelManager()
    const [health, localDoctor] = await Promise.all([
      pipeline.checkHealth(),
      manager !== undefined ? manager.runLocalDoctor().catch(() => null) : Promise.resolve(null),
    ])
    const remediationAction: EngineDoctorRemediationAction = !health.components.indexes.ready
      ? 'reindex_storage'
      : (localDoctor?.remediationAction ?? 'none')
    const status = health.status === 'ready' && retainFlush?.ready === false ? 'degraded' : health.status
    return {
      status,
      checkedAt: health.checked_at,
      database: {
        ready: health.components.database.ready,
        latencyMs: health.components.database.latency_ms,
        detail: health.components.database.detail ?? (health.components.database.ready ? 'ready' : 'unavailable'),
      },
      models: {
        ready: health.components.models.ready,
        degraded: health.components.models.degraded,
        detail: localDoctor !== null
          ? localDoctor.summary
          : (health.components.models.detail ?? (health.components.models.ready ? 'ready' : 'degraded')),
      },
      indexes: {
        ready: health.components.indexes.ready,
        detail: health.components.indexes.detail ?? (health.components.indexes.ready ? 'ready' : 'unavailable'),
      },
      ...(retainFlush === undefined ? {} : { retainFlush }),
      remediationAction,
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

    if (pipeline.storage.listModelRuns !== undefined) {
      const runs = await pipeline.storage.listModelRuns(this.tenantId, 1000).catch(() => [])
      for (const run of runs) {
        totalPromptTokens += run.usage.input_tokens
        totalCompletionTokens += run.usage.output_tokens
        totalCalls += 1
        if (lastRunAt === undefined || run.created_at > lastRunAt) lastRunAt = run.created_at
      }
    } else if (this.controller.getStorageMode() === 'embedded') {
      const embeddedPath = this.controller.getEmbeddedPath()
      if (embeddedPath !== undefined && existsSync(embeddedPath)) {
        let roDb: DatabaseSync | undefined
        try {
          roDb = new DatabaseSync(embeddedPath, { readOnly: true })
          const rows = roDb
            .prepare('SELECT record_json, created_at FROM model_runs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1000')
            .all(this.tenantId)
          for (const row of rows) {
            if (!isPlainObject(row)) continue
            const rawJson = row['record_json']
            const createdAt = row['created_at']
            if (typeof createdAt === 'string' && (lastRunAt === undefined || createdAt > lastRunAt)) {
              lastRunAt = createdAt
            }
            if (typeof rawJson === 'string') {
              const parsed: unknown = JSON.parse(rawJson)
              if (isPlainObject(parsed) && isPlainObject(parsed['usage'])) {
                const usage = parsed['usage']
                if (typeof usage['input_tokens'] === 'number') totalPromptTokens += usage['input_tokens']
                if (typeof usage['output_tokens'] === 'number') totalCompletionTokens += usage['output_tokens']
                if (typeof usage['estimated_usd'] === 'number') estimatedCostUsd += usage['estimated_usd']
                totalCalls += 1
              }
            }
          }
        } catch {
          // Table may not exist on fresh or non-SQLite stores; report zero cleanly.
        } finally {
          roDb?.close()
        }
      }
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

  private async buildLocalModelStatus(): Promise<EngineLocalModelStatus> {
    const manager = this.controller.getLocalModelManager()
    if (manager === undefined) {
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

    const [st, localDoc] = await Promise.all([
      manager.getStatus(),
      manager.runLocalDoctor().catch(() => null),
    ])
    const primaryAsset = st.assets.find(a =>
      a.tier === st.resolvedHardwareTier && a.role === 'embedding' && !a.optional)
    const rerankerActive = localDoc?.rerankerHealthy === true && localDoc.rerankerEndpointUrl === st.rerankerEndpointUrl
    const activeReranker = rerankerActive ? st.assets.find(a => a.tier === st.resolvedHardwareTier && a.role === 'reranker') : undefined
    const totalMb = primaryAsset !== undefined ? Math.round(primaryAsset.bytes / (1024 * 1024)) : 378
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
  async getEngineStatus(): Promise<EngineStatusSnapshot> {
    const [llm, localModel, doctor, tokenUsage] = await Promise.all([
      inspectOrsusLlmConfig(this.ctx, this.controller.getRoleOverrides()),
      this.buildLocalModelStatus(),
      this.runDoctor(),
      this.buildTokenUsageStats(),
    ])
    const storageMode = this.controller.getStorageMode()
    const embeddedPath = this.controller.getEmbeddedPath()
    const postgresHostDisplay = this.controller.getPostgresHostDisplay()
    const migration = this.controller.getMigrationStatus()
    return {
      storageMode,
      ...(embeddedPath === undefined ? {} : { embeddedPath }),
      postgresConfigured: postgresHostDisplay !== undefined,
      ...(postgresHostDisplay === undefined ? {} : { postgresHostDisplay }),
      ...(tokenUsage === undefined ? {} : { tokenUsage }),
      ...(migration === undefined ? {} : { migration }),
      llm,
      localModel,
      doctor,
      experimental: this.controller.getExperimentalFlags(),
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
    return rows.map(mm => ({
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
    }))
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
    const res = await pipeline.reflect(principal, {
      namespace: ns,
      force: options?.force ?? true,
    })
    return {
      scope,
      updatedModels: res.updated_models.map(mm => ({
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
      })),
      ...(res.skipped_reason === undefined ? {} : { skippedReason: res.skipped_reason }),
    }
  }

  /**
   * Flush pending session observations into coherent v3 MemCells and run batched LLM Retain.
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
        maxPoolSize: 2,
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
  async downloadLocalModelPack(
    options?: {
      readonly tier?: 'tier1_eco' | 'tier1_balanced' | undefined
      readonly packId?: string | undefined
      readonly provisionRuntimeIfMissing?: boolean | undefined
      readonly mirror?: string | undefined
    },
  ): Promise<EngineStatusSnapshot> {
    const manager = this.controller.getLocalModelManager()
    if (manager === undefined) return this.getEngineStatus()
    this.downloadAbort?.abort()
    const abort = new AbortController()
    this.downloadAbort = abort
    this.downloadState = 'downloading'
    this.downloadError = undefined
    const targetTier: 'tier1_eco' | 'tier1_balanced' = options?.tier
      ?? (options?.packId?.includes('q4_k_m') === true ? 'tier1_eco' : 'tier1_balanced')
    try {
      await manager.installTier(targetTier, {
        provisionRuntimeIfMissing: options?.provisionRuntimeIfMissing ?? true,
        includeOptionalReranker: targetTier === 'tier1_balanced' || options?.packId?.includes('reranker') === true,
        ...(options?.mirror === undefined ? {} : { mirror: options.mirror }),
        signal: abort.signal,
        onProgress: (progress) => {
          if (this.downloadAbort === abort) this.lastDownloadProgress = progress
        },
      })
      abort.signal.throwIfAborted()
      await manager.stopRuntime()
      abort.signal.throwIfAborted()
      await manager.setActiveTier(targetTier)
      abort.signal.throwIfAborted()
      await manager.startRuntime({ tier: targetTier, signal: abort.signal })
      if (this.downloadAbort === abort) this.downloadState = 'idle'
    } catch (err: unknown) {
      if (this.downloadAbort === abort) {
        this.downloadState = abort.signal.aborted ? 'idle' : 'error'
        this.downloadError = err instanceof Error ? err.message : String(err)
      }
    } finally {
      if (this.downloadAbort === abort) this.downloadAbort = null
    }
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async cancelLocalModelDownload(): Promise<EngineStatusSnapshot> {
    this.downloadAbort?.abort()
    this.downloadAbort = null
    this.controller.getLocalModelManager()?.cancelDownload()
    this.downloadState = 'idle'
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async unloadLocalModelPack(options?: { readonly clearCache?: boolean | undefined }): Promise<EngineStatusSnapshot> {
    this.downloadAbort?.abort()
    this.downloadAbort = null
    const manager = this.controller.getLocalModelManager()
    if (manager !== undefined) {
      if (options?.clearCache === true) {
        await manager.uninstallTier1()
      } else {
        await manager.setActiveTier('tier0_zero_download')
      }
      this.lastDownloadProgress = null
      this.downloadError = undefined
      this.downloadState = 'idle'
    }
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async repairEngine(options: { readonly action: EngineDoctorRemediationAction }): Promise<EngineStatusSnapshot> {
    const manager = this.controller.getLocalModelManager()
    switch (options.action) {
      case 'none':
        break
      case 'provision_runtime':
        if (manager !== undefined) {
          await manager.provisionRuntime({
            onProgress: (progress) => {
              this.lastDownloadProgress = progress
            },
          })
        }
        break
      case 'install_tier1_eco':
        return this.downloadLocalModelPack({ tier: 'tier1_eco', provisionRuntimeIfMissing: true })
      case 'install_tier1_balanced':
        return this.downloadLocalModelPack({ tier: 'tier1_balanced', provisionRuntimeIfMissing: true })
      case 'start_runtime':
        if (manager !== undefined) {
          await manager.startRuntime()
        }
        break
      case 'restart_runtime':
        if (manager !== undefined) {
          await manager.stopRuntime()
          await manager.startRuntime()
        }
        break
      case 'stay_tier0_low_ram':
      case 'stay_tier0_low_disk':
      case 'stay_tier0_unsupported_platform':
        if (manager !== undefined) {
          await manager.setActiveTier('tier0_zero_download')
        }
        break
      case 'reindex_storage': {
        const embeddedPath = this.controller.getEmbeddedPath()
        if (this.controller.getStorageMode() === 'embedded' && embeddedPath !== undefined && existsSync(embeddedPath)) {
          let db: DatabaseSync | undefined
          try {
            db = new DatabaseSync(embeddedPath)
            const ftsTables = ['facts_fts', 'episodes_fts', 'raw_passages_fts']
            for (const table of ftsTables) {
              const existsRow = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table)
              if (existsRow !== undefined) {
                db.exec(`INSERT INTO ${table}(${table}) VALUES('rebuild')`)
              }
            }
          } finally {
            db?.close()
          }
        }
        break
      }
    }
    return this.getEngineStatus()
  }

  /** @inheritdoc */
  async createBackup(options?: { readonly targetPath?: string | undefined }): Promise<EngineBackupResult> {
    const createdAt = new Date().toISOString()
    const embeddedPath = this.controller.getEmbeddedPath()
    const storage = this.controller.getPipeline().storage
    if (this.controller.getStorageMode() !== 'embedded' || embeddedPath === undefined || !(storage instanceof EmbeddedMemoryStorage)) {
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

    const lifecycleRef: { current?: SessionFlushLifecycleController } = {}

    // 2. Mount `MemoryPipelineServiceAdapter` (extends Cordis `Service` -> registers `ctx.memory`).
    const memoryService = new MemoryPipelineServiceAdapter(ctx, {
      ...config,
      graphExpansionEnabled: () => currentExperimental.graphPprEnabled ?? true,
      onSessionSourcesAdopted: (sessionId, resident, scope) => {
        config.onSessionSourcesAdopted?.(sessionId, resident, scope)
        lifecycleRef.current?.noteSessionTarget(sessionId, resident, scope, true)
      },
    })
    const engineService = new OrsusMemoryEngineServiceImpl(ctx, tenantId, {
      getPipeline: () => activePipeline,
      prepareRecallAdmission: namespaces => memoryService.prepareRecallAdmission(namespaces),
      retainFact: write => memoryService.retainFact(write),
      getRetainFlushHealth: () => lifecycleRef.current?.getHealthComponent() ?? {
        ready: true,
        degraded: false,
        detail: 'Automatic retain flush ready.',
      },
      recordManualFlushOutcome: (scope, sessionId, result) => {
        lifecycleRef.current?.recordManualFlushOutcome(scope, sessionId, result)
      },
      getStorageMode: () => config.storageMode ?? 'embedded',
      getEmbeddedPath: () => config.embeddedPath,
      getPostgresHostDisplay: () => config.postgresHostDisplay,
      getMigrationStatus: () => config.migration,
      getRoleOverrides: () => roleOverrides,
      getExperimentalFlags: () => currentExperimental,
      getLocalModelManager: () => config.localModelManager,
      applySettingsPatch: async (patch) => {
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

    const flushLifecycle = new SessionFlushLifecycleController({
      idleFlushMs,
      flushDeadlineMs,
      maxTrackedSessions,
      executeFlush: (resident, sessionId, scope) => engineService.flushSession(resident, sessionId, scope),
      listObservedNamespaces: sessionId => activePipeline.listObservedNamespacesForSession(tenantId, sessionId),
      namespaceToScope: namespaceToOrsusScope,
      reportWarning: (message, details) => {
        ctx.logger.warn(message, details)
      },
      timerHost: config.flushTimerHost,
    })
    lifecycleRef.current = flushLifecycle

    // 3. Expose `ctx.memoryEngine` and `ctx.memoryExtractionEvidence` as scoped Cordis services.
    const disposeEngine = provideScopedService(ctx, 'memoryEngine', engineService)
    if (disposeEngine !== undefined) yield disposeEngine
    const disposeEvidence = provideScopedService(ctx, 'memoryExtractionEvidence', {
      verifyCommittedExtraction: (expected: Parameters<MemoryExtractionEvidence['verifyCommittedExtraction']>[0]) =>
        memoryService.verifyCommittedExtraction(expected),
    })
    if (disposeEvidence !== undefined) yield disposeEvidence

    // 4. Attach Session close/idle retain flush lifecycle and tear it down FIRST before service withdrawal and backend close.
    flushLifecycle.attach(ctx)
    yield ctx.effect(() => async () => {
      await flushLifecycle.dispose()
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
): {
  readonly storage: CompleteMemoryStoragePort
  readonly migrationPromise: Promise<EngineMigrationStatus | undefined>
  readonly close: () => Promise<void>
} {
  const storage = createEmbeddedMemoryStorage({ dbPath: embeddedPath, angularSearch, sourceSpanMaxCodePoints })
  const migrationPromise: Promise<EngineMigrationStatus | undefined> =
    legacySqlitePath !== undefined && existsSync(legacySqlitePath)
      ? migrateLegacyMemorySqlite(legacySqlitePath, storage, {
        tenantId,
        ignoreMissing: true,
      }).then((report): EngineMigrationStatus => ({
        migratedFromLegacy: !report.alreadyMigrated && (report.factsMigrated > 0 || report.episodesMigrated > 0),
        ...(report.backupPath === null ? {} : { legacyBackupPath: report.backupPath }),
        migratedFactsCount: report.factsMigrated,
      })).catch(() => undefined)
      : Promise.resolve(undefined)

  return {
    storage,
    migrationPromise,
    close: async () => {
      storage.close()
      await Promise.resolve()
    },
  }
}

/**
 * Release-ready Orsus Cordis plugin (`apply`) mounting the verified 8-stage memory engine with
 * zero-Docker embedded storage default, Orsus `ctx.llm` binding (zero separate API keys),
 * compact Tier 0/1 local retrieval management, and both `ctx.memory` + `ctx.memoryEngine`.
 * @param ctx - Orsus Cordis plugin context.
 * @param rawConfig - validated {@link OrsusMemoryEnginePluginConfig}.
 */
export function apply(ctx: Context, rawConfig: OrsusMemoryEnginePluginConfig = {}): void {
  const pipelineConfig = resolvePipelineConfig(
    mergeRetainFlushOverrides(rawConfig.pipeline, rawConfig.idleFlushMs, rawConfig.flushDeadlineMs),
  )
  const orsusHome = defaultOrsusMemoryHome()
  let storageMode: OrsusMemoryStorageMode = rawConfig.storageMode ?? 'embedded'
  const embeddedPath = rawConfig.path ?? join(orsusHome, 'memory', 'agent-memory.sqlite')
  const legacySqlitePath = rawConfig.legacySqlitePath ?? join(orsusHome, 'memory.sqlite')
  let postgresUrl = rawConfig.postgresUrl
  const postgresDenseSearch = resolveDenseSearchPolicy(rawConfig.postgresDenseSearch)
  const tenantId = rawConfig.tenantId ?? DEFAULT_BRIDGE_TENANT_ID
  let roleOverrides: EngineLlmRoleOverrides = rawConfig.llmRoleOverrides ?? {}
  let experimental: EngineExperimentalFlags = {
    fsrsAffectRanking: false,
    graphPprEnabled: rawConfig.experimental?.graphPprEnabled ?? true,
    bitemporalViewEnabled: rawConfig.experimental?.bitemporalViewEnabled ?? true,
  }

  if (rawConfig.storageFactory === undefined && storageMode === 'postgres') parsePgConnectionConfig(postgresUrl)

  const localModelManager = new OrsusLocalModelManager({
    storageDir: rawConfig.localModelDir ?? join(orsusHome, 'models', 'memory'),
  })
  const localRetrieval = createLocalModelManagerRetrievalPort(localModelManager)
  const models = createOrsusCtxLlmAdapter({
    ctx,
    getRoleOverrides: () => roleOverrides,
    timeoutMs: pipelineConfig.runtime.llm_deadline_ms,
    defaultMaxOutputTokens: pipelineConfig.runtime.retain_max_output_tokens,
    localRetrieval,
  })
  const math = createMemoryMathAdapter()

  const buildPipelineFor = (storage: CompleteMemoryStoragePort): MemoryPipeline =>
    new MemoryPipeline({
      storage,
      models,
      math,
      config: pipelineConfig,
    })

  ctx.effect(function* () {
    let active: {
      readonly pipeline: MemoryPipeline
      readonly close: () => Promise<void>
    } | undefined
    let migrationStatus: EngineMigrationStatus | undefined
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

    let initPromise: Promise<void> = Promise.resolve()
    if (rawConfig.storageFactory === undefined && storageMode === 'embedded') {
      const opened = openEmbeddedStorageSync(
        embeddedPath, legacySqlitePath, tenantId, rawConfig.angularSearch, pipelineConfig.retain.source_span_max_codepoints,
      )
      installStorage(opened.storage, opened.close)
      initPromise = opened.migrationPromise.then((mig) => {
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
      readonly migration?: EngineMigrationStatus | undefined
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
      const opened = openEmbeddedStorageSync(
        embeddedPath, legacySqlitePath, tenantId, rawConfig.angularSearch, pipelineConfig.retain.source_span_max_codepoints,
      )
      const migration = await opened.migrationPromise
      return { storage: opened.storage, migration, close: opened.close }
    }

    // 1. Register teardown first so storage + local model runtime close LAST during reverse disposal.
    yield ctx.effect(() => async () => {
      await initPromise.catch(() => {
        // Wait for any in-flight initialization before closing handles.
      })
      await storageChange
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
      graphExpansionEnabled: () => experimental.graphPprEnabled ?? true,
      onSessionSourcesAdopted: (sessionId, resident, scope) => {
        lifecycleRef.current?.noteSessionTarget(sessionId, resident, scope, true)
      },
      tenantId,
      storageMode,
      embeddedPath,
      postgresHostDisplay: sanitizePostgresDisplay(postgresUrl),
      localModelManager,
    })

    const engineService = new OrsusMemoryEngineServiceImpl(ctx, tenantId, {
      getPipeline,
      prepareRecallAdmission: namespaces => memoryService.prepareRecallAdmission(namespaces),
      retainFact: write => memoryService.retainFact(write),
      getRetainFlushHealth: () => lifecycleRef.current?.getHealthComponent() ?? {
        ready: true,
        degraded: false,
        detail: 'Automatic retain flush ready.',
      },
      recordManualFlushOutcome: (scope, sessionId, result) => {
        lifecycleRef.current?.recordManualFlushOutcome(scope, sessionId, result)
      },
      getStorageUnavailableReason: storageIssue,
      getStorageMode: () => storageMode,
      getEmbeddedPath: () => embeddedPath,
      getPostgresHostDisplay: () => sanitizePostgresDisplay(postgresUrl),
      getMigrationStatus: () => migrationStatus,
      getRoleOverrides: () => roleOverrides,
      getExperimentalFlags: () => experimental,
      getLocalModelManager: () => localModelManager,
      restoreEmbeddedStorage: (backupPath, manifestTombstones) => changeStorage(async () => {
        await initPromise
        const activeStorage = getPipeline().storage
        if (storageMode !== 'embedded' || !(activeStorage instanceof EmbeddedMemoryStorage)) {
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
          const latest = activeStorage.closeForRestore()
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
            const opened = openEmbeddedStorageSync(
              embeddedPath, undefined, tenantId, rawConfig.angularSearch, pipelineConfig.retain.source_span_max_codepoints,
            )
            installStorage(opened.storage, opened.close)
          }
        } finally {
          await rm(staging, { recursive: true, force: true })
        }
      }),
      applySettingsPatch: patch => changeStorage(async () => {
        await initPromise
        if (!accepting) throw unavailable()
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
        }
        if (patch.llmRoleOverrides !== undefined) {
          roleOverrides = { ...patch.llmRoleOverrides }
        }
        if (patch.experimental !== undefined) {
          experimental = {
            fsrsAffectRanking: false,
            graphPprEnabled: patch.experimental.graphPprEnabled ?? experimental.graphPprEnabled,
            bitemporalViewEnabled: patch.experimental.bitemporalViewEnabled ?? experimental.bitemporalViewEnabled,
          }
        }
      }),
    })

    const flushLifecycle = new SessionFlushLifecycleController({
      idleFlushMs: pipelineConfig.retain.idle_flush_ms,
      flushDeadlineMs: pipelineConfig.retain.flush_deadline_ms,
      maxTrackedSessions: pipelineConfig.retain.session_hint_capacity,
      executeFlush: (resident, sessionId, scope) => engineService.flushSession(resident, sessionId, scope),
      listObservedNamespaces: (sessionId) => {
        if (!accepting || active === undefined) return []
        return active.pipeline.listObservedNamespacesForSession(tenantId, sessionId)
      },
      namespaceToScope: namespaceToOrsusScope,
      reportWarning: (message, details) => {
        ctx.logger.warn(message, details)
      },
      timerHost: rawConfig.flushTimerHost,
    })
    lifecycleRef.current = flushLifecycle

    const disposeEngine = provideScopedService(ctx, 'memoryEngine', engineService)
    if (disposeEngine !== undefined) yield disposeEngine
    const disposeEvidence = provideScopedService(ctx, 'memoryExtractionEvidence', {
      verifyCommittedExtraction: (expected: Parameters<MemoryExtractionEvidence['verifyCommittedExtraction']>[0]) =>
        memoryService.verifyCommittedExtraction(expected),
    })
    if (disposeEvidence !== undefined) yield disposeEvidence

    // 3. Complete async initialization when custom factory or postgres mode was requested.
    if (rawConfig.storageFactory !== undefined || storageMode === 'postgres') {
      initPromise = openStorageAsync(storageMode, postgresUrl).then((opened) => {
        installStorage(opened.storage, opened.close)
        migrationStatus = opened.migration
      }, (error: unknown) => {
        startupFailure = describeStorageFailure(error)
      })
    }

    flushLifecycle.attach(ctx)
    yield ctx.effect(() => async () => {
      await flushLifecycle.dispose()
      accepting = false
      await memoryService.stopAdmission()
    })
  })
}

/** Named Cordis plugin bundle ready for `org-profile` and `org-system-profile` `cordis.patch.yml`. */
export const OrsusMemoryEnginePlugin = {
  name,
  inject,
  Config,
  apply,
} as const

export default OrsusMemoryEnginePlugin
