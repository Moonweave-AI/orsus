/** Stage 1 observation ingestion repository with IN-01 source identity idempotency and read-your-writes working state. */

import type { PoolClient } from 'pg'
import { partitionPgDiscourseUnits, type PgAtomicDiscourseSpan } from '../discourse.ts'
import {
  appendNamespaceChangeLog,
  asPgDatabaseError,
  lockAdvisoryKeys,
  lockScopeStates,
  parseNullablePgInt,
  parsePgInt,
  PgConnectionManager,
  registerMemoryObjectVersion,
  toUtcDate,
} from '../connection.ts'
import { AuthorizationError, ConflictError, DeletionEpochConflictError, ObservationIdentityConflictError, ValidationError } from '../errors.ts'
import {
  canonicalizeContent,
  computeContentSha256,
  computeDedupKey,
  computeSegmentationJobKey,
  mintId,
  sha256Hex,
} from '../hashing.ts'
import type {
  IngestObservationInput,
  IngestObservationReceipt,
  Modality,
  ObservationProcessingStatus,
  ObservationRecord,
  RetentionStatus,
  SourceKind,
  SpeakerRole,
  TenantContext,
  TimePrecision,
  TimeQuality,
  TransactionBarrierHooks,
  WorkingStateRecord,
  WorkingStateSourceIds,
} from '../types.ts'
import { enqueueJobInTx } from './jobs.ts'

interface ObservationRow {
  tenant_id: string
  observation_id: string
  namespace: string
  owner_id: string
  session_id: string
  seq: string
  source_id: string
  source_event_id: string
  dedup_key: string
  event_time: Date | null
  raw_event_time: string | null
  received_at: Date
  time_precision: TimePrecision
  time_basis: string
  time_quality: TimeQuality
  speaker_id: string
  speaker_role: SpeakerRole
  source_kind: SourceKind
  modality: Modality
  content: string | null
  object_uri: string | null
  content_sha256: string
  canonical_content_sha256: string | null
  parent_observation_id: string | null
  tool_execution_id: string | null
  retention_policy_id: string
  acl_version: string
  processing_status: ObservationProcessingStatus
  retention_status: RetentionStatus
  namespace_log_position: string | null
  metadata: Readonly<Record<string, unknown>>
}

function mapObservationRow(row: ObservationRow): ObservationRecord {
  return {
    tenantId: row.tenant_id,
    observationId: row.observation_id,
    namespace: row.namespace,
    ownerId: row.owner_id,
    sessionId: row.session_id,
    seq: parsePgInt(row.seq),
    sourceId: row.source_id,
    sourceEventId: row.source_event_id,
    dedupKey: row.dedup_key,
    eventTime: row.event_time,
    rawEventTime: row.raw_event_time,
    receivedAt: row.received_at,
    timePrecision: row.time_precision,
    timeBasis: row.time_basis,
    timeQuality: row.time_quality,
    speakerId: row.speaker_id,
    speakerRole: row.speaker_role,
    sourceKind: row.source_kind,
    modality: row.modality,
    content: row.content,
    objectUri: row.object_uri,
    contentSha256: row.content_sha256,
    ...(row.canonical_content_sha256 == null ? {} : { contentCoordinateSpace: 'literal_v2' as const }),
    parentObservationId: row.parent_observation_id,
    toolExecutionId: row.tool_execution_id,
    retentionPolicyId: row.retention_policy_id,
    aclVersion: parsePgInt(row.acl_version),
    processingStatus: row.processing_status,
    retentionStatus: row.retention_status,
    namespaceLogPosition: parseNullablePgInt(row.namespace_log_position),
    metadata: row.metadata,
  }
}

export type { WorkingStateRecord } from '../types.ts'

/** Stored session state cursor row (Sections 11 & 12). */
export interface SessionStateRecord {
  readonly tenantId: string
  readonly sessionId: string
  readonly namespace: string
  readonly lastCommittedSeq: number
  readonly segmentationCursorSeq: number
  readonly carryFromObservationId: string | null
  readonly provisionalTail: readonly unknown[]
  readonly version: number
  readonly fence: number
  readonly updatedAt: Date
}

async function readProjectionWatermarkInTx(
  client: PoolClient,
  tenantId: string,
  scopeId: string,
  indexName: string,
): Promise<number> {
  const res = await client.query<{ contiguous_position: string }>(
    `SELECT contiguous_position
     FROM memory.projection_offsets
     WHERE tenant_id = $1 AND index_name = $2 AND scope_id = $3`,
    [tenantId, indexName, scopeId],
  )
  const row = res.rows[0]
  return row !== undefined ? parsePgInt(row.contiguous_position) : 0
}

interface WorkingStateRow {
  readonly tenant_id: string
  readonly session_id: string
  readonly namespace: string
  readonly active_goal: string | null
  readonly constraints: readonly unknown[]
  readonly pending_actions: readonly unknown[]
  readonly unresolved_questions: readonly unknown[]
  readonly source_observation_ids: unknown
  readonly recent_observation_ids: readonly string[]
  readonly version: string
  readonly updated_at: Date
}

function recordField(input: unknown, key: string): unknown {
  if (typeof input !== 'object' || input === null) return undefined
  const record: Record<string, unknown> = { ...input }
  return record[key]
}

function linkedId(item: unknown, field = 'observation_id'): string | undefined {
  const id = recordField(item, field)
  return typeof id === 'string' ? id : undefined
}

function stateSources(input: unknown): WorkingStateSourceIds {
  const ids = (field: string): string[] => {
    const values = recordField(input, field)
    return Array.isArray(values) ? values.map((value: unknown) => typeof value === 'string' ? value : '') : []
  }
  return {
    activeGoal: linkedId(input, 'activeGoal') ?? null,
    constraints: ids('constraints'),
    pendingActions: ids('pendingActions'),
    unresolvedQuestions: ids('unresolvedQuestions'),
  }
}

async function liveWorkingSources(
  client: PoolClient,
  tenantId: string,
  namespace: string,
  sessionId: string,
  ids: ReadonlySet<string>,
): Promise<ReadonlyMap<string, ObservationRecord>> {
  if (ids.size === 0) return new Map()
  const { rows } = await client.query<ObservationRow>(
    `WITH RECURSIVE lineage(root_id, ancestor_id) AS (
       SELECT observation_id, observation_id
       FROM memory.observations
       WHERE tenant_id = $1 AND namespace = $2 AND session_id = $3
         AND observation_id = ANY($4::text[]) AND retention_status = 'active'
       UNION
       SELECT l.root_id, o.parent_observation_id
       FROM lineage l JOIN memory.observations o
         ON o.tenant_id = $1 AND o.observation_id = l.ancestor_id
       WHERE o.parent_observation_id IS NOT NULL
     )
     SELECT root.* FROM memory.observations root
     WHERE root.tenant_id = $1 AND root.namespace = $2 AND root.session_id = $3
       AND root.observation_id = ANY($4::text[]) AND root.retention_status = 'active'
       AND NOT EXISTS (
         SELECT 1 FROM lineage l
         LEFT JOIN memory.observations o ON o.tenant_id = $1 AND o.observation_id = l.ancestor_id
         WHERE l.root_id = root.observation_id AND (
           o.observation_id IS NULL OR o.retention_status IN ('tombstoned', 'purged')
           OR EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1 AND (
               (t.target_type = 'scope' AND t.scope_id = o.namespace)
               OR (t.target_type = 'observation' AND t.target_id IN (l.ancestor_id, o.metadata->>'original_source_id'))
             )
           )
         )
       )`,
    [tenantId, namespace, sessionId, [...ids]],
  )
  return new Map(rows.map(row => [row.observation_id, mapObservationRow(row)]))
}

async function ensureSourceEmbeddingJob(
  client: PoolClient, source: ObservationRecord, aclVersion: number,
): Promise<string> {
  const { job } = await enqueueJobInTx(client, source.tenantId, {
    scopeId: source.namespace,
    jobType: 'encode',
    idempotencyKey: `source-embedding:${source.observationId}`,
    payload: {
      projection: 'retain.v8', stage: 'source_dense', namespace: source.namespace, session_id: source.sessionId,
      target_seq: source.seq, observation_id: source.observationId, acl_version: aclVersion,
    },
  })
  return job.jobId
}

async function readWorkingStateInTx(
  client: PoolClient,
  tenantId: string,
  namespace: string,
  sessionId: string,
): Promise<WorkingStateRecord | null> {
  const result = await client.query<WorkingStateRow>(
    'SELECT * FROM memory.working_state WHERE tenant_id = $1 AND namespace = $2 AND session_id = $3',
    [tenantId, namespace, sessionId],
  )
  const row = result.rows[0]
  if (row === undefined) return null
  const stored = stateSources(row.source_observation_ids)
  const live = await liveWorkingSources(client, tenantId, namespace, sessionId, new Set([
    ...row.recent_observation_ids,
    ...(stored.activeGoal === null ? [] : [stored.activeGoal]),
    ...stored.unresolvedQuestions,
    ...stored.constraints,
    ...stored.pendingActions,
    ...[...row.constraints, ...row.pending_actions].flatMap((item) => {
      const sourceId = linkedId(item)
      const resultId = linkedId(item, 'result_observation_id')
      return [sourceId, resultId].filter((id): id is string => id !== undefined)
    }),
  ]))
  const retain = (items: readonly unknown[], sources: readonly string[]) => items.flatMap((item, index) => {
    const id = sources[index] ?? linkedId(item)
    return id !== undefined && live.has(id) ? [{ item, id }] : []
  })
  const constraints = retain(row.constraints, stored.constraints)
  const pending = retain(row.pending_actions, stored.pendingActions)
  const questions = retain(row.unresolved_questions, stored.unresolvedQuestions)
  const goalId = stored.activeGoal !== null && live.has(stored.activeGoal) ? stored.activeGoal : null
  const recentObservations = row.recent_observation_ids.flatMap((id) => {
    const observation = live.get(id)
    return observation === undefined ? [] : [observation]
  })
  return {
    tenantId,
    namespace,
    sessionId,
    activeGoal: goalId === null ? null : row.active_goal,
    constraints: constraints.map(entry => entry.item),
    pendingActions: pending.map(({ item }) => {
      const status = recordField(item, 'status')
      const resultId = linkedId(item, 'result_observation_id')
      if ((status === 'completed' || status === 'failed') && (resultId === undefined || !live.has(resultId))
        && typeof item === 'object' && item !== null) {
        return { ...item, status: 'pending', result_observation_id: undefined }
      }
      return item
    }),
    unresolvedQuestions: questions.map(entry => entry.item),
    sourceIds: {
      activeGoal: goalId,
      constraints: constraints.map(entry => entry.id),
      pendingActions: pending.map(entry => entry.id),
      unresolvedQuestions: questions.map(entry => entry.id),
    },
    recentObservationIds: recentObservations.map(observation => observation.observationId),
    recentObservations,
    version: parsePgInt(row.version),
    updatedAt: row.updated_at,
  }
}

/**
 * Write a session's checked working state after source revocation.
 * @param client - Tenant transaction holding the affected scope locks.
 * @param tenantId - Tenant identifier.
 * @param namespaces - Scopes fenced by the deletion transaction.
 */
export async function pruneWorkingStatesInTx(
  client: PoolClient,
  tenantId: string,
  namespaces: readonly string[],
): Promise<void> {
  const { rows } = await client.query<{ namespace: string; session_id: string }>(
    'SELECT namespace, session_id FROM memory.working_state WHERE tenant_id = $1 AND namespace = ANY($2::text[])',
    [tenantId, namespaces],
  )
  for (const row of rows) {
    const state = await readWorkingStateInTx(client, tenantId, row.namespace, row.session_id)
    if (state === null) continue
    await client.query(
      `UPDATE memory.working_state
       SET active_goal = $4, constraints = $5, pending_actions = $6, unresolved_questions = $7,
           source_observation_ids = $8, recent_observation_ids = $9, version = version + 1, updated_at = clock_timestamp()
       WHERE tenant_id = $1 AND namespace = $2 AND session_id = $3
         AND (active_goal, constraints, pending_actions, unresolved_questions, source_observation_ids, recent_observation_ids)
             IS DISTINCT FROM ($4::text, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::text[])`,
      [tenantId, row.namespace, row.session_id, state.activeGoal, JSON.stringify(state.constraints),
        JSON.stringify(state.pendingActions), JSON.stringify(state.unresolvedQuestions),
        JSON.stringify(state.sourceIds), state.recentObservationIds],
    )
  }
}

function requireSourceSpanMaxCodePoints(value: number | undefined): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new ValidationError('Source span maximum must be a positive safe integer')
  }
}

async function readSourceMaterialization(
  client: PoolClient,
  observation: ObservationRecord,
): Promise<IngestObservationReceipt['sourceMaterialization']> {
  if (observation.retentionStatus !== 'active' || observation.parentObservationId !== null) return undefined
  switch (observation.sourceId) {
    case 'orsus-bridge':
      if (observation.metadata['orsus_write_origin'] !== 'declared_write'
        || observation.speakerRole !== 'system' || observation.sourceKind !== 'imported_record') return undefined
      break
    case 'orsus-review-queue':
    case 'orsus-extraction-receipt':
    case 'orsus-extraction-intent':
      return undefined
  }
  const { rows: [row] } = await client.query<{ readonly live_source: boolean; readonly searchable: boolean }>(`
    SELECT NOT EXISTS (SELECT 1 FROM memory.tombstones t
      WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = $2)
         OR (t.target_type = 'observation' AND t.target_id = ANY($4::text[])))) AS live_source,
      EXISTS (SELECT 1 FROM memory.raw_passages p
        WHERE p.tenant_id = $1 AND p.namespace = $2 AND p.observation_id = $3
          AND p.source_atom AND p.retention_status = 'active') AS searchable`,
  [observation.tenantId, observation.namespace, observation.observationId,
    [observation.observationId, typeof observation.metadata['original_source_id'] === 'string'
      ? observation.metadata['original_source_id'] : observation.observationId]])
  if (row?.live_source !== true) return undefined
  if (row.searchable) return 'searchable_text'
  return (observation.content === null || observation.content.trim() === '') && observation.objectUri !== null ? 'locator_only' : undefined
}

/**
 * Repository implementing Stage 1 observation ingestion, IN-01 source-identity deduplication,
 * 409 conflict detection, working state read-your-writes, and per-`(scope, session, target_seq)`
 * segmentation job scheduling (Sections 11 & 25.9).
 */
export class ObservationRepository {
  readonly #conn: PgConnectionManager
  readonly #sourceSpanMaxCodePoints: number | undefined

  /**
   * Create an observation repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   * @param sourceSpanMaxCodePoints - Default source span size in Unicode code points.
   */
  constructor(conn: PgConnectionManager, sourceSpanMaxCodePoints?: number) {
    requireSourceSpanMaxCodePoints(sourceSpanMaxCodePoints)
    this.#conn = conn
    this.#sourceSpanMaxCodePoints = sourceSpanMaxCodePoints
  }

  /**
   * Atomically ingest one observation following Section 25.9 lock ordering:
   * `scope_state` (FOR SHARE) -> source-identity advisory lock -> session sequence ->
   * insert observation + object version + working state + namespace log + outbox +
   * `(scope, session_id, target_seq)` segmentation job. Retries require matching namespace, session, and content hash.
   * @param ctx - Authenticated tenant context.
   * @param input - Observation payload.
   * @param hooks - Optional deterministic barrier hooks for concurrency tests.
   * @returns Authoritative ingestion receipt with watermarks.
   */
  async ingest(
    ctx: TenantContext,
    input: IngestObservationInput,
    hooks?: TransactionBarrierHooks,
  ): Promise<IngestObservationReceipt> {
    if (input.content === null && (input.objectUri === undefined || input.objectUri === null)) {
      throw new ValidationError('Observation requires non-null content or objectUri')
    }
    const sourceSpanMaxCodePoints = input.sourceSpanMaxCodePoints ?? this.#sourceSpanMaxCodePoints
    requireSourceSpanMaxCodePoints(sourceSpanMaxCodePoints)
    const { content } = input
    if (content !== null && (!content.isWellFormed() || content.includes('\0'))) {
      throw new ValidationError('Observation text must contain valid Unicode scalar values and exclude NUL')
    }
    const objectUri = input.objectUri ?? null
    const rawIdentity = content ?? `object_uri:${objectUri ?? ''}`
    const contentSha256 = sha256Hex(rawIdentity)
    const canonicalContentSha256 = sha256Hex(JSON.stringify([content === null ? null : canonicalizeContent(content), objectUri]))
    const matchesSourceContent = (row: ObservationRow): boolean => row.canonical_content_sha256 == null
      ? row.content_sha256 === computeContentSha256(content, objectUri)
      : row.canonical_content_sha256 === canonicalContentSha256
    const dedupKey = computeDedupKey(ctx.tenantId, input.sourceId, input.sourceEventId)
    const eventTime = input.eventTime !== undefined && input.eventTime !== null
      ? toUtcDate(input.eventTime, 'eventTime')
      : null
    const receivedAt = input.receivedAt !== undefined && input.receivedAt !== null
      ? toUtcDate(input.receivedAt, 'receivedAt')
      : null

    try {
      return await this.#conn.withTenantTransaction(ctx, async (client) => {
        // Lock Order Step 1: pre-created scope_state FOR SHARE.
        const [scope] = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
        if (scope === undefined || !scope.ingestionEnabled) {
          throw new AuthorizationError('Ingestion is disabled for target scope', {
            scopeId: input.namespace,
          })
        }
        if (input.expectedScopeEpoch !== undefined && input.expectedScopeEpoch !== scope.deletionEpoch) {
          throw new ConflictError('Observation scope epoch changed before the authorized intake')
        }
        const original = input.metadata?.['original_source_id']
        const tombstoneTargets = [
          input.observationId ?? null,
          dedupKey,
          input.sourceEventId,
          typeof original === 'string' ? original : null,
        ].filter((id): id is string => id !== null)
        if (input.nativeSourceRecordedAt !== undefined) {
          const recorded = input.nativeSourceRecordedAt === null ? null : toUtcDate(input.nativeSourceRecordedAt, 'nativeSourceRecordedAt')
          const { rows: [withdrawn] } = await client.query<{ readonly blocked: boolean }>(`SELECT EXISTS (
            SELECT 1 FROM memory.tombstones t
            WHERE t.tenant_id = $1 AND t.scope_id = $2 AND
              ((t.target_type = 'scope' AND ($3::timestamptz IS NULL OR t.deleted_at >= $3))
              OR (t.target_type = 'observation' AND t.target_id = ANY($4::text[])))
          ) AS blocked`,
          [ctx.tenantId, input.namespace, recorded, tombstoneTargets])
          if (withdrawn?.blocked === true) {
            throw new DeletionEpochConflictError('Session source predates a withdrawal or lacks a trusted recording time')
          }
        } else {
          const { rows: [withdrawn] } = await client.query<{ readonly blocked: boolean }>(`SELECT EXISTS (
            SELECT 1 FROM memory.tombstones t
            WHERE t.tenant_id = $1 AND t.scope_id = $2
              AND t.target_type = 'observation' AND t.target_id = ANY($3::text[])
          ) AS blocked`,
          [ctx.tenantId, input.namespace, tombstoneTargets])
          if (withdrawn?.blocked === true) {
            throw new DeletionEpochConflictError('Observation source has been withdrawn')
          }
        }
        await hooks?.afterScopeLock?.()

        // Lock Order Step 3 (no job lock in ingest): sorted advisory lock on source identity
        // and session sequence domain so concurrent duplicates serialize cleanly.
        await lockAdvisoryKeys(client, 'source', [dedupKey])
        await hooks?.afterAdvisoryLock?.()

        const existingRes = await client.query<ObservationRow>(
          `SELECT * FROM memory.observations
           WHERE tenant_id = $1 AND source_id = $2 AND source_event_id = $3`,
          [ctx.tenantId, input.sourceId, input.sourceEventId],
        )
        const existingRow = existingRes.rows[0]
        if (existingRow !== undefined) {
          if (existingRow.namespace !== input.namespace
            || existingRow.session_id !== input.sessionId
            || !matchesSourceContent(existingRow)) {
            throw new ObservationIdentityConflictError()
          }
          const workingState = await readWorkingStateInTx(client, ctx.tenantId, input.namespace, input.sessionId)
          const existingObs = mapObservationRow(existingRow)
          if (existingObs.retentionStatus === 'tombstoned' || existingObs.retentionStatus === 'purged'
            || (input.nativeSourceRecordedAt !== undefined && existingObs.retentionStatus !== 'active')) {
            throw new DeletionEpochConflictError('The original Session observation has been withdrawn')
          }
          const knowledgeWatermark = await readProjectionWatermarkInTx(
            client,
            ctx.tenantId,
            existingObs.namespace,
            'knowledge',
          )
          const indexWatermark = await readProjectionWatermarkInTx(
            client,
            ctx.tenantId,
            existingObs.namespace,
            'bm25',
          )
          const segKey = input.retainProjection === true ? `retain:${existingObs.observationId}` : computeSegmentationJobKey(
            existingObs.namespace,
            existingObs.sessionId,
            existingObs.seq,
          )
          const segJobRes = await client.query<{ job_id: string }>(
            `SELECT job_id FROM memory.jobs
             WHERE tenant_id = $1 AND job_type = 'segment' AND idempotency_key = $2`,
            [ctx.tenantId, segKey],
          )
          const sourceMaterialization = sourceSpanMaxCodePoints === undefined ? undefined
            : await readSourceMaterialization(client, existingObs)
          return {
            observation: existingObs,
            sourceMaterialization,
            ...(input.retainProjection === true && sourceMaterialization === 'searchable_text'
              ? { sourceEmbeddingJobId: await ensureSourceEmbeddingJob(client, existingObs, scope.aclVersion) } : {}),
            deduplicated: true,
            workingStateVersion: workingState?.version ?? 0,
            fastPathJobId: null,
            segmentationJobId: segJobRes.rows[0]?.job_id ?? null,
            segmentationIdempotencyKey: segJobRes.rows[0] !== undefined ? segKey : null,
            watermarks: {
              committedSequence: existingObs.seq,
              namespaceLogPosition: existingObs.namespaceLogPosition ?? 0,
              knowledgeWatermark,
              indexWatermark,
            },
          }
        }

        // Lock session_state for monotonic session sequence allocation.
        await client.query(
          `INSERT INTO memory.session_state (tenant_id, session_id, namespace, last_committed_seq)
           VALUES ($1, $2, $3, 0)
           ON CONFLICT (tenant_id, namespace, session_id) DO NOTHING`,
          [ctx.tenantId, input.sessionId, input.namespace],
        )
        const seqRes = await client.query<{ last_committed_seq: string }>(
          `UPDATE memory.session_state
           SET last_committed_seq = last_committed_seq + 1,
               version = version + 1,
               updated_at = clock_timestamp()
           WHERE tenant_id = $1 AND session_id = $2 AND namespace = $3
           RETURNING last_committed_seq`,
          [ctx.tenantId, input.sessionId, input.namespace],
        )
        const seqRow = seqRes.rows[0]
        if (seqRow === undefined) {
          throw new ConflictError('Could not allocate the scoped session sequence')
        }
        const seq = parsePgInt(seqRow.last_committed_seq)
        const observationId = input.observationId ?? mintId('obs')

        // Allocate gap-free namespace change log position.
        const logPosition = await appendNamespaceChangeLog(client, {
          tenantId: ctx.tenantId,
          scopeId: input.namespace,
          eventType: 'observation_committed',
          objectType: 'observation',
          objectId: observationId,
          objectRevision: 1,
          payload: { sessionId: input.sessionId, seq, sourceKind: input.sourceKind },
        })

        // Register in typed object-version registry first so polymorphic edges remain valid.
        await registerMemoryObjectVersion(client, {
          tenantId: ctx.tenantId,
          objectType: 'observation',
          objectId: observationId,
          objectRevision: 1,
          scopeId: input.namespace,
          contentHash: contentSha256,
          retentionStatus: 'active',
        })

        const effectiveSpanMax = sourceSpanMaxCodePoints ?? 768
        const useV9ClientSpans = input.parentObservationId == null
          && content !== null
          && /[^\t\n\r ]/u.test(content)
          && input.sourceId !== 'orsus-review-queue'
          && input.sourceId !== 'orsus-extraction-receipt'
          && input.sourceId !== 'orsus-extraction-intent'
          && (input.sourceId !== 'orsus-bridge'
            || (input.metadata?.['orsus_write_origin'] === 'declared_write'
              && input.speakerRole === 'system'
              && input.sourceKind === 'imported_record'))
        await client.query("SELECT set_config('app.source_span_max_codepoints', $1, true)", [
          sourceSpanMaxCodePoints === undefined ? '' : String(sourceSpanMaxCodePoints),
        ])
        await client.query("SELECT set_config('app.v9_client_discourse_spans', $1, true)", [
          useV9ClientSpans ? '1' : '0',
        ])
        const insertObsRes = await client.query<ObservationRow>(
          `INSERT INTO memory.observations (
             tenant_id, observation_id, namespace, owner_id, session_id, seq,
             source_id, source_event_id, dedup_key, event_time, raw_event_time,
             received_at, time_precision, time_basis, time_quality, speaker_id, speaker_role,
             source_kind, modality, content, object_uri, content_sha256,
             parent_observation_id, tool_execution_id, acl_version,
             retention_policy_id, namespace_log_position, metadata, canonical_content_sha256
           )
           VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             COALESCE($12::timestamptz, now()), $13, $14, $15, $16, $17,
             $18, $19, $20, $21, $22,
             $23, $24, $25,
             $26, $27, $28::jsonb, $29
           )
           RETURNING *`,
          [
            ctx.tenantId,
            observationId,
            input.namespace,
            input.ownerId,
            input.sessionId,
            seq,
            input.sourceId,
            input.sourceEventId,
            dedupKey,
            eventTime,
            input.rawEventTime ?? null,
            receivedAt,
            input.timePrecision ?? 'instant',
            input.timeBasis ?? 'utc',
            input.timeQuality ?? 'exact',
            input.speakerId,
            input.speakerRole,
            input.sourceKind,
            input.modality ?? 'text',
            content,
            objectUri,
            contentSha256,
            input.parentObservationId ?? null,
            input.toolExecutionId ?? null,
            scope.aclVersion,
            input.retentionPolicyId ?? 'default',
            logPosition,
            JSON.stringify(input.metadata ?? {}),
            canonicalContentSha256,
          ],
        )
        const insertedRow = insertObsRes.rows[0]
        if (insertedRow === undefined) {
          throw new ConflictError('Observation insert returned no row', { observationId })
        }

        const previous = await readWorkingStateInTx(client, ctx.tenantId, input.namespace, input.sessionId)
        const committedObservation = mapObservationRow(insertedRow)
        if (useV9ClientSpans) {
          const skipRes = await client.query<{ blocked: boolean }>(
            `SELECT (
               EXISTS (
                 SELECT 1 FROM memory.tombstones t
                 WHERE t.tenant_id = $1 AND (
                   (t.target_type = 'scope' AND t.scope_id = $2)
                   OR (t.target_type = 'observation' AND t.target_id IN ($3, $4))
                 )
               )
               OR EXISTS (
                 SELECT 1 FROM memory.raw_passages p
                 WHERE p.tenant_id = $1 AND p.namespace = $2 AND p.observation_id = $3 AND p.source_atom
               )
             ) AS blocked`,
            [
              ctx.tenantId,
              committedObservation.namespace,
              committedObservation.observationId,
              typeof committedObservation.metadata['original_source_id'] === 'string'
                ? committedObservation.metadata['original_source_id']
                : committedObservation.observationId,
            ],
          )
          if (skipRes.rows[0]?.blocked !== true) {
            const promoted = await client.query(
              `WITH eligible AS (
                 SELECT p.passage_id, p.start_code_point, p.end_code_point, p.char_start, p.char_end,
                   lag(p.end_code_point, 1, 0) OVER spans AS previous_end,
                   lag(p.char_end, 1, 0) OVER spans AS previous_char_end
                 FROM memory.raw_passages p
                 WHERE p.tenant_id = $1 AND p.namespace = $2 AND p.observation_id = $3
                   AND NOT p.source_atom AND p.retention_status = 'active'
                   AND p.end_code_point > p.start_code_point
                   AND p.text = substring($4 FROM p.start_code_point + 1 FOR p.end_code_point - p.start_code_point)
                   AND p.recorded_at = $5::timestamptz AND p.event_time IS NOT DISTINCT FROM $6::timestamptz
                   AND p.session_id = $7 AND p.sequence = $8
                   AND p.speaker_id = $9 AND p.speaker_role = $10 AND p.source_kind = $11
                   AND NOT EXISTS (
                     SELECT 1 FROM memory.layer0_tombstones t
                     WHERE t.tenant_id = $1 AND t.target_type = 'passage' AND t.target_id = p.passage_id
                   )
                 WINDOW spans AS (ORDER BY p.start_code_point, p.end_code_point)
               ), complete AS (
                 SELECT max(end_code_point) = char_length($4)
                   AND bool_and(start_code_point = previous_end AND char_start = previous_char_end) AS certified
                 FROM eligible
               )
               UPDATE memory.raw_passages p
               SET source_atom = true, indexed_text = p.speaker_id || ' ' || p.speaker_role || chr(10) || p.text
               FROM eligible e, complete c
               WHERE c.certified AND p.tenant_id = $1 AND p.namespace = $2 AND p.passage_id = e.passage_id`,
              [
                ctx.tenantId,
                committedObservation.namespace,
                committedObservation.observationId,
                content,
                committedObservation.receivedAt,
                committedObservation.eventTime,
                committedObservation.sessionId,
                committedObservation.seq,
                committedObservation.speakerId,
                committedObservation.speakerRole,
                committedObservation.sourceKind,
              ],
            )
            if ((promoted.rowCount ?? 0) === 0) {
              const spans: readonly PgAtomicDiscourseSpan[] = input.sourceDiscourseSpans !== undefined
                && input.sourceDiscourseSpans.length > 0
                && input.sourceDiscourseSpans.map(s => s.text).join('') === content
                ? input.sourceDiscourseSpans
                : partitionPgDiscourseUnits(content, effectiveSpanMax)
              const epistemicRole = committedObservation.speakerRole === 'user'
                ? 'user_stated'
                : committedObservation.speakerRole === 'assistant'
                  ? 'assistant_suggested'
                  : committedObservation.speakerRole === 'tool'
                    ? 'tool_observed'
                    : committedObservation.speakerRole === 'system'
                      ? 'system_declared'
                      : 'external_quoted'
              for (let ordinal = 0; ordinal < spans.length; ordinal += 1) {
                const span = spans[ordinal]
                if (span === undefined) continue
                const passageKey = `source:${committedObservation.observationId}:${String(span.start_code_point)}:${String(span.end_code_point)}`
                const docId = `${ctx.tenantId}:${passageKey}`
                const indexedText = `${committedObservation.speakerId} ${committedObservation.speakerRole}\n${span.text}`
                const codeMatches = span.text.normalize('NFKC').match(/[A-Za-z0-9][A-Za-z0-9_./:-]{1,}/gu)
                const codeTokens = codeMatches === null ? '' : [...new Set(codeMatches)].join(' ')
                const spanHash = sha256Hex(`${committedObservation.contentSha256}:${String(span.start_code_point)}:${String(span.end_code_point)}`)
                const adopted = await client.query(
                  `UPDATE memory.raw_passages p
                   SET source_atom = true, indexed_text = p.speaker_id || ' ' || p.speaker_role || chr(10) || p.text
                   WHERE p.tenant_id = $1 AND p.namespace = $2 AND p.observation_id = $3
                     AND p.passage_ordinal = $4 AND NOT p.source_atom AND p.retention_status = 'active'
                     AND p.start_code_point = $5 AND p.end_code_point = $6
                     AND p.char_start = $7 AND p.char_end = $8 AND p.text = $9
                     AND p.recorded_at = $10::timestamptz AND p.event_time IS NOT DISTINCT FROM $11::timestamptz
                     AND p.session_id = $12 AND p.sequence = $13
                     AND p.speaker_id = $14 AND p.speaker_role = $15 AND p.source_kind = $16
                     AND NOT EXISTS (
                       SELECT 1 FROM memory.layer0_tombstones t
                       WHERE t.tenant_id = $1 AND t.target_type = 'passage' AND t.target_id = p.passage_id
                     )`,
                  [
                    ctx.tenantId,
                    committedObservation.namespace,
                    committedObservation.observationId,
                    ordinal,
                    span.start_code_point,
                    span.end_code_point,
                    span.char_start,
                    span.char_end,
                    span.text,
                    committedObservation.receivedAt,
                    committedObservation.eventTime,
                    committedObservation.sessionId,
                    committedObservation.seq,
                    committedObservation.speakerId,
                    committedObservation.speakerRole,
                    committedObservation.sourceKind,
                  ],
                )
                if ((adopted.rowCount ?? 0) > 0) continue
                await client.query(
                  `INSERT INTO memory.raw_passages (
                     doc_id, tenant_id, passage_id, namespace, observation_id, session_id, sequence, passage_ordinal,
                     start_code_point, end_code_point, char_start, char_end, speaker_id, speaker_role, source_kind,
                     epistemic_role, event_time, recorded_at, text, indexed_text, search_text_code, content_hash,
                     created_at, source_atom
                   )
                   SELECT
                     $1, $2, $3, $4, $5, $6, $7, $8,
                     $9, $10, $11, $12, $13, $14, $15,
                     $16, $17, $18, $19, $20, $21, $22,
                     $18, true
                   WHERE NOT EXISTS (
                     SELECT 1 FROM memory.layer0_tombstones t
                     WHERE t.tenant_id = $2 AND t.target_type = 'passage' AND t.target_id = $3
                   )
                   ON CONFLICT (tenant_id, passage_id) DO NOTHING`,
                  [
                    docId,
                    ctx.tenantId,
                    passageKey,
                    committedObservation.namespace,
                    committedObservation.observationId,
                    committedObservation.sessionId,
                    committedObservation.seq,
                    ordinal,
                    span.start_code_point,
                    span.end_code_point,
                    span.char_start,
                    span.char_end,
                    committedObservation.speakerId,
                    committedObservation.speakerRole,
                    committedObservation.sourceKind,
                    epistemicRole,
                    committedObservation.eventTime,
                    committedObservation.receivedAt,
                    span.text,
                    indexedText,
                    codeTokens,
                    spanHash,
                  ],
                )
              }
            }
          }
        }
        const update = input.workingStateUpdate
        const directActions = update?.pendingActions?.map((item) => {
          const status = recordField(item, 'status')
          if ((status === 'completed' || status === 'failed') && linkedId(item, 'result_observation_id') === undefined
            && typeof item === 'object' && item !== null) {
            return { ...item, result_observation_id: observationId }
          }
          return item
        })
        const recent = [...(previous?.recentObservations ?? []), committedObservation].slice(-32)
        const proposed = input.reduceWorkingState?.(previous, committedObservation) ?? {
          activeGoal: update?.activeGoal === undefined ? previous?.activeGoal ?? null : update.activeGoal,
          constraints: update?.constraints ?? previous?.constraints ?? [],
          pendingActions: directActions ?? previous?.pendingActions ?? [],
          unresolvedQuestions: update?.unresolvedQuestions ?? previous?.unresolvedQuestions ?? [],
          sourceIds: {
            activeGoal: update?.activeGoal === undefined ? previous?.sourceIds.activeGoal ?? null
              : update.activeGoal === null ? null : observationId,
            constraints: update?.constraints?.map(item => linkedId(item) ?? observationId) ?? previous?.sourceIds.constraints ?? [],
            pendingActions: directActions?.map(item => linkedId(item) ?? observationId) ?? previous?.sourceIds.pendingActions ?? [],
            unresolvedQuestions: update?.unresolvedQuestions?.map(() => observationId) ?? previous?.sourceIds.unresolvedQuestions ?? [],
          },
          recentObservationIds: recent.map(observation => observation.observationId),
        }
        const live = await liveWorkingSources(client, ctx.tenantId, input.namespace, input.sessionId, new Set([observationId]))
        const next = live.has(observationId) ? proposed : previous ?? {
          activeGoal: null,
          constraints: [],
          pendingActions: [],
          unresolvedQuestions: [],
          sourceIds: stateSources(undefined),
          recentObservationIds: [],
        }
        const version = (previous?.version ?? 0) + 1
        const ownsWorkingState = await client.query(
          `INSERT INTO memory.working_state (
             tenant_id, session_id, namespace, active_goal, constraints, pending_actions,
             unresolved_questions, source_observation_ids, recent_observation_ids, version, updated_at
           )
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::text[], $10, $11)
           ON CONFLICT (tenant_id, namespace, session_id)
           DO UPDATE SET
             active_goal = excluded.active_goal, constraints = excluded.constraints, pending_actions = excluded.pending_actions,
             unresolved_questions = excluded.unresolved_questions, source_observation_ids = excluded.source_observation_ids,
             recent_observation_ids = excluded.recent_observation_ids, version = excluded.version, updated_at = excluded.updated_at`,
          [ctx.tenantId, input.sessionId, input.namespace, next.activeGoal, JSON.stringify(next.constraints),
            JSON.stringify(next.pendingActions), JSON.stringify(next.unresolvedQuestions), JSON.stringify(next.sourceIds),
            next.recentObservationIds, version, committedObservation.receivedAt],
        )
        if (ownsWorkingState.rowCount !== 1) throw new ConflictError('Could not persist the scoped working state')

        // Append transactional outbox event.
        await client.query(
          `INSERT INTO memory.outbox (
             tenant_id, event_id, scope_id, object_type, object_id, object_revision,
             event_type, payload, namespace_position
           )
           VALUES ($1, $2, $3, 'observation', $4, 1, 'observation_committed', $5::jsonb, $6)`,
          [
            ctx.tenantId,
            mintId('out'),
            input.namespace,
            observationId,
            JSON.stringify({ sessionId: input.sessionId, seq, contentSha256 }),
            logPosition,
          ],
        )

        // Enqueue segmentation job keyed by (scope, session_id, target_seq) per Section 25.9.
        let segmentationJobId: string | null = null
        let segmentationIdempotencyKey: string | null = null
        if (input.enqueueSegmentation ?? true) {
          segmentationIdempotencyKey = input.retainProjection === true ? `retain:${observationId}` : computeSegmentationJobKey(
            input.namespace,
            input.sessionId,
            seq,
          )
          const enqueued = await enqueueJobInTx(client, ctx.tenantId, {
            scopeId: input.namespace,
            jobType: 'segment',
            idempotencyKey: segmentationIdempotencyKey,
            payload: input.retainProjection === true ? {
              projection: 'retain.v8', namespace: input.namespace, session_id: input.sessionId,
              target_seq: seq, observation_id: observationId, acl_version: scope.aclVersion,
            } : {
              scopeId: input.namespace,
              sessionId: input.sessionId,
              targetSeq: seq,
              triggerObservationId: observationId,
            },
            priority: input.sourceKind === 'explicit_correction' ? 10 : 100,
          })
          segmentationJobId = enqueued.job.jobId
        }

        const instruction = input.fastPathInstruction
        const fastPath = instruction === undefined ? undefined : await enqueueJobInTx(client, ctx.tenantId, {
          scopeId: input.namespace,
          jobType: 'fast_path_extract',
          idempotencyKey: `fast:${observationId}:${instruction}`,
          payload: { namespace: input.namespace, observation_id: observationId, instruction },
          priority: 100,
        })

        const knowledgeWatermark = await readProjectionWatermarkInTx(
          client,
          ctx.tenantId,
          input.namespace,
          'knowledge',
        )
        const indexWatermark = await readProjectionWatermarkInTx(
          client,
          ctx.tenantId,
          input.namespace,
          'bm25',
        )

        const sourceMaterialization = sourceSpanMaxCodePoints === undefined ? undefined
          : await readSourceMaterialization(client, committedObservation)
        const sourceEmbeddingJobId = input.retainProjection === true && sourceMaterialization === 'searchable_text'
          ? await ensureSourceEmbeddingJob(client, committedObservation, scope.aclVersion) : undefined
        await hooks?.beforeCommit?.()

        return {
          observation: committedObservation,
          sourceMaterialization,
          sourceEmbeddingJobId,
          deduplicated: false,
          workingStateVersion: version,
          fastPathJobId: fastPath?.job.jobId ?? null,
          segmentationJobId,
          segmentationIdempotencyKey,
          watermarks: {
            committedSequence: seq,
            namespaceLogPosition: logPosition,
            knowledgeWatermark,
            indexWatermark,
          },
        }
      })
    } catch (error) {
      // Second line of defense per Section 25.9: handle unique constraint race on source identity.
      const pgErr = asPgDatabaseError(error)
      if (pgErr?.code === '23505' && pgErr.constraint === 'observations_tenant_id_source_id_source_event_id_key') {
        return this.#conn.withTenantTransaction(ctx, async (client) => {
          const existingRes = await client.query<ObservationRow>(
            `SELECT * FROM memory.observations
             WHERE tenant_id = $1 AND source_id = $2 AND source_event_id = $3`,
            [ctx.tenantId, input.sourceId, input.sourceEventId],
          )
          const row = existingRes.rows[0]
          if (row === undefined || row.namespace !== input.namespace
            || row.session_id !== input.sessionId || !matchesSourceContent(row)) {
            throw new ObservationIdentityConflictError()
          }
          const workingState = await readWorkingStateInTx(client, ctx.tenantId, input.namespace, input.sessionId)
          const existingObs = mapObservationRow(row)
          if (row.retention_status !== 'active') {
            throw new DeletionEpochConflictError('The original observation has been withdrawn')
          }
          const original = input.metadata?.['original_source_id']
          const tombstoneTargets = [
            row.observation_id,
            row.dedup_key,
            input.sourceEventId,
            typeof original === 'string' ? original : null,
          ].filter((id): id is string => id !== null)
          const { rows: [withdrawn] } = await client.query<{ readonly blocked: boolean }>(`SELECT EXISTS (
            SELECT 1 FROM memory.tombstones t
            WHERE t.tenant_id = $1 AND t.scope_id = $2
              AND t.target_type = 'observation' AND t.target_id = ANY($3::text[])
          ) AS blocked`,
          [ctx.tenantId, input.namespace, tombstoneTargets])
          if (withdrawn?.blocked === true) {
            throw new DeletionEpochConflictError('Observation source has been withdrawn')
          }
          if (input.nativeSourceRecordedAt !== undefined) {
            throw new ConflictError('Retry Session adoption against the current authorized scope')
          }
          const dense = input.retainProjection === true ? await client.query<{ job_id: string }>(
            `SELECT job_id FROM memory.jobs WHERE tenant_id = $1 AND scope_id = $2
             AND job_type = 'encode' AND idempotency_key = $3`,
            [ctx.tenantId, existingObs.namespace, `source-embedding:${existingObs.observationId}`],
          ) : undefined
          return {
            observation: existingObs,
            sourceMaterialization: sourceSpanMaxCodePoints === undefined ? undefined
              : await readSourceMaterialization(client, existingObs),
            sourceEmbeddingJobId: dense?.rows[0]?.job_id,
            deduplicated: true,
            workingStateVersion: workingState?.version ?? 0,
            fastPathJobId: null,
            segmentationJobId: null,
            segmentationIdempotencyKey: null,
            watermarks: {
              committedSequence: existingObs.seq,
              namespaceLogPosition: existingObs.namespaceLogPosition ?? 0,
              knowledgeWatermark: await readProjectionWatermarkInTx(client, ctx.tenantId, existingObs.namespace, 'knowledge'),
              indexWatermark: await readProjectionWatermarkInTx(client, ctx.tenantId, existingObs.namespace, 'bm25'),
            },
          }
        })
      }
      throw error
    }
  }

  /**
   * Retrieve an observation by ID within tenant scope.
   * @param ctx - Authenticated tenant context.
   * @param observationId - Observation identifier.
   * @returns Observation record or null.
   */
  async getById(ctx: TenantContext, observationId: string): Promise<ObservationRecord | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<ObservationRow>(
        'SELECT * FROM memory.observations WHERE tenant_id = $1 AND observation_id = $2',
        [ctx.tenantId, observationId],
      )
      const row = res.rows[0]
      return row !== undefined ? mapObservationRow(row) : null
    })
  }

  /**
   * Fetch live observations in authorized scopes in one query.
   * @param ctx - authenticated tenant and scope context.
   * @param observationIds - source observation IDs.
   * @returns live source rows matching the IDs.
   */
  async getLiveByIds(ctx: TenantContext, observationIds: readonly string[]): Promise<readonly ObservationRecord[]> {
    if (observationIds.length === 0) return []
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const result = await client.query<ObservationRow>(
        `WITH RECURSIVE roots AS (
           SELECT * FROM memory.observations
           WHERE tenant_id = $1 AND observation_id = ANY($2::text[])
             AND retention_status NOT IN ('tombstoned', 'purged')
         ), lineage(root_id, namespace, observation_id) AS (
           SELECT observation_id, namespace, observation_id FROM roots
           UNION
           SELECT l.root_id, l.namespace, o.parent_observation_id
           FROM lineage l JOIN memory.observations o
             ON o.tenant_id = $1 AND o.namespace = l.namespace AND o.observation_id = l.observation_id
           WHERE o.parent_observation_id IS NOT NULL
         )
         SELECT r.* FROM roots r WHERE r.observation_id NOT IN (
           SELECT l.root_id FROM lineage l
           LEFT JOIN memory.observations o
             ON o.tenant_id = $1 AND o.namespace = l.namespace AND o.observation_id = l.observation_id
           WHERE (
             o.observation_id IS NULL OR o.retention_status IN ('tombstoned', 'purged')
             OR EXISTS (
               SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND (
                 (t.target_type = 'scope' AND t.scope_id = o.namespace)
                 OR (t.target_type = 'observation' AND t.target_id IN (
                   o.observation_id, 'O:' || o.observation_id || ':v1',
                   CASE WHEN jsonb_typeof(o.metadata->'original_source_id') = 'string' THEN o.metadata->>'original_source_id'
                     ELSE o.source_id || ':' || o.source_event_id END
                 ))
               )
             )
           )
         )`,
        [ctx.tenantId, observationIds],
      )
      return result.rows.map(mapObservationRow)
    })
  }

  /**
   * Find live, queued observations after each scoped Retain checkpoint, without reading text.
   * @param ctx - Authenticated tenant context.
   * @param namespaces - Authorized namespaces.
   * @param sessionIds - Sessions the current caller may flush.
   * @returns Unique pending pairs ordered by Session and namespace.
   */
  async pendingRetainSessions(
    ctx: TenantContext, namespaces: readonly string[], sessionIds: readonly string[],
  ): Promise<readonly { namespace: string; sessionId: string }[]> {
    if (!namespaces.length || !sessionIds.length) return []
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const rows = await client.query<{ namespace: string; session_id: string }>(
        `SELECT DISTINCT o.namespace, o.session_id FROM memory.observations o
         JOIN memory.jobs j ON j.tenant_id = o.tenant_id AND j.scope_id = o.namespace
           AND j.job_type = 'segment' AND j.idempotency_key = 'retain:' || o.observation_id
           AND j.status IN ('pending', 'running', 'retry')
         LEFT JOIN memory.retain_checkpoints c ON c.tenant_id = o.tenant_id AND c.namespace = o.namespace AND c.session_id = o.session_id
         WHERE o.tenant_id = $1 AND o.namespace = ANY($2::text[]) AND o.session_id = ANY($3::text[])
           AND o.retention_status = 'active'
           AND o.seq >= CASE WHEN c.completed_memcell_ids IS NULL THEN COALESCE(c.seq_start, 1) ELSE c.seq_end + 1 END
           AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = o.tenant_id
             AND ((t.target_type = 'observation' AND t.target_id = o.observation_id)
               OR (t.target_type = 'scope' AND t.scope_id = o.namespace)))
         ORDER BY o.session_id, o.namespace`, [ctx.tenantId, namespaces, sessionIds])
      return rows.rows.map(row => ({ namespace: row.namespace, sessionId: row.session_id }))
    })
  }

  /**
   * Return observation IDs whose Retain segmentation job was explicitly cancelled.
   * @param ctx - Authenticated tenant context.
   * @param namespace - Qualified namespace containing the observations.
   * @param observationIds - Observation IDs to inspect.
   * @returns Set of observation IDs whose `segment` job has status `'cancelled'`.
   */
  async listCancelledRetainObservationIds(
    ctx: TenantContext,
    namespace: string,
    observationIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (observationIds.length === 0) return new Set()
    const keys = observationIds.map(id => `retain:${id}`)
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const rows = await client.query<{ idempotency_key: string }>(
        `SELECT idempotency_key FROM memory.jobs
         WHERE tenant_id = $1 AND scope_id = $2 AND job_type = 'segment' AND status = 'cancelled'
           AND idempotency_key = ANY($3::text[])`,
        [ctx.tenantId, namespace, keys],
      )
      const cancelled = new Set<string>()
      for (const row of rows.rows) {
        if (row.idempotency_key.startsWith('retain:')) cancelled.add(row.idempotency_key.slice('retain:'.length))
      }
      return cancelled
    })
  }

  /**
   * Report whether a committed Retain window source receipt records a disposition for `sequence`.
   * @param ctx - Authenticated tenant context.
   * @param namespace - Qualified namespace containing the session.
   * @param sessionId - Session identifier.
   * @param sequence - Authored observation sequence.
   * @returns `true` when a stored receipt covers `sequence`.
   */
  async hasRetainSourceReceiptForSequence(
    ctx: TenantContext,
    namespace: string,
    sessionId: string,
    sequence: number,
  ): Promise<boolean> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query(
        `SELECT 1 FROM memory.retain_window_source_receipts r
         JOIN memory.scope_state s ON s.tenant_id = r.tenant_id AND s.scope_id = r.namespace
         WHERE r.tenant_id = $1 AND r.namespace = $2 AND r.session_id = $3
           AND r.scope_epoch = s.deletion_epoch
           AND r.seq_start <= $4 AND r.seq_end >= $4
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements(r.receipt_json->'source_dispositions') d
             WHERE (d->>'sequence')::bigint = $4
           )
         LIMIT 1`,
        [ctx.tenantId, namespace, sessionId, sequence],
      )
      return res.rows.length > 0
    })
  }

  /**
   * List ordered observations in a session for segmentation or raw source window expansion.
   * @param ctx - Authenticated tenant context.
   * @param namespace - Authorized namespace of the session.
   * @param sessionId - Session identifier.
   * @param range - Optional inclusive sequence bounds.
   * @returns Ordered observations.
   */
  async listBySession(
    ctx: TenantContext,
    namespace: string,
    sessionId: string,
    range: { readonly fromSeq?: number; readonly toSeq?: number; readonly liveLimit?: number } = {},
  ): Promise<ObservationRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const clauses = ['tenant_id = $1', 'namespace = $2', 'session_id = $3']
      const params: unknown[] = [ctx.tenantId, namespace, sessionId]
      if (range.fromSeq !== undefined) {
        params.push(range.fromSeq)
        clauses.push(`seq >= $${String(params.length)}`)
      }
      if (range.toSeq !== undefined) {
        params.push(range.toSeq)
        clauses.push(`seq <= $${String(params.length)}`)
      }
      if (range.liveLimit !== undefined) {
        clauses.push("retention_status NOT IN ('tombstoned', 'purged')")
        clauses.push(`NOT EXISTS (
          SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1
            AND ((t.target_type = 'observation' AND t.target_id = observations.observation_id)
              OR (t.target_type = 'scope' AND t.scope_id = $2))
        )`)
        params.push(range.liveLimit)
      }
      const limit = range.liveLimit === undefined ? '' : ` LIMIT $${String(params.length)}`
      const res = await client.query<ObservationRow>(
        `SELECT * FROM memory.observations WHERE ${clauses.join(' AND ')} ORDER BY seq ASC${limit}`,
        params,
      )
      return res.rows.map(mapObservationRow)
    })
  }

  /**
   * Read the current projection and its live source records within the requested session.
   * @param ctx - Authenticated tenant context.
   * @param namespace - Authorized namespace.
   * @param sessionId - Session identifier.
   * @returns Working state record or null when the session does not exist in the namespace.
   */
  async getWorkingState(ctx: TenantContext, namespace: string, sessionId: string): Promise<WorkingStateRecord | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const scope = await client.query(
        'SELECT 1 FROM memory.scope_state WHERE tenant_id = $1 AND scope_id = $2 FOR SHARE',
        [ctx.tenantId, namespace],
      )
      return scope.rowCount === 1 ? readWorkingStateInTx(client, ctx.tenantId, namespace, sessionId) : null
    })
  }

  /**
   * Advance a session's segmentation cursor using an optimistic version/fence check
   * so stale segmentation workers can never overwrite or regress cursor state (Section 19.2).
   * @param ctx - Authenticated tenant context.
   * @param params - Session cursor advance parameters.
   * @returns Updated session state record.
   */
  async advanceSegmentationCursor(
    ctx: TenantContext,
    params: {
      readonly namespace: string
      readonly sessionId: string
      readonly expectedVersion: number
      readonly newCursorSeq: number
      readonly carryFromObservationId?: string | null
      readonly provisionalTail?: readonly unknown[]
    },
  ): Promise<SessionStateRecord> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        session_id: string
        namespace: string
        last_committed_seq: string
        segmentation_cursor_seq: string
        carry_from_observation_id: string | null
        provisional_tail: readonly unknown[]
        version: string
        fence: string
        updated_at: Date
      }>(
        `UPDATE memory.session_state
         SET segmentation_cursor_seq = GREATEST(segmentation_cursor_seq, $3),
             carry_from_observation_id = $4,
             provisional_tail = $5::jsonb,
             version = version + 1,
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND session_id = $2 AND version = $6 AND namespace = $7
         RETURNING *`,
        [
          ctx.tenantId,
          params.sessionId,
          params.newCursorSeq,
          params.carryFromObservationId ?? null,
          JSON.stringify(params.provisionalTail ?? []),
          params.expectedVersion,
          params.namespace,
        ],
      )
      const row = res.rows[0]
      if (row === undefined) {
        throw new ConflictError('Session state version conflict while advancing segmentation cursor', {
          sessionId: params.sessionId,
          namespace: params.namespace,
          expectedVersion: params.expectedVersion,
        })
      }
      return {
        tenantId: row.tenant_id,
        sessionId: row.session_id,
        namespace: row.namespace,
        lastCommittedSeq: parsePgInt(row.last_committed_seq),
        segmentationCursorSeq: parsePgInt(row.segmentation_cursor_seq),
        carryFromObservationId: row.carry_from_observation_id,
        provisionalTail: row.provisional_tail,
        version: parsePgInt(row.version),
        fence: parsePgInt(row.fence),
        updatedAt: row.updated_at,
      }
    })
  }
}
