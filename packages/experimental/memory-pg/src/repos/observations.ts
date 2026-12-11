/** Stage 1 observation ingestion repository with IN-01 source identity idempotency and read-your-writes working state. */

import type { PoolClient } from 'pg'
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
import { AuthorizationError, ConflictError, ValidationError } from '../errors.ts'
import {
  canonicalizeContent,
  computeContentSha256,
  computeDedupKey,
  computeSegmentationJobKey,
  mintId,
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
    aclVersion: parsePgInt(row.acl_version),
    processingStatus: row.processing_status,
    retentionStatus: row.retention_status,
    namespaceLogPosition: parseNullablePgInt(row.namespace_log_position),
    metadata: row.metadata,
  }
}

/** Stored working state row for read-your-writes access (Section 11). */
export interface WorkingStateRecord {
  readonly tenantId: string
  readonly sessionId: string
  readonly namespace: string
  readonly activeGoal: string | null
  readonly constraints: readonly unknown[]
  readonly pendingActions: readonly unknown[]
  readonly unresolvedQuestions: readonly unknown[]
  readonly recentObservationIds: readonly string[]
  readonly version: number
  readonly updatedAt: Date
}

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

/**
 * Repository implementing Stage 1 observation ingestion, IN-01 source-identity deduplication,
 * 409 conflict detection, working state read-your-writes, and per-`(scope, session, target_seq)`
 * segmentation job scheduling (Sections 11 & 25.9).
 */
export class ObservationRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create an observation repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Atomically ingest one observation following Section 25.9 lock ordering:
   * `scope_state` (FOR SHARE) -> source-identity advisory lock -> session sequence ->
   * insert observation + object version + working state + namespace log + outbox +
   * `(scope, session_id, target_seq)` segmentation job.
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
    const normalizedContent = input.content !== null ? canonicalizeContent(input.content) : null
    const objectUri = input.objectUri ?? null
    const contentSha256 = computeContentSha256(normalizedContent, objectUri)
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
          if (existingRow.content_sha256 !== contentSha256) {
            throw new ConflictError(
              `Conflicting content for existing source event (${input.sourceId}, ${input.sourceEventId})`,
              {
                sourceId: input.sourceId,
                sourceEventId: input.sourceEventId,
                existingSha256: existingRow.content_sha256,
                incomingSha256: contentSha256,
              },
            )
          }
          const existingObs = mapObservationRow(existingRow)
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
          const segKey = computeSegmentationJobKey(
            existingObs.namespace,
            existingObs.sessionId,
            existingObs.seq,
          )
          const segJobRes = await client.query<{ job_id: string }>(
            `SELECT job_id FROM memory.jobs
             WHERE tenant_id = $1 AND job_type = 'segment' AND idempotency_key = $2`,
            [ctx.tenantId, segKey],
          )
          return {
            observation: existingObs,
            deduplicated: true,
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
           ON CONFLICT (tenant_id, session_id) DO NOTHING`,
          [ctx.tenantId, input.sessionId, input.namespace],
        )
        const seqRes = await client.query<{ last_committed_seq: string }>(
          `UPDATE memory.session_state
           SET last_committed_seq = last_committed_seq + 1,
               version = version + 1,
               updated_at = clock_timestamp()
           WHERE tenant_id = $1 AND session_id = $2
           RETURNING last_committed_seq`,
          [ctx.tenantId, input.sessionId],
        )
        const seqRow = seqRes.rows[0]
        if (seqRow === undefined) {
          throw new ConflictError('Failed to advance session sequence', {
            sessionId: input.sessionId,
          })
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

        const insertObsRes = await client.query<ObservationRow>(
          `INSERT INTO memory.observations (
             tenant_id, observation_id, namespace, owner_id, session_id, seq,
             source_id, source_event_id, dedup_key, event_time, raw_event_time,
             received_at, time_precision, time_basis, time_quality, speaker_id, speaker_role,
             source_kind, modality, content, object_uri, content_sha256,
             parent_observation_id, tool_execution_id, acl_version,
             retention_policy_id, namespace_log_position, metadata
           )
           VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11,
             COALESCE($12::timestamptz, now()), $13, $14, $15, $16, $17,
             $18, $19, $20, $21, $22,
             $23, $24, $25,
             $26, $27, $28::jsonb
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
            normalizedContent,
            objectUri,
            contentSha256,
            input.parentObservationId ?? null,
            input.toolExecutionId ?? null,
            scope.aclVersion,
            input.retentionPolicyId ?? 'default',
            logPosition,
            JSON.stringify(input.metadata ?? {}),
          ],
        )
        const insertedRow = insertObsRes.rows[0]
        if (insertedRow === undefined) {
          throw new ConflictError('Observation insert returned no row', { observationId })
        }

        // Synchronously maintain working_state recent window (read-your-writes).
        const ws = input.workingStateUpdate
        await client.query(
          `INSERT INTO memory.working_state (
             tenant_id, session_id, namespace, active_goal, constraints,
             pending_actions, unresolved_questions, recent_observation_ids
           )
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, ARRAY[$8]::text[])
           ON CONFLICT (tenant_id, session_id)
           DO UPDATE SET
             active_goal = COALESCE($4, memory.working_state.active_goal),
             constraints = CASE WHEN $9::boolean THEN $5::jsonb ELSE memory.working_state.constraints END,
             pending_actions = CASE WHEN $10::boolean THEN $6::jsonb ELSE memory.working_state.pending_actions END,
             unresolved_questions = CASE WHEN $11::boolean THEN $7::jsonb ELSE memory.working_state.unresolved_questions END,
             recent_observation_ids = (
               SELECT array_agg(elem ORDER BY ord)
               FROM (
                 SELECT elem, ord
                 FROM unnest(array_append(memory.working_state.recent_observation_ids, $8)) WITH ORDINALITY AS t(elem, ord)
                 ORDER BY ord DESC
                 LIMIT 32
               ) sub
             ),
             version = memory.working_state.version + 1,
             updated_at = clock_timestamp()`,
          [
            ctx.tenantId,
            input.sessionId,
            input.namespace,
            ws?.activeGoal ?? null,
            JSON.stringify(ws?.constraints ?? []),
            JSON.stringify(ws?.pendingActions ?? []),
            JSON.stringify(ws?.unresolvedQuestions ?? []),
            observationId,
            ws?.constraints !== undefined,
            ws?.pendingActions !== undefined,
            ws?.unresolvedQuestions !== undefined,
          ],
        )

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
          segmentationIdempotencyKey = computeSegmentationJobKey(
            input.namespace,
            input.sessionId,
            seq,
          )
          const enqueued = await enqueueJobInTx(client, ctx.tenantId, {
            scopeId: input.namespace,
            jobType: 'segment',
            idempotencyKey: segmentationIdempotencyKey,
            payload: {
              scopeId: input.namespace,
              sessionId: input.sessionId,
              targetSeq: seq,
              triggerObservationId: observationId,
            },
            priority: input.sourceKind === 'explicit_correction' ? 10 : 100,
          })
          segmentationJobId = enqueued.job.jobId
        }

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

        await hooks?.beforeCommit?.()

        return {
          observation: mapObservationRow(insertedRow),
          deduplicated: false,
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
          if (row === undefined) {
            throw error
          }
          if (row.content_sha256 !== contentSha256) {
            throw new ConflictError(
              `Conflicting content for source event (${input.sourceId}, ${input.sourceEventId})`,
              { sourceId: input.sourceId, sourceEventId: input.sourceEventId },
            )
          }
          const existingObs = mapObservationRow(row)
          return {
            observation: existingObs,
            deduplicated: true,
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
   * List ordered observations in a session for segmentation or raw source window expansion.
   * @param ctx - Authenticated tenant context.
   * @param sessionId - Session identifier.
   * @param range - Optional inclusive sequence bounds.
   * @returns Ordered observations.
   */
  async listBySession(
    ctx: TenantContext,
    sessionId: string,
    range: { readonly fromSeq?: number; readonly toSeq?: number } = {},
  ): Promise<ObservationRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const clauses = ['tenant_id = $1', 'session_id = $2']
      const params: unknown[] = [ctx.tenantId, sessionId]
      if (range.fromSeq !== undefined) {
        params.push(range.fromSeq)
        clauses.push(`seq >= $${String(params.length)}`)
      }
      if (range.toSeq !== undefined) {
        params.push(range.toSeq)
        clauses.push(`seq <= $${String(params.length)}`)
      }
      const res = await client.query<ObservationRow>(
        `SELECT * FROM memory.observations WHERE ${clauses.join(' AND ')} ORDER BY seq ASC`,
        params,
      )
      return res.rows.map(mapObservationRow)
    })
  }

  /**
   * Read the session's read-your-writes `working_state`.
   * @param ctx - Authenticated tenant context.
   * @param sessionId - Session identifier.
   * @returns Working state record or null.
   */
  async getWorkingState(ctx: TenantContext, sessionId: string): Promise<WorkingStateRecord | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        session_id: string
        namespace: string
        active_goal: string | null
        constraints: readonly unknown[]
        pending_actions: readonly unknown[]
        unresolved_questions: readonly unknown[]
        recent_observation_ids: readonly string[]
        version: string
        updated_at: Date
      }>(
        'SELECT * FROM memory.working_state WHERE tenant_id = $1 AND session_id = $2',
        [ctx.tenantId, sessionId],
      )
      const row = res.rows[0]
      if (row === undefined) return null
      return {
        tenantId: row.tenant_id,
        sessionId: row.session_id,
        namespace: row.namespace,
        activeGoal: row.active_goal,
        constraints: row.constraints,
        pendingActions: row.pending_actions,
        unresolvedQuestions: row.unresolved_questions,
        recentObservationIds: row.recent_observation_ids,
        version: parsePgInt(row.version),
        updatedAt: row.updated_at,
      }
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
         WHERE tenant_id = $1 AND session_id = $2 AND version = $6
         RETURNING *`,
        [
          ctx.tenantId,
          params.sessionId,
          params.newCursorSeq,
          params.carryFromObservationId ?? null,
          JSON.stringify(params.provisionalTail ?? []),
          params.expectedVersion,
        ],
      )
      const row = res.rows[0]
      if (row === undefined) {
        throw new ConflictError('Session state version conflict while advancing segmentation cursor', {
          sessionId: params.sessionId,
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
