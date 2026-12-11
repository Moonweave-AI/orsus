/**
 * Real PostgreSQL + pgvector + ParadeDB BM25 adapter binding {@link MemoryStoragePort}
 * directly to `@moonweaveai/orsus-experimental-memory-pg` (`PgMemoryEngine`).
 * Runs over pure-JS `pg` with RLS transaction-local tenant binding across all 6 OS×Arch targets.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/pg-storage
 */

import { randomUUID } from 'node:crypto'
import {
  ConflictError,
  type ConsolidationFactAction,
  DeletionEpochConflictError,
  type PgMemCellRow,
  type PgMemoryEngine,
  type PgMentalModelRow,
  type PgRawPassageRow,
  type PgTrajectoryRow,
  type TenantContext,
  ValidationError,
} from '@moonweaveai/orsus-experimental-memory-pg'
import { MemoryPipelineError } from '../errors.ts'
import type {
  AtomicConsolidationCommitInput,
  AtomicIngestCommitInput,
  AtomicIngestCommitResult,
  CommitMemCellResult,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  FetchPassageWindowInput,
  InvalidateGraphEdgesInput,
  Layer0AndTrajectoryStoragePort,
  ListMentalModelsInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellSearchHit,
  MemoryStoragePort,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelSearchHit,
  PassageBm25SearchInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  StorageSearchHit,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  UpsertPassageEmbeddingsInput,
  V3MemCellAndMentalModelStoragePort,
} from '../ports.ts'
import type {
  DeletionClosure,
  EpisodeChunk,
  EpisodeRecord,
  EpisodeSpan,
  EpistemicSpeakerRole,
  ExposureReceipt,
  FactVersionRecord,
  FeedbackEvent,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  MemCellRecord,
  MemoryJobRecord,
  MemoryUtilityRecord,
  MentalModelRecord,
  ModelRunRecord,
  ObservationRecord,
  ProceduralMemoryRecord,
  QualifiedNamespace,
  RawPassageRecord,
  ResolvedTimeAnchor,
  RetrievalCandidate,
  ReviewHistoryEntry,
  SourceRef,
  TrajectoryRecord,
  ValidTimeFilter,
  WatermarkSnapshot,
  WorkingState,
  WritePolicyRecord,
} from '../types.ts'
import { isFactBitemporallyVisible, sha256Hex } from '../utils.ts'

function parseQualifiedNamespace(value: string): QualifiedNamespace {
  const colonIdx = value.indexOf(':')
  if (colonIdx <= 0) {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `Invalid qualified namespace "${value}"` })
  }
  const prefix = value.slice(0, colonIdx)
  const rest = value.slice(colonIdx + 1)
  if (
    (prefix === 'user'
      || prefix === 'project'
      || prefix === 'session'
      || prefix === 'team'
      || prefix === 'agent_private'
      || prefix === 'environment')
    && rest.length > 0
  ) {
    return `${prefix}:${rest}`
  }
  throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `Unsupported namespace prefix in "${value}"` })
}

function parseTimePrecision(value: string): FactVersionRecord['time_precision'] {
  switch (value) {
    case 'instant':
    case 'minute':
    case 'hour':
    case 'day':
    case 'month':
    case 'year':
    case 'interval':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}

function parseTimeBasis(value: string): FactVersionRecord['time_basis'] {
  switch (value) {
    case 'event_timestamp':
    case 'received_timestamp':
    case 'user_local_calendar_day':
    case 'relative_expression':
    case 'inferred_interval':
    case 'unknown':
      return value
    default:
      return 'unknown'
  }
}

function parseJobType(value: string): MemoryJobRecord['job_type'] {
  switch (value) {
    case 'segment':
    case 'encode':
    case 'consolidate':
    case 'fast_path_extract':
    case 'revalidate':
    case 'delete_closure':
    case 'maintenance_replay':
      return value
    default:
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `Unknown persisted job type "${value}"` })
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseWorkingConstraints(raw: readonly unknown[]): WorkingState['constraints'] {
  const out: WorkingState['constraints'][number][] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (
      typeof item['constraint_id'] === 'string'
      && typeof item['text'] === 'string'
      && typeof item['observation_id'] === 'string'
      && typeof item['expires_with_task'] === 'boolean'
    ) {
      const p = item['priority']
      const priority = p === 'current_instruction' || p === 'project_constraint' || p === 'user_long_term' || p === 'inferred'
        ? p
        : 'inferred'
      out.push({
        constraint_id: item['constraint_id'],
        text: item['text'],
        priority,
        observation_id: item['observation_id'],
        expires_with_task: item['expires_with_task'],
      })
    }
  }
  return out
}

function parseWorkingPendingActions(raw: readonly unknown[]): WorkingState['pending_actions'] {
  const out: WorkingState['pending_actions'][number][] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (
      typeof item['action_id'] === 'string'
      && typeof item['description'] === 'string'
      && typeof item['observation_id'] === 'string'
      && typeof item['created_at'] === 'string'
    ) {
      const st = item['status']
      const status = st === 'pending' || st === 'completed' || st === 'failed' ? st : 'pending'
      const toolExec = typeof item['tool_execution_id'] === 'string' ? item['tool_execution_id'] : undefined
      out.push({
        action_id: item['action_id'],
        ...(toolExec === undefined ? {} : { tool_execution_id: toolExec }),
        description: item['description'],
        status,
        observation_id: item['observation_id'],
        created_at: item['created_at'],
      })
    }
  }
  return out
}

function parseSummaryClaims(raw: readonly unknown[]): EpisodeRecord['summary_claims'] {
  const out: EpisodeRecord['summary_claims'][number][] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item['text'] !== 'string' || !Array.isArray(item['source_refs'])) continue
    const ek = item['epistemic_kind']
    const epistemic_kind =
      ek === 'reported_fact'
      || ek === 'observed_fact'
      || ek === 'inference'
      || ek === 'opinion'
      || ek === 'plan'
      || ek === 'prediction'
      || ek === 'declared_policy'
        ? ek
        : 'reported_fact'
    const refs: EpisodeRecord['summary_claims'][number]['source_refs'][number][] = []
    for (const ref of item['source_refs']) {
      if (!isRecord(ref) || typeof ref['observation_id'] !== 'string') continue
      refs.push({
        observation_id: ref['observation_id'],
        start: typeof ref['start'] === 'number' ? ref['start'] : 0,
        end: typeof ref['end'] === 'number' ? ref['end'] : 0,
        source_content_hash: typeof ref['source_content_hash'] === 'string' ? ref['source_content_hash'] : '',
      })
    }
    const ap = item['action_predicate']
    const action_predicate =
      ap === 'suggested' || ap === 'executed' || ap === 'succeeded' || ap === 'failed' || ap === 'user_confirmed'
        ? ap
        : undefined
    out.push({
      text: item['text'],
      epistemic_kind,
      ...(action_predicate === undefined ? {} : { action_predicate }),
      source_refs: refs,
    })
  }
  return out
}

function namespaceKindOf(ns: QualifiedNamespace): 'user' | 'project' | 'session' | 'team' | 'agent_private' | 'environment' {
  const prefix = ns.split(':')[0]
  if (
    prefix === 'user'
    || prefix === 'project'
    || prefix === 'session'
    || prefix === 'team'
    || prefix === 'agent_private'
    || prefix === 'environment'
  ) {
    return prefix
  }
  return 'project'
}

function mapPgError(error: unknown): never {
  if (error instanceof MemoryPipelineError) throw error
  if (error instanceof DeletionEpochConflictError) {
    throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: error.message, cause: error })
  }
  if (error instanceof ConflictError) {
    const code = error.message.toLowerCase().includes('content')
      ? 'IDEMPOTENCY_CONTENT_CONFLICT'
      : error.message.toLowerCase().includes('slot')
        ? 'SLOT_CONFLICT'
        : 'VERSION_CONFLICT'
    throw new MemoryPipelineError({ code, message: error.message, cause: error })
  }
  if (error instanceof ValidationError) {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: error.message, cause: error })
  }
  throw new MemoryPipelineError({
    code: 'DEPENDENCY_UNAVAILABLE',
    message: error instanceof Error ? error.message : String(error),
    cause: error,
  })
}

function toPgSourceKind(kind: ObservationRecord['source_kind']): 'direct_statement' | 'quote' | 'tool_result' | 'agent_output' | 'document' | 'imported_record' | 'external_event' {
  if (kind === 'external_doc') return 'document'
  if (kind === 'multimodal_transcript') return 'external_event'
  return kind
}

function toPgEpistemicKind(kind: FactVersionRecord['epistemic_kind']): 'reported_fact' | 'observed_fact' | 'inference' | 'opinion' | 'plan' | 'prediction' | 'decision' {
  return kind === 'declared_policy' ? 'decision' : kind
}

function mapPgFactRow(row: {
  readonly tenantId: string
  readonly namespace: string
  readonly factId: string
  readonly revision: number
  readonly slotKey: string
  readonly propositionKey: string
  readonly cardinality: 'single' | 'multiple'
  readonly subjectId: string
  readonly predicate: string
  readonly value: unknown
  readonly qualifiers: Readonly<Record<string, unknown>>
  readonly polarity: 'positive' | 'negative'
  readonly modality: string
  readonly category: string
  readonly epistemicKind: string
  readonly epistemicStatus: string
  readonly retentionStatus: 'active' | 'archived' | 'tombstoned' | 'purged'
  readonly statement: string
  readonly validFrom: Date
  readonly validTo: Date | null
  readonly timePrecision: string
  readonly timeBasis: string
  readonly recordedFrom: Date
  readonly recordedTo: Date | null
  readonly sourceRefs: readonly {
    readonly observationId: string
    readonly start?: number
    readonly end?: number
    readonly sourceContentHash?: string
  }[]
  readonly confidence: number | null
  readonly confidenceKind: string
  readonly judgeConfidence: number | null
  readonly supersedesFactId: string | null
  readonly relationToPrior: string | null
  readonly mandatoryConstraint: boolean
  readonly modelRunId: string | null
  readonly isLatest?: boolean
}): FactVersionRecord {
  const mappedEpistemicKind: FactVersionRecord['epistemic_kind'] =
    row.epistemicKind === 'decision'
      ? 'declared_policy'
      : row.epistemicKind === 'observed_fact'
        || row.epistemicKind === 'reported_fact'
        || row.epistemicKind === 'inference'
        || row.epistemicKind === 'opinion'
        || row.epistemicKind === 'plan'
        || row.epistemicKind === 'prediction'
        ? row.epistemicKind
        : 'reported_fact'

  const mappedStatus: FactVersionRecord['epistemic_status'] =
    row.epistemicStatus === 'supported'
    || row.epistemicStatus === 'disputed'
    || row.epistemicStatus === 'superseded'
    || row.epistemicStatus === 'invalidated'
      ? row.epistemicStatus
      : 'hypothesis'

  return {
    fact_id: row.factId,
    revision: row.revision,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    slot_key: row.slotKey,
    proposition_key: row.propositionKey,
    cardinality: row.cardinality,
    subject_id: row.subjectId,
    predicate: row.predicate,
    value: row.value,
    qualifiers: row.qualifiers,
    polarity: row.polarity,
    modality: row.modality,
    category: row.category,
    epistemic_kind: mappedEpistemicKind,
    epistemic_status: mappedStatus,
    retention_status: row.retentionStatus,
    statement: row.statement,
    valid_from: row.validFrom.toISOString(),
    valid_to: row.validTo?.toISOString() ?? null,
    time_precision: parseTimePrecision(row.timePrecision),
    time_basis: parseTimeBasis(row.timeBasis),
    recorded_from: row.recordedFrom.toISOString(),
    recorded_to: row.recordedTo?.toISOString() ?? null,
    source_refs: row.sourceRefs.map(r => ({
      observation_id: r.observationId,
      start: r.start ?? 0,
      end: r.end ?? 0,
      source_content_hash: r.sourceContentHash ?? '',
    })),
    independent_evidence_families: row.sourceRefs.map(r => r.observationId),
    fact_confidence: row.confidence,
    confidence_kind: row.confidenceKind === 'calibrated' ? 'calibrated' : 'not_calibrated',
    judge_confidence: row.judgeConfidence,
    supersedes_fact_id: row.supersedesFactId,
    ...(row.relationToPrior === 'supersedes' || row.relationToPrior === 'corrects'
      ? { change_type: row.relationToPrior }
      : {}),
    mandatory_constraint: row.mandatoryConstraint,
    model_run_id: row.modelRunId,
    ...(row.isLatest === undefined ? {} : { is_latest: row.isLatest }),
  }
}

function parseFsrsStateRecord(raw: Readonly<Record<string, unknown>>, fallbackVersion: number): FsrsMemoryState {
  return {
    algorithm: raw['algorithm'] === 'FSRS-7' ? 'FSRS-7' : 'FSRS-6',
    stability_days: typeof raw['stability_days'] === 'number' ? raw['stability_days'] : 1,
    difficulty: typeof raw['difficulty'] === 'number' ? raw['difficulty'] : 5,
    last_reviewed_at: typeof raw['last_reviewed_at'] === 'string' ? raw['last_reviewed_at'] : null,
    state_version: typeof raw['state_version'] === 'number' ? raw['state_version'] : fallbackVersion,
    parameter_hash: typeof raw['parameter_hash'] === 'string' ? raw['parameter_hash'] : '',
  }
}

function parseSpeakerRole(value: string): RawPassageRecord['speaker_role'] {
  switch (value) {
    case 'user':
    case 'assistant':
    case 'tool':
    case 'system':
    case 'external':
      return value
    default:
      return 'user'
  }
}

function parseSourceKind(value: string): RawPassageRecord['source_kind'] {
  switch (value) {
    case 'direct_statement':
    case 'quote':
    case 'tool_result':
    case 'agent_output':
    case 'external_doc':
    case 'imported_record':
    case 'multimodal_transcript':
      return value
    default:
      return 'direct_statement'
  }
}

function parseEpistemicRole(value: string): EpistemicSpeakerRole {
  switch (value) {
    case 'user_stated':
    case 'assistant_suggested':
    case 'tool_observed':
    case 'system_declared':
    case 'external_quoted':
      return value
    default:
      return 'user_stated'
  }
}

function parseResolvedTimeAnchors(raw: readonly unknown[]): readonly ResolvedTimeAnchor[] {
  const out: ResolvedTimeAnchor[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (typeof item['original_expression'] !== 'string' || typeof item['resolved_utc_iso'] !== 'string') continue
    const methodRaw = item['resolution_method']
    const resolution_method: ResolvedTimeAnchor['resolution_method'] =
      methodRaw === 'iso_literal'
      || methodRaw === 'library_parser'
      || methodRaw === 'llm_structured'
      || methodRaw === 'observation_clock'
        ? methodRaw
        : 'observation_clock'
    const startIso = typeof item['interval_start_utc_iso'] === 'string' ? item['interval_start_utc_iso'] : undefined
    const endIso = typeof item['interval_end_utc_iso'] === 'string' ? item['interval_end_utc_iso'] : undefined
    out.push({
      original_expression: item['original_expression'],
      resolved_utc_iso: item['resolved_utc_iso'],
      ...(startIso === undefined ? {} : { interval_start_utc_iso: startIso }),
      ...(endIso === undefined ? {} : { interval_end_utc_iso: endIso }),
      time_precision: parseTimePrecision(typeof item['time_precision'] === 'string' ? item['time_precision'] : 'unknown'),
      time_basis: parseTimeBasis(typeof item['time_basis'] === 'string' ? item['time_basis'] : 'unknown'),
      resolution_method,
    })
  }
  return out
}

function parseSourceRefs(raw: readonly unknown[]): readonly SourceRef[] {
  const out: SourceRef[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item['observation_id'] !== 'string') continue
    const passageId = typeof item['passage_id'] === 'string' ? item['passage_id'] : undefined
    out.push({
      observation_id: item['observation_id'],
      ...(passageId === undefined ? {} : { passage_id: passageId }),
      start: typeof item['start'] === 'number' ? item['start'] : 0,
      end: typeof item['end'] === 'number' ? item['end'] : 0,
      source_content_hash: typeof item['source_content_hash'] === 'string' ? item['source_content_hash'] : '',
    })
  }
  return out
}

function mapPgPassageRow(row: PgRawPassageRow): RawPassageRecord {
  return {
    passage_id: row.passageId,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    observation_id: row.observationId,
    session_id: row.sessionId,
    sequence: row.sequence,
    passage_ordinal: row.passageOrdinal,
    start_code_point: row.startCodePoint,
    end_code_point: row.endCodePoint,
    char_start: row.charStart,
    char_end: row.charEnd,
    speaker_id: row.speakerId,
    speaker_role: parseSpeakerRole(row.speakerRole),
    source_kind: parseSourceKind(row.sourceKind),
    epistemic_role: parseEpistemicRole(row.epistemicRole),
    event_time: row.eventTime?.toISOString() ?? null,
    recorded_at: row.recordedAt.toISOString(),
    resolved_time_anchors: parseResolvedTimeAnchors(row.resolvedTimeAnchors),
    text: row.text,
    indexed_text: row.indexedText,
    content_hash: row.contentHash,
    retention_status: row.retentionStatus,
    embedding_space_id: row.embeddingSpaceId,
    ...(row.embeddingModelFingerprint === null ? {} : { embedding_model_fingerprint: row.embeddingModelFingerprint }),
    created_at: row.createdAt.toISOString(),
  }
}

function mapPgTrajectoryRow(row: PgTrajectoryRow): TrajectoryRecord {
  return {
    trajectory_id: row.trajectoryId,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    observation_id: row.observationId,
    episode_id: row.episodeId,
    session_id: row.sessionId,
    sequence: row.sequence,
    environment_id: row.environmentId,
    domain: row.domain,
    goal: row.goal,
    state_before: row.stateBefore,
    action_taken: row.actionTaken,
    state_after: row.stateAfter,
    outcome: row.outcome,
    pitfall_or_constraint: row.pitfallOrConstraint,
    preconditions: row.preconditions,
    source_refs: parseSourceRefs(row.sourceRefs),
    content_hash: row.contentHash,
    retention_status: row.retentionStatus,
    event_time: row.eventTime?.toISOString() ?? null,
    recorded_at: row.recordedAt.toISOString(),
  }
}

function isPgPassageTimeVisible(
  passage: Pick<RawPassageRecord, 'event_time' | 'recorded_at'>,
  validTime: ValidTimeFilter,
  recordedCutoffIso: string,
): boolean {
  const effectiveValidFrom = passage.event_time ?? passage.recorded_at
  return isFactBitemporallyVisible(
    { valid_from: effectiveValidFrom, valid_to: null, recorded_from: passage.recorded_at, recorded_to: null },
    validTime,
    recordedCutoffIso,
  )
}

/**
 * PostgreSQL-backed implementation of {@link MemoryStoragePort} and {@link Layer0AndTrajectoryStoragePort}
 * wrapping {@link PgMemoryEngine}.
 * Persists every observation, Layer 0 passage, trajectory, span, episode, fact version, BM25 document,
 * space-isolated embedding, read linearization exposure, feedback event, utility record, FSRS review,
 * and deletion closure directly in PostgreSQL + pgvector + ParadeDB BM25.
 */
function mapPgMemCellRow(row: PgMemCellRow): MemCellRecord {
  return {
    memcell_id: row.memcellId,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    session_id: row.sessionId,
    seq_start: row.seqStart,
    seq_end: row.seqEnd,
    observation_ids: row.observationIds,
    source_event_ids: row.sourceEventIds,
    time_start: row.timeStart?.toISOString() ?? null,
    time_end: row.timeEnd?.toISOString() ?? null,
    text: row.text,
    content_hash: row.contentHash,
    retention_status: row.retentionStatus,
    embedding_space_id: row.embeddingSpaceId,
    ...(row.embeddingModelFingerprint === null ? {} : { embedding_model_fingerprint: row.embeddingModelFingerprint }),
    created_at: row.createdAt.toISOString(),
  }
}

function mapPgMentalModelRow(row: PgMentalModelRow): MentalModelRecord {
  return {
    model_id: row.modelId,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    model_key: row.modelKey,
    model_kind: row.modelKind,
    title: row.title,
    content: row.content,
    source_fact_ids: row.sourceFactIds,
    source_memcell_ids: row.sourceMemcellIds,
    source_observation_ids: row.sourceObservationIds,
    version: row.version,
    dirty: row.dirty,
    content_hash: row.contentHash,
    embedding_space_id: row.embeddingSpaceId,
    updated_at: row.updatedAt.toISOString(),
  }
}

function isMemCellVisibleInTime(
  cell: MemCellRecord,
  validFilter: ValidTimeFilter,
  recordedCutoffIso: string,
): boolean {
  const effectiveValidFrom = cell.time_start ?? cell.created_at
  return isFactBitemporallyVisible(
    { valid_from: effectiveValidFrom, valid_to: null, recorded_from: cell.created_at, recorded_to: null },
    validFilter,
    recordedCutoffIso,
  )
}

/**
 * Production PostgreSQL 17 + pgvector + ParadeDB BM25 storage adapter implementing
 * {@link MemoryStoragePort}, {@link Layer0AndTrajectoryStoragePort}, and
 * {@link V3MemCellAndMentalModelStoragePort}.
 */
export class PgStorageAdapter implements
  MemoryStoragePort,
  Layer0AndTrajectoryStoragePort,
  V3MemCellAndMentalModelStoragePort {
  readonly #engine: PgMemoryEngine
  readonly #provisionalBySession = new Map<string, EpisodeSpan | null>()
  readonly #finalizedSpansBySession = new Map<string, EpisodeSpan[]>()
  readonly #exposuresByKey = new Map<string, ExposureReceipt>()
  readonly #writePolicies = new Map<string, WritePolicyRecord>()
  readonly #procedures = new Map<string, ProceduralMemoryRecord>()

  /**
   * Create a PostgreSQL storage adapter over an initialized {@link PgMemoryEngine}.
   * @param engine - connected `PgMemoryEngine` instance.
   */
  constructor(engine: PgMemoryEngine) {
    this.#engine = engine
  }

  #ctx(tenantId: string, scopeSet?: readonly string[]): TenantContext {
    return scopeSet === undefined ? { tenantId } : { tenantId, scopeSet }
  }

  /** @inheritdoc */
  async getScopeState(tenantId: string, namespace: QualifiedNamespace): Promise<{
    readonly deletion_epoch: number
    readonly acl_version: number
    readonly read_barrier_until: string | null
  }> {
    try {
      const row = await this.#engine.scopes.ensureScope(this.#ctx(tenantId), {
        scopeId: namespace,
        namespaceKind: namespaceKindOf(namespace),
      })
      return {
        deletion_epoch: row.deletionEpoch,
        acl_version: row.aclVersion,
        read_barrier_until: row.readBarrierUntil?.toISOString() ?? null,
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async commitObservation(input: AtomicIngestCommitInput): Promise<AtomicIngestCommitResult> {
    try {
      const { observation } = input
      const ctx = this.#ctx(observation.tenant_id, [observation.namespace])
      await this.#engine.scopes.ensureScope(this.#ctx(observation.tenant_id), {
        scopeId: observation.namespace,
        namespaceKind: namespaceKindOf(observation.namespace),
      })
      const receipt = await this.#engine.observations.ingest(ctx, {
        observationId: observation.observation_id,
        namespace: observation.namespace,
        ownerId: observation.owner_id,
        sessionId: observation.session_id,
        sourceId: observation.source_id,
        sourceEventId: observation.source_event_id,
        eventTime: observation.event_time,
        rawEventTime: observation.original_time_expression ?? null,
        receivedAt: observation.received_at,
        timePrecision: observation.time_precision,
        timeBasis: observation.time_basis,
        timeQuality: observation.time_quality === 'verified_clock'
          ? 'exact'
          : observation.time_quality === 'delayed_import'
            ? 'imported'
            : observation.time_quality === 'missing'
              ? 'unknown'
              : 'client_clock',
        speakerId: observation.speaker_id,
        speakerRole: observation.speaker_role,
        sourceKind: toPgSourceKind(observation.source_kind),
        modality: observation.modality === 'document' || observation.modality === 'trajectory'
          ? 'multimodal'
          : observation.modality,
        content: observation.content,
        objectUri: observation.object_uri,
        parentObservationId: observation.parent_observation_id,
        toolExecutionId: observation.tool_execution_id,
        retentionPolicyId: observation.retention_policy_id,
        metadata: {
          ...observation.metadata,
          original_source_id: observation.original_source_id,
          evidence_family_id: observation.evidence_family_id,
          ...(observation.tool_call_id === undefined ? {} : { tool_call_id: observation.tool_call_id }),
          ...(observation.tool_phase === undefined ? {} : { tool_phase: observation.tool_phase }),
          ...(observation.multimodal_refs === undefined ? {} : { multimodal_refs: observation.multimodal_refs }),
        },
        enqueueSegmentation: input.enqueue_segmentation_job,
        workingStateUpdate: {
          activeGoal: input.working_state.active_goal,
          constraints: input.working_state.constraints,
          pendingActions: input.working_state.pending_actions,
          unresolvedQuestions: input.working_state.unresolved_questions,
        },
      })

      let fastPathJobId: string | null = null
      if (!receipt.deduplicated && input.fast_path_instruction !== undefined) {
        const enqueued = await this.#engine.jobs.enqueue(ctx, {
          scopeId: observation.namespace,
          jobType: 'fast_path_extract',
          idempotencyKey: `fast:${receipt.observation.observationId}:${input.fast_path_instruction}`,
          payload: {
            namespace: observation.namespace,
            observation_id: receipt.observation.observationId,
            instruction: input.fast_path_instruction,
          },
          priority: 100,
        })
        fastPathJobId = enqueued.job.jobId
      }

      const committedObs: ObservationRecord = {
        ...observation,
        observation_id: receipt.observation.observationId,
        sequence: receipt.observation.seq,
        received_at: receipt.observation.receivedAt.toISOString(),
        content_sha256: receipt.observation.contentSha256,
        dedup_key: receipt.observation.dedupKey,
      }

      return {
        observation: committedObs,
        dedup_hit: receipt.deduplicated,
        watermarks: {
          namespace: observation.namespace,
          committed_sequence: receipt.watermarks.committedSequence,
          namespace_log_position: receipt.watermarks.namespaceLogPosition,
          knowledge_watermark: receipt.watermarks.knowledgeWatermark,
          index_watermark: receipt.watermarks.indexWatermark,
        },
        segmentation_job_id: receipt.segmentationJobId,
        fast_path_job_id: fastPathJobId,
        working_state_version: input.working_state.version,
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getWorkingState(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<WorkingState | null> {
    try {
      const ctx = this.#ctx(tenantId, [namespace])
      const ws = await this.#engine.observations.getWorkingState(ctx, sessionId)
      if (ws === null) return null
      const recent = await this.listSessionObservations(tenantId, namespace, sessionId, 1, 24)
      return {
        tenant_id: tenantId,
        namespace,
        session_id: sessionId,
        active_goal: ws.activeGoal,
        constraints: parseWorkingConstraints(ws.constraints),
        pending_actions: parseWorkingPendingActions(ws.pendingActions),
        unresolved_questions: ws.unresolvedQuestions.filter((q): q is string => typeof q === 'string'),
        recent_observations: recent.slice(-24),
        updated_at: ws.updatedAt.toISOString(),
        version: ws.version,
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  saveWorkingState(state: WorkingState): Promise<WorkingState> {
    return Promise.resolve(state)
  }

  /** @inheritdoc */
  getWritePolicy(tenantId: string, namespace: QualifiedNamespace): Promise<WritePolicyRecord | null> {
    return Promise.resolve(this.#writePolicies.get(`${tenantId}|${namespace}`) ?? null)
  }

  /** @inheritdoc */
  async saveWritePolicy(policy: WritePolicyRecord): Promise<void> {
    this.#writePolicies.set(`${policy.scope.tenant_id}|${policy.scope.namespace}`, policy)
    await this.#engine.auxiliary.upsertWritePolicy(this.#ctx(policy.scope.tenant_id, [policy.scope.namespace]), {
      scopeId: policy.scope.namespace,
      policyVersion: String(policy.version),
      policyDocument: {
        policy_id: policy.policy_id,
        retain: policy.retain,
        review_before_promote: policy.review_before_promote,
        expires_with_task: policy.expires_with_task,
        effective_at: policy.effective_at,
        source_ids: policy.source_ids,
      },
      updatedBy: 'pipeline',
    })
  }

  /** @inheritdoc */
  async getObservationsByIds(tenantId: string, observationIds: readonly string[]): Promise<readonly ObservationRecord[]> {
    const out: ObservationRecord[] = []
    const ctx = this.#ctx(tenantId)
    for (const id of observationIds) {
      const row = await this.#engine.observations.getById(ctx, id)
      if (row === null || row.retentionStatus === 'tombstoned' || row.retentionStatus === 'purged') continue
      out.push({
        schema_version: 'observation.v1',
        observation_id: row.observationId,
        tenant_id: row.tenantId,
        owner_id: row.ownerId,
        namespace: parseQualifiedNamespace(row.namespace),
        session_id: row.sessionId,
        sequence: row.seq,
        source_id: row.sourceId,
        source_event_id: row.sourceEventId,
        dedup_key: row.dedupKey,
        event_time: row.eventTime?.toISOString() ?? null,
        received_at: row.receivedAt.toISOString(),
        time_precision: row.timePrecision,
        time_basis: parseTimeBasis(row.timeBasis),
        time_quality: 'client_reported',
        speaker_id: row.speakerId,
        speaker_role: row.speakerRole,
        source_kind: row.sourceKind === 'document'
          ? 'external_doc'
          : row.sourceKind === 'external_event' || row.sourceKind === 'explicit_correction'
            ? 'direct_statement'
            : row.sourceKind,
        modality: row.modality === 'multimodal' ? 'document' : row.modality,
        content: row.content,
        object_uri: row.objectUri,
        content_sha256: row.contentSha256,
        parent_observation_id: null,
        original_source_id: typeof row.metadata['original_source_id'] === 'string'
          ? row.metadata['original_source_id']
          : `${row.sourceId}:${row.sourceEventId}`,
        evidence_family_id: typeof row.metadata['evidence_family_id'] === 'string'
          ? row.metadata['evidence_family_id']
          : `${row.sourceId}:${row.sourceEventId}`,
        tool_execution_id: null,
        acl_version: row.aclVersion,
        retention_policy_id: 'default',
        idempotency_key: row.sourceEventId,
        metadata: row.metadata,
      })
    }
    return out
  }

  /** @inheritdoc */
  async listSessionObservations(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    fromSeq: number,
    limit: number,
  ): Promise<readonly ObservationRecord[]> {
    const rows = await this.#engine.observations.listBySession(
      this.#ctx(tenantId, [namespace]),
      sessionId,
      { fromSeq, toSeq: fromSeq + Math.max(limit, 1) - 1 },
    )
    const ids = rows.map(r => r.observationId)
    return this.getObservationsByIds(tenantId, ids)
  }

  /** @inheritdoc */
  async expandObservationWindow(
    tenantId: string,
    namespace: QualifiedNamespace,
    observationId: string,
    windowRadius: number,
  ): Promise<readonly ObservationRecord[]> {
    const anchor = await this.#engine.observations.getById(this.#ctx(tenantId, [namespace]), observationId)
    if (anchor === null || anchor.retentionStatus !== 'active') return []
    const fromSeq = Math.max(1, anchor.seq - windowRadius)
    return this.listSessionObservations(tenantId, namespace, anchor.sessionId, fromSeq, windowRadius * 2 + 1)
  }

  /** @inheritdoc */
  getSegmentationCursor(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
  ): Promise<{ readonly next_segment_start_seq: number; readonly provisional_span: EpisodeSpan | null }> {
    const key = `${tenantId}|${namespace}|${sessionId}`
    const spans = this.#finalizedSpansBySession.get(key) ?? []
    const nextSeq = spans.length > 0 ? (spans.at(-1)?.end_seq ?? 0) + 1 : 1
    return Promise.resolve({
      next_segment_start_seq: nextSeq,
      provisional_span: this.#provisionalBySession.get(key) ?? null,
    })
  }

  /** @inheritdoc */
  async commitSegmentation(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly session_id: string
    readonly finalized_spans: readonly EpisodeSpan[]
    readonly provisional_span: EpisodeSpan | null
    readonly next_segment_start_seq: number
    readonly late_revisions: readonly EpisodeSpan[]
  }): Promise<{ readonly encode_job_ids: readonly string[] }> {
    const ctx = this.#ctx(input.tenant_id, [input.namespace])
    const key = `${input.tenant_id}|${input.namespace}|${input.session_id}`
    const encodeJobIds: string[] = []

    for (const span of [...input.finalized_spans, ...input.late_revisions]) {
      await this.#engine.episodes.createSpan(ctx, {
        spanId: span.span_id,
        namespace: span.namespace,
        sessionId: span.session_id,
        startSeq: span.start_seq,
        endSeq: span.end_seq,
        decisionCutoffSeq: span.decision_cutoff_seq,
        goalLabel: span.goal_label,
        informationClass: span.information_class,
        spanStatus: span.is_late_revision ? 'revised' : 'finalized',
        boundaryEvidenceIds: span.boundary_evidence_ids,
      })
      const enqueued = await this.#engine.jobs.enqueue(ctx, {
        scopeId: span.namespace,
        jobType: 'encode',
        idempotencyKey: `encode:${span.span_id}:r${span.revision}`,
        payload: { span_id: span.span_id, namespace: span.namespace },
      })
      encodeJobIds.push(enqueued.job.jobId)
    }

    const existing = this.#finalizedSpansBySession.get(key) ?? []
    existing.push(...input.finalized_spans, ...input.late_revisions)
    this.#finalizedSpansBySession.set(key, existing)
    this.#provisionalBySession.set(key, input.provisional_span)
    return { encode_job_ids: encodeJobIds }
  }

  /** @inheritdoc */
  listFinalizedSpans(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<readonly EpisodeSpan[]> {
    return Promise.resolve([...(this.#finalizedSpansBySession.get(`${tenantId}|${namespace}|${sessionId}`) ?? [])])
  }

  /** @inheritdoc */
  async commitEpisode(episode: EpisodeRecord, chunks: readonly EpisodeChunk[]): Promise<void> {
    try {
      const ctx = this.#ctx(episode.tenant_id, [episode.namespace])
      await this.#engine.episodes.createEpisode(ctx, {
        episodeId: episode.episode_id,
        revision: episode.revision,
        namespace: episode.namespace,
        spanId: episode.span_id,
        sessionId: episode.session_id,
        startSeq: episode.start_seq,
        endSeq: episode.end_seq,
        observationIds: episode.observation_ids,
        title: episode.title,
        summary: episode.summary,
        summaryClaims: episode.summary_claims,
        entities: episode.entities,
        timeAnchors: episode.time_anchors,
        unresolved: episode.unresolved,
        eventStartTime: episode.event_start_time,
        eventEndTime: episode.event_end_time,
        modelRunIds: episode.model_run_ids,
      })
      await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
        await client.query(
          `UPDATE memory.episodes
           SET recorded_from = $1::timestamptz
           WHERE tenant_id = $2 AND episode_id = $3 AND revision = $4`,
          [episode.created_at, episode.tenant_id, episode.episode_id, episode.revision],
        )
      })
      await this.#engine.search.upsertSearchDocument(ctx, {
        scopeId: episode.namespace,
        objectType: 'episode',
        objectId: episode.episode_id,
        objectRevision: episode.revision,
        chunkIndex: 0,
        title: episode.title,
        searchText: episode.search_text,
        searchTextCode: episode.key_identifiers.join(' '),
        entityIds: episode.entities,
        validFrom: episode.event_start_time,
        validTo: null,
        recordedFrom: episode.created_at,
      })
      if (episode.embedding_space_id !== null && episode.embedding_vector !== undefined) {
        await this.#engine.search.upsertEmbedding(ctx, {
          objectType: 'episode',
          objectId: episode.episode_id,
          objectRevision: episode.revision,
          embeddingSpaceId: episode.embedding_space_id,
          chunkIndex: 0,
          namespace: episode.namespace,
          vector: episode.embedding_vector,
          chunkTextHash: episode.content_hash,
          validFrom: episode.event_start_time,
          validTo: null,
        })
        await this.#alignEmbeddingTemporalBounds(ctx, {
          objectType: 'episode',
          objectId: episode.episode_id,
          objectRevision: episode.revision,
          embeddingSpaceId: episode.embedding_space_id,
          chunkIndex: 0,
          validFrom: episode.event_start_time,
          validTo: null,
          recordedFrom: episode.created_at,
          recordedTo: null,
        })
      }
      for (const ch of chunks) {
        if (ch.embedding_vector !== undefined) {
          await this.#engine.search.upsertEmbedding(ctx, {
            objectType: 'episode',
            objectId: episode.episode_id,
            objectRevision: episode.revision,
            embeddingSpaceId: ch.embedding_space_id,
            chunkIndex: ch.chunk_index + 1,
            namespace: episode.namespace,
            vector: ch.embedding_vector,
            chunkTextHash: sha256Hex(ch.text),
            validFrom: episode.event_start_time,
            validTo: null,
          })
          await this.#alignEmbeddingTemporalBounds(ctx, {
            objectType: 'episode',
            objectId: episode.episode_id,
            objectRevision: episode.revision,
            embeddingSpaceId: ch.embedding_space_id,
            chunkIndex: ch.chunk_index + 1,
            validFrom: episode.event_start_time,
            validTo: null,
            recordedFrom: episode.created_at,
            recordedTo: null,
          })
        }
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getEpisode(tenantId: string, episodeId: string): Promise<EpisodeRecord | null> {
    const res = await this.#engine.conn.withTenantTransaction(this.#ctx(tenantId), async (client) => {
      const q = await client.query<{
        episode_id: string
        revision: string | number
        namespace: string
        span_id: string | null
        session_id: string
        start_seq: string | number
        end_seq: string | number
        observation_ids: readonly string[]
        title: string
        summary: string
        summary_claims: readonly unknown[]
        entities: readonly string[]
        content_hash: string
        processing_status: EpisodeRecord['processing_status']
        retention_status: EpisodeRecord['retention_status']
        event_start_time: Date | null
        event_end_time: Date | null
        recorded_from: Date
      }>(
        `SELECT episode_id, revision, namespace, span_id, session_id, start_seq, end_seq,
                observation_ids, title, summary, summary_claims, entities, content_hash,
                processing_status, retention_status, event_start_time, event_end_time, recorded_from
         FROM memory.episodes
         WHERE tenant_id = $1 AND episode_id = $2 AND retention_status NOT IN ('tombstoned', 'purged')
         ORDER BY revision DESC LIMIT 1`,
        [tenantId, episodeId],
      )
      return q.rows[0] ?? null
    })
    if (res === null) return null
    return {
      episode_id: res.episode_id,
      revision: Number(res.revision),
      tenant_id: tenantId,
      namespace: parseQualifiedNamespace(res.namespace),
      session_id: res.session_id,
      span_id: res.span_id ?? '',
      start_seq: Number(res.start_seq),
      end_seq: Number(res.end_seq),
      observation_ids: res.observation_ids,
      title: res.title,
      prediction_cue_title: res.title,
      summary: res.summary,
      summary_claims: parseSummaryClaims(res.summary_claims),
      entities: res.entities,
      key_identifiers: [],
      time_anchors: [],
      unresolved: [],
      search_text: `${res.title}\n${res.summary}`,
      content_hash: res.content_hash,
      processing_status: res.processing_status,
      retention_status: res.retention_status,
      embedding_space_id: null,
      chunks: [],
      multimodal_refs: [],
      fsrs_state: null,
      model_run_ids: [],
      event_start_time: res.event_start_time?.toISOString() ?? null,
      event_end_time: res.event_end_time?.toISOString() ?? null,
      created_at: res.recorded_from.toISOString(),
    }
  }

  /** @inheritdoc */
  async listEpisodes(tenantId: string, namespaces: readonly QualifiedNamespace[], limit: number): Promise<readonly EpisodeRecord[]> {
    const ids = await this.#engine.conn.withTenantTransaction(this.#ctx(tenantId, namespaces), async (client) => {
      const q = await client.query<{ episode_id: string }>(
        `SELECT DISTINCT episode_id FROM memory.episodes
         WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status = 'active'
         LIMIT $3`,
        [tenantId, namespaces, limit],
      )
      return q.rows.map(r => r.episode_id)
    })
    const out: EpisodeRecord[] = []
    for (const id of ids) {
      const ep = await this.getEpisode(tenantId, id)
      if (ep !== null) out.push(ep)
    }
    return out
  }

  /** @inheritdoc */
  async listFacts(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time?: ValidTimeFilter | undefined
    readonly recorded_time_cutoff?: string | undefined
    readonly include_superseded?: boolean | undefined
    readonly include_tombstoned?: boolean | undefined
    readonly activeOnly?: boolean | undefined
    readonly subject_id?: string | undefined
    readonly slot_key?: string | undefined
    readonly fact_id?: string | undefined
    readonly limit?: number | undefined
  }): Promise<readonly FactVersionRecord[]> {
    const ctx = this.#ctx(input.tenant_id, input.namespaces)
    if (input.fact_id !== undefined) {
      const hist = await this.#engine.facts.getFactHistory(ctx, input.fact_id)
      const mapped = hist.map(mapPgFactRow)
      if (input.activeOnly === true) {
        return mapped.filter(
          r =>
            r.recorded_to === null
            && r.valid_to === null
            && r.is_latest !== false
            && r.epistemic_status !== 'superseded'
            && r.epistemic_status !== 'invalidated',
        )
      }
      return input.include_superseded ? mapped : mapped.filter(r => r.recorded_to === null)
    }
    const validFilter = input.valid_time ?? { relation: 'any' }
    const cutoff = input.recorded_time_cutoff ?? new Date().toISOString()
    const validAt = validFilter.relation === 'at' ? (validFilter.at_utc ?? cutoff) : cutoff
    const allRows: FactVersionRecord[] = []
    for (const ns of input.namespaces) {
      const rows = await this.#engine.facts.queryAsOf(ctx, {
        namespace: ns,
        validAt,
        recordedAt: cutoff,
        ...(input.subject_id === undefined ? {} : { subjectId: input.subject_id }),
      })
      allRows.push(...rows.map(mapPgFactRow))
    }
    return allRows
      .filter(f => isFactBitemporallyVisible(f, validFilter, cutoff))
      .filter(
        f =>
          input.activeOnly !== true
          || (f.valid_to === null
            && f.recorded_to === null
            && f.is_latest !== false
            && f.epistemic_status !== 'superseded'
            && f.epistemic_status !== 'invalidated'),
      )
      .slice(0, input.limit ?? 500)
  }

  /** @inheritdoc */
  async getFactsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    factIds: readonly string[],
    options?: { readonly activeOnly?: boolean | undefined },
  ): Promise<readonly FactVersionRecord[]> {
    if (factIds.length === 0 || namespaces.length === 0) return []
    try {
      const ctx = this.#ctx(tenantId, namespaces)
      const rows = await this.#engine.facts.getFactsByIds(ctx, {
        namespaces,
        factIds,
        ...(options?.activeOnly === undefined ? {} : { activeOnly: options.activeOnly }),
      })
      return rows.map(mapPgFactRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getMemoryHistory(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memoryId: string,
    asOfUtc?: string,
  ): Promise<{
    readonly object_kind: 'fact' | 'episode' | 'procedure'
    readonly versions: readonly (FactVersionRecord | EpisodeRecord | ProceduralMemoryRecord)[]
    readonly source_observations: readonly ObservationRecord[]
  } | null> {
    const ctx = this.#ctx(tenantId, namespaces)
    const factRows = await this.#engine.facts.getFactHistory(ctx, memoryId)
    if (factRows.length > 0) {
      const mapped = factRows
        .map(mapPgFactRow)
        .filter(f => asOfUtc === undefined || isFactBitemporallyVisible(f, { relation: 'at', at_utc: asOfUtc }, asOfUtc))
      const obsIds = [...new Set(mapped.flatMap(f => f.source_refs.map(r => r.observation_id)))]
      const sources = await this.getObservationsByIds(tenantId, obsIds)
      return { object_kind: 'fact', versions: mapped, source_observations: sources }
    }
    const ep = await this.getEpisode(tenantId, memoryId)
    if (ep !== null) {
      const sources = await this.getObservationsByIds(tenantId, ep.observation_ids)
      return { object_kind: 'episode', versions: [ep], source_observations: sources }
    }
    const proc = this.#procedures.get(memoryId)
    if (proc !== undefined && proc.tenant_id === tenantId) {
      return { object_kind: 'procedure', versions: [proc], source_observations: [] }
    }
    return null
  }

  /** @inheritdoc */
  async commitConsolidation(input: AtomicConsolidationCommitInput): Promise<readonly FactVersionRecord[]> {
    try {
      const ctx = this.#ctx(input.tenant_id, [input.namespace])
      const pgActions: ConsolidationFactAction[] = []
      for (const entry of input.actions) {
        const { action } = entry
        const sourceRefs = action.source_refs.map(r => ({
          observationId: r.observation_id,
          start: r.start,
          end: r.end,
          sourceContentHash: r.source_content_hash,
        }))
        const evidenceLinks = action.source_refs.map(r => ({
          parentType: 'observation' as const,
          parentId: r.observation_id,
          parentRevision: 1,
          relation: 'supports' as const,
          originalSourceId: r.original_source_id ?? r.observation_id,
          evidenceFamilyId: r.evidence_family_id ?? r.original_source_id ?? r.observation_id,
          sourceOffsets: {
            observationId: r.observation_id,
            start: r.start,
            end: r.end,
            sourceContentHash: r.source_content_hash,
          },
        }))

        if (action.kind === 'new') {
          pgActions.push({
            kind: 'new',
            namespace: input.namespace,
            cardinality: action.proposition.cardinality,
            subjectId: action.proposition.subject_id,
            predicate: action.proposition.predicate,
            value: action.proposition.value,
            qualifiers: action.proposition.qualifiers,
            polarity: action.proposition.polarity,
            modality: action.proposition.modality,
            category: action.proposition.category,
            epistemicKind: toPgEpistemicKind(action.proposition.epistemic_kind),
            statement: action.proposition.statement,
            validFrom: action.valid_from ?? input.now_iso,
            validTo: action.valid_to,
            timePrecision: action.time_precision,
            timeBasis: action.time_basis,
            recordedAt: input.now_iso,
            sourceRefs,
            evidenceLinks,
            mandatoryConstraint: action.mandatory_constraint === true,
            modelRunId: entry.model_run_id,
          })
        } else if (action.kind === 'update' && action.target_fact_id !== null) {
          pgActions.push({
            kind: 'update',
            targetFactId: action.target_fact_id,
            expectedRevision: action.expected_target_revision ?? 1,
            namespace: input.namespace,
            cardinality: action.proposition.cardinality,
            subjectId: action.proposition.subject_id,
            predicate: action.proposition.predicate,
            value: action.proposition.value,
            qualifiers: action.proposition.qualifiers,
            polarity: action.proposition.polarity,
            modality: action.proposition.modality,
            category: action.proposition.category,
            epistemicKind: toPgEpistemicKind(action.proposition.epistemic_kind),
            statement: action.proposition.statement,
            changeValidAt: action.valid_from ?? input.now_iso,
            newValidTo: action.valid_to,
            recordedAt: input.now_iso,
            relationToPrior: action.change_type ?? 'supersedes',
            sourceRefs,
            evidenceLinks,
            mandatoryConstraint: action.mandatory_constraint === true,
            modelRunId: entry.model_run_id,
          })
        } else if (action.kind === 'reinforce' && action.target_fact_id !== null) {
          pgActions.push({
            kind: 'reinforce',
            targetFactId: action.target_fact_id,
            expectedRevision: action.expected_target_revision ?? 1,
            namespace: input.namespace,
            evidenceLinks,
          })
        } else if (action.kind === 'invalidate' && action.target_fact_id !== null) {
          pgActions.push({
            kind: 'invalidate',
            targetFactId: action.target_fact_id,
            expectedRevision: action.expected_target_revision ?? 1,
            namespace: input.namespace,
            recordedAt: input.now_iso,
            reason: action.brief_justification,
            evidenceLinks,
          })
        }
      }

      const res = await this.#engine.facts.commitConsolidation(ctx, {
        expectedScopeEpochs: { [input.namespace]: input.expected_scope_epoch },
        requiredSources: input.source_observation_ids.map(id => ({ objectType: 'observation', objectId: id })),
        ...(input.episode_id !== null
          ? {
            consolidationCompletion: {
              episodeId: input.episode_id,
              episodeRevision: input.episode_revision ?? 1,
              pipelineVersion: input.pipeline_version,
              scopeId: input.namespace,
            },
          }
          : {}),
        actions: pgActions,
        actorId: 'pipeline',
      })

      const committed: FactVersionRecord[] = []
      const syncedRevisions = new Set<string>()
      for (let i = 0; i < res.results.length; i += 1) {
        const applied = res.results[i]
        const inputEntry = input.actions[i]
        if (applied === undefined) continue
        // Sync BOTH the newly created/applied factId AND the superseded/invalidated target_fact_id
        // so closed recorded_to on F1:v1 and newly split historical slices F1:v2 are projected into BM25 & pgvector.
        const affectedFactIds = new Set<string>([applied.factId])
        if (inputEntry?.action.target_fact_id != null) {
          affectedFactIds.add(inputEntry.action.target_fact_id)
        }
        for (const factId of affectedFactIds) {
          const history = await this.#engine.facts.getFactHistory(ctx, factId)
          if (factId === applied.factId) {
            const latest = history.find(h => h.revision === applied.revision) ?? history.at(-1)
            if (latest !== undefined) {
              committed.push(mapPgFactRow(latest))
            }
          }
          for (const row of history) {
            const mapped = mapPgFactRow(row)
            const revKey = `${mapped.fact_id}:v${String(mapped.revision)}`
            await this.#engine.search.upsertSearchDocument(ctx, {
              scopeId: mapped.namespace,
              objectType: 'fact',
              objectId: mapped.fact_id,
              objectRevision: mapped.revision,
              searchText: `${mapped.subject_id} ${mapped.predicate} ${mapped.statement}`,
              entityIds: [mapped.subject_id],
              status: mapped.retention_status,
              epistemicStatus: mapped.epistemic_status,
              validFrom: mapped.valid_from,
              validTo: mapped.valid_to,
              recordedFrom: mapped.recorded_from,
              recordedTo: mapped.recorded_to,
            })
            if (
              factId === applied.factId
              && mapped.revision === applied.revision
              && inputEntry?.embedding_space_id != null
              && inputEntry.embedding_vector !== undefined
            ) {
              await this.#engine.search.upsertEmbedding(ctx, {
                objectType: 'fact',
                objectId: mapped.fact_id,
                objectRevision: mapped.revision,
                embeddingSpaceId: inputEntry.embedding_space_id,
                namespace: mapped.namespace,
                vector: inputEntry.embedding_vector,
                chunkTextHash: sha256Hex(mapped.statement),
                validFrom: mapped.valid_from,
                validTo: mapped.valid_to,
              })
              await this.#alignEmbeddingTemporalBounds(ctx, {
                objectType: 'fact',
                objectId: mapped.fact_id,
                objectRevision: mapped.revision,
                embeddingSpaceId: inputEntry.embedding_space_id,
                chunkIndex: 0,
                validFrom: mapped.valid_from,
                validTo: mapped.valid_to,
                recordedFrom: mapped.recorded_from,
                recordedTo: mapped.recorded_to,
              })
            } else if (!syncedRevisions.has(revKey)) {
              await this.#syncFactRevisionEmbeddings(ctx, mapped)
            }
            syncedRevisions.add(revKey)
          }
        }
      }
      return committed
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  async #filterActiveFacts(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    hits: readonly StorageSearchHit[],
  ): Promise<readonly StorageSearchHit[]> {
    const factIds = [...new Set(hits.filter(h => h.object_kind === 'fact').map(h => h.object_id))]
    if (factIds.length === 0) return hits
    const activeKeys = await this.#engine.conn.withTenantTransaction(this.#ctx(tenantId, namespaces), async (client) => {
      const res = await client.query<{ fact_id: string; revision: number }>(
        `SELECT fact_id, revision FROM memory.fact_versions
         WHERE tenant_id = $1
           AND namespace = ANY($2::text[])
           AND fact_id = ANY($3::text[])
           AND retention_status = 'active'
           AND valid_to IS NULL
           AND recorded_to IS NULL
           AND is_latest = true
           AND epistemic_status NOT IN ('superseded', 'invalidated')`,
        [tenantId, [...namespaces], factIds],
      )
      return new Set(res.rows.map(r => `${r.fact_id}:${String(r.revision)}`))
    })
    return hits
      .filter(h => h.object_kind !== 'fact' || activeKeys.has(`${h.object_id}:${String(h.revision)}`))
      .map((h, idx) => ({ ...h, rank: idx + 1 }))
  }

  /** @inheritdoc */
  async searchBm25(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]> {
    const validAt = input.valid_time.relation === 'at' ? input.valid_time.at_utc : undefined
    const hits = await this.#engine.search.searchBm25(this.#ctx(input.tenant_id, input.namespaces), {
      query: input.query,
      scopeIds: input.namespaces,
      ...(validAt === undefined ? {} : { validAt }),
      recordedAt: input.recorded_time_cutoff,
      topK: input.activeOnly === true ? Math.max(input.limit * 2, input.limit) : input.limit,
    })
    const mapped: StorageSearchHit[] = hits.map(h => ({
      memory_version_id: `${h.objectType === 'fact' ? 'F' : h.objectType === 'episode' ? 'E' : h.objectType === 'observation' ? 'O' : 'P'}:${h.objectId}:v${h.objectRevision}`,
      object_id: h.objectId,
      revision: h.objectRevision,
      object_kind: h.objectType === 'observation' ? 'episode' : h.objectType,
      namespace: parseQualifiedNamespace(h.scopeId),
      raw_score: h.score,
      rank: h.rank,
    }))
    if (input.activeOnly === true) {
      return (await this.#filterActiveFacts(input.tenant_id, input.namespaces, mapped)).slice(0, input.limit)
    }
    return mapped
  }

  /** @inheritdoc */
  async searchDense(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_vector: readonly number[]
    readonly embedding_space_id: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]> {
    const validAt = input.valid_time.relation === 'at' ? input.valid_time.at_utc : undefined
    const hits = await this.#engine.search.searchDense(this.#ctx(input.tenant_id, input.namespaces), {
      embeddingSpaceId: input.embedding_space_id,
      queryVector: input.query_vector,
      scopeIds: input.namespaces,
      ...(validAt === undefined ? {} : { validAt }),
      recordedAt: input.recorded_time_cutoff,
      topK: input.activeOnly === true ? Math.max(input.limit * 2, input.limit) : input.limit,
    })
    const mapped: StorageSearchHit[] = hits.map(h => ({
      memory_version_id: `${h.objectType === 'fact' ? 'F' : h.objectType === 'episode' ? 'E' : h.objectType === 'observation' ? 'O' : 'P'}:${h.objectId}:v${h.objectRevision}`,
      object_id: h.objectId,
      revision: h.objectRevision,
      object_kind: h.objectType === 'observation' ? 'episode' : h.objectType,
      namespace: parseQualifiedNamespace(h.scopeId),
      raw_score: h.score,
      rank: h.rank,
    }))
    if (input.activeOnly === true) {
      return (await this.#filterActiveFacts(input.tenant_id, input.namespaces, mapped)).slice(0, input.limit)
    }
    return mapped
  }

  /**
   * Synchronously index a committed observation into ParadeDB BM25 (`memory.search_documents`)
   * and space-isolated pgvector (`memory.embedding_records`) for live interactive serving.
   * Honors optional historical `metadata.recorded_at` for causal replay evaluation.
   * @param observation - committed observation record.
   * @param embeddingSpaceId - registered embedding space ID.
   * @param embeddingVector - validated unit-normalized embedding vector.
   */
  async indexObservationForSearch(
    observation: ObservationRecord,
    embeddingSpaceId: string,
    embeddingVector: readonly number[] | null,
  ): Promise<void> {
    if (observation.content === null || observation.content.trim().length === 0) return
    const ctx = this.#ctx(observation.tenant_id, [observation.namespace])
    const metaRecorded = typeof observation.metadata['recorded_at'] === 'string'
      ? observation.metadata['recorded_at']
      : undefined
    const validFrom = observation.event_time ?? metaRecorded ?? observation.received_at
    const recordedFrom = metaRecorded ?? observation.event_time ?? observation.received_at
    await this.#engine.search.upsertSearchDocument(ctx, {
      scopeId: observation.namespace,
      objectType: 'observation',
      objectId: observation.observation_id,
      objectRevision: 1,
      searchText: observation.content,
      entityIds: [observation.speaker_id, observation.source_event_id],
      epistemicStatus: 'supported',
      validFrom,
      validTo: null,
      recordedFrom,
      recordedTo: null,
    })
    if (embeddingVector !== null) {
      await this.#engine.search.upsertEmbedding(ctx, {
        objectType: 'observation',
        objectId: observation.observation_id,
        objectRevision: 1,
        embeddingSpaceId,
        namespace: observation.namespace,
        vector: embeddingVector,
        chunkTextHash: sha256Hex(observation.content),
        validFrom,
        validTo: null,
      })
      // Align embedding_records.recorded_from with the observation's historical recorded_at for causal as-of queries.
      await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
        await client.query(
          `UPDATE memory.embedding_records
           SET recorded_from = $1::timestamptz
           WHERE tenant_id = $2 AND object_type = 'observation' AND object_id = $3
             AND object_revision = 1 AND embedding_space_id = $4 AND chunk_index = 0`,
          [recordedFrom, observation.tenant_id, observation.observation_id, embeddingSpaceId],
        )
      })
    }
  }

  async #alignEmbeddingTemporalBounds(
    ctx: TenantContext,
    input: {
      readonly objectType: 'observation' | 'episode' | 'fact' | 'procedure'
      readonly objectId: string
      readonly objectRevision: number
      readonly embeddingSpaceId?: string | undefined
      readonly chunkIndex?: number | undefined
      readonly validFrom: string | null
      readonly validTo: string | null
      readonly recordedFrom: string
      readonly recordedTo: string | null
    },
  ): Promise<void> {
    await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `UPDATE memory.embedding_records
         SET valid_from = $5::timestamptz,
             valid_to = $6::timestamptz,
             recorded_from = $7::timestamptz,
             recorded_to = $8::timestamptz
         WHERE tenant_id = $1
           AND object_type = $2
           AND object_id = $3
           AND object_revision = $4
           AND ($9::text IS NULL OR embedding_space_id = $9)
           AND ($10::integer IS NULL OR chunk_index = $10)`,
        [
          ctx.tenantId,
          input.objectType,
          input.objectId,
          input.objectRevision,
          input.validFrom,
          input.validTo,
          input.recordedFrom,
          input.recordedTo,
          input.embeddingSpaceId ?? null,
          input.chunkIndex ?? null,
        ],
      )
    })
  }

  async #syncFactRevisionEmbeddings(ctx: TenantContext, fact: FactVersionRecord): Promise<void> {
    const statementHash = sha256Hex(fact.statement)
    await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `UPDATE memory.embedding_records
         SET valid_from = $4::timestamptz,
             valid_to = $5::timestamptz,
             recorded_from = $6::timestamptz,
             recorded_to = $7::timestamptz
         WHERE tenant_id = $1
           AND object_type = 'fact'
           AND object_id = $2
           AND object_revision = $3`,
        [
          ctx.tenantId,
          fact.fact_id,
          fact.revision,
          fact.valid_from,
          fact.valid_to,
          fact.recorded_from,
          fact.recorded_to,
        ],
      )
      if (fact.epistemic_status !== 'invalidated' && fact.retention_status === 'active') {
        await client.query(
          `INSERT INTO memory.embedding_records (
             tenant_id, object_type, object_id, object_revision, embedding_space_id,
             chunk_index, namespace, dimensions, vector_1024, halfvec_2048, vector_raw,
             vector_sha256, l2_norm, chunk_text_hash, valid_from, valid_to, recorded_from, recorded_to
           )
           SELECT DISTINCT ON (src.embedding_space_id, src.chunk_index)
             src.tenant_id, src.object_type, src.object_id, $3::bigint, src.embedding_space_id,
             src.chunk_index, src.namespace, src.dimensions, src.vector_1024, src.halfvec_2048, src.vector_raw,
             src.vector_sha256, src.l2_norm, src.chunk_text_hash,
             $5::timestamptz, $6::timestamptz, $7::timestamptz, $8::timestamptz
           FROM memory.embedding_records src
           WHERE src.tenant_id = $1
             AND src.object_type = 'fact'
             AND src.object_id = $2
             AND src.chunk_text_hash = $4
             AND src.object_revision <> $3::bigint
           ORDER BY src.embedding_space_id, src.chunk_index, src.object_revision DESC
           ON CONFLICT (tenant_id, object_type, object_id, object_revision, embedding_space_id, chunk_index)
           DO UPDATE SET
             valid_from = EXCLUDED.valid_from,
             valid_to = EXCLUDED.valid_to,
             recorded_from = EXCLUDED.recorded_from,
             recorded_to = EXCLUDED.recorded_to`,
          [
            ctx.tenantId,
            fact.fact_id,
            fact.revision,
            statementHash,
            fact.valid_from,
            fact.valid_to,
            fact.recorded_from,
            fact.recorded_to,
          ],
        )
      }
    })
  }

  /** @inheritdoc */
  async verifyLiveCandidates(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    candidateVersionIds: readonly string[],
    validTime: ValidTimeFilter,
    recordedCutoffIso: string,
  ): Promise<ReadonlyMap<string, RetrievalCandidate>> {
    const out = new Map<string, RetrievalCandidate>()
    const ctx = this.#ctx(tenantId, namespaces)
    for (const vid of candidateVersionIds) {
      const parts = vid.split(':')
      const prefix = parts[0]
      const objectId = parts[1] ?? vid
      const revMatch = /^v(\d+)$/u.exec(parts[2] ?? '')
      const requestedRevision = revMatch !== null ? Number(revMatch[1]) : null
      if (prefix === 'F') {
        const hist = await this.#engine.facts.getFactHistory(ctx, objectId)
        const target = requestedRevision !== null
          ? hist.find(h => h.revision === requestedRevision)
          : hist.find(h => h.retentionStatus === 'active'
            && h.epistemicStatus !== 'invalidated'
            && isFactBitemporallyVisible(mapPgFactRow(h), validTime, recordedCutoffIso))
        if (target === undefined || target.retentionStatus !== 'active' || target.epistemicStatus === 'invalidated') {
          continue
        }
        const mapped = mapPgFactRow(target)
        if (!isFactBitemporallyVisible(mapped, validTime, recordedCutoffIso)) continue
        out.set(vid, {
          memory_version_id: vid,
          object_id: mapped.fact_id,
          revision: mapped.revision,
          object_kind: 'fact',
          namespace: mapped.namespace,
          text: mapped.statement,
          epistemic_kind: mapped.epistemic_kind,
          epistemic_status: mapped.epistemic_status,
          valid_from: mapped.valid_from,
          valid_to: mapped.valid_to,
          recorded_from: mapped.recorded_from,
          source_refs: mapped.source_refs,
          mandatory_constraint: mapped.mandatory_constraint,
          channel_ranks: {},
          rrf_score: 0,
          retrieval_relevance_score: 0,
          rerank_degraded: false,
          activation_weight: 1,
          utility_estimate: null,
          final_rank_score: 0,
        })
      } else if (prefix === 'E') {
        const ep = await this.getEpisode(tenantId, objectId)
        if (ep === null || ep.retention_status !== 'active') continue
        if (Date.parse(ep.created_at) > Date.parse(recordedCutoffIso)) continue
        if (
          validTime.relation === 'at'
          && validTime.at_utc !== undefined
          && ep.event_start_time !== null
          && Date.parse(ep.event_start_time) > Date.parse(validTime.at_utc)
        ) {
          continue
        }
        out.set(vid, {
          memory_version_id: vid,
          object_id: ep.episode_id,
          revision: ep.revision,
          object_kind: 'episode',
          namespace: ep.namespace,
          text: `${ep.title}: ${ep.summary}`,
          epistemic_kind: 'observed_fact',
          epistemic_status: 'supported',
          valid_from: ep.event_start_time,
          valid_to: ep.event_end_time,
          recorded_from: ep.created_at,
          source_refs: ep.summary_claims.flatMap(c => c.source_refs),
          mandatory_constraint: false,
          channel_ranks: {},
          rrf_score: 0,
          retrieval_relevance_score: 0,
          rerank_degraded: false,
          activation_weight: 1,
          utility_estimate: null,
          final_rank_score: 0,
        })
      } else if (prefix === 'O') {
        const obs = await this.#engine.observations.getById(ctx, objectId)
        if (obs === null || obs.retentionStatus !== 'active' || obs.content === null) continue
        if (await this.areAnyTombstoned(tenantId, [obs.observationId])) continue
        const metaRecorded = typeof obs.metadata['recorded_at'] === 'string' ? obs.metadata['recorded_at'] : undefined
        const validFrom = obs.eventTime?.toISOString() ?? metaRecorded ?? obs.receivedAt.toISOString()
        const recordedFrom = metaRecorded ?? obs.eventTime?.toISOString() ?? obs.receivedAt.toISOString()
        if (validTime.relation === 'at' && validTime.at_utc !== undefined && Date.parse(validFrom) > Date.parse(validTime.at_utc)) {
          continue
        }
        if (Date.parse(recordedFrom) > Date.parse(recordedCutoffIso)) continue
        out.set(vid, {
          memory_version_id: vid,
          object_id: obs.observationId,
          revision: 1,
          object_kind: 'raw_observation',
          namespace: parseQualifiedNamespace(obs.namespace),
          text: obs.content,
          epistemic_kind: obs.sourceKind === 'tool_result' ? 'observed_fact' : 'reported_fact',
          epistemic_status: 'supported',
          valid_from: validFrom,
          valid_to: null,
          recorded_from: recordedFrom,
          source_refs: [{
            observation_id: obs.observationId,
            start: 0,
            end: Array.from(obs.content).length,
            source_content_hash: obs.contentSha256,
            original_source_id: obs.sourceEventId,
            evidence_family_id: obs.sourceId,
          }],
          mandatory_constraint: false,
          channel_ranks: {},
          rrf_score: 0,
          retrieval_relevance_score: 0,
          rerank_degraded: false,
          activation_weight: 1,
          utility_estimate: null,
          final_rank_score: 0,
        })
      } else if (prefix === 'L0') {
        const passages = await this.getPassagesByIds(tenantId, namespaces, [objectId], recordedCutoffIso)
        const p = passages[0]
        if (p === undefined || !isPgPassageTimeVisible(p, validTime, recordedCutoffIso)) continue
        out.set(vid, {
          memory_version_id: vid,
          object_id: p.passage_id,
          revision: 1,
          object_kind: 'raw_passage',
          namespace: p.namespace,
          text: p.indexed_text,
          epistemic_kind: p.epistemic_role === 'tool_observed' ? 'observed_fact' : 'reported_fact',
          epistemic_status: 'supported',
          valid_from: p.event_time,
          valid_to: null,
          recorded_from: p.recorded_at,
          source_refs: [{
            observation_id: p.observation_id,
            passage_id: p.passage_id,
            start: p.start_code_point,
            end: p.end_code_point,
            source_content_hash: p.content_hash,
          }],
          mandatory_constraint: false,
          channel_ranks: {},
          rrf_score: 0,
          retrieval_relevance_score: 0,
          rerank_degraded: false,
          activation_weight: 1,
          utility_estimate: null,
          final_rank_score: 0,
        })
      } else if (prefix === 'T') {
        const trajRows = await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
          const res = await client.query<{
            trajectory_id: string
            namespace: string
            observation_id: string
            environment_id: string
            domain: string
            goal: string
            action_taken: string
            outcome: string
            pitfall_or_constraint: string | null
            preconditions: readonly string[]
            source_refs: readonly unknown[]
            event_time: Date | null
            recorded_at: Date
          }>(
            `SELECT trajectory_id, namespace, observation_id, environment_id, domain, goal,
                    action_taken, outcome, pitfall_or_constraint, preconditions, source_refs, event_time, recorded_at
             FROM memory.trajectories tr
             WHERE tr.tenant_id = $1 AND tr.namespace = ANY($2::text[]) AND tr.trajectory_id = $3
               AND tr.retention_status = 'active' AND tr.recorded_at <= $4::timestamptz
               AND NOT EXISTS (
                 SELECT 1 FROM memory.layer0_tombstones lt
                 WHERE lt.tenant_id = $1 AND lt.target_type = 'trajectory' AND lt.target_id = tr.trajectory_id
               )
               AND NOT EXISTS (
                 SELECT 1 FROM memory.tombstones t
                 WHERE t.tenant_id = $1
                   AND ((t.target_type = 'observation' AND t.target_id = tr.observation_id)
                     OR (t.target_type = 'scope' AND t.scope_id = tr.namespace))
               )`,
            [tenantId, [...namespaces], objectId, recordedCutoffIso],
          )
          return res.rows
        })
        const t = trajRows[0]
        if (t === undefined) continue
        out.set(vid, {
          memory_version_id: vid,
          object_id: t.trajectory_id,
          revision: 1,
          object_kind: 'trajectory',
          namespace: parseQualifiedNamespace(t.namespace),
          text: `[env:${t.environment_id}] [${t.domain}] goal=${t.goal} action=${t.action_taken} outcome=${t.outcome}${t.pitfall_or_constraint === null ? '' : ` pitfall=${t.pitfall_or_constraint}`}`,
          epistemic_kind: 'observed_fact',
          epistemic_status: 'supported',
          valid_from: t.event_time?.toISOString() ?? null,
          valid_to: null,
          recorded_from: t.recorded_at.toISOString(),
          source_refs: parseSourceRefs(t.source_refs),
          mandatory_constraint: false,
          channel_ranks: {},
          rrf_score: 0,
          retrieval_relevance_score: 0,
          rerank_degraded: false,
          activation_weight: 1,
          utility_estimate: null,
          final_rank_score: 0,
          environment_fingerprint: t.environment_id,
          preconditions: t.preconditions,
        })
      } else if (prefix === 'MC') {
        const live = await this.getMemCellsByIds(tenantId, namespaces, [objectId], recordedCutoffIso)
        const mc = live[0]
        if (mc === undefined) continue
        if (!isMemCellVisibleInTime(mc, validTime, recordedCutoffIso)) continue
        out.set(vid, {
          memory_version_id: vid,
          object_id: mc.memcell_id,
          revision: 1,
          object_kind: 'memcell',
          namespace: mc.namespace,
          text: mc.text,
          epistemic_kind: 'observed_fact',
          epistemic_status: 'supported',
          valid_from: mc.time_start,
          valid_to: mc.time_end,
          recorded_from: mc.created_at,
          source_refs: mc.observation_ids.map(oid => ({
            observation_id: oid,
            start: 0,
            end: mc.text.length,
            source_content_hash: mc.content_hash,
          })),
          mandatory_constraint: false,
          channel_ranks: {},
          rrf_score: 0,
          retrieval_relevance_score: 0,
          rerank_degraded: false,
          activation_weight: 1,
          utility_estimate: null,
          final_rank_score: 0,
          memcell_id: mc.memcell_id,
        })
      } else if (prefix === 'MM') {
        const models = await this.#engine.v3.listMentalModels(ctx, { scopeIds: namespaces })
        const mm = models.find(m => m.modelId === objectId)
        if (mm === undefined) continue
        if (mm.updatedAt.getTime() > Date.parse(recordedCutoffIso)) continue
        out.set(vid, {
          memory_version_id: vid,
          object_id: mm.modelId,
          revision: mm.version,
          object_kind: 'mental_model',
          namespace: parseQualifiedNamespace(mm.namespace),
          text: `${mm.title}\n${mm.content}`,
          epistemic_kind: 'inference',
          epistemic_status: 'supported',
          valid_from: mm.updatedAt.toISOString(),
          valid_to: null,
          recorded_from: mm.updatedAt.toISOString(),
          source_refs: mm.sourceObservationIds.map(oid => ({
            observation_id: oid,
            start: 0,
            end: mm.content.length,
            source_content_hash: mm.contentHash,
          })),
          mandatory_constraint: false,
          channel_ranks: {},
          rrf_score: 0,
          retrieval_relevance_score: 0,
          rerank_degraded: false,
          activation_weight: 1,
          utility_estimate: null,
          final_rank_score: 0,
          mental_model_key: mm.modelKey,
          mental_model_kind: mm.modelKind,
          title: mm.title,
        })
      }
    }
    return out
  }

  /** @inheritdoc */
  async finalizeReadLinearization(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_id: string
    readonly context_pack_id: string
    readonly retrieved_ids: readonly string[]
    readonly presented_ids: readonly string[]
    readonly candidate_namespaces?: Readonly<Record<string, QualifiedNamespace>> | undefined
    readonly now_iso: string
  }): Promise<ExposureReceipt> {
    const presentedSet = new Set(input.presented_ids)
    const isExtendedVid = (vid: string): boolean =>
      vid.startsWith('L0:') || vid.startsWith('T:') || vid.startsWith('MC:') || vid.startsWith('MM:')
    const l0AndTrajIds = input.retrieved_ids.filter(isExtendedVid)
    const coreIds = input.retrieved_ids.filter(vid => !isExtendedVid(vid))

    const l0Accepted: string[] = []
    const l0Removed: string[] = []
    if (l0AndTrajIds.length > 0) {
      const ctx = this.#ctx(input.tenant_id, input.namespaces)
      const nsSet = new Set<string>(input.namespaces)
      for (const vid of l0AndTrajIds) {
        if (!presentedSet.has(vid)) continue
        const objId = vid.split(':')[1] ?? vid
        if (vid.startsWith('L0:')) {
          const live = await this.getPassagesByIds(input.tenant_id, input.namespaces, [objId], input.now_iso)
          const match = live[0]
          if (match !== undefined && nsSet.has(match.namespace)) l0Accepted.push(vid)
          else l0Removed.push(vid)
        } else if (vid.startsWith('MC:')) {
          const live = await this.getMemCellsByIds(input.tenant_id, input.namespaces, [objId], input.now_iso)
          const match = live[0]
          if (match !== undefined && nsSet.has(match.namespace)) l0Accepted.push(vid)
          else l0Removed.push(vid)
        } else if (vid.startsWith('MM:')) {
          const alive = await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
            const q = await client.query<{ found: number }>(
              `SELECT 1 AS found FROM memory.mental_models mm
               WHERE mm.tenant_id = $1 AND mm.namespace = ANY($2::text[]) AND mm.model_id = $3
                 AND mm.retention_status = 'active'
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.v3_tombstones vt
                   WHERE vt.tenant_id = $1
                     AND ((vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
                       OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids)))
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.tombstones t
                   WHERE t.tenant_id = $1
                     AND ((t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
                       OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
                       OR (t.target_type = 'scope' AND t.scope_id = mm.namespace))
                 )
               LIMIT 1`,
              [input.tenant_id, [...input.namespaces], objId],
            )
            return q.rows.length > 0
          })
          if (alive) l0Accepted.push(vid)
          else l0Removed.push(vid)
        } else {
          const alive = await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
            const q = await client.query<{ found: number }>(
              `SELECT 1 AS found FROM memory.trajectories tr
               WHERE tr.tenant_id = $1 AND tr.namespace = ANY($2::text[]) AND tr.trajectory_id = $3
                 AND tr.retention_status = 'active'
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.layer0_tombstones lt
                   WHERE lt.tenant_id = $1 AND lt.target_type = 'trajectory' AND lt.target_id = tr.trajectory_id
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.tombstones t
                   WHERE t.tenant_id = $1
                     AND ((t.target_type = 'observation' AND t.target_id = tr.observation_id)
                       OR (t.target_type = 'scope' AND t.scope_id = tr.namespace))
                 )
               LIMIT 1`,
              [input.tenant_id, [...input.namespaces], objId],
            )
            return q.rows.length > 0
          })
          if (alive) l0Accepted.push(vid)
          else l0Removed.push(vid)
        }
      }
    }

    const parsedEntries = coreIds.map((vid) => {
      const [prefix, objId, revStr] = vid.split(':')
      const objectType = prefix === 'E'
        ? 'episode' as const
        : prefix === 'P'
          ? 'procedure' as const
          : prefix === 'O'
            ? 'observation' as const
            : 'fact' as const
      const rev = Number((revStr ?? 'v1').replace(/^v/u, '')) || 1
      return { vid, objectType, objectId: objId ?? vid, objectRevision: rev }
    })

    // Always resolve per-candidate scope_id from memory_object_versions when omitted so we never guess a namespace.
    if (input.namespaces.length === 0) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'finalizeReadLinearization requires at least one authorized namespace',
      })
    }
    const resolvedScopes = new Map<string, string>()
    const unresolvedEntries = parsedEntries.filter(e => input.candidate_namespaces?.[e.vid] === undefined)
    if (unresolvedEntries.length > 0) {
      const ctx = this.#ctx(input.tenant_id, input.namespaces)
      await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
        const res = await client.query<{
          object_type: string
          object_id: string
          object_revision: string
          scope_id: string
        }>(
          `SELECT object_type, object_id, object_revision, scope_id
           FROM memory.memory_object_versions
           WHERE tenant_id = $1 AND object_id = ANY($2::text[])`,
          [input.tenant_id, [...new Set(unresolvedEntries.map(e => e.objectId))]],
        )
        for (const row of res.rows) {
          resolvedScopes.set(`${row.object_type}|${row.object_id}|${row.object_revision}`, row.scope_id)
        }
      })
    }

    const singleAuthorizedNamespace = input.namespaces.length === 1 ? input.namespaces[0] : undefined
    const candidates = parsedEntries.flatMap((entry) => {
      const scopeId = input.candidate_namespaces?.[entry.vid]
        ?? resolvedScopes.get(`${entry.objectType}|${entry.objectId}|${String(entry.objectRevision)}`)
        ?? singleAuthorizedNamespace
      if (scopeId === undefined) return []
      return [{
        objectType: entry.objectType,
        objectId: entry.objectId,
        objectRevision: entry.objectRevision,
        scopeId,
        presented: presentedSet.has(entry.vid),
        presentedTokens: presentedSet.has(entry.vid) ? 32 : 0,
      }]
    })
    const pgReceipt = await this.#engine.readGate.linearizeRead(this.#ctx(input.tenant_id, input.namespaces), {
      queryId: input.query_id,
      scopeSet: input.namespaces,
      rawQuery: input.query_id,
      parsedPlan: {},
      policyVersion: 'retrieval.v1',
      budget: {},
      candidates,
    })
    const prefixOf = (t: string): string =>
      t === 'episode' ? 'E' : t === 'procedure' ? 'P' : t === 'observation' ? 'O' : 'F'
    const receipt: ExposureReceipt = {
      exposure_receipt_id: `exp_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
      query_id: pgReceipt.queryId,
      context_pack_id: input.context_pack_id,
      linearized_at: pgReceipt.linearizedAt.toISOString(),
      scope_epochs: pgReceipt.scopeEpochs,
      retrieved_ids: input.retrieved_ids,
      presented_ids: [
        ...pgReceipt.acceptedPresented.map(
          c => `${prefixOf(c.objectType)}:${c.objectId}:v${c.objectRevision}`,
        ),
        ...l0Accepted,
      ],
      removed_at_gate_ids: [
        ...pgReceipt.filteredOut.map(
          f => `${prefixOf(f.candidate.objectType)}:${f.candidate.objectId}:v${f.candidate.objectRevision}`,
        ),
        ...l0Removed,
      ],
    }
    this.#exposuresByKey.set(`${input.tenant_id}|${input.query_id}|${input.context_pack_id}`, receipt)
    return receipt
  }

  /** @inheritdoc */
  getExposureReceipt(tenantId: string, queryId: string, contextPackId: string): Promise<ExposureReceipt | null> {
    return Promise.resolve(this.#exposuresByKey.get(`${tenantId}|${queryId}|${contextPackId}`) ?? null)
  }

  /** @inheritdoc */
  async saveGraphEdge(edge: GraphRelationEdge): Promise<void> {
    await this.#engine.auxiliary.createRelationEdge(this.#ctx(edge.tenant_id, [edge.namespace]), {
      edgeId: edge.edge_id,
      namespace: edge.namespace,
      sourceType: 'fact',
      sourceId: edge.source_id,
      targetType: 'fact',
      targetId: edge.target_id,
      relationType: edge.relation,
      validFrom: edge.valid_from ?? edge.recorded_from,
      validTo: edge.valid_to,
      epistemicStatus: edge.epistemic_status,
      weight: edge.weight,
    })
  }

  /** @inheritdoc */
  async listAuthorizedGraphEdges(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly GraphRelationEdge[]> {
    if (input.namespaces.length === 0) return []
    if (input.activeOnly === true) {
      const ctx = this.#ctx(input.tenant_id, input.namespaces)
      const rows = await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
        const res = await client.query<{
          edge_id: string
          namespace: string
          source_id: string
          target_id: string
          relation_type: GraphRelationEdge['relation']
          valid_from: Date | null
          valid_to: Date | null
          created_at: Date
          epistemic_status: GraphRelationEdge['epistemic_status']
          weight: number
        }>(
          `SELECT edge_id, namespace, source_id, target_id, relation_type,
                  valid_from, valid_to, created_at, epistemic_status, weight
           FROM memory.relation_edges
           WHERE tenant_id = $1
             AND namespace = ANY($2::text[])
             AND retention_status = 'active'
             AND valid_to IS NULL
             AND created_at <= $3::timestamptz
             AND epistemic_status NOT IN ('superseded', 'invalidated')`,
          [input.tenant_id, [...input.namespaces], input.recorded_time_cutoff],
        )
        return res.rows
      })
      return rows.map(e => ({
        edge_id: e.edge_id,
        tenant_id: input.tenant_id,
        namespace: parseQualifiedNamespace(e.namespace),
        source_id: e.source_id,
        target_id: e.target_id,
        relation: e.relation_type,
        valid_from: e.valid_from?.toISOString() ?? null,
        valid_to: e.valid_to?.toISOString() ?? null,
        recorded_from: e.created_at.toISOString(),
        recorded_to: null,
        epistemic_status: e.epistemic_status,
        retention_status: 'active',
        source_refs: [],
        weight: e.weight,
      }))
    }
    const validAt = input.valid_time.relation === 'at'
      ? (input.valid_time.at_utc ?? input.recorded_time_cutoff)
      : input.recorded_time_cutoff
    const subgraph = await this.#engine.auxiliary.queryAuthorizedSubgraph(this.#ctx(input.tenant_id, input.namespaces), {
      scopeIds: input.namespaces,
      validAt,
    })
    const combined = [...subgraph.propagationEdges, ...subgraph.counterEvidenceEdges]
    return combined.map(e => ({
      edge_id: e.edgeId,
      tenant_id: input.tenant_id,
      namespace: parseQualifiedNamespace(e.namespace),
      source_id: e.sourceId,
      target_id: e.targetId,
      relation: e.relationType,
      valid_from: null,
      valid_to: null,
      recorded_from: input.recorded_time_cutoff,
      recorded_to: null,
      epistemic_status: 'supported',
      retention_status: 'active',
      source_refs: [],
      weight: e.weight,
    }))
  }

  /** @inheritdoc */
  async getGraphProjection(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly center_id: string | null
    readonly max_hops: number
    readonly max_nodes: number
  }): Promise<GraphProjectionResult> {
    const edges = await this.listAuthorizedGraphEdges({
      tenant_id: input.tenant_id,
      namespaces: [input.namespace],
      valid_time: { relation: 'any' },
      recorded_time_cutoff: new Date().toISOString(),
    })
    const nodeIds = [...new Set(edges.flatMap(e => [e.source_id, e.target_id]))].slice(0, input.max_nodes)
    return {
      namespace: input.namespace,
      center_id: input.center_id,
      max_hops: input.max_hops,
      nodes: nodeIds.map(id => ({ id, kind: 'fact', label: id })),
      edges,
      truncated: false,
    }
  }

  /** @inheritdoc */
  async saveProcedure(procedure: ProceduralMemoryRecord): Promise<void> {
    this.#procedures.set(procedure.procedure_id, procedure)
    await this.#engine.auxiliary.createProcedure(this.#ctx(procedure.tenant_id, [procedure.namespace]), {
      procedureId: procedure.procedure_id,
      revision: procedure.revision,
      namespace: procedure.namespace,
      goalType: procedure.goal_type,
      title: procedure.goal_type,
      preconditions: procedure.preconditions,
      environmentFingerprint: procedure.environment_fingerprint,
      steps: procedure.steps,
      postconditions: procedure.postconditions,
      failureSignals: procedure.failure_signals,
      recovery: procedure.recovery,
      supportRuns: procedure.support_runs,
      counterexamples: procedure.counterexamples,
      validationStatus: procedure.validation_status === 'sandbox_validated' || procedure.validation_status === 'in_use'
        ? 'verified'
        : procedure.validation_status === 'deprecated'
          ? 'deprecated'
          : 'candidate',
      verifiedBy: procedure.validated_by_principal_id,
    })
  }

  /** @inheritdoc */
  listProcedures(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly goal_type?: string | undefined
    readonly environment_fingerprint?: string | undefined
    readonly include_unvalidated?: boolean | undefined
  }): Promise<readonly ProceduralMemoryRecord[]> {
    const nsSet = new Set(input.namespaces)
    return Promise.resolve(
      [...this.#procedures.values()].filter(
        p =>
          p.tenant_id === input.tenant_id
          && nsSet.has(p.namespace)
          && (input.goal_type === undefined || p.goal_type === input.goal_type)
          && (input.environment_fingerprint === undefined || p.environment_fingerprint === input.environment_fingerprint),
      ),
    )
  }

  /** @inheritdoc */
  async isFeedbackProcessed(tenantId: string, feedbackEventId: string, revision: number): Promise<boolean> {
    return this.#engine.conn.withTenantTransaction(this.#ctx(tenantId), async (client) => {
      const q = await client.query<{ found: number }>(
        'SELECT 1 AS found FROM memory.feedback_events WHERE tenant_id = $1 AND feedback_id = $2 AND revision = $3 LIMIT 1',
        [tenantId, feedbackEventId, revision],
      )
      return q.rows.length > 0
    })
  }

  /** @inheritdoc */
  async recordFeedbackEvent(event: FeedbackEvent): Promise<void> {
    await this.#engine.feedback.applyFeedback(this.#ctx(event.tenant_id, [event.namespace]), {
      feedbackId: event.feedback_event_id,
      revision: event.revision,
      scopeId: event.namespace,
      taskRunId: event.task_run_id,
      queryId: event.query_id,
      supersedesFeedbackId: event.supersedes_feedback_id ?? null,
      sourceType: event.feedback_source,
      taskOutcome: event.task_outcome,
      occurredAt: event.observed_at,
    })
  }

  async #resolveMemoryObjectMeta(
    tenantId: string,
    memoryId: string,
  ): Promise<{ readonly objectType: 'fact' | 'episode' | 'procedure'; readonly scopeId: string; readonly revision: number } | null> {
    return this.#engine.conn.withTenantTransaction(this.#ctx(tenantId), async (client) => {
      const res = await client.query<{
        object_type: string
        scope_id: string
        object_revision: string
      }>(
        `SELECT object_type, scope_id, object_revision
         FROM memory.memory_object_versions
         WHERE tenant_id = $1 AND object_id = $2
           AND object_type IN ('fact', 'episode', 'procedure')
         ORDER BY object_revision DESC
         LIMIT 1`,
        [tenantId, memoryId],
      )
      const row = res.rows[0]
      if (row === undefined) return null
      const objType = row.object_type === 'episode' || row.object_type === 'procedure' ? row.object_type : 'fact'
      return {
        objectType: objType,
        scopeId: row.scope_id,
        revision: Number(row.object_revision),
      }
    })
  }

  /** @inheritdoc */
  async getMemoryUtility(
    tenantId: string,
    memoryId: string,
    taskFamily: string,
    environmentVersion: string,
  ): Promise<MemoryUtilityRecord | null> {
    const meta = await this.#resolveMemoryObjectMeta(tenantId, memoryId)
    const memoryType = meta?.objectType ?? 'fact'
    const ctx = meta !== null ? this.#ctx(tenantId, [meta.scopeId]) : this.#ctx(tenantId)
    const row = await this.#engine.feedback.getMemoryUtility(ctx, {
      memoryType,
      memoryId,
      taskFamily,
      environmentVersion,
    })
    if (row === null || row.utilityEstimate === null) return null
    return {
      tenant_id: row.tenantId,
      memory_id: row.memoryId,
      task_family: row.taskFamily,
      environment_version: row.environmentVersion,
      feedback_count: row.observedFeedbackCount,
      utility_estimate: row.utilityEstimate,
      policy_version: row.policyVersion,
      updated_at: new Date().toISOString(),
    }
  }

  /** @inheritdoc */
  async saveMemoryUtility(record: MemoryUtilityRecord): Promise<void> {
    const meta = await this.#resolveMemoryObjectMeta(record.tenant_id, record.memory_id)
    if (meta === null) return
    await this.#engine.conn.withTenantTransaction(this.#ctx(record.tenant_id, [meta.scopeId]), async (client) => {
      await client.query(
        `INSERT INTO memory.memory_utility (
           tenant_id, memory_type, memory_id, task_family, environment_version,
           scope_id, observed_feedback_count, utility_estimate, policy_version, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz)
         ON CONFLICT (tenant_id, memory_type, memory_id, task_family, environment_version)
         DO UPDATE SET
           observed_feedback_count = EXCLUDED.observed_feedback_count,
           utility_estimate = EXCLUDED.utility_estimate,
           policy_version = EXCLUDED.policy_version,
           version = memory.memory_utility.version + 1,
           updated_at = EXCLUDED.updated_at`,
        [
          record.tenant_id,
          meta.objectType,
          record.memory_id,
          record.task_family,
          record.environment_version,
          meta.scopeId,
          Math.max(1, record.feedback_count),
          record.utility_estimate,
          record.policy_version,
          record.updated_at,
        ],
      )
    })
  }

  /** @inheritdoc */
  async listReviewHistory(tenantId: string, memoryId: string): Promise<readonly ReviewHistoryEntry[]> {
    const meta = await this.#resolveMemoryObjectMeta(tenantId, memoryId)
    const memoryType = meta?.objectType ?? 'fact'
    const ctx = meta !== null ? this.#ctx(tenantId, [meta.scopeId]) : this.#ctx(tenantId)
    const rows = await this.#engine.feedback.listReviewHistory(ctx, memoryType, memoryId)
    return rows.map(r => ({
      review_id: r.reviewId,
      revision: r.revision,
      superseded: !r.isActive,
      tenant_id: r.tenantId,
      memory_id: r.memoryId,
      rating: r.rating,
      state_version_before: r.stateVersionBefore,
      state_version_after: r.stateVersionAfter,
      reviewed_at: r.reviewedAt.toISOString(),
      feedback_ref: r.feedbackRef,
      algorithm_fingerprint: r.algorithmFingerprint,
      state_before: parseFsrsStateRecord(r.stateBefore, r.stateVersionBefore),
      state_after: parseFsrsStateRecord(r.stateAfter, r.stateVersionAfter),
    }))
  }

  /** @inheritdoc */
  async commitFsrsReview(input: {
    readonly tenant_id: string
    readonly memory_id: string
    readonly expected_state_version: number
    readonly new_state: FsrsMemoryState
    readonly entry: ReviewHistoryEntry
  }): Promise<void> {
    const meta = await this.#resolveMemoryObjectMeta(input.tenant_id, input.memory_id)
    if (meta === null) return
    const ctx = this.#ctx(input.tenant_id, [meta.scopeId])
    const serializedState = {
      algorithm: input.new_state.algorithm,
      stability_days: input.new_state.stability_days,
      difficulty: input.new_state.difficulty,
      last_reviewed_at: input.new_state.last_reviewed_at,
      state_version: input.new_state.state_version,
      parameter_hash: input.new_state.parameter_hash,
    }
    if (meta.objectType === 'fact') {
      const hist = await this.#engine.facts.getFactHistory(ctx, input.memory_id)
      const latest = hist.at(-1)
      if (latest !== undefined) {
        const expectedVer = input.expected_state_version === 0 ? latest.fsrsVersion : input.expected_state_version
        await this.#engine.facts.updateFsrsStateCas(ctx, {
          factId: input.memory_id,
          revision: latest.revision,
          expectedFsrsVersion: expectedVer,
          newFsrsState: serializedState,
        })
      }
    }
    await this.#engine.conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `INSERT INTO memory.review_history (
           tenant_id, review_id, revision, scope_id, memory_type, memory_id,
           state_version_before, state_version_after, rating, reviewed_at,
           feedback_ref, feedback_revision, algorithm_fingerprint,
           state_before, state_after, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11, 1, $12, $13::jsonb, $14::jsonb, true)
         ON CONFLICT (tenant_id, review_id, revision) DO NOTHING`,
        [
          input.tenant_id,
          input.entry.review_id,
          input.entry.revision,
          meta.scopeId,
          meta.objectType,
          input.memory_id,
          input.entry.state_version_before,
          input.entry.state_version_after,
          input.entry.rating,
          input.entry.reviewed_at,
          input.entry.feedback_ref,
          input.entry.algorithm_fingerprint,
          JSON.stringify(input.entry.state_before),
          JSON.stringify(input.entry.state_after),
        ],
      )
    })
  }

  /** @inheritdoc */
  async getFsrsState(tenantId: string, memoryId: string): Promise<FsrsMemoryState | null> {
    const hist = await this.#engine.facts.getFactHistory(this.#ctx(tenantId), memoryId)
    const latest = hist.at(-1)
    if (latest?.fsrsState == null) return null
    const raw = latest.fsrsState
    if (typeof raw['stability_days'] !== 'number' || typeof raw['difficulty'] !== 'number') return null
    return {
      algorithm: raw['algorithm'] === 'FSRS-7' ? 'FSRS-7' : 'FSRS-6',
      stability_days: raw['stability_days'],
      difficulty: raw['difficulty'],
      last_reviewed_at: typeof raw['last_reviewed_at'] === 'string' ? raw['last_reviewed_at'] : null,
      state_version: latest.fsrsVersion,
      parameter_hash: typeof raw['parameter_hash'] === 'string' ? raw['parameter_hash'] : '',
    }
  }

  /** @inheritdoc */
  async enqueueJob(
    job: Omit<MemoryJobRecord, 'job_id' | 'attempts' | 'fence' | 'leased_until' | 'lease_owner' | 'result_ref'>,
  ): Promise<MemoryJobRecord> {
    const scopeId = typeof job.payload['namespace'] === 'string' ? job.payload['namespace'] : 'project:default'
    const { job: rec } = await this.#engine.jobs.enqueue(this.#ctx(job.tenant_id, [scopeId]), {
      scopeId,
      jobType: job.job_type,
      idempotencyKey: job.idempotency_key,
      payload: job.payload,
      availableAt: new Date(job.available_at),
    })
    return {
      tenant_id: rec.tenantId,
      job_id: rec.jobId,
      job_type: job.job_type,
      idempotency_key: rec.idempotencyKey,
      payload: rec.payload,
      status: rec.status,
      available_at: rec.availableAt.toISOString(),
      leased_until: rec.leasedUntil?.toISOString() ?? null,
      lease_owner: rec.leaseOwner,
      fence: rec.fence,
      attempts: rec.attempts,
      result_ref: rec.resultRef,
      ...(rec.lastError === null ? {} : { last_error: rec.lastError }),
    }
  }

  /** @inheritdoc */
  async getJob(tenantId: string, jobId: string): Promise<MemoryJobRecord | null> {
    const rec = await this.#engine.jobs.getJob(this.#ctx(tenantId), jobId)
    if (rec === null) return null
    return {
      tenant_id: rec.tenantId,
      job_id: rec.jobId,
      job_type: parseJobType(rec.jobType),
      idempotency_key: rec.idempotencyKey,
      payload: rec.payload,
      status: rec.status,
      available_at: rec.availableAt.toISOString(),
      leased_until: rec.leasedUntil?.toISOString() ?? null,
      lease_owner: rec.leaseOwner,
      fence: rec.fence,
      attempts: rec.attempts,
      result_ref: rec.resultRef,
      ...(rec.lastError === null ? {} : { last_error: rec.lastError }),
    }
  }

  /** @inheritdoc */
  async setRetentionStatus(tenantId: string, memoryId: string, status: 'active' | 'archived'): Promise<void> {
    await this.#engine.conn.withTenantTransaction(this.#ctx(tenantId), async (client) => {
      await client.query(
        'UPDATE memory.fact_versions SET retention_status = $3 WHERE tenant_id = $1 AND fact_id = $2',
        [tenantId, memoryId, status],
      )
      await client.query(
        'UPDATE memory.episodes SET retention_status = $3 WHERE tenant_id = $1 AND episode_id = $2',
        [tenantId, memoryId, status],
      )
    })
  }

  /** @inheritdoc */
  async executeDeletionClosure(input: {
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
  }> {
    const targets = input.delete_entire_namespace
      ? [{ scopeId: input.namespace, targetType: 'scope' as const, targetId: input.namespace }]
      : [
        ...input.observation_ids.map(id => ({ scopeId: input.namespace, targetType: 'observation' as const, targetId: id })),
        ...input.episode_ids.map(id => ({ scopeId: input.namespace, targetType: 'episode' as const, targetId: id })),
        ...input.fact_ids.map(id => ({ scopeId: input.namespace, targetType: 'fact' as const, targetId: id })),
      ]
    const receipt = await this.#engine.deletion.executeDeletion(this.#ctx(input.tenant_id, [input.namespace]), {
      authorizedRequestId: input.request_id,
      targets,
    })
    const epoch = receipt.deletionEpochs[input.namespace] ?? 1
    const purgedL0 = await this.#engine.conn.withTenantTransaction(
      this.#ctx(input.tenant_id, [input.namespace]),
      async (client) => {
        const pRes = await client.query<{ target_id: string }>(
          `SELECT target_id FROM memory.layer0_tombstones
           WHERE tenant_id = $1 AND scope_id = $2 AND target_type = 'passage' AND deletion_epoch = $3`,
          [input.tenant_id, input.namespace, epoch],
        )
        const tRes = await client.query<{ target_id: string }>(
          `SELECT target_id FROM memory.layer0_tombstones
           WHERE tenant_id = $1 AND scope_id = $2 AND target_type = 'trajectory' AND deletion_epoch = $3`,
          [input.tenant_id, input.namespace, epoch],
        )
        const mcRes = await client.query<{ target_id: string }>(
          `SELECT target_id FROM memory.v3_tombstones
           WHERE tenant_id = $1 AND scope_id = $2 AND target_type = 'memcell' AND deletion_epoch = $3`,
          [input.tenant_id, input.namespace, epoch],
        )
        const mmRes = await client.query<{ target_id: string }>(
          `SELECT target_id FROM memory.v3_tombstones
           WHERE tenant_id = $1 AND scope_id = $2 AND target_type = 'mental_model' AND deletion_epoch = $3`,
          [input.tenant_id, input.namespace, epoch],
        )
        return {
          passageIds: pRes.rows.map(r => r.target_id),
          trajectoryIds: tRes.rows.map(r => r.target_id),
          memcellIds: mcRes.rows.map(r => r.target_id),
          mentalModelIds: mmRes.rows.map(r => r.target_id),
        }
      },
    )
    return {
      deletion_epoch: epoch,
      closure: {
        root_ids: [...input.observation_ids, ...input.episode_ids, ...input.fact_ids],
        observation_ids: input.observation_ids,
        episode_ids: input.episode_ids,
        chunk_ids: [],
        passage_ids: purgedL0.passageIds,
        trajectory_ids: purgedL0.trajectoryIds,
        memcell_ids: purgedL0.memcellIds,
        mental_model_ids: purgedL0.mentalModelIds,
        fact_ids_to_purge: input.fact_ids,
        fact_ids_to_revalidate: receipt.revalidatedFactIds,
        relation_edge_ids: [],
        cache_keys_invalidated: receipt.purgedCounts['modelRunsCache'] ?? receipt.purgedCounts['model_runs_cache'] ?? 0,
      },
      cancelled_job_ids: [],
      revalidated_fact_ids: receipt.revalidatedFactIds,
    }
  }

  /** @inheritdoc */
  async areAnyTombstoned(tenantId: string, ids: readonly string[]): Promise<boolean> {
    if (ids.length === 0) return false
    return this.#engine.conn.withTenantTransaction(this.#ctx(tenantId), async (client) => {
      const q = await client.query<{ found: number }>(
        `SELECT 1 AS found FROM memory.tombstones WHERE tenant_id = $1 AND target_id = ANY($2::text[])
         UNION ALL
         SELECT 1 AS found FROM memory.layer0_tombstones WHERE tenant_id = $1 AND target_id = ANY($2::text[])
         UNION ALL
         SELECT 1 AS found FROM memory.v3_tombstones WHERE tenant_id = $1 AND target_id = ANY($2::text[])
         LIMIT 1`,
        [tenantId, ids],
      )
      return q.rows.length > 0
    })
  }

  /** @inheritdoc */
  async recordModelRun(run: ModelRunRecord): Promise<void> {
    await this.#engine.auxiliary.recordModelRun(this.#ctx(run.tenant_id), {
      modelRunId: run.run_id,
      taskType: run.task_type,
      modelId: run.model_id,
      modelRevision: run.model_revision,
      servedName: run.served_name,
      runtimeImageDigest: 'local-runtime',
      promptVersion: run.prompt_version,
      schemaVersion: run.schema_version,
      inputSourceIds: run.input_source_ids,
      inputHash: run.input_hash,
      temperature: run.temperature,
      maxOutputTokens: run.max_output_tokens,
      attempt: run.attempt,
      status: run.status,
      validationStatus: run.validation_status,
      usage: run.usage,
      latencyMs: run.latency_ms,
      cacheHit: run.cache_hit,
    })
  }

  /** @inheritdoc */
  async getWatermarks(tenantId: string, namespace: QualifiedNamespace): Promise<WatermarkSnapshot> {
    const scope = await this.#engine.scopes.ensureScope(this.#ctx(tenantId), {
      scopeId: namespace,
      namespaceKind: namespaceKindOf(namespace),
    })
    const ctx = this.#ctx(tenantId, [namespace])
    const [bm25Vec, denseVec] = await Promise.all([
      this.#engine.projections.getWatermarkVector(ctx, 'bm25', [namespace]),
      this.#engine.projections.getWatermarkVector(ctx, 'dense', [namespace]),
    ])
    const indexWatermark = Math.min(bm25Vec[namespace] ?? 0, denseVec[namespace] ?? 0)
    return {
      namespace,
      committed_sequence: scope.nextLogPosition,
      namespace_log_position: scope.nextLogPosition,
      knowledge_watermark: scope.nextLogPosition,
      index_watermark: indexWatermark,
    }
  }

  /** @inheritdoc */
  async commitRawPassages(input: CommitRawPassagesInput): Promise<CommitRawPassagesResult> {
    try {
      await this.#engine.scopes.ensureScope(this.#ctx(input.tenant_id), {
        scopeId: input.namespace,
        namespaceKind: namespaceKindOf(input.namespace),
      })
      const res = await this.#engine.passages.commitRawPassages(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        observationId: input.observation_id,
        passages: input.passages.map(p => ({
          passageId: p.passage_id,
          sessionId: p.session_id,
          sequence: p.sequence,
          passageOrdinal: p.passage_ordinal,
          startCodePoint: p.start_code_point,
          endCodePoint: p.end_code_point,
          charStart: p.char_start,
          charEnd: p.char_end,
          speakerId: p.speaker_id,
          speakerRole: p.speaker_role,
          sourceKind: p.source_kind,
          epistemicRole: p.epistemic_role,
          eventTime: p.event_time,
          recordedAt: p.recorded_at,
          resolvedTimeAnchors: p.resolved_time_anchors,
          text: p.text,
          indexedText: p.indexed_text,
          contentHash: p.content_hash,
          retentionStatus: p.retention_status,
          embeddingSpaceId: p.embedding_space_id,
          ...(p.embedding_model_fingerprint === undefined ? {} : { embeddingModelFingerprint: p.embedding_model_fingerprint }),
          ...(p.embedding_vector === undefined ? {} : { embeddingVector: p.embedding_vector }),
          createdAt: p.created_at,
        })),
      })
      return {
        committed: res.committed.map(mapPgPassageRow),
        inserted_count: res.insertedCount,
        dedup_count: res.dedupCount,
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async upsertPassageEmbeddings(input: UpsertPassageEmbeddingsInput): Promise<number> {
    try {
      return await this.#engine.passages.upsertPassageEmbeddings(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        embeddingSpaceId: input.embedding_space_id,
        modelFingerprint: input.model_fingerprint,
        embeddings: input.embeddings.map(e => ({ passageId: e.passage_id, vector: e.vector })),
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchPassagesBm25(input: PassageBm25SearchInput): Promise<readonly PassageSearchHit[]> {
    try {
      const hits = await this.#engine.passages.searchPassagesBm25(this.#ctx(input.tenant_id, input.namespaces), {
        query: input.query,
        scopeIds: input.namespaces,
        ...(input.session_id === undefined ? {} : { sessionId: input.session_id }),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      const out: PassageSearchHit[] = []
      for (const h of hits) {
        const passage = mapPgPassageRow(h.passage)
        if (!isPgPassageTimeVisible(passage, input.valid_time, input.recorded_time_cutoff)) continue
        out.push({
          memory_version_id: `L0:${passage.passage_id}:v1`,
          passage_id: passage.passage_id,
          observation_id: passage.observation_id,
          session_id: passage.session_id,
          sequence: passage.sequence,
          passage_ordinal: passage.passage_ordinal,
          namespace: passage.namespace,
          raw_score: h.score,
          rank: out.length + 1,
          passage,
        })
      }
      return out
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchPassagesDense(input: PassageDenseSearchInput): Promise<readonly PassageSearchHit[]> {
    try {
      const hits = await this.#engine.passages.searchPassagesDense(this.#ctx(input.tenant_id, input.namespaces), {
        embeddingSpaceId: input.embedding_space_id,
        queryVector: input.query_vector,
        scopeIds: input.namespaces,
        ...(input.session_id === undefined ? {} : { sessionId: input.session_id }),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      const out: PassageSearchHit[] = []
      for (const h of hits) {
        const passage = mapPgPassageRow(h.passage)
        if (!isPgPassageTimeVisible(passage, input.valid_time, input.recorded_time_cutoff)) continue
        out.push({
          memory_version_id: `L0:${passage.passage_id}:v1`,
          passage_id: passage.passage_id,
          observation_id: passage.observation_id,
          session_id: passage.session_id,
          sequence: passage.sequence,
          passage_ordinal: passage.passage_ordinal,
          namespace: passage.namespace,
          raw_score: h.score,
          rank: out.length + 1,
          passage,
        })
      }
      return out
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getPassagesByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    passageIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly RawPassageRecord[]> {
    try {
      const rows = await this.#engine.passages.getPassagesByIds(
        this.#ctx(tenantId, namespaces),
        namespaces,
        passageIds,
        recordedTimeCutoff,
      )
      return rows.map(mapPgPassageRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async fetchPassageNeighborWindow(input: FetchPassageWindowInput): Promise<readonly RawPassageRecord[]> {
    try {
      const rows = await this.#engine.passages.fetchPassageNeighborWindow(
        this.#ctx(input.tenant_id, [input.namespace]),
        {
          namespace: input.namespace,
          sessionId: input.session_id,
          centerSequence: input.center_sequence,
          windowRadius: input.window_radius,
          recordedAt: input.recorded_time_cutoff,
          maxPassages: input.max_passages,
        },
      )
      return rows.map(mapPgPassageRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async saveTrajectory(record: TrajectoryRecord): Promise<{ readonly trajectory_id: string; readonly dedup_hit: boolean }> {
    try {
      await this.#engine.scopes.ensureScope(this.#ctx(record.tenant_id), {
        scopeId: record.namespace,
        namespaceKind: namespaceKindOf(record.namespace),
      })
      const res = await this.#engine.passages.saveTrajectory(this.#ctx(record.tenant_id, [record.namespace]), {
        trajectoryId: record.trajectory_id,
        namespace: record.namespace,
        observationId: record.observation_id,
        episodeId: record.episode_id,
        sessionId: record.session_id,
        sequence: record.sequence,
        environmentId: record.environment_id,
        domain: record.domain,
        goal: record.goal,
        stateBefore: record.state_before,
        actionTaken: record.action_taken,
        stateAfter: record.state_after,
        outcome: record.outcome,
        pitfallOrConstraint: record.pitfall_or_constraint,
        preconditions: record.preconditions,
        sourceRefs: record.source_refs,
        contentHash: record.content_hash,
        retentionStatus: record.retention_status,
        eventTime: record.event_time,
        recordedAt: record.recorded_at,
      })
      return { trajectory_id: res.trajectoryId, dedup_hit: res.dedupHit }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchTrajectories(input: TrajectorySearchInput): Promise<readonly TrajectoryRecord[]> {
    try {
      const rows = await this.#engine.passages.searchTrajectories(this.#ctx(input.tenant_id, input.namespaces), {
        scopeIds: input.namespaces,
        query: input.query,
        ...(input.environment_id === undefined ? {} : { environmentId: input.environment_id }),
        ...(input.domain === undefined ? {} : { domain: input.domain }),
        ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
        ...(input.preconditions === undefined ? {} : { preconditions: input.preconditions }),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      return rows.map(mapPgTrajectoryRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async commitMemCell(record: MemCellRecord): Promise<CommitMemCellResult> {
    try {
      await this.#engine.scopes.ensureScope(this.#ctx(record.tenant_id), {
        scopeId: record.namespace,
        namespaceKind: namespaceKindOf(record.namespace),
      })
      const res = await this.#engine.v3.commitMemCell(this.#ctx(record.tenant_id, [record.namespace]), {
        memcellId: record.memcell_id,
        namespace: record.namespace,
        sessionId: record.session_id,
        seqStart: record.seq_start,
        seqEnd: record.seq_end,
        observationIds: record.observation_ids,
        sourceEventIds: record.source_event_ids,
        timeStart: record.time_start,
        timeEnd: record.time_end,
        text: record.text,
        contentHash: record.content_hash,
        retentionStatus: record.retention_status,
        embeddingSpaceId: record.embedding_space_id,
        embeddingModelFingerprint: record.embedding_model_fingerprint ?? null,
        ...(record.embedding_vector === undefined ? {} : { embeddingVector: record.embedding_vector }),
        createdAt: record.created_at,
      })
      return { memcell: mapPgMemCellRow(res.memcell), dedup_hit: res.dedupHit }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async upsertMemCellEmbeddings(input: UpsertMemCellEmbeddingsInput): Promise<number> {
    try {
      return await this.#engine.v3.upsertMemCellEmbeddings(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        embeddingSpaceId: input.embedding_space_id,
        modelFingerprint: input.model_fingerprint,
        embeddings: input.embeddings.map(e => ({ memcellId: e.memcell_id, vector: e.vector })),
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchMemCellsBm25(input: MemCellBm25SearchInput): Promise<readonly MemCellSearchHit[]> {
    try {
      const hits = await this.#engine.v3.searchMemCellsBm25(this.#ctx(input.tenant_id, input.namespaces), {
        query: input.query,
        scopeIds: input.namespaces,
        ...(input.session_id === undefined ? {} : { sessionId: input.session_id }),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      const out: MemCellSearchHit[] = []
      for (const h of hits) {
        const mapped = mapPgMemCellRow(h.memcell)
        if (!isMemCellVisibleInTime(mapped, input.valid_time, input.recorded_time_cutoff)) continue
        out.push({
          memory_version_id: `MC:${mapped.memcell_id}:v1`,
          memcell_id: mapped.memcell_id,
          session_id: mapped.session_id,
          seq_start: mapped.seq_start,
          seq_end: mapped.seq_end,
          namespace: mapped.namespace,
          raw_score: h.score,
          rank: out.length + 1,
          memcell: mapped,
        })
      }
      return out
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchMemCellsDense(input: MemCellDenseSearchInput): Promise<readonly MemCellSearchHit[]> {
    try {
      const hits = await this.#engine.v3.searchMemCellsDense(this.#ctx(input.tenant_id, input.namespaces), {
        embeddingSpaceId: input.embedding_space_id,
        queryVector: input.query_vector,
        scopeIds: input.namespaces,
        ...(input.session_id === undefined ? {} : { sessionId: input.session_id }),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      const out: MemCellSearchHit[] = []
      for (const h of hits) {
        const mapped = mapPgMemCellRow(h.memcell)
        if (!isMemCellVisibleInTime(mapped, input.valid_time, input.recorded_time_cutoff)) continue
        out.push({
          memory_version_id: `MC:${mapped.memcell_id}:v1`,
          memcell_id: mapped.memcell_id,
          session_id: mapped.session_id,
          seq_start: mapped.seq_start,
          seq_end: mapped.seq_end,
          namespace: mapped.namespace,
          raw_score: h.score,
          rank: out.length + 1,
          memcell: mapped,
        })
      }
      return out
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getMemCellsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memcellIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly MemCellRecord[]> {
    try {
      const rows = await this.#engine.v3.getMemCellsByIds(
        this.#ctx(tenantId, namespaces),
        namespaces,
        memcellIds,
        recordedTimeCutoff,
      )
      return rows.map(mapPgMemCellRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async upsertMentalModel(record: MentalModelRecord): Promise<MentalModelRecord> {
    try {
      await this.#engine.scopes.ensureScope(this.#ctx(record.tenant_id), {
        scopeId: record.namespace,
        namespaceKind: namespaceKindOf(record.namespace),
      })
      const row = await this.#engine.v3.upsertMentalModel(this.#ctx(record.tenant_id, [record.namespace]), {
        modelId: record.model_id,
        namespace: record.namespace,
        modelKey: record.model_key,
        modelKind: record.model_kind,
        title: record.title,
        content: record.content,
        sourceFactIds: record.source_fact_ids,
        sourceMemcellIds: record.source_memcell_ids,
        sourceObservationIds: record.source_observation_ids,
        version: record.version,
        dirty: record.dirty,
        contentHash: record.content_hash,
        embeddingSpaceId: record.embedding_space_id,
        ...(record.embedding_vector === undefined ? {} : { embeddingVector: record.embedding_vector }),
        updatedAt: record.updated_at,
      })
      return mapPgMentalModelRow(row)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async listMentalModels(input: ListMentalModelsInput): Promise<readonly MentalModelRecord[]> {
    try {
      const rows = await this.#engine.v3.listMentalModels(this.#ctx(input.tenant_id, input.namespaces), {
        scopeIds: input.namespaces,
        ...(input.model_kind === undefined ? {} : { modelKind: input.model_kind }),
        ...(input.model_key === undefined ? {} : { modelKey: input.model_key }),
        ...(input.dirty_only === undefined ? {} : { dirtyOnly: input.dirty_only }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })
      return rows.map(mapPgMentalModelRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchMentalModelsBm25(input: MentalModelBm25SearchInput): Promise<readonly MentalModelSearchHit[]> {
    try {
      const hits = await this.#engine.v3.searchMentalModelsBm25(this.#ctx(input.tenant_id, input.namespaces), {
        query: input.query,
        scopeIds: input.namespaces,
        ...(input.model_kind === undefined ? {} : { modelKind: input.model_kind }),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      return hits.map((h) => {
        const mapped = mapPgMentalModelRow(h.model)
        return {
          memory_version_id: `MM:${mapped.model_id}:v1`,
          model_id: mapped.model_id,
          model_key: mapped.model_key,
          model_kind: mapped.model_kind,
          namespace: mapped.namespace,
          raw_score: h.score,
          rank: h.rank,
          model: mapped,
        }
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchMentalModelsDense(input: MentalModelDenseSearchInput): Promise<readonly MentalModelSearchHit[]> {
    try {
      const hits = await this.#engine.v3.searchMentalModelsDense(this.#ctx(input.tenant_id, input.namespaces), {
        embeddingSpaceId: input.embedding_space_id,
        queryVector: input.query_vector,
        scopeIds: input.namespaces,
        ...(input.model_kind === undefined ? {} : { modelKind: input.model_kind }),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      return hits.map((h) => {
        const mapped = mapPgMentalModelRow(h.model)
        return {
          memory_version_id: `MM:${mapped.model_id}:v1`,
          model_id: mapped.model_id,
          model_key: mapped.model_key,
          model_kind: mapped.model_kind,
          namespace: mapped.namespace,
          raw_score: h.score,
          rank: h.rank,
          model: mapped,
        }
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async markMentalModelsDirtyForSources(input: MarkMentalModelsDirtyInput): Promise<number> {
    try {
      return await this.#engine.v3.markMentalModelsDirtyForSources(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        ...(input.fact_ids === undefined ? {} : { factIds: input.fact_ids }),
        ...(input.memcell_ids === undefined ? {} : { memcellIds: input.memcell_ids }),
        ...(input.observation_ids === undefined ? {} : { observationIds: input.observation_ids }),
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async invalidateGraphEdges(input: InvalidateGraphEdgesInput): Promise<number> {
    try {
      return await this.#engine.v3.invalidateGraphEdges(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        sourceId: input.source_id,
        ...(input.relation === undefined ? {} : { relation: input.relation }),
        validTo: input.valid_to,
        nowIso: input.now_iso,
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async checkHealth(): Promise<{
    readonly ready: boolean
    readonly latency_ms: number
    readonly detail: string
    readonly index_ready: boolean
  }> {
    const t0 = Date.now()
    const report = await this.#engine.healthReady()
    return {
      ready: report.ready,
      latency_ms: Date.now() - t0,
      detail: report.ready ? `pg=${report.serverVersion}` : `missing=${report.missingRequirements.join(',')}`,
      index_ready: report.extensions['pg_search'] !== undefined && report.extensions['vector'] !== undefined,
    }
  }
}
