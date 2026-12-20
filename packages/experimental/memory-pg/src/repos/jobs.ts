/** Durable job queue with FOR UPDATE SKIP LOCKED claims, fenced leases, clock_timestamp() checks, and lease reaper. */

import type { PoolClient } from 'pg'
import { lockScopeStates, parsePgInt, PgConnectionManager } from '../connection.ts'
import { ConflictError, NotFoundError, StaleLeaseError, ValidationError } from '../errors.ts'
import { mintId } from '../hashing.ts'
import type { JobRecord, JobStatus, TenantContext } from '../types.ts'

interface JobRow {
  tenant_id: string
  job_id: string
  scope_id: string
  job_type: string
  idempotency_key: string
  payload: Readonly<Record<string, unknown>>
  priority: number
  status: JobStatus
  available_at: Date
  leased_until: Date | null
  lease_owner: string | null
  fence: string
  attempts: number
  max_attempts: number
  last_error: string | null
  result_ref: Readonly<Record<string, unknown>> | null
  created_at: Date
  updated_at: Date
}

function mapJobRow(row: JobRow): JobRecord {
  return {
    tenantId: row.tenant_id,
    jobId: row.job_id,
    scopeId: row.scope_id,
    jobType: row.job_type,
    idempotencyKey: row.idempotency_key,
    payload: row.payload,
    priority: row.priority,
    status: row.status,
    availableAt: row.available_at,
    leasedUntil: row.leased_until,
    leaseOwner: row.lease_owner,
    fence: parsePgInt(row.fence),
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lastError: row.last_error,
    resultRef: row.result_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** Parameters for enqueuing an idempotent durable job. */
export interface EnqueueJobInput {
  readonly jobId?: string
  readonly scopeId: string
  readonly jobType: string
  readonly idempotencyKey: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly priority?: number
  readonly maxAttempts?: number
  readonly availableAt?: Date
}

/** Parameters identifying a claimed job lease during commit or renewal. */
export interface ClaimedJobLease {
  readonly jobId: string
  readonly workerId: string
  readonly fence: number
}

/** Result summary of a background lease-reaper sweep. */
export interface LeaseReapSummary {
  readonly requeuedJobIds: readonly string[]
  readonly deadLetteredJobIds: readonly string[]
}

/**
 * Enqueue a job idempotently within an existing transaction on `(tenant_id, job_type, idempotency_key)`.
 * @param client - Active transactional `PoolClient`.
 * @param tenantId - Tenant identifier.
 * @param input - Job specification.
 * @returns Inserted or pre-existing job record plus whether it was newly created.
 */
export async function enqueueJobInTx(
  client: PoolClient,
  tenantId: string,
  input: EnqueueJobInput,
): Promise<{ readonly job: JobRecord; readonly created: boolean }> {
  const jobId = input.jobId ?? mintId('job')
  const insertRes = await client.query<JobRow>(
    `INSERT INTO memory.jobs (
       tenant_id, job_id, scope_id, job_type, idempotency_key, payload,
       priority, status, available_at, max_attempts
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 'pending', COALESCE($8, clock_timestamp()), $9)
     ON CONFLICT (tenant_id, job_type, idempotency_key) DO NOTHING
     RETURNING *`,
    [
      tenantId,
      jobId,
      input.scopeId,
      input.jobType,
      input.idempotencyKey,
      JSON.stringify(input.payload),
      input.priority ?? 100,
      input.availableAt ?? null,
      input.maxAttempts ?? 5,
    ],
  )
  const inserted = insertRes.rows[0]
  if (inserted !== undefined) {
    return { job: mapJobRow(inserted), created: true }
  }
  const existingRes = await client.query<JobRow>(
    `SELECT * FROM memory.jobs
     WHERE tenant_id = $1 AND job_type = $2 AND idempotency_key = $3`,
    [tenantId, input.jobType, input.idempotencyKey],
  )
  const existing = existingRes.rows[0]
  if (existing === undefined) {
    throw new NotFoundError('Idempotent job missing after ON CONFLICT DO NOTHING', {
      jobType: input.jobType,
      idempotencyKey: input.idempotencyKey,
    })
  }
  return { job: mapJobRow(existing), created: false }
}

/**
 * Step 2 of canonical lock ordering (Section 19.4 & 19.8): lock the job row `FOR UPDATE`
 * until COMMIT and verify `status = 'running'`, `leased_until > clock_timestamp()`,
 * `fence = claimedFence`, and `lease_owner = workerId`. Rejects stale, expired, cancelled,
 * or superseded workers deterministically using live `clock_timestamp()` rather than frozen `now()`.
 * @param client - Active transactional `PoolClient`.
 * @param tenantId - Tenant identifier.
 * @param lease - Claimed worker lease token.
 * @returns Locked verified job record.
 */
export async function lockAndAssertJobLeaseInTx(
  client: PoolClient,
  tenantId: string,
  lease: ClaimedJobLease,
): Promise<JobRecord> {
  const res = await client.query<JobRow & { lease_still_valid: boolean; check_time: Date }>(
    `SELECT j.*,
            (j.leased_until IS NOT NULL AND j.leased_until > clock_timestamp()) AS lease_still_valid,
            clock_timestamp() AS check_time
     FROM memory.jobs j
     WHERE j.tenant_id = $1 AND j.job_id = $2
     FOR UPDATE`,
    [tenantId, lease.jobId],
  )
  const row = res.rows[0]
  if (row === undefined) {
    throw new StaleLeaseError(`Job ${lease.jobId} does not exist or is outside tenant scope`, {
      jobId: lease.jobId,
    })
  }
  const currentFence = parsePgInt(row.fence)
  if (row.status !== 'running') {
    throw new StaleLeaseError(
      `Job ${lease.jobId} cannot commit from status '${row.status}' (expected 'running')`,
      { jobId: lease.jobId, status: row.status, claimedFence: lease.fence, currentFence },
    )
  }
  if (currentFence !== lease.fence) {
    throw new StaleLeaseError(
      `Stale fence on job ${lease.jobId}: claimed ${String(lease.fence)}, current ${String(currentFence)}`,
      { jobId: lease.jobId, claimedFence: lease.fence, currentFence },
    )
  }
  if (row.lease_owner !== lease.workerId) {
    throw new StaleLeaseError(
      `Lease owner mismatch on job ${lease.jobId}: claimed '${lease.workerId}', current '${String(row.lease_owner)}'`,
      { jobId: lease.jobId, claimedOwner: lease.workerId, currentOwner: row.lease_owner },
    )
  }
  if (!row.lease_still_valid) {
    throw new StaleLeaseError(
      `Lease expired on job ${lease.jobId} at ${row.leased_until?.toISOString() ?? 'null'} (checked at ${row.check_time.toISOString()})`,
      {
        jobId: lease.jobId,
        leasedUntil: row.leased_until?.toISOString() ?? null,
        checkedAt: row.check_time.toISOString(),
        claimedFence: lease.fence,
      },
    )
  }
  return mapJobRow(row)
}

/**
 * Mark an already-locked and lease-verified job as `succeeded` inside the same commit transaction.
 * @param client - Active transactional `PoolClient` holding the job lock.
 * @param tenantId - Tenant identifier.
 * @param lease - Verified lease token.
 * @param resultRef - Optional structured completion summary.
 */
export async function markJobSucceededInTx(
  client: PoolClient,
  tenantId: string,
  lease: ClaimedJobLease,
  resultRef: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const res = await client.query(
    `UPDATE memory.jobs
     SET status = 'succeeded',
         leased_until = NULL,
         result_ref = $4::jsonb,
         updated_at = clock_timestamp()
     WHERE tenant_id = $1
       AND job_id = $2
       AND status = 'running'
       AND fence = $3
       AND lease_owner = $5`,
    [tenantId, lease.jobId, lease.fence, JSON.stringify(resultRef), lease.workerId],
  )
  if (res.rowCount !== 1) {
    throw new StaleLeaseError('Failed to transition locked job to succeeded', {
      jobId: lease.jobId,
      fence: lease.fence,
    })
  }
}

/**
 * Repository for PostgreSQL durable jobs (`FOR UPDATE SKIP LOCKED`, fenced leases, reaper).
 */
export class JobRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create a job repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Enqueue a durable job idempotently on `(tenant_id, job_type, idempotency_key)`.
   * @param ctx - Authenticated tenant context.
   * @param input - Job specification.
   * @returns Inserted or pre-existing job and creation flag.
   */
  async enqueue(
    ctx: TenantContext,
    input: EnqueueJobInput,
  ): Promise<{ readonly job: JobRecord; readonly created: boolean }> {
    return this.#conn.withTenantTransaction(ctx, client =>
      enqueueJobInTx(client, ctx.tenantId, input),
    )
  }

  /**
   * Claim the next available pending/retry job using `FOR UPDATE SKIP LOCKED`, incrementing
   * `fence` and `attempts` atomically and setting `leased_until = clock_timestamp() + leaseDurationMs`.
   * @param ctx - Authenticated tenant context.
   * @param options - Worker identity, optional job-type filter, and lease duration in milliseconds.
   * @returns Claimed job record, or `null` when no ready job is available.
   */
  async claimNext(
    ctx: TenantContext,
    options: {
      readonly workerId: string
      readonly jobTypes?: readonly string[]
      readonly leaseDurationMs: number
      readonly retainProjection?: true
      readonly retainSessionId?: string
    },
  ): Promise<JobRecord | null> {
    if (options.leaseDurationMs <= 0 || !Number.isFinite(options.leaseDurationMs)) {
      throw new ValidationError('leaseDurationMs must be a positive finite number', {
        leaseDurationMs: options.leaseDurationMs,
      })
    }
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const hasTypes = options.jobTypes !== undefined && options.jobTypes.length > 0
      const typeClause = hasTypes ? 'AND job_type = ANY($4::text[])' : ''
      const retain = options.retainProjection === true
      const ready = "status IN ('pending', 'retry') AND available_at <= clock_timestamp()"
      const readyClause = retain
        ? `AND ((${ready}) OR (status = 'running' AND leased_until <= clock_timestamp()))
           AND payload->>'projection' = 'retain.v8'
           AND (job_type <> 'segment' OR NOT EXISTS (
             SELECT 1 FROM memory.jobs AS earlier
             WHERE earlier.tenant_id = candidate.tenant_id AND earlier.scope_id = candidate.scope_id
               AND earlier.job_type = 'segment' AND earlier.status IN ('pending', 'running', 'retry')
               AND earlier.payload->>'projection' = 'retain.v8'
               AND earlier.payload->>'session_id' = candidate.payload->>'session_id'
               AND earlier.payload->'target_seq' < candidate.payload->'target_seq'
           ))`
        : `AND ${ready}`
      const params: unknown[] = [
        ctx.tenantId,
        options.workerId,
        options.leaseDurationMs,
      ]
      if (hasTypes) {
        params.push([...options.jobTypes])
      }
      const sessionClause = options.retainSessionId === undefined ? ''
        : `AND payload->>'session_id' = $${String(params.push(options.retainSessionId))}`
      const res = await client.query<JobRow>(
        `WITH next_job AS (
           SELECT tenant_id, job_id
           FROM memory.jobs AS candidate
           WHERE tenant_id = $1
             ${readyClause}
             ${typeClause}
             ${sessionClause}
           ORDER BY priority ASC, available_at ASC, job_id ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED
         )
         UPDATE memory.jobs AS j
         SET status = ${retain ? "CASE WHEN j.attempts >= j.max_attempts THEN 'dead' ELSE 'running' END" : "'running'"},
             leased_until = CASE WHEN ${retain ? 'j.attempts >= j.max_attempts' : 'FALSE'} THEN NULL
                                 ELSE clock_timestamp() + ($3::double precision * interval '1 millisecond') END,
             lease_owner = CASE WHEN ${retain ? 'j.attempts >= j.max_attempts' : 'FALSE'} THEN NULL ELSE $2 END,
             last_error = CASE WHEN ${retain ? 'j.attempts >= j.max_attempts' : 'FALSE'} THEN 'lease_expired' ELSE j.last_error END,
             fence = j.fence + 1,
             attempts = j.attempts + 1,
             updated_at = clock_timestamp()
         FROM next_job AS n
         WHERE j.tenant_id = n.tenant_id AND j.job_id = n.job_id
         RETURNING j.*`,
        params,
      )
      const row = res.rows[0]
      return row === undefined ? null : mapJobRow(row)
    })
  }

  /**
   * Settle an authorized Retain job under its active lease.
   * @param ctx - Tenant context restricted to the job scope.
   * @param lease - Job identity and fence.
   * @param settlement - Result of a bounded Retain step.
   */
  async settleRetain(
    ctx: TenantContext,
    lease: ClaimedJobLease,
    settlement:
      | { readonly status: 'revoked' }
      | { readonly status: 'invalid' }
      | { readonly status: 'complete'; readonly progress?: Readonly<Record<string, unknown>> }
      | { readonly status: 'continue'; readonly progress?: Readonly<Record<string, unknown>> }
      | { readonly status: 'partial'; readonly progress: Readonly<Record<string, unknown>> }
      | { readonly status: 'failed'; readonly code: string; readonly retry_delay_ms: number },
  ): Promise<void> {
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      const current = await lockAndAssertJobLeaseInTx(client, ctx.tenantId, lease)
      const failed = settlement.status === 'failed'
      const status = settlement.status === 'complete' ? 'succeeded'
        : settlement.status === 'revoked' ? 'cancelled'
          : settlement.status === 'partial' || settlement.status === 'invalid'
          || (failed && current.attempts >= current.maxAttempts) ? 'dead' : 'retry'
      const progress = 'progress' in settlement ? settlement.progress : undefined
      const changed = await client.query(
        `UPDATE memory.jobs SET status = $3, last_error = $4,
           available_at = clock_timestamp() + ($5::double precision * interval '1 millisecond'),
           leased_until = NULL, lease_owner = NULL, fence = fence + 1,
           attempts = CASE WHEN $6 THEN 0 ELSE attempts END, updated_at = clock_timestamp(),
           result_ref = COALESCE($7::jsonb, result_ref)
         WHERE tenant_id = $1 AND job_id = $2 AND job_type IN ('segment', 'encode') AND payload->>'projection' = 'retain.v8'`,
        [ctx.tenantId, lease.jobId, status, failed ? settlement.code : settlement.status === 'partial' ? 'SOURCE_ENCODER_LIMIT'
          : settlement.status === 'invalid' ? 'INVALID_RETAIN_JOB' : null,
        failed ? settlement.retry_delay_ms : 0, settlement.status === 'continue',
        progress === undefined ? null : JSON.stringify(progress)],
      )
      if (changed.rowCount !== 1) throw new StaleLeaseError('Job is not an active Retain trigger', { jobId: lease.jobId })
    })
  }

  /**
   * Extend the lease of a currently running job if the caller still owns the active fence
   * and the lease has not already expired.
   * @param ctx - Authenticated tenant context.
   * @param lease - Claimed worker lease token.
   * @param extendMs - Additional lease window in milliseconds from `clock_timestamp()`.
   * @returns Updated job record.
   */
  async renewLease(
    ctx: TenantContext,
    lease: ClaimedJobLease,
    extendMs: number,
  ): Promise<JobRecord> {
    if (extendMs <= 0 || !Number.isFinite(extendMs)) {
      throw new ValidationError('extendMs must be positive', { extendMs })
    }
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await lockAndAssertJobLeaseInTx(client, ctx.tenantId, lease)
      const res = await client.query<JobRow>(
        `UPDATE memory.jobs
         SET leased_until = clock_timestamp() + ($4::double precision * interval '1 millisecond'),
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND job_id = $2 AND fence = $3
         RETURNING *`,
        [ctx.tenantId, lease.jobId, lease.fence, extendMs],
      )
      const row = res.rows[0]
      if (row === undefined) {
        throw new StaleLeaseError('Failed to renew lease', { jobId: lease.jobId })
      }
      return mapJobRow(row)
    })
  }

  /**
   * Complete a leased job standalone (for workers that do not commit through `commitConsolidation`).
   * Locks the job row, checks `status = 'running'`, `leased_until > clock_timestamp()`, `fence`,
   * and `lease_owner` before transitioning to `'succeeded'`.
   * @param ctx - Authenticated tenant context.
   * @param lease - Claimed worker lease token.
   * @param resultRef - Completion payload reference.
   */
  async completeJob(
    ctx: TenantContext,
    lease: ClaimedJobLease,
    resultRef: Readonly<Record<string, unknown>> = {},
  ): Promise<void> {
    await this.#conn.withTenantTransaction(ctx, async (client) => {
      await lockAndAssertJobLeaseInTx(client, ctx.tenantId, lease)
      await markJobSucceededInTx(client, ctx.tenantId, lease, resultRef)
    })
  }

  /**
   * Fail a leased job, moving it to `'retry'` (with backoff) or `'dead'` once `attempts >= max_attempts`.
   * @param ctx - Authenticated tenant context.
   * @param lease - Claimed worker lease token.
   * @param errorMessage - Failure diagnostic message.
   * @param retryDelayMs - Delay before next claim attempt.
   * @returns Updated job record.
   */
  async failJob(
    ctx: TenantContext,
    lease: ClaimedJobLease,
    errorMessage: string,
    retryDelayMs = 1_000,
  ): Promise<JobRecord> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const current = await lockAndAssertJobLeaseInTx(client, ctx.tenantId, lease)
      const nextStatus: JobStatus = current.attempts >= current.maxAttempts ? 'dead' : 'retry'
      const res = await client.query<JobRow>(
        `UPDATE memory.jobs
         SET status = $4,
             leased_until = NULL,
             lease_owner = NULL,
             fence = fence + 1,
             last_error = $5,
             available_at = clock_timestamp() + ($6::double precision * interval '1 millisecond'),
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND job_id = $2 AND fence = $3
         RETURNING *`,
        [ctx.tenantId, lease.jobId, lease.fence, nextStatus, errorMessage, Math.max(0, retryDelayMs)],
      )
      const row = res.rows[0]
      if (row === undefined) {
        throw new StaleLeaseError('Failed to mark job failed', { jobId: lease.jobId })
      }
      return mapJobRow(row)
    })
  }

  /**
   * Background lease reaper (Section 19.8): transitions expired `running` jobs whose
   * `leased_until <= clock_timestamp()` to `'retry'` (or `'dead'` if `attempts >= max_attempts`)
   * and increments `fence` so any returning stale worker is unconditionally rejected.
   * @param ctx - Authenticated tenant context.
   * @param retryDelayMs - Optional delay before reclaimed jobs become claimable. Default `0`.
   * @returns IDs of requeued and dead-lettered jobs.
   */
  async reapExpiredLeases(
    ctx: TenantContext,
    retryDelayMs = 0,
  ): Promise<LeaseReapSummary> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{ job_id: string; status: JobStatus }>(
        `WITH expired AS (
           SELECT tenant_id, job_id, attempts, max_attempts
           FROM memory.jobs
           WHERE tenant_id = $1
             AND status = 'running'
             AND leased_until IS NOT NULL
             AND leased_until <= clock_timestamp()
           FOR UPDATE SKIP LOCKED
         )
         UPDATE memory.jobs AS j
         SET status = CASE WHEN e.attempts >= e.max_attempts THEN 'dead' ELSE 'retry' END,
             leased_until = NULL,
             lease_owner = NULL,
             fence = j.fence + 1,
             last_error = COALESCE(j.last_error, 'lease_expired_reaped'),
             available_at = clock_timestamp() + ($2::double precision * interval '1 millisecond'),
             updated_at = clock_timestamp()
         FROM expired AS e
         WHERE j.tenant_id = e.tenant_id AND j.job_id = e.job_id
         RETURNING j.job_id, j.status`,
        [ctx.tenantId, Math.max(0, retryDelayMs)],
      )
      const requeuedJobIds: string[] = []
      const deadLetteredJobIds: string[] = []
      for (const row of res.rows) {
        if (row.status === 'dead') {
          deadLetteredJobIds.push(row.job_id)
        } else {
          requeuedJobIds.push(row.job_id)
        }
      }
      return { requeuedJobIds, deadLetteredJobIds }
    })
  }

  /**
   * Start a periodic background lease-reaper timer that sweeps expired leases safely.
   * Call the returned disposer function to stop the background interval.
   * @param ctx - Tenant context for reaping.
   * @param intervalMs - Polling interval in milliseconds.
   * @param onError - Optional callback invoked if a background sweep fails.
   * @returns Disposer function stopping the background timer.
   */
  startBackgroundLeaseReaper(
    ctx: TenantContext,
    intervalMs: number,
    onError?: (error: unknown) => void,
  ): () => void {
    let stopped = false
    let running = false
    const timer = setInterval(() => {
      if (stopped || running) return
      running = true
      void this.reapExpiredLeases(ctx)
        .catch((err: unknown) => {
          onError?.(err)
        })
        .finally(() => {
          running = false
        })
    }, Math.max(50, intervalMs))
    timer.unref()
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }

  /**
   * Read a single job record by ID.
   * @param ctx - Authenticated tenant context.
   * @param jobId - Job identifier.
   * @returns Job record or null.
   */
  async getJob(ctx: TenantContext, jobId: string): Promise<JobRecord | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<JobRow>(
        'SELECT * FROM memory.jobs WHERE tenant_id = $1 AND job_id = $2',
        [ctx.tenantId, jobId],
      )
      const row = res.rows[0]
      return row !== undefined ? mapJobRow(row) : null
    })
  }

  /**
   * List jobs for a given tenant and optional type/scope.
   * @param ctx - Authenticated tenant context.
   * @param filter - Optional scope and job type filters.
   * @returns Matching job records ordered by creation time.
   */
  async listJobs(
    ctx: TenantContext,
    filter: { readonly scopeId?: string; readonly jobType?: string } = {},
  ): Promise<JobRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const clauses = ['tenant_id = $1']
      const params: unknown[] = [ctx.tenantId]
      if (filter.scopeId !== undefined) {
        params.push(filter.scopeId)
        clauses.push(`scope_id = $${String(params.length)}`)
      }
      if (filter.jobType !== undefined) {
        params.push(filter.jobType)
        clauses.push(`job_type = $${String(params.length)}`)
      }
      const res = await client.query<JobRow>(
        `SELECT * FROM memory.jobs WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC, job_id ASC`,
        params,
      )
      return res.rows.map(mapJobRow)
    })
  }

  /**
   * Count unfinished (`pending`, `running`, `retry`) durable jobs across authorized namespaces.
   * @param ctx - Authenticated tenant context.
   * @param namespaces - Authorized namespaces to inspect.
   * @returns Total unfinished job count.
   */
  async countPendingJobs(ctx: TenantContext, namespaces: readonly string[]): Promise<number> {
    if (namespaces.length === 0) return 0
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM memory.jobs
         WHERE tenant_id = $1 AND scope_id = ANY($2::text[]) AND status IN ('pending', 'running', 'retry')`,
        [ctx.tenantId, [...namespaces]],
      )
      return parsePgInt(res.rows[0]?.count ?? '0')
    })
  }

  /**
   * Atomically retry or cancel one durable job inside the single `memory.jobs` queue, fencing stale workers.
   * @param ctx - Authenticated tenant context.
   * @param input - Job ID, authorized namespaces, and requested transition action.
   * @returns Updated job record, or `null` when absent or outside `input.namespaces`.
   */
  async transitionJobStatus(
    ctx: TenantContext,
    input: {
      readonly jobId: string
      readonly namespaces: readonly string[]
      readonly action: 'retry' | 'cancel'
    },
  ): Promise<JobRecord | null> {
    if (input.namespaces.length === 0) return null
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      // Read immutable scope_id first so Lock Order Step 1 (scope_state) always precedes Step 2 (jobs FOR UPDATE).
      const scopeLookup = await client.query<{ scope_id: string }>(
        'SELECT scope_id FROM memory.jobs WHERE tenant_id = $1 AND job_id = $2',
        [ctx.tenantId, input.jobId],
      )
      const scopeId = scopeLookup.rows[0]?.scope_id
      if (scopeId === undefined || !input.namespaces.includes(scopeId)) return null
      await lockScopeStates(client, ctx.tenantId, [scopeId], 'share')

      const res = await client.query<JobRow>(
        'SELECT * FROM memory.jobs WHERE tenant_id = $1 AND job_id = $2 FOR UPDATE',
        [ctx.tenantId, input.jobId],
      )
      const row = res.rows[0]
      if (row === undefined || !input.namespaces.includes(row.scope_id)) return null
      if (input.action === 'cancel') {
        if (row.status === 'cancelled') return mapJobRow(row)
        if (row.status !== 'pending' && row.status !== 'retry' && row.status !== 'running') {
          throw new ConflictError(`Cannot cancel job "${row.job_id}" in terminal status "${row.status}"`, {
            jobId: row.job_id,
            status: row.status,
          })
        }
        const updated = await client.query<JobRow>(
          `UPDATE memory.jobs
           SET status = 'cancelled', leased_until = NULL, lease_owner = NULL, fence = fence + 1, updated_at = clock_timestamp()
           WHERE tenant_id = $1 AND job_id = $2
           RETURNING *`,
          [ctx.tenantId, input.jobId],
        )
        return updated.rows[0] === undefined ? null : mapJobRow(updated.rows[0])
      }
      if (row.status !== 'retry' && row.status !== 'dead' && row.status !== 'cancelled') {
        throw new ConflictError(`Cannot retry job "${row.job_id}" in status "${row.status}"`, {
          jobId: row.job_id,
          status: row.status,
        })
      }
      if (row.job_type === 'segment' && row.idempotency_key.startsWith('retain:')) {
        const obsId = row.idempotency_key.slice('retain:'.length)
        const cpRes = await client.query<{
          seq: string
          seq_start: string | null
          seq_end: string | null
          done: boolean
          has_receipt: boolean
        }>(
          `SELECT o.seq::text AS seq, c.seq_start::text AS seq_start, c.seq_end::text AS seq_end,
                  (c.completed_memcell_ids IS NOT NULL) AS done,
                  EXISTS (
                    SELECT 1 FROM memory.retain_window_source_receipts r
                    WHERE r.tenant_id = o.tenant_id AND r.namespace = o.namespace
                      AND r.session_id = o.session_id AND r.scope_epoch = s.deletion_epoch
                      AND r.seq_start <= o.seq AND r.seq_end >= o.seq
                      AND EXISTS (
                        SELECT 1 FROM jsonb_array_elements(r.receipt_json->'source_dispositions') d
                        WHERE (d->>'sequence')::bigint = o.seq
                      )
                  ) AS has_receipt
           FROM memory.observations o
           JOIN memory.scope_state s ON s.tenant_id = o.tenant_id AND s.scope_id = o.namespace
           LEFT JOIN memory.retain_checkpoints c
             ON c.tenant_id = o.tenant_id AND c.namespace = o.namespace AND c.session_id = o.session_id
           WHERE o.tenant_id = $1 AND o.namespace = $2 AND o.observation_id = $3`,
          [ctx.tenantId, row.scope_id, obsId],
        )
        const cp = cpRes.rows[0]
        if (cp !== undefined && cp.seq_start !== null && cp.seq_end !== null) {
          const obsSeq = parsePgInt(cp.seq)
          const cpStart = parsePgInt(cp.seq_start)
          const cpEnd = parsePgInt(cp.seq_end)
          if ((obsSeq < cpStart || (cp.done && obsSeq <= cpEnd)) && !cp.has_receipt) {
            throw new ConflictError(
              `Cannot retry retain job "${row.job_id}": checkpoint already passed sequence ${String(obsSeq)}`,
              { jobId: row.job_id, sequence: obsSeq, seqStart: cpStart, seqEnd: cpEnd },
            )
          }
        }
      }
      const updated = await client.query<JobRow>(
        `UPDATE memory.jobs
         SET status = 'pending', available_at = clock_timestamp(), attempts = 0, leased_until = NULL,
             lease_owner = NULL, last_error = NULL, fence = fence + 1, updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND job_id = $2
         RETURNING *`,
        [ctx.tenantId, input.jobId],
      )
      return updated.rows[0] === undefined ? null : mapJobRow(updated.rows[0])
    })
  }
}
