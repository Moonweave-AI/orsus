/** Scope control row repository (`memory.scope_state` and `memory.namespace_log_counters`). */

import type { PoolClient } from 'pg'
import {
  lockScopeStates,
  mapScopeStateRow,
  parsePgInt,
  PgConnectionManager,
} from '../connection.ts'
import { NotFoundError, ValidationError } from '../errors.ts'
import type { NamespaceKind, ScopeStateRecord, TenantContext } from '../types.ts'

/** Input for creating or ensuring a pre-created `scope_state` control row (Section 19.5). */
export interface EnsureScopeInput {
  readonly scopeId: string
  readonly namespaceKind: NamespaceKind
  readonly ingestionEnabled?: boolean
}

/**
 * Manage pre-created `scope_state` control rows and per-namespace change-log counters.
 */
export class ScopeRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create a scope repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Pre-create a `scope_state` control row and its paired `namespace_log_counters` row
   * idempotently so subsequent transactions always lock an existing control row (Section 19.5).
   * @param ctx - Authenticated tenant context.
   * @param input - Scope identity and namespace kind.
   * @returns Current scope state record.
   */
  async ensureScope(ctx: TenantContext, input: EnsureScopeInput): Promise<ScopeStateRecord> {
    if (input.scopeId.trim() === '' || input.scopeId.includes(',')) {
      throw new ValidationError('scopeId must be non-empty and must not contain commas', {
        scopeId: input.scopeId,
      })
    }
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await client.query(
        `INSERT INTO memory.scope_state (tenant_id, scope_id, namespace_kind, ingestion_enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, scope_id) DO NOTHING`,
        [ctx.tenantId, input.scopeId, input.namespaceKind, input.ingestionEnabled ?? true],
      )
      await client.query(
        `INSERT INTO memory.namespace_log_counters (tenant_id, scope_id, next_position)
         VALUES ($1, $2, 0)
         ON CONFLICT (tenant_id, scope_id) DO NOTHING`,
        [ctx.tenantId, input.scopeId],
      )
      const locked = await lockScopeStates(client, ctx.tenantId, [input.scopeId], 'share')
      const scope = locked[0]
      if (scope === undefined) {
        throw new NotFoundError('Scope control row missing immediately after upsert', {
          scopeId: input.scopeId,
        })
      }
      return scope
    })
  }

  /**
   * Fetch a scope state record without mutating it.
   * @param ctx - Authenticated tenant context.
   * @param scopeId - Scope identifier.
   * @returns Scope state record or null if not found.
   */
  async getScope(ctx: TenantContext, scopeId: string): Promise<ScopeStateRecord | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        scope_id: string
        namespace_kind: NamespaceKind
        deletion_epoch: string
        acl_version: string
        read_barrier_until: Date | null
        ingestion_enabled: boolean
        next_log_position: string
        created_at: Date
        updated_at: Date
      }>(
        `SELECT s.tenant_id, s.scope_id, s.namespace_kind, s.deletion_epoch, s.acl_version,
                s.read_barrier_until, s.ingestion_enabled,
                COALESCE(c.next_position, 0) AS next_log_position,
                s.created_at, s.updated_at
         FROM memory.scope_state s
         LEFT JOIN memory.namespace_log_counters c
           ON c.tenant_id = s.tenant_id AND c.scope_id = s.scope_id
         WHERE s.tenant_id = $1 AND s.scope_id = $2`,
        [ctx.tenantId, scopeId],
      )
      const row = res.rows[0]
      return row !== undefined ? mapScopeStateRow(row) : null
    })
  }

  /**
   * Atomically increment a scope's `acl_version` under an exclusive `FOR UPDATE` scope lock.
   * @param ctx - Authenticated tenant context.
   * @param scopeId - Scope identifier.
   * @returns Updated scope state record.
   */
  async bumpAclVersion(ctx: TenantContext, scopeId: string): Promise<ScopeStateRecord> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await lockScopeStates(client, ctx.tenantId, [scopeId], 'update')
      await client.query(
        `UPDATE memory.scope_state
         SET acl_version = acl_version + 1, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND scope_id = $2`,
        [ctx.tenantId, scopeId],
      )
      const [updated] = await lockScopeStates(client, ctx.tenantId, [scopeId], 'share')
      if (updated === undefined) {
        throw new NotFoundError('Scope missing during ACL bump', { scopeId })
      }
      return updated
    })
  }

  /**
   * Explicitly set or clear a scope's `read_barrier_until` timestamp under exclusive scope lock.
   * @param ctx - Authenticated tenant context.
   * @param scopeId - Scope identifier.
   * @param barrierUntil - Future barrier timestamp, or `null` to lift the barrier.
   * @returns Updated scope state record.
   */
  async setReadBarrier(
    ctx: TenantContext,
    scopeId: string,
    barrierUntil: Date | null,
  ): Promise<ScopeStateRecord> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await lockScopeStates(client, ctx.tenantId, [scopeId], 'update')
      await client.query(
        `UPDATE memory.scope_state
         SET read_barrier_until = $3, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND scope_id = $2`,
        [ctx.tenantId, scopeId, barrierUntil],
      )
      const [updated] = await lockScopeStates(client, ctx.tenantId, [scopeId], 'share')
      if (updated === undefined) {
        throw new NotFoundError('Scope missing during read barrier update', { scopeId })
      }
      return updated
    })
  }

  /**
   * Read the current PostgreSQL server `clock_timestamp()` to align tests and lease checks.
   * @param client - Active database client.
   * @returns Server wall-clock timestamp.
   */
  async readClockTimestamp(client: PoolClient): Promise<Date> {
    const res = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')
    const row = res.rows[0]
    if (row === undefined) {
      throw new NotFoundError('Failed to read PostgreSQL clock_timestamp()')
    }
    return row.now
  }

  /**
   * Read current `deletion_epoch` values for a list of scopes in one consistent query.
   * @param ctx - Authenticated tenant context.
   * @param scopeIds - Scope identifiers to inspect.
   * @returns Map from `scopeId` to numeric `deletionEpoch`.
   */
  async getScopeEpochs(
    ctx: TenantContext,
    scopeIds: readonly string[],
  ): Promise<Record<string, number>> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{ scope_id: string; deletion_epoch: string }>(
        `SELECT scope_id, deletion_epoch
         FROM memory.scope_state
         WHERE tenant_id = $1 AND scope_id = ANY($2::text[])`,
        [ctx.tenantId, [...new Set(scopeIds)]],
      )
      const epochs: Record<string, number> = {}
      for (const row of res.rows) {
        epochs[row.scope_id] = parsePgInt(row.deletion_epoch)
      }
      return epochs
    })
  }
}
