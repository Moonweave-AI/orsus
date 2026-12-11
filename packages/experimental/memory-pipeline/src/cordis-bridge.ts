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
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@moonweaveai/cordis'
import {
  EpisodeId,
  FactId,
  MemoryEdgeId,
  MemoryError,
  MemoryService,
  ProcedureId,
  ResidentId,
  compareListedFacts,
  compareRecallItems,
  conflictingGroups,
  defaultScopeForResident,
  isTrustAtLeast,
  packBundle,
  resolveCompile,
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
  type EngineDoctorRemediationAction,
  type EngineDoctorReport,
  type EngineEvidenceCandidate,
  type EngineEvidenceSearchResult,
  type EngineExperimentalFlags,
  type EngineFactsAsOfResult,
  type EngineLlmRoleOverrides,
  type EngineLocalModelStatus,
  type EngineLocalTierOption,
  type EngineMigrationStatus,
  type EnginePostgresTestResult,
  type EngineProceduralSkillItem,
  type EngineProceduralSkillReviewRequest,
  type EngineProceduralSkillReviewResult,
  type EngineRestoreResult,
  type EngineSettingsPatch,
  type EngineSourceCitation,
  type EngineSourceObservation,
  type EngineStatusSnapshot,
  type EngineTokenUsageStats,
  type MemoryActor,
  type MemoryBundle,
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
  type Trust,
} from '@moonweaveai/orsus-experimental-memory'
import {
  createEmbeddedMemoryStorage,
  migrateLegacyMemorySqlite,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { OrsusLocalModelManager, type LocalDownloadProgress } from '@moonweaveai/orsus-experimental-memory-models'
import { createPgMemoryEngine, type PgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import { SessionId } from '@moonweaveai/orsus-session'
import z from '@moonweaveai/schemastery'
import { InMemoryStorageAdapter } from './adapters/in-memory-storage.ts'
import { createMemoryMathAdapter } from './adapters/math-adapter.ts'
import {
  createLocalModelManagerRetrievalPort,
  createOrsusCtxLlmAdapter,
  inspectOrsusLlmConfig,
} from './adapters/orsus-ctx-llm.ts'
import { PgStorageAdapter } from './adapters/pg-storage.ts'
import { MemoryPipeline } from './pipeline.ts'
import type { MemoryStoragePort } from './ports.ts'
import type {
  FactVersionRecord,
  IngestObservationRequest,
  ObservationRecord,
  PrincipalContext,
  ProceduralMemoryRecord,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  SourceRef,
  WorkingState,
} from './types.ts'
import {
  authorizeNamespace,
  canonicalizeObservationContent,
  codePointLength,
  computeDedupKey,
  normalizeUtcTimestamp,
  sha256Hex,
} from './utils.ts'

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
): Promise<{ readonly observation_id: string }> {
  const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
  const nowIso = new Date().toISOString()
  const canonicalContent = request.content == null ? null : canonicalizeObservationContent(request.content)
  const contentSha256 = sha256Hex(canonicalContent ?? `object_uri:${request.object_uri ?? ''}`)
  const dedupKey = computeDedupKey(scope.tenant_id, request.source_id, request.source_event_id)
  const normalizedTime = normalizeUtcTimestamp(request.event_time, {
    time_precision: request.time_precision,
    time_basis: request.time_basis,
    time_quality: request.time_quality,
    original_expression: request.original_time_expression,
  })
  const observationId = `obs_${randomUUID().replaceAll('-', '').slice(0, 20)}`
  const originalSourceId = request.original_source_id ?? `${request.source_id}:${request.source_event_id}`
  const evidenceFamilyId = request.evidence_family_id ?? originalSourceId
  const observation: ObservationRecord = {
    schema_version: 'observation.v1',
    observation_id: observationId,
    tenant_id: scope.tenant_id,
    owner_id: principal.principal_id,
    namespace: scope.namespace,
    session_id: request.session_id,
    sequence: 0,
    source_id: request.source_id,
    source_event_id: request.source_event_id,
    dedup_key: dedupKey,
    event_time: normalizedTime.utc_iso,
    received_at: nowIso,
    time_precision: normalizedTime.time_precision,
    time_basis: normalizedTime.time_basis,
    time_quality: normalizedTime.time_quality,
    ...(normalizedTime.original_expression === undefined
      ? {}
      : { original_time_expression: normalizedTime.original_expression }),
    speaker_id: request.speaker_id,
    speaker_role: request.speaker_role,
    source_kind: request.source_kind ?? 'direct_statement',
    modality: request.modality ?? 'text',
    content: canonicalContent,
    object_uri: request.object_uri ?? null,
    content_sha256: contentSha256,
    parent_observation_id: request.parent_observation_id ?? null,
    original_source_id: originalSourceId,
    evidence_family_id: evidenceFamilyId,
    tool_execution_id: request.tool_execution_id ?? null,
    acl_version: scope.acl_version,
    retention_policy_id: request.retention_policy_id ?? 'default',
    idempotency_key: request.idempotency_key,
    metadata: request.metadata ?? {},
  }
  const prevState = await pipeline.storage.getWorkingState(scope.tenant_id, scope.namespace, request.session_id)
  const workingState: WorkingState = prevState ?? {
    tenant_id: scope.tenant_id,
    namespace: scope.namespace,
    session_id: request.session_id,
    active_goal: null,
    constraints: [],
    pending_actions: [],
    unresolved_questions: [],
    recent_observations: [],
    updated_at: nowIso,
    version: 1,
  }
  const committed = await pipeline.storage.commitObservation({
    observation,
    working_state: workingState,
    enqueue_segmentation_job: false,
  })
  return { observation_id: committed.observation.observation_id }
}

/** Storage mode selectable in Orsus Memory Settings. */
export type OrsusMemoryStorageMode = 'embedded' | 'postgres'

/** Configuration options for mounting {@link applyMemoryPipelineBridge} directly with an existing pipeline. */
export interface MemoryPipelineCordisBridgeConfig {
  readonly pipeline: MemoryPipeline
  readonly tenantId?: string | undefined
  readonly untrustedWeight?: number | undefined
  readonly storageMode?: OrsusMemoryStorageMode | undefined
  readonly embeddedPath?: string | undefined
  readonly postgresHostDisplay?: string | undefined
  readonly migration?: EngineMigrationStatus | undefined
  readonly localModelManager?: OrsusLocalModelManager | undefined
  /** Optional teardown hook awaited AFTER `ctx.memory` and `ctx.memoryEngine` consumers have unwound. */
  readonly onDispose?: (() => Promise<void> | void) | undefined
}

/** One consolidated Mental Model reflection page exposed by `ctx.memoryEngine.listMentalModels` (v3). */
export interface EngineMentalModelItem {
  readonly modelId: string
  readonly modelKey: string
  readonly modelKind: 'profile' | 'entity' | 'topic'
  readonly title: string
  readonly content: string
  readonly scope: MemoryScope
  readonly sourceFactIds: readonly string[]
  readonly sourceObservationIds: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly updatedAt: string
}

/** Result returned by `ctx.memoryEngine.triggerReflect` (v3). */
export interface EngineReflectResult {
  readonly scope: MemoryScope
  readonly updatedModels: readonly EngineMentalModelItem[]
  readonly skippedReason?: string | undefined
}

/** Result returned by `ctx.memoryEngine.flushSession` (v3). */
export interface EngineFlushSessionResult {
  readonly scope: MemoryScope
  readonly sessionId: string
  readonly memcellsCount: number
  readonly addedFactsCount: number
  readonly updatedFactsCount: number
  readonly extendedFactsCount: number
  readonly invalidatedFactsCount: number
}

/** Serializable Cordis configuration fields validated by {@link Config}. */
export interface OrsusMemoryEngineSchemaConfig {
  /** Storage backend (`'embedded'` zero-Docker default via `node:sqlite`, or `'postgres'` for advanced/team PG17). */
  readonly storageMode?: OrsusMemoryStorageMode
  /** Custom file path for the embedded SQLite database (defaults to `<ORSUS_HOME>/memory/agent-memory.sqlite`). */
  readonly path?: string
  /** Optional legacy `memory.sqlite` path to migrate automatically on first boot. */
  readonly legacySqlitePath?: string
  /** Optional PostgreSQL connection URL used only when `storageMode === 'postgres'`. */
  readonly postgresUrl?: string
  /** Tenant identifier (defaults to `'default'`). */
  readonly tenantId?: string
  /** Weight multiplier applied to untrusted memory items during recall (defaults to `0.3`). */
  readonly untrustedRecallWeight?: number
  /** Cron schedule hint preserved for profile compatibility (defaults to `'0 3 * * *'`). */
  readonly consolidationCron?: string
  /** Optional per-role `provider/model` overrides chosen strictly from Orsus's configured LLM catalog. */
  readonly llmRoleOverrides?: {
    readonly router?: string
    readonly writer?: string
    readonly resolver?: string
    readonly answer?: string
  }
  /** Optional local model storage directory for compact Tier 1 GGUF assets. */
  readonly localModelDir?: string
  /** Optional inspection feature flags (graph & bitemporal inspection). */
  readonly experimental?: {
    readonly graphPprEnabled?: boolean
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
    readonly storage: MemoryStoragePort
    readonly migration?: EngineMigrationStatus | undefined
    readonly close: () => Promise<void>
  }>) | undefined
}

/** Schemastery schema for {@link OrsusMemoryEnginePlugin} validated by Cordis at load time. */
export const Config: z<OrsusMemoryEngineSchemaConfig> = z.object({
  storageMode: z.union(['embedded', 'postgres'] as const).default('embedded'),
  path: z.string(),
  legacySqlitePath: z.string(),
  postgresUrl: z.string(),
  tenantId: z.string().default('default'),
  untrustedRecallWeight: z.number().min(0).max(1).default(0.3),
  consolidationCron: z.string().default('0 3 * * *'),
  llmRoleOverrides: z.object({
    router: z.string(),
    writer: z.string(),
    resolver: z.string(),
    answer: z.string(),
  }),
  localModelDir: z.string(),
  experimental: z.object({
    graphPprEnabled: z.boolean(),
    bitemporalViewEnabled: z.boolean(),
  }),
})

/** Cordis plugin name for {@link OrsusMemoryEnginePlugin}. */
export const name = 'memory-pipeline'

/** Zero required Cordis service dependencies so offline/unconfigured Orsus installs boot cleanly without APIs. */
export const inject = [] as const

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

function mapFactRecordToOrsus(
  record: FactVersionRecord,
  pausedIds: ReadonlySet<string>,
  pinnedOverrides: ReadonlyMap<string, boolean>,
): MemoryFact {
  const trustRaw = record.qualifiers['trust']
  const trust: Trust = trustRaw === 'verified' || trustRaw === 'internal' || trustRaw === 'untrusted'
    ? trustRaw
    : record.epistemic_kind === 'observed_fact' || record.epistemic_kind === 'declared_policy'
      ? 'verified'
      : record.epistemic_kind === 'reported_fact'
        ? 'internal'
        : 'untrusted'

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
  const pinned = pinnedOverrides.get(record.fact_id) ?? record.mandatory_constraint
  const paused = pausedIds.has(record.fact_id)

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

function mapFactToBitemporalVersion(record: FactVersionRecord): EngineBitemporalFactVersion {
  const sourceCitations: EngineSourceCitation[] = record.source_refs.map((ref, idx) => ({
    ref: `O:${ref.observation_id}#${String(idx + 1)}`,
    observationId: ref.observation_id,
    excerpt: record.statement,
    ...(ref.original_source_id === undefined ? {} : { sourceId: ref.original_source_id }),
    recordedAt: record.recorded_from,
  }))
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
    sourceCitations,
  }
}

function mapProcedureRecordToEngineItem(proc: ProceduralMemoryRecord): EngineProceduralSkillItem {
  const status: MemoryProcedureValidationStatus = proc.validation_status
  const citations: EngineSourceCitation[] = proc.support_runs.map((runId, idx) => ({
    ref: `run:${runId}#${String(idx + 1)}`,
    excerpt: `Supporting execution run ${runId}`,
    sourceId: runId,
    recordedAt: proc.created_at,
  }))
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
    sourceCitations: citations,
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

function parsePgConnectionConfig(connectionString: string): {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly appUser: string
  readonly appPassword: string
  readonly migratorUser: string
  readonly migratorPassword: string
} {
  const parsed = new URL(connectionString)
  const user = decodeURIComponent(parsed.username || 'memory_app')
  const password = decodeURIComponent(parsed.password || '')
  return {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number(parsed.port) : 5432,
    database: parsed.pathname.replace(/^\//u, '') || 'agent_memory',
    appUser: user,
    appPassword: password,
    migratorUser: user,
    migratorPassword: password,
  }
}

function defaultOrsusMemoryHome(): string {
  const envHome = process.env['ORSUS_HOME'] ?? process.env['DSH_HOME']
  return envHome !== undefined && envHome.trim().length > 0
    ? resolve(envHome.trim())
    : join(homedir(), '.orsus')
}

interface StoredManualEdge {
  readonly id: MemoryEdgeId
  readonly scope: MemoryScope
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
  readonly factId?: FactId | undefined
  readonly weight: number
  readonly multiValued?: boolean | undefined
  readonly validFrom: Date
  readonly validTo?: Date | undefined
  readonly recordedAt: Date
  invalidatedAt?: Date | undefined
  invalidationRecordedAt?: Date | undefined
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
  readonly summary: string
  readonly commitmentsJson: string
  readonly factIds: readonly string[]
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
  return sha256Hex(JSON.stringify(canonical))
}

const DEFAULT_BRIDGE_TENANT_ID = 'default'
const DEFAULT_UNTRUSTED_RECALL_WEIGHT = 0.3
const DEFAULT_UNSCORED_RECALL_FLOOR = 0.01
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
  if (
    typeof raw['id'] !== 'string'
    || typeof raw['resident'] !== 'string'
    || typeof raw['digest'] !== 'string'
    || typeof raw['session'] !== 'string'
    || typeof raw['fromSeq'] !== 'number'
    || typeof raw['toSeq'] !== 'number'
    || typeof raw['summary'] !== 'string'
    || typeof raw['commitmentsJson'] !== 'string'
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
    summary: raw['summary'],
    commitmentsJson: raw['commitmentsJson'],
    factIds: raw['factIds'],
  }
}

/**
 * Concrete {@link MemoryService} provider delegating every read, write, invalidation, bitemporal history,
 * graph edge, procedure, episode, extraction receipt, and compile operation to the verified 8-stage {@link MemoryPipeline}.
 */
export class MemoryPipelineServiceAdapter extends MemoryService {
  /** Supports atomic replay-safe extraction bundles and `ctx.memoryExtractionEvidence` verification. */
  override readonly supportsExtraction: boolean = true
  private pipeline: MemoryPipeline
  private readonly tenantId: string
  private readonly untrustedWeight: number
  private accepting = true
  private readonly pausedFactIds = new Set<string>()
  private readonly pinnedOverrides = new Map<string, boolean>()
  private readonly manualEdges = new Map<string, StoredManualEdge>()
  private readonly procedureMeta = new Map<string, StoredProcedureMeta>()
  private readonly knownNamespaces = new Set<QualifiedNamespace>([
    'agent_private:default',
    'project:default',
    'team:default',
    'user:default',
    'session:default',
  ])
  private readonly extractionReceipts = new Map<string, StoredExtractionReceipt>()

  /**
   * Create the Cordis service adapter without mutating any module-level state.
   * Uses TypeScript `private` fields (not ES `#private`) so Cordis Service `Proxy` dispatch works seamlessly.
   * @param ctx - owning Cordis context.
   * @param config - pipeline instance, tenant ID, and untrusted weight.
   */
  constructor(ctx: Context, config: MemoryPipelineCordisBridgeConfig) {
    super(ctx)
    this.pipeline = config.pipeline
    this.tenantId = config.tenantId ?? DEFAULT_BRIDGE_TENANT_ID
    this.untrustedWeight = config.untrustedWeight ?? DEFAULT_UNTRUSTED_RECALL_WEIGHT
  }

  /**
   * Replace the underlying {@link MemoryPipeline} after a live settings update.
   * @param nextPipeline - newly constructed pipeline instance.
   */
  setPipeline(nextPipeline: MemoryPipeline): void {
    this.pipeline = nextPipeline
  }

  /** Stop admitting new calls during graceful Cordis shutdown while in-flight calls drain. */
  stopAdmission(): void {
    this.accepting = false
  }

  private assertOpen(): void {
    if (!this.accepting) {
      throw new MemoryError('memory: pipeline provider is shutting down', 'MEMORY_INVALID_REQUEST')
    }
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

  /** @inheritdoc */
  async recall(query: RecallQuery): Promise<readonly MemoryItem[]> {
    this.assertOpen()
    const now = new Date()
    const spec = resolveRecallQuery(query, now)
    const scopes = resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    const namespaces = scopes.map(orsusScopeToNamespace)
    const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(query.resident))
    const principal = this.principalFor(query.resident, namespaces)

    const result = await this.pipeline.search(principal, {
      namespace: targetNs.primary,
      additional_namespaces: targetNs.additional,
      query: spec.text || spec.entities.join(' ') || '*',
      entities: spec.entities,
      valid_time: { relation: 'at', at_utc: spec.asOf.toISOString() },
      recorded_time_cutoff: spec.recordedBy.toISOString(),
      budget: { max_rounds: 1 },
    })

    const facts = await this.pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: { relation: 'at', at_utc: spec.asOf.toISOString() },
      recorded_time_cutoff: spec.recordedBy.toISOString(),
      include_superseded: false,
      limit: Math.max(spec.limit * 4, 64),
    })

    const scoreByFactId = new Map<string, number>()
    for (const cand of result.candidates) {
      if (cand.object_kind === 'fact') scoreByFactId.set(cand.object_id, cand.final_rank_score)
    }

    const items: MemoryItem[] = []
    for (const row of facts) {
      if (this.pausedFactIds.has(row.fact_id)) continue
      const mapped = mapFactRecordToOrsus(row, this.pausedFactIds, this.pinnedOverrides)
      if (!isTrustAtLeast(mapped.trust, spec.minTrust)) continue
      if (query.kinds !== undefined && query.kinds.length > 0 && !query.kinds.includes(mapped.kind ?? 'fact')) continue
      const baseScore = scoreByFactId.get(row.fact_id) ?? DEFAULT_UNSCORED_RECALL_FLOOR
      const entityMatch = spec.entities.length > 0
        && spec.entities.some(e => mapped.entities.some(me => me.toLowerCase() === e.toLowerCase()))
      const rawScore = baseScore + (entityMatch ? 0.5 : 0)
      const weighted = mapped.trust === 'untrusted' ? rawScore * this.untrustedWeight : rawScore
      items.push({
        ...mapped,
        score: weighted,
        untrustedMarker: mapped.trust === 'untrusted',
      })
    }

    items.sort(compareRecallItems)
    return items.slice(0, spec.limit)
  }

  /** @inheritdoc */
  override async compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    this.assertOpen()
    const spec = resolveCompile(query, options, new Date())
    const facts = await this.recall({
      resident: spec.query.resident,
      scope: query.scope,
      scopes: query.scopes,
      layers: query.layers,
      kinds: query.kinds,
      text: spec.query.text,
      entities: spec.query.entities,
      asOf: spec.query.asOf,
      recordedBy: spec.query.recordedBy,
      limit: spec.query.limit,
      minTrust: spec.query.minTrust,
      recordUse: spec.query.recordUse,
    })
    return packBundle({
      facts,
      groups: conflictingGroups(facts),
      episodes: [],
      procedures: [],
      tokenBudget: spec.tokenBudget,
      charsPerToken: 4,
      untrustedWeight: this.untrustedWeight,
    })
  }

  /** @inheritdoc */
  async remember(write: MemoryWrite): Promise<FactId> {
    this.assertOpen()
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    const namespace = orsusScopeToNamespace(scope)
    this.knownNamespaces.add(namespace)
    const principal = this.principalFor(write.resident, [namespace])
    const obsEventId = `${write.source.session}:${write.source.seq}:${sha256Hex(write.statement).slice(0, 12)}`

    const ingestReceipt = await commitStructuredBackingObservation(this.pipeline, principal, {
      idempotency_key: `bridge:${obsEventId}`,
      namespace,
      session_id: String(write.source.session),
      source_id: 'orsus-bridge',
      source_event_id: obsEventId,
      event_time: write.validFrom.toISOString(),
      speaker_id: String(write.resident),
      speaker_role: write.trust === 'verified' ? 'user' : 'tool',
      source_kind: write.trust === 'verified' ? 'direct_statement' : 'tool_result',
      content: write.statement,
    })

    const sourceRef: SourceRef = {
      observation_id: ingestReceipt.observation_id,
      start: 0,
      end: codePointLength(write.statement),
      source_content_hash: sha256Hex(write.statement.normalize('NFC').replaceAll('\r\n', '\n').replaceAll('\r', '\n')),
      original_source_id: `orsus-bridge:${obsEventId}`,
      evidence_family_id: `orsus-bridge:${obsEventId}`,
    }

    const action: ProposedKnowledgeAction = {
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
      source_refs: [sourceRef],
      reason_code: write.supersedes !== undefined ? 'state_change' : 'new_evidence',
      change_type: write.supersedes !== undefined ? 'supersedes' : undefined,
      brief_justification: 'Committed through Orsus MemoryService bridge',
      uncertainty: 'low',
      mandatory_constraint: write.pinned === true,
    }

    const result = await this.pipeline.proposeFacts(principal, { namespace, actions: [action] })
    const committed = result.committed_facts[0]
    if (committed === undefined) {
      throw new MemoryError('memory: proposal rejected by 5-gate verification', 'MEMORY_INVALID_REQUEST')
    }
    const factId = FactId(committed.fact_id)
    if (write.relations !== undefined && write.relations.length > 0) {
      for (const rel of write.relations) {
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
    return factId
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
    const ns = orsusScopeToNamespace(defaultScopeForResident(resident))
    const nowIso = new Date().toISOString()
    const rows = await this.pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces: [ns],
      valid_time: { relation: 'at', at_utc: nowIso },
      recorded_time_cutoff: nowIso,
      include_superseded: false,
      limit: 1000,
    })
    const sorted = rows
      .map(r => mapFactRecordToOrsus(r, this.pausedFactIds, this.pinnedOverrides))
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
    const rows = await this.pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: validFilter,
      recorded_time_cutoff: recordedCutoff,
      include_superseded: query.includeArchived === true,
      limit: Math.max(query.limit * 4, 250),
    })

    const searchLower = query.search?.trim().toLowerCase()
    const entityLower = query.entity?.trim().toLowerCase()
    const mapped = rows
      .map(r => mapFactRecordToOrsus(r, this.pausedFactIds, this.pinnedOverrides))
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
    const effectiveScopes = scopes !== undefined && scopes.length > 0
      ? scopes
      : [defaultScopeForResident(resident)]
    const namespaces = effectiveScopes.map(orsusScopeToNamespace)
    const principal = this.principalFor(resident, namespaces)
    let hist = await this.pipeline.storage.getMemoryHistory(this.tenantId, namespaces, String(factId))
    if (hist === null) {
      const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(resident))
      hist = await this.pipeline.getMemoryHistory(principal, targetNs.primary, String(factId))
    }
    const versions = hist.versions
      .filter((v): v is FactVersionRecord => 'fact_id' in v)
      .map(v => mapFactRecordToOrsus(v, this.pausedFactIds, this.pinnedOverrides))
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
      speaker_id: String(resident),
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: patch.statement,
    })
    const res = await this.pipeline.correctMemory(principal, {
      namespace: ns,
      target_fact_id: String(factId),
      corrected_statement: patch.statement,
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
  override async setFactPinned(_resident: ResidentId, fact: FactId, pinned: boolean): Promise<void> {
    this.assertOpen()
    this.pinnedOverrides.set(String(fact), pinned)
    await Promise.resolve()
  }

  /** @inheritdoc */
  override async pauseFact(_resident: ResidentId, fact: FactId, paused: boolean, _clientId?: string): Promise<void> {
    this.assertOpen()
    if (paused) this.pausedFactIds.add(String(fact))
    else this.pausedFactIds.delete(String(fact))
    await Promise.resolve()
  }

  /** @inheritdoc */
  override async restoreFact(resident: ResidentId, fact: FactId, at: Date): Promise<FactId> {
    this.assertOpen()
    const ns = orsusScopeToNamespace(defaultScopeForResident(resident))
    const hist = await this.pipeline.storage.getMemoryHistory(this.tenantId, [ns], String(fact))
    const prior = hist?.versions.find((v): v is FactVersionRecord => 'fact_id' in v)
    if (prior === undefined) {
      throw new MemoryError(`memory: fact ${fact} not found to restore`, 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    this.pausedFactIds.delete(String(fact))
    await this.pipeline.storage.setRetentionStatus(this.tenantId, String(fact), 'active')
    return this.remember({
      resident,
      scope: namespaceToOrsusScope(prior.namespace),
      statement: prior.statement,
      entities: [prior.subject_id],
      entity: prior.subject_id,
      predicate: prior.predicate,
      validFrom: at,
      source: { session: SessionId('restore'), seq: Math.floor(at.getTime() / 1000) },
      trust: 'internal',
    })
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
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    const ns = orsusScopeToNamespace(scope)
    const edgeId = MemoryEdgeId(`edge_${randomUUID().replaceAll('-', '').slice(0, 18)}`)
    const now = new Date()
    const stored: StoredManualEdge = {
      id: edgeId,
      scope,
      sourceEntity: write.sourceEntity,
      relation: write.relation,
      targetEntity: write.targetEntity,
      ...(write.factId === undefined ? {} : { factId: write.factId }),
      weight: write.weight ?? 1.0,
      ...(write.multiValued === undefined ? {} : { multiValued: write.multiValued }),
      validFrom: write.validFrom,
      ...(write.validTo === undefined ? {} : { validTo: write.validTo }),
      recordedAt: now,
    }
    this.manualEdges.set(String(edgeId), stored)
    const rel = write.relation === 'contradicts'
      ? 'contradicts'
      : write.relation === 'supersedes'
        ? 'supersedes'
        : write.relation === 'supports'
          ? 'supports'
          : 'related_to'
    await this.pipeline.storage.saveGraphEdge({
      edge_id: String(edgeId),
      tenant_id: this.tenantId,
      namespace: ns,
      source_id: write.sourceEntity,
      target_id: write.targetEntity,
      relation: rel,
      weight: stored.weight,
      valid_from: write.validFrom.toISOString(),
      valid_to: write.validTo?.toISOString() ?? null,
      recorded_from: now.toISOString(),
      recorded_to: null,
      epistemic_status: 'supported',
      retention_status: 'active',
      source_refs: [],
    }).catch(() => {
      // Storage backends enforcing fact-only graph FKs still keep the entity-level edge in manualEdges.
    })
    return edgeId
  }

  /** @inheritdoc */
  override async invalidateEdge(
    _resident: ResidentId,
    edgeId: MemoryEdgeId,
    at: Date,
    _reason?: string,
  ): Promise<void> {
    this.assertOpen()
    const existing = this.manualEdges.get(String(edgeId))
    if (existing === undefined) {
      throw new MemoryError(`memory: edge ${edgeId} not found`, 'MEMORY_INVALID_REQUEST')
    }
    existing.invalidatedAt = at
    existing.invalidationRecordedAt = new Date()
    await Promise.resolve()
  }

  /** @inheritdoc */
  override async listEdges(resident: ResidentId, query: MemoryEdgeQuery): Promise<readonly MemoryEdge[]> {
    this.assertOpen()
    const scopes = resolveScopeChain(resident, query.scope, query.scopes, query.layers)
    const nsSet = new Set(scopes.map(orsusScopeToNamespace))
    const entityLower = query.entity?.trim().toLowerCase()
    const asOfDate = query.asOf !== undefined ? new Date(query.asOf) : undefined
    const recordedByDate = query.recordedBy !== undefined ? new Date(query.recordedBy) : asOfDate

    const out: MemoryEdge[] = []
    for (const edge of this.manualEdges.values()) {
      if (!nsSet.has(orsusScopeToNamespace(edge.scope))) continue
      if (query.includeInvalidated !== true && edge.invalidatedAt !== undefined) continue
      if (asOfDate !== undefined) {
        if (edge.validFrom.getTime() > asOfDate.getTime()) continue
        if (edge.validTo !== undefined && edge.validTo.getTime() <= asOfDate.getTime()) continue
      }
      if (recordedByDate !== undefined && edge.recordedAt.getTime() > recordedByDate.getTime()) continue
      if (entityLower !== undefined && entityLower.length > 0) {
        if (edge.sourceEntity.toLowerCase() !== entityLower && edge.targetEntity.toLowerCase() !== entityLower) continue
      }
      out.push({
        id: edge.id,
        scope: edge.scope,
        sourceEntity: edge.sourceEntity,
        relation: edge.relation,
        targetEntity: edge.targetEntity,
        ...(edge.factId === undefined ? {} : { factId: edge.factId }),
        weight: edge.weight,
        ...(edge.multiValued === undefined ? {} : { multiValued: edge.multiValued }),
        validFrom: edge.validFrom,
        ...(edge.validTo === undefined ? {} : { validTo: edge.validTo }),
        recordedAt: edge.recordedAt,
        ...(edge.invalidatedAt === undefined ? {} : { invalidatedAt: edge.invalidatedAt }),
        ...(edge.invalidationRecordedAt === undefined ? {} : { invalidationRecordedAt: edge.invalidationRecordedAt }),
      })
    }

    const storageEdges = await this.pipeline.storage.listAuthorizedGraphEdges({
      tenant_id: this.tenantId,
      namespaces: [...nsSet],
      valid_time: asOfDate === undefined ? { relation: 'any' } : { relation: 'at', at_utc: asOfDate.toISOString() },
      recorded_time_cutoff: recordedByDate?.toISOString() ?? new Date().toISOString(),
    })
    const seen = new Set(out.map(e => String(e.id)))
    for (const edge of storageEdges) {
      if (seen.has(edge.edge_id)) continue
      // Keep internal fact/episode/observation PPR edges out of entity-to-entity Knowledge Graph projections.
      if (isInternalPipelineObjectId(edge.source_id) || isInternalPipelineObjectId(edge.target_id)) continue
      if (entityLower !== undefined && entityLower.length > 0) {
        if (edge.source_id.toLowerCase() !== entityLower && edge.target_id.toLowerCase() !== entityLower) continue
      }
      out.push({
        id: MemoryEdgeId(edge.edge_id),
        scope: namespaceToOrsusScope(edge.namespace),
        sourceEntity: edge.source_id,
        relation: edge.relation,
        targetEntity: edge.target_id,
        weight: edge.weight,
        validFrom: new Date(edge.valid_from ?? edge.recorded_from),
        ...(edge.valid_to === null ? {} : { validTo: new Date(edge.valid_to) }),
        recordedAt: new Date(edge.recorded_from),
      })
    }

    out.sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())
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
    extractionId: string,
    namespace: QualifiedNamespace,
  ): Promise<StoredExtractionReceipt | null> {
    const cacheKey = `${namespace}|${extractionId}`
    const cached = this.extractionReceipts.get(cacheKey)
    if (cached !== undefined) return cached
    const sessionId = `__extraction_receipt__:${extractionId}`
    const rows = await this.pipeline.storage.listSessionObservations(this.tenantId, namespace, sessionId, 1, 5)
    for (const obs of rows) {
      const parsed = parseStoredExtractionReceipt(obs.metadata['extraction_receipt'])
      if (parsed !== null) {
        this.extractionReceipts.set(cacheKey, parsed)
        return parsed
      }
    }
    return null
  }

  /** @inheritdoc */
  override async commitExtraction(extraction: MemoryExtraction): Promise<MemoryExtractionReceipt> {
    this.assertOpen()
    const scope = extraction.episode.scope ?? defaultScopeForResident(extraction.episode.resident)
    const ns = orsusScopeToNamespace(scope)
    this.knownNamespaces.add(ns)
    const digest = computeExtractionDigest(extraction)
    const existing = await this.loadStoredExtractionReceipt(String(extraction.id), ns)
    if (existing !== null) {
      if (existing.resident === String(extraction.episode.resident) && existing.digest === digest) {
        return { facts: existing.factIds.map(FactId) }
      }
      throw new MemoryError(
        `memory: extraction "${extraction.id}" already has different input`,
        'MEMORY_INVALID_REQUEST',
      )
    }

    await this.recordEpisode(extraction.episode)
    const writtenFacts: FactId[] = []
    for (let idx = 0; idx < extraction.facts.length; idx += 1) {
      const item = extraction.facts[idx]
      if (item === undefined) continue
      const factId = await this.remember({
        ...item,
        resident: extraction.episode.resident,
        ...(item.scope === undefined && extraction.episode.scope !== undefined ? { scope: extraction.episode.scope } : {}),
        source: { session: extraction.episode.session, seq: extraction.episode.toSeq + idx },
        trust: item.trust,
      })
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
    await commitStructuredBackingObservation(this.pipeline, principal, {
      idempotency_key: `extraction-receipt:${extraction.id}`,
      namespace: ns,
      session_id: `__extraction_receipt__:${extraction.id}`,
      source_id: 'orsus-extraction-receipt',
      source_event_id: String(extraction.id),
      speaker_id: String(extraction.episode.resident),
      speaker_role: 'system',
      source_kind: 'direct_statement',
      content: extraction.episode.summary,
      metadata: { extraction_receipt: receipt },
    })
    this.extractionReceipts.set(`${ns}|${extraction.id}`, receipt)
    return { facts: writtenFacts }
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
    const scope = expected.episode.scope ?? defaultScopeForResident(expected.episode.resident)
    const ns = orsusScopeToNamespace(scope)
    const stored = await this.loadStoredExtractionReceipt(String(expected.id), ns)
    if (stored === null) return false
    if (stored.resident !== String(expected.episode.resident)) return false

    const expectedDigest = computeExtractionDigest(expected)
    const expectedCommitmentsJson = encodeCanonicalCommitments(expected.episode.commitments)
    const uniqueNonEmptyFactIds = new Set(stored.factIds.filter(id => id.trim().length > 0))
    const matches = stored.digest === expectedDigest
      && stored.session === String(expected.episode.session)
      && stored.fromSeq === expected.episode.fromSeq
      && stored.toSeq === expected.episode.toSeq
      && stored.summary === expected.episode.summary
      && stored.commitmentsJson === expectedCommitmentsJson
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
    const scope = episode.scope ?? defaultScopeForResident(episode.resident)
    const ns = orsusScopeToNamespace(scope)
    this.knownNamespaces.add(ns)
    const principal = this.principalFor(episode.resident, [ns])
    const nowIso = new Date().toISOString()
    const ingestReceipt = await commitStructuredBackingObservation(this.pipeline, principal, {
      idempotency_key: `bridge-ep:${episode.session}:${episode.fromSeq}:${episode.toSeq}`,
      namespace: ns,
      session_id: String(episode.session),
      source_id: 'orsus-bridge',
      source_event_id: `ep:${episode.session}:${episode.fromSeq}:${episode.toSeq}`,
      speaker_id: String(episode.resident),
      speaker_role: episode.trust === 'verified' ? 'user' : 'assistant',
      source_kind: episode.trust === 'verified' ? 'direct_statement' : 'agent_output',
      content: episode.summary,
    })
    if (ingestReceipt.observation_id.length === 0) {
      throw new MemoryError('memory: failed to ingest episode summary', 'MEMORY_INVALID_REQUEST')
    }
    const epId = `ep_${randomUUID().replaceAll('-', '').slice(0, 18)}`
    const contentHash = sha256Hex(episode.summary)
    await this.pipeline.storage.commitEpisode(
      {
        episode_id: epId,
        revision: 1,
        tenant_id: this.tenantId,
        namespace: ns,
        session_id: String(episode.session),
        span_id: `span_${epId}`,
        observation_ids: [ingestReceipt.observation_id],
        start_seq: episode.fromSeq,
        end_seq: episode.toSeq,
        event_start_time: nowIso,
        event_end_time: nowIso,
        title: episode.summary.slice(0, 80),
        prediction_cue_title: episode.summary.slice(0, 80),
        summary: episode.summary,
        summary_claims: [{
          text: episode.summary,
          epistemic_kind: 'observed_fact',
          source_refs: [{
            observation_id: ingestReceipt.observation_id,
            start: 0,
            end: codePointLength(episode.summary),
            source_content_hash: contentHash,
          }],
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
        embedding_space_id: this.pipeline.config.runtime.embedding_space_id,
        model_run_ids: [],
        created_at: nowIso,
      },
      [],
    )
  }
}

/** Mutable runtime state controller backing {@link OrsusMemoryEngineServiceImpl}. */
interface EngineRuntimeController {
  getPipeline(): MemoryPipeline
  getStorageMode(): OrsusMemoryStorageMode
  getEmbeddedPath(): string | undefined
  getPostgresHostDisplay(): string | undefined
  getMigrationStatus(): EngineMigrationStatus | undefined
  getRoleOverrides(): EngineLlmRoleOverrides
  getExperimentalFlags(): EngineExperimentalFlags
  getLocalModelManager(): OrsusLocalModelManager | undefined
  applySettingsPatch(patch: EngineSettingsPatch): Promise<void>
  reopenEmbeddedStorage?(): Promise<void>
}

/**
 * Concrete implementation of {@link OrsusMemoryEngineService} mounted on `ctx.memoryEngine`.
 * Exposes bitemporal inspection, conflict & procedural skill review queues, MemR3 evidence gaps,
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
    options?: { readonly validAt?: string | undefined; readonly recordedAt?: string | undefined; readonly scope?: MemoryScope | undefined },
  ): Promise<EngineBitemporalHistoryResult> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, options?.scope === undefined ? undefined : [options.scope])
    const principal = this.principalFor(resident, namespaces)
    let hist = await pipeline.storage.getMemoryHistory(this.tenantId, namespaces, factId, options?.validAt)
    if (hist === null) {
      const targetNs = splitTargetNamespaces(namespaces, defaultScopeForResident(resident))
      hist = await pipeline.getMemoryHistory(principal, targetNs.primary, factId, options?.validAt)
    }
    const versions = hist.versions
      .filter((v): v is FactVersionRecord => 'fact_id' in v)
      .filter(v => options?.recordedAt === undefined || Date.parse(v.recorded_from) <= Date.parse(options.recordedAt))
      .map(mapFactToBitemporalVersion)
    const sourceObservations: EngineSourceObservation[] = hist.source_observations.map(obs => ({
      observationId: obs.observation_id,
      sessionId: obs.session_id,
      speakerRole: obs.speaker_role,
      content: obs.content ?? '',
      eventTime: obs.event_time,
      receivedAt: obs.received_at,
    }))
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
    const namespaces = this.resolveNamespaces(resident, options.scopes)
    const recordedAt = options.recordedAt ?? new Date().toISOString()
    const rows = await pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: { relation: 'at', at_utc: options.validAt },
      recorded_time_cutoff: recordedAt,
      include_superseded: false,
      limit: options.limit ?? DEFAULT_FACTS_AS_OF_LIMIT,
    })
    const queryLower = options.query?.trim().toLowerCase()
    const filtered = queryLower !== undefined && queryLower.length > 0
      ? rows.filter(r => `${r.subject_id} ${r.predicate} ${r.statement}`.toLowerCase().includes(queryLower))
      : rows
    return {
      validAt: options.validAt,
      recordedAt,
      facts: filtered.map(mapFactToBitemporalVersion),
    }
  }

  /** @inheritdoc */
  async listConflicts(resident: ResidentId, scopes?: readonly MemoryScope[]): Promise<readonly EngineConflictItem[]> {
    const pipeline = this.controller.getPipeline()
    const namespaces = this.resolveNamespaces(resident, scopes)
    const rows = await pipeline.storage.listFacts({
      tenant_id: this.tenantId,
      namespaces,
      valid_time: { relation: 'any' },
      recorded_time_cutoff: new Date().toISOString(),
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

    const items: EngineConflictItem[] = []
    for (const [slotKey, group] of bySlot.entries()) {
      const disputed = group.filter(f => f.epistemic_status === 'disputed')
      const activeSupported = group.filter(f => f.epistemic_status === 'supported' && f.valid_to === null)
      if (disputed.length === 0 && activeSupported.length < 2) continue

      const primary = disputed[0] ?? activeSupported[0]
      if (primary === undefined) continue
      const counterpart = activeSupported.find(f => f.fact_id !== primary.fact_id) ?? group.find(f => f.fact_id !== primary.fact_id)
      const citations: EngineSourceCitation[] = primary.source_refs.map((ref, idx) => ({
        ref: `O:${ref.observation_id}#${String(idx + 1)}`,
        observationId: ref.observation_id,
        excerpt: primary.statement,
        ...(ref.original_source_id === undefined ? {} : { sourceId: ref.original_source_id }),
        recordedAt: primary.recorded_from,
      }))
      items.push({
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
        sourceCitations: citations,
        createdAt: primary.recorded_from,
      })
    }
    return items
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
      speaker_id: String(resident),
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: statement,
    })
    const res = await pipeline.correctMemory(principal, {
      namespace: target.namespace,
      target_fact_id: target.fact_id,
      expected_revision: target.revision,
      corrected_statement: statement,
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
    const tokenBudget = request.tokenBudget ?? pipeline.config.recall.max_context_tokens

    const searchRes = await pipeline.search(principal, {
      namespace: targetNs.primary,
      additional_namespaces: targetNs.additional,
      query: request.query,
      ...(request.validAt === undefined ? {} : { valid_time: { relation: 'at', at_utc: request.validAt } }),
      ...(request.recordedAt === undefined ? {} : { recorded_time_cutoff: request.recordedAt }),
      budget: { memory_tokens: tokenBudget },
      graph_expansion: this.controller.getExperimentalFlags().graphPprEnabled,
    })

    const pack = await pipeline.buildContext(principal, {
      namespace: targetNs.primary,
      retrieval: searchRes,
      budget: {
        c_ctx: tokenBudget + 2048,
        b_sys: 512,
        b_user: 256,
        b_tools: 256,
        b_recent: 256,
        b_out: 512,
        b_margin: 256,
      },
    })

    const mapCandidateObjectKind = (
      kind: (typeof searchRes.candidates)[number]['object_kind'],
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

    const mapCandidate = (c: (typeof searchRes.candidates)[number], isCounter: boolean): EngineEvidenceCandidate => ({
      memoryVersionId: c.memory_version_id,
      objectId: c.object_id,
      objectKind: mapCandidateObjectKind(c.object_kind),
      text: c.text,
      scope: namespaceToOrsusScope(c.namespace),
      epistemicStatus: mapEpistemicStatus(c.epistemic_status),
      validFrom: c.valid_from,
      validTo: c.valid_to,
      recordedFrom: c.recorded_from,
      score: c.final_rank_score,
      ...(isCounter ? { isCounterEvidence: true } : {}),
      sourceCitations: c.source_refs.map((ref, idx) => ({
        ref: `O:${ref.observation_id}#${String(idx + 1)}`,
        observationId: ref.observation_id,
        excerpt: c.text,
        ...(ref.original_source_id === undefined ? {} : { sourceId: ref.original_source_id }),
        recordedAt: c.recorded_from,
      })),
    })

    const chronologicalChains: EngineChronologicalChain[] = (searchRes.chronological_chains ?? []).map(ch => ({
      subjectId: ch.subject_id,
      predicate: ch.predicate,
      entries: [
        {
          factId: ch.fact_id,
          revision: 1,
          statement: ch.latest_statement,
          subjectId: ch.subject_id,
          predicate: ch.predicate,
          scope: namespaceToOrsusScope(targetNs.primary),
          epistemicKind: 'observed_fact',
          epistemicStatus: 'supported',
          retentionStatus: 'active',
          validFrom: ch.latest_valid_from,
          validTo: null,
          recordedFrom: ch.latest_valid_from,
          recordedTo: null,
          supersedesFactId: ch.superseded_entries[0]?.fact_id ?? null,
          mandatoryConstraint: false,
          sourceCitations: [],
        },
        ...ch.superseded_entries.map(prev => ({
          factId: prev.fact_id,
          revision: prev.revision,
          statement: prev.statement,
          subjectId: ch.subject_id,
          predicate: ch.predicate,
          scope: namespaceToOrsusScope(targetNs.primary),
          epistemicKind: 'reported_fact',
          epistemicStatus: mapEpistemicStatus(prev.epistemic_status),
          retentionStatus: 'active' as const,
          validFrom: prev.valid_from,
          validTo: prev.valid_to,
          recordedFrom: prev.valid_from,
          recordedTo: null,
          supersedesFactId: null,
          mandatoryConstraint: false,
          sourceCitations: [],
        })),
      ],
    }))

    const pprPaths = searchRes.candidates
      .filter(c => c.graph_path !== undefined && c.graph_path.length > 1)
      .map(c => ({
        entities: c.graph_path ?? [],
        hops: Math.max(1, (c.graph_path?.length ?? 1) - 1),
        score: c.final_rank_score,
      }))

    return {
      query: request.query,
      candidates: searchRes.candidates.map(c => mapCandidate(c, false)),
      counterEvidence: searchRes.counter_evidence.map(c => mapCandidate(c, true)),
      unresolvedGaps: [...new Set([...searchRes.evidence_state.unresolved_gaps, ...pack.unresolved])],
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
      purgedEdgesCount: receipt.closure.relation_edge_ids.length,
      purgedObservationsCount: receipt.closure.observation_ids.length,
      revalidatedFactIds: receipt.closure.fact_ids_to_revalidate,
      purgedProjections: ['bm25_index', 'vector_index', 'relation_edges', 'model_cache'],
      backupRetentionNotice: receipt.backup_retention_notice,
      completedAt: receipt.completed_at,
    }
  }

  /** @inheritdoc */
  async runDoctor(): Promise<EngineDoctorReport> {
    const pipeline = this.controller.getPipeline()
    const manager = this.controller.getLocalModelManager()
    const [health, localDoctor] = await Promise.all([
      pipeline.checkHealth(),
      manager !== undefined ? manager.runLocalDoctor().catch(() => null) : Promise.resolve(null),
    ])
    const remediationAction: EngineDoctorRemediationAction = !health.components.indexes.ready
      ? 'reindex_storage'
      : (localDoctor?.remediationAction ?? 'none')
    return {
      status: health.status,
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
      remediationAction,
    }
  }

  private async buildTokenUsageStats(): Promise<EngineTokenUsageStats> {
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
    const primaryAsset = st.assets.find(a => a.role === 'embedding' && !a.optional) ?? st.assets[0]
    const totalMb = primaryAsset !== undefined ? Math.round(primaryAsset.bytes / (1024 * 1024)) : 378
    const diskMb = Math.round(st.installedDiskBytes / (1024 * 1024))
    const isTier1Active = st.resolvedHardwareTier !== 'tier0_zero_download'
    const ramMb = isTier1Active && st.runtimeState === 'running'
      ? (primaryAsset?.estimatedRamMb ?? 550)
      : 0
    const hostRamGb = Math.round((st.recommendation.hostTotalRamMb / 1024) * 10) / 10

    const state: EngineLocalModelStatus['state'] = this.downloadState === 'downloading'
      ? 'downloading'
      : this.downloadState === 'error'
        ? 'error'
        : st.runtimeState === 'starting'
          ? 'loading'
          : isTier1Active && st.runtimeState === 'running'
            ? 'ready'
            : !isTier1Active
              ? 'ready'
              : primaryAsset?.installed === true
                ? 'ready'
                : 'not_downloaded'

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
      ...(primaryAsset === undefined ? {} : { packId: primaryAsset.id, packName: primaryAsset.name }),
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
      rerankerActive: st.rerankerEndpointUrl !== null && st.runtimeState === 'running',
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
      tokenUsage,
      ...(migration === undefined ? {} : { migration }),
      llm,
      localModel,
      doctor,
      experimental: this.controller.getExperimentalFlags(),
    }
  }

  /**
   * List active consolidated v3 Mental Models (`scope_profile`, `entity:*`, `topic:*`) for Memory Studio UI.
   * @param resident - owning resident or scope anchor.
   * @param options - optional authorized scopes, model kind filter, and limit.
   * @returns active consolidated Mental Model items.
   */
  async listMentalModels(
    resident: ResidentId,
    options?: {
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly kind?: 'profile' | 'entity' | 'topic' | undefined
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
    }))
  }

  /**
   * Trigger v3 `Reflect` consolidation to synthesize or refresh `scope_profile` and recurring `entity:*`
   * Mental Models for one scope (requires configured Orsus LLM; emits `LLM_NOT_CONFIGURED` otherwise).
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
      })),
      ...(res.skipped_reason === undefined ? {} : { skippedReason: res.skipped_reason }),
    }
  }

  /**
   * Flush pending session observations into coherent v3 MemCells and run batched LLM Retain.
   * @param resident - owning resident or scope anchor.
   * @param sessionId - session identifier to flush.
   * @param scope - optional scope override.
   * @returns flush receipt summarizing committed MemCells and reconciled facts.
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
    return {
      scope: resolvedScope,
      sessionId,
      memcellsCount: res.memcells.length,
      addedFactsCount: res.added_facts.length,
      updatedFactsCount: res.updated_facts.length,
      extendedFactsCount: res.extended_facts.length,
      invalidatedFactsCount: res.invalidated_fact_ids.length,
    }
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
      const health = await engine.healthReady()
      return {
        ok: health.ready,
        latencyMs: Math.max(0, Date.now() - t0),
        detail: health.ready
          ? `Connected to ${health.serverVersion} (pgvector + pg_search + btree_gist ready)`
          : `Missing requirements: ${health.missingRequirements.join(', ')}`,
      }
    } catch (err: unknown) {
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - t0),
        detail: err instanceof Error ? err.message : 'PostgreSQL connection probe failed',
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
          this.lastDownloadProgress = progress
        },
      })
      await manager.setActiveTier(targetTier)
      try {
        await manager.startRuntime({ tier: targetTier, signal: abort.signal })
      } catch (_runtimeErr: unknown) {
        // Model files are verified on disk; if llama-server start fails, surface clear status without crashing.
      }
      this.downloadState = 'idle'
    } catch (err: unknown) {
      this.downloadState = abort.signal.aborted ? 'idle' : 'error'
      this.downloadError = err instanceof Error ? err.message : String(err)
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
    if (this.controller.getStorageMode() !== 'embedded') {
      return {
        ok: false,
        backupPath: '',
        bytes: 0,
        tombstonesCount: 0,
        createdAt,
        detail: 'Local SQLite backup is only available in embedded storage mode; use pg_dump for PostgreSQL.',
      }
    }
    const embeddedPath = this.controller.getEmbeddedPath()
    if (embeddedPath === undefined || !existsSync(embeddedPath)) {
      return {
        ok: false,
        backupPath: '',
        bytes: 0,
        tombstonesCount: 0,
        createdAt,
        detail: 'Embedded SQLite database file does not exist yet.',
      }
    }

    const stamp = createdAt.replaceAll(':', '-').replaceAll('.', '-')
    const targetPath = options?.targetPath !== undefined && options.targetPath.trim().length > 0
      ? resolve(options.targetPath)
      : join(dirname(embeddedPath), 'backups', `agent-memory-backup-${stamp}.sqlite`)
    await mkdir(dirname(targetPath), { recursive: true })

    interface CapturedTombstone {
      readonly tenant_id: string
      readonly tombstone_id: string
      readonly namespace: string
      readonly target_type: string
      readonly target_id: string
      readonly deletion_epoch: number
      readonly authorized_request_id: string
      readonly deleted_at: string
    }
    let tombstones: CapturedTombstone[] = []
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(embeddedPath)
      const escapedTarget = targetPath.replaceAll("'", "''")
      db.exec(`VACUUM INTO '${escapedTarget}'`)
      const hasTombstones = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tombstones'").get()
      if (hasTombstones !== undefined) {
        const rows = db
          .prepare(
            'SELECT tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at FROM tombstones',
          )
          .all()
        tombstones = rows
          .filter(isPlainObject)
          .filter(
            r =>
              typeof r['tenant_id'] === 'string'
              && typeof r['tombstone_id'] === 'string'
              && typeof r['namespace'] === 'string'
              && typeof r['target_type'] === 'string'
              && typeof r['target_id'] === 'string'
              && typeof r['deletion_epoch'] === 'number'
              && typeof r['authorized_request_id'] === 'string'
              && typeof r['deleted_at'] === 'string',
          )
          .map(r => ({
            tenant_id: String(r['tenant_id']),
            tombstone_id: String(r['tombstone_id']),
            namespace: String(r['namespace']),
            target_type: String(r['target_type']),
            target_id: String(r['target_id']),
            deletion_epoch: Number(r['deletion_epoch']),
            authorized_request_id: String(r['authorized_request_id']),
            deleted_at: String(r['deleted_at']),
          }))
      }
    } catch {
      await copyFile(embeddedPath, targetPath)
    } finally {
      db?.close()
    }

    const tombstoneManifestPath = `${targetPath}.tombstones.json`
    await writeFile(tombstoneManifestPath, `${JSON.stringify({ createdAt, tombstones }, null, 2)}\n`, 'utf8')
    const fileStats = await stat(targetPath)

    return {
      ok: true,
      backupPath: targetPath,
      bytes: fileStats.size,
      tombstonesCount: tombstones.length,
      createdAt,
      detail: `Created consistent SQLite backup (${fileStats.size} bytes, ${tombstones.length} tombstones captured).`,
    }
  }

  /** @inheritdoc */
  async restoreBackup(
    options: { readonly backupPath: string; readonly replayTombstones?: boolean | undefined },
  ): Promise<EngineRestoreResult> {
    const restoredAt = new Date().toISOString()
    const resolvedBackup = resolve(options.backupPath)
    if (this.controller.getStorageMode() !== 'embedded') {
      return {
        ok: false,
        restoredFromPath: resolvedBackup,
        factsPurgedByTombstones: 0,
        readBarrierLifted: false,
        restoredAt,
        detail: 'Local SQLite restore is only available in embedded storage mode.',
      }
    }
    const embeddedPath = this.controller.getEmbeddedPath()
    if (embeddedPath === undefined || !existsSync(resolvedBackup)) {
      return {
        ok: false,
        restoredFromPath: resolvedBackup,
        factsPurgedByTombstones: 0,
        readBarrierLifted: false,
        restoredAt,
        detail: `Backup file not found: ${resolvedBackup}`,
      }
    }

    // Collect durable tombstones from BOTH active store AND companion manifest BEFORE replacing file (non-resurrection!)
    interface CapturedTombstone {
      readonly tenant_id: string
      readonly tombstone_id: string
      readonly namespace: string
      readonly target_type: string
      readonly target_id: string
      readonly deletion_epoch: number
      readonly authorized_request_id: string
      readonly deleted_at: string
    }
    const tombstones = new Map<string, CapturedTombstone>()
    const addTombstoneIfValid = (row: unknown): void => {
      if (
        isPlainObject(row)
        && typeof row['tenant_id'] === 'string'
        && typeof row['tombstone_id'] === 'string'
        && typeof row['namespace'] === 'string'
        && typeof row['target_type'] === 'string'
        && typeof row['target_id'] === 'string'
        && typeof row['deletion_epoch'] === 'number'
        && typeof row['authorized_request_id'] === 'string'
        && typeof row['deleted_at'] === 'string'
      ) {
        tombstones.set(`${row['tenant_id']}|${row['tombstone_id']}`, {
          tenant_id: row['tenant_id'],
          tombstone_id: row['tombstone_id'],
          namespace: row['namespace'],
          target_type: row['target_type'],
          target_id: row['target_id'],
          deletion_epoch: row['deletion_epoch'],
          authorized_request_id: row['authorized_request_id'],
          deleted_at: row['deleted_at'],
        })
      }
    }

    if (options.replayTombstones !== false) {
      if (existsSync(embeddedPath)) {
        let activeDb: DatabaseSync | undefined
        try {
          activeDb = new DatabaseSync(embeddedPath, { readOnly: true })
          const hasTable = activeDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tombstones'").get()
          if (hasTable !== undefined) {
            const rows = activeDb
              .prepare(
                'SELECT tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at FROM tombstones',
              )
              .all()
            for (const row of rows) addTombstoneIfValid(row)
          }
        } catch {
          // Best-effort read of pre-restore tombstones.
        } finally {
          activeDb?.close()
        }
      }
      const companionManifest = `${resolvedBackup}.tombstones.json`
      if (existsSync(companionManifest)) {
        try {
          const parsed: unknown = JSON.parse(await readFile(companionManifest, 'utf8'))
          if (isPlainObject(parsed) && Array.isArray(parsed['tombstones'])) {
            for (const entry of parsed['tombstones']) addTombstoneIfValid(entry)
          }
        } catch {
          // Ignore unreadable optional companion tombstone manifest.
        }
      }
    }

    await copyFile(resolvedBackup, embeddedPath)

    let purgedCount = 0
    if (options.replayTombstones !== false && tombstones.size > 0) {
      let restoredDb: DatabaseSync | undefined
      try {
        restoredDb = new DatabaseSync(embeddedPath)
        const tablesToPurge: readonly { readonly table: string; readonly col: string }[] = [
          { table: 'fact_versions', col: 'fact_id' },
          { table: 'episodes', col: 'episode_id' },
          { table: 'observations', col: 'observation_id' },
          { table: 'raw_passages', col: 'passage_id' },
          { table: 'memcells', col: 'memcell_id' },
          { table: 'mental_models', col: 'model_id' },
          { table: 'trajectories', col: 'trajectory_id' },
        ]
        for (const t of tombstones.values()) {
          const rawId = t.target_id.includes(':') ? (t.target_id.split(':')[1] ?? t.target_id) : t.target_id
          for (const spec of tablesToPurge) {
            const existsRow = restoredDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(spec.table)
            if (existsRow === undefined) continue
            const info = restoredDb
              .prepare(`DELETE FROM ${spec.table} WHERE tenant_id = ? AND ${spec.col} = ?`)
              .run(t.tenant_id, rawId)
            if (spec.table === 'fact_versions') purgedCount += Number(info.changes)
          }
          const hasTombstones = restoredDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tombstones'").get()
          if (hasTombstones !== undefined) {
            restoredDb
              .prepare(
                'INSERT OR IGNORE INTO tombstones (tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
              )
              .run(
                t.tenant_id,
                t.tombstone_id,
                t.namespace,
                t.target_type,
                t.target_id,
                t.deletion_epoch,
                t.authorized_request_id,
                t.deleted_at,
              )
          }
        }
        // Rebuild FTS indexes after tombstone replay so lexical search never returns purged entries.
        for (const ftsTable of ['facts_fts', 'episodes_fts', 'raw_passages_fts']) {
          const existsRow = restoredDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(ftsTable)
          if (existsRow !== undefined) {
            restoredDb.exec(`INSERT INTO ${ftsTable}(${ftsTable}) VALUES('rebuild')`)
          }
        }
      } finally {
        restoredDb?.close()
      }
    }

    await this.controller.reopenEmbeddedStorage?.()

    return {
      ok: true,
      restoredFromPath: resolvedBackup,
      factsPurgedByTombstones: purgedCount,
      readBarrierLifted: true,
      restoredAt,
      detail: `Restored backup with ${tombstones.size} tombstones replayed (${purgedCount} fact rows prevented from resurrecting).`,
    }
  }
}

/**
 * Cordis function plugin mounting {@link MemoryPipelineServiceAdapter} onto `ctx.memory` and
 * {@link OrsusMemoryEngineServiceImpl} onto `ctx.memoryEngine` with strict reverse-order teardown
 * (admission gate -> service withdrawal -> resource cleanup).
 * @param ctx - Cordis plugin context.
 * @param config - pre-constructed pipeline instance and optional resource teardown callback.
 */
export function applyMemoryPipelineBridge(ctx: Context, config: MemoryPipelineCordisBridgeConfig): void {
  ctx.effect(function* () {
    // 1. Register underlying resource teardown first so it runs LAST during reverse disposal.
    yield ctx.effect(() => async () => {
      await config.onDispose?.()
    })

    const activePipeline = config.pipeline
    let currentExperimental: EngineExperimentalFlags = {
      fsrsAffectRanking: false,
      graphPprEnabled: true,
      bitemporalViewEnabled: true,
    }
    let roleOverrides: EngineLlmRoleOverrides = {}

    // 2. Mount `MemoryPipelineServiceAdapter` (extends Cordis `Service` -> registers `ctx.memory`).
    const memoryService = new MemoryPipelineServiceAdapter(ctx, config)
    const engineService = new OrsusMemoryEngineServiceImpl(ctx, config.tenantId ?? DEFAULT_BRIDGE_TENANT_ID, {
      getPipeline: () => activePipeline,
      getStorageMode: () => config.storageMode ?? 'embedded',
      getEmbeddedPath: () => config.embeddedPath,
      getPostgresHostDisplay: () => config.postgresHostDisplay,
      getMigrationStatus: () => config.migration,
      getRoleOverrides: () => roleOverrides,
      getExperimentalFlags: () => currentExperimental,
      getLocalModelManager: () => config.localModelManager,
      applySettingsPatch: async (patch) => {
        if (patch.llmRoleOverrides !== undefined) {
          roleOverrides = { ...roleOverrides, ...patch.llmRoleOverrides }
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

    // 3. Expose `ctx.memoryEngine` and `ctx.memoryExtractionEvidence` as scoped Cordis services.
    const disposeEngine = provideScopedService(ctx, 'memoryEngine', engineService)
    if (disposeEngine !== undefined) yield disposeEngine
    const disposeEvidence = provideScopedService(ctx, 'memoryExtractionEvidence', {
      verifyCommittedExtraction: (expected: Parameters<MemoryExtractionEvidence['verifyCommittedExtraction']>[0]) =>
        memoryService.verifyCommittedExtraction(expected),
    })
    if (disposeEvidence !== undefined) yield disposeEvidence

    // 4. Stop admitting new requests first during disposal, before service withdrawal and backend close.
    yield ctx.effect(() => () => {
      memoryService.stopAdmission()
    })
  })
}

function openEmbeddedStorageSync(
  embeddedPath: string,
  legacySqlitePath: string | undefined,
  tenantId: string,
): {
  readonly storage: MemoryStoragePort
  readonly migrationPromise: Promise<EngineMigrationStatus | undefined>
  readonly close: () => Promise<void>
} {
  const storage = createEmbeddedMemoryStorage({ dbPath: embeddedPath })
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
  const orsusHome = defaultOrsusMemoryHome()
  let storageMode: OrsusMemoryStorageMode = rawConfig.storageMode ?? 'embedded'
  const embeddedPath = rawConfig.path ?? join(orsusHome, 'memory', 'agent-memory.sqlite')
  const legacySqlitePath = rawConfig.legacySqlitePath ?? join(orsusHome, 'memory.sqlite')
  let postgresUrl = rawConfig.postgresUrl
  const tenantId = rawConfig.tenantId ?? DEFAULT_BRIDGE_TENANT_ID
  const untrustedWeight = rawConfig.untrustedRecallWeight ?? DEFAULT_UNTRUSTED_RECALL_WEIGHT
  let roleOverrides: EngineLlmRoleOverrides = rawConfig.llmRoleOverrides ?? {}
  let experimental: EngineExperimentalFlags = {
    fsrsAffectRanking: false,
    graphPprEnabled: rawConfig.experimental?.graphPprEnabled ?? true,
    bitemporalViewEnabled: rawConfig.experimental?.bitemporalViewEnabled ?? true,
  }

  const localModelManager = new OrsusLocalModelManager({
    storageDir: rawConfig.localModelDir ?? join(orsusHome, 'models', 'memory'),
  })
  const localRetrieval = createLocalModelManagerRetrievalPort(localModelManager)
  const models = createOrsusCtxLlmAdapter({
    ctx,
    getRoleOverrides: () => roleOverrides,
    localRetrieval,
  })
  const math = createMemoryMathAdapter()

  const buildPipelineFor = (storage: MemoryStoragePort): MemoryPipeline =>
    new MemoryPipeline({
      storage,
      models,
      math,
    })

  ctx.effect(function* () {
    let activeStorage: MemoryStoragePort
    let activeClose: () => Promise<void> = async () => {}
    let migrationStatus: EngineMigrationStatus | undefined
    let initPromise: Promise<void> = Promise.resolve()

    if (rawConfig.storageFactory === undefined && storageMode === 'embedded') {
      const opened = openEmbeddedStorageSync(embeddedPath, legacySqlitePath, tenantId)
      activeStorage = opened.storage
      activeClose = opened.close
      initPromise = opened.migrationPromise.then((mig) => {
        migrationStatus = mig
      })
    } else {
      activeStorage = new InMemoryStorageAdapter()
    }
    let activePipeline = buildPipelineFor(activeStorage)

    const openStorageAsync = async (
      nextMode: OrsusMemoryStorageMode,
      nextPgUrl: string | undefined,
    ): Promise<{
      readonly storage: MemoryStoragePort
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
      if (nextMode === 'postgres' && nextPgUrl !== undefined && nextPgUrl.trim().length > 0) {
        const pgEngine = createPgMemoryEngine(parsePgConnectionConfig(nextPgUrl))
        await pgEngine.migrate()
        return {
          storage: new PgStorageAdapter(pgEngine),
          close: () => pgEngine.close(),
        }
      }
      const opened = openEmbeddedStorageSync(embeddedPath, legacySqlitePath, tenantId)
      const migration = await opened.migrationPromise
      return { storage: opened.storage, migration, close: opened.close }
    }

    // 1. Register teardown first so storage + local model runtime close LAST during reverse disposal.
    yield ctx.effect(() => async () => {
      await initPromise.catch(() => {
        // Wait for any in-flight initialization before closing handles.
      })
      await localModelManager.dispose().catch(() => {
        // Best-effort runtime shutdown.
      })
      await activeClose().catch(() => {
        // Best-effort storage shutdown.
      })
    })

    // 2. Mount `ctx.memory` and `ctx.memoryEngine`.
    const memoryService = new MemoryPipelineServiceAdapter(ctx, {
      pipeline: activePipeline,
      tenantId,
      untrustedWeight,
      storageMode,
      embeddedPath,
      postgresHostDisplay: sanitizePostgresDisplay(postgresUrl),
      localModelManager,
    })

    const engineService = new OrsusMemoryEngineServiceImpl(ctx, tenantId, {
      getPipeline: () => activePipeline,
      getStorageMode: () => storageMode,
      getEmbeddedPath: () => embeddedPath,
      getPostgresHostDisplay: () => sanitizePostgresDisplay(postgresUrl),
      getMigrationStatus: () => migrationStatus,
      getRoleOverrides: () => roleOverrides,
      getExperimentalFlags: () => experimental,
      getLocalModelManager: () => localModelManager,
      reopenEmbeddedStorage: async () => {
        if (storageMode !== 'embedded') return
        const prevClose = activeClose
        await prevClose().catch(() => {
          // Best-effort close before reopening restored embedded DB.
        })
        const opened = openEmbeddedStorageSync(embeddedPath, undefined, tenantId)
        activeStorage = opened.storage
        activeClose = opened.close
        activePipeline = buildPipelineFor(activeStorage)
        memoryService.setPipeline(activePipeline)
      },
      applySettingsPatch: async (patch) => {
        await initPromise.catch(() => {
          // Ensure initial open finishes before applying settings patch.
        })
        if (patch.llmRoleOverrides !== undefined) {
          roleOverrides = { ...roleOverrides, ...patch.llmRoleOverrides }
        }
        if (patch.experimental !== undefined) {
          experimental = {
            fsrsAffectRanking: false,
            graphPprEnabled: patch.experimental.graphPprEnabled ?? experimental.graphPprEnabled,
            bitemporalViewEnabled: patch.experimental.bitemporalViewEnabled ?? experimental.bitemporalViewEnabled,
          }
        }
        const nextMode = patch.storageMode ?? storageMode
        const nextPgUrl = patch.postgresUrl ?? postgresUrl
        if (nextMode !== storageMode || (nextMode === 'postgres' && nextPgUrl !== postgresUrl)) {
          const opened = await openStorageAsync(nextMode, nextPgUrl)
          const prevClose = activeClose
          activeStorage = opened.storage
          activeClose = opened.close
          migrationStatus = opened.migration ?? migrationStatus
          storageMode = nextMode
          postgresUrl = nextPgUrl
          await prevClose().catch(() => {
            // Best-effort close of previous storage backend.
          })
        }
        activePipeline = buildPipelineFor(activeStorage)
        memoryService.setPipeline(activePipeline)
      },
    })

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
        activeStorage = opened.storage
        activeClose = opened.close
        migrationStatus = opened.migration
        activePipeline = buildPipelineFor(activeStorage)
        memoryService.setPipeline(activePipeline)
      }).catch(() => {
        // Preserve in-memory fallback cleanly if postgres or custom storage is unreachable on boot.
      })
    }

    // 4. Stop admitting new requests first during disposal.
    yield ctx.effect(() => () => {
      memoryService.stopAdmission()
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
