/** Deterministic async concurrency-barrier & deletion/backup-restore tests against REAL PostgreSQL. */

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ConflictError,
  DeletionEpochConflictError,
  StaleLeaseError,
  computeSlotKey,
  createPgMemoryEngine,
  lockAndAssertJobLeaseInTx,
} from '../src/index.ts'
import type { PgMemoryEngine } from '../src/index.ts'
import {
  createIsolatedTestDatabase,
  createLatch,
  createMigratedTestEngine,
  createTestTenant,
  getTestPgConfig,
  makeUnitBasisVector,
  waitUntil,
} from './helpers/pg-test-env.ts'

const execFileAsync = promisify(execFile)
const INFRA_DIR = resolve(import.meta.dirname, '../../../../memory-system/infra')

describe('Real PostgreSQL Deterministic Concurrency-Barrier & Deletion Invariants', () => {
  let engine: PgMemoryEngine

  beforeAll(async () => {
    engine = await createMigratedTestEngine()
  })

  afterAll(async () => {
    await engine.close()
  })

  it('Barrier 1: serializes concurrent NEW into an empty single-value slot_key and enforces btree_gist second line of defense', async () => {
    const tenant = createTestTenant('conc_new')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:db', namespaceKind: 'project' })

    const obs = await engine.observations.ingest(tenant, {
      namespace: 'project:db',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'e1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Conflicting preference race',
      enqueueSegmentation: false,
    })

    const txAHeldLock = createLatch()
    const releaseTxA = createLatch()
    let txBStarted = false

    const txAPromise = engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:db': 0 },
      actorId: 'worker_A',
      actions: [
        {
          kind: 'new',
          factId: 'fact_worker_a_pg',
          namespace: 'project:db',
          cardinality: 'single',
          subjectId: 'proj',
          predicate: 'target_database',
          value: 'PostgreSQL',
          qualifiers: { env: 'staging' },
          epistemicKind: 'decision',
          statement: 'Use PostgreSQL',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [{ observationId: obs.observation.observationId }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: obs.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obs.observation.observationId,
              evidenceFamilyId: obs.observation.observationId,
            },
          ],
          onConflictValue: 'reject',
        },
      ],
      hooks: {
        afterAdvisoryLock: async () => {
          txAHeldLock.release()
          await releaseTxA.promise
        },
      },
    })

    // Wait deterministically until Tx A owns the slot advisory lock.
    await txAHeldLock.promise

    // Launch Tx B concurrently targeting the EXACT SAME empty slot with a conflicting value.
    const txBPromise = engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:db': 0 },
      actorId: 'worker_B',
      actions: [
        {
          kind: 'new',
          factId: 'fact_worker_b_mysql',
          namespace: 'project:db',
          cardinality: 'single',
          subjectId: 'proj',
          predicate: 'target_database',
          value: 'MySQL',
          qualifiers: { env: 'staging' },
          epistemicKind: 'decision',
          statement: 'Use MySQL',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [{ observationId: obs.observation.observationId }],
          evidenceLinks: [],
          onConflictValue: 'reject',
        },
      ],
      hooks: {
        afterScopeLock: async () => {
          txBStarted = true
        },
      },
    })

    // Verify Tx B actually reaches PostgreSQL and blocks waiting on the advisory lock!
    await waitUntil(async () => {
      if (!txBStarted) return false
      const locks = await engine.conn.queryUnbound<{ waiting: string }>(
        'SELECT COUNT(*) AS waiting FROM pg_locks WHERE locktype = \'advisory\' AND granted = false',
      )
      return Number(locks.rows[0]?.waiting ?? '0') >= 1
    })

    // Release Tx A -> Tx A commits PostgreSQL; Tx B acquires lock, re-checks, and MUST fail 409 Conflict!
    releaseTxA.release()
    const resA = await txAPromise
    expect(resA.results[0]?.factId).toBe('fact_worker_a_pg')
    await expect(txBPromise).rejects.toBeInstanceOf(ConflictError)

    const slotKey = computeSlotKey({
      tenantId: tenant.tenantId,
      namespace: 'project:db',
      subjectId: 'proj',
      predicate: 'target_database',
      qualifiers: { env: 'staging' },
    })
    const facts = await engine.facts.listSlotFacts(tenant, 'project:db', slotKey)
    expect(facts).toHaveLength(1)
    expect(facts[0]?.value).toBe('PostgreSQL')

    // Second line of defense: bypass advisory lock via direct SQL insert -> btree_gist MUST reject (23P01)!
    await expect(
      engine.conn.withTenantTransaction(tenant, async (client) => {
        await client.query(
          `INSERT INTO memory.fact_versions (
             tenant_id, namespace, fact_id, revision, slot_key, proposition_key,
             cardinality, subject_id, predicate, value, qualifiers, polarity,
             epistemic_kind, epistemic_status, statement, valid_from
           )
           VALUES ($1, 'project:db', 'fact_bypass_gist', 1, $2, 'prop_bypass',
                   'single', 'proj', 'target_database', '"Oracle"'::jsonb, '{"env":"staging"}'::jsonb, 'positive',
                   'decision', 'supported', 'Bypass attempt', '2026-12-09T01:00:00Z')`,
          [tenant.tenantId, slotKey],
        )
      }),
    ).rejects.toMatchObject({ code: '23P01', constraint: 'fact_versions_single_slot_valid_excl' })
  })

  it('Barrier 2: serializes concurrent duplicate ingestion (1 authoritative row) and returns 409 on content mismatch (IN-01)', async () => {
    const tenant = createTestTenant('conc_ingest')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:in', namespaceKind: 'project' })

    const txAHoldsSourceLock = createLatch()
    const releaseTxA = createLatch()
    let txBEntered = false

    const payload = {
      namespace: 'project:in',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'webhook_gh',
      sourceEventId: 'delivery_42',
      speakerId: 'u1',
      speakerRole: 'user' as const,
      sourceKind: 'direct_statement' as const,
      content: 'Exact payload content with 0.001 precision and NOT negated.',
    }

    const txA = engine.observations.ingest(tenant, payload, {
      afterAdvisoryLock: async () => {
        txAHoldsSourceLock.release()
        await releaseTxA.promise
      },
    })
    await txAHoldsSourceLock.promise

    const txB = engine.observations.ingest(tenant, payload, {
      afterScopeLock: async () => {
        txBEntered = true
      },
    })

    await waitUntil(async () => {
      if (!txBEntered) return false
      const locks = await engine.conn.queryUnbound<{ waiting: string }>(
        'SELECT COUNT(*) AS waiting FROM pg_locks WHERE locktype = \'advisory\' AND granted = false',
      )
      return Number(locks.rows[0]?.waiting ?? '0') >= 1
    })

    releaseTxA.release()
    const [rA, rB] = await Promise.all([txA, txB])

    expect(rA.deduplicated).toBe(false)
    expect(rB.deduplicated).toBe(true)
    expect(rB.observation.observationId).toBe(rA.observation.observationId)
    expect(rB.observation.seq).toBe(rA.observation.seq)

    const allObs = await engine.observations.listBySession(tenant, payload.namespace, 's1')
    expect(allObs).toHaveLength(1)

    // Same (source_id, source_event_id) with DIFFERENT content MUST fail 409 Conflict!
    await expect(
      engine.observations.ingest(tenant, {
        ...payload,
        content: 'TAMPERED content for same source event id',
      }),
    ).rejects.toBeInstanceOf(ConflictError)

    // Authoritative content remains untouched.
    const afterConflict = await engine.observations.getById(tenant, rA.observation.observationId)
    expect(afterConflict?.content).toBe(payload.content)
  })

  it('Barrier 3: rejects stale/expired worker commits via clock_timestamp() and fence checks before & after lease reaper', async () => {
    const tenant = createTestTenant('lease_fence')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:jobs', namespaceKind: 'project' })

    const { job } = await engine.jobs.enqueue(tenant, {
      scopeId: 'project:jobs',
      jobType: 'consolidate',
      idempotencyKey: 'ep_lease_1',
      payload: { episodeId: 'ep_1' },
      maxAttempts: 3,
    })

    // Worker A claims job with a short 120ms lease (fence becomes 1).
    const claimedA = await engine.jobs.claimNext(tenant, {
      workerId: 'worker_A',
      jobTypes: ['consolidate'],
      leaseDurationMs: 120,
    })
    expect(claimedA?.jobId).toBe(job.jobId)
    expect(claimedA?.fence).toBe(1)

    // Wait deterministically until PostgreSQL server clock_timestamp() passes leased_until.
    await waitUntil(async () => {
      const res = await engine.conn.queryUnbound<{ expired: boolean }>(
        'SELECT clock_timestamp() > $1::timestamptz AS expired',
        [claimedA?.leasedUntil],
      )
      return res.rows[0]?.expired === true
    })

    // Case 3a: EVEN BEFORE reaper runs, Worker A's commit is rejected because leased_until <= clock_timestamp()!
    await expect(
      engine.facts.commitConsolidation(tenant, {
        expectedScopeEpochs: { 'project:jobs': 0 },
        jobLease: { jobId: job.jobId, workerId: 'worker_A', fence: 1 },
        actorId: 'worker_A',
        actions: [
          {
            kind: 'new',
            factId: 'fact_stale_expired',
            namespace: 'project:jobs',
            cardinality: 'single',
            subjectId: 's',
            predicate: 'p',
            value: 'stale',
            epistemicKind: 'observed_fact',
            statement: 'Stale commit must not land',
            validFrom: '2026-12-09T00:00:00Z',
            sourceRefs: [],
            evidenceLinks: [],
          },
        ],
      }),
    ).rejects.toBeInstanceOf(StaleLeaseError)

    // Case 3b: Lease reaper reclaims expired job (incrementing fence to 2) and Worker B claims (fence = 3).
    const reaped = await engine.jobs.reapExpiredLeases(tenant, 0)
    expect(reaped.requeuedJobIds).toContain(job.jobId)

    const claimedB = await engine.jobs.claimNext(tenant, {
      workerId: 'worker_B',
      jobTypes: ['consolidate'],
      leaseDurationMs: 30_000,
    })
    expect(claimedB?.jobId).toBe(job.jobId)
    expect(claimedB?.fence).toBeGreaterThan(1)
    expect(claimedB?.leaseOwner).toBe('worker_B')

    // Worker A returning with old fence=1 is still rejected!
    await expect(
      engine.jobs.completeJob(tenant, { jobId: job.jobId, workerId: 'worker_A', fence: 1 }),
    ).rejects.toBeInstanceOf(StaleLeaseError)

    // Case 3c (same-worker split-brain fence test): SAME worker_A re-claims after lease expiry
    // so status='running', lease_owner='worker_A', AND leased_until > clock_timestamp() ALL match,
    // proving ONLY the fence equality check rejects a delayed old RPC carrying fence=1!
    const { job: sameWorkerJob } = await engine.jobs.enqueue(tenant, {
      scopeId: 'project:jobs',
      jobType: 'consolidate',
      idempotencyKey: 'ep_same_worker_fence',
      payload: { episodeId: 'ep_same_worker' },
      maxAttempts: 4,
    })
    const firstClaim = await engine.jobs.claimNext(tenant, {
      workerId: 'worker_A',
      jobTypes: ['consolidate'],
      leaseDurationMs: 120,
    })
    expect(firstClaim?.jobId).toBe(sameWorkerJob.jobId)
    expect(firstClaim?.fence).toBe(1)

    await waitUntil(async () => {
      const res = await engine.conn.queryUnbound<{ expired: boolean }>(
        'SELECT clock_timestamp() > $1::timestamptz AS expired',
        [firstClaim?.leasedUntil],
      )
      return res.rows[0]?.expired === true
    })

    const reapedSame = await engine.jobs.reapExpiredLeases(tenant, 0)
    expect(reapedSame.requeuedJobIds).toContain(sameWorkerJob.jobId)

    const secondClaimSameWorker = await engine.jobs.claimNext(tenant, {
      workerId: 'worker_A',
      jobTypes: ['consolidate'],
      leaseDurationMs: 30_000,
    })
    expect(secondClaimSameWorker?.jobId).toBe(sameWorkerJob.jobId)
    expect(secondClaimSameWorker?.leaseOwner).toBe('worker_A')
    expect(secondClaimSameWorker?.fence).toBeGreaterThan(1)

    // Direct lockAndAssertJobLeaseInTx check (unmasked by markJobSucceededInTx) + full commit check:
    // delayed old RPC from the SAME worker_A with stale fence=1 MUST be rejected by fence check alone!
    await expect(
      engine.conn.withTenantTransaction(tenant, async (client) => {
        await lockAndAssertJobLeaseInTx(client, tenant.tenantId, {
          jobId: sameWorkerJob.jobId,
          workerId: 'worker_A',
          fence: 1,
        })
      }),
    ).rejects.toBeInstanceOf(StaleLeaseError)

    await expect(
      engine.facts.commitConsolidation(tenant, {
        expectedScopeEpochs: { 'project:jobs': 0 },
        jobLease: { jobId: sameWorkerJob.jobId, workerId: 'worker_A', fence: 1 },
        actorId: 'worker_A',
        actions: [
          {
            kind: 'new',
            factId: 'fact_same_worker_stale_fence',
            namespace: 'project:jobs',
            cardinality: 'single',
            subjectId: 's_same',
            predicate: 'p_same',
            value: 'stale_rpc',
            epistemicKind: 'observed_fact',
            statement: 'Delayed same-worker RPC with stale fence must not land',
            validFrom: '2026-12-09T00:00:00Z',
            sourceRefs: [],
            evidenceLinks: [],
          },
        ],
      }),
    ).rejects.toBeInstanceOf(StaleLeaseError)
    expect(await engine.facts.getFactHistory(tenant, 'fact_same_worker_stale_fence')).toHaveLength(0)

    // Same worker_A committing with its current active fence succeeds cleanly.
    await engine.jobs.completeJob(tenant, {
      jobId: sameWorkerJob.jobId,
      workerId: 'worker_A',
      fence: secondClaimSameWorker?.fence ?? 0,
    })

    // Worker B with current valid fence commits cleanly!
    const commitB = await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:jobs': 0 },
      jobLease: { jobId: job.jobId, workerId: 'worker_B', fence: claimedB?.fence ?? 0 },
      actorId: 'worker_B',
      actions: [
        {
          kind: 'new',
          factId: 'fact_fresh_worker_b',
          namespace: 'project:jobs',
          cardinality: 'single',
          subjectId: 's',
          predicate: 'p',
          value: 'fresh',
          epistemicKind: 'observed_fact',
          statement: 'Fresh Worker B fact',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [],
          evidenceLinks: [],
        },
      ],
    })
    expect(commitB.results[0]?.factId).toBe('fact_fresh_worker_b')
    expect((await engine.jobs.getJob(tenant, job.jobId))?.status).toBe('succeeded')
    expect(await engine.facts.getFactHistory(tenant, 'fact_stale_expired')).toHaveLength(0)
  })

  it('Barrier 4: serializes Consolidation (FOR SHARE) vs Deletion (FOR UPDATE) in BOTH lock orderings', async () => {
    // --- Ordering 4a: Deletion locks scope_state FOR UPDATE first -> stale consolidation rejected! ---
    const tenantA = createTestTenant('del_first')
    await engine.scopes.ensureScope(tenantA, { scopeId: 'project:race', namespaceKind: 'project' })
    const obsA = await engine.observations.ingest(tenantA, {
      namespace: 'project:race',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'r1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Private message to delete',
      enqueueSegmentation: false,
    })

    const delLockedScope = createLatch()
    const releaseDel = createLatch()

    const delPromise = engine.deletion.executeDeletion(tenantA, {
      authorizedRequestId: 'req_del_4a',
      targets: [
        {
          scopeId: 'project:race',
          targetType: 'observation',
          targetId: obsA.observation.observationId,
        },
      ],
      hooks: {
        afterScopeLock: async () => {
          delLockedScope.release()
          await releaseDel.promise
        },
      },
    })
    await delLockedScope.promise

    // Consolidation snapshot was taken at deletion_epoch = 0 BEFORE deletion ran!
    const staleConsPromise = engine.facts.commitConsolidation(tenantA, {
      expectedScopeEpochs: { 'project:race': 0 },
      actorId: 'stale_worker',
      requiredSources: [{ objectType: 'observation', objectId: obsA.observation.observationId }],
      actions: [
        {
          kind: 'new',
          factId: 'fact_zombie_4a',
          namespace: 'project:race',
          cardinality: 'single',
          subjectId: 'u1',
          predicate: 'secret',
          value: 'must_not_land',
          epistemicKind: 'reported_fact',
          statement: 'Zombie derived fact',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [{ observationId: obsA.observation.observationId }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: obsA.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obsA.observation.observationId,
              evidenceFamilyId: obsA.observation.observationId,
            },
          ],
        },
      ],
    })

    // Confirm consolidation is actually blocked waiting for scope_state FOR SHARE behind Deletion's FOR UPDATE!
    await waitUntil(async () => {
      const res = await engine.conn.queryUnbound<{ waiting: string }>(
        'SELECT COUNT(*) AS waiting FROM pg_locks WHERE locktype = \'tuple\' AND granted = false',
      )
      const waitTx = await engine.conn.queryUnbound<{ waiting: string }>(
        'SELECT COUNT(*) AS waiting FROM pg_locks WHERE locktype = \'transactionid\' AND granted = false',
      )
      return Number(res.rows[0]?.waiting ?? '0') >= 1 || Number(waitTx.rows[0]?.waiting ?? '0') >= 1
    })

    releaseDel.release()
    await delPromise
    await expect(staleConsPromise).rejects.toBeInstanceOf(DeletionEpochConflictError)
    expect(await engine.facts.getFactHistory(tenantA, 'fact_zombie_4a')).toHaveLength(0)

    // --- Ordering 4b: Consolidation locks scope_state FOR SHARE first -> commits, THEN Deletion unblocks and purges derived fact! ---
    const tenantB = createTestTenant('cons_first')
    await engine.scopes.ensureScope(tenantB, { scopeId: 'project:race', namespaceKind: 'project' })
    const obsB = await engine.observations.ingest(tenantB, {
      namespace: 'project:race',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'r2',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Message committed just before deletion',
      enqueueSegmentation: false,
    })

    const consLockedScope = createLatch()
    const releaseCons = createLatch()

    const consBPromise = engine.facts.commitConsolidation(tenantB, {
      expectedScopeEpochs: { 'project:race': 0 },
      actorId: 'fast_worker',
      actions: [
        {
          kind: 'new',
          factId: 'fact_derived_4b',
          namespace: 'project:race',
          cardinality: 'single',
          subjectId: 'u1',
          predicate: 'secret',
          value: 'committed_first_then_purged',
          epistemicKind: 'reported_fact',
          statement: 'Derived before deletion acquired lock',
          validFrom: '2026-12-09T00:00:00Z',
          recordedAt: '2099-01-01T00:00:00Z',
          sourceRefs: [{ observationId: obsB.observation.observationId }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: obsB.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obsB.observation.observationId,
              evidenceFamilyId: obsB.observation.observationId,
            },
          ],
        },
      ],
      hooks: {
        afterScopeLock: async () => {
          consLockedScope.release()
          await releaseCons.promise
        },
      },
    })
    await consLockedScope.promise

    const delBPromise = engine.deletion.executeDeletion(tenantB, {
      authorizedRequestId: 'req_del_4b',
      targets: [
        {
          scopeId: 'project:race',
          targetType: 'observation',
          targetId: obsB.observation.observationId,
        },
      ],
    })

    // Confirm Deletion blocks waiting on Consolidation's FOR SHARE lock!
    await waitUntil(async () => {
      const waitTx = await engine.conn.queryUnbound<{ waiting: string }>(
        'SELECT COUNT(*) AS waiting FROM pg_locks WHERE locktype = \'transactionid\' AND granted = false',
      )
      return Number(waitTx.rows[0]?.waiting ?? '0') >= 1
    })

    releaseCons.release()
    const consBRes = await consBPromise
    expect(consBRes.results[0]?.factId).toBe('fact_derived_4b')

    const delBReceipt = await delBPromise
    expect(delBReceipt.status).toBe('completed')
    expect(delBReceipt.purgedCounts.facts).toBeGreaterThanOrEqual(1)

    // Verify the fact committed right before deletion was seen and purged by D_closure!
    const purgedHistory = await engine.facts.getFactHistory(tenantB, 'fact_derived_4b')
    expect(purgedHistory[0]?.retentionStatus).toBe('purged')
    expect(purgedHistory[0]?.statement).toBe('[PURGED]')

    // --- Ordering 4c: Scope deletion_epoch check independent of source tombstones! ---
    // Delete an UNRELATED record (obs_deleted) in the same scope to bump deletion_epoch 0 -> 1,
    // while a stale consolidation (snapshot at epoch 0) cites ONLY clean non-deleted obs_clean
    // (guarding against deleted-prior contamination). MUST fail strictly on DeletionEpochConflictError!
    const tenantC = createTestTenant('epoch_only')
    await engine.scopes.ensureScope(tenantC, { scopeId: 'project:epoch', namespaceKind: 'project' })
    const obsClean = await engine.observations.ingest(tenantC, {
      namespace: 'project:epoch',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'clean_1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Clean surviving observation',
      enqueueSegmentation: false,
    })
    const obsUnrelated = await engine.observations.ingest(tenantC, {
      namespace: 'project:epoch',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'unrelated_1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Unrelated observation deleted in the same scope',
      enqueueSegmentation: false,
    })

    // Deleting obsUnrelated bumps project:epoch deletion_epoch from 0 -> 1 without tombstoning obsClean.
    await engine.deletion.executeDeletion(tenantC, {
      authorizedRequestId: 'req_del_4c_unrelated',
      targets: [
        {
          scopeId: 'project:epoch',
          targetType: 'observation',
          targetId: obsUnrelated.observation.observationId,
        },
      ],
    })

    await expect(
      engine.facts.commitConsolidation(tenantC, {
        expectedScopeEpochs: { 'project:epoch': 0 },
        actorId: 'stale_prior_worker',
        requiredSources: [{ objectType: 'observation', objectId: obsClean.observation.observationId }],
        actions: [
          {
            kind: 'new',
            factId: 'fact_stale_epoch_only',
            namespace: 'project:epoch',
            cardinality: 'single',
            subjectId: 'proj',
            predicate: 'stale_epoch_guard',
            value: 'must_reject',
            epistemicKind: 'reported_fact',
            statement: 'Stale snapshot citing only clean obs must still fail on epoch bump',
            validFrom: '2026-12-09T00:00:00Z',
            sourceRefs: [{ observationId: obsClean.observation.observationId }],
            evidenceLinks: [
              {
                parentType: 'observation',
                parentId: obsClean.observation.observationId,
                parentRevision: 1,
                relation: 'supports',
                originalSourceId: obsClean.observation.observationId,
                evidenceFamilyId: obsClean.observation.observationId,
              },
            ],
          },
        ],
      }),
    ).rejects.toBeInstanceOf(DeletionEpochConflictError)
    expect(await engine.facts.getFactHistory(tenantC, 'fact_stale_epoch_only')).toHaveLength(0)
  })

  it('Barrier 5: blocks derived candidates during active read-barrier and removes items deleted mid-render in Final Read Linearization Gate', async () => {
    const tenant = createTestTenant('read_gate')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:rg', namespaceKind: 'project' })

    const obs = await engine.observations.ingest(tenant, {
      namespace: 'project:rg',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'rg1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Sensitive credential note',
      enqueueSegmentation: false,
    })

    await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:rg': 0 },
      actorId: 'w1',
      actions: [
        {
          kind: 'new',
          factId: 'fact_rg_1',
          namespace: 'project:rg',
          cardinality: 'single',
          subjectId: 'proj',
          predicate: 'token_hint',
          value: 'secret_hint',
          epistemicKind: 'reported_fact',
          statement: 'Secret hint',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [{ observationId: obs.observation.observationId }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: obs.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obs.observation.observationId,
              evidenceFamilyId: obs.observation.observationId,
            },
          ],
        },
      ],
    })

    // Phase 1 deletion sets active read_barrier_until (simulating deletion mid-render before closure finishes!).
    const phase1Receipt = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'req_rg_barrier',
      targets: [
        { scopeId: 'project:rg', targetType: 'observation', targetId: obs.observation.observationId },
      ],
      stopAfterTombstonePhase: true,
    })
    expect(phase1Receipt.status).toBe('tombstoned')

    // Read Linearization Gate runs while barrier is active: MUST drop derived fact and surface gap!
    const gateRes = await engine.readGate.linearizeRead(tenant, {
      queryId: 'q_barrier_1',
      scopeSet: ['project:rg'],
      rawQuery: 'What is the token hint?',
      parsedPlan: { intent: 'fact_lookup' },
      policyVersion: 'retrieval.v1',
      budget: { memoryTokens: 2000 },
      expectedScopeEpochs: { 'project:rg': 0 },
      candidates: [
        {
          objectType: 'fact',
          objectId: 'fact_rg_1',
          objectRevision: 1,
          scopeId: 'project:rg',
          bm25Rank: 1,
          denseRank: 1,
          rrfRank: 1,
          presented: true,
          presentedTokens: 40,
          mandatoryEvidenceSlot: 'token_hint',
          lineageSources: [{ objectType: 'observation', objectId: obs.observation.observationId }],
        },
      ],
    })

    expect(gateRes.readBarrierTriggered).toBe(true)
    expect(gateRes.acceptedPresented).toHaveLength(0)
    expect(gateRes.filteredOut).toHaveLength(1)
    expect(gateRes.filteredOut[0]?.reason).toBe('read_barrier_active')
    expect(gateRes.unresolvedGaps).toContain('token_hint:read_barrier_active')

    // Finalize closure (lifts read barrier); subsequent read STILL blocks fact because it is purged/tombstoned!
    await engine.deletion.finalizeDeletionClosure(tenant, phase1Receipt.receiptId)
    const gateAfterPurge = await engine.readGate.linearizeRead(tenant, {
      queryId: 'q_after_purge',
      scopeSet: ['project:rg'],
      rawQuery: 'What is the token hint?',
      parsedPlan: { intent: 'fact_lookup' },
      policyVersion: 'retrieval.v1',
      budget: { memoryTokens: 2000 },
      candidates: [
        {
          objectType: 'fact',
          objectId: 'fact_rg_1',
          objectRevision: 1,
          scopeId: 'project:rg',
          presented: true,
          presentedTokens: 40,
          mandatoryEvidenceSlot: 'token_hint',
        },
      ],
    })
    expect(gateAfterPurge.readBarrierTriggered).toBe(false)
    expect(gateAfterPurge.acceptedPresented).toHaveLength(0)
    expect(gateAfterPurge.filteredOut[0]?.reason).toBe('retention_purged')
    expect(gateAfterPurge.unresolvedGaps).toContain('token_hint:retention_purged')
  })

  it('chooses the ranked presentation when a required log revision is no longer live', async () => {
    const tenant = createTestTenant('log_read_scope')
    const scopeId = 'project:log'
    await engine.scopes.ensureScope(tenant, { scopeId, namespaceKind: 'project' })

    const [one, two] = await Promise.all(['first', 'second'].map(id => engine.v3.upsertMentalModel(tenant, {
      modelId: id,
      namespace: scopeId,
      modelKey: `obslog:${id}`,
      modelKind: 'timeline',
      title: id,
      content: id,
      sourceFactIds: [],
      sourceMemcellIds: [],
      sourceObservationIds: [],
      version: 1,
      dirty: false,
      contentHash: id,
      embeddingSpaceId: '',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })))
    if (one === undefined || two === undefined) throw new Error('Expected two stored log revisions')
    const request = {
      queryId: 'complete_log',
      scopeSet: [scopeId],
      rawQuery: 'What happened?',
      parsedPlan: {},
      policyVersion: 'retrieval.v1',
      budget: {},
      candidates: [],
      mentalModels: [
        {
          key: 'one', modelId: one.modelId, scopeId, requiredRevision: one.version,
          requiredForCompletePresentation: true, presented: true, presentedIfLogUnavailable: false,
        },
        { key: 'two', modelId: two.modelId, scopeId, requiredRevision: two.version, presented: true, presentedIfLogUnavailable: true },
      ],
    }
    const admitted = await engine.readGate.linearizeRead(tenant, request)
    expect(admitted.mentalModels).toEqual({ presentedKeys: ['one', 'two'], rejectedKeys: [], usedFallback: false })

    const stale = await engine.readGate.linearizeRead(tenant, {
      ...request,
      queryId: 'stale_log',
      mentalModels: request.mentalModels.map(model =>
        model.key === 'one' ? { ...model, requiredRevision: model.requiredRevision + 1 } : model,
      ),
    })
    expect(stale.mentalModels).toEqual({ presentedKeys: ['two'], rejectedKeys: ['one'], usedFallback: true })
    const staleRanked = await engine.readGate.linearizeRead(tenant, {
      ...request,
      queryId: 'stale_ranked',
      mentalModels: request.mentalModels.map(model =>
        model.key === 'two' ? { ...model, requiredRevision: model.requiredRevision + 1 } : model,
      ),
    })
    expect(staleRanked.mentalModels).toEqual({ presentedKeys: ['one'], rejectedKeys: ['two'], usedFallback: false })
  })

  it('Barrier 6: tracks contiguous projection watermark prefix and NEVER advances past failed position 41', async () => {
    const tenant = createTestTenant('proj_gap')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:wm', namespaceKind: 'project' })

    // Advance positions 1..40 cleanly.
    for (let p = 1; p <= 40; p += 1) {
      await engine.projections.recordPositionOutcome(tenant, {
        indexName: 'bm25',
        scopeId: 'project:wm',
        position: p,
        outcome: 'applied',
      })
    }
    expect((await engine.projections.getOffset(tenant, 'bm25', 'project:wm'))?.contiguousPosition).toBe(40)

    // Position 41 fails; positions 42 (applied) and 43 (noop) succeed out-of-order.
    await engine.projections.recordPositionOutcome(tenant, {
      indexName: 'bm25',
      scopeId: 'project:wm',
      position: 41,
      outcome: 'failed',
      errorMessage: 'transient_index_timeout',
    })
    await engine.projections.recordPositionOutcome(tenant, {
      indexName: 'bm25',
      scopeId: 'project:wm',
      position: 42,
      outcome: 'applied',
    })
    const duringGap = await engine.projections.recordPositionOutcome(tenant, {
      indexName: 'bm25',
      scopeId: 'project:wm',
      position: 43,
      outcome: 'noop',
    })

    // CRITICAL INVARIANT: contiguous watermark MUST remain at 40, NOT MAX(position)=43!
    expect(duringGap.contiguousPosition).toBe(40)
    expect(duringGap.completedPositions).toEqual([42, 43])
    expect(duringGap.failedPositions).toEqual([41])

    // Once position 41 succeeds on retry, contiguous watermark jumps cleanly to 43!
    const healed = await engine.projections.recordPositionOutcome(tenant, {
      indexName: 'bm25',
      scopeId: 'project:wm',
      position: 41,
      outcome: 'applied',
    })
    expect(healed.contiguousPosition).toBe(43)
    expect(healed.completedPositions).toEqual([])
    expect(healed.failedPositions).toEqual([])
  })

  it('Barrier 7: segmentation job key (scope, session_id, target_seq) allows round 2 after round 1 succeeds', async () => {
    const tenant = createTestTenant('seg_key')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:seg', namespaceKind: 'project' })

    // Round 1 ingest -> creates segment job for seq 1, claim & succeed it.
    const r1 = await engine.observations.ingest(tenant, {
      namespace: 'project:seg',
      ownerId: 'u1',
      sessionId: 'sess_rounds',
      sourceId: 'chat',
      sourceEventId: 'm1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Round 1 message',
    })
    expect(r1.segmentationIdempotencyKey).toBe('segment:project:seg:sess_rounds:seq:1')
    const job1 = await engine.jobs.claimNext(tenant, {
      workerId: 'seg_worker',
      jobTypes: ['segment'],
      leaseDurationMs: 10_000,
    })
    expect(job1?.jobId).toBe(r1.segmentationJobId)
    await engine.jobs.completeJob(tenant, {
      jobId: job1?.jobId ?? '',
      workerId: 'seg_worker',
      fence: job1?.fence ?? 0,
    })

    // Round 2 ingest in the SAME (scope, session) -> MUST create a distinct claimable job for seq 2!
    const r2 = await engine.observations.ingest(tenant, {
      namespace: 'project:seg',
      ownerId: 'u1',
      sessionId: 'sess_rounds',
      sourceId: 'chat',
      sourceEventId: 'm2',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Round 2 message',
    })
    expect(r2.segmentationIdempotencyKey).toBe('segment:project:seg:sess_rounds:seq:2')
    expect(r2.segmentationJobId).not.toBe(r1.segmentationJobId)

    const job2 = await engine.jobs.claimNext(tenant, {
      workerId: 'seg_worker',
      jobTypes: ['segment'],
      leaseDurationMs: 10_000,
    })
    expect(job2?.jobId).toBe(r2.segmentationJobId)
    expect(job2?.payload.targetSeq).toBe(2)
  })

  it('Barrier 8: locks feedback idempotency check and replays corrected review revisions from checkpoint without double-reinforcing', async () => {
    const tenant = createTestTenant('fb_replay')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:fb', namespaceKind: 'project' })

    await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:fb': 0 },
      actorId: 'w1',
      actions: [
        {
          kind: 'new',
          factId: 'fact_fb_1',
          namespace: 'project:fb',
          cardinality: 'single',
          subjectId: 'proj',
          predicate: 'style',
          value: 'concise',
          epistemicKind: 'reported_fact',
          statement: 'Prefer concise style',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [],
          evidenceLinks: [],
        },
      ],
    })

    // 1. Concurrent duplicate delivery of (fb_1, rev 1) using deterministic advisory lock barrier.
    const fbLockHeld = createLatch()
    const releaseFbA = createLatch()
    const t1 = '2026-12-09T10:00:00Z'
    const t2 = '2026-12-10T10:00:00Z'

    const fbPayload1 = {
      feedbackId: 'fb_1',
      revision: 1,
      scopeId: 'project:fb',
      taskRunId: 'run_1',
      sourceType: 'user_explicit',
      taskOutcome: 'success' as const,
      occurredAt: t1,
      utilityItems: [
        {
          memoryType: 'fact' as const,
          memoryId: 'fact_fb_1',
          taskFamily: 'coding',
          environmentVersion: 'v1',
          reward: 1.0,
          learningRate: 0.5,
        },
      ],
      reviewItems: [
        {
          reviewId: 'rev_A',
          memoryType: 'fact' as const,
          memoryId: 'fact_fb_1',
          rating: 3 as const,
          reviewedAt: t1,
          algorithmFingerprint: 'fsrs6-test',
        },
      ],
    }

    const fbA = engine.feedback.applyFeedback(tenant, {
      ...fbPayload1,
      hooks: {
        afterAdvisoryLock: async () => {
          fbLockHeld.release()
          await releaseFbA.promise
        },
      },
    })
    await fbLockHeld.promise

    const fbB = engine.feedback.applyFeedback(tenant, fbPayload1)
    await waitUntil(async () => {
      const locks = await engine.conn.queryUnbound<{ waiting: string }>(
        'SELECT COUNT(*) AS waiting FROM pg_locks WHERE locktype = \'advisory\' AND granted = false',
      )
      return Number(locks.rows[0]?.waiting ?? '0') >= 1
    })

    releaseFbA.release()
    await expect(Promise.all([fbA, fbB])).resolves.toMatchObject([
      { alreadyProcessed: false },
      { alreadyProcessed: true },
    ])

    // 2. Apply second chronological review rev_B (rating 4 at T2).
    await engine.feedback.applyFeedback(tenant, {
      feedbackId: 'fb_2',
      revision: 1,
      scopeId: 'project:fb',
      taskRunId: 'run_2',
      sourceType: 'user_explicit',
      taskOutcome: 'success',
      occurredAt: t2,
      utilityItems: [
        {
          memoryType: 'fact',
          memoryId: 'fact_fb_1',
          taskFamily: 'coding',
          environmentVersion: 'v1',
          reward: 1.0,
          learningRate: 0.5,
        },
      ],
      reviewItems: [
        {
          reviewId: 'rev_B',
          memoryType: 'fact',
          memoryId: 'fact_fb_1',
          rating: 4,
          reviewedAt: t2,
          algorithmFingerprint: 'fsrs6-test',
        },
      ],
    })

    // 3. Correct fb_1 (revision 2) changing rev_A rating 3 -> 1 at the EXACT SAME timestamp T1
    //    and changing reward 1.0 -> -1.0! Must replace rev_A active revision and replay [T1:1, T2:4]
    //    so total active reviewCount is strictly 2 (NEVER 3!).
    const corrected = await engine.feedback.applyFeedback(tenant, {
      feedbackId: 'fb_1',
      revision: 2,
      scopeId: 'project:fb',
      taskRunId: 'run_1',
      supersedesFeedbackId: 'fb_1',
      supersedesRevision: 1,
      sourceType: 'user_correction',
      taskOutcome: 'failure',
      occurredAt: t1,
      explicitCorrection: {
        targetFactId: 'fact_fb_1',
        correctionEvidence: { note: 'style was wrong on run 1' },
      },
      utilityItems: [
        {
          memoryType: 'fact',
          memoryId: 'fact_fb_1',
          taskFamily: 'coding',
          environmentVersion: 'v1',
          reward: -1.0,
          learningRate: 0.5,
        },
      ],
      reviewItems: [
        {
          reviewId: 'rev_A',
          memoryType: 'fact',
          memoryId: 'fact_fb_1',
          rating: 1,
          reviewedAt: t1,
          algorithmFingerprint: 'fsrs6-test',
        },
      ],
    })
    expect(corrected.revalidationJobId).not.toBeNull()
    expect(corrected.reviewsReplayed).toBe(2)

    const activeReviews = await engine.feedback.listReviewHistory(tenant, 'fact', 'fact_fb_1', true)
    expect(activeReviews).toHaveLength(2)
    expect(activeReviews[0]?.reviewId).toBe('rev_A')
    expect(activeReviews[0]?.revision).toBe(2)
    expect(activeReviews[0]?.rating).toBe(1)
    expect(activeReviews[1]?.reviewId).toBe('rev_B')
    expect(activeReviews[1]?.stateVersionAfter).toBe(2)

    // Verify replayed stability equals 1.0 * 0.5 (rating 1) * 2.0 (rating 4) = 1.0, reviewCount = 2!
    const history = await engine.facts.getFactHistory(tenant, 'fact_fb_1')
    expect(history[0]?.fsrsState?.reviewCount).toBe(2)
    expect(history[0]?.fsrsState?.stability).toBe(1.0)

    // Verify utility replaced fb_1 reward (-1.0) then replayed fb_2 (1.0) with eta=0.5 => 0.0 (count = 2, not 3!).
    const util = await engine.feedback.getMemoryUtility(tenant, {
      memoryType: 'fact',
      memoryId: 'fact_fb_1',
      taskFamily: 'coding',
      environmentVersion: 'v1',
    })
    expect(util?.observedFeedbackCount).toBe(2)
    expect(util?.utilityEstimate).toBeCloseTo(0.0, 6)
  })

  it('Barrier 9: propagates recursive Deletion Closure (D_closure) across derivatives, vectors, BM25, graph, and caches while revalidating independent survivors', async () => {
    const tenant = createTestTenant('d_closure')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:del', namespaceKind: 'project' })
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: 'space-del-1024',
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: 'rev_del_1',
      tokenizerRevision: 'tok_del_1',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      queryTemplateVersion: 'q-v1',
      documentTemplateVersion: 'd-v1',
      maxInputTokens: 2048,
    })

    // Two independent source observations: obs1 (to be deleted) and obs2 (surviving independent evidence).
    const obs1 = await engine.observations.ingest(tenant, {
      namespace: 'project:del',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'd_obs1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Private secret alpha plus shared policy beta',
      enqueueSegmentation: false,
    })
    const obs2 = await engine.observations.ingest(tenant, {
      namespace: 'project:del',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'doc',
      sourceEventId: 'd_obs2',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'document',
      content: 'Independent documentation confirming shared policy beta',
      enqueueSegmentation: false,
    })

    const ep1 = await engine.episodes.createEpisode(tenant, {
      namespace: 'project:del',
      sessionId: 's1',
      startSeq: 1,
      endSeq: 1,
      observationIds: [obs1.observation.observationId],
      title: 'Private episode',
      summary: 'Mentions private secret alpha',
    })

    // Commit two facts:
    // - fact_sole: depends ONLY on ep1/obs1 -> MUST be purged!
    // - fact_shared: depends on BOTH ep1/obs1 AND independent obs2 -> MUST survive as pending_revalidation!
    await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:del': 0 },
      actorId: 'w1',
      actions: [
        {
          kind: 'new',
          factId: 'fact_sole',
          namespace: 'project:del',
          cardinality: 'single',
          subjectId: 'proj',
          predicate: 'private_alpha',
          value: 'secret_alpha',
          epistemicKind: 'reported_fact',
          statement: 'Private secret alpha statement',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [{ observationId: obs1.observation.observationId }],
          evidenceLinks: [
            {
              parentType: 'episode',
              parentId: ep1.episodeId,
              parentRevision: 1,
              relation: 'derived_from',
              originalSourceId: obs1.observation.observationId,
              evidenceFamilyId: obs1.observation.observationId,
            },
          ],
        },
        {
          kind: 'new',
          factId: 'fact_shared',
          namespace: 'project:del',
          cardinality: 'single',
          subjectId: 'proj',
          predicate: 'shared_beta',
          value: 'policy_beta',
          epistemicKind: 'reported_fact',
          statement: 'Shared policy beta statement',
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [
            { observationId: obs1.observation.observationId },
            { observationId: obs2.observation.observationId },
          ],
          evidenceLinks: [
            {
              parentType: 'episode',
              parentId: ep1.episodeId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obs1.observation.observationId,
              evidenceFamilyId: obs1.observation.observationId,
            },
            {
              parentType: 'observation',
              parentId: obs2.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obs2.observation.observationId,
              evidenceFamilyId: obs2.observation.observationId,
            },
          ],
        },
      ],
    })

    // Attach BM25 doc, vector embedding, graph relation edge, and model cache referencing obs1/fact_sole.
    await engine.search.upsertSearchDocument(tenant, {
      scopeId: 'project:del',
      objectType: 'fact',
      objectId: 'fact_sole',
      objectRevision: 1,
      searchText: 'Private secret alpha unique token xylophone99',
    })
    await engine.search.upsertEmbedding(tenant, {
      objectType: 'fact',
      objectId: 'fact_sole',
      objectRevision: 1,
      embeddingSpaceId: 'space-del-1024',
      namespace: 'project:del',
      vector: makeUnitBasisVector(1024, 9),
      chunkTextHash: 'sole_h',
    })
    await engine.auxiliary.createRelationEdge(tenant, {
      namespace: 'project:del',
      sourceType: 'fact',
      sourceId: 'fact_sole',
      targetType: 'entity',
      targetId: 'proj',
      relationType: 'mentions',
      validFrom: '2026-12-09T00:00:00Z',
    })
    await engine.auxiliary.createRelationEdge(tenant, {
      namespace: 'project:del',
      sourceType: 'entity',
      sourceId: 'project',
      targetType: 'entity',
      targetId: 'shared-policy',
      relationType: 'related_to',
      validFrom: '2026-12-09T00:00:00Z',
      evidenceRef: { label: 'discussed', fact_id: 'fact_shared' },
    })
    await engine.auxiliary.recordModelRun(tenant, {
      scopeId: 'project:del',
      taskType: 'fact_calibration',
      modelId: 'deepseek-v4-pro',
      modelRevision: 'rev1',
      servedName: 'writer',
      runtimeImageDigest: 'sha256:test',
      promptVersion: 'v1',
      schemaVersion: 'v1',
      inputSourceIds: [`${ep1.episodeId}:v1`],
      inputHash: 'ih1',
      cacheKey: 'cache_key_dependent_on_ep1',
      status: 'succeeded',
      cachedOutput: { secret: 'alpha' },
      validationStatus: 'validated',
    })

    // Execute recursive deletion of obs1!
    const receipt = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'req_closure_9',
      targets: [
        {
          scopeId: 'project:del',
          targetType: 'observation',
          targetId: obs1.observation.observationId,
        },
      ],
    })

    expect(receipt.status).toBe('completed_with_survivors')
    expect(receipt.revalidatedFactIds).toEqual(['fact_shared'])
    expect(receipt.purgedCounts.observations).toBe(1)
    expect(receipt.purgedCounts.episodes).toBe(1)
    expect(receipt.purgedCounts.facts).toBe(1)
    expect(receipt.purgedCounts.embeddings).toBe(1)
    expect(receipt.purgedCounts.searchDocuments).toBe(1)
    expect(receipt.purgedCounts.relationEdges).toBe(2)
    expect(receipt.purgedCounts.modelRunsCache).toBe(1)
    expect(receipt.backupRetentionNotice).toContain('tombstone')

    // Verify sole-source derivatives + caches + indexes are GONE!
    expect((await engine.observations.getById(tenant, obs1.observation.observationId))?.content).toBeNull()
    expect((await engine.facts.getFactHistory(tenant, 'fact_sole'))[0]?.retentionStatus).toBe('purged')
    expect(
      await engine.search.searchBm25(tenant, {
        query: 'xylophone99',
        scopeIds: ['project:del'],
        topK: 5,
      }),
    ).toHaveLength(0)
    expect(
      await engine.search.searchDense(tenant, {
        embeddingSpaceId: 'space-del-1024',
        queryVector: makeUnitBasisVector(1024, 9),
        scopeIds: ['project:del'],
        topK: 5,
      }),
    ).toHaveLength(0)
    expect(await engine.auxiliary.lookupModelCache(tenant, 'cache_key_dependent_on_ep1')).toBeNull()

    // Verify independent survivor fact_shared was NOT purged, but transitioned to pending_revalidation!
    const sharedHist = await engine.facts.getFactHistory(tenant, 'fact_shared')
    expect(sharedHist[0]?.retentionStatus).toBe('active')
    expect(sharedHist[0]?.epistemicStatus).toBe('pending_revalidation')
    expect((await engine.observations.getById(tenant, obs2.observation.observationId))?.content).toContain(
      'Independent documentation',
    )
  })

  it('purges and fences graph edges whose source is deleted while both entities remain live', async () => {
    const scope = 'project:graph-sources'
    const tenant = createTestTenant('graph_sources', [scope])
    await engine.scopes.ensureScope(tenant, { scopeId: scope, namespaceKind: 'project' })

    const source = await engine.observations.ingest(tenant, {
      namespace: scope,
      ownerId: 'writer',
      sessionId: 'session',
      sourceId: 'chat',
      sourceEventId: 'relation',
      speakerId: 'writer',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'A private association.',
      enqueueSegmentation: false,
    })
    const recordedAt = '2026-12-10T00:00:00Z'
    const relation = {
      namespace: scope,
      sourceType: 'entity',
      sourceId: 'subject',
      targetType: 'entity',
      targetId: 'object',
      relationType: 'related_to',
      validFrom: '2026-12-09T00:00:00Z',
      recordedFrom: '2026-12-09T00:00:00Z',
      idempotent: true,
    } as const
    const grounded = {
      ...relation,
      edgeId: 'relation_grounded',
      evidenceRef: { source_refs: [{ observation_id: source.observation.observationId, start: 0, end: 5 }] },
    }
    const independent = { ...relation, edgeId: 'relation_independent' }
    const hiddenLegacy = {
      ...relation,
      sourceType: 'fact',
      targetType: 'fact',
      edgeId: 'edge_0123456789abcdefab',
    } as const
    await engine.auxiliary.createRelationEdge(tenant, grounded)
    await engine.auxiliary.createRelationEdge(tenant, grounded)
    await engine.auxiliary.createRelationEdge(tenant, independent)
    await engine.auxiliary.createRelationEdge(tenant, hiddenLegacy)

    const query = { scopeIds: [scope], validAt: recordedAt, recordedAt, activeOnly: true }
    const before = await engine.auxiliary.queryAuthorizedSubgraph(tenant, query)
    expect(before.propagationEdges.map(e => e.edgeId)).toEqual([grounded.edgeId, independent.edgeId])
    expect(before.propagationEdges[0]?.evidenceRef).toEqual(grounded.evidenceRef)

    const receipt = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'erase-edge-source',
      targets: [{ scopeId: scope, targetType: 'observation', targetId: source.observation.observationId }],
    })
    expect(receipt.purgedCounts.relationEdges).toBe(1)
    for (const activeOnly of [true, false]) {
      const after = await engine.auxiliary.queryAuthorizedSubgraph(tenant, { ...query, activeOnly })
      expect(after.propagationEdges.map(e => e.edgeId)).toEqual([independent.edgeId])
    }
    await expect(engine.auxiliary.createRelationEdge(tenant, grounded)).rejects.toThrow('deleted scope or source')
    const stored = await engine.conn.withTenantTransaction(tenant, client =>
      client.query('SELECT edge_id FROM memory.relation_edges WHERE tenant_id = $1 ORDER BY edge_id', [tenant.tenantId]))
    expect(stored.rows).toEqual([{ edge_id: hiddenLegacy.edgeId }, { edge_id: independent.edgeId }])
  })

  it('Barrier 10: real backup.sh + restore_with_tombstones.sh prevents deleted memories from resurrecting after restoring a pre-deletion pg_dump', async () => {
    const isolated = await createIsolatedTestDatabase('b10')
    const bakEngine = isolated.engine
    const tenant = createTestTenant('backup_nonres')
    const uniqueToken = `resurrection_guard_${tenant.tenantId}`
    const tmpDir = await mkdtemp(join(tmpdir(), 'orsus-mem-pg-bak-'))
    const restoredDb = `agent_memory_restore_${tenant.tenantId.slice(-8)}`
    const backupEnv = {
      ...process.env,
      MEMORY_PG_CONTAINER: isolated.container,
      POSTGRES_DB: isolated.database,
    }
    try {
      await bakEngine.scopes.ensureScope(tenant, { scopeId: 'project:bak', namespaceKind: 'project' })

      // 1. Insert secret observation + derived fact + BM25 doc BEFORE taking backup!
      const obs = await bakEngine.observations.ingest(tenant, {
        namespace: 'project:bak',
        ownerId: 'u1',
        sessionId: 's_bak',
        sourceId: 'chat',
        sourceEventId: 'bak_1',
        speakerId: 'u1',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: `Top secret payload ${uniqueToken}`,
        enqueueSegmentation: false,
      })
      const independent = await bakEngine.observations.ingest(tenant, {
        namespace: 'project:bak',
        ownerId: 'u1',
        sessionId: 's_bak',
        sourceId: 'chat',
        sourceEventId: 'bak_2',
        speakerId: 'u1',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: 'The retained source for a directly deleted fact.',
        enqueueSegmentation: false,
      })
      await bakEngine.facts.commitConsolidation(tenant, {
        expectedScopeEpochs: { 'project:bak': 0 },
        actorId: 'w1',
        actions: [
          {
            kind: 'new',
            factId: 'fact_bak_secret',
            namespace: 'project:bak',
            cardinality: 'single',
            subjectId: 'proj',
            predicate: 'secret_note',
            value: uniqueToken,
            epistemicKind: 'reported_fact',
            statement: `Derived fact containing ${uniqueToken}`,
            validFrom: '2026-12-09T00:00:00Z',
            sourceRefs: [{ observationId: obs.observation.observationId }],
            evidenceLinks: [
              {
                parentType: 'observation',
                parentId: obs.observation.observationId,
                parentRevision: 1,
                relation: 'supports',
                originalSourceId: obs.observation.observationId,
                evidenceFamilyId: obs.observation.observationId,
              },
            ],
          },
        ],
      })
      await bakEngine.facts.commitConsolidation(tenant, {
        expectedScopeEpochs: { 'project:bak': 0 },
        actorId: 'w1',
        actions: [{
          kind: 'new',
          factId: 'directly_deleted_fact',
          cardinality: 'single',
          namespace: 'project:bak',
          subjectId: 'project',
          predicate: 'direct_note',
          value: uniqueToken,
          epistemicKind: 'reported_fact',
          statement: `A separate fact ${uniqueToken}`,
          validFrom: '2026-12-09T00:00:00Z',
          sourceRefs: [{ observationId: independent.observation.observationId }],
          evidenceLinks: [{
            parentType: 'observation',
            parentId: independent.observation.observationId,
            parentRevision: 1,
            relation: 'supports',
            originalSourceId: independent.observation.observationId,
            evidenceFamilyId: independent.observation.observationId,
          }],
        }],
      })
      await bakEngine.search.upsertSearchDocument(tenant, {
        scopeId: 'project:bak',
        objectType: 'fact',
        objectId: 'fact_bak_secret',
        objectRevision: 1,
        searchText: `Derived fact containing ${uniqueToken}`,
      })
      const graph = {
        namespace: 'project:bak',
        sourceType: 'entity',
        sourceId: 'project',
        targetType: 'entity',
        targetId: uniqueToken,
        relationType: 'related_to',
        validFrom: '2026-12-09T00:00:00Z',
      } as const
      await bakEngine.auxiliary.createRelationEdge(tenant, {
        ...graph,
        edgeId: 'based_on_deleted_source',
        evidenceRef: { source_refs: [{ observation_id: obs.observation.observationId }] },
      })
      await bakEngine.auxiliary.createRelationEdge(tenant, {
        ...graph,
        edgeId: 'independent_association',
        targetId: 'public',
      })
      await bakEngine.auxiliary.createRelationEdge(tenant, {
        ...graph,
        edgeId: 'based_on_deleted_fact',
        evidenceRef: { label: 'based on a fact', fact_id: 'directly_deleted_fact' },
      })
      await bakEngine.projections.recordPositionOutcome(tenant, {
        indexName: 'bm25',
        scopeId: 'project:bak',
        position: 1,
        outcome: 'applied',
      })

      const readHistoryGrants = (database: PgMemoryEngine) => database.conn.queryUnbound<{
        name: string
        app_select: boolean
        app_insert: boolean
        app_update: boolean
        app_delete: boolean
        readonly_select: boolean
        readonly_insert: boolean
      }>(`
        SELECT name,
               has_table_privilege('memory_app', name, 'SELECT') AS app_select,
               has_table_privilege('memory_app', name, 'INSERT') AS app_insert,
               has_table_privilege('memory_app', name, 'UPDATE') AS app_update,
               has_table_privilege('memory_app', name, 'DELETE') AS app_delete,
               has_table_privilege('memory_readonly', name, 'SELECT') AS readonly_select,
               has_table_privilege('memory_readonly', name, 'INSERT') AS readonly_insert
        FROM unnest(ARRAY['memory.schema_migrations', 'memory.context_pack_receipts', 'memory.retain_action_receipts']) AS tbl(name)
        ORDER BY name
      `)
      const freshGrants = await readHistoryGrants(bakEngine)
      expect(freshGrants.rows).toEqual([
        {
          name: 'memory.context_pack_receipts', app_select: true, app_insert: true, app_update: false, app_delete: false,
          readonly_select: true, readonly_insert: false,
        },
        {
          name: 'memory.retain_action_receipts', app_select: true, app_insert: true, app_update: false, app_delete: true,
          readonly_select: true, readonly_insert: false,
        },
        {
          name: 'memory.schema_migrations', app_select: true, app_insert: false, app_update: false, app_delete: false,
          readonly_select: true, readonly_insert: false,
        },
      ])

      // 2. Take REAL pg_dump backup BEFORE deletion!
      await execFileAsync(join(INFRA_DIR, 'backup.sh'), [tmpDir], { timeout: 60_000, env: backupEnv })
      const files = await execFileAsync('ls', [tmpDir])
      const dumpFileName = files.stdout
        .split('\n')
        .map(s => s.trim())
        .find(f => f.endsWith('.dump'))
      expect(dumpFileName).toBeDefined()

      // 3. Delete the observation AFTER the backup was taken, and export durable post-deletion tombstones!
      await bakEngine.deletion.executeDeletion(tenant, {
        authorizedRequestId: `req_bak_del_${tenant.tenantId}`,
        targets: [
          {
            scopeId: 'project:bak',
            targetType: 'observation',
            targetId: obs.observation.observationId,
          },
          { scopeId: 'project:bak', targetType: 'fact', targetId: 'directly_deleted_fact' },
        ],
      })
      const postDeletionTombstones = await bakEngine.deletion.exportTombstones(tenant)
      expect(postDeletionTombstones.length).toBeGreaterThanOrEqual(1)
      const postTombFile = join(tmpDir, 'post_deletion_tombstones.jsonl')
      await writeFile(
        postTombFile,
        `${postDeletionTombstones.map(t => JSON.stringify({
          tenant_id: t.tenantId,
          tombstone_id: t.tombstoneId,
          scope_id: t.scopeId,
          target_type: t.targetType,
          target_id: t.targetId,
          target_revision: t.targetRevision,
          deletion_epoch: t.deletionEpoch,
          authorized_request_id: t.authorizedRequestId,
          reason: t.reason,
          deleted_at: t.deletedAt,
        })).join('\n')}\n`,
        'utf8',
      )
      expect((await readFile(postTombFile, 'utf8')).trim().length).toBeGreaterThan(0)

      // 4. Restore the OLD pre-deletion pg_dump into a fresh DB WITH mandatory tombstone replay!
      await execFileAsync(
        join(INFRA_DIR, 'restore_with_tombstones.sh'),
        [join(tmpDir, dumpFileName ?? ''), postTombFile, restoredDb],
        { timeout: 60_000, env: backupEnv },
      )

      // 5. Connect to restored DB as memory_app and PROVE the deleted memory did NOT resurrect!
      const restoredEngine = createPgMemoryEngine(getTestPgConfig({ database: restoredDb }))
      try {
        expect((await readHistoryGrants(restoredEngine)).rows).toEqual(freshGrants.rows)
        const restoredObs = await restoredEngine.observations.getById(
          tenant,
          obs.observation.observationId,
        )
        expect(restoredObs?.retentionStatus).toBe('purged')
        expect(restoredObs?.content).toBeNull()

        const restoredFact = await restoredEngine.facts.getFactHistory(tenant, 'fact_bak_secret')
        expect(restoredFact[0]?.retentionStatus).toBe('purged')
        expect(restoredFact[0]?.statement).toBe('[PURGED]')

        expect((await restoredEngine.facts.getFactHistory(tenant, 'directly_deleted_fact'))[0]?.retentionStatus).toBe('purged')
        expect((await restoredEngine.observations.getById(tenant, independent.observation.observationId))?.retentionStatus).toBe('active')

        const graphRows = await restoredEngine.conn.withTenantTransaction(tenant, client =>
          client.query('SELECT edge_id FROM memory.relation_edges WHERE tenant_id = $1', [tenant.tenantId]))
        expect(graphRows.rows).toEqual([{ edge_id: 'independent_association' }])

        const restoredBm25 = await restoredEngine.search.searchBm25(tenant, {
          query: uniqueToken,
          scopeIds: ['project:bak'],
          topK: 5,
        })
        expect(restoredBm25).toHaveLength(0)

        // Projection offset was reset for clean post-replay rebuild & read barrier was lifted.
        const offset = await restoredEngine.projections.getOffset(tenant, 'bm25', 'project:bak')
        expect(offset?.contiguousPosition).toBe(0)
        const scope = await restoredEngine.scopes.getScope(tenant, 'project:bak')
        expect(scope?.readBarrierUntil).toBeNull()
        expect(scope?.deletionEpoch).toBeGreaterThanOrEqual(2)
      } finally {
        await restoredEngine.close()
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true })
      await execFileAsync('docker', [
        'exec',
        isolated.container,
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-c',
        `DROP DATABASE IF EXISTS ${restoredDb} WITH (FORCE);`,
      ]).catch(() => undefined)
      await isolated.cleanup()
    }
  }, 60_000)
})
