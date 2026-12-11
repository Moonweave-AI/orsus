/** Namespace change-log reader, contiguous projection watermark tracker, and outbox dispatcher (Section 19.6 & 19.9). */

import { parsePgInt, PgConnectionManager } from '../connection.ts'
import { ValidationError } from '../errors.ts'
import type { ProjectionOffsetRecord, TenantContext } from '../types.ts'

/** Auditable processing outcome for one namespace change-log position (Section 19.6). */
export type ProjectionPositionOutcome = 'applied' | 'noop' | 'rejected_by_policy' | 'failed'

/** One entry from `memory.namespace_change_log`. */
export interface NamespaceChangeLogEntry {
  readonly tenantId: string
  readonly scopeId: string
  readonly position: number
  readonly eventType: string
  readonly objectType: string
  readonly objectId: string
  readonly objectRevision: number
  readonly payload: Readonly<Record<string, unknown>>
  readonly committedAt: Date
}

/** One entry from `memory.outbox`. */
export interface OutboxEventRecord {
  readonly tenantId: string
  readonly eventId: string
  readonly scopeId: string
  readonly objectType: string
  readonly objectId: string
  readonly objectRevision: number
  readonly eventType: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly namespacePosition: number | null
  readonly createdAt: Date
  readonly dispatchedAt: Date | null
}

/**
 * Compute updated contiguous completed prefix after recording an outcome for `position`.
 * Guarantees `contiguousPosition` NEVER jumps over a gap or failed position (Section 19.6):
 * e.g., if contiguous is 40, position 41 fails, and position 42 succeeds, contiguous remains 40
 * until position 41 later succeeds, at which point contiguous advances cleanly to 42.
 * @param current - Current contiguous watermark, out-of-order completed set, and failed set.
 * @param position - Change-log position (>= 1) being updated.
 * @param outcome - Processing outcome for `position`.
 * @returns Updated watermark state with sorted arrays.
 */
export function advanceContiguousWatermark(
  current: {
    readonly contiguousPosition: number
    readonly completedPositions: readonly number[]
    readonly failedPositions: readonly number[]
  },
  position: number,
  outcome: ProjectionPositionOutcome,
): {
  readonly contiguousPosition: number
  readonly completedPositions: number[]
  readonly failedPositions: number[]
} {
  if (!Number.isSafeInteger(position) || position < 1) {
    throw new ValidationError('Change-log position must be a positive integer', { position })
  }
  let contiguous = current.contiguousPosition
  const completed = new Set<number>(current.completedPositions.filter(p => p > contiguous))
  const failed = new Set<number>(current.failedPositions)

  if (outcome === 'failed') {
    completed.delete(position)
    failed.add(position)
  } else {
    failed.delete(position)
    if (position > contiguous) {
      completed.add(position)
    }
    while (completed.has(contiguous + 1)) {
      completed.delete(contiguous + 1)
      contiguous += 1
    }
  }

  return {
    contiguousPosition: contiguous,
    completedPositions: [...completed].sort((a, b) => a - b),
    failedPositions: [...failed].sort((a, b) => a - b),
  }
}

/**
 * Repository managing `namespace_change_log`, contiguous `projection_offsets`,
 * `projection_log_status`, and transactional `outbox` delivery.
 */
export class ProjectionRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create a projection repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Record the auditable outcome of projecting a specific namespace change-log position and
   * advance the contiguous completed prefix watermark without ever skipping failed/missing gaps.
   * @param ctx - Authenticated tenant context.
   * @param input - Index name, scope, position, outcome, and optional error text.
   * @returns Updated projection offset record.
   */
  async recordPositionOutcome(
    ctx: TenantContext,
    input: {
      readonly indexName: string
      readonly scopeId: string
      readonly position: number
      readonly outcome: ProjectionPositionOutcome
      readonly errorMessage?: string | null
    },
  ): Promise<ProjectionOffsetRecord> {
    if (!Number.isSafeInteger(input.position) || input.position < 1) {
      throw new ValidationError('Projection position must be >= 1', { position: input.position })
    }
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `INSERT INTO memory.projection_offsets (tenant_id, index_name, scope_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, index_name, scope_id) DO NOTHING`,
        [ctx.tenantId, input.indexName, input.scopeId],
      )

      const rowRes = await client.query<{
        contiguous_position: string
        completed_positions: readonly string[]
        failed_positions: readonly string[]
        last_error: string | null
        updated_at: Date
      }>(
        `SELECT contiguous_position, completed_positions, failed_positions, last_error, updated_at
         FROM memory.projection_offsets
         WHERE tenant_id = $1 AND index_name = $2 AND scope_id = $3
         FOR UPDATE`,
        [ctx.tenantId, input.indexName, input.scopeId],
      )
      const currentRow = rowRes.rows[0]
      if (currentRow === undefined) {
        throw new ValidationError('Projection offset control row missing after upsert')
      }

      const next = advanceContiguousWatermark(
        {
          contiguousPosition: parsePgInt(currentRow.contiguous_position),
          completedPositions: currentRow.completed_positions.map(parsePgInt),
          failedPositions: currentRow.failed_positions.map(parsePgInt),
        },
        input.position,
        input.outcome,
      )

      await client.query(
        `INSERT INTO memory.projection_log_status (
           tenant_id, index_name, scope_id, position, outcome, attempts, error_message, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, 1, $6, clock_timestamp())
         ON CONFLICT (tenant_id, index_name, scope_id, position)
         DO UPDATE SET
           outcome = EXCLUDED.outcome,
           attempts = memory.projection_log_status.attempts + 1,
           error_message = EXCLUDED.error_message,
           updated_at = clock_timestamp()`,
        [
          ctx.tenantId,
          input.indexName,
          input.scopeId,
          input.position,
          input.outcome,
          input.errorMessage ?? null,
        ],
      )

      const updatedRes = await client.query<{
        tenant_id: string
        index_name: string
        scope_id: string
        contiguous_position: string
        completed_positions: readonly string[]
        failed_positions: readonly string[]
        last_error: string | null
        updated_at: Date
      }>(
        `UPDATE memory.projection_offsets
         SET contiguous_position = $4,
             completed_positions = $5::bigint[],
             failed_positions = $6::bigint[],
             last_error = $7,
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND index_name = $2 AND scope_id = $3
         RETURNING *`,
        [
          ctx.tenantId,
          input.indexName,
          input.scopeId,
          next.contiguousPosition,
          next.completedPositions,
          next.failedPositions,
          input.outcome === 'failed' ? (input.errorMessage ?? 'projection_failed') : currentRow.last_error,
        ],
      )
      const updated = updatedRes.rows[0]
      if (updated === undefined) {
        throw new ValidationError('Failed to update projection offset')
      }
      return {
        tenantId: updated.tenant_id,
        indexName: updated.index_name,
        scopeId: updated.scope_id,
        contiguousPosition: parsePgInt(updated.contiguous_position),
        completedPositions: updated.completed_positions.map(parsePgInt),
        failedPositions: updated.failed_positions.map(parsePgInt),
        lastError: updated.last_error,
        updatedAt: updated.updated_at,
      }
    })
  }

  /**
   * Read the current projection offset record for an `(indexName, scopeId)` pair.
   * @param ctx - Authenticated tenant context.
   * @param indexName - Projection index name (e.g. `'bm25'`, `'dense'`, `'knowledge'`).
   * @param scopeId - Scope identifier.
   * @returns Projection offset record or null.
   */
  async getOffset(
    ctx: TenantContext,
    indexName: string,
    scopeId: string,
  ): Promise<ProjectionOffsetRecord | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        index_name: string
        scope_id: string
        contiguous_position: string
        completed_positions: readonly string[]
        failed_positions: readonly string[]
        last_error: string | null
        updated_at: Date
      }>(
        `SELECT * FROM memory.projection_offsets
         WHERE tenant_id = $1 AND index_name = $2 AND scope_id = $3`,
        [ctx.tenantId, indexName, scopeId],
      )
      const row = res.rows[0]
      if (row === undefined) return null
      return {
        tenantId: row.tenant_id,
        indexName: row.index_name,
        scopeId: row.scope_id,
        contiguousPosition: parsePgInt(row.contiguous_position),
        completedPositions: row.completed_positions.map(parsePgInt),
        failedPositions: row.failed_positions.map(parsePgInt),
        lastError: row.last_error,
        updatedAt: row.updated_at,
      }
    })
  }

  /**
   * Read a watermark vector across multiple scopes for one projection index (Section 19.6:
   * never collapse multi-partition watermarks into a single `MAX` scalar).
   * @param ctx - Authenticated tenant context.
   * @param indexName - Projection index name.
   * @param scopeIds - Scopes to include in the watermark vector.
   * @returns Map from `scopeId` to contiguous watermark position.
   */
  async getWatermarkVector(
    ctx: TenantContext,
    indexName: string,
    scopeIds: readonly string[],
  ): Promise<Record<string, number>> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{ scope_id: string; contiguous_position: string }>(
        `SELECT scope_id, contiguous_position
         FROM memory.projection_offsets
         WHERE tenant_id = $1 AND index_name = $2 AND scope_id = ANY($3::text[])`,
        [ctx.tenantId, indexName, [...new Set(scopeIds)]],
      )
      const vector: Record<string, number> = {}
      for (const scopeId of scopeIds) {
        vector[scopeId] = 0
      }
      for (const row of res.rows) {
        vector[row.scope_id] = parsePgInt(row.contiguous_position)
      }
      return vector
    })
  }

  /**
   * Read ordered `namespace_change_log` entries strictly after `afterPosition`.
   * @param ctx - Authenticated tenant context.
   * @param scopeId - Scope identifier.
   * @param afterPosition - Exclusive starting position (0 reads from position 1).
   * @param limit - Maximum number of entries to return.
   * @returns Ordered namespace change log entries.
   */
  async readChangeLog(
    ctx: TenantContext,
    scopeId: string,
    afterPosition = 0,
    limit = 100,
  ): Promise<NamespaceChangeLogEntry[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        scope_id: string
        position: string
        event_type: string
        object_type: string
        object_id: string
        object_revision: string
        payload: Readonly<Record<string, unknown>>
        committed_at: Date
      }>(
        `SELECT * FROM memory.namespace_change_log
         WHERE tenant_id = $1 AND scope_id = $2 AND position > $3
         ORDER BY position ASC
         LIMIT $4`,
        [ctx.tenantId, scopeId, afterPosition, limit],
      )
      return res.rows.map(row => ({
        tenantId: row.tenant_id,
        scopeId: row.scope_id,
        position: parsePgInt(row.position),
        eventType: row.event_type,
        objectType: row.object_type,
        objectId: row.object_id,
        objectRevision: parsePgInt(row.object_revision),
        payload: row.payload,
        committedAt: row.committed_at,
      }))
    })
  }

  /**
   * Fetch pending undispatched outbox events for at-least-once projection delivery (Section 19.9).
   * @param ctx - Authenticated tenant context.
   * @param limit - Maximum batch size.
   * @returns Ordered undispatched outbox records.
   */
  async fetchPendingOutbox(ctx: TenantContext, limit = 100): Promise<OutboxEventRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        event_id: string
        scope_id: string
        object_type: string
        object_id: string
        object_revision: string
        event_type: string
        payload: Readonly<Record<string, unknown>>
        namespace_position: string | null
        created_at: Date
        dispatched_at: Date | null
      }>(
        `SELECT * FROM memory.outbox
         WHERE tenant_id = $1 AND dispatched_at IS NULL
         ORDER BY created_at ASC, event_id ASC
         LIMIT $2`,
        [ctx.tenantId, limit],
      )
      return res.rows.map(row => ({
        tenantId: row.tenant_id,
        eventId: row.event_id,
        scopeId: row.scope_id,
        objectType: row.object_type,
        objectId: row.object_id,
        objectRevision: parsePgInt(row.object_revision),
        eventType: row.event_type,
        payload: row.payload,
        namespacePosition: row.namespace_position !== null ? parsePgInt(row.namespace_position) : null,
        createdAt: row.created_at,
        dispatchedAt: row.dispatched_at,
      }))
    })
  }

  /**
   * Mark a batch of outbox events as dispatched.
   * @param ctx - Authenticated tenant context.
   * @param eventIds - Outbox event IDs successfully delivered.
   * @returns Count of rows marked dispatched.
   */
  async markOutboxDispatched(ctx: TenantContext, eventIds: readonly string[]): Promise<number> {
    if (eventIds.length === 0) return 0
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query(
        `UPDATE memory.outbox
         SET dispatched_at = clock_timestamp()
         WHERE tenant_id = $1 AND event_id = ANY($2::text[]) AND dispatched_at IS NULL`,
        [ctx.tenantId, [...eventIds]],
      )
      return res.rowCount ?? 0
    })
  }
}
