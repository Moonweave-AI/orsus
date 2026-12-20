/** Section 8F real PG17 soak, scale, and crash-recovery suite. */

import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { StaleLeaseError } from '../src/index.ts'
import type { PgMemoryEngine, TenantContext } from '../src/index.ts'
import {
  createIsolatedTestDatabase,
  createTestTenant,
  waitUntil,
  type IsolatedTestDatabase,
} from './helpers/pg-test-env.ts'
import { summarizeLatencies } from './helpers/soak-stats.ts'

const requestedReport = process.env.MEMORY_SOAK_REPORT_OUT?.trim()
const REPORT_PATH = requestedReport ? resolve(requestedReport) : undefined

async function runBoundedPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor
      cursor += 1
      const item = items[idx]
      if (item !== undefined) {
        await worker(item, idx)
      }
    }
  })
  await Promise.all(runners)
}

async function snapshotSchemaStorageBytes(
  engine: PgMemoryEngine,
): Promise<Readonly<Record<string, number>>> {
  const res = await engine.conn.queryUnbound<{ relname: string; total_bytes: string }>(
    `SELECT c.relname, pg_total_relation_size(c.oid)::text AS total_bytes
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'memory'
       AND c.relkind = 'r'
       AND c.relname IN (
         'observations',
         'fact_versions',
         'search_documents',
         'embedding_records',
         'jobs',
         'outbox',
         'namespace_change_log',
         'memory_object_versions'
       )
     ORDER BY c.relname ASC`,
  )
  const sizes: Record<string, number> = {}
  let total = 0
  for (const row of res.rows) {
    const bytes = Number(row.total_bytes)
    sizes[row.relname] = bytes
    total += bytes
  }
  sizes._tracked_total_bytes = total
  return sizes
}

describe('Section 8F Soak, Scale, and Crash Recovery', () => {
  let isolated: IsolatedTestDatabase | undefined
  let engine: PgMemoryEngine
  let engineReady = false

  const reportData: {
    generated_at: string
    environment: Record<string, unknown>
    soak_and_recovery: Record<string, unknown>
    targets_evaluated: {
      readonly name: string
      readonly target: string
      readonly measured: string | number | boolean
      readonly met: boolean
    }[]
    overall_passed: boolean
  } = {
    generated_at: '',
    environment: {},
    soak_and_recovery: {},
    targets_evaluated: [],
    overall_passed: false,
  }

  beforeAll(async () => {
    if (REPORT_PATH !== undefined && existsSync(REPORT_PATH)) {
      throw new Error(`The soak report already exists: ${REPORT_PATH}`)
    }
    isolated = await createIsolatedTestDatabase('pg_soak', { maxPoolSize: 20, statementTimeoutMs: 30_000 })
    engine = isolated.engine
    engineReady = true
    const health = await engine.healthReady()
    reportData.environment = {
      pg_server_version: health.serverVersion,
      pg_extensions: health.extensions,
      app_role: health.appRole,
    }
  })

  afterAll(async () => {
    try {
      if (REPORT_PATH !== undefined && engineReady) {
        reportData.generated_at = new Date().toISOString()
        reportData.overall_passed = reportData.targets_evaluated.length > 0
          && reportData.targets_evaluated.every(t => t.met)
        await mkdir(dirname(REPORT_PATH), { recursive: true })
        await writeFile(REPORT_PATH, `${JSON.stringify(reportData, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      }
    } finally {
      if (isolated !== undefined) {
        await isolated.cleanup()
        isolated = undefined
      }
    }
  })

  it('runs a 600-memory concurrent multi-tenant soak, measures real PG17 storage & P50/P95/P99 latency, and verifies worker crash/lease-reaper recovery', async () => {
    const TENANT_COUNT = 3
    const SESSIONS_PER_TENANT = 2
    const OBS_PER_SESSION = 100 // 3 * 2 * 100 = 600 accumulated memories!
    const FACTS_PER_TENANT = 40 // 3 * 40 = 120 consolidated facts!
    const CONCURRENCY = 6
    const CRASH_JOB_COUNT = 12

    const tenants: TenantContext[] = Array.from({ length: TENANT_COUNT }, (_, i) =>
      createTestTenant(`soak_t${String(i)}`),
    )
    for (const t of tenants) {
      await engine.scopes.ensureScope(t, { scopeId: 'project:soak', namespaceKind: 'project' })
    }

    const storageBefore = await snapshotSchemaStorageBytes(engine)

    // 1. Concurrent ingest of 600 observations across 3 tenants x 6 sessions (bounded pool = 6).
    interface IngestTask {
      readonly tenantIndex: number
      readonly tenant: TenantContext
      readonly sessionId: string
      readonly itemIndex: number
    }
    const ingestTasks: IngestTask[] = []
    for (let ti = 0; ti < TENANT_COUNT; ti += 1) {
      const tenant = tenants[ti]
      if (tenant === undefined) continue
      for (let si = 0; si < SESSIONS_PER_TENANT; si += 1) {
        for (let mi = 0; mi < OBS_PER_SESSION; mi += 1) {
          ingestTasks.push({
            tenantIndex: ti,
            tenant,
            sessionId: `sess_${String(ti)}_${String(si)}`,
            itemIndex: si * OBS_PER_SESSION + mi,
          })
        }
      }
    }

    const ingestLatencies: number[] = []
    const ingestedByTenant: { readonly observationId: string; readonly logPos: number; readonly token: string }[][] =
      Array.from({ length: TENANT_COUNT }, () => [])
    let ingestTimeouts = 0

    const soakWallStart = performance.now()
    await runBoundedPool(ingestTasks, CONCURRENCY, async (task) => {
      const token = `soaktok_t${String(task.tenantIndex)}_m${String(task.itemIndex)}`
      const t0 = performance.now()
      try {
        const receipt = await engine.observations.ingest(task.tenant, {
          namespace: 'project:soak',
          ownerId: `user_${String(task.tenantIndex)}`,
          sessionId: task.sessionId,
          sourceId: 'soak_harness',
          sourceEventId: `evt_${String(task.itemIndex)}`,
          speakerId: `user_${String(task.tenantIndex)}`,
          speakerRole: 'user',
          sourceKind: 'direct_statement',
          content: `租户 ${String(task.tenantIndex)} 会话 ${task.sessionId} 记忆条目 ${String(task.itemIndex)} PostgreSQL 并发压测标记 ${token}`,
        })
        ingestLatencies.push(performance.now() - t0)
        ingestedByTenant[task.tenantIndex]?.push({
          observationId: receipt.observation.observationId,
          logPos: receipt.watermarks.namespaceLogPosition,
          token,
        })
      } catch (err) {
        ingestTimeouts += 1
        throw err
      }
    })

    // Measure peak queue & outbox backlog depth right after ingestion wave!
    let peakPendingJobs = 0
    let peakUndispatchedOutbox = 0
    for (const t of tenants) {
      const jobs = await engine.jobs.listJobs(t, { scopeId: 'project:soak', jobType: 'segment' })
      peakPendingJobs += jobs.filter(j => j.status === 'pending').length
      const outbox = await engine.projections.fetchPendingOutbox(t, 1_000)
      peakUndispatchedOutbox += outbox.length
    }
    expect(peakPendingJobs).toBe(600)
    expect(peakUndispatchedOutbox).toBe(600)

    // 2. Project all 600 memories into ParadeDB BM25 + advance contiguous projection watermarks.
    const bm25IndexLatencies: number[] = []
    const projectionTasks: {
      readonly tenantIndex: number
      readonly tenant: TenantContext
      readonly obsId: string
      readonly logPos: number
      readonly token: string
    }[] = []
    for (let ti = 0; ti < TENANT_COUNT; ti += 1) {
      const tenant = tenants[ti]
      const list = ingestedByTenant[ti]
      if (tenant === undefined || list === undefined) continue
      for (const item of list) {
        projectionTasks.push({
          tenantIndex: ti,
          tenant,
          obsId: item.observationId,
          logPos: item.logPos,
          token: item.token,
        })
      }
    }

    await runBoundedPool(projectionTasks, CONCURRENCY, async (pt) => {
      const t0 = performance.now()
      await engine.search.upsertSearchDocument(pt.tenant, {
        scopeId: 'project:soak',
        objectType: 'observation',
        objectId: pt.obsId,
        objectRevision: 1,
        title: `压测记录 ${pt.token}`,
        searchText: `租户 ${String(pt.tenantIndex)} PostgreSQL 并发压测标记 ${pt.token}`,
        searchTextCode: pt.token,
        entityIds: [`tenant_${String(pt.tenantIndex)}`, 'soak_entity'],
      })
      await engine.projections.recordPositionOutcome(pt.tenant, {
        indexName: 'bm25',
        scopeId: 'project:soak',
        position: pt.logPos,
        outcome: 'applied',
      })
      bm25IndexLatencies.push(performance.now() - t0)
    })

    for (const t of tenants) {
      const offset = await engine.projections.getOffset(t, 'bm25', 'project:soak')
      expect(offset?.contiguousPosition).toBe(200)
    }

    // 3. Concurrent fenced consolidation of 120 facts (40 per tenant) with real job leases.
    interface ConsolidateTask {
      readonly tenantIndex: number
      readonly tenant: TenantContext
      readonly factNum: number
      readonly obsId: string
    }
    const consolidateTasks: ConsolidateTask[] = []
    for (let ti = 0; ti < TENANT_COUNT; ti += 1) {
      const tenant = tenants[ti]
      const list = ingestedByTenant[ti]
      if (tenant === undefined || list === undefined) continue
      for (let fi = 0; fi < FACTS_PER_TENANT; fi += 1) {
        const obs = list[fi]
        if (obs !== undefined) {
          consolidateTasks.push({
            tenantIndex: ti,
            tenant,
            factNum: fi,
            obsId: obs.observationId,
          })
        }
      }
    }

    const consolidateLatencies: number[] = []
    let duplicateCommitErrors = 0
    await runBoundedPool(consolidateTasks, CONCURRENCY, async (ct) => {
      const t0 = performance.now()
      const { job } = await engine.jobs.enqueue(ct.tenant, {
        scopeId: 'project:soak',
        jobType: 'soak_consolidate',
        idempotencyKey: `cons_${String(ct.factNum)}`,
        payload: { factNum: ct.factNum },
      })
      const claimed = await engine.jobs.claimNext(ct.tenant, {
        workerId: `soak_worker_${String(ct.factNum % CONCURRENCY)}`,
        jobTypes: ['soak_consolidate'],
        leaseDurationMs: 15_000,
      })
      if (claimed === null) {
        throw new Error('Failed to claim freshly enqueued consolidation job')
      }
      await engine.facts.commitConsolidation(ct.tenant, {
        expectedScopeEpochs: { 'project:soak': 0 },
        jobLease: {
          jobId: claimed.jobId,
          workerId: claimed.leaseOwner ?? 'soak_worker',
          fence: claimed.fence,
        },
        actorId: claimed.leaseOwner ?? 'soak_worker',
        actions: [
          {
            kind: 'new',
            factId: `fact_soak_${String(ct.tenantIndex)}_${String(ct.factNum)}`,
            namespace: 'project:soak',
            cardinality: 'single',
            subjectId: `service_${String(ct.factNum)}`,
            predicate: 'configured_tier',
            value: `tier_${String(ct.factNum % 4)}`,
            epistemicKind: 'observed_fact',
            statement: `Service ${String(ct.factNum)} runs on tier ${String(ct.factNum % 4)}`,
            validFrom: '2026-12-09T00:00:00Z',
            sourceRefs: [{ observationId: ct.obsId }],
            evidenceLinks: [
              {
                parentType: 'observation',
                parentId: ct.obsId,
                parentRevision: 1,
                relation: 'supports',
                originalSourceId: ct.obsId,
                evidenceFamilyId: ct.obsId,
              },
            ],
          },
        ],
      })
      // Verify job idempotency: re-enqueuing same key never creates a second job!
      const dup = await engine.jobs.enqueue(ct.tenant, {
        scopeId: 'project:soak',
        jobType: 'soak_consolidate',
        idempotencyKey: `cons_${String(ct.factNum)}`,
        payload: { factNum: ct.factNum },
      })
      if (dup.created || dup.job.jobId !== job.jobId) {
        duplicateCommitErrors += 1
      }
      consolidateLatencies.push(performance.now() - t0)
    })

    // 4. 90 concurrent mixed BM25 + Final Read Linearization Gate reads verifying zero cross-tenant leaks.
    const readTasks: { readonly tenantIndex: number; readonly tenant: TenantContext; readonly queryIdx: number }[] = []
    for (let ti = 0; ti < TENANT_COUNT; ti += 1) {
      const tenant = tenants[ti]
      if (tenant === undefined) continue
      for (let qi = 0; qi < 30; qi += 1) {
        readTasks.push({ tenantIndex: ti, tenant, queryIdx: qi })
      }
    }

    const readLatencies: number[] = []
    let crossTenantLeaks = 0
    const tenantObsSets = ingestedByTenant.map(list => new Set(list.map(i => i.observationId)))

    await runBoundedPool(readTasks, CONCURRENCY, async (rt) => {
      const targetIdx = (rt.queryIdx * 6) % 200
      const targetToken = `soaktok_t${String(rt.tenantIndex)}_m${String(targetIdx)}`
      const t0 = performance.now()
      const hits = await engine.search.searchBm25(rt.tenant, {
        query: 'PostgreSQL 并发压测标记',
        codeQuery: targetToken,
        scopeIds: ['project:soak'],
        topK: 5,
      })
      const allowedSet = tenantObsSets[rt.tenantIndex]
      for (const h of hits) {
        if (allowedSet === undefined || !allowedSet.has(h.objectId)) {
          crossTenantLeaks += 1
        }
      }
      if (hits.length > 0) {
        const receipt = await engine.readGate.linearizeRead(rt.tenant, {
          queryId: `soak_q_${String(rt.tenantIndex)}_${String(rt.queryIdx)}`,
          scopeSet: ['project:soak'],
          rawQuery: targetToken,
          parsedPlan: { intent: 'soak_read' },
          policyVersion: 'retrieval.v1',
          budget: { memoryTokens: 1000 },
          expectedScopeEpochs: { 'project:soak': 0 },
          candidates: hits.map(h => ({
            objectType: h.objectType,
            objectId: h.objectId,
            objectRevision: h.objectRevision,
            scopeId: h.scopeId,
            bm25Rank: h.rank,
            presented: true,
            presentedTokens: 32,
          })),
        })
        expect(receipt.acceptedPresented.length).toBeGreaterThanOrEqual(1)
      }
      readLatencies.push(performance.now() - t0)
    })

    // 5. Real worker crash simulation + Lease-Reaper recovery timing + 100% stale-fence rejection.
    const crashTenant = tenants[0]
    if (crashTenant === undefined) {
      throw new Error('Missing soak tenant 0')
    }
    const crashedLeases: { readonly jobId: string; readonly workerId: string; readonly fence: number; readonly leasedUntil: Date }[] = []
    for (let i = 0; i < CRASH_JOB_COUNT; i += 1) {
      await engine.jobs.enqueue(crashTenant, {
        scopeId: 'project:soak',
        jobType: 'crash_recovery_probe',
        idempotencyKey: `crash_job_${String(i)}`,
        payload: { idx: i },
        maxAttempts: 4,
      })
      const claimed = await engine.jobs.claimNext(crashTenant, {
        workerId: `crashed_worker_${String(i % 3)}`,
        jobTypes: ['crash_recovery_probe'],
        leaseDurationMs: 150,
      })
      if (claimed !== null && claimed.leasedUntil !== null) {
        crashedLeases.push({
          jobId: claimed.jobId,
          workerId: claimed.leaseOwner ?? 'crashed_worker',
          fence: claimed.fence,
          leasedUntil: claimed.leasedUntil,
        })
      }
    }
    expect(crashedLeases).toHaveLength(CRASH_JOB_COUNT)

    // Wait until PG clock_timestamp() passes the latest crashed lease expiry.
    const latestExpiry = new Date(Math.max(...crashedLeases.map(c => c.leasedUntil.getTime())))
    await waitUntil(async () => {
      const res = await engine.conn.queryUnbound<{ expired: boolean }>(
        'SELECT clock_timestamp() > $1::timestamptz AS expired',
        [latestExpiry],
      )
      return res.rows[0]?.expired === true
    })

    const recoveryStart = performance.now()
    const reaped = await engine.jobs.reapExpiredLeases(crashTenant, 0)
    expect(reaped.requeuedJobIds).toHaveLength(CRASH_JOB_COUNT)

    let recoveredCount = 0
    await runBoundedPool(Array.from({ length: CRASH_JOB_COUNT }, (_, i) => i), 4, async (idx) => {
      const claimed = await engine.jobs.claimNext(crashTenant, {
        workerId: `healthy_worker_${String(idx % 4)}`,
        jobTypes: ['crash_recovery_probe'],
        leaseDurationMs: 15_000,
      })
      if (claimed !== null) {
        await engine.jobs.completeJob(crashTenant, {
          jobId: claimed.jobId,
          workerId: claimed.leaseOwner ?? 'healthy_worker',
          fence: claimed.fence,
        }, { recovered: true })
        recoveredCount += 1
      }
    })
    const crashRecoveryMs = Number((performance.now() - recoveryStart).toFixed(3))
    expect(recoveredCount).toBe(CRASH_JOB_COUNT)

    // Every single returning crashed worker with its old fence MUST be rejected!
    let staleRejections = 0
    for (const stale of crashedLeases) {
      await expect(
        engine.jobs.completeJob(crashTenant, {
          jobId: stale.jobId,
          workerId: stale.workerId,
          fence: stale.fence,
        }),
      ).rejects.toBeInstanceOf(StaleLeaseError)
      staleRejections += 1
    }

    const totalSoakDurationMs = Number((performance.now() - soakWallStart).toFixed(2))
    const storageAfter = await snapshotSchemaStorageBytes(engine)
    const storageDeltaBytes =
      (storageAfter._tracked_total_bytes ?? 0) - (storageBefore._tracked_total_bytes ?? 0)

    const ingestStats = summarizeLatencies(ingestLatencies)
    const bm25IndexStats = summarizeLatencies(bm25IndexLatencies)
    const consolidateStats = summarizeLatencies(consolidateLatencies)
    const readStats = summarizeLatencies(readLatencies)

    expect(ingestTimeouts).toBe(0)
    expect(crossTenantLeaks).toBe(0)
    expect(duplicateCommitErrors).toBe(0)
    expect(staleRejections).toBe(CRASH_JOB_COUNT)

    reportData.soak_and_recovery = {
      frozen_protocol: {
        tenants: TENANT_COUNT,
        sessions_per_tenant: SESSIONS_PER_TENANT,
        total_accumulated_memories: 600,
        total_consolidated_facts: 120,
        total_mixed_reads: 90,
        bounded_worker_concurrency: CONCURRENCY,
        simulated_crashed_jobs: CRASH_JOB_COUNT,
      },
      total_wall_ms: totalSoakDurationMs,
      peak_queue_backlog_pending_jobs: peakPendingJobs,
      peak_undispatched_outbox_events: peakUndispatchedOutbox,
      ingest_latency_ms: ingestStats,
      bm25_projection_latency_ms: bm25IndexStats,
      consolidate_latency_ms: consolidateStats,
      mixed_read_and_gate_latency_ms: readStats,
      timeout_count: ingestTimeouts,
      timeout_rate: ingestTimeouts / 600,
      cross_tenant_leaks: crossTenantLeaks,
      duplicate_commit_errors: duplicateCommitErrors,
      crash_recovery: {
        crashed_jobs: CRASH_JOB_COUNT,
        reaped_jobs: reaped.requeuedJobIds.length,
        recovered_jobs: recoveredCount,
        stale_fence_rejections: staleRejections,
        recovery_time_ms: crashRecoveryMs,
      },
      storage_bytes_before: storageBefore,
      storage_bytes_after: storageAfter,
      storage_growth_delta_bytes: storageDeltaBytes,
      approx_bytes_per_memory: Number((storageDeltaBytes / 600).toFixed(1)),
    }

    reportData.targets_evaluated.push(
      { name: 'soak_ingest_p95_ms', target: '<= 150 ms', measured: ingestStats.p95Ms, met: ingestStats.p95Ms <= 150 },
      { name: 'soak_read_gate_p95_ms', target: '<= 100 ms', measured: readStats.p95Ms, met: readStats.p95Ms <= 100 },
      { name: 'soak_consolidate_p95_ms', target: '<= 200 ms', measured: consolidateStats.p95Ms, met: consolidateStats.p95Ms <= 200 },
      { name: 'soak_timeout_rate', target: '== 0', measured: ingestTimeouts, met: ingestTimeouts === 0 },
      { name: 'soak_zero_cross_tenant_leak', target: '== 0', measured: crossTenantLeaks, met: crossTenantLeaks === 0 },
      { name: 'soak_crash_recovery_ms', target: '<= 2000 ms', measured: crashRecoveryMs, met: crashRecoveryMs <= 2000 },
      { name: 'soak_stale_fence_rejection_100pct', target: '12/12', measured: `${String(staleRejections)}/${String(CRASH_JOB_COUNT)}`, met: staleRejections === CRASH_JOB_COUNT },
    )
  }, 90_000)
})
