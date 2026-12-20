/**
 * Real PostgreSQL + pgvector + ParadeDB BM25 adapter binding {@link MemoryStoragePort}
 * directly to `@moonweaveai/orsus-experimental-memory-pg` (`PgMemoryEngine`).
 * Runs over pure-JS `pg` with RLS transaction-local tenant binding across all 6 OS×Arch targets.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/pg-storage
 */

import { randomUUID } from 'node:crypto'
import {
  commitWorkingState,
  createObservationCitationResolver,
  isQualifiedNamespace,
  isSceneCueProjection,
  isMultimodalRefArray,
  isReaderEvidenceReceipt,
  timelineSourcesFit,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import type { EntityAliasResult, EntityAliasRow, ReaderFeedbackEffects } from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  asPgDatabaseError,
  computeContentSha256,
  AuthorizationError,
  ConflictError,
  type ContextPackExposureReceipt,
  type ContextPackReader,
  type ConsolidationFactAction,
  type FactVersionRecord as PgFactVersionRecord,
  DeletionEpochConflictError,
  ObservationIdentityConflictError,
  type MemoryObjectType,
  type ObservationRecord as PgObservationRecord,
  type PgMemCellRow,
  type PgMemoryEngine,
  type PgMentalModelRow,
  type PgUpsertMentalModelInput,
  type PgRawPassageRow,
  type PgTrajectoryRow,
  type PgV9CommitEpisodeInput,
  type PgV9EntityIncidenceRow,
  type PgV9EpisodeRow,
  type PgV9IncidenceMatch,
  type PgV9ReconcileActionInput,
  type PgV9SourceRef,
  type PgV9SynthesisRow,
  type PgV9UnifiedHit,
  type ReadLinearizationRequest,
  type SearchCandidateHit,
  type TenantContext,
  type WorkingStateRecord as PgWorkingStateRecord,
  ValidationError,
} from '@moonweaveai/orsus-experimental-memory-pg'
import type { FactControlRead, FactControlSnapshot, FactControlWrite } from '@moonweaveai/orsus-experimental-memory-embedded'
import { MemoryPipelineError } from '../errors.ts'
import type { ManagedEmbeddingSpace } from '@moonweaveai/orsus-experimental-memory-models'
import { retainCorroboratedPreviousRevision } from '../ports.ts'
import type {
  AdjacentMemCellsInput,
  AtomicConsolidationCommitInput,
  AtomicIngestCommitInput,
  AtomicIngestCommitResult,
  CommitMemCellResult,
  RetainMemCellFence,
  RetainScopeFence,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  CompleteMemoryStoragePort,
  ConsolidatedFactVersion,
  RetainFallbackCommitResult,
  FactByIdReadOptions,
  FetchPassageWindowInput,
  InvalidateGraphEdgesInput,
  ListActiveFactsBySubjectInput,
  ListMentalModelsInput,
  MentalModelWriteFence,
  MarkMemCellsSupersededInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellSearchHit,
  MemoryStoragePort,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelSearchHit,
  PassageBm25SearchInput,
  SourcePassageLookupInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  StorageSearchHit,
  StorageBm25SearchInput,
  StorageDenseSearchInput,
  TimeRangeSearchInput,
  TimeRangeSearchResult,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  SourceEmbeddingPageInput,
  SourceEmbeddingPageRow,
  UpsertPassageEmbeddingsInput,
  V9ActiveConsolidationGraph,
  V9CommitWindowInput,
  V9CommitWindowResult,
  V9EligibleIncidenceMatch,
  V9EntityIncidenceRecord,
  V9EpisodeRecord,
  V9ListEligibleIncidencesInput,
  V9ReconcileCommitAction,
  V9SynthesisRecord,
  V9TemporalWindow,
  V9UnifiedBm25SearchInput,
  V9UnifiedDenseSearchInput,
  V9UnifiedStorageHit,
  V9UnifiedTemporalSearchInput,
  V9UpsertSynthesisInput,
} from '../ports.ts'
import type {
  DeletionClosure,
  EpisodeChunk,
  EpisodeRecord,
  EpistemicSpeakerRole,
  ExposureReceipt,
  ExposureReceiptReader,
  FactVersionRecord,
  FeedbackEvent,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  MemCellRecord,
  EnqueueMemoryJobInput,
  MemoryJobRecord,
  MemoryUtilityRecord,
  MentalModelRecord,
  ModelRunRecord,
  ObservationRecord,
  RetainCheckpoint,
  RetainWindowSourceReceipt,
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
} from '../types.ts'
import { isFactBitemporallyVisible, isPassageBitemporallyVisible, passageEventBounds, sha256Hex } from '../utils.ts'
import {
  episodeCandidate,
  factCandidate,
  memcellSearchHit,
  mentalModelSearchHit,
  passageSearchHit,
  unrankedCandidateScores,
} from './retrieval-records.ts'

function parseQualifiedNamespace(value: string): QualifiedNamespace {
  if (isQualifiedNamespace(value)) return value
  const reason = value.indexOf(':') <= 0 ? 'Invalid qualified namespace' : 'Unsupported namespace prefix in'
  throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `${reason} "${value}"` })
}

function pgContextPackReader(reader: ExposureReceiptReader): ContextPackReader {
  return { principalId: reader.principal_id, actorType: reader.actor_type, primaryScopeId: reader.namespace }
}

function mapPgContextPackReceipt(receipt: ContextPackExposureReceipt): ExposureReceipt {
  if (receipt.readerEvidence != null && !isReaderEvidenceReceipt(receipt.readerEvidence)) {
    throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'Stored Context Pack reader evidence is invalid' })
  }
  return {
    exposure_receipt_id: receipt.receiptId,
    query_id: receipt.queryId,
    context_pack_id: receipt.contextPackId,
    linearized_at: receipt.linearizedAt.toISOString(),
    scope_epochs: receipt.scopeEpochs,
    retrieved_ids: receipt.retrievedIds,
    presented_ids: receipt.presentedIds,
    reader_presented_ids: receipt.readerPresentedIds,
    reader_evidence: receipt.readerEvidence ?? undefined,
    removed_at_gate_ids: receipt.removedIds,
  }
}

function parseCandidateVersionId(vid: string) {
  const [, prefix, objectId, encodedRevision] = /^(F|E|P|O|L0|L1|L2|L3|T|MC|MM):(.+):v([1-9]\d*)$/u.exec(vid) ?? []
  const revision = Number(encodedRevision)
  return prefix !== undefined && objectId !== undefined && Number.isSafeInteger(revision)
    ? { vid, prefix, objectId, revision }
    : undefined
}

function parseV9SpeakerRole(role: string | undefined): EpistemicSpeakerRole | undefined {
  switch (role) {
    case 'user_stated':
    case 'assistant_suggested':
    case 'tool_observed':
    case 'system_declared':
    case 'external_quoted':
      return role
    default:
      return undefined
  }
}

function toPgV9SourceRef(ref: SourceRef): PgV9SourceRef {
  return {
    observationId: ref.observation_id,
    ...(ref.passage_id === undefined ? {} : { passageId: ref.passage_id }),
    start: ref.start,
    end: ref.end,
    sourceContentHash: ref.source_content_hash,
    ...(ref.source_coordinate_space === undefined ? {} : { sourceCoordinateSpace: ref.source_coordinate_space }),
    ...(ref.original_source_id === undefined ? {} : { originalSourceId: ref.original_source_id }),
    ...(ref.evidence_family_id === undefined ? {} : { evidenceFamilyId: ref.evidence_family_id }),
    ...(ref.derivation_groups === undefined ? {} : {
      derivationGroups: ref.derivation_groups.map(g => ({ id: g.id, memberCount: g.member_count })),
    }),
  }
}

function fromPgV9SourceRef(ref: PgV9SourceRef): SourceRef {
  return {
    observation_id: ref.observationId,
    ...(ref.passageId === undefined ? {} : { passage_id: ref.passageId }),
    start: ref.start,
    end: ref.end,
    source_content_hash: ref.sourceContentHash,
    ...(ref.sourceCoordinateSpace === undefined ? {} : { source_coordinate_space: ref.sourceCoordinateSpace }),
    ...(ref.originalSourceId === undefined ? {} : { original_source_id: ref.originalSourceId }),
    ...(ref.evidenceFamilyId === undefined ? {} : { evidence_family_id: ref.evidenceFamilyId }),
    ...(ref.derivationGroups === undefined ? {} : {
      derivation_groups: ref.derivationGroups.map(g => ({ id: g.id, member_count: g.memberCount })),
    }),
  }
}

function mapPgV9EpisodeRow(row: PgV9EpisodeRow): V9EpisodeRecord {
  return {
    episode_id: row.episodeId,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    session_id: row.sessionId,
    seq_start: row.seqStart,
    seq_end: row.seqEnd,
    valid_from: row.validFrom.toISOString(),
    valid_to: row.validTo?.toISOString() ?? null,
    recorded_from: row.recordedFrom.toISOString(),
    recorded_to: row.recordedTo?.toISOString() ?? null,
    narrative_text: row.narrativeText,
    support_groups: row.supportGroups.map(group => group.map(fromPgV9SourceRef)),
    community_key: row.communityKey,
    retention_status: row.retentionStatus,
    content_sha256: row.contentSha256,
    ...(row.trust === undefined ? {} : { trust: row.trust }),
  }
}

function mapPgV9IncidenceRow(row: PgV9EntityIncidenceRow): V9EntityIncidenceRecord {
  return {
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    entity_norm: row.entityNorm,
    entity_display: row.entityDisplay,
    fact_version_id: row.factVersionId,
    fact_id: row.factId,
    revision: row.revision,
    relation_label: row.relationLabel,
    endpoint_role: row.endpointRole,
    valid_from: row.validFrom.toISOString(),
    valid_to: row.validTo?.toISOString() ?? null,
    recorded_from: row.recordedFrom.toISOString(),
    recorded_to: row.recordedTo?.toISOString() ?? null,
    retention_status: row.retentionStatus,
  }
}

function mapPgV9SynthesisRow(row: PgV9SynthesisRow): V9SynthesisRecord {
  return {
    synthesis_id: row.synthesisId,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    community_key: row.communityKey,
    revision: row.revision,
    valid_from: row.validFrom.toISOString(),
    valid_to: row.validTo?.toISOString() ?? null,
    recorded_from: row.recordedFrom.toISOString(),
    recorded_to: row.recordedTo?.toISOString() ?? null,
    covered_log_position: row.coveredLogPosition,
    summary_text: row.summaryText,
    support_groups: row.supportGroups.map(group => group.map(fromPgV9SourceRef)),
    dirty: row.dirty,
    retention_status: row.retentionStatus,
    ...(row.trust === undefined ? {} : { trust: row.trust }),
  }
}

function parseV9EpistemicKind(raw: string | undefined): V9UnifiedStorageHit['epistemic_kind'] {
  if (
    raw === 'source_record' || raw === 'reported_fact' || raw === 'observed_fact' || raw === 'inference'
    || raw === 'opinion' || raw === 'plan' || raw === 'prediction' || raw === 'declared_policy'
  ) {
    return raw
  }
  return undefined
}

function parseV9EpistemicStatus(raw: string | undefined): V9UnifiedStorageHit['epistemic_status'] {
  if (raw === 'deferred') return 'hypothesis'
  if (
    raw === 'unassessed' || raw === 'hypothesis' || raw === 'supported'
    || raw === 'disputed' || raw === 'superseded' || raw === 'invalidated'
  ) {
    return raw
  }
  return undefined
}

function mapPgV9UnifiedHit(hit: PgV9UnifiedHit): V9UnifiedStorageHit {
  const speakerRole = parseV9SpeakerRole(hit.speakerRole)
  const epistemicKind = parseV9EpistemicKind(hit.epistemicKind)
  const epistemicStatus = parseV9EpistemicStatus(hit.epistemicStatus)
  return {
    node_id: hit.nodeId,
    object_id: hit.objectId,
    revision: hit.revision,
    tenant_id: hit.tenantId,
    namespace: parseQualifiedNamespace(hit.namespace),
    granularity: hit.granularity,
    text: hit.text,
    valid_from: hit.validFrom.toISOString(),
    valid_to: hit.validTo?.toISOString() ?? null,
    recorded_from: hit.recordedFrom.toISOString(),
    recorded_to: hit.recordedTo?.toISOString() ?? null,
    ...(hit.sessionId === undefined ? {} : { session_id: hit.sessionId }),
    ...(hit.sequence === undefined ? {} : { sequence: hit.sequence }),
    ...(hit.speakerId === undefined ? {} : { speaker_id: hit.speakerId }),
    ...(speakerRole === undefined ? {} : { speaker_role: speakerRole }),
    ...(epistemicKind === undefined ? {} : { epistemic_kind: epistemicKind }),
    ...(epistemicStatus === undefined ? {} : { epistemic_status: epistemicStatus }),
    supersedes_ids: hit.supersedesIds,
    extends_ids: hit.extendsIds,
    ...(hit.supersededByFactId === undefined ? {} : { superseded_by_fact_id: hit.supersededByFactId }),
    support_groups: hit.supportGroups.map(group => group.map(fromPgV9SourceRef)),
    ...(hit.exactSpan === undefined ? {} : { exact_span: fromPgV9SourceRef(hit.exactSpan) }),
    ...(hit.embedding === undefined ? {} : { embedding: hit.embedding }),
    raw_score: hit.rawScore,
    rank: hit.rank,
    ...(hit.trust === undefined ? {} : { trust: hit.trust }),
  }
}

function mapPgV9IncidenceMatch(match: PgV9IncidenceMatch): V9EligibleIncidenceMatch {
  return {
    incidence: mapPgV9IncidenceRow(match.incidence),
    assertion: mapPgV9UnifiedHit(match.assertion),
    peer_entities: match.peerEntities.map(peer => ({
      entity_norm: peer.entityNorm,
      entity_display: peer.entityDisplay,
    })),
  }
}

function toPgV9Action(action: V9ReconcileCommitAction): PgV9ReconcileActionInput {
  switch (action.kind) {
    case 'ADD':
      return {
        kind: 'ADD',
        factId: action.fact_id,
        statement: action.statement,
        validFrom: action.valid_from,
        validTo: action.valid_to,
        relations: action.relations,
        sourceRefs: action.source_refs.map(toPgV9SourceRef),
        ...(action.embedding_vector === undefined ? {} : { embeddingVector: action.embedding_vector }),
      }
    case 'UPDATE':
      return {
        kind: 'UPDATE',
        factId: action.fact_id,
        targetFactIds: action.target_fact_ids,
        statement: action.statement,
        validFrom: action.valid_from,
        validTo: action.valid_to,
        relations: action.relations,
        sourceRefs: action.source_refs.map(toPgV9SourceRef),
        ...(action.embedding_vector === undefined ? {} : { embeddingVector: action.embedding_vector }),
      }
    case 'EXTEND':
      return {
        kind: 'EXTEND',
        factId: action.fact_id,
        targetFactId: action.target_fact_id,
        statement: action.statement,
        validFrom: action.valid_from,
        validTo: action.valid_to,
        relations: action.relations,
        sourceRefs: action.source_refs.map(toPgV9SourceRef),
        ...(action.embedding_vector === undefined ? {} : { embeddingVector: action.embedding_vector }),
      }
    case 'INVALIDATE':
      return {
        kind: 'INVALIDATE',
        targetFactIds: action.target_fact_ids,
        effectiveAt: action.effective_at,
        closureSourceRefs: action.closure_source_refs.map(toPgV9SourceRef),
      }
    case 'NOOP':
      return {
        kind: 'NOOP',
        targetFactId: action.target_fact_id,
        sourceRefs: action.source_refs.map(toPgV9SourceRef),
      }
  }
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
        ...(typeof item['result_observation_id'] === 'string' ? { result_observation_id: item['result_observation_id'] } : {}),
        created_at: item['created_at'],
      })
    }
  }
  return out
}

function mapPgWorkingState(row: PgWorkingStateRecord, namespace: QualifiedNamespace): WorkingState {
  const questions = row.unresolvedQuestions.flatMap((text, index) => {
    const id = row.sourceIds.unresolvedQuestions[index]
    return typeof text === 'string' && id !== undefined ? [{ text, id }] : []
  })
  return {
    tenant_id: row.tenantId,
    namespace,
    session_id: row.sessionId,
    active_goal: row.activeGoal,
    active_goal_observation_id: row.sourceIds.activeGoal,
    constraints: parseWorkingConstraints(row.constraints),
    pending_actions: parseWorkingPendingActions(row.pendingActions),
    unresolved_questions: questions.map(entry => entry.text),
    unresolved_question_observation_ids: questions.map(entry => entry.id),
    recent_observations: row.recentObservations.map(mapPgObservationRow),
    updated_at: row.updatedAt.toISOString(),
    version: row.version,
  }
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
  if (error instanceof ObservationIdentityConflictError) {
    throw new MemoryPipelineError({ code: 'IDEMPOTENCY_CONTENT_CONFLICT', message: error.message, cause: error })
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

function toPgSourceKind(kind: ObservationRecord['source_kind']): 'direct_statement' | 'quote' | 'tool_result' | 'tool_output' | 'agent_output' | 'document' | 'imported_record' | 'external_event' {
  if (kind === 'external_doc') return 'document'
  if (kind === 'multimodal_transcript') return 'external_event'
  return kind
}

function toPgEpistemicKind(kind: FactVersionRecord['epistemic_kind']): 'reported_fact' | 'observed_fact' | 'inference' | 'opinion' | 'plan' | 'prediction' | 'decision' {
  return kind === 'declared_policy' ? 'decision' : kind
}

function mapPgSearchHit(hit: SearchCandidateHit): StorageSearchHit {
  const { objectType, objectId, objectRevision } = hit
  const prefix = objectType === 'fact' ? 'F' : objectType === 'episode' ? 'E' : objectType === 'observation' ? 'O' : 'P'
  return {
    memory_version_id: `${prefix}:${objectId}:v${objectRevision}`,
    object_id: objectId,
    revision: objectRevision,
    object_kind: objectType === 'observation' ? 'episode' : objectType,
    namespace: parseQualifiedNamespace(hit.scopeId),
    raw_score: hit.score,
    rank: hit.rank,
  }
}

function mapPgFactRow(row: PgFactVersionRecord): FactVersionRecord {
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
      ...(r.sourceCoordinateSpace === undefined ? {} : { source_coordinate_space: r.sourceCoordinateSpace }),
      ...(r.originalSourceId === undefined ? {} : { original_source_id: r.originalSourceId }),
      ...(r.evidenceFamilyId === undefined ? {} : { evidence_family_id: r.evidenceFamilyId }),
      ...(r.requiredForDerivation === true ? { required_for_derivation: true as const } : {}),
      ...(r.passageId === undefined ? {} : { passage_id: r.passageId }),
      ...(r.derivationGroups === undefined ? {} : {
        derivation_groups: r.derivationGroups.map(group => ({ id: group.id, member_count: group.memberCount })),
      }),
    })),
    ...(row.closureSourceRefs.length === 0 ? {} : { closure_source_refs: row.closureSourceRefs.map(r => ({
      observation_id: r.observationId,
      start: r.start ?? 0,
      end: r.end ?? 0,
      source_content_hash: r.sourceContentHash ?? '',
      ...(r.sourceCoordinateSpace === undefined ? {} : { source_coordinate_space: r.sourceCoordinateSpace }),
    })) }),
    independent_evidence_families: [...new Set(row.sourceRefs.map(r => r.evidenceFamilyId ?? r.observationId))].sort(),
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
    ...(row.sourceMemcellId === undefined ? {} : { source_memcell_id: row.sourceMemcellId }),
    ...(row.memoryKind === undefined || row.memoryKind === null ? {} : { memory_kind: row.memoryKind }),
    ...(row.relationKind === undefined || row.relationKind === null ? {} : { relation_kind: row.relationKind }),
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
    case 'tool_output':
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
    const originalSourceId = typeof item['original_source_id'] === 'string' ? item['original_source_id'] : undefined
    const familyId = typeof item['evidence_family_id'] === 'string' ? item['evidence_family_id'] : undefined
    const toolPath = typeof item['tool_result_path'] === 'string' ? item['tool_result_path'] : undefined
    out.push({
      observation_id: item['observation_id'],
      ...(passageId === undefined ? {} : { passage_id: passageId }),
      ...(originalSourceId === undefined ? {} : { original_source_id: originalSourceId }),
      ...(familyId === undefined ? {} : { evidence_family_id: familyId }),
      ...(toolPath === undefined ? {} : { tool_result_path: toolPath }),
      start: typeof item['start'] === 'number' ? item['start'] : 0,
      end: typeof item['end'] === 'number' ? item['end'] : 0,
      ...(item['required_for_derivation'] === true ? { required_for_derivation: true as const } : {}),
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
  const event = passage.event_time ?? passage.recorded_at
  return isPassageBitemporallyVisible(event, event, passage.recorded_at, validTime, recordedCutoffIso)
}

function observationQueryTimes(eventTime: string | null, receivedAt: string) {
  return { validFrom: eventTime ?? receivedAt, recordedFrom: receivedAt }
}

/** Map a stored PostgreSQL observation to the pipeline record. */
function mapPgObservationRow(row: PgObservationRecord): ObservationRecord {
  const multimodal = row.metadata['multimodal_refs']
  return {
    schema_version: row.contentCoordinateSpace === 'literal_v2' ? 'observation.v2' : 'observation.v1',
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
    time_quality: row.timeQuality === 'exact' ? 'verified_clock' : row.timeQuality === 'imported'
      ? 'delayed_import' : row.timeQuality === 'unknown' ? 'missing' : 'client_reported',
    ...(row.rawEventTime === null ? {} : { original_time_expression: row.rawEventTime }),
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
    parent_observation_id: row.parentObservationId ?? null,
    original_source_id: typeof row.metadata['original_source_id'] === 'string'
      ? row.metadata['original_source_id']
      : `${row.sourceId}:${row.sourceEventId}`,
    evidence_family_id: typeof row.metadata['evidence_family_id'] === 'string'
      ? row.metadata['evidence_family_id']
      : `${row.sourceId}:${row.sourceEventId}`,
    tool_execution_id: row.toolExecutionId ?? null,
    ...(typeof row.metadata['tool_call_id'] === 'string' ? { tool_call_id: row.metadata['tool_call_id'] } : {}),
    ...(row.metadata['tool_phase'] === 'call' || row.metadata['tool_phase'] === 'result'
      ? { tool_phase: row.metadata['tool_phase'] } : {}),
    ...(isMultimodalRefArray(multimodal) ? { multimodal_refs: multimodal } : {}),
    acl_version: row.aclVersion,
    retention_policy_id: row.retentionPolicyId ?? 'default',
    idempotency_key: row.sourceEventId,
    metadata: row.metadata,
  }
}

function mapPgMemCellRow(row: PgMemCellRow): MemCellRecord {
  return {
    memcell_id: row.memcellId,
    tenant_id: row.tenantId,
    namespace: parseQualifiedNamespace(row.namespace),
    session_id: row.sessionId,
    seq_start: row.seqStart,
    seq_end: row.seqEnd,
    ...(row.fragmentIndex === undefined ? {} : { fragment_index: row.fragmentIndex }),
    observation_ids: row.observationIds,
    source_event_ids: row.sourceEventIds,
    time_start: row.timeStart?.toISOString() ?? null,
    time_end: row.timeEnd?.toISOString() ?? null,
    text: row.text,
    content_hash: row.contentHash,
    retention_status: row.retentionStatus,
    embedding_space_id: row.embeddingSpaceId,
    ...(row.embeddingModelFingerprint === null ? {} : { embedding_model_fingerprint: row.embeddingModelFingerprint }),
    ...(row.embeddingVector !== null && row.embeddingVector !== undefined && row.embeddingVector.length > 0
      ? { embedding_vector: row.embeddingVector }
      : {}),
    ...(row.supersededFactIds.length > 0 ? { superseded_fact_ids: row.supersededFactIds } : {}),
    ...(row.completedRetainBatchKeys === undefined ? {} : { completed_retain_batch_keys: row.completedRetainBatchKeys }),
    created_at: row.createdAt.toISOString(),
  }
}

function mapPgMentalModelRow(row: PgMentalModelRow): MentalModelRecord {
  const projection = row.sceneProjection
  if (projection != null && !isSceneCueProjection(projection)) {
    throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'Stored scene cue coordinates are corrupt' })
  }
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
    ...(row.centroidVector !== null && row.centroidVector.length > 0 ? { centroid_vector: row.centroidVector } : {}),
    cluster_count: row.clusterCount,
    updated_at: row.updatedAt.toISOString(),
    ...(projection == null ? {} : { scene_projection: projection }),
  }
}

function isMemCellVisibleInTime(
  cell: MemCellRecord,
  validFilter: ValidTimeFilter,
  recordedCutoffIso: string,
): boolean {
  const start = cell.time_start ?? cell.created_at
  return isPassageBitemporallyVisible(start, cell.time_end ?? start, cell.created_at, validFilter, recordedCutoffIso)
}

function factSearchTime(valid: ValidTimeFilter, recordedAt: string): {
  readonly validAt?: string
  readonly factValidFrom?: string
  readonly factValidTo?: string
} {
  switch (valid.relation) {
    case 'at': return { validAt: valid.at_utc ?? recordedAt }
    case 'before': return { factValidTo: valid.to_utc ?? valid.at_utc ?? recordedAt }
    case 'after': return { factValidFrom: valid.from_utc ?? valid.at_utc ?? recordedAt }
    case 'between': return {
      ...(valid.from_utc === undefined ? {} : { factValidFrom: valid.from_utc }),
      ...(valid.to_utc === undefined ? {} : { factValidTo: valid.to_utc }),
    }
    case 'any': return {}
  }
}

/** PostgreSQL storage implementation with pgvector and ParadeDB BM25. */
export class PgStorageAdapter implements CompleteMemoryStoragePort {
  /** @inheritdoc */
  readonly supportsFactReadSnapshots: true = true

  /** @inheritdoc */
  readonly observationContentDigest = computeContentSha256

  readonly #engine: PgMemoryEngine
  readonly #procedures = new Map<string, ProceduralMemoryRecord>()

  /**
   * Create a PostgreSQL storage adapter over an initialized {@link PgMemoryEngine}.
   * @param engine - connected `PgMemoryEngine` instance.
   */
  constructor(engine: PgMemoryEngine) {
    this.#engine = engine
  }

  readonly #registeredManagedSpaces = new Map<string, Promise<void>>()

  /** @inheritdoc */
  async ensureManagedEmbeddingSpace(tenantId: string, space: ManagedEmbeddingSpace): Promise<void> {
    const key = JSON.stringify([tenantId, space.id])
    const pending = this.#registeredManagedSpaces.get(key)
    if (pending !== undefined) return pending
    const work = this.#engine.search.registerEmbeddingSpace(this.#ctx(tenantId), {
      embeddingSpaceId: space.id,
      modelId: space.modelId,
      modelRevision: space.modelRevision,
      tokenizerRevision: space.modelRevision,
      dimensions: space.dimensions,
      pooling: space.pooling,
      queryTemplateVersion: space.queryTemplateVersion,
      documentTemplateVersion: space.documentTemplateVersion,
      maxInputTokens: space.maxInputTokens,
    }).then(() => {}, (error: unknown) => {
      this.#registeredManagedSpaces.delete(key)
      throw error
    })
    this.#registeredManagedSpaces.set(key, work)
    await work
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
        ...(input.retain_projection === true ? { retainProjection: true } : {}),
        sourceSpanMaxCodePoints: input.source_span_max_codepoints,
        ...(input.source_discourse_spans === undefined ? {} : { sourceDiscourseSpans: input.source_discourse_spans }),
        expectedScopeEpoch: input.expected_scope_epoch,
        nativeSourceRecordedAt: input.native_source_recorded_at,
        ...(input.fast_path_instruction === undefined ? {} : { fastPathInstruction: input.fast_path_instruction }),
        reduceWorkingState: (previous, committed) => {
          const state = commitWorkingState(
            previous === null ? null : mapPgWorkingState(previous, observation.namespace),
            { ...observation, ...mapPgObservationRow(committed), idempotency_key: observation.idempotency_key }, input,
          )
          return {
            activeGoal: state.active_goal,
            constraints: state.constraints,
            pendingActions: state.pending_actions,
            unresolvedQuestions: state.unresolved_questions,
            sourceIds: {
              activeGoal: state.active_goal_observation_id ?? null,
              constraints: state.constraints.map(constraint => constraint.observation_id),
              pendingActions: state.pending_actions.map(action => action.observation_id),
              unresolvedQuestions: state.unresolved_question_observation_ids ?? [],
            },
            recentObservationIds: state.recent_observations.map(entry => entry.observation_id),
          }
        },
      })

      const committedObs: ObservationRecord = {
        ...mapPgObservationRow(receipt.observation),
        idempotency_key: observation.idempotency_key,
      }

      return {
        observation: committedObs,
        source_materialization: receipt.sourceMaterialization,
        dedup_hit: receipt.deduplicated,
        watermarks: {
          namespace: observation.namespace,
          committed_sequence: receipt.watermarks.committedSequence,
          namespace_log_position: receipt.watermarks.namespaceLogPosition,
          knowledge_watermark: receipt.watermarks.knowledgeWatermark,
          index_watermark: receipt.watermarks.indexWatermark,
        },
        segmentation_job_id: receipt.segmentationJobId,
        ...(receipt.sourceEmbeddingJobId === undefined ? {} : { source_embedding_job_id: receipt.sourceEmbeddingJobId }),
        fast_path_job_id: receipt.fastPathJobId,
        working_state_version: receipt.workingStateVersion,
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getWorkingState(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<WorkingState | null> {
    try {
      const ctx = this.#ctx(tenantId, [namespace])
      const ws = await this.#engine.observations.getWorkingState(ctx, namespace, sessionId)
      return ws === null ? null : mapPgWorkingState(ws, namespace)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getObservationsByIds(
    tenantId: string,
    observationIds: readonly string[],
    namespaces?: readonly QualifiedNamespace[],
  ): Promise<readonly ObservationRecord[]> {
    if (observationIds.length === 0 || namespaces?.length === 0) return []
    const rows = await this.#engine.observations.getLiveByIds(this.#ctx(tenantId, namespaces), observationIds)
    const byId = new Map(rows.map(row => [row.observationId, mapPgObservationRow(row)]))
    return observationIds.flatMap((id) => {
      const observation = byId.get(id)
      return observation === undefined ? [] : [observation]
    })
  }

  /** @inheritdoc */
  async pendingRetainSessions(
    tenantId: string, namespaces: readonly QualifiedNamespace[], sessionIds: readonly string[],
  ): Promise<readonly { namespace: QualifiedNamespace; sessionId: string }[]> {
    const rows = await this.#engine.observations.pendingRetainSessions(this.#ctx(tenantId, namespaces), namespaces, sessionIds)
    return rows.map(row => ({ namespace: parseQualifiedNamespace(row.namespace), sessionId: row.sessionId }))
  }

  /** @inheritdoc */
  async listCancelledRetainObservationIds(
    tenantId: string,
    namespace: QualifiedNamespace,
    observationIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    return this.#engine.observations.listCancelledRetainObservationIds(
      this.#ctx(tenantId, [namespace]),
      namespace,
      observationIds,
    )
  }

  /** @inheritdoc */
  async hasRetainSourceReceiptForSequence(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    sequence: number,
  ): Promise<boolean> {
    return this.#engine.observations.hasRetainSourceReceiptForSequence(
      this.#ctx(tenantId, [namespace]),
      namespace,
      sessionId,
      sequence,
    )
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
      namespace,
      sessionId,
      { fromSeq, liveLimit: limit },
    )
    return rows.map(mapPgObservationRow)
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
  async readFactControls(input: FactControlRead): Promise<FactControlSnapshot> {
    return this.#engine.conn.withTenantTransaction(this.#ctx(input.tenant_id, input.namespaces), async (client) => {
      const { rows } = await client.query<{
        kind: 'revision' | 'fact' | 'observation'
        id: string
        paused: boolean | null
        pinned: boolean | null
        epoch: string | null
        deletion_epoch: string | null
        acl_version: string | null
        lineage_epoch: string | null
      }>(`
        WITH scopes AS (SELECT DISTINCT unnest($2::text[]) AS scope_id)
        SELECT 'revision' AS kind, s.scope_id AS id, NULL::boolean AS paused, NULL::boolean AS pinned,
               COALESCE(c.fact_control_epoch, 0)::text AS epoch, COALESCE(c.deletion_epoch, 0)::text AS deletion_epoch,
               COALESCE(c.acl_version, 1)::text AS acl_version,
               CASE WHEN EXISTS (SELECT 1 FROM memory.fact_controls p WHERE p.tenant_id = $1
                 AND p.scope_id = s.scope_id AND p.paused) THEN COALESCE(l.next_position, 0)::text ELSE '0' END AS lineage_epoch
        FROM scopes s LEFT JOIN memory.scope_state c ON c.scope_id = s.scope_id AND c.tenant_id = $1
        LEFT JOIN memory.namespace_log_counters l ON l.scope_id = s.scope_id AND l.tenant_id = $1
        UNION ALL
        SELECT 'fact', c.fact_id, c.paused, c.pinned, NULL, NULL, NULL, NULL
        FROM memory.fact_controls c JOIN scopes USING (scope_id)
        WHERE c.tenant_id = $1 AND c.fact_id = ANY($3::text[])
        UNION ALL
        SELECT DISTINCT 'observation', e.parent_id, NULL::boolean, NULL::boolean, NULL, NULL, NULL, NULL
        FROM memory.evidence_edges e
        JOIN memory.fact_controls c ON c.tenant_id = e.tenant_id AND c.scope_id = e.scope_id AND c.fact_id = e.child_id
        JOIN scopes s ON s.scope_id = e.scope_id
        WHERE e.tenant_id = $1 AND e.parent_type = 'observation' AND e.child_type = 'fact'
          AND e.parent_id = ANY($4::text[]) AND c.paused
        ORDER BY kind, id
      `, [input.tenant_id, input.namespaces, input.fact_ids, input.observation_ids])
      return {
        revision: JSON.stringify(rows.filter(row => row.kind === 'revision').map(row => [row.id, row.epoch, row.lineage_epoch])),
        scope_revision: JSON.stringify(rows.filter(row => row.kind === 'revision').map(row => [row.id, row.deletion_epoch, row.acl_version])),
        acl_revision: JSON.stringify(rows.filter(row => row.kind === 'revision').map(row => [row.id, row.acl_version])),
        facts: rows.filter(row => row.kind === 'fact').map(row =>
          ({ fact_id: row.id, paused: row.paused === true, pinned: row.pinned })),
        blocked_observation_ids: rows.filter(row => row.kind === 'observation').map(row => row.id),
      }
    })
  }

  /** @inheritdoc */
  async writeFactControl(input: FactControlWrite): Promise<boolean> {
    return this.#engine.conn.withTenantTransaction(this.#ctx(input.tenant_id, input.namespaces), async (client) => {
      const located = await client.query<{ namespace: string }>(`
        SELECT namespace FROM memory.fact_versions
        WHERE tenant_id = $1 AND fact_id = $2 AND namespace = ANY($3::text[])
          AND retention_status IN ('active', 'archived')
        ORDER BY revision DESC LIMIT 1
      `, [input.tenant_id, input.fact_id, input.namespaces])
      const namespace = located.rows[0]?.namespace
      if (namespace === undefined) return false
      const scope = await client.query(`
        SELECT scope_id FROM memory.scope_state WHERE tenant_id = $1 AND scope_id = $2 FOR UPDATE
      `, [input.tenant_id, namespace])
      if (scope.rows.length === 0) return false
      const eligible = await client.query(`
        WITH newest AS (
          SELECT source_refs FROM memory.fact_versions
          WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND retention_status IN ('active', 'archived')
          ORDER BY revision DESC LIMIT 1
        )
        SELECT 1 FROM newest f
        WHERE jsonb_array_length(f.source_refs) > 0
          AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND
            ((t.target_type = 'fact' AND t.target_id = $3) OR (t.target_type = 'scope' AND t.scope_id = $2)))
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(f.source_refs) s(ref) WHERE
              NOT EXISTS (SELECT 1 FROM memory.observations o WHERE o.tenant_id = $1 AND o.namespace = $2
                AND o.observation_id = s.ref->>'observationId' AND o.retention_status IN ('active', 'archived'))
              OR EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1
                AND t.target_type = 'observation' AND t.target_id IN (s.ref->>'observationId', s.ref->>'originalSourceId'))
          )
      `, [input.tenant_id, namespace, input.fact_id])
      if (eligible.rows.length === 0) return false
      const column = input.control === 'paused' ? 'paused' : 'pinned'
      const changed = await client.query(`
        INSERT INTO memory.fact_controls (tenant_id, scope_id, fact_id, ${column})
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (tenant_id, scope_id, fact_id) DO UPDATE SET
          ${column} = excluded.${column}, updated_at = clock_timestamp()
        WHERE memory.fact_controls.${column} IS DISTINCT FROM excluded.${column}
      `, [input.tenant_id, namespace, input.fact_id, input.enabled])
      if (changed.rowCount === 0) return true
      await client.query(`
        UPDATE memory.scope_state SET fact_control_epoch = fact_control_epoch + 1 WHERE tenant_id = $1 AND scope_id = $2
      `, [input.tenant_id, namespace])
      await client.query(`
        INSERT INTO memory.audit_log (tenant_id, audit_id, scope_id, actor_id, action_type, target_type, target_id, commit_diff)
        VALUES ($1, $2, $3, $4, $5, 'fact', $6, $7::jsonb)
      `, [input.tenant_id, randomUUID(), namespace, input.actor_id, `fact.${column}`, input.fact_id,
        JSON.stringify({ enabled: input.enabled, client_id: input.client_id })])
      return true
    })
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
  async listFacts(input: Parameters<MemoryStoragePort['listFacts']>[0]): Promise<readonly FactVersionRecord[]> {
    try {
      const exact = input.fact_id !== undefined || input.lineage_of !== undefined || input.conflict_candidates === true
      const rows = await this.#engine.facts.listVisibleFactPage(this.#ctx(input.tenant_id, input.namespaces), {
        namespaces: input.namespaces,
        validTime: input.valid_time,
        recordedAt: input.recorded_time_cutoff,
        includeSuperseded: input.include_superseded,
        includeTombstoned: input.include_tombstoned,
        activeOnly: input.activeOnly,
        conflictCandidates: input.conflict_candidates,
        lineageOf: input.lineage_of,
        subjectId: input.subject_id,
        slotKey: input.slot_key,
        factId: input.fact_id,
        limit: input.limit ?? (exact ? null : 500),
        predicate: input.predicate,
        listing: input.listing,
        offset: input.offset ?? 0,
      })
      return rows.map(mapPgFactRow)
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async getFactsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    factIds: readonly string[],
    options?: FactByIdReadOptions,
  ): Promise<readonly FactVersionRecord[]> {
    if (factIds.length === 0 || namespaces.length === 0) return []
    try {
      const ctx = this.#ctx(tenantId, namespaces)
      const rows = await this.#engine.facts.getFactsByIds(ctx, {
        namespaces,
        factIds,
        ...(options?.activeOnly === undefined ? {} : { activeOnly: options.activeOnly }),
        ...(options?.snapshot === undefined ? {} : { snapshot: {
          validAt: options.snapshot.valid_at_utc,
          recordedAt: options.snapshot.recorded_at_utc,
        } }),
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
      const sources = await this.getObservationsByIds(tenantId, obsIds, namespaces)
      return { object_kind: 'fact', versions: mapped, source_observations: sources }
    }
    const ep = await this.getEpisode(tenantId, memoryId)
    if (ep !== null) {
      const sources = await this.getObservationsByIds(tenantId, ep.observation_ids, namespaces)
      return { object_kind: 'episode', versions: [ep], source_observations: sources }
    }
    const proc = this.#procedures.get(memoryId)
    if (proc !== undefined && proc.tenant_id === tenantId) {
      return { object_kind: 'procedure', versions: [proc], source_observations: [] }
    }
    return null
  }

  /** @inheritdoc */
  async commitConsolidation(input: AtomicConsolidationCommitInput): Promise<readonly ConsolidatedFactVersion[]> {
    return (await this.#commitConsolidation(input, false)).facts
  }

  async commitRetainFallback(
    input: AtomicConsolidationCommitInput, evidence?: 'assertion',
  ): Promise<RetainFallbackCommitResult> {
    const result = await this.#commitConsolidation(input, evidence ?? true)
    if (result.reason !== undefined) return { status: 'deferred', reason: result.reason }
    const fact = result.facts[0]
    if (result.facts.length !== 1 || fact === undefined) {
      throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'A Retain fallback returned no committed revision' })
    }
    return { status: 'committed', fact }
  }

  async #commitConsolidation(
    input: AtomicConsolidationCommitInput,
    guardFallback: boolean | 'assertion',
  ): Promise<{ readonly facts: readonly ConsolidatedFactVersion[]; readonly reason?: 'slot_overlap' | 'legacy_occurrence_unknown' }> {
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
          ...(r.source_coordinate_space === undefined ? {} : { sourceCoordinateSpace: r.source_coordinate_space }),
          ...(r.passage_id === undefined ? {} : { passageId: r.passage_id }),
          ...(r.original_source_id === undefined ? {} : { originalSourceId: r.original_source_id }),
          ...(r.evidence_family_id === undefined ? {} : { evidenceFamilyId: r.evidence_family_id }),
          ...(r.required_for_derivation === true ? { requiredForDerivation: true as const } : {}),
          ...(r.derivation_groups === undefined ? {} : {
            derivationGroups: r.derivation_groups.map(group => ({ id: group.id, memberCount: group.member_count })),
          }),
        }))
        const closureSourceRefs = entry.closure_source_refs?.map(ref => ({
          observationId: ref.observation_id, start: ref.start, end: ref.end, sourceContentHash: ref.source_content_hash,
          ...(ref.source_coordinate_space === undefined ? {} : { sourceCoordinateSpace: ref.source_coordinate_space }),
        }))
        const evidenceLinks = sourceRefs.map(ref => ({
          parentType: 'observation' as const,
          parentId: ref.observationId,
          parentRevision: 1,
          relation: 'supports' as const,
          originalSourceId: ref.originalSourceId ?? ref.observationId,
          evidenceFamilyId: ref.evidenceFamilyId ?? ref.originalSourceId ?? ref.observationId,
          sourceOffsets: ref,
        }))

        if (action.kind === 'new') {
          pgActions.push({
            kind: 'new',
            ...(entry.new_fact_id === undefined ? {} : { factId: entry.new_fact_id }),
            ...(action.on_conflict === undefined ? {} : { onConflictValue: action.on_conflict }),
            ...(entry.on_equivalent_exists === undefined ? {} : { onEquivalentExists: entry.on_equivalent_exists }),
            namespace: input.namespace,
            cardinality: action.proposition.cardinality,
            subjectId: action.proposition.subject_id,
            predicate: action.proposition.predicate,
            value: action.proposition.value,
            qualifiers: action.proposition.qualifiers,
            ...(entry.canonical_claim_qualifiers === undefined
              ? {} : { canonicalClaimQualifiers: entry.canonical_claim_qualifiers }),
            polarity: action.proposition.polarity,
            modality: action.proposition.modality,
            category: action.proposition.category,
            epistemicKind: toPgEpistemicKind(action.proposition.epistemic_kind),
            ...(entry.new_epistemic_status === 'hypothesis'
              || action.proposition.epistemic_kind === 'inference'
              || action.proposition.epistemic_kind === 'prediction'
              ? { epistemicStatus: 'deferred' as const }
              : {}),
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
            ...(entry.source_memcell_id === undefined ? {} : { sourceMemcellId: entry.source_memcell_id }),
            ...(entry.memory_kind === undefined ? {} : { memoryKind: entry.memory_kind }),
            ...(entry.relation_kind === undefined ? {} : { relationKind: entry.relation_kind }),
          })
        } else if (action.kind === 'update' && action.target_fact_id !== null) {
          pgActions.push({
            kind: 'update',
            ...(entry.new_fact_id === undefined ? {} : { newFactId: entry.new_fact_id }),
            ...(entry.inherit_canonical_claim_slot === true ? { inheritCanonicalClaimSlot: true as const } : {}),
            targetFactId: action.target_fact_id,
            expectedRevision: action.expected_target_revision,
            namespace: input.namespace,
            cardinality: action.proposition.cardinality,
            subjectId: action.proposition.subject_id,
            predicate: action.proposition.predicate,
            value: action.proposition.value,
            qualifiers: action.proposition.qualifiers,
            ...(entry.canonical_claim_qualifiers === undefined
              ? {} : { canonicalClaimQualifiers: entry.canonical_claim_qualifiers }),
            polarity: action.proposition.polarity,
            modality: action.proposition.modality,
            category: action.proposition.category,
            epistemicKind: toPgEpistemicKind(action.proposition.epistemic_kind),
            statement: action.proposition.statement,
            changeValidAt: action.valid_from ?? input.now_iso,
            newValidTo: action.valid_to,
            timePrecision: action.time_precision,
            timeBasis: action.time_basis,
            recordedAt: input.now_iso,
            relationToPrior: action.change_type ?? 'supersedes',
            sourceRefs,
            ...(closureSourceRefs === undefined ? {} : { closureSourceRefs }),
            evidenceLinks,
            mandatoryConstraint: action.mandatory_constraint === true,
            modelRunId: entry.model_run_id,
            ...(entry.source_memcell_id === undefined ? {} : { sourceMemcellId: entry.source_memcell_id }),
            ...(entry.memory_kind === undefined ? {} : { memoryKind: entry.memory_kind }),
            ...(entry.relation_kind === undefined ? {} : { relationKind: entry.relation_kind }),
          })
        } else if (action.kind === 'reinforce' && action.target_fact_id !== null) {
          pgActions.push({
            kind: 'reinforce',
            targetFactId: action.target_fact_id,
            expectedRevision: action.expected_target_revision,
            namespace: input.namespace,
            recordedAt: input.now_iso,
            modelRunId: entry.model_run_id,
            evidenceLinks,
          })
        } else if (action.kind === 'invalidate' && action.target_fact_id !== null) {
          pgActions.push({
            kind: 'invalidate',
            targetFactId: action.target_fact_id,
            requireUnpinned: action.require_unpinned,
            expectedRevision: action.expected_target_revision,
            namespace: input.namespace,
            recordedAt: input.now_iso,
            ...(action.valid_from === null ? {} : { changeValidAt: action.valid_from }),
            reason: action.brief_justification,
            ...(closureSourceRefs === undefined ? { evidenceLinks } : { closureSourceRefs }),
          })
        }
      }

      const res = await this.#engine.facts.commitConsolidation(ctx, {
        expectedScopeEpochs: { [input.namespace]: input.expected_scope_epoch },
        ...(input.expected_acl_version === undefined ? {} : { expectedAclVersions: { [input.namespace]: input.expected_acl_version } }),
        ...(guardFallback ? { guardRetainFallback: guardFallback } : {}),
        ...(input.retain_action_key === undefined ? {} : { retainActionKey: input.retain_action_key }),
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

      const committed: ConsolidatedFactVersion[] = []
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
            const exact = history.find(h => h.revision === applied.revision)
            if (exact === undefined || exact.retentionStatus === 'tombstoned' || exact.retentionStatus === 'purged') {
              throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'The committed fact revision is no longer accessible' })
            }
            const fact = mapPgFactRow(exact)
            if (applied.requestedKind === 'new' && applied.corroboratedPreviousRevision !== undefined) {
              Object.defineProperty(fact, retainCorroboratedPreviousRevision, { value: applied.corroboratedPreviousRevision })
            }
            committed.push(fact)
          }
          for (const row of history) {
            if (row.retentionStatus === 'purged' || row.retentionStatus === 'tombstoned') continue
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
      return {
        facts: committed,
        ...(res.fallbackDeferral === undefined ? {} : { reason: res.fallbackDeferral }),
      }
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
  async searchBm25(input: StorageBm25SearchInput): Promise<readonly StorageSearchHit[]> {
    const hits = await this.#engine.search.searchBm25(this.#ctx(input.tenant_id, input.namespaces), {
      query: input.query,
      scopeIds: input.namespaces,
      ...factSearchTime(input.valid_time, input.recorded_time_cutoff),
      recordedAt: input.recorded_time_cutoff,
      factCandidates: input.factCandidates,
      topK: input.limit,
    })
    const mapped = hits.map(mapPgSearchHit)
    if (input.activeOnly === true && input.factCandidates === undefined) {
      return this.#filterActiveFacts(input.tenant_id, input.namespaces, mapped)
    }
    return mapped
  }

  /** @inheritdoc */
  async searchDense(input: StorageDenseSearchInput): Promise<readonly StorageSearchHit[]> {
    if (input.fact_ids?.length === 0) return []
    const hits = await this.#engine.search.searchDense(this.#ctx(input.tenant_id, input.namespaces), {
      embeddingSpaceId: input.embedding_space_id,
      queryVector: input.query_vector,
      scopeIds: input.namespaces,
      ...factSearchTime(input.valid_time, input.recorded_time_cutoff),
      recordedAt: input.recorded_time_cutoff,
      ...(input.fact_ids === undefined ? {} : { objectTypes: ['fact'], objectIds: input.fact_ids }),
      factCandidates: input.factCandidates,
      topK: input.limit,
    })
    const mapped = hits.map(mapPgSearchHit)
    if (input.activeOnly === true && input.factCandidates === undefined) {
      return this.#filterActiveFacts(input.tenant_id, input.namespaces, mapped)
    }
    return mapped
  }

  /**
   * Synchronously index a committed observation into ParadeDB BM25 (`memory.search_documents`)
   * and space-isolated pgvector (`memory.embedding_records`) for live interactive serving.
   * Uses the committed observation receipt as the recorded-time lower bound.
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
    const { validFrom, recordedFrom } = observationQueryTimes(observation.event_time, observation.received_at)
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
        recordedFrom,
        recordedTo: null,
      })
    }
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
    if (namespaces.length === 0 || candidateVersionIds.length === 0) return out
    const ctx = this.#ctx(tenantId, namespaces)
    const parsed = candidateVersionIds.map(parseCandidateVersionId).filter(version => version !== undefined)
    const idsFor = (kind: string) => parsed.filter(version => version.prefix === kind).map(version => version.objectId)
    const mentalModelIds = idsFor('MM')
    const [mentalModels, rawPassages, memcells, facts] = await Promise.all([
      mentalModelIds.length === 0 ? [] : this.#engine.v3.listMentalModels(ctx, {
        scopeIds: namespaces,
        modelIds: mentalModelIds,
        limit: mentalModelIds.length,
      }),
      this.getPassagesByIds(tenantId, namespaces, idsFor('L0'), recordedCutoffIso),
      this.getMemCellsByIds(tenantId, namespaces, idsFor('MC'), recordedCutoffIso),
      this.#engine.facts.getFactVersions(ctx, parsed.filter(version => version.prefix === 'F').map(version => ({
        factId: version.objectId, revision: version.revision,
      }))),
    ])
    const temporalTimelines = mentalModels.filter(model => model.modelKind === 'timeline')
    const sourceObservationIds = [...new Set([
      ...mentalModels.flatMap(model => model.sourceObservationIds),
      ...memcells.flatMap(cell => cell.observation_ids),
      ...rawPassages.map(passage => passage.observation_id),
      ...parsed.flatMap(version => version.prefix === 'O' && version.revision === 1 ? [version.objectId] : []),
    ])]
    const sourceMemCellIds = [...new Set(temporalTimelines.flatMap(model => model.sourceMemcellIds))]
    const [sourceObservations, timelinePassages] = await Promise.all([
      this.#engine.observations.getLiveByIds(ctx, sourceObservationIds),
      this.getMemCellsByIds(tenantId, namespaces, sourceMemCellIds, recordedCutoffIso),
    ])
    const observationById = new Map(sourceObservations.map(row => [row.observationId, mapPgObservationRow(row)]))
    const liveTextObservations = new Set(sourceObservations.flatMap(row => row.retentionStatus === 'active' ? [row.observationId] : []))
    const citations = createObservationCitationResolver(
      tenantId, recordedCutoffIso, id => observationById.get(id), this.observationContentDigest,
    )
    const sourcePassageById = new Map(timelinePassages.map(cell => [cell.memcell_id, cell]))
    const mentalModelById = new Map(mentalModels.map(model => [model.modelId, model]))
    const rawPassageById = new Map(rawPassages.map(passage => [passage.passage_id, passage]))
    const memcellById = new Map(memcells.map(cell => [cell.memcell_id, cell]))
    const factByVersion = new Map(facts.map(fact => [`F:${fact.factId}:v${fact.revision}`, fact]))
    for (const { vid, prefix, objectId, revision } of parsed) {
      if (prefix === 'F') {
        const target = factByVersion.get(vid)
        if (target === undefined || target.retentionStatus !== 'active'
          || target.epistemicStatus === 'invalidated' || target.epistemicStatus === 'pending_revalidation') {
          continue
        }
        const mapped = mapPgFactRow(target)
        if (!isFactBitemporallyVisible(mapped, validTime, recordedCutoffIso)) continue
        out.set(vid, factCandidate(vid, mapped))
      } else if (prefix === 'E') {
        const ep = await this.getEpisode(tenantId, objectId)
        if (ep === null || ep.retention_status !== 'active' || ep.revision !== revision || !namespaces.includes(ep.namespace)) continue
        if (Date.parse(ep.created_at) > Date.parse(recordedCutoffIso)) continue
        if (
          validTime.relation === 'at'
          && validTime.at_utc !== undefined
          && ep.event_start_time !== null
          && Date.parse(ep.event_start_time) > Date.parse(validTime.at_utc)
        ) {
          continue
        }
        out.set(vid, episodeCandidate(vid, ep))
      } else if (prefix === 'O') {
        if (revision !== 1 || !liveTextObservations.has(objectId)) continue
        const observation = observationById.get(objectId)
        if (observation === undefined) continue
        const candidate = citations.observation(observation.namespace, objectId, validTime)
        if (candidate !== undefined) out.set(vid, candidate)
      } else if (prefix === 'L0') {
        if (vid !== `L0:${objectId}:v1`) continue
        const p = rawPassageById.get(objectId)
        if (p === undefined || !isPgPassageTimeVisible(p, validTime, recordedCutoffIso)) continue
        const identity = observationById.get(p.observation_id)?.metadata['speaker_identity_kind']
        out.set(vid, {
          memory_version_id: vid,
          object_id: p.passage_id,
          revision: 1,
          object_kind: 'raw_passage',
          namespace: p.namespace,
          text: p.text,
          epistemic_kind: 'source_record',
          epistemic_status: 'unassessed',
          valid_from: p.event_time,
          valid_to: null,
          recorded_from: p.recorded_at,
          session_id: p.session_id,
          sequence: p.sequence,
          speaker_id: p.speaker_id,
          speaker_identity_kind: identity === 'declared' || identity === 'role' || identity === 'unavailable' ? identity : undefined,
          speaker_role: p.speaker_role,
          epistemic_role: p.epistemic_role,
          ...citations.passage(p),
          mandatory_constraint: false,
          ...unrankedCandidateScores(),
        })
      } else if (prefix === 'T') {
        if (revision !== 1) continue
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
          ...unrankedCandidateScores(),
          environment_fingerprint: t.environment_id,
          preconditions: t.preconditions,
        })
      } else if (prefix === 'MC') {
        if (vid !== `MC:${objectId}:v1`) continue
        const mc = memcellById.get(objectId)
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
          ...citations.whole(mc.namespace, mc.observation_ids, mc.fragment_index === undefined),
          mandatory_constraint: false,
          ...unrankedCandidateScores(),
          memcell_id: mc.memcell_id,
          ...(mc.superseded_fact_ids !== undefined && mc.superseded_fact_ids.length > 0
            ? { superseded_fact_ids: mc.superseded_fact_ids }
            : {}),
        })
      } else if (prefix === 'MM') {
        const mm = mentalModelById.get(objectId)
        if (mm === undefined || (revision !== 1 && mm.version !== revision)) continue
        if (mm.modelKind === 'timeline' && !timelineSourcesFit(
          mapPgMentalModelRow(mm), observationById, sourcePassageById, validTime, recordedCutoffIso,
        )) continue
        if (mm.updatedAt.getTime() > Date.parse(recordedCutoffIso)) continue
        out.set(vid, {
          memory_version_id: vid,
          object_id: mm.modelId,
          revision: mm.version,
          object_kind: 'mental_model',
          namespace: parseQualifiedNamespace(mm.namespace),
          text: mm.content,
          epistemic_kind: 'inference',
          epistemic_status: 'supported',
          valid_from: mm.updatedAt.toISOString(),
          valid_to: null,
          recorded_from: mm.updatedAt.toISOString(),
          ...citations.whole(parseQualifiedNamespace(mm.namespace), mm.sourceObservationIds, false),
          mandatory_constraint: false,
          ...unrankedCandidateScores(),
          mental_model_key: mm.modelKey,
          mental_model_kind: mm.modelKind,
          source_fact_ids: mm.sourceFactIds,
          title: mm.title,
        })
      }
    }
    return out
  }

  /** @inheritdoc */
  async finalizeReadLinearization(input: Parameters<MemoryStoragePort['finalizeReadLinearization']>[0]): Promise<ExposureReceipt> {
    const fallbackIds = new Set(input.complete_presentation?.fallback_presented_ids ?? [])
    const requiredModelRevisions = input.complete_presentation?.mental_model_revisions ?? {}
    const primaryIds = new Set(input.presented_ids)
    const proposedIds = new Set([...primaryIds, ...fallbackIds])
    const rejectedIds: string[] = []
    const derivedObjects: NonNullable<ReadLinearizationRequest['derivedObjects']>[number][] = []
    const mentalModels: NonNullable<ReadLinearizationRequest['mentalModels']>[number][] = []
    const v9Nodes: NonNullable<ReadLinearizationRequest['v9Nodes']>[number][] = []
    const parsedEntries: { vid: string; objectType: MemoryObjectType; objectId: string; objectRevision: number }[] = []
    for (const vid of input.retrieved_ids) {
      const parsed = parseCandidateVersionId(vid)
      if (parsed === undefined) {
        rejectedIds.push(vid)
        continue
      }
      const { prefix, objectId, revision } = parsed
      const scopeId = input.candidate_namespaces?.[vid]
      const suppliedRevision = input.candidate_revisions?.[vid]
      if (prefix === 'MM') {
        if (!proposedIds.has(vid)) continue
        const logRevision = requiredModelRevisions[vid]
        const requiredRevision = logRevision ?? suppliedRevision ?? revision
        if ((logRevision !== undefined && suppliedRevision !== undefined && logRevision !== suppliedRevision)
          || (revision !== 1 && revision !== requiredRevision)) {
          rejectedIds.push(vid)
          continue
        }
        mentalModels.push({
          key: vid,
          modelId: objectId,
          scopeId,
          requiredRevision,
          requiredForCompletePresentation: logRevision !== undefined,
          presented: primaryIds.has(vid),
          presentedIfLogUnavailable: fallbackIds.has(vid),
        })
        continue
      }
      if (suppliedRevision !== undefined && suppliedRevision !== revision) {
        rejectedIds.push(vid)
        continue
      }
      if (prefix === 'L1' || prefix === 'L2' || prefix === 'L3') {
        if (proposedIds.has(vid)) {
          v9Nodes.push({
            key: vid,
            scopeId,
            presented: primaryIds.has(vid),
            presentedIfLogUnavailable: fallbackIds.has(vid),
          })
        }
        continue
      }
      if (prefix === 'L0' || prefix === 'T' || prefix === 'MC') {
        if (revision !== 1) {
          rejectedIds.push(vid)
          continue
        }
        if (proposedIds.has(vid)) derivedObjects.push({
          key: vid, objectId, scopeId,
          objectType: prefix === 'L0' ? 'passage' : prefix === 'T' ? 'trajectory' : 'memcell',
          presented: primaryIds.has(vid),
          presentedIfLogUnavailable: fallbackIds.has(vid),
        })
        continue
      }
      const objectType = prefix === 'E' ? 'episode' : prefix === 'P' ? 'procedure' : prefix === 'O' ? 'observation' : 'fact'
      parsedEntries.push({ vid, objectType, objectId, objectRevision: revision })
    }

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
          `SELECT v.object_type, v.object_id, v.object_revision, v.scope_id
           FROM jsonb_to_recordset($2::jsonb) AS input(object_type text, object_id text, revision bigint)
           JOIN memory.memory_object_versions v
             ON v.tenant_id = $1 AND v.object_type = input.object_type
             AND v.object_id = input.object_id AND v.object_revision = input.revision`,
          [input.tenant_id, JSON.stringify(unresolvedEntries.map(entry => ({
            object_type: entry.objectType, object_id: entry.objectId, revision: entry.objectRevision,
          })))],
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
      if (scopeId === undefined) {
        rejectedIds.push(entry.vid)
        return []
      }
      return [{
        objectType: entry.objectType,
        objectId: entry.objectId,
        objectRevision: entry.objectRevision,
        scopeId,
        presented: primaryIds.has(entry.vid),
        presentedIfLogUnavailable: fallbackIds.has(entry.vid),
        presentedTokens: proposedIds.has(entry.vid) ? 32 : 0,
        proofLogPosition: input.proof_candidate_log_positions?.[entry.vid],
      }]
    })
    try {
      const receipt = await this.#engine.readGate.linearizeRead(this.#ctx(input.tenant_id, input.namespaces), {
        queryId: input.query_id,
        contextPack: {
          contextPackId: input.context_pack_id,
          reader: pgContextPackReader(input.reader),
          retrievedIds: input.retrieved_ids,
          rejectedIds,
          resolveReaderPresentedIds: input.resolve_reader_presented_ids,
          resolveReaderEvidence: input.resolve_reader_evidence,
        },
        scopeSet: input.namespaces,
        rawQuery: input.query_id,
        parsedPlan: {},
        policyVersion: 'retrieval.v1',
        budget: {},
        candidates,
        ...(derivedObjects.length === 0 ? {} : { derivedObjects, derivedRecordedBefore: input.now_iso }),
        ...(mentalModels.length === 0 ? {} : { mentalModels }),
        ...(v9Nodes.length === 0 ? {} : { v9Nodes }),
        completePresentationMissing: Object.keys(requiredModelRevisions).some(key => !mentalModels.some(model => model.key === key)),
      })
      if (receipt.contextPack === undefined) {
        throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'Read gate omitted the committed Context Pack receipt' })
      }
      return mapPgContextPackReceipt(receipt.contextPack)
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async getExposureReceipt(input: Parameters<MemoryStoragePort['getExposureReceipt']>[0]): Promise<ExposureReceipt | null> {
    if (!input.namespaces.includes(input.reader.namespace)) return null
    const receipt = await this.#engine.readGate.getContextPackReceipt(this.#ctx(input.tenant_id, input.namespaces), {
      queryId: input.query_id,
      contextPackId: input.context_pack_id,
      reader: pgContextPackReader(input.reader),
    })
    return receipt === null ? null : mapPgContextPackReceipt(receipt)
  }

  /** @inheritdoc */
  async saveGraphEdge(edge: GraphRelationEdge, fence?: RetainScopeFence): Promise<void> {
    try {
      await this.#engine.auxiliary.createRelationEdge(this.#ctx(edge.tenant_id, [edge.namespace]), {
        edgeId: edge.edge_id,
        namespace: edge.namespace,
        ...(fence === undefined ? {} : { expectedScopeEpoch: fence.expected_scope_epoch }),
        ...(fence?.expected_acl_version === undefined ? {} : { expectedAclVersion: fence.expected_acl_version }),
        sourceType: edge.label === undefined ? 'fact' : 'entity',
        sourceId: edge.source_id,
        targetType: edge.label === undefined ? 'fact' : 'entity',
        targetId: edge.target_id,
        relationType: edge.relation,
        evidenceRef: {
          source_refs: edge.source_refs,
          label: edge.label,
          fact_id: edge.fact_id,
          multi_valued: edge.multi_valued,
          invalidated_at: edge.invalidated_at,
          invalidation_recorded_at: edge.invalidation_recorded_at,
        },
        validFrom: edge.valid_from ?? edge.recorded_from,
        validTo: edge.valid_to,
        recordedFrom: edge.recorded_from,
        idempotent: true,
        epistemicStatus: edge.epistemic_status,
        weight: edge.weight,
      })
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async transactEntityAliases(
    tenantId: string,
    namespace: QualifiedNamespace,
    edit?: (rows: readonly EntityAliasRow[]) => readonly EntityAliasRow[],
  ): Promise<EntityAliasResult> {
    if (edit !== undefined) await this.getScopeState(tenantId, namespace)
    return this.#engine.conn.withTenantTransaction(this.#ctx(tenantId, [namespace]), async (client) => {
      if (edit !== undefined) {
        await client.query(
          'SELECT 1 FROM memory.scope_state WHERE tenant_id = $1 AND scope_id = $2 FOR UPDATE', [tenantId, namespace],
        )
        const deleted = await client.query(
          "SELECT 1 FROM memory.tombstones WHERE tenant_id = $1 AND scope_id = $2 AND target_type = 'scope' LIMIT 1",
          [tenantId, namespace],
        )
        if (deleted.rows.length > 0) {
          throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'Cannot merge entities in a deleted scope.' })
        }
      }
      const result = await client.query<Omit<EntityAliasRow, 'created_at'> & { created_at: Date }>(
        `SELECT normalized_alias, raw_alias, entity_id, created_at FROM memory.entity_aliases a
         WHERE tenant_id = $1 AND namespace = $2 AND entity_type IN ('studio_entity', 'legacy_entity')
           AND NOT EXISTS (SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = a.tenant_id AND t.scope_id = a.namespace AND t.target_type = 'scope')
         ORDER BY created_at DESC, entity_id`, [tenantId, namespace],
      )
      const rows = result.rows.map(row => ({ ...row, created_at: row.created_at.toISOString() }))
      if (edit === undefined) return { rows, affected: 0 }
      const changes = edit(rows)
      if (changes.length === 0) return { rows: changes, affected: 0 }
      const keys = changes.map(row => row.normalized_alias)
      const count = await client.query<{ affected: string }>(`SELECT (
          SELECT count(*) FROM memory.fact_versions f
          WHERE f.tenant_id = $1 AND f.namespace = $2 AND f.retention_status = 'active'
            AND f.recorded_to IS NULL AND f.valid_to IS NULL AND f.is_latest
            AND f.epistemic_status NOT IN ('invalidated', 'superseded', 'pending_revalidation')
            AND (lower(btrim(f.subject_id)) = ANY($3::text[]) OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f.qualifiers->'entities') = 'array'
                THEN f.qualifiers->'entities' ELSE '[]'::jsonb END) AS names(item)
              WHERE jsonb_typeof(item) = 'string' AND lower(btrim(item #>> '{}')) = ANY($3::text[])))
        ) + (
          SELECT count(*) FROM memory.relation_edges
          WHERE tenant_id = $1 AND namespace = $2 AND retention_status = 'active'
            AND valid_to IS NULL AND epistemic_status NOT IN ('superseded', 'invalidated')
            AND evidence_ref->>'invalidation_recorded_at' IS NULL
            AND (lower(btrim(source_id)) = ANY($3::text[]) OR lower(btrim(target_id)) = ANY($3::text[]))
        ) AS affected`, [tenantId, namespace, keys])
      await client.query(
        `DELETE FROM memory.entity_aliases WHERE tenant_id = $1 AND namespace = $2 AND normalized_alias = ANY($3::text[])
         AND entity_type IN ('studio_entity', 'legacy_entity')`,
        [tenantId, namespace, keys],
      )
      await client.query(
        `INSERT INTO memory.entity_aliases (tenant_id, namespace, normalized_alias, raw_alias, entity_id, created_at, entity_type)
         SELECT $1, $2, normalized_alias, raw_alias, entity_id, created_at, 'studio_entity' FROM jsonb_to_recordset($3::jsonb)
           AS changed(normalized_alias text, raw_alias text, entity_id text, created_at timestamptz)`,
        [tenantId, namespace, JSON.stringify(changes)],
      )
      return { rows: changes, affected: Number(count.rows[0]?.affected ?? 0) }
    })
  }

  /** @inheritdoc */
  async invalidateGraphEdge(input: Parameters<MemoryStoragePort['invalidateGraphEdge']>[0]): Promise<boolean> {
    return this.#engine.auxiliary.invalidateRelationEdge(this.#ctx(input.tenant_id, input.namespaces), {
      scopeIds: input.namespaces,
      edgeId: input.edge_id,
      invalidatedAt: input.invalidated_at,
      recordedAt: input.recorded_at,
    })
  }

  /**
   * Read graph relations visible at the requested time.
   * @param input - Tenant, authorized namespaces and time filters.
   * @param page - Optional newest-first slice with a candidate entity filter.
   * @returns Accessible relations with their source references.
   */
  async listAuthorizedGraphEdges(
    input: Parameters<MemoryStoragePort['listAuthorizedGraphEdges']>[0],
    page?: { readonly limit: number; readonly latestOffset: number; readonly entityHint: string | undefined },
  ): Promise<readonly GraphRelationEdge[]> {
    if (input.namespaces.length === 0) return []
    if (input.valid_time.relation !== 'any' && input.valid_time.relation !== 'at') {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Graph reads require the current time or a single as-of time' })
    }
    const validAt = input.valid_time.relation === 'at'
      ? (input.valid_time.at_utc ?? input.recorded_time_cutoff)
      : input.recorded_time_cutoff
    const subgraph = await this.#engine.auxiliary.queryAuthorizedSubgraph(this.#ctx(input.tenant_id, input.namespaces), {
      scopeIds: input.namespaces,
      validAt,
      recordedAt: input.recorded_time_cutoff,
      activeOnly: input.activeOnly === true,
      includeHistory: input.include_history === true,
      ...page,
    })
    return [...subgraph.propagationEdges, ...subgraph.counterEvidenceEdges].map((e) => {
      const { source_refs: refs, label, fact_id: factId, multi_valued: multiValued,
        invalidated_at: invalidatedAt, invalidation_recorded_at: invalidationRecordedAt } = e.evidenceRef
      const status = e.epistemicStatus
      return {
        edge_id: e.edgeId,
        tenant_id: input.tenant_id,
        namespace: parseQualifiedNamespace(e.namespace),
        source_id: e.sourceId,
        target_id: e.targetId,
        relation: e.relationType,
        valid_from: e.validFrom.toISOString(),
        valid_to: e.validTo?.toISOString() ?? null,
        recorded_from: e.recordedFrom.toISOString(),
        recorded_to: null,
        epistemic_status: status === 'deferred'
          ? 'hypothesis'
          : status === 'hypothesis' || status === 'disputed' || status === 'superseded' || status === 'invalidated'
            ? status
            : 'supported',
        retention_status: 'active',
        source_refs: Array.isArray(refs) ? parseSourceRefs(refs) : [],
        ...(typeof label === 'string' ? { label } : {}),
        ...(typeof factId === 'string' ? { fact_id: factId } : {}),
        ...(typeof multiValued === 'boolean' ? { multi_valued: multiValued } : {}),
        ...(typeof invalidatedAt === 'string' ? { invalidated_at: invalidatedAt } : {}),
        ...(typeof invalidationRecordedAt === 'string' ? { invalidation_recorded_at: invalidationRecordedAt } : {}),
        weight: e.weight,
      }
    })
  }

  /** @inheritdoc */
  async listGraphEdgePage(
    input: Parameters<MemoryStoragePort['listGraphEdgePage']>[0],
  ): ReturnType<MemoryStoragePort['listGraphEdgePage']> {
    const limit = Math.min(Number.MAX_SAFE_INTEGER, input.limit + 1)
    if (input.source === 'authored') {
      const edges = await this.listAuthorizedGraphEdges({
        tenant_id: input.tenant_id,
        namespaces: input.namespaces,
        valid_time: { relation: 'any' },
        recorded_time_cutoff: input.recorded_time_cutoff,
        include_history: true,
      }, { limit, latestOffset: input.offset, entityHint: input.entity })
      // Rejoin propagation and counter-evidence in recording order before taking the lookahead row.
      const rows = [...edges].sort((a, b) => Date.parse(b.recorded_from) - Date.parse(a.recorded_from))
      return { rows: rows.slice(0, input.limit), nextRecordedAt: rows[input.limit]?.recorded_from }
    }
    const pairs = await this.#engine.auxiliary.listGraphIncidencePairs(this.#ctx(input.tenant_id, input.namespaces), {
      scopeIds: input.namespaces,
      recordedAt: input.recorded_time_cutoff,
      validAt: input.valid_at,
      entity: input.entity,
      limit,
      offset: input.offset,
    })
    const rows = pairs.slice(0, input.limit).map(pair => ({
      ...pair,
      namespace: parseQualifiedNamespace(pair.namespace),
      valid_from: pair.valid_from.toISOString(),
      valid_to: pair.valid_to?.toISOString() ?? null,
      recorded_from: pair.recorded_from.toISOString(),
    }))
    return { rows, nextRecordedAt: pairs[input.limit]?.recorded_from.toISOString() }
  }

  /** @inheritdoc */
  async getGraphProjection(input: Parameters<MemoryStoragePort['getGraphProjection']>[0]): Promise<GraphProjectionResult> {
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
  listProcedures(input: Parameters<MemoryStoragePort['listProcedures']>[0]): Promise<readonly ProceduralMemoryRecord[]> {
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
  async recordFeedbackEvent(event: FeedbackEvent, effects: ReaderFeedbackEffects): Promise<boolean> {
    try {
      const scopes = [...new Set([event.namespace, ...Object.keys(effects.scope_epochs)])]
      const receipt = await this.#engine.feedback.applyFeedback(this.#ctx(event.tenant_id, scopes), {
        feedbackId: event.feedback_event_id,
        revision: event.revision,
        scopeId: event.namespace,
        taskRunId: event.task_run_id,
        queryId: event.query_id,
        contextPackId: event.context_pack_id,
        supersedesFeedbackId: event.supersedes_feedback_id ?? null,
        sourceType: event.feedback_source,
        taskOutcome: event.task_outcome,
        occurredAt: event.observed_at,
        readerEffects: {
          scopeEpochs: effects.scope_epochs,
          writableScopes: effects.writable_namespaces,
          targets: effects.targets.map(target => ({
            memoryType: target.memory_type,
            memoryId: target.memory_id,
            versionId: target.version_id,
            revision: target.revision,
            scopeId: target.namespace,
            reward: target.reward,
            rating: target.rating,
          })),
          taskFamily: event.task_family,
          environmentVersion: event.environment_version,
        },
        computeNextReviewState: (before, review) => {
          const prior = before !== null && before['algorithm'] === 'FSRS-6'
            && typeof before['stability_days'] === 'number' && typeof before['difficulty'] === 'number'
            && typeof before['state_version'] === 'number' && typeof before['parameter_hash'] === 'string'
            && (before['last_reviewed_at'] === null || typeof before['last_reviewed_at'] === 'string')
            ? {
              algorithm: 'FSRS-6' as const,
              stability_days: before['stability_days'],
              difficulty: before['difficulty'],
              state_version: before['state_version'],
              parameter_hash: before['parameter_hash'],
              last_reviewed_at: before['last_reviewed_at'],
            }
            : null
          if (before !== null && prior === null) {
            throw new MemoryPipelineError({
              code: 'VERSION_CONFLICT',
              message: 'The stored review checkpoint uses an unsupported format',
            })
          }
          return { ...effects.review(prior, review.rating, review.reviewedAt.toISOString()) }
        },
      })
      return receipt.alreadyProcessed
    } catch (error: unknown) {
      const databaseError = asPgDatabaseError(error)
      if (databaseError?.code === '23505' && (databaseError.constraint === 'feedback_events_pkey'
        || databaseError.constraint === 'feedback_events_active_idx')) {
        throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: 'Feedback ID is already in use', cause: error })
      }
      mapPgError(error)
    }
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
    job: EnqueueMemoryJobInput,
  ): Promise<MemoryJobRecord> {
    const scopeId = typeof job.payload['namespace'] === 'string' ? job.payload['namespace'] : 'project:default'
    const { job: rec } = await this.#engine.jobs.enqueue(this.#ctx(job.tenant_id, [scopeId]), {
      scopeId,
      jobType: job.job_type,
      idempotencyKey: job.idempotency_key,
      payload: job.payload,
      ...(job.available_at === undefined ? {} : { availableAt: new Date(job.available_at) }),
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
  async getJob(input: Parameters<MemoryStoragePort['getJob']>[0]): Promise<MemoryJobRecord | null> {
    if (input.namespaces.length === 0) return null
    const rec = await this.#engine.jobs.getJob(this.#ctx(input.tenant_id, input.namespaces), input.job_id)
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
  async claimRetainJob(input: Parameters<MemoryStoragePort['claimRetainJob']>[0]): ReturnType<MemoryStoragePort['claimRetainJob']> {
    const jobTypes = input.job_types ?? ['segment', 'encode']
    if (input.namespaces.length === 0 || jobTypes.length === 0) return null
    const rec = await this.#engine.jobs.claimNext(this.#ctx(input.tenant_id, input.namespaces), {
      workerId: input.worker_id,
      jobTypes,
      leaseDurationMs: input.lease_duration_ms,
      retainProjection: true,
      ...(input.session_id === undefined ? {} : { retainSessionId: input.session_id }),
    })
    if (rec === null) return null
    const namespace = input.namespaces.find(scope => scope === rec.scopeId)
    if (namespace === undefined) throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Retain claim is outside the worker grant.' })
    return {
      namespace,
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
  async settleRetainJob(input: Parameters<MemoryStoragePort['settleRetainJob']>[0]): Promise<void> {
    await this.#engine.jobs.settleRetain(this.#ctx(input.tenant_id, [input.namespace]), {
      jobId: input.job_id, workerId: input.worker_id, fence: input.fence,
    }, input.outcome)
  }

  /** @inheritdoc */
  async setRetentionStatus(tenantId: string, memoryId: string, status: 'active' | 'archived'): Promise<void> {
    await this.#engine.conn.withTenantTransaction(this.#ctx(tenantId), async (client) => {
      await client.query(
        `UPDATE memory.fact_versions SET retention_status = $3
         WHERE tenant_id = $1 AND fact_id = $2 AND retention_status IN ('active', 'archived')`,
        [tenantId, memoryId, status],
      )
      await client.query(
        'UPDATE memory.episodes SET retention_status = $3 WHERE tenant_id = $1 AND episode_id = $2',
        [tenantId, memoryId, status],
      )
    })
  }

  /** @inheritdoc */
  async countPendingJobs(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
  }): Promise<number> {
    try {
      return await this.#engine.jobs.countPendingJobs(this.#ctx(input.tenant_id, input.namespaces), input.namespaces)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async transitionJobStatus(input: {
    readonly tenant_id: string
    readonly job_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly action: 'retry' | 'cancel'
    readonly now_iso: string
  }): Promise<MemoryJobRecord | null> {
    try {
      const updated = await this.#engine.jobs.transitionJobStatus(this.#ctx(input.tenant_id, input.namespaces), {
        jobId: input.job_id,
        namespaces: input.namespaces,
        action: input.action,
      })
      if (updated === null) return null
      return {
        tenant_id: updated.tenantId,
        job_id: updated.jobId,
        job_type: parseJobType(updated.jobType),
        idempotency_key: updated.idempotencyKey,
        payload: updated.payload,
        status: updated.status,
        available_at: updated.availableAt.toISOString(),
        leased_until: updated.leasedUntil?.toISOString() ?? null,
        lease_owner: updated.leaseOwner,
        fence: updated.fence,
        attempts: updated.attempts,
        result_ref: updated.resultRef,
        ...(updated.lastError === null ? {} : { last_error: updated.lastError }),
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async executeDeletionClosure(input: Parameters<MemoryStoragePort['executeDeletionClosure']>[0]): Promise<{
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
        observation_ids: receipt.closureObservationIds ?? input.observation_ids,
        episode_ids: receipt.closureEpisodeIds ?? input.episode_ids,
        chunk_ids: [],
        passage_ids: purgedL0.passageIds,
        trajectory_ids: purgedL0.trajectoryIds,
        memcell_ids: purgedL0.memcellIds,
        mental_model_ids: purgedL0.mentalModelIds,
        fact_ids_to_purge: receipt.closureFactIds ?? input.fact_ids,
        fact_ids_to_revalidate: receipt.revalidatedFactIds,
        relation_edge_ids: receipt.closureRelationEdgeIds ?? [],
        relation_edges_purged_count: receipt.purgedCounts['relationEdges'] ?? 0,
        cache_keys_invalidated: receipt.purgedCounts['modelRunsCache'] ?? receipt.purgedCounts['model_runs_cache'] ?? 0,
      },
      cancelled_job_ids: receipt.cancelledJobIds ?? [],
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
  async getSourceEmbeddingPage(input: SourceEmbeddingPageInput): Promise<readonly SourceEmbeddingPageRow[]> {
    try {
      const rows = await this.#engine.passages.getSourceEmbeddingPage(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace, observationId: input.observation_id, after: input.after,
        embeddingSpaceId: input.embedding_space_id, limit: input.limit,
      })
      return rows.map(row => ({
        ...row, speaker_role: parseSpeakerRole(row.speaker_role), speaker_identity_kind: row.speaker_identity_kind ?? undefined,
      }))
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async upsertPassageEmbeddings(input: UpsertPassageEmbeddingsInput): Promise<number> {
    try {
      return await this.#engine.passages.upsertPassageEmbeddings(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        embeddingSpaceId: input.embedding_space_id,
        modelFingerprint: input.model_fingerprint,
        expectedScopeEpoch: input.expected_scope_epoch,
        expectedAclVersion: input.expected_acl_version,
        embeddings: input.embeddings.map(e => ({
          passageId: e.passage_id, vector: e.vector, expectedContentHash: e.expected_content_hash,
        })),
      })
    } catch (error: unknown) {
      if (error instanceof AuthorizationError) {
        throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: error.message, cause: error })
      }
      mapPgError(error)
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
        ...passageEventBounds(input.valid_time, input.recorded_time_cutoff),
        topK: input.limit,
        sourceAtomsOnly: input.source_atoms_only,
      })
      const out: PassageSearchHit[] = []
      for (const h of hits) {
        const passage = mapPgPassageRow(h.passage)
        out.push(passageSearchHit(passage, h.score, out.length + 1))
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
        ...passageEventBounds(input.valid_time, input.recorded_time_cutoff),
        topK: input.limit,
        sourceAtomsOnly: input.source_atoms_only,
        sourceModelFingerprint: input.source_model_fingerprint,
      })
      const out: PassageSearchHit[] = []
      for (const h of hits) {
        const passage = mapPgPassageRow(h.passage)
        out.push(passageSearchHit(passage, h.score, out.length + 1))
      }
      return out
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getSourcePassages(input: SourcePassageLookupInput): Promise<readonly RawPassageRecord[]> {
    try {
      const rows = await this.#engine.passages.getSourcePassages(this.#ctx(input.tenant_id, input.namespaces), {
        scopes: input.namespaces,
        sources: input.sources,
        recordedAt: input.recorded_time_cutoff,
        requireOffsets: input.source_time.kind === 'verified_fact_proof',
        ...(input.source_time.kind === 'event' ? passageEventBounds(input.source_time.valid_time, input.recorded_time_cutoff) : {}),
        limit: input.limit,
      })
      return rows.map(mapPgPassageRow)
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
          sourceAtomsOnly: input.source_atoms_only,
          ...(input.valid_time === undefined ? {} : passageEventBounds(input.valid_time, input.recorded_time_cutoff)),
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
  async getRetainCheckpoint(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<RetainCheckpoint | null> {
    try {
      const row = await this.#engine.v3.getRetainCheckpoint(this.#ctx(tenantId, [namespace]), namespace, sessionId)
      return row === null ? null : { ...row, namespace }
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async getRetainWindowSourceReceipt(
    tenantId: string, namespace: QualifiedNamespace, sessionId: string, sequenceOrStart: number, seqEnd?: number,
  ): Promise<RetainWindowSourceReceipt | null> {
    try {
      return await this.#engine.v3.getRetainWindowSourceReceipt(
        this.#ctx(tenantId, [namespace]), namespace, sessionId, sequenceOrStart, seqEnd,
      )
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async saveRetainCheckpoint(checkpoint: RetainCheckpoint, fence: RetainMemCellFence): Promise<RetainCheckpoint> {
    const { tenant_id: tenantId, namespace } = checkpoint
    try {
      const row = await this.#engine.v3.saveRetainCheckpoint(
        this.#ctx(tenantId, [namespace]), checkpoint, fence.expected_scope_epoch, fence.observation_ids, fence.expected_acl_version,
      )
      return { ...row, namespace }
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async commitMemCell(record: MemCellRecord, fence?: RetainMemCellFence): Promise<CommitMemCellResult> {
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
        ...(record.fragment_index === undefined ? {} : { fragmentIndex: record.fragment_index }),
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
        ...(record.superseded_fact_ids === undefined ? {} : { supersededFactIds: record.superseded_fact_ids }),
        ...(record.completed_retain_batch_keys === undefined ? {} : { completedRetainBatchKeys: record.completed_retain_batch_keys }),
        ...(fence === undefined ? {} : {
          expectedScopeEpoch: fence.expected_scope_epoch,
          ...(fence.expected_acl_version === undefined ? {} : { expectedAclVersion: fence.expected_acl_version }),
          batchObservationIds: fence.observation_ids,
        }),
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
        ...passageEventBounds(input.valid_time, input.recorded_time_cutoff),
        topK: input.limit,
      })
      const out: MemCellSearchHit[] = []
      for (const h of hits) {
        const mapped = mapPgMemCellRow(h.memcell)
        out.push(memcellSearchHit(mapped, h.score, out.length + 1))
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
        ...passageEventBounds(input.valid_time, input.recorded_time_cutoff),
        topK: input.limit,
      })
      const out: MemCellSearchHit[] = []
      for (const h of hits) {
        const mapped = mapPgMemCellRow(h.memcell)
        out.push(memcellSearchHit(mapped, h.score, out.length + 1))
      }
      return out
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getRetainSourceMemCellIds(
    tenantId: string, namespace: QualifiedNamespace, sessionId: string, windowStart: number, sequence: number, limit: number,
  ): Promise<readonly string[]> {
    try {
      return await this.#engine.v3.getRetainSourceMemCellIds(
        this.#ctx(tenantId, [namespace]), namespace, sessionId, windowStart, sequence, limit,
      )
    } catch (error: unknown) {
      mapPgError(error)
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
  async listRecentMemCells(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    limit: number,
    recordedTimeCutoff: string,
    offset = 0,
  ): Promise<readonly MemCellRecord[]> {
    try {
      const rows = await this.#engine.v3.listRecentMemCells(this.#ctx(tenantId, namespaces), {
        scopeIds: namespaces,
        limit,
        offset,
        recordedAt: recordedTimeCutoff,
      })
      return rows.map(mapPgMemCellRow)
    } catch (error: unknown) {
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async upsertMentalModel(record: MentalModelRecord, expectedScopeEpoch?: number, expectedAclVersion?: number): Promise<MentalModelRecord> {
    return this.#writeMentalModel(record, expectedScopeEpoch, undefined, expectedAclVersion)
  }

  /** @inheritdoc */
  async upsertMentalModelIfCurrent(record: MentalModelRecord, fence: MentalModelWriteFence): Promise<MentalModelRecord | null> {
    try {
      return await this.#writeMentalModel(record, fence.scope_epoch, fence)
    } catch (error: unknown) {
      if (error instanceof MemoryPipelineError && error.code === 'VERSION_CONFLICT') return null
      throw error
    }
  }

  async #writeMentalModel(
    record: MentalModelRecord,
    expectedScopeEpoch?: number,
    expectedReflection?: MentalModelWriteFence,
    expectedAclVersion?: number,
  ): Promise<MentalModelRecord> {
    try {
      await this.#engine.scopes.ensureScope(this.#ctx(record.tenant_id), {
        scopeId: record.namespace,
        namespaceKind: namespaceKindOf(record.namespace),
      })
      const row = await this.#engine.v3.upsertMentalModel(
        this.#ctx(record.tenant_id, [record.namespace]),
        this.#mentalModelInput(record, expectedScopeEpoch, expectedReflection, expectedAclVersion),
      )
      return mapPgMentalModelRow(row)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  #mentalModelInput(
    record: MentalModelRecord, expectedScopeEpoch?: number, expectedReflection?: MentalModelWriteFence, expectedAclVersion?: number,
  ): PgUpsertMentalModelInput {
    return {
      modelId: record.model_id,
      ...(expectedReflection === undefined ? {} : { expectedReflection }),
      ...(expectedScopeEpoch === undefined ? {} : { expectedScopeEpoch }),
      ...(expectedAclVersion === undefined ? {} : { expectedAclVersion }),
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
      ...(record.centroid_vector === undefined ? {} : { centroidVector: record.centroid_vector }),
      ...(record.cluster_count === undefined ? {} : { clusterCount: record.cluster_count }),
      updatedAt: record.updated_at,
      ...(record.scene_projection === undefined ? {} : { sceneProjection: record.scene_projection }),
    }
  }

  /** @inheritdoc */
  async commitSceneModels(changes: readonly {
    readonly record: MentalModelRecord
    readonly fence: MentalModelWriteFence
  }[]): Promise<readonly MentalModelRecord[] | null> {
    const first = changes[0]?.record
    if (first === undefined) return []
    if (changes.some(({ record }) => record.tenant_id !== first.tenant_id || record.namespace !== first.namespace)) {
      throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'Scene changes require one tenant and namespace' })
    }
    try {
      const rows = await this.#engine.v3.commitSceneModels(
        this.#ctx(first.tenant_id, [first.namespace]),
        changes.map(({ record, fence }) => this.#mentalModelInput(record, fence.scope_epoch, fence)),
      )
      return rows.map(mapPgMentalModelRow)
    } catch (error: unknown) {
      if (error instanceof ConflictError) return null
      mapPgError(error)
    }
  }

  /** @inheritdoc */
  async listMentalModels(input: ListMentalModelsInput): Promise<readonly MentalModelRecord[]> {
    try {
      const rows = await this.#engine.v3.listMentalModels(this.#ctx(input.tenant_id, input.namespaces), {
        scopeIds: input.namespaces,
        ...(input.model_ids === undefined ? {} : { modelIds: input.model_ids }),
        ...(input.model_kind === undefined ? {} : { modelKind: input.model_kind }),
        ...(input.model_key === undefined ? {} : { modelKey: input.model_key }),
        ...(input.recorded_time_cutoff === undefined ? {} : { recordedTimeCutoff: new Date(input.recorded_time_cutoff) }),
        ...(input.model_key_prefix === undefined ? {} : { modelKeyPrefix: input.model_key_prefix }),
        ...(input.scene_key === undefined ? {} : { sceneKey: input.scene_key }),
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
        ...(input.exclude_model_kinds === undefined ? {} : { excludeModelKinds: input.exclude_model_kinds }),
        ...(input.scene_documents_only === true ? { sceneDocumentsOnly: true } : {}),
        ...(input.exclude_scene_documents === true ? { excludeSceneDocuments: true } : {}),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      return hits.map(h => mentalModelSearchHit(mapPgMentalModelRow(h.model), h.score, h.rank))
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
        ...(input.exclude_model_kinds === undefined ? {} : { excludeModelKinds: input.exclude_model_kinds }),
        ...(input.scene_documents_only === true ? { sceneDocumentsOnly: true } : {}),
        ...(input.exclude_scene_documents === true ? { excludeSceneDocuments: true } : {}),
        recordedAt: input.recorded_time_cutoff,
        topK: input.limit,
      })
      return hits.map(h => mentalModelSearchHit(mapPgMentalModelRow(h.model), h.score, h.rank))
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async markMentalModelsDirtyForSources(input: MarkMentalModelsDirtyInput, fence?: RetainScopeFence): Promise<number> {
    try {
      return await this.#engine.v3.markMentalModelsDirtyForSources(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        ...(fence === undefined ? {} : { expectedScopeEpoch: fence.expected_scope_epoch }),
        ...(fence?.expected_acl_version === undefined ? {} : { expectedAclVersion: fence.expected_acl_version }),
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
        ...(input.replacement_edge_id === undefined ? {} : { replacementEdgeId: input.replacement_edge_id }),
        validTo: input.valid_to,
        nowIso: input.now_iso,
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchByTimeRange(input: TimeRangeSearchInput): Promise<TimeRangeSearchResult> {
    if (input.namespaces.length === 0) return { memcells: [], facts: [] }
    if (Number.isNaN(Date.parse(input.start_utc)) || Number.isNaN(Date.parse(input.end_utc))) {
      return { memcells: [], facts: [] }
    }
    try {
      const ctx = this.#ctx(input.tenant_id, input.namespaces)
      const [mcRows, factRows] = await Promise.all([
        this.#engine.v3.searchMemCellsByTimeRange(ctx, {
          scopeIds: input.namespaces,
          startUtc: input.start_utc,
          endUtc: input.end_utc,
          recordedAt: input.recorded_time_cutoff,
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
        this.#engine.facts.searchFactsByTimeRange(ctx, {
          namespaces: input.namespaces,
          startUtc: input.start_utc,
          endUtc: input.end_utc,
          recordedAt: input.recorded_time_cutoff,
          ...(input.activeOnly === undefined ? {} : { activeOnly: input.activeOnly }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        }),
      ])
      return {
        memcells: mcRows.map(mapPgMemCellRow),
        facts: factRows.map(mapPgFactRow),
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getAdjacentMemCells(input: AdjacentMemCellsInput): Promise<readonly MemCellRecord[]> {
    try {
      const rows = await this.#engine.v3.getAdjacentMemCells(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        sessionId: input.session_id,
        anchorSeqStart: input.anchor_seq_start,
        anchorSeqEnd: input.anchor_seq_end,
        ...(input.anchor_fragment_index === undefined ? {} : { anchorFragmentIndex: input.anchor_fragment_index }),
        radius: input.radius,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })
      return rows.map(mapPgMemCellRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async listActiveFactsBySubject(input: ListActiveFactsBySubjectInput): Promise<readonly FactVersionRecord[]> {
    if (input.namespaces.length === 0 || input.subject_ids.length === 0) return []
    try {
      const rows = await this.#engine.facts.listActiveFactsBySubject(this.#ctx(input.tenant_id, input.namespaces), {
        namespaces: input.namespaces,
        subjectIds: input.subject_ids,
        ...(input.snapshot === undefined ? {} : { snapshot: {
          validAt: input.snapshot.valid_at_utc,
          recordedAt: input.snapshot.recorded_at_utc,
        } }),
        ...(input.match_exact === undefined ? {} : { matchExact: input.match_exact }),
        ...(input.read_at_utc === undefined ? {} : { readAt: input.read_at_utc }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })
      return rows.map(mapPgFactRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async markMemCellsSupersededByFact(input: MarkMemCellsSupersededInput, fence?: RetainScopeFence): Promise<number> {
    if (input.memcell_ids.length === 0 || input.superseded_fact_id.trim().length === 0) return 0
    try {
      return await this.#engine.v3.markMemCellsSupersededByFact(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        memcellIds: input.memcell_ids,
        supersededFactId: input.superseded_fact_id,
        ...(fence === undefined ? {} : { expectedScopeEpoch: fence.expected_scope_epoch }),
        ...(fence?.expected_acl_version === undefined ? {} : { expectedAclVersion: fence.expected_acl_version }),
      })
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async commitV9ExtractionAndReconciliation(input: V9CommitWindowInput): Promise<V9CommitWindowResult> {
    try {
      const ctx = this.#ctx(input.tenant_id, [input.namespace])
      const pgEpisodes: readonly PgV9CommitEpisodeInput[] = input.episodes.map(ep => ({
        episodeId: ep.episode_id,
        sessionId: ep.session_id,
        seqStart: ep.seq_start,
        seqEnd: ep.seq_end,
        validFrom: ep.valid_from,
        validTo: ep.valid_to,
        narrativeText: ep.narrative_text,
        supportGroups: ep.support_groups.map(group => group.map(toPgV9SourceRef)),
        ...(ep.community_key === undefined ? {} : { communityKey: ep.community_key }),
        ...(ep.embedding_vector === undefined ? {} : { embeddingVector: ep.embedding_vector }),
      }))
      const cc = input.checkpoint_completion
      const res = await this.#engine.v9.commitV9ExtractionAndReconciliation(ctx, {
        namespace: input.namespace,
        expectedScopeEpoch: input.expected_scope_epoch,
        ...(input.expected_acl_version === undefined ? {} : { expectedAclVersion: input.expected_acl_version }),
        sourceObservationIds: input.source_observation_ids,
        episodes: pgEpisodes,
        actions: input.actions.map(toPgV9Action),
        ...(input.embedding_space_id === undefined ? {} : { embeddingSpaceId: input.embedding_space_id }),
        ...(input.model_fingerprint === undefined ? {} : { modelFingerprint: input.model_fingerprint }),
        ...(input.model_run_id === undefined ? {} : { modelRunId: input.model_run_id }),
        nowIso: input.now_iso,
        ...(cc === undefined ? {} : {
          checkpointCompletion: {
            sessionId: cc.session_id,
            seqStart: cc.seq_start,
            seqEnd: cc.seq_end,
            passageTargetTokens: cc.passage_target_tokens,
            passageMaxTokens: cc.passage_max_tokens,
            ...(cc.reservation_token === undefined ? {} : { reservationToken: cc.reservation_token }),
            sourceReceipt: cc.source_receipt,
            ...(cc.unresolved_transition_count === undefined ? {} : { unresolvedTransitionCount: cc.unresolved_transition_count }),
            ...(cc.window_unresolved_transition_count === undefined
              ? {}
              : { windowUnresolvedTransitionCount: cc.window_unresolved_transition_count }),
          },
        }),
      })
      const createdIds = [...new Set([...res.addedFactIds, ...res.updatedFactIds, ...res.extendedFactIds])]
      const hydratedFacts = createdIds.length === 0
        ? []
        : await this.getFactsByIds(input.tenant_id, [input.namespace], createdIds)
      const byId = new Map(hydratedFacts.map(f => [f.fact_id, f]))
      const pick = (ids: readonly string[]): FactVersionRecord[] =>
        ids.flatMap((id) => {
          const fact = byId.get(id)
          return fact === undefined ? [] : [fact]
        })
      return {
        episodes: res.episodes.map(mapPgV9EpisodeRow),
        added_facts: pick(res.addedFactIds),
        updated_facts: pick(res.updatedFactIds),
        extended_facts: pick(res.extendedFactIds),
        invalidated_fact_ids: res.invalidatedFactIds,
        noop_fact_ids: res.noopFactIds,
        incidences_created: res.incidencesCreated,
        incidences_closed: res.incidencesClosed,
        passages_superseded: res.passagesSuperseded,
        syntheses_marked_dirty: res.synthesesMarkedDirty,
        ...(res.completedSourceSummary === undefined ? {} : { completed_source_summary: res.completedSourceSummary }),
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchUnifiedDense(input: V9UnifiedDenseSearchInput): Promise<readonly V9UnifiedStorageHit[]> {
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    try {
      const hits = await this.#engine.v9.searchUnifiedDense(this.#ctx(input.tenant_id, input.namespaces), {
        namespaces: input.namespaces,
        queryVector: input.query_vector,
        embeddingSpaceId: input.embedding_space_id,
        temporalWindow: { startUtc: input.temporal_window.start_utc, endUtc: input.temporal_window.end_utc },
        recordedCutoffIso: input.recorded_time_cutoff,
        ...(input.granularities === undefined ? {} : { granularities: input.granularities }),
        ...(input.exclude_node_ids === undefined ? {} : { excludeNodeIds: input.exclude_node_ids }),
        limit: input.limit,
      })
      return hits.map(mapPgV9UnifiedHit)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchUnifiedBm25(input: V9UnifiedBm25SearchInput): Promise<readonly V9UnifiedStorageHit[]> {
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    try {
      const hits = await this.#engine.v9.searchUnifiedBm25(this.#ctx(input.tenant_id, input.namespaces), {
        namespaces: input.namespaces,
        query: input.query,
        temporalWindow: { startUtc: input.temporal_window.start_utc, endUtc: input.temporal_window.end_utc },
        recordedCutoffIso: input.recorded_time_cutoff,
        ...(input.embedding_space_id === undefined ? {} : { embeddingSpaceId: input.embedding_space_id }),
        ...(input.granularities === undefined ? {} : { granularities: input.granularities }),
        ...(input.exclude_node_ids === undefined ? {} : { excludeNodeIds: input.exclude_node_ids }),
        limit: input.limit,
      })
      return hits.map(mapPgV9UnifiedHit)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async searchUnifiedTemporal(input: V9UnifiedTemporalSearchInput): Promise<readonly V9UnifiedStorageHit[]> {
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    try {
      const hits = await this.#engine.v9.searchUnifiedTemporal(this.#ctx(input.tenant_id, input.namespaces), {
        namespaces: input.namespaces,
        temporalWindow: { startUtc: input.temporal_window.start_utc, endUtc: input.temporal_window.end_utc },
        recordedCutoffIso: input.recorded_time_cutoff,
        ...(input.embedding_space_id === undefined ? {} : { embeddingSpaceId: input.embedding_space_id }),
        ...(input.granularities === undefined ? {} : { granularities: input.granularities }),
        ...(input.exclude_node_ids === undefined ? {} : { excludeNodeIds: input.exclude_node_ids }),
        limit: input.limit,
      })
      return hits.map(mapPgV9UnifiedHit)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async getV9NodesByIds(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly node_ids: readonly string[]
    readonly temporal_window: V9TemporalWindow
    readonly recorded_time_cutoff: string
    readonly embedding_space_id?: string | undefined
  }): Promise<ReadonlyMap<string, V9UnifiedStorageHit>> {
    if (input.namespaces.length === 0 || input.node_ids.length === 0) return new Map()
    try {
      const rows = await this.#engine.v9.getV9NodesByIds(this.#ctx(input.tenant_id, input.namespaces), {
        namespaces: input.namespaces,
        nodeIds: input.node_ids,
        temporalWindow: { startUtc: input.temporal_window.start_utc, endUtc: input.temporal_window.end_utc },
        recordedCutoffIso: input.recorded_time_cutoff,
        ...(input.embedding_space_id === undefined ? {} : { embeddingSpaceId: input.embedding_space_id }),
      })
      const out = new Map<string, V9UnifiedStorageHit>()
      for (const [key, hit] of rows.entries()) {
        out.set(key, mapPgV9UnifiedHit(hit))
      }
      return out
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async listEligibleIncidencesByEntities(
    input: V9ListEligibleIncidencesInput,
  ): Promise<readonly V9EligibleIncidenceMatch[]> {
    if (input.namespaces.length === 0 || input.entity_norms.length === 0 || input.limit <= 0) return []
    try {
      const rows = await this.#engine.v9.listEligibleIncidencesByEntities(
        this.#ctx(input.tenant_id, input.namespaces),
        {
          namespaces: input.namespaces,
          entityNorms: input.entity_norms,
          temporalWindow: { startUtc: input.temporal_window.start_utc, endUtc: input.temporal_window.end_utc },
          recordedCutoffIso: input.recorded_time_cutoff,
          ...(input.embedding_space_id === undefined ? {} : { embeddingSpaceId: input.embedding_space_id }),
          limit: input.limit,
        },
      )
      return rows.map(mapPgV9IncidenceMatch)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async listActiveGraphForConsolidation(
    tenantId: string,
    namespace: QualifiedNamespace,
  ): Promise<V9ActiveConsolidationGraph> {
    try {
      const snap = await this.#engine.v9.listActiveGraphForConsolidation(this.#ctx(tenantId, [namespace]), namespace)
      const factIds = snap.facts.map(f => f.fact_id)
      const facts = factIds.length === 0
        ? []
        : await this.getFactsByIds(tenantId, [namespace], factIds)
      return {
        tenant_id: tenantId,
        namespace,
        log_position: snap.logPosition,
        episodes: snap.episodes.map(mapPgV9EpisodeRow),
        facts,
        fact_trust: snap.factTrust,
        incidences: snap.incidences.map(mapPgV9IncidenceRow),
        existing_syntheses: snap.existingSyntheses.map(mapPgV9SynthesisRow),
      }
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async listV9Syntheses(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    communityKey?: string,
    dirtyOnly?: boolean,
  ): Promise<readonly V9SynthesisRecord[]> {
    if (namespaces.length === 0) return []
    try {
      const rows = await this.#engine.v9.listV9Syntheses(
        this.#ctx(tenantId, namespaces),
        namespaces,
        communityKey,
        dirtyOnly,
      )
      return rows.map(mapPgV9SynthesisRow)
    } catch (err: unknown) {
      mapPgError(err)
    }
  }

  /** @inheritdoc */
  async upsertV9Synthesis(input: V9UpsertSynthesisInput): Promise<V9SynthesisRecord> {
    try {
      const row = await this.#engine.v9.upsertV9Synthesis(this.#ctx(input.tenant_id, [input.namespace]), {
        namespace: input.namespace,
        synthesisId: input.synthesis_id,
        communityKey: input.community_key,
        validFrom: input.valid_from,
        validTo: input.valid_to,
        coveredLogPosition: input.covered_log_position,
        summaryText: input.summary_text,
        supportGroups: input.support_groups.map(group => group.map(toPgV9SourceRef)),
        ...(input.embedding_space_id === undefined ? {} : { embeddingSpaceId: input.embedding_space_id }),
        ...(input.model_fingerprint === undefined ? {} : { modelFingerprint: input.model_fingerprint }),
        ...(input.embedding_vector === undefined ? {} : { embeddingVector: input.embedding_vector }),
        expectedScopeEpoch: input.expected_scope_epoch,
        ...(input.expected_acl_version === undefined ? {} : { expectedAclVersion: input.expected_acl_version }),
        nowIso: input.now_iso,
        ...(input.trust === undefined ? {} : { trust: input.trust }),
      })
      return mapPgV9SynthesisRow(row)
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
