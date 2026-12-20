/**
 * PostgreSQL 17 + pgvector + ParadeDB BM25 repository for v3 MemCells (coherent multi-turn
 * dialogue windows), consolidated Mental Models (evolving reflection pages), and Graphiti-style
 * active entity graph edge invalidation.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/repos/v3-memcells
 */

import type { PoolClient } from 'pg'
import { lockAdvisoryKeys, lockScopeStates, parsePgInt, PgConnectionManager, sortUniqueIds, toUtcDate } from '../connection.ts'
import {
  configureDenseSearch,
  denseSearchSql,
  inferDenseStorageType,
  resolveDenseSearchPolicy,
  resolveDenseSearchSpace,
} from '../dense-search.ts'
import { ConflictError, DeletionEpochConflictError, EmbeddingSpaceError, ValidationError } from '../errors.ts'
import { computeVectorL2Norm, formatPgVectorLiteral, sha256Hex } from '../hashing.ts'
import type {
  MentalModelWriteFence, PgDenseSearchConfig, RetainCheckpoint, RetainSessionSourceSummary, RetainWindowSourceReceipt,
  RetentionStatus, TenantContext,
} from '../types.ts'

/** Validated configuration for {@link MemCellAndMentalModelRepository}. */
export interface MemCellRepositoryConfig {
  /** Minimum accepted Euclidean L2 norm for stored/query vectors (default `1e-6`, Section 9.6.2). */
  readonly minVectorL2Norm?: number
  /** Over-fetch multiplier applied before post-BM25 filtering (default `4`). */
  readonly bm25OverfetchMultiplier?: number
  /** Minimum raw BM25 candidate fetch floor (default `64`). */
  readonly bm25OverfetchFloor?: number
  /** Default HNSW `ef_search` for pgvector queries (default `64`). */
  readonly defaultHnswEfSearch?: number
}

/** Resolved immutable specification for {@link MemCellAndMentalModelRepository}. */
export interface ResolvedMemCellRepositorySpec {
  readonly minVectorL2Norm: number
  readonly bm25OverfetchMultiplier: number
  readonly bm25OverfetchFloor: number
  readonly defaultHnswEfSearch: number
}

/**
 * Resolve and validate {@link MemCellRepositoryConfig}.
 * @param config - Optional caller configuration.
 * @returns Validated immutable specification.
 */
export function resolveMemCellRepositoryConfig(
  config: MemCellRepositoryConfig = {},
): ResolvedMemCellRepositorySpec {
  const minVectorL2Norm = config.minVectorL2Norm ?? 1e-6
  if (!Number.isFinite(minVectorL2Norm) || minVectorL2Norm <= 0) {
    throw new ValidationError('minVectorL2Norm must be finite and > 0', { minVectorL2Norm })
  }
  const bm25OverfetchMultiplier = config.bm25OverfetchMultiplier ?? 4
  if (!Number.isSafeInteger(bm25OverfetchMultiplier) || bm25OverfetchMultiplier < 1) {
    throw new ValidationError('bm25OverfetchMultiplier must be a positive integer')
  }
  const bm25OverfetchFloor = config.bm25OverfetchFloor ?? 64
  if (!Number.isSafeInteger(bm25OverfetchFloor) || bm25OverfetchFloor < 1) {
    throw new ValidationError('bm25OverfetchFloor must be a positive integer')
  }
  const defaultHnswEfSearch = config.defaultHnswEfSearch ?? 64
  if (!Number.isSafeInteger(defaultHnswEfSearch) || defaultHnswEfSearch < 1 || defaultHnswEfSearch > 1_000) {
    throw new ValidationError('defaultHnswEfSearch must be an integer from 1 to 1000')
  }
  return { minVectorL2Norm, bm25OverfetchMultiplier, bm25OverfetchFloor, defaultHnswEfSearch }
}

/** Classification of consolidated v3/v4 Mental Models. */
export type PgMentalModelKind = 'profile' | 'entity' | 'topic' | 'timeline' | 'environment'

/** Persisted v3/v4 MemCell row in PostgreSQL. */
export interface PgMemCellRow {
  readonly tenantId: string
  readonly memcellId: string
  readonly namespace: string
  readonly sessionId: string
  readonly seqStart: number
  readonly seqEnd: number
  readonly fragmentIndex?: number
  readonly observationIds: readonly string[]
  readonly sourceEventIds: readonly string[]
  readonly timeStart: Date | null
  readonly timeEnd: Date | null
  readonly text: string
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly embeddingSpaceId: string
  readonly embeddingModelFingerprint: string | null
  readonly embeddingVector?: readonly number[] | null
  readonly supersededFactIds: readonly string[]
  readonly completedRetainBatchKeys?: readonly string[]
  readonly createdAt: Date
}

/** Input for committing a v3/v4 MemCell idempotently by `(tenant_id, namespace, content_hash)`. */
export interface PgCommitMemCellInput {
  readonly memcellId: string
  readonly namespace: string
  readonly sessionId: string
  readonly seqStart: number
  readonly seqEnd: number
  readonly fragmentIndex?: number
  readonly observationIds: readonly string[]
  readonly sourceEventIds: readonly string[]
  readonly timeStart: Date | string | null
  readonly timeEnd: Date | string | null
  readonly text: string
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly embeddingSpaceId: string
  readonly embeddingModelFingerprint?: string | null
  readonly embeddingVector?: readonly number[]
  readonly supersededFactIds?: readonly string[]
  readonly completedRetainBatchKeys?: readonly string[]
  readonly expectedScopeEpoch?: number
  readonly expectedAclVersion?: number
  readonly batchObservationIds?: readonly string[]
  readonly createdAt: Date | string
}

/** Persisted v3/v4 Mental Model row in PostgreSQL. */
export interface PgMentalModelRow {
  readonly tenantId: string
  readonly modelId: string
  readonly namespace: string
  readonly modelKey: string
  readonly modelKind: PgMentalModelKind
  readonly title: string
  readonly content: string
  readonly sourceFactIds: readonly string[]
  readonly sourceMemcellIds: readonly string[]
  readonly sourceObservationIds: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly contentHash: string
  readonly retentionStatus: RetentionStatus
  readonly embeddingSpaceId: string
  readonly centroidVector: readonly number[] | null
  readonly sceneProjection?: unknown
  readonly clusterCount: number
  readonly updatedAt: Date
}

/** Input for upserting an evolving Mental Model keyed by `(tenant_id, namespace, model_key)`. */
export interface PgUpsertMentalModelInput {
  readonly modelId: string
  /** Scope deletion epoch captured before reading the model sources. */
  readonly expectedScopeEpoch?: number
  readonly expectedAclVersion?: number
  /** When supplied, a same-epoch conflict leaves the projection unchanged. */
  readonly expectedReflection?: MentalModelWriteFence
  readonly namespace: string
  readonly modelKey: string
  readonly modelKind: PgMentalModelKind
  readonly title: string
  readonly content: string
  readonly sourceFactIds: readonly string[]
  readonly sourceMemcellIds: readonly string[]
  readonly sourceObservationIds: readonly string[]
  readonly version: number
  readonly dirty: boolean
  readonly contentHash: string
  readonly embeddingSpaceId: string
  readonly embeddingVector?: readonly number[]
  readonly centroidVector?: readonly number[] | null
  readonly sceneProjection?: object
  readonly clusterCount?: number
  readonly updatedAt: Date | string
}

function isRetainWindowSourceReceipt(value: unknown): value is RetainWindowSourceReceipt {
  if (typeof value !== 'object' || value === null
    || !('schema_version' in value)
    || (value.schema_version !== 'retain-window-sources.v1' && value.schema_version !== 'retain-window-sources.v2')
    || !('seq_start' in value) || typeof value.seq_start !== 'number' || !Number.isSafeInteger(value.seq_start)
    || !('seq_end' in value) || typeof value.seq_end !== 'number' || !Number.isSafeInteger(value.seq_end)
    || value.seq_start < 1 || value.seq_end < value.seq_start
    || !('source_dispositions' in value) || !Array.isArray(value.source_dispositions)
    || value.source_dispositions.length === 0) return false
  const { seq_start: start, seq_end: end } = value
  let previous = start - 1
  return value.source_dispositions.every((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('sequence' in entry)
      || typeof entry.sequence !== 'number' || !Number.isSafeInteger(entry.sequence)
      || entry.sequence <= previous || entry.sequence > end || !('disposition' in entry)
      || (entry.disposition !== 'grounded' && entry.disposition !== 'nonassertion'
        && entry.disposition !== 'unsupported' && entry.disposition !== 'unresolved'
        && (entry.disposition !== 'source_only' || value.schema_version !== 'retain-window-sources.v2'))) return false
    if ('cause' in entry && (entry.disposition !== 'unresolved' || entry.cause !== 'invalid_model_result')) return false
    previous = entry.sequence
    return true
  })
}

function copyRetainWindowSourceReceipt(receipt: RetainWindowSourceReceipt): RetainWindowSourceReceipt {
  return {
    schema_version: receipt.schema_version,
    seq_start: receipt.seq_start,
    seq_end: receipt.seq_end,
    source_dispositions: receipt.source_dispositions.map(({ sequence, disposition, cause }) => ({
      sequence, disposition, ...(cause === undefined ? {} : { cause }),
    })),
  }
}

function readWindowSourceReceipt(value: unknown): RetainWindowSourceReceipt | null {
  if (value === null || value === undefined) return null
  if (!isRetainWindowSourceReceipt(value)) throw new ValidationError('Stored Retain window source receipt has invalid fields')
  return copyRetainWindowSourceReceipt(value)
}

function isRetainSessionSourceSummary(value: unknown): value is RetainSessionSourceSummary {
  if (typeof value !== 'object' || value === null || !('schema_version' in value)
    || (value.schema_version !== 'retain-session-sources.v1' && value.schema_version !== 'retain-session-sources.v2')
    || !('unknown_prefix' in value) || typeof value.unknown_prefix !== 'boolean') return false
  const keys = ['grounded_source_count', 'nonassertion_source_count', 'unsupported_source_count', 'unresolved_source_count']
  if (value.schema_version === 'retain-session-sources.v2') keys.push('source_only_source_count')
  if (Object.keys(value).length !== keys.length + 4) return false
  let accounted = 0
  for (const key of keys) {
    const count: unknown = Reflect.get(value, key)
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return false
    accounted += count
  }
  return 'completed_through_sequence' in value && typeof value.completed_through_sequence === 'number'
    && Number.isSafeInteger(value.completed_through_sequence) && value.completed_through_sequence > 0
    && accounted <= value.completed_through_sequence
    && 'expected_source_count' in value && value.expected_source_count === accounted
}

function summarizeRetainSources(
  prior: RetainSessionSourceSummary | undefined,
  receipt: RetainWindowSourceReceipt | undefined,
  start: number,
  end: number,
): RetainSessionSourceSummary | undefined {
  if (prior === undefined && receipt === undefined) return undefined
  const counts = {
    grounded: prior?.grounded_source_count ?? 0,
    nonassertion: prior?.nonassertion_source_count ?? 0,
    unsupported: prior?.unsupported_source_count ?? 0,
    unresolved: prior?.unresolved_source_count ?? 0,
    source_only: prior?.schema_version === 'retain-session-sources.v2' ? prior.source_only_source_count : 0,
  }
  for (const row of receipt?.source_dispositions ?? []) counts[row.disposition] += 1
  const summary = {
    completed_through_sequence: end,
    unknown_prefix: prior?.unknown_prefix === true || (prior?.completed_through_sequence ?? 0) + 1 !== start
      || receipt?.source_dispositions.length !== end - start + 1,
    expected_source_count: counts.grounded + counts.nonassertion + counts.unsupported + counts.unresolved + counts.source_only,
    grounded_source_count: counts.grounded,
    nonassertion_source_count: counts.nonassertion,
    unsupported_source_count: counts.unsupported,
    unresolved_source_count: counts.unresolved,
  }
  return prior?.schema_version === 'retain-session-sources.v2' || receipt?.schema_version === 'retain-window-sources.v2'
    ? { ...summary, schema_version: 'retain-session-sources.v2', source_only_source_count: counts.source_only }
    : { ...summary, schema_version: 'retain-session-sources.v1' }
}

type DurableRetainCheckpointField = 'seq_start' | 'seq_end' | 'prepared_plan' | 'prepared_scope_epoch'
  | 'reservation_owner' | 'reservation_expires_at'
  | 'unresolved_transition_count' | 'window_unresolved_transition_count' | 'completed_source_receipt' | 'completed_source_summary'

interface RetainCheckpointDbRow extends Omit<RetainCheckpoint, DurableRetainCheckpointField> {
  readonly seq_start: string
  readonly seq_end: string
  readonly prepared_plan: string | null
  readonly prepared_scope_epoch: string | null
  readonly reservation_owner: string | null
  readonly reservation_expires_at: Date | null
  readonly unresolved_transition_count: string | null
  readonly window_unresolved_transition_count: string | null
  readonly source_receipt_json: unknown
  readonly visible_source_summary: unknown
}

/**
 * Load the persisted Retain checkpoint row for one session inside an active transaction.
 * @param client - Tenant-scoped PostgreSQL client.
 * @param tenantId - Tenant identifier owning the checkpoint.
 * @param namespace - Qualified namespace containing the session.
 * @param sessionId - Session identifier to inspect.
 * @returns The stored checkpoint, or `null` when none exists yet.
 */
export async function readRetainCheckpoint(
  client: PoolClient,
  tenantId: string,
  namespace: string,
  sessionId: string,
): Promise<RetainCheckpoint | null> {
  const result = await client.query<RetainCheckpointDbRow>(
    `SELECT c.tenant_id, c.namespace, c.session_id, c.seq_start, c.seq_end, c.passage_target_tokens, c.passage_max_tokens,
            c.prepared_plan, c.prepared_scope_epoch, c.reservation_owner, c.reservation_expires_at,
            c.unresolved_transition_count, c.window_unresolved_transition_count,
            c.completed_memcell_ids, r.receipt_json AS source_receipt_json,
            CASE WHEN c.source_summary_epoch = s.deletion_epoch THEN c.source_summary_json END AS visible_source_summary
     FROM memory.retain_checkpoints c
     JOIN memory.scope_state s ON s.tenant_id = c.tenant_id AND s.scope_id = c.namespace
     LEFT JOIN memory.retain_window_source_receipts r
       ON c.completed_memcell_ids IS NOT NULL AND r.tenant_id = c.tenant_id
       AND r.namespace = c.namespace AND r.session_id = c.session_id AND r.scope_epoch = s.deletion_epoch
       AND r.seq_start = c.seq_start AND r.seq_end = c.seq_end
     WHERE c.tenant_id = $1 AND c.namespace = $2 AND c.session_id = $3`,
    [tenantId, namespace, sessionId],
  )
  const row = result.rows[0]
  if (row === undefined) return null
  const {
    prepared_plan: plan, prepared_scope_epoch: planEpoch,
    reservation_owner: reservationOwner, reservation_expires_at: reservationExpiresAt,
    unresolved_transition_count: unresolvedCount,
    window_unresolved_transition_count: unresolvedWindowCount, source_receipt_json: encodedReceipt,
    visible_source_summary: summary, ...checkpoint
  } = row
  const receipt = readWindowSourceReceipt(encodedReceipt)
  if (summary !== null && !isRetainSessionSourceSummary(summary)) {
    throw new ValidationError('Stored Retain source summary has invalid fields')
  }
  return {
    ...checkpoint,
    ...(receipt === null ? {} : { completed_source_receipt: receipt }),
    ...(summary === null ? {} : { completed_source_summary: summary }),
    seq_start: parsePgInt(row.seq_start),
    seq_end: parsePgInt(row.seq_end),
    ...(unresolvedCount === null ? {} : { unresolved_transition_count: parsePgInt(unresolvedCount) }),
    ...(unresolvedWindowCount === null ? {} : { window_unresolved_transition_count: parsePgInt(unresolvedWindowCount) }),
    ...(plan === null || planEpoch === null ? {} : { prepared_plan: plan, prepared_scope_epoch: parsePgInt(planEpoch) }),
    ...(reservationOwner === null ? {} : { reservation_owner: reservationOwner }),
    ...(reservationExpiresAt === null ? {} : { reservation_expires_at: reservationExpiresAt.toISOString() }),
  }
}

/**
 * Save or complete a Retain checkpoint inside an active transaction, enforcing scope epoch,
 * cancelled-interval gap checks, attempt-scoped reservation ownership, and source receipt coverage.
 * @param client - Active transactional `PoolClient`.
 * @param tenantId - Tenant identifier.
 * @param checkpoint - Source interval, optional reservation lease, and optional completion IDs/receipt.
 * @param expectedEpoch - Deletion epoch sampled before selecting source observations.
 * @param sourceIds - Participating observation IDs.
 * @param expectedAclVersion - Optional ACL snapshot fence.
 * @param options - Caller flags (`skipScopeLock` when caller already holds `scope_state FOR UPDATE`, and `reservationToken`).
 * @returns Authoritative checkpoint row.
 */
export async function saveRetainCheckpointInTx(
  client: PoolClient,
  tenantId: string,
  checkpoint: RetainCheckpoint,
  expectedEpoch: number,
  sourceIds: readonly string[],
  expectedAclVersion?: number,
  options?: { readonly skipScopeLock?: boolean; readonly reservationToken?: string | undefined },
): Promise<RetainCheckpoint> {
  const { namespace, session_id: sessionId } = checkpoint
  if (options?.skipScopeLock !== true) {
    const [scope] = await lockScopeStates(client, tenantId, [namespace], 'update')
    if (scope?.deletionEpoch !== expectedEpoch
      || (expectedAclVersion !== undefined && scope.aclVersion !== expectedAclVersion)) {
      throw new DeletionEpochConflictError('Retain checkpoint scope changed', { scopeId: namespace })
    }
  }
  const revoked = await client.query(
    `SELECT 1 FROM memory.tombstones
     WHERE tenant_id = $1 AND (
       (target_type = 'observation' AND target_id = ANY($2::text[]))
       OR (target_type = 'scope' AND scope_id = $3)
     )
     LIMIT 1`,
    [tenantId, sourceIds, namespace],
  )
  if (revoked.rows.length > 0) {
    throw new DeletionEpochConflictError('Retain checkpoint sources changed', { scopeId: namespace })
  }
  await lockAdvisoryKeys(client, 'session', [JSON.stringify([tenantId, namespace, sessionId])])
  const previous = await readRetainCheckpoint(client, tenantId, namespace, sessionId)
  const isInitialPlan = previous === null && checkpoint.completed_memcell_ids === null && checkpoint.prepared_plan !== undefined
  const updating = !isInitialPlan && (checkpoint.completed_memcell_ids !== null || checkpoint.prepared_plan !== undefined)
  const hasUncancelledInRange = async (
    rangeStart: number,
    rangeEnd: number,
    excludeStart?: number,
    excludeEnd?: number,
  ): Promise<boolean> => {
    if (rangeStart > rangeEnd) return false
    const res = await client.query(
      `SELECT 1 FROM memory.observations o
       WHERE o.tenant_id = $1 AND o.namespace = $2 AND o.session_id = $3
         AND o.seq BETWEEN $4 AND $5
         AND ($6::bigint IS NULL OR o.seq < $6 OR o.seq > $7)
         AND o.retention_status IN ('active', 'archived')
         AND NOT EXISTS (
           SELECT 1 FROM memory.jobs j
           WHERE j.tenant_id = o.tenant_id AND j.scope_id = o.namespace
             AND j.job_type = 'segment' AND j.status = 'cancelled'
             AND j.idempotency_key = 'retain:' || o.observation_id
         )
       LIMIT 1`,
      [tenantId, namespace, sessionId, rangeStart, rangeEnd, excludeStart ?? null, excludeEnd ?? null],
    )
    return res.rows.length > 0
  }
  const previousIntervalCancelled = previous !== null
    && previous.completed_memcell_ids === null
    && (previous.seq_start !== checkpoint.seq_start || previous.seq_end !== checkpoint.seq_end)
    && (await client.query(
      `SELECT 1 FROM memory.observations o
       WHERE o.tenant_id = $1 AND o.namespace = $2 AND o.session_id = $3
         AND o.seq BETWEEN $4 AND $5
         AND (
           o.retention_status NOT IN ('active', 'archived')
           OR EXISTS (
             SELECT 1 FROM memory.jobs j
             WHERE j.tenant_id = o.tenant_id AND j.scope_id = o.namespace
               AND j.job_type = 'segment' AND j.status = 'cancelled'
               AND j.idempotency_key = 'retain:' || o.observation_id
           )
         )
       LIMIT 1`,
      [tenantId, namespace, sessionId, previous.seq_start, previous.seq_end],
    )).rows.length > 0
  const validCancelledTransition = previous !== null && previousIntervalCancelled && (
    checkpoint.completed_memcell_ids !== null
      ? checkpoint.seq_start >= previous.seq_start
        && checkpoint.seq_end <= previous.seq_end
        && !(await hasUncancelledInRange(previous.seq_start, previous.seq_end, checkpoint.seq_start, checkpoint.seq_end))
      : checkpoint.seq_start >= previous.seq_start
        && !(await hasUncancelledInRange(previous.seq_start, checkpoint.seq_start - 1))
  )
  const sameIncompleteBounds = previous !== null
    && previous.completed_memcell_ids === null
    && !validCancelledTransition
    && previous.seq_start === checkpoint.seq_start
    && previous.seq_end === checkpoint.seq_end
  const reqOwner = checkpoint.completed_memcell_ids === null
    ? checkpoint.reservation_owner
    : (options?.reservationToken ?? checkpoint.reservation_owner)
  const prevOwner = previous?.reservation_owner
  const prevExpiresMs = previous?.reservation_expires_at === undefined ? Number.NaN : Date.parse(previous.reservation_expires_at)
  const prevOwnerExpired = Number.isFinite(prevExpiresMs) && prevExpiresMs <= Date.now()
  const reqExpiresMs = checkpoint.reservation_expires_at === undefined ? Number.NaN : Date.parse(checkpoint.reservation_expires_at)
  const reqOwnerExpired = Number.isFinite(reqExpiresMs) && reqExpiresMs <= Date.now()
  let reclaimingOrClaiming = false
  if (sameIncompleteBounds && checkpoint.completed_memcell_ids === null) {
    if (prevOwner !== undefined && prevOwner !== reqOwner) {
      if (prevOwnerExpired && reqOwner !== undefined) {
        reclaimingOrClaiming = true
      } else {
        throw new ConflictError('Retain checkpoint reservation is held by another active writer', {
          sessionId,
          seqStart: previous.seq_start,
          seqEnd: previous.seq_end,
        })
      }
    } else if (prevOwner === undefined && reqOwner !== undefined) {
      reclaimingOrClaiming = true
    } else if (prevOwner !== undefined && prevOwner === reqOwner && reqOwnerExpired) {
      reclaimingOrClaiming = true
    }
  }
  if (updating) {
    if ((previous?.seq_start !== checkpoint.seq_start || previous.seq_end !== checkpoint.seq_end)
      && !validCancelledTransition) {
      throw new ConflictError('Retain checkpoint has advanced')
    }
    if (checkpoint.completed_memcell_ids !== null
      && previous.completed_memcell_ids === null
      && prevOwner !== undefined
      && prevOwner !== reqOwner) {
      throw new ConflictError('Retain checkpoint reservation ownership changed before completion', {
        sessionId,
        seqStart: previous.seq_start,
        seqEnd: previous.seq_end,
      })
    }
    if (!validCancelledTransition && !reclaimingOrClaiming
      && (previous.completed_memcell_ids !== null
        || (checkpoint.completed_memcell_ids === null && previous.prepared_scope_epoch === expectedEpoch))) {
      if (checkpoint.completed_memcell_ids !== null && previous.completed_memcell_ids !== null) {
        const sameMemcells = checkpoint.completed_memcell_ids.length === previous.completed_memcell_ids.length
          && checkpoint.completed_memcell_ids.every((id, index) => id === previous.completed_memcell_ids?.[index])
        if (reqOwner !== undefined || !sameMemcells) {
          throw new ConflictError('Retain window was already completed by another writer', {
            sessionId,
            seqStart: previous.seq_start,
            seqEnd: previous.seq_end,
          })
        }
      }
      return previous
    }
  } else if (previous !== null && !validCancelledTransition && !reclaimingOrClaiming
    && (previous.completed_memcell_ids === null || checkpoint.seq_start <= previous.seq_end)) {
    return previous
  } else if (previous === null && checkpoint.seq_start > 1
    && await hasUncancelledInRange(1, checkpoint.seq_start - 1)) {
    throw new ConflictError('Retain checkpoint cannot skip live earlier observations')
  } else if (previous !== null && previous.completed_memcell_ids !== null
    && checkpoint.seq_start > previous.seq_end + 1
    && await hasUncancelledInRange(previous.seq_end + 1, checkpoint.seq_start - 1)) {
    throw new ConflictError('Retain checkpoint cannot skip live observations after the prior completed window')
  }
  const sourceReceipt = checkpoint.completed_memcell_ids === null ? undefined : checkpoint.completed_source_receipt
  if (sourceReceipt !== undefined) {
    if (!isRetainWindowSourceReceipt(sourceReceipt) || sourceReceipt.seq_start !== checkpoint.seq_start
      || sourceReceipt.seq_end !== checkpoint.seq_end) {
      throw new ValidationError('Retain source receipt does not match the completed interval')
    }
    const authored = await client.query<{ observation_id: string; seq: string }>(
      `SELECT o.observation_id, o.seq FROM memory.observations o
       WHERE o.tenant_id = $1 AND o.namespace = $2 AND o.session_id = $3
         AND o.seq BETWEEN $4 AND $5 AND o.retention_status IN ('active', 'archived')
         AND NOT EXISTS (
           SELECT 1 FROM memory.jobs j
           WHERE j.tenant_id = o.tenant_id AND j.scope_id = o.namespace
             AND j.job_type = 'segment' AND j.status = 'cancelled'
             AND j.idempotency_key = 'retain:' || o.observation_id
         )
       ORDER BY o.seq`,
      [tenantId, namespace, sessionId, checkpoint.seq_start, checkpoint.seq_end],
    )
    const fenced = new Set(sourceIds)
    if (fenced.size !== sourceIds.length || authored.rows.length !== fenced.size
      || authored.rows.length !== sourceReceipt.source_dispositions.length
      || authored.rows.some((row, index) =>
        !fenced.has(row.observation_id) || sourceReceipt.source_dispositions[index]?.sequence !== parsePgInt(row.seq))) {
      throw new ValidationError('Retain source receipt must cover exactly the fenced observations in the completed interval')
    }
    await client.query(
      `INSERT INTO memory.retain_window_source_receipts (tenant_id, namespace, session_id, scope_epoch, seq_start, seq_end, receipt_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [tenantId, namespace, sessionId, expectedEpoch, sourceReceipt.seq_start, sourceReceipt.seq_end,
        JSON.stringify(copyRetainWindowSourceReceipt(sourceReceipt))],
    )
  }
  const summary = checkpoint.completed_memcell_ids === null ? previous?.completed_source_summary : summarizeRetainSources(
    previous?.completed_source_summary, sourceReceipt, checkpoint.seq_start, checkpoint.seq_end,
  )
  const plan = checkpoint.completed_memcell_ids !== null
    ? undefined
    : (checkpoint.prepared_plan === undefined && reclaimingOrClaiming
      && previous !== null && previous.prepared_scope_epoch === expectedEpoch
      ? previous.prepared_plan
      : checkpoint.prepared_plan)
  const reservationOwner = checkpoint.completed_memcell_ids === null ? (checkpoint.reservation_owner ?? null) : null
  const reservationExpiresAt = checkpoint.completed_memcell_ids === null ? (checkpoint.reservation_expires_at ?? null) : null
  const previousCount = previous?.unresolved_transition_count
  const requestedCount = checkpoint.completed_memcell_ids === null ? undefined : checkpoint.unresolved_transition_count
  const unresolvedCount = requestedCount === undefined ? previousCount : Math.max(previousCount ?? 0, requestedCount)
  const unresolvedWindowCount = checkpoint.completed_memcell_ids === null ? undefined : checkpoint.window_unresolved_transition_count
  await client.query(
    `INSERT INTO memory.retain_checkpoints (
       tenant_id, namespace, session_id, seq_start, seq_end, passage_target_tokens, passage_max_tokens, completed_memcell_ids,
       prepared_plan, prepared_scope_epoch, reservation_owner, reservation_expires_at,
       unresolved_transition_count, window_unresolved_transition_count, source_summary_json, source_summary_epoch
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11, $12::timestamptz, $13, $14, $15::jsonb, $16)
     ON CONFLICT (tenant_id, namespace, session_id) DO UPDATE SET
       seq_start = excluded.seq_start, seq_end = excluded.seq_end,
       passage_target_tokens = excluded.passage_target_tokens, passage_max_tokens = excluded.passage_max_tokens,
       completed_memcell_ids = excluded.completed_memcell_ids, prepared_plan = excluded.prepared_plan,
       prepared_scope_epoch = excluded.prepared_scope_epoch,
       reservation_owner = excluded.reservation_owner, reservation_expires_at = excluded.reservation_expires_at,
       unresolved_transition_count = excluded.unresolved_transition_count,
       window_unresolved_transition_count = excluded.window_unresolved_transition_count,
       source_summary_json = excluded.source_summary_json, source_summary_epoch = excluded.source_summary_epoch`,
    [
      tenantId, namespace, sessionId, checkpoint.seq_start, checkpoint.seq_end,
      checkpoint.passage_target_tokens, checkpoint.passage_max_tokens, checkpoint.completed_memcell_ids,
      plan ?? null, plan === undefined ? null : expectedEpoch, reservationOwner, reservationExpiresAt,
      unresolvedCount ?? null, unresolvedWindowCount ?? null,
      summary === undefined ? null : JSON.stringify(summary), summary === undefined ? null : expectedEpoch,
    ],
  )
  return {
    ...checkpoint, tenant_id: tenantId, prepared_plan: plan,
    prepared_scope_epoch: plan === undefined ? undefined : expectedEpoch,
    reservation_owner: reservationOwner ?? undefined,
    reservation_expires_at: reservationExpiresAt ?? undefined,
    unresolved_transition_count: unresolvedCount,
    window_unresolved_transition_count: unresolvedWindowCount,
    completed_source_summary: summary,
    completed_source_receipt: sourceReceipt === undefined ? undefined : copyRetainWindowSourceReceipt(sourceReceipt),
  }
}

interface MemCellDbRow {
  tenant_id: string
  memcell_id: string
  namespace: string
  session_id: string
  seq_start: string | number
  seq_end: string | number
  fragment_index?: number | null
  observation_ids: readonly string[]
  source_event_ids: readonly string[]
  time_start: Date | null
  time_end: Date | null
  text: string
  content_hash: string
  retention_status: RetentionStatus
  embedding_space_id: string
  embedding_model_fingerprint: string | null
  embedding_vector_text?: string | null
  embedding_vector_space_id?: string | null
  superseded_fact_ids?: readonly string[] | null
  completed_retain_batch_keys?: readonly string[] | null
  created_at: Date
}

interface MentalModelDbRow {
  tenant_id: string
  model_id: string
  namespace: string
  model_key: string
  model_kind: PgMentalModelKind
  title: string
  content: string
  source_fact_ids: readonly string[]
  source_memcell_ids: readonly string[]
  source_observation_ids: readonly string[]
  version: number
  dirty: boolean
  content_hash: string
  retention_status: RetentionStatus
  embedding_space_id: string
  centroid_vector?: readonly number[] | null
  scene_projection?: unknown
  cluster_count?: number | null
  updated_at: Date
}

function parsePgVectorText(raw: string | null | undefined): readonly number[] | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null
  const inner = trimmed.slice(1, -1).trim()
  if (inner.length === 0) return null
  const parts = inner.split(',')
  const out: number[] = []
  for (const part of parts) {
    const val = Number(part)
    if (!Number.isFinite(val)) return null
    out.push(val)
  }
  return out
}

function mapMemCellRow(r: MemCellDbRow): PgMemCellRow {
  const embeddingVector = parsePgVectorText(r.embedding_vector_text)
  const resolvedSpaceId =
    r.embedding_space_id.length > 0
      ? r.embedding_space_id
      : (r.embedding_vector_space_id ?? '')
  return {
    tenantId: r.tenant_id,
    memcellId: r.memcell_id,
    namespace: r.namespace,
    sessionId: r.session_id,
    seqStart: parsePgInt(r.seq_start),
    seqEnd: parsePgInt(r.seq_end),
    ...(r.fragment_index == null ? {} : { fragmentIndex: r.fragment_index }),
    observationIds: [...r.observation_ids],
    sourceEventIds: [...r.source_event_ids],
    timeStart: r.time_start,
    timeEnd: r.time_end,
    text: r.text,
    contentHash: r.content_hash,
    retentionStatus: r.retention_status,
    embeddingSpaceId: resolvedSpaceId,
    embeddingModelFingerprint: r.embedding_model_fingerprint,
    ...(embeddingVector === null ? {} : { embeddingVector }),
    supersededFactIds: r.superseded_fact_ids !== null && r.superseded_fact_ids !== undefined ? [...r.superseded_fact_ids] : [],
    ...(r.completed_retain_batch_keys == null ? {} : { completedRetainBatchKeys: r.completed_retain_batch_keys }),
    createdAt: r.created_at,
  }
}

function mapMentalModelRow(r: MentalModelDbRow): PgMentalModelRow {
  return {
    tenantId: r.tenant_id,
    modelId: r.model_id,
    namespace: r.namespace,
    modelKey: r.model_key,
    modelKind: r.model_kind,
    title: r.title,
    content: r.content,
    sourceFactIds: [...r.source_fact_ids],
    sourceMemcellIds: [...r.source_memcell_ids],
    sourceObservationIds: [...r.source_observation_ids],
    version: r.version,
    dirty: r.dirty,
    contentHash: r.content_hash,
    retentionStatus: r.retention_status,
    embeddingSpaceId: r.embedding_space_id,
    centroidVector: r.centroid_vector !== null && r.centroid_vector !== undefined ? [...r.centroid_vector] : null,
    clusterCount: typeof r.cluster_count === 'number' && Number.isFinite(r.cluster_count) ? r.cluster_count : 1,
    updatedAt: r.updated_at,
    sceneProjection: r.scene_projection,
  }
}

function extractCodeTokens(text: string): string {
  const matches = text.match(/[A-Za-z0-9_./:-]{3,}/gu)
  return matches === null ? '' : [...new Set(matches)].join(' ')
}

function makeDocId(tenantId: string, prefix: string, objectId: string): string {
  return `${tenantId}:${prefix}:${objectId}`
}

/**
 * PostgreSQL 17 repository for v3 MemCells, consolidated Mental Models, and Graphiti-style
 * active entity edge invalidation, enforcing RLS, embedding-space isolation, and tombstones.
 */
export class MemCellAndMentalModelRepository {
  readonly #conn: PgConnectionManager
  readonly #spec: ResolvedMemCellRepositorySpec
  readonly #densePolicy: ReturnType<typeof resolveDenseSearchPolicy>

  /**
   * Construct a v3 MemCell and Mental Model repository.
   * @param conn - Pooled PostgreSQL connection manager.
   * @param config - Optional validated repository tuning parameters.
   * @param denseSearch - Shared bounded dense-search policy.
   */
  constructor(conn: PgConnectionManager, config: MemCellRepositoryConfig = {}, denseSearch?: PgDenseSearchConfig) {
    this.#conn = conn
    this.#spec = resolveMemCellRepositoryConfig(config)
    this.#densePolicy = resolveDenseSearchPolicy(config.defaultHnswEfSearch === undefined
      ? denseSearch : { ...denseSearch, efSearch: config.defaultHnswEfSearch })
  }

  async #upsertMemCellEmbeddingWithClient(
    client: PoolClient,
    tenantId: string,
    input: {
      readonly namespace: string
      readonly memcellId: string
      readonly embeddingSpaceId: string
      readonly modelFingerprint: string
      readonly vector: readonly number[]
    },
  ): Promise<void> {
    let norm: number
    try {
      norm = computeVectorL2Norm(input.vector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MemCell embedding vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MemCell embedding vector L2 norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.vector)
    const dimensions = input.vector.length
    const registeredCodec = await resolveDenseSearchSpace(client, tenantId, input.embeddingSpaceId, dimensions)
    const codec = registeredCodec ?? inferDenseStorageType(dimensions)
    const v1024 = codec === 'vector_1024' ? lit : null
    const hv2048 = codec === 'halfvec_2048' ? lit : null
    const vRaw = codec === 'vector_generic' ? lit : null
    const digest = sha256Hex(`${input.embeddingSpaceId}:${input.modelFingerprint}:${lit}`)
    await client.query(
      `INSERT INTO memory.memcell_embeddings (
         tenant_id, memcell_id, embedding_space_id, namespace, model_fingerprint,
         dimensions, vector_1024, halfvec_2048, vector_raw, l2_norm, vector_sha256
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::vector(1024), $8::halfvec(2048), $9::vector, $10, $11)
       ON CONFLICT (tenant_id, memcell_id, embedding_space_id)
       DO UPDATE SET
         model_fingerprint = EXCLUDED.model_fingerprint,
         dimensions = EXCLUDED.dimensions,
         vector_1024 = EXCLUDED.vector_1024,
         halfvec_2048 = EXCLUDED.halfvec_2048,
         vector_raw = EXCLUDED.vector_raw,
         l2_norm = EXCLUDED.l2_norm,
         vector_sha256 = EXCLUDED.vector_sha256,
         created_at = now()`,
      [
        tenantId,
        input.memcellId,
        input.embeddingSpaceId,
        input.namespace,
        input.modelFingerprint,
        input.vector.length,
        v1024,
        hv2048,
        vRaw,
        norm,
        digest,
      ],
    )
  }

  async #upsertMentalModelEmbeddingWithClient(
    client: PoolClient,
    tenantId: string,
    input: {
      readonly namespace: string
      readonly modelId: string
      readonly embeddingSpaceId: string
      readonly vector: readonly number[]
      readonly updatedAt: Date
    },
  ): Promise<void> {
    let norm: number
    try {
      norm = computeVectorL2Norm(input.vector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MentalModel embedding vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MentalModel embedding vector L2 norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.vector)
    const dimensions = input.vector.length
    const registeredCodec = await resolveDenseSearchSpace(client, tenantId, input.embeddingSpaceId, dimensions)
    const codec = registeredCodec ?? inferDenseStorageType(dimensions)
    const v1024 = codec === 'vector_1024' ? lit : null
    const hv2048 = codec === 'halfvec_2048' ? lit : null
    const vRaw = codec === 'vector_generic' ? lit : null
    const digest = sha256Hex(`${input.embeddingSpaceId}:${lit}`)
    await client.query(
      `INSERT INTO memory.mental_model_embeddings (
         tenant_id, model_id, embedding_space_id, namespace,
         dimensions, vector_1024, halfvec_2048, vector_raw, l2_norm, vector_sha256, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6::vector(1024), $7::halfvec(2048), $8::vector, $9, $10, $11)
       ON CONFLICT (tenant_id, model_id, embedding_space_id)
       DO UPDATE SET
         dimensions = EXCLUDED.dimensions,
         vector_1024 = EXCLUDED.vector_1024,
         halfvec_2048 = EXCLUDED.halfvec_2048,
         vector_raw = EXCLUDED.vector_raw,
         l2_norm = EXCLUDED.l2_norm,
         vector_sha256 = EXCLUDED.vector_sha256,
         updated_at = EXCLUDED.updated_at`,
      [
        tenantId,
        input.modelId,
        input.embeddingSpaceId,
        input.namespace,
        input.vector.length,
        v1024,
        hv2048,
        vRaw,
        norm,
        digest,
        input.updatedAt,
      ],
    )
  }

  /**
   * Read the last retained or pending source interval for one scoped session.
   * @param ctx - authenticated tenant and allowed scopes.
   * @param namespace - target namespace.
   * @param sessionId - target session.
   * @returns durable checkpoint, when an interval has been reserved.
   */
  async getRetainCheckpoint(ctx: TenantContext, namespace: string, sessionId: string): Promise<RetainCheckpoint | null> {
    return this.#conn.withTenantTransaction(ctx, client => readRetainCheckpoint(client, ctx.tenantId, namespace, sessionId))
  }

  /**
   * Find a completed receipt by exact interval or authored sequence in the active scope epoch.
   * @param ctx - Authenticated tenant and scope context.
   * @param namespace - Target scope.
   * @param sessionId - Target session.
   * @param sequenceOrStart - Exact interval start or an authored sequence to locate.
   * @param seqEnd - Inclusive exact interval end, when supplied.
   * @returns Stored source receipt or null.
   */
  async getRetainWindowSourceReceipt(
    ctx: TenantContext, namespace: string, sessionId: string, sequenceOrStart: number, seqEnd?: number,
  ): Promise<RetainWindowSourceReceipt | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const result = await client.query<{ receipt_json: unknown }>(
        `SELECT r.receipt_json
         FROM memory.retain_window_source_receipts r
         JOIN memory.scope_state s ON s.tenant_id = r.tenant_id AND s.scope_id = r.namespace AND s.deletion_epoch = r.scope_epoch
         WHERE r.tenant_id = $1 AND r.namespace = $2 AND r.session_id = $3
           AND r.seq_start <= $4 AND r.seq_end >= $4
           AND ($5::bigint IS NULL OR (r.seq_start = $4 AND r.seq_end = $5))
         ORDER BY r.seq_start DESC LIMIT 1`,
        [ctx.tenantId, namespace, sessionId, sequenceOrStart, seqEnd ?? null],
      )
      const receipt = readWindowSourceReceipt(result.rows[0]?.receipt_json)
      return receipt !== null && (seqEnd !== undefined || receipt.source_dispositions.some(row => row.sequence === sequenceOrStart))
        ? receipt : null
    })
  }

  /**
   * Reserve or finish a source interval under the same write transaction as its deletion fence.
   * @param ctx - authenticated tenant and allowed scopes.
   * @param checkpoint - source interval and optional completion IDs.
   * @param expectedEpoch - deletion epoch sampled before selecting source observations.
   * @param sourceIds - participating observation IDs.
   * @param expectedAclVersion - authorized ACL snapshot for a derived write.
   * @returns authoritative checkpoint.
   */
  async saveRetainCheckpoint(
    ctx: TenantContext,
    checkpoint: RetainCheckpoint,
    expectedEpoch: number,
    sourceIds: readonly string[],
    expectedAclVersion?: number,
  ): Promise<RetainCheckpoint> {
    return this.#conn.withTenantTransaction(ctx, client =>
      saveRetainCheckpointInTx(client, ctx.tenantId, checkpoint, expectedEpoch, sourceIds, expectedAclVersion))
  }

  /**
   * Commit one coherent multi-turn MemCell idempotently on `(tenant_id, namespace, content_hash)`.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell payload.
   * @returns Committed MemCell row and deduplication flag.
   */
  async commitMemCell(
    ctx: TenantContext,
    input: PgCommitMemCellInput,
  ): Promise<{ readonly memcell: PgMemCellRow; readonly dedupHit: boolean }> {
    const timeStart = input.timeStart === null ? null : toUtcDate(input.timeStart, 'timeStart')
    const timeEnd = input.timeEnd === null ? null : toUtcDate(input.timeEnd, 'timeEnd')
    const createdAt = toUtcDate(input.createdAt, 'createdAt')
    const codeText = extractCodeTokens(input.text)

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const [scope] = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
      if ((input.expectedScopeEpoch !== undefined && scope?.deletionEpoch !== input.expectedScopeEpoch)
        || (input.expectedAclVersion !== undefined && scope?.aclVersion !== input.expectedAclVersion)) {
        throw new DeletionEpochConflictError('Passage scope changed during Retain', { scopeId: input.namespace })
      }
      const sources = [...input.observationIds, ...(input.batchObservationIds ?? [])]
      const revoked = await client.query(
        `SELECT 1 FROM memory.tombstones
         WHERE tenant_id = $1 AND (
           (target_type = 'observation' AND target_id = ANY($2::text[]))
           OR (target_type = 'scope' AND scope_id = $3)
         )
         LIMIT 1`,
        [ctx.tenantId, sources, input.namespace],
      )
      if (revoked.rows.length > 0) {
        throw new DeletionEpochConflictError('Passage sources changed during Retain', { scopeId: input.namespace })
      }
      await lockAdvisoryKeys(client, 'source', [JSON.stringify([ctx.tenantId, input.namespace, input.contentHash])])
      const existing = await client.query<MemCellDbRow>(
        `SELECT * FROM memory.memcells
         WHERE tenant_id = $1 AND namespace = $2 AND content_hash = $3`,
        [ctx.tenantId, input.namespace, input.contentHash],
      )
      const row = existing.rows[0]
      if (row !== undefined) {
        if (input.embeddingVector !== undefined && input.embeddingSpaceId.length > 0) {
          await this.#upsertMemCellEmbeddingWithClient(client, ctx.tenantId, {
            namespace: input.namespace,
            memcellId: row.memcell_id,
            embeddingSpaceId: input.embeddingSpaceId,
            modelFingerprint: input.embeddingModelFingerprint ?? input.embeddingSpaceId,
            vector: input.embeddingVector,
          })
        }
        if (input.completedRetainBatchKeys !== undefined && input.completedRetainBatchKeys.length > 0) {
          const keys = [...new Set([...(row.completed_retain_batch_keys ?? []), ...input.completedRetainBatchKeys])]
          await client.query(
            `UPDATE memory.memcells SET completed_retain_batch_keys = $1::text[]
             WHERE tenant_id = $2 AND namespace = $3 AND memcell_id = $4`,
            [keys, ctx.tenantId, input.namespace, row.memcell_id],
          )
          return { memcell: mapMemCellRow({ ...row, completed_retain_batch_keys: keys }), dedupHit: true }
        }
        return { memcell: mapMemCellRow(row), dedupHit: true }
      }

      const ins = await client.query<MemCellDbRow>(
        `INSERT INTO memory.memcells (
           doc_id, tenant_id, memcell_id, namespace, session_id, seq_start, seq_end,
           observation_ids, source_event_ids, time_start, time_end, text, search_text_code,
           content_hash, retention_status, embedding_space_id, embedding_model_fingerprint,
           superseded_fact_ids, completed_retain_batch_keys, created_at, fragment_index
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7,
           $8::text[], $9::text[], $10, $11, $12, $13,
           $14, $15, $16, $17,
           $18::text[], $19::text[], $20, $21
         ) RETURNING *`,
        [
          makeDocId(ctx.tenantId, 'mc', input.memcellId),
          ctx.tenantId,
          input.memcellId,
          input.namespace,
          input.sessionId,
          input.seqStart,
          input.seqEnd,
          [...input.observationIds],
          [...input.sourceEventIds],
          timeStart,
          timeEnd,
          input.text,
          codeText,
          input.contentHash,
          input.retentionStatus,
          input.embeddingSpaceId,
          input.embeddingModelFingerprint ?? null,
          [...(input.supersededFactIds ?? [])],
          input.completedRetainBatchKeys ?? null,
          createdAt,
          input.fragmentIndex ?? null,
        ],
      )
      const inserted = ins.rows[0]
      if (inserted === undefined) {
        throw new ValidationError('MemCell insert returned no row', { memcellId: input.memcellId })
      }
      if (input.embeddingVector !== undefined && input.embeddingSpaceId.length > 0) {
        await this.#upsertMemCellEmbeddingWithClient(client, ctx.tenantId, {
          namespace: input.namespace,
          memcellId: input.memcellId,
          embeddingSpaceId: input.embeddingSpaceId,
          modelFingerprint: input.embeddingModelFingerprint ?? input.embeddingSpaceId,
          vector: input.embeddingVector,
        })
      }
      return { memcell: mapMemCellRow(inserted), dedupHit: false }
    })
  }

  /**
   * Attach or update dense embeddings on active, non-tombstoned MemCells bound to one space.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell embeddings batch.
   * @returns Number of active MemCells updated.
   */
  async upsertMemCellEmbeddings(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly embeddingSpaceId: string
      readonly modelFingerprint: string
      readonly embeddings: readonly { readonly memcellId: string; readonly vector: readonly number[] }[]
    },
  ): Promise<number> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      let updated = 0
      for (const item of input.embeddings) {
        const mcRes = await client.query<{ retention_status: RetentionStatus; observation_ids: readonly string[] }>(
          `SELECT retention_status, observation_ids FROM memory.memcells
           WHERE tenant_id = $1 AND namespace = $2 AND memcell_id = $3`,
          [ctx.tenantId, input.namespace, item.memcellId],
        )
        const mcRow = mcRes.rows[0]
        if (mcRow === undefined || mcRow.retention_status !== 'active') continue
        const tombRes = await client.query<{ found: number }>(
          `SELECT 1 AS found FROM memory.v3_tombstones
           WHERE tenant_id = $1 AND target_type = 'memcell' AND target_id = $2
           UNION ALL
           SELECT 1 AS found FROM memory.tombstones
           WHERE tenant_id = $1 AND target_type = 'observation' AND target_id = ANY($3::text[])
           LIMIT 1`,
          [ctx.tenantId, item.memcellId, [...mcRow.observation_ids]],
        )
        if (tombRes.rows.length > 0) continue

        await this.#upsertMemCellEmbeddingWithClient(client, ctx.tenantId, {
          namespace: input.namespace,
          memcellId: item.memcellId,
          embeddingSpaceId: input.embeddingSpaceId,
          modelFingerprint: input.modelFingerprint,
          vector: item.vector,
        })
        await client.query(
          `UPDATE memory.memcells
           SET embedding_space_id = $4, embedding_model_fingerprint = $5
           WHERE tenant_id = $1 AND namespace = $2 AND memcell_id = $3`,
          [ctx.tenantId, input.namespace, item.memcellId, input.embeddingSpaceId, input.modelFingerprint],
        )
        updated += 1
      }
      return updated
    })
  }

  /**
   * Execute ParadeDB BM25 lexical search over active, non-tombstoned MemCells.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell BM25 search query.
   * @returns Ranked hits hydrated with full {@link PgMemCellRow}.
   */
  async searchMemCellsBm25(
    ctx: TenantContext,
    input: {
      readonly query: string
      readonly scopeIds: readonly string[]
      readonly sessionId?: string
      readonly recordedAt?: Date | string
      readonly earliestEventAt?: Date | string | undefined
      readonly latestEventAt?: Date | string | undefined
      readonly topK: number
    },
  ): Promise<readonly { readonly memcell: PgMemCellRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    const textQuery = input.query.trim()
    const codeQuery = extractCodeTokens(textQuery)
    if (textQuery.length === 0 && codeQuery.length === 0) return []
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const earliest = input.earliestEventAt === undefined ? null : toUtcDate(input.earliestEventAt, 'earliestEventAt')
    const latest = input.latestEventAt === undefined ? null : toUtcDate(input.latestEventAt, 'latestEventAt')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<MemCellDbRow & { score: number }>(
        `SELECT p.*, h.bm25_score AS score
         FROM memory.search_memcells_bm25($1, $2, $3::text[], $4, $5, $6, $7, $8) h
         JOIN memory.memcells p ON p.tenant_id = $9 AND p.memcell_id = h.memcell_id
         WHERE p.retention_status = 'active'
         ORDER BY h.bm25_score DESC, p.memcell_id ASC`,
        [
          textQuery, codeQuery, sortUniqueIds(input.scopeIds), input.sessionId ?? null,
          recordedAt, input.topK, earliest, latest, ctx.tenantId,
        ],
      )
      return res.rows.map((row, index) => ({
        memcell: mapMemCellRow(row),
        score: row.score,
        rank: index + 1,
      }))
    })
  }

  /**
   * Search a bounded pgvector candidate set of active, non-tombstoned MemCells.
   * @param ctx - Authenticated tenant context.
   * @param input - MemCell dense search query.
   * @returns Exact cosine reranking within `input.embeddingSpaceId`. A scoped search may return fewer than `topK`.
   */
  async searchMemCellsDense(
    ctx: TenantContext,
    input: {
      readonly embeddingSpaceId: string
      readonly queryVector: readonly number[]
      readonly scopeIds: readonly string[]
      readonly sessionId?: string
      readonly recordedAt?: Date | string
      readonly earliestEventAt?: Date | string | undefined
      readonly latestEventAt?: Date | string | undefined
      readonly topK: number
    },
  ): Promise<readonly { readonly memcell: PgMemCellRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    let norm: number
    try {
      norm = computeVectorL2Norm(input.queryVector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MemCell query vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MemCell query vector norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.queryVector)
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const earliest = input.earliestEventAt === undefined ? null : toUtcDate(input.earliestEventAt, 'earliestEventAt')
    const latest = input.latestEventAt === undefined ? null : toUtcDate(input.latestEventAt, 'latestEventAt')
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const dimensions = input.queryVector.length
      const codec = await resolveDenseSearchSpace(client, ctx.tenantId, input.embeddingSpaceId, dimensions)
      const distance = denseSearchSql(codec ?? inferDenseStorageType(dimensions), 'me', dimensions, '$1')
      const candidateLimit = await configureDenseSearch(client, this.#densePolicy, input.topK)
      const res = await client.query<MemCellDbRow & { similarity: number }>(
        `WITH nearest AS MATERIALIZED (
           SELECT me.memcell_id, me.namespace
           FROM memory.memcell_embeddings me
           WHERE me.tenant_id = $2 AND me.embedding_space_id = $3 AND me.namespace = ANY($4::text[])
             AND me.dimensions = $5 AND ${distance.predicate}
             AND EXISTS (
               SELECT 1 FROM memory.memcells mc
               WHERE mc.tenant_id = me.tenant_id AND mc.memcell_id = me.memcell_id AND mc.namespace = me.namespace
                 AND mc.retention_status = 'active'
                 AND ($6::text IS NULL OR mc.session_id = $6)
                 AND ($7::timestamptz IS NULL OR mc.created_at <= $7)
                 AND ($9::timestamptz IS NULL OR COALESCE(mc.time_start, mc.created_at) >= $9)
                 AND ($10::timestamptz IS NULL OR COALESCE(mc.time_end, mc.time_start, mc.created_at) <= $10)
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.v3_tombstones vt
                   WHERE vt.tenant_id = $2 AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.tombstones t
                   WHERE t.tenant_id = $2 AND (
                     (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
                     OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
                   )
                 )
               OFFSET 0
             )
           ORDER BY ${distance.coarseDistance} ASC LIMIT $11
         )
         SELECT mc.*, (1.0 - (${distance.exactDistance}))::double precision AS similarity FROM nearest
         JOIN memory.memcell_embeddings me
           ON me.tenant_id = $2 AND me.embedding_space_id = $3 AND me.memcell_id = nearest.memcell_id AND me.namespace = nearest.namespace
         JOIN memory.memcells mc ON mc.tenant_id = $2 AND mc.namespace = nearest.namespace AND mc.memcell_id = nearest.memcell_id
         ORDER BY similarity DESC, mc.memcell_id ASC
         LIMIT $8`,
        [
          lit,
          ctx.tenantId,
          input.embeddingSpaceId,
          sortedScopes,
          dimensions,
          input.sessionId ?? null,
          recordedAt,
          input.topK,
          earliest,
          latest,
          candidateLimit,
        ],
      )
      return res.rows.map((r, idx) => ({
        memcell: mapMemCellRow(r),
        score: r.similarity,
        rank: idx + 1,
      }))
    })
  }

  /**
   * Fetch active, non-tombstoned MemCells by explicit IDs within authorized scopes.
   * @param ctx - Authenticated tenant context.
   * @param scopeIds - Authorized scopes.
   * @param memcellIds - Requested MemCell IDs.
   * @param recordedAt - Optional recorded-time cutoff.
   * @returns Matching live MemCells in requested order.
   */
  async getMemCellsByIds(
    ctx: TenantContext,
    scopeIds: readonly string[],
    memcellIds: readonly string[],
    recordedAt?: Date | string,
  ): Promise<readonly PgMemCellRow[]> {
    if (scopeIds.length === 0 || memcellIds.length === 0) return []
    const cutoff = recordedAt === undefined ? null : toUtcDate(recordedAt, 'recordedAt')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<MemCellDbRow>(
        `SELECT mc.*, me.embedding_vector_text, me.embedding_vector_space_id
         FROM memory.memcells mc
         LEFT JOIN LATERAL (
           SELECT
             COALESCE(e.vector_1024::text, e.halfvec_2048::text, e.vector_raw::text) AS embedding_vector_text,
             e.embedding_space_id AS embedding_vector_space_id
           FROM memory.memcell_embeddings e
           WHERE e.tenant_id = mc.tenant_id
             AND e.memcell_id = mc.memcell_id
             AND (mc.embedding_space_id = '' OR e.embedding_space_id = mc.embedding_space_id)
           ORDER BY (e.embedding_space_id = mc.embedding_space_id) DESC, e.created_at DESC
           LIMIT 1
         ) me ON true
         WHERE mc.tenant_id = $1
           AND mc.namespace = ANY($2::text[])
           AND mc.memcell_id = ANY($3::text[])
           AND mc.retention_status = 'active'
           AND ($4::timestamptz IS NULL OR mc.created_at <= $4)
           AND NOT EXISTS (
             SELECT 1 FROM memory.v3_tombstones vt
             WHERE vt.tenant_id = $1 AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
                 OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
               )
           )`,
        [ctx.tenantId, [...sortUniqueIds(scopeIds)], [...memcellIds], cutoff],
      )
      const byId = new Map(res.rows.map(r => [r.memcell_id, mapMemCellRow(r)]))
      const out: PgMemCellRow[] = []
      for (const id of memcellIds) {
        const found = byId.get(id)
        if (found !== undefined) out.push(found)
      }
      return out
    })
  }

  /**
   * Seek MemCell identities intersecting the source within one bounded Retain window.
   * @param ctx - authenticated tenant and allowed scopes.
   * @param namespace - source scope.
   * @param sessionId - source session.
   * @param windowStart - first sequence of the completed Retain window.
   * @param sequence - source sequence within the window.
   * @param limit - maximum number of matching identities.
   * @returns identifiers for separately authorized hydration.
   */
  async getRetainSourceMemCellIds(
    ctx: TenantContext, namespace: string, sessionId: string, windowStart: number, sequence: number, limit: number,
  ): Promise<readonly string[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const rows = await client.query<{ memcell_id: string }>(
        `SELECT memcell_id FROM memory.memcells
         WHERE tenant_id = $1 AND namespace = $2 AND session_id = $3 AND retention_status = 'active'
           AND seq_start >= $4 AND seq_start <= $5 AND seq_end >= $5
         ORDER BY seq_start DESC, seq_end DESC, memcell_id ASC LIMIT $6`,
        [ctx.tenantId, namespace, sessionId, windowStart, sequence, limit],
      )
      return rows.rows.map(row => row.memcell_id)
    })
  }

  /**
   * Upsert one evolving Mental Model keyed by `(tenant_id, namespace, model_key)`, monotonically
   * incrementing `version` on updates and refreshing ParadeDB BM25 + optional pgvector embedding.
   * @param ctx - Authenticated tenant context.
   * @param input - Mental Model payload.
   * @returns Persisted Mental Model row.
   */
  async upsertMentalModel(ctx: TenantContext, input: PgUpsertMentalModelInput): Promise<PgMentalModelRow> {
    return this.#conn.withTenantTransaction(ctx, client => this.#writeMentalModelWithClient(client, ctx, input))
  }

  /**
   * Publish all scene records in one scope transaction or roll back on any stale revision.
   * @param ctx - authorized tenant and scene namespace.
   * @param inputs - ordered scene records and their expected revisions.
   * @returns committed rows in input order.
   */
  async commitSceneModels(ctx: TenantContext, inputs: readonly PgUpsertMentalModelInput[]): Promise<readonly PgMentalModelRow[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const rows: PgMentalModelRow[] = []
      for (const input of inputs) rows.push(await this.#writeMentalModelWithClient(client, ctx, input))
      return rows
    })
  }

  async #writeMentalModelWithClient(
    client: PoolClient, ctx: TenantContext, input: PgUpsertMentalModelInput,
  ): Promise<PgMentalModelRow> {
    const updatedAt = toUtcDate(input.updatedAt, 'updatedAt')
    const searchText = `${input.title}\n${input.content}`
    const codeText = extractCodeTokens(searchText)

    const reflection = input.expectedReflection
    const expectedEpoch = reflection?.scope_epoch ?? input.expectedScopeEpoch
    const [scope] = await lockScopeStates(client, ctx.tenantId, [input.namespace], reflection === undefined ? 'share' : 'update')
    const expectedAclVersion = reflection?.scope_acl_version ?? input.expectedAclVersion
    if (expectedAclVersion !== undefined && scope?.aclVersion !== expectedAclVersion) {
      throw new DeletionEpochConflictError('Mental model scope authorization changed before commit', { scopeId: input.namespace })
    }
    if (expectedEpoch !== undefined) {
      if (scope?.deletionEpoch !== expectedEpoch) {
        throw new DeletionEpochConflictError('Mental model scope changed before commit', { scopeId: input.namespace })
      }
      const tombstone = await client.query(
        `SELECT 1 FROM memory.tombstones
         WHERE tenant_id = $1 AND ((target_type = 'observation' AND target_id = ANY($2::text[]))
           OR (target_type = 'fact' AND target_id = ANY($3::text[])))
         UNION ALL
         SELECT 1 FROM memory.v3_tombstones
         WHERE tenant_id = $1 AND ((target_type = 'memcell' AND target_id = ANY($4::text[]))
           OR (target_type = 'mental_model' AND target_id = $5))
         LIMIT 1`,
        [ctx.tenantId, input.sourceObservationIds, input.sourceFactIds, input.sourceMemcellIds, input.modelId],
      )
      if (tombstone.rows.length > 0) {
        throw new DeletionEpochConflictError('Mental model sources were revoked before commit', { scopeId: input.namespace })
      }
    }
    const existing = await client.query<{
      model_id: string
      version: number
      dirty: boolean
      retention_status: RetentionStatus
      content_hash: string
    }>(
      `SELECT model_id, version, dirty, retention_status, content_hash FROM memory.mental_models
       WHERE tenant_id = $1 AND namespace = $2 AND model_key = $3`,
      [ctx.tenantId, input.namespace, input.modelKey],
    )
    if (reflection !== undefined) {
      const current = existing.rows[0]?.retention_status === 'active' ? existing.rows[0] : undefined
      const expected = reflection.previous_model
      if (expected === null ? current !== undefined : (
        current?.model_id !== expected.model_id || current.version !== expected.version || current.dirty !== expected.dirty
      )) throw new ConflictError('Mental model target changed during reflection', { modelKey: input.modelKey })

      if (expected === null && input.modelKey.startsWith('topic:scene:')) {
        const duplicate = await client.query(
          'SELECT 1 FROM memory.mental_models WHERE tenant_id = $1 AND model_id = $2 AND namespace = $3',
          [ctx.tenantId, input.modelId, input.namespace],
        )
        if (duplicate.rows.length > 0) {
          throw new ConflictError('Scene membership was assigned during reflection', { modelKey: input.modelKey })
        }
      }

      if (reflection.source_models.length > 0) {
        const changedModels = await client.query(
          `SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS expected(model_id text, version integer, dirty boolean)
           WHERE NOT EXISTS (
             SELECT 1 FROM memory.mental_models mm
             WHERE mm.tenant_id = $1 AND mm.namespace = $2 AND mm.retention_status = 'active'
               AND mm.model_id = expected.model_id AND mm.version = expected.version AND mm.dirty = expected.dirty
           ) LIMIT 1`,
          [ctx.tenantId, input.namespace, JSON.stringify(reflection.source_models)],
        )
        if (changedModels.rows.length > 0) {
          throw new ConflictError('Mental model dependencies changed during reflection', { modelKey: input.modelKey })
        }
      }
      if (reflection.source_facts.length > 0) {
        const changedFacts = await client.query(
          `SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS expected(fact_id text, revision integer)
           WHERE NOT EXISTS (
             SELECT 1 FROM memory.fact_versions fv
             WHERE fv.tenant_id = $1 AND fv.namespace = $2 AND fv.retention_status = 'active'
               AND fv.fact_id = expected.fact_id AND fv.revision = expected.revision
               AND fv.recorded_to IS NULL AND fv.valid_to IS NULL AND fv.is_latest IS DISTINCT FROM false
               AND fv.epistemic_status NOT IN ('superseded', 'invalidated')
           ) LIMIT 1`,
          [ctx.tenantId, input.namespace, JSON.stringify(reflection.source_facts)],
        )
        if (changedFacts.rows.length > 0) {
          throw new ConflictError('Mental model fact revisions changed during reflection', { modelKey: input.modelKey })
        }
      }
    }
    const resolvedId = existing.rows[0]?.retention_status === 'active' ? existing.rows[0].model_id : input.modelId
    const nextVersion = existing.rows[0] !== undefined
      ? Math.max(existing.rows[0].version + 1, input.version)
      : Math.max(1, input.version)

    const centroidVector =
      input.centroidVector !== undefined && input.centroidVector !== null && input.centroidVector.length > 0
        ? [...input.centroidVector]
        : null
    const clusterCount = Math.max(1, Math.floor(input.clusterCount ?? 1))

    const res = await client.query<MentalModelDbRow>(
      `INSERT INTO memory.mental_models (
         doc_id, tenant_id, model_id, namespace, model_key, model_kind, title, content,
         search_text, search_text_code, source_fact_ids, source_memcell_ids, source_observation_ids,
         version, dirty, content_hash, retention_status, embedding_space_id,
         centroid_vector, cluster_count, updated_at, scene_projection
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8,
         $9, $10, $11::text[], $12::text[], $13::text[],
         $14, $15, $16, 'active', $17,
         $18::double precision[], $19, $20, $21::jsonb
       )
       ON CONFLICT (tenant_id, namespace, model_key)
       DO UPDATE SET
         doc_id = EXCLUDED.doc_id,
         model_id = EXCLUDED.model_id,
         model_kind = EXCLUDED.model_kind,
         title = EXCLUDED.title,
         content = EXCLUDED.content,
         search_text = EXCLUDED.search_text,
         search_text_code = EXCLUDED.search_text_code,
         source_fact_ids = EXCLUDED.source_fact_ids,
         source_memcell_ids = EXCLUDED.source_memcell_ids,
         source_observation_ids = EXCLUDED.source_observation_ids,
         version = EXCLUDED.version,
         dirty = EXCLUDED.dirty,
         content_hash = EXCLUDED.content_hash,
         retention_status = 'active',
         embedding_space_id = EXCLUDED.embedding_space_id,
         centroid_vector = COALESCE(EXCLUDED.centroid_vector, memory.mental_models.centroid_vector),
         cluster_count = EXCLUDED.cluster_count,
         scene_projection = EXCLUDED.scene_projection,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [
        makeDocId(ctx.tenantId, 'mm', resolvedId),
        ctx.tenantId,
        resolvedId,
        input.namespace,
        input.modelKey,
        input.modelKind,
        input.title,
        input.content,
        searchText,
        codeText,
        [...input.sourceFactIds],
        [...input.sourceMemcellIds],
        [...input.sourceObservationIds],
        nextVersion,
        input.dirty,
        input.contentHash,
        input.embeddingSpaceId,
        centroidVector,
        clusterCount,
        updatedAt,
        input.sceneProjection === undefined ? null : JSON.stringify(input.sceneProjection),
      ],
    )
    const persisted = res.rows[0]
    if (persisted === undefined) {
      throw new ValidationError('MentalModel upsert returned no row', { modelKey: input.modelKey })
    }
    const previous = existing.rows[0]
    if (input.sceneProjection !== undefined && 'kind' in input.sceneProjection && input.sceneProjection.kind === 'selection'
      && previous !== undefined && previous.content_hash !== input.contentHash) {
      await client.query(
        'DELETE FROM memory.mental_model_embeddings WHERE tenant_id = $1 AND namespace = $2 AND model_id = $3',
        [ctx.tenantId, input.namespace, previous.model_id],
      )
    }
    if (input.embeddingVector !== undefined && input.embeddingSpaceId.length > 0) {
      await this.#upsertMentalModelEmbeddingWithClient(client, ctx.tenantId, {
        namespace: input.namespace,
        modelId: persisted.model_id,
        embeddingSpaceId: input.embeddingSpaceId,
        vector: input.embeddingVector,
        updatedAt,
      })
    }
    return mapMentalModelRow(persisted)
  }

  /**
   * List active, non-tombstoned Mental Models filtered by optional kind, key, or dirty flag.
   * @param ctx - Authenticated tenant context.
   * @param input - Listing filter criteria.
   * @returns Matching live Mental Model rows.
   */
  async listMentalModels(
    ctx: TenantContext,
    input: {
      readonly scopeIds: readonly string[]
      readonly modelKind?: PgMentalModelKind
      readonly modelKey?: string
      /** Literal `model_key` prefix filter (no wildcard semantics). */
      readonly modelKeyPrefix?: string
      readonly sceneKey?: string
      readonly modelIds?: readonly string[]
      readonly dirtyOnly?: boolean
      readonly recordedTimeCutoff?: Date
      readonly limit?: number
    },
  ): Promise<readonly PgMentalModelRow[]> {
    if (input.scopeIds.length === 0) return []
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]
    const limitVal = input.limit ?? 1000
    const sceneKey = input.sceneKey
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<MentalModelDbRow>(
        `SELECT mm.* FROM memory.mental_models mm
         WHERE mm.tenant_id = $1
           AND mm.namespace = ANY($2::text[])
           AND mm.retention_status = 'active'
           AND ($9::timestamptz IS NULL OR mm.updated_at <= $9)
           AND ($3::text IS NULL OR mm.model_kind = $3)
           AND ($4::text IS NULL OR mm.model_key = $4)
           AND ${sceneKey === undefined
              ? '($7::text IS NULL OR starts_with(mm.model_key, $7))'
              : '(left(mm.model_key, 77) = $7 AND mm.dirty = false)'}
           AND ($8::text[] IS NULL OR mm.model_id = ANY($8::text[]))
           AND ($5::boolean = false OR mm.dirty = true)
           AND NOT EXISTS (
             SELECT 1 FROM memory.v3_tombstones vt
             WHERE vt.tenant_id = $1
               AND (
                 (vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
                 OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids))
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
                 OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
                 OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
               )
           )
         ORDER BY mm.updated_at DESC, mm.model_key ASC
         LIMIT $6`,
        [
          ctx.tenantId,
          sortedScopes,
          input.modelKind ?? null,
          input.modelKey ?? null,
          input.dirtyOnly === true,
          limitVal,
          sceneKey ?? input.modelKeyPrefix ?? null,
          input.modelIds ?? null,
          input.recordedTimeCutoff ?? null,
        ],
      )
      return res.rows.map(mapMentalModelRow)
    })
  }

  /**
   * Execute ParadeDB BM25 lexical search over active, non-tombstoned Mental Models.
   * @param ctx - Authenticated tenant context.
   * @param input - Mental Model BM25 search query.
   * @returns Ranked Mental Model hits.
   */
  async searchMentalModelsBm25(
    ctx: TenantContext,
    input: {
      readonly query: string
      readonly scopeIds: readonly string[]
      readonly modelKind?: PgMentalModelKind
      readonly excludeModelKinds?: readonly PgMentalModelKind[]
      readonly sceneDocumentsOnly?: true
      readonly excludeSceneDocuments?: true
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly model: PgMentalModelRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    const textQuery = input.query.trim()
    const codeQuery = extractCodeTokens(textQuery)
    if (textQuery.length === 0 && codeQuery.length === 0) return []
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const excludeModelKinds = input.excludeModelKinds ?? []
      const filtered = input.sceneDocumentsOnly === true || input.excludeSceneDocuments === true || excludeModelKinds.length > 0
      const rawLimit = filtered ? input.topK : Math.max(input.topK * this.#spec.bm25OverfetchMultiplier, this.#spec.bm25OverfetchFloor)
      const args = [textQuery, codeQuery, [...sortUniqueIds(input.scopeIds)], input.modelKind ?? null, recordedAt, rawLimit]
      const bm25Res = await client.query<{ model_id: string; bm25_score: number }>(
        filtered
          ? `SELECT model_id, bm25_score FROM memory.search_mental_model_navigation_bm25(
              $1, $2, $3::text[], $4, $5, $6, $7::text[], $8, $9) ORDER BY bm25_score DESC, model_id ASC`
          : 'SELECT model_id, bm25_score FROM memory.search_mental_models_bm25($1, $2, $3::text[], $4, $5, $6)',
        filtered ? [...args, excludeModelKinds, input.sceneDocumentsOnly === true, input.excludeSceneDocuments === true] : args,
      )
      if (bm25Res.rows.length === 0) return []
      const ids = bm25Res.rows.map(r => r.model_id)
      const scoreById = new Map(bm25Res.rows.map(r => [r.model_id, r.bm25_score]))
      const rowsRes = await client.query<MentalModelDbRow>(
        `SELECT * FROM memory.mental_models
         WHERE tenant_id = $1 AND model_id = ANY($2::text[]) AND retention_status = 'active'`,
        [ctx.tenantId, ids],
      )
      const byId = new Map(rowsRes.rows.map(r => [r.model_id, mapMentalModelRow(r)]))
      const out: { readonly model: PgMentalModelRow; readonly score: number; readonly rank: number }[] = []
      for (const id of ids) {
        if (out.length >= input.topK) break
        const model = byId.get(id)
        const score = scoreById.get(id) ?? 0
        if (model === undefined || score <= 0) continue
        out.push({ model, score, rank: out.length + 1 })
      }
      return out
    })
  }

  /**
   * Search a bounded pgvector candidate set of active, non-tombstoned Mental Models.
   * @param ctx - Authenticated tenant context.
   * @param input - Mental Model dense search query.
   * @returns Exact cosine reranking within `input.embeddingSpaceId`. A scoped search may return fewer than `topK`.
   */
  async searchMentalModelsDense(
    ctx: TenantContext,
    input: {
      readonly embeddingSpaceId: string
      readonly queryVector: readonly number[]
      readonly scopeIds: readonly string[]
      readonly modelKind?: PgMentalModelKind
      readonly excludeModelKinds?: readonly PgMentalModelKind[]
      readonly sceneDocumentsOnly?: true
      readonly excludeSceneDocuments?: true
      readonly recordedAt?: Date | string
      readonly topK: number
    },
  ): Promise<readonly { readonly model: PgMentalModelRow; readonly score: number; readonly rank: number }[]> {
    if (input.scopeIds.length === 0 || input.topK <= 0) return []
    let norm: number
    try {
      norm = computeVectorL2Norm(input.queryVector)
    } catch (error) {
      throw new EmbeddingSpaceError('Invalid MentalModel query vector', {
        embeddingSpaceId: input.embeddingSpaceId,
        cause: error instanceof Error ? error.message : String(error),
      })
    }
    if (norm < this.#spec.minVectorL2Norm) {
      throw new EmbeddingSpaceError('MentalModel query vector norm is below minimum threshold', {
        embeddingSpaceId: input.embeddingSpaceId,
        norm,
      })
    }
    const lit = formatPgVectorLiteral(input.queryVector)
    const recordedAt = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const dimensions = input.queryVector.length
      const codec = await resolveDenseSearchSpace(client, ctx.tenantId, input.embeddingSpaceId, dimensions)
      const distance = denseSearchSql(codec ?? inferDenseStorageType(dimensions), 'mme', dimensions, '$1')
      const candidateLimit = await configureDenseSearch(client, this.#densePolicy, input.topK)
      const res = await client.query<MentalModelDbRow & { similarity: number }>(
        `WITH nearest AS MATERIALIZED (
           SELECT mme.model_id, mme.namespace
           FROM memory.mental_model_embeddings mme
           WHERE mme.tenant_id = $2 AND mme.embedding_space_id = $3 AND mme.namespace = ANY($4::text[])
             AND mme.dimensions = $5 AND ${distance.predicate}
             AND EXISTS (
               SELECT 1 FROM memory.mental_models mm
               WHERE mm.tenant_id = mme.tenant_id AND mm.model_id = mme.model_id AND mm.namespace = mme.namespace
                 AND mm.retention_status = 'active'
                 ${input.sceneDocumentsOnly === true ? "AND mm.model_key LIKE 'topic:scene:%' AND mm.dirty = false" : ''}
                 ${input.excludeSceneDocuments === true ? "AND mm.model_key NOT LIKE 'topic:scene:%'" : ''}
                 AND ($6::text IS NULL OR mm.model_kind = $6)
                 AND ($7::timestamptz IS NULL OR mm.updated_at <= $7)
                 AND mm.model_kind <> ALL($10::text[])
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.v3_tombstones vt
                   WHERE vt.tenant_id = $2 AND (
                     (vt.target_type = 'mental_model' AND vt.target_id = mm.model_id)
                     OR (vt.target_type = 'memcell' AND vt.target_id = ANY(mm.source_memcell_ids))
                   )
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM memory.tombstones t
                   WHERE t.tenant_id = $2 AND (
                     (t.target_type = 'observation' AND t.target_id = ANY(mm.source_observation_ids))
                     OR (t.target_type = 'fact' AND t.target_id = ANY(mm.source_fact_ids))
                     OR (t.target_type = 'scope' AND t.scope_id = mm.namespace)
                   )
                 )
               OFFSET 0
             )
           ORDER BY ${distance.coarseDistance} ASC LIMIT $9
         )
         SELECT mm.*, (1.0 - (${distance.exactDistance}))::double precision AS similarity FROM nearest
         JOIN memory.mental_model_embeddings mme
           ON mme.tenant_id = $2 AND mme.embedding_space_id = $3 AND mme.model_id = nearest.model_id AND mme.namespace = nearest.namespace
         JOIN memory.mental_models mm
           ON mm.tenant_id = $2 AND mm.namespace = nearest.namespace AND mm.model_id = nearest.model_id
         ORDER BY similarity DESC, mm.model_id ASC
         LIMIT $8`,
        [
          lit,
          ctx.tenantId,
          input.embeddingSpaceId,
          sortedScopes,
          dimensions,
          input.modelKind ?? null,
          recordedAt,
          input.topK,
          candidateLimit,
          input.excludeModelKinds ?? [],
        ],
      )
      return res.rows.map((r, idx) => ({
        model: mapMentalModelRow(r),
        score: r.similarity,
        rank: idx + 1,
      }))
    })
  }

  /**
   * Mark active Mental Models citing any of the specified fact, MemCell, or observation IDs as `dirty = true`.
   * @param ctx - Authenticated tenant context.
   * @param input - Changed source IDs.
   * @returns Count of Mental Models newly marked dirty.
   */
  async markMentalModelsDirtyForSources(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly factIds?: readonly string[]
      readonly memcellIds?: readonly string[]
      readonly observationIds?: readonly string[]
      readonly expectedScopeEpoch?: number
      readonly expectedAclVersion?: number
    },
  ): Promise<number> {
    const facts = [...(input.factIds ?? [])]
    const memcells = [...(input.memcellIds ?? [])]
    const observations = [...(input.observationIds ?? [])]
    if (facts.length === 0 && memcells.length === 0 && observations.length === 0) return 0

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const [scope] = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
      if ((input.expectedScopeEpoch !== undefined && scope?.deletionEpoch !== input.expectedScopeEpoch)
        || (input.expectedAclVersion !== undefined && scope?.aclVersion !== input.expectedAclVersion)) {
        throw new DeletionEpochConflictError('Mental model scope changed before derived commit', { scopeId: input.namespace })
      }
      const res = await client.query(
        `UPDATE memory.mental_models
         SET dirty = true
         WHERE tenant_id = $1
           AND namespace = $2
           AND retention_status = 'active'
           AND dirty = false
           AND (
             (cardinality($3::text[]) > 0 AND source_fact_ids && $3::text[])
             OR (cardinality($4::text[]) > 0 AND source_memcell_ids && $4::text[])
             OR (cardinality($5::text[]) > 0 AND source_observation_ids && $5::text[])
           )`,
        [ctx.tenantId, input.namespace, facts, memcells, observations],
      )
      return res.rowCount ?? 0
    })
  }

  /**
   * Close `valid_to` and `recorded_to` and mark `epistemic_status = 'superseded'` on active
   * conflicting entity graph edges (Graphiti Edge Invalidation).
   * @param ctx - Authenticated tenant context.
   * @param input - Source entity, optional relation filter, and invalidation timestamps.
   * @returns Count of active graph edges invalidated.
   */
  async invalidateGraphEdges(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly sourceId: string
      readonly relation?: string
      readonly validTo: Date | string
      readonly nowIso: Date | string
      readonly replacementEdgeId?: string
    },
  ): Promise<number> {
    const validTo = toUtcDate(input.validTo, 'validTo')
    toUtcDate(input.nowIso, 'nowIso')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query(
        `UPDATE memory.relation_edges
         SET valid_to = GREATEST($5::timestamptz, valid_from + interval '1 millisecond'),
             epistemic_status = 'superseded'
         WHERE tenant_id = $1
           AND namespace = $2
           AND source_id = $3
           AND ($4::text IS NULL OR relation_type = $4)
           AND valid_to IS NULL
           AND retention_status = 'active'
           AND epistemic_status NOT IN ('superseded', 'invalidated')
           AND NOT EXISTS (
             SELECT 1 FROM memory.relation_edges replacement
             WHERE replacement.tenant_id = $1 AND replacement.namespace = $2 AND replacement.edge_id = $6
           )`,
        [ctx.tenantId, input.namespace, input.sourceId, input.relation ?? null, validTo, input.replacementEdgeId ?? null],
      )
      return res.rowCount ?? 0
    })
  }

  /**
   * List live MemCells by newest recorded arrival within authorized scopes.
   * @param ctx - authenticated tenant context.
   * @param input - authorized scopes, result limit, and recorded-time cutoff.
   * @returns live matching MemCells without hydrated embeddings.
   */
  async listRecentMemCells(
    ctx: TenantContext,
    input: {
      readonly scopeIds: readonly string[]
      readonly limit: number
      readonly recordedAt: Date | string
      readonly offset?: number | undefined
    },
  ): Promise<readonly PgMemCellRow[]> {
    if (input.scopeIds.length === 0 || input.limit <= 0) return []
    const cutoff = toUtcDate(input.recordedAt, 'recordedAt')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const result = await client.query<MemCellDbRow>(
        `SELECT mc.*
         FROM memory.memcells mc
         WHERE mc.tenant_id = $1
           AND mc.namespace = ANY($2::text[])
           AND mc.retention_status = 'active'
           AND mc.created_at <= $3
           AND NOT EXISTS (
             SELECT 1 FROM memory.v3_tombstones vt
             WHERE vt.tenant_id = $1 AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1
               AND (
                 (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
                 OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
               )
           )
         ORDER BY mc.created_at DESC, mc.memcell_id ASC
         LIMIT $4 OFFSET $5`,
        [ctx.tenantId, sortUniqueIds(input.scopeIds), cutoff, input.limit, input.offset ?? 0],
      )
      return result.rows.map(mapMemCellRow)
    })
  }

  /**
   * Query active, non-tombstoned MemCells whose temporal span overlaps `[startUtc, endUtc]`
   * within authorized scopes (v4 Phase B first-class temporal-range index).
   * @param ctx - Authenticated tenant context.
   * @param input - Authorized scopes, inclusive `[startUtc, endUtc]` bounds, and optional limit.
   * @returns Matching live MemCells ordered by effective start timestamp ascending.
   */
  async searchMemCellsByTimeRange(
    ctx: TenantContext,
    input: {
      readonly scopeIds: readonly string[]
      readonly startUtc: Date | string
      readonly endUtc: Date | string
      readonly recordedAt?: Date | string | undefined
      readonly limit?: number
    },
  ): Promise<readonly PgMemCellRow[]> {
    if (input.scopeIds.length === 0) return []
    const startDate = toUtcDate(input.startUtc, 'startUtc')
    const endDate = toUtcDate(input.endUtc, 'endUtc')
    const cutoff = input.recordedAt === undefined ? null : toUtcDate(input.recordedAt, 'recordedAt')
    if (startDate.getTime() > endDate.getTime()) return []
    const limit = Math.max(1, Math.floor(input.limit ?? 50))
    const sortedScopes = [...sortUniqueIds(input.scopeIds)]

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<MemCellDbRow>(
        `WITH selected AS MATERIALIZED (
           SELECT mc.tenant_id, mc.memcell_id, COALESCE(mc.time_start, mc.created_at) AS event_start
           FROM memory.memcells mc
           WHERE mc.tenant_id = $1
             AND mc.namespace = ANY($2::text[])
             AND mc.retention_status = 'active'
             AND ($6::timestamptz IS NULL OR mc.created_at <= $6)
             AND COALESCE(mc.time_start, mc.created_at) <= $4
             AND COALESCE(mc.time_end, mc.time_start, mc.created_at) >= $3
             AND NOT EXISTS (
               SELECT 1 FROM memory.v3_tombstones vt
               WHERE vt.tenant_id = mc.tenant_id AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
             )
             AND NOT EXISTS (
               SELECT 1 FROM memory.tombstones t
               WHERE t.tenant_id = mc.tenant_id AND t.target_type = 'scope' AND t.scope_id = mc.namespace
             )
             AND NOT EXISTS (
               SELECT 1 FROM unnest(mc.observation_ids) ref(observation_id)
               JOIN memory.tombstones t ON t.tenant_id = mc.tenant_id
                 AND t.target_type = 'observation' AND t.target_id = ref.observation_id
             )
           ORDER BY event_start ASC, mc.memcell_id ASC
           LIMIT $5
         )
         SELECT mc.*, me.embedding_vector_text, me.embedding_vector_space_id
         FROM selected s
         JOIN memory.memcells mc ON mc.tenant_id = s.tenant_id AND mc.memcell_id = s.memcell_id
         LEFT JOIN LATERAL (
           SELECT
             COALESCE(e.vector_1024::text, e.halfvec_2048::text, e.vector_raw::text) AS embedding_vector_text,
             e.embedding_space_id AS embedding_vector_space_id
           FROM memory.memcell_embeddings e
           WHERE e.tenant_id = mc.tenant_id
             AND e.memcell_id = mc.memcell_id
             AND (mc.embedding_space_id = '' OR e.embedding_space_id = mc.embedding_space_id)
           ORDER BY (e.embedding_space_id = mc.embedding_space_id) DESC, e.created_at DESC
           LIMIT 1
         ) me ON true
         ORDER BY s.event_start ASC, mc.memcell_id ASC`,
        [ctx.tenantId, sortedScopes, startDate, endDate, limit, cutoff],
      )
      return res.rows.map(mapMemCellRow)
    })
  }

  /**
   * Fetch up to `radius` immediately preceding and `radius` immediately following active,
   * non-tombstoned MemCells within the exact same `(tenant_id, namespace, session_id)` (v4 Phase D).
   * @param ctx - Authenticated tenant context.
   * @param input - Anchor sequence range, session scope, radius, and optional limit.
   * @returns Adjacent live MemCells ordered by `seq_start ASC, seq_end ASC`.
   */
  async getAdjacentMemCells(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly sessionId: string
      readonly anchorSeqStart: number
      readonly anchorSeqEnd: number
      readonly anchorFragmentIndex?: number
      readonly radius: number
      readonly limit?: number
    },
  ): Promise<readonly PgMemCellRow[]> {
    const radius = Math.max(1, Math.floor(input.radius))
    const limit = Math.max(1, Math.floor(input.limit ?? radius * 2))

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const liveGuard = `
        mc.tenant_id = $1
        AND mc.namespace = $2
        AND mc.session_id = $3
        AND mc.retention_status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM memory.v3_tombstones vt
          WHERE vt.tenant_id = $1 AND vt.target_type = 'memcell' AND vt.target_id = mc.memcell_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM memory.tombstones t
          WHERE t.tenant_id = $1
            AND (
              (t.target_type = 'observation' AND t.target_id = ANY(mc.observation_ids))
              OR (t.target_type = 'scope' AND t.scope_id = mc.namespace)
            )
        )`
      const embJoin = `
        LEFT JOIN LATERAL (
          SELECT
            COALESCE(e.vector_1024::text, e.halfvec_2048::text, e.vector_raw::text) AS embedding_vector_text,
            e.embedding_space_id AS embedding_vector_space_id
          FROM memory.memcell_embeddings e
          WHERE e.tenant_id = mc.tenant_id
            AND e.memcell_id = mc.memcell_id
            AND (mc.embedding_space_id = '' OR e.embedding_space_id = mc.embedding_space_id)
          ORDER BY (e.embedding_space_id = mc.embedding_space_id) DESC, e.created_at DESC
          LIMIT 1
        ) me ON true`
      const parameters = [
        ctx.tenantId, input.namespace, input.sessionId,
        input.anchorSeqStart, input.anchorSeqEnd, input.anchorFragmentIndex ?? null, radius,
      ]
      const beforeRes = await client.query<MemCellDbRow>(
        `SELECT mc.*, me.embedding_vector_text, me.embedding_vector_space_id
         FROM memory.memcells mc
         ${embJoin}
         WHERE ${liveGuard}
           AND (mc.seq_end < $4 OR (mc.seq_start = $4 AND mc.seq_end = $5 AND mc.fragment_index < $6::int))
         ORDER BY mc.seq_start DESC, mc.seq_end DESC, mc.fragment_index DESC NULLS LAST, mc.memcell_id DESC
         LIMIT $7`,
        parameters,
      )
      const afterRes = await client.query<MemCellDbRow>(
        `SELECT mc.*, me.embedding_vector_text, me.embedding_vector_space_id
         FROM memory.memcells mc
         ${embJoin}
         WHERE ${liveGuard}
           AND (mc.seq_start > $5 OR (mc.seq_start = $4 AND mc.seq_end = $5 AND mc.fragment_index > $6::int))
         ORDER BY mc.seq_start ASC, mc.seq_end ASC, mc.fragment_index ASC NULLS FIRST, mc.memcell_id ASC
         LIMIT $7`,
        parameters,
      )
      const beforeRows = beforeRes.rows.map(mapMemCellRow).reverse()
      const afterRows = afterRes.rows.map(mapMemCellRow)
      return [...beforeRows, ...afterRows].slice(0, limit)
    })
  }

  /**
   * Idempotently append `supersededFactId` onto `memory.memcells.superseded_fact_ids` for active
   * MemCells in `(tenant_id, namespace)` (v4 Phase A Superseded-MemCell Pollution Shield).
   * @param ctx - Authenticated tenant context.
   * @param input - Target namespace, MemCell IDs, and superseded fact ID.
   * @returns Count of MemCells modified.
   */
  async markMemCellsSupersededByFact(
    ctx: TenantContext,
    input: {
      readonly namespace: string
      readonly memcellIds: readonly string[]
      readonly supersededFactId: string
      readonly expectedScopeEpoch?: number
      readonly expectedAclVersion?: number
    },
  ): Promise<number> {
    const factId = input.supersededFactId.trim()
    const uniqueIds = [...new Set(input.memcellIds.filter(id => id.length > 0))]
    if (uniqueIds.length === 0 || factId.length === 0) return 0

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      if (input.expectedScopeEpoch !== undefined || input.expectedAclVersion !== undefined) {
        const [scope] = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
        if ((input.expectedScopeEpoch !== undefined && scope?.deletionEpoch !== input.expectedScopeEpoch)
          || (input.expectedAclVersion !== undefined && scope?.aclVersion !== input.expectedAclVersion)) {
          throw new DeletionEpochConflictError('Passage scope changed before derived commit', { scopeId: input.namespace })
        }
      }
      const res = await client.query(
        `UPDATE memory.memcells
         SET superseded_fact_ids = array_append(superseded_fact_ids, $4)
         WHERE tenant_id = $1
           AND namespace = $2
           AND memcell_id = ANY($3::text[])
           AND retention_status = 'active'
           AND NOT ($4 = ANY(superseded_fact_ids))`,
        [ctx.tenantId, input.namespace, uniqueIds, factId],
      )
      return res.rowCount ?? 0
    })
  }
}
