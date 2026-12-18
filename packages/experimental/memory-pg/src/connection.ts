/** Pure-JS PostgreSQL connection pool manager, RLS transaction binding, and deterministic lock ordering. */

import pg from 'pg'
import type { Pool as PgPool, PoolClient, QueryResult, QueryResultRow } from 'pg'
import { AuthorizationError, NotFoundError, ValidationError } from './errors.ts'
import { advisoryLockKeyInt64 } from './hashing.ts'
import type { PgConnectionConfig, ScopeStateRecord, TenantContext } from './types.ts'

const { Pool } = pg

/**
 * Parse a PostgreSQL integer or bigint text/number value into a safe JavaScript number.
 * @param value - Value returned by `pg` for an integer/bigint column.
 * @returns Parsed finite JavaScript number.
 */
export function parsePgInt(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(`PostgreSQL integer out of safe JS range: ${String(value)}`)
  }
  return parsed
}

/**
 * Parse an optional PostgreSQL integer or bigint column value.
 * @param value - Nullable value returned by `pg`.
 * @returns Parsed safe integer or null.
 */
export function parseNullablePgInt(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  return parsePgInt(value)
}

/**
 * Normalize a Date or ISO timestamp input into a valid UTC Date instance.
 * @param value - Date object or ISO-8601 timestamp string.
 * @param fieldName - Field label used in validation errors.
 * @returns Validated Date instance.
 */
export function toUtcDate(value: Date | string, fieldName: string): Date {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new ValidationError(`Invalid timestamp for ${fieldName}`, { fieldName, value: String(value) })
  }
  return date
}

/**
 * Sort unique string identifiers lexicographically (code-point order) to enforce deadlock-free lock ordering.
 * @param ids - Input identifier list.
 * @returns Deduplicated, lexicographically sorted array.
 */
export function sortUniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * PostgreSQL error fields returned by `pg` for constraint and serialization diagnostics.
 */
export interface PgDatabaseErrorLike {
  readonly code: string | undefined
  readonly constraint: string | undefined
  readonly detail: string | undefined
  readonly message: string | undefined
}

/**
 * Narrow a caught error to inspect PostgreSQL SQLSTATE fields safely.
 * @param error - Caught error value.
 * @returns Structured PostgreSQL error metadata when available, otherwise null.
 */
export function asPgDatabaseError(error: unknown): PgDatabaseErrorLike | null {
  if (typeof error !== 'object' || error === null) return null
  const rawCode: unknown = Reflect.get(error, 'code')
  const rawConstraint: unknown = Reflect.get(error, 'constraint')
  const rawDetail: unknown = Reflect.get(error, 'detail')
  const rawMessage: unknown = Reflect.get(error, 'message')
  const code = typeof rawCode === 'string' ? rawCode : undefined
  const constraint = typeof rawConstraint === 'string' ? rawConstraint : undefined
  const detail = typeof rawDetail === 'string' ? rawDetail : undefined
  const message = typeof rawMessage === 'string' ? rawMessage : undefined
  if (code === undefined && constraint === undefined) return null
  return { code, constraint, detail, message }
}

/**
 * Validate a tenant context before binding transaction-local RLS GUCs.
 * @param ctx - Caller tenant and optional scope context.
 */
export function validateTenantContext(ctx: TenantContext): void {
  if (ctx.tenantId.trim() === '') {
    throw new AuthorizationError('tenantId must be a non-empty string for RLS session binding')
  }
  if (ctx.scopeSet !== undefined) {
    if (ctx.scopeSet.length === 0) {
      throw new AuthorizationError('scopeSet cannot be empty when explicitly specified')
    }
    for (const scope of ctx.scopeSet) {
      if (scope.trim() === '' || scope.includes(',')) {
        throw new ValidationError('Invalid scope identifier in scopeSet', { scope })
      }
    }
  }
}

/**
 * Manage separate PostgreSQL pools for migrations (`memory_migrator`) and least-privilege
 * runtime operations (`memory_app`, `NOBYPASSRLS`), enforcing transaction-local RLS binding
 * and canonical lock ordering (`scope_state` -> `jobs` -> sorted advisory locks -> domain rows).
 */
export class PgConnectionManager {
  /** Connection configuration used to create pools. */
  readonly config: PgConnectionConfig
  /** Runtime pool connected as the non-owner, NOBYPASSRLS application role. */
  readonly appPool: PgPool
  /** Optional migration pool connected as the schema owner role. */
  readonly migratorPool: PgPool | null

  /**
   * Create connection pools for runtime and optional migration roles.
   * @param config - PostgreSQL connection configuration.
   */
  constructor(config: PgConnectionConfig) {
    this.config = config
    const statementTimeout = config.statementTimeoutMs ?? 30_000
    const transport = {
      connectionTimeoutMillis: statementTimeout,
      ...(config.sslMode === undefined ? {} : { ssl: config.sslMode !== 'disable' }),
    }
    this.appPool = new Pool({
      ...transport,
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.appUser,
      password: config.appPassword,
      max: config.maxPoolSize ?? 20,
      statement_timeout: statementTimeout,
      application_name: 'orsus-memory-app',
    })
    this.migratorPool = config.migratorUser !== undefined
      ? new Pool({
        ...transport,
        host: config.host,
        port: config.port,
        database: config.database,
        user: config.migratorUser,
        password: config.migratorPassword ?? '',
        max: 4,
        statement_timeout: 60_000,
        application_name: 'orsus-memory-migrator',
      })
      : null
  }

  /**
   * Execute a transaction using the non-owner `NOBYPASSRLS` application pool, setting
   * `SET LOCAL app.tenant_id` and `SET LOCAL app.scope_set` via `set_config(..., true)`
   * so pooled connections can never leak authorization across tenants or requests.
   * @param ctx - Authenticated tenant and optional scope restriction.
   * @param fn - Transactional callback receiving the bound `PoolClient`.
   * @param options - Optional isolation level configuration.
   * @returns Value returned by `fn` after COMMIT succeeds.
   */
  async withTenantTransaction<T>(
    ctx: TenantContext,
    fn: (client: PoolClient) => Promise<T>,
    options: { readonly isolationLevel?: 'READ COMMITTED' | 'SERIALIZABLE' } = {},
  ): Promise<T> {
    validateTenantContext(ctx)
    const client = await this.appPool.connect()
    try {
      const isolation = options.isolationLevel ?? 'READ COMMITTED'
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`)
      const scopeCsv = ctx.scopeSet !== undefined ? sortUniqueIds(ctx.scopeSet).join(',') : ''
      await client.query(
        'SELECT set_config(\'app.tenant_id\', $1, true), set_config(\'app.scope_set\', $2, true)',
        [ctx.tenantId, scopeCsv],
      )
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch (_rollbackError) {
        // Ignore rollback failure on an already aborted or dropped connection.
      }
      throw error
    } finally {
      client.release()
    }
  }

  /**
   * Execute a raw query against the application pool WITHOUT setting `app.tenant_id`
   * (useful for health checks and fail-closed RLS tests).
   * @param sql - Parameterized SQL statement.
   * @param params - Positional bind values.
   * @returns PostgreSQL query result.
   */
  async queryUnbound<R extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<R>> {
    return this.appPool.query<R>(sql, [...params])
  }

  /**
   * Execute a callback on the schema-owner migration pool.
   * @param fn - Migration callback receiving a `PoolClient`.
   * @returns Callback result.
   */
  async withMigratorClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (this.migratorPool === null) {
      throw new ValidationError('migratorUser must be configured to run DDL migrations')
    }
    const client = await this.migratorPool.connect()
    try {
      return await fn(client)
    } finally {
      client.release()
    }
  }

  /**
   * Close all connection pools cleanly.
   */
  async close(): Promise<void> {
    await this.appPool.end()
    if (this.migratorPool !== null) {
      await this.migratorPool.end()
    }
  }
}

interface ScopeStateRow {
  tenant_id: string
  scope_id: string
  namespace_kind: ScopeStateRecord['namespaceKind']
  deletion_epoch: string
  acl_version: string
  read_barrier_until: Date | null
  ingestion_enabled: boolean
  next_log_position: string
  created_at: Date
  updated_at: Date
}

/**
 * Convert a raw `memory.scope_state` row into a typed `ScopeStateRecord`.
 * @param row - Database row from `memory.scope_state` joined with `namespace_log_counters`.
 * @returns Typed scope state record.
 */
export function mapScopeStateRow(row: ScopeStateRow): ScopeStateRecord {
  return {
    tenantId: row.tenant_id,
    scopeId: row.scope_id,
    namespaceKind: row.namespace_kind,
    deletionEpoch: parsePgInt(row.deletion_epoch),
    aclVersion: parsePgInt(row.acl_version),
    readBarrierUntil: row.read_barrier_until,
    ingestionEnabled: row.ingestion_enabled,
    nextLogPosition: parsePgInt(row.next_log_position),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * Step 1 of canonical lock ordering (Section 19.4 & 19.5): acquire `FOR SHARE` or `FOR UPDATE`
 * locks on pre-created `memory.scope_state` rows in deterministic sorted `(tenant_id, scope_id)`
 * order. Fails loud with `NotFoundError` if any referenced scope control row does not exist
 * (never pretending an absent row conferred protection).
 * @param client - Active transactional `PoolClient`.
 * @param tenantId - Tenant identifier.
 * @param scopeIds - Scope identifiers to lock.
 * @param mode - Lock strength (`'share'` for reads/consolidation/ingestion, `'update'` for deletion/epoch bump).
 * @returns Locked scope state records ordered by `scope_id`.
 */
export async function lockScopeStates(
  client: PoolClient,
  tenantId: string,
  scopeIds: readonly string[],
  mode: 'share' | 'update',
): Promise<ScopeStateRecord[]> {
  const sorted = sortUniqueIds(scopeIds)
  if (sorted.length === 0) {
    throw new ValidationError('At least one scopeId is required for scope_state locking')
  }
  const lockClause = mode === 'update' ? 'FOR UPDATE OF s' : 'FOR SHARE OF s'
  const res = await client.query<ScopeStateRow>(
    `SELECT s.tenant_id, s.scope_id, s.namespace_kind, s.deletion_epoch, s.acl_version,
            s.read_barrier_until, s.ingestion_enabled,
            COALESCE(c.next_position, 0) AS next_log_position,
            s.created_at, s.updated_at
     FROM memory.scope_state s
     LEFT JOIN memory.namespace_log_counters c
       ON c.tenant_id = s.tenant_id AND c.scope_id = s.scope_id
     WHERE s.tenant_id = $1 AND s.scope_id = ANY($2::text[])
     ORDER BY s.tenant_id ASC, s.scope_id ASC
     ${lockClause}`,
    [tenantId, sorted],
  )
  if (res.rows.length !== sorted.length) {
    const found = new Set(res.rows.map(r => r.scope_id))
    const missing = sorted.filter(s => !found.has(s))
    throw new NotFoundError(
      `Pre-created scope_state control row missing for scopes: ${missing.join(', ')}`,
      { tenantId, missingScopes: missing },
    )
  }
  return res.rows.map(mapScopeStateRow)
}

/**
 * Step 3 of canonical lock ordering (Section 19.4): acquire transaction-level PostgreSQL
 * advisory locks (`pg_advisory_xact_lock`) in sorted key order so concurrent transactions
 * touching overlapping slots, source identities, or feedback IDs serialize without deadlocks.
 * @param client - Active transactional `PoolClient`.
 * @param domain - Logical lock domain (`'slot'`, `'source'`, `'feedback'`, `'session'`).
 * @param keys - Domain keys to lock (sorted and deduplicated internally).
 */
export async function lockAdvisoryKeys(
  client: PoolClient,
  domain: string,
  keys: readonly string[],
): Promise<void> {
  const sortedLockInts = [...new Set(keys.map(k => advisoryLockKeyInt64(domain, k)))]
    .sort((a, b) => {
      const ba = BigInt(a)
      const bb = BigInt(b)
      return ba < bb ? -1 : ba > bb ? 1 : 0
    })
  for (const lockKey of sortedLockInts) {
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKey])
  }
}

/**
 * Register a typed object version in `memory.memory_object_versions` within an active transaction
 * so all polymorphic foreign keys (evidence, embeddings, search docs, exposures) stay valid.
 * @param client - Active transactional `PoolClient`.
 * @param entry - Typed object version metadata.
 */
export async function registerMemoryObjectVersion(
  client: PoolClient,
  entry: {
    readonly tenantId: string
    readonly objectType: 'observation' | 'episode' | 'fact' | 'procedure'
    readonly objectId: string
    readonly objectRevision: number
    readonly scopeId: string
    readonly contentHash?: string | null
    readonly retentionStatus?: 'active' | 'archived' | 'tombstoned' | 'purged'
  },
): Promise<void> {
  await client.query(
    `INSERT INTO memory.memory_object_versions (
       tenant_id, object_type, object_id, object_revision, scope_id, content_hash, retention_status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, object_type, object_id, object_revision)
     DO UPDATE SET
       content_hash = COALESCE(EXCLUDED.content_hash, memory.memory_object_versions.content_hash),
       retention_status = EXCLUDED.retention_status`,
    [
      entry.tenantId,
      entry.objectType,
      entry.objectId,
      entry.objectRevision,
      entry.scopeId,
      entry.contentHash ?? null,
      entry.retentionStatus ?? 'active',
    ],
  )
}

/**
 * Allocate the next monotonic gap-free namespace change log position for a scope and append
 * the change record atomically (Section 19.6). Caller should already hold at least a `scope_state`
 * lock; the UPDATE acquires a row lock on `scope_state` for the counter increment.
 * @param client - Active transactional `PoolClient`.
 * @param params - Namespace change event details.
 * @returns Assigned monotonic position (>= 1).
 */
export async function appendNamespaceChangeLog(
  client: PoolClient,
  params: {
    readonly tenantId: string
    readonly scopeId: string
    readonly eventType: string
    readonly objectType: string
    readonly objectId: string
    readonly objectRevision: number
    readonly payload?: Readonly<Record<string, unknown>>
  },
): Promise<number> {
  const posRes = await client.query<{ next_position: string }>(
    `UPDATE memory.namespace_log_counters
     SET next_position = next_position + 1,
         updated_at = clock_timestamp()
     WHERE tenant_id = $1 AND scope_id = $2
     RETURNING next_position`,
    [params.tenantId, params.scopeId],
  )
  const row = posRes.rows[0]
  if (row === undefined) {
    throw new NotFoundError('Namespace log counter row not found for scope', {
      tenantId: params.tenantId,
      scopeId: params.scopeId,
    })
  }
  const position = parsePgInt(row.next_position)
  await client.query(
    `INSERT INTO memory.namespace_change_log (
       tenant_id, scope_id, position, event_type, object_type, object_id, object_revision, payload
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      params.tenantId,
      params.scopeId,
      position,
      params.eventType,
      params.objectType,
      params.objectId,
      params.objectRevision,
      JSON.stringify(params.payload ?? {}),
    ],
  )
  return position
}
