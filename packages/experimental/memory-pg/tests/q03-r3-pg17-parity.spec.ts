/**
 * Live ParadeDB PG17 verification for Q03 r3 dual-engine parity, migration 037 -> 038,
 * revision-scoped V9 tombstones, reservation ownership, retry guards, lock ordering,
 * and `restore_with_tombstones.sh` replay. Always runs on isolated throwaway databases.
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ConflictError,
  DeletionEpochConflictError,
  MEMORY_PG_MIGRATIONS,
  ValidationError,
  createPgMemoryEngine,
  sha256Hex,
} from '../src/index.ts'
import type { PgMemoryEngine } from '../src/index.ts'
import {
  createIsolatedTestDatabase,
  createTestTenant,
  getTestPgConfig,
  makeUnitBasisVector,
  waitUntil,
} from './helpers/pg-test-env.ts'

const execFileAsync = promisify(execFile)
const INFRA_DIR = resolve(import.meta.dirname, '../../../../memory-system/infra')

describe('Q03 r3 PG17 parity, migration 038, locking, and restore replay', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>
  let engine: PgMemoryEngine

  beforeAll(async () => {
    isolated = await createIsolatedTestDatabase('q03r3')
    engine = isolated.engine
  }, 60_000)

  afterAll(async () => {
    await isolated.cleanup()
  }, 30_000)

  it('upgrades a live PG17 database from migration 037 to 038 preserving legacy NULL columns and least-privilege grants', async () => {
    const dbName = `memory_test_q03mig_${Date.now().toString(36)}`
    await execFileAsync('docker', ['exec', isolated.container, 'createdb', '-U', 'postgres', dbName])
    const upEngine = createPgMemoryEngine(getTestPgConfig({ database: dbName }))
    try {
      await execFileAsync('docker', [
        'exec', isolated.container, 'psql', '-U', 'postgres', '-d', dbName,
        '-v', 'ON_ERROR_STOP=1', '-f', '/docker-entrypoint-initdb.d/01-extensions-and-roles.sql',
      ])
      // Apply 001..037 only.
      await upEngine.conn.withMigratorClient(async (client) => {
        await client.query(`
          CREATE TABLE IF NOT EXISTS memory.schema_migrations (
            version text PRIMARY KEY, name text NOT NULL, checksum_sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
          )
        `)
        for (const migration of MEMORY_PG_MIGRATIONS.filter(m => m.version !== '038')) {
          await client.query('BEGIN')
          try {
            await client.query('SET LOCAL statement_timeout = 0')
            await client.query(migration.sql)
            await migration.backfill?.(client)
            await client.query(
              'INSERT INTO memory.schema_migrations (version, name, checksum_sha256) VALUES ($1, $2, $3)',
              [migration.version, migration.name, sha256Hex(migration.sql)],
            )
            await client.query('COMMIT')
          } catch (error) {
            await client.query('ROLLBACK')
            throw error
          }
        }
      })
      await upEngine.conn.withTenantTransaction({ tenantId: 't_up' }, async (client) => {
        await client.query(
          "INSERT INTO memory.scope_state (tenant_id, scope_id, namespace_kind, deletion_epoch, acl_version, ingestion_enabled, updated_at) VALUES ('t_up', 'project:up', 'project', 1, 1, true, now())",
        )
        await client.query(
          "INSERT INTO memory.v9_tombstones (tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch) VALUES ('t_up', 'tmb_legacy', 'project:up', 'v9_synthesis', 'syn_legacy', 1)",
        )
        await client.query(
          "INSERT INTO memory.retain_checkpoints (tenant_id, namespace, session_id, seq_start, seq_end, passage_target_tokens, passage_max_tokens) VALUES ('t_up', 'project:up', 's_legacy', 1, 2, 100, 200)",
        )
      })
      const summary = await upEngine.migrate()
      expect(summary.applied).toEqual(['038'])
      const rows = await upEngine.conn.withTenantTransaction({ tenantId: 't_up' }, async (client) => {
        const tomb = await client.query<{ target_revision: string | null }>(
          "SELECT target_revision::text AS target_revision FROM memory.v9_tombstones WHERE tombstone_id = 'tmb_legacy'",
        )
        const cp = await client.query<{ reservation_owner: string | null; reservation_expires_at: Date | null }>(
          "SELECT reservation_owner, reservation_expires_at FROM memory.retain_checkpoints WHERE session_id = 's_legacy'",
        )
        return { tomb: tomb.rows[0], cp: cp.rows[0] }
      })
      const checks = await upEngine.conn.withMigratorClient(async (client) => {
        const idx = await client.query<{ indexname: string }>(
          "SELECT indexname FROM pg_indexes WHERE schemaname = 'memory' AND indexname = 'idx_v9_tombstones_target_rev'",
        )
        const cols = await client.query<{ column_name: string }>(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'memory' AND table_name = 'deletion_receipts' AND column_name IN ('closure_observation_ids','closure_episode_ids','closure_fact_ids','closure_relation_edge_ids','cancelled_job_ids') ORDER BY column_name",
        )
        const grants = await client.query<{ app_exec: boolean; ro_exec: boolean }>(
          `SELECT has_function_privilege('memory_app', 'memory.prune_grouped_fact_assertions_returning(text,text[])', 'EXECUTE') AS app_exec,
                  has_function_privilege('memory_readonly', 'memory.prune_grouped_fact_assertions_returning(text,text[])', 'EXECUTE') AS ro_exec`,
        )
        return { idx: idx.rows[0], cols: cols.rows.map(r => r.column_name), grants: grants.rows[0] }
      })
      expect(rows.tomb?.target_revision).toBeNull()
      expect(rows.cp?.reservation_owner).toBeNull()
      expect(rows.cp?.reservation_expires_at).toBeNull()
      expect(checks.idx?.indexname).toBe('idx_v9_tombstones_target_rev')
      expect(checks.cols).toEqual([
        'cancelled_job_ids',
        'closure_episode_ids',
        'closure_fact_ids',
        'closure_observation_ids',
        'closure_relation_edge_ids',
      ])
      expect(checks.grants).toEqual({ app_exec: true, ro_exec: false })
    } finally {
      await upEngine.close()
      await execFileAsync('docker', ['exec', isolated.container, 'dropdb', '-U', 'postgres', '--force', '--if-exists', dbName])
    }
  }, 60_000)

  it('Q03-R3-001: rejects declared bridge observation rewrite after tombstone even without nativeSourceRecordedAt', async () => {
    const tenant = createTestTenant('r03_001')
    const ns = 'project:r03_001'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    const ingested = await engine.observations.ingest(tenant, {
      namespace: ns,
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'orsus-bridge',
      sourceEventId: 'declared:obs_1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Withdrawn declared secret',
      metadata: { orsus_write_origin: 'declared_write' },
      enqueueSegmentation: false,
    })
    await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'del_001',
      targets: [{ scopeId: ns, targetType: 'observation', targetId: ingested.observation.observationId }],
    })
    await expect(engine.observations.ingest(tenant, {
      namespace: ns,
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'orsus-bridge',
      sourceEventId: 'declared:obs_1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Withdrawn declared secret',
      metadata: { orsus_write_origin: 'declared_write' },
      enqueueSegmentation: false,
    })).rejects.toBeInstanceOf(DeletionEpochConflictError)
    const rows = await engine.conn.withTenantTransaction(tenant, client =>
      client.query<{ retention_status: string }>(
        "SELECT retention_status FROM memory.observations WHERE tenant_id = $1 AND source_event_id = 'declared:obs_1'",
        [tenant.tenantId],
      ))
    expect(rows.rows.every(r => r.retention_status === 'purged')).toBe(true)
  })

  it('Q03-R3-002 & Q03-R3-010: keeps identity stable across conflict-disputed retry and defaults inference/prediction to deferred', async () => {
    const tenant = createTestTenant('r03_002_010')
    const ns = 'project:r03_002_010'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    const obs = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'chat', sourceEventId: 'e1',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'Slot values', enqueueSegmentation: false,
    })
    const scope = await engine.scopes.getScope(tenant, ns)
    const ev = [{
      parentType: 'observation' as const, parentId: obs.observation.observationId, parentRevision: 1,
      relation: 'supports' as const, originalSourceId: obs.observation.observationId, evidenceFamilyId: obs.observation.observationId,
    }]
    const v1 = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u1',
      expectedScopeEpochs: { [ns]: scope?.deletionEpoch ?? 0 },
      actions: [{
        kind: 'new', namespace: ns, cardinality: 'single', subjectId: 'svc', predicate: 'mode', value: 'v1',
        qualifiers: {}, epistemicKind: 'reported_fact', statement: 'Mode is v1', validFrom: '2026-12-01T00:00:00Z',
        sourceRefs: [{ observationId: obs.observation.observationId }], evidenceLinks: ev,
      }],
    })
    const v1Id = v1.results[0]?.factId
    const v2 = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u1',
      expectedScopeEpochs: { [ns]: scope?.deletionEpoch ?? 0 },
      actions: [{
        kind: 'new', namespace: ns, cardinality: 'single', subjectId: 'svc', predicate: 'mode', value: 'v2',
        qualifiers: {}, epistemicKind: 'reported_fact', statement: 'Mode is v2', validFrom: '2026-12-01T00:00:00Z',
        sourceRefs: [{ observationId: obs.observation.observationId }], evidenceLinks: ev, onConflictValue: 'record_disputed',
      }],
    })
    const v2Id = v2.results[0]?.factId
    expect(v2Id).toBeDefined()
    expect(v2Id).not.toBe(v1Id)
    await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'del_v1_002',
      targets: [{ scopeId: ns, targetType: 'fact', targetId: v1Id ?? '' }],
    })
    const afterDelScope = await engine.scopes.getScope(tenant, ns)
    const v2Retry = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u1',
      expectedScopeEpochs: { [ns]: afterDelScope?.deletionEpoch ?? 0 },
      actions: [{
        kind: 'new', namespace: ns, cardinality: 'single', subjectId: 'svc', predicate: 'mode', value: 'v2',
        qualifiers: {}, epistemicKind: 'reported_fact', statement: 'Mode is v2', validFrom: '2026-12-01T00:00:00Z',
        sourceRefs: [{ observationId: obs.observation.observationId }], evidenceLinks: ev, onConflictValue: 'record_disputed',
      }],
    })
    expect(v2Retry.results[0]?.factId).toBe(v2Id)

    const inferred = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u1',
      expectedScopeEpochs: { [ns]: afterDelScope?.deletionEpoch ?? 0 },
      actions: [{
        kind: 'new', namespace: ns, cardinality: 'multiple', subjectId: 'svc', predicate: 'guess', value: 'fast',
        qualifiers: {}, epistemicKind: 'inference', statement: 'Probably fast', validFrom: '2026-12-01T00:00:00Z',
        sourceRefs: [{ observationId: obs.observation.observationId }], evidenceLinks: ev,
      }, {
        kind: 'new', namespace: ns, cardinality: 'multiple', subjectId: 'svc', predicate: 'forecast', value: 'warm',
        qualifiers: {}, epistemicKind: 'prediction', statement: 'Likely warm', validFrom: '2026-12-01T00:00:00Z',
        sourceRefs: [{ observationId: obs.observation.observationId }], evidenceLinks: ev,
      }],
    })
    for (const res of inferred.results) {
      const hist = await engine.facts.getFactHistory(tenant, res.factId)
      expect(hist[0]?.epistemicStatus).toBe('deferred')
    }
  })

  it('Q03-R3-005, 011, 012, 013: fences cancelled gap, reservation ownership, atomic V9 checkpoint, and receipt-backed retry', async () => {
    const tenant = createTestTenant('r03_cp')
    const ns = 'project:r03_cp'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    const obsIds: string[] = []
    for (let i = 1; i <= 5; i += 1) {
      const r = await engine.observations.ingest(tenant, {
        namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'chat', sourceEventId: `e${String(i)}`,
        speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: `Turn ${String(i)}`,
        enqueueSegmentation: false,
      })
      obsIds.push(r.observation.observationId)
    }
    const segJob = await engine.jobs.enqueue(tenant, {
      scopeId: ns, jobType: 'segment', idempotencyKey: `retain:${obsIds[1] ?? ''}`, payload: { obs: obsIds[1] },
    })
    await engine.jobs.transitionJobStatus(tenant, { jobId: segJob.job.jobId, namespaces: [ns], action: 'cancel' })
    const scope = await engine.scopes.getScope(tenant, ns)
    const epoch = scope?.deletionEpoch ?? 0

    // Q03-R3-012: reservation ownership blocks competing writer, allows reclaim after expiry, clears on completion.
    const futureIso = new Date(Date.now() + 60_000).toISOString()
    const pastIso = new Date(Date.now() - 60_000).toISOString()
    await engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's1', seq_start: 1, seq_end: 3,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-a', reservation_expires_at: futureIso,
    }, epoch, obsIds.slice(0, 3))
    await expect(engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's1', seq_start: 1, seq_end: 3,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-b', reservation_expires_at: futureIso,
    }, epoch, obsIds.slice(0, 3))).rejects.toBeInstanceOf(ConflictError)

    // Q03-R3-011: cannot jump over live seq 4 to [5, 5] when only seq 2 in [1, 3] was cancelled.
    const unchanged = await engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's1', seq_start: 5, seq_end: 5,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-a', reservation_expires_at: futureIso,
    }, epoch, [obsIds[4] ?? ''])
    expect(unchanged.seq_start).toBe(1)
    expect(unchanged.seq_end).toBe(3)
    await expect(engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's1', seq_start: 5, seq_end: 5,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      prepared_plan: 'plan-skip', reservation_owner: 'writer-a', reservation_expires_at: futureIso,
    }, epoch, [obsIds[4] ?? ''])).rejects.toBeInstanceOf(ConflictError)

    // Reclaim after expiry succeeds; writer-a can no longer complete.
    await engine.conn.withTenantTransaction(tenant, client =>
      client.query(
        "UPDATE memory.retain_checkpoints SET reservation_expires_at = $3::timestamptz WHERE tenant_id = $1 AND namespace = $2 AND session_id = 's1'",
        [tenant.tenantId, ns, pastIso],
      ))
    await engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's1', seq_start: 1, seq_end: 3,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-b', reservation_expires_at: futureIso,
    }, epoch, obsIds.slice(0, 3))

    // Q03-R3-005: mismatched receipt rolls back episode + fact atomically inside commitV9ExtractionAndReconciliation.
    await expect(engine.v9.commitV9ExtractionAndReconciliation(tenant, {
      namespace: ns,
      expectedScopeEpoch: epoch,
      sourceObservationIds: [obsIds[0] ?? '', obsIds[2] ?? ''],
      episodes: [{
        episodeId: 'ep_rollback', sessionId: 's1', seqStart: 1, seqEnd: 3,
        validFrom: '2026-12-01T00:00:00Z', validTo: null, narrativeText: 'Should roll back',
        supportGroups: [[{ observationId: obsIds[0] ?? '', start: 0, end: 4, sourceContentHash: sha256Hex('Turn 1') }]],
      }],
      actions: [{
        kind: 'ADD', factId: 'fact_rollback', statement: 'Should roll back',
        validFrom: '2026-12-01T00:00:00Z', validTo: null, relations: [],
        sourceRefs: [{ observationId: obsIds[0] ?? '', start: 0, end: 4, sourceContentHash: sha256Hex('Turn 1') }],
      }],
      nowIso: '2026-12-01T00:00:00Z',
      checkpointCompletion: {
        sessionId: 's1', seqStart: 1, seqEnd: 3, passageTargetTokens: 100, passageMaxTokens: 200,
        reservationToken: 'writer-b',
        sourceReceipt: {
          schema_version: 'retain-window-sources.v2', seq_start: 1, seq_end: 3,
          source_dispositions: [{ sequence: 1, disposition: 'grounded' }],
        },
      },
    })).rejects.toBeInstanceOf(ValidationError)
    const rolledBack = await engine.conn.withTenantTransaction(tenant, client =>
      client.query<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM memory.v9_episodes WHERE tenant_id = $1 AND episode_id = 'ep_rollback'",
        [tenant.tenantId],
      ))
    expect(rolledBack.rows[0]?.cnt).toBe('0')

    // Valid atomic V9 completion commits episode + receipt and clears reservation owner/expiry.
    const committed = await engine.v9.commitV9ExtractionAndReconciliation(tenant, {
      namespace: ns,
      expectedScopeEpoch: epoch,
      sourceObservationIds: [obsIds[0] ?? '', obsIds[2] ?? ''],
      episodes: [{
        episodeId: 'ep_ok', sessionId: 's1', seqStart: 1, seqEnd: 3,
        validFrom: '2026-12-01T00:00:00Z', validTo: null, narrativeText: 'Committed cleanly',
        supportGroups: [[{ observationId: obsIds[0] ?? '', start: 0, end: 4, sourceContentHash: sha256Hex('Turn 1') }]],
      }],
      actions: [],
      nowIso: '2026-12-01T00:00:00Z',
      checkpointCompletion: {
        sessionId: 's1', seqStart: 1, seqEnd: 3, passageTargetTokens: 100, passageMaxTokens: 200,
        reservationToken: 'writer-b',
        sourceReceipt: {
          schema_version: 'retain-window-sources.v2', seq_start: 1, seq_end: 3,
          source_dispositions: [
            { sequence: 1, disposition: 'grounded' },
            { sequence: 3, disposition: 'nonassertion' },
          ],
        },
      },
    })
    expect(committed.completedSourceSummary?.grounded_source_count).toBe(1)
    const clearedCp = await engine.v3.getRetainCheckpoint(tenant, ns, 's1')
    expect(clearedCp?.reservation_owner).toBeUndefined()
    expect(clearedCp?.reservation_expires_at).toBeUndefined()

    // Q03-R3-013: dead job for seq 1 (with current-epoch receipt) retries; seq 2 (no receipt) is blocked; stale epoch receipt rejected.
    const deadJobWithReceipt = await engine.jobs.enqueue(tenant, {
      scopeId: ns, jobType: 'segment', idempotencyKey: `retain:${obsIds[0] ?? ''}`, payload: { obs: obsIds[0] },
    })
    await engine.conn.withTenantTransaction(tenant, client =>
      client.query("UPDATE memory.jobs SET status = 'dead' WHERE tenant_id = $1 AND job_id = $2", [tenant.tenantId, deadJobWithReceipt.job.jobId]))
    const retried = await engine.jobs.transitionJobStatus(tenant, {
      jobId: deadJobWithReceipt.job.jobId, namespaces: [ns], action: 'retry',
    })
    expect(retried?.status).toBe('pending')
    await expect(engine.jobs.transitionJobStatus(tenant, {
      jobId: segJob.job.jobId, namespaces: [ns], action: 'retry',
    })).rejects.toBeInstanceOf(ConflictError)
    expect(await engine.observations.hasRetainSourceReceiptForSequence(tenant, ns, 's1', 1)).toBe(true)
    await engine.conn.withTenantTransaction(tenant, client =>
      client.query('UPDATE memory.scope_state SET deletion_epoch = deletion_epoch + 1 WHERE tenant_id = $1 AND scope_id = $2', [tenant.tenantId, ns]))
    expect(await engine.observations.hasRetainSourceReceiptForSequence(tenant, ns, 's1', 1)).toBe(false)
  })

  it('Q03-R3-015, 016, 020, 021: scopes synthesis tombstones per revision, honors explicit tombstones, filters L0/L1 rev, and returns dense trust', async () => {
    const tenant = createTestTenant('r03_v9')
    const ns = 'project:r03_v9'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    const o1 = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'chat', sourceEventId: 'o1',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'Alpha one', enqueueSegmentation: false,
    })
    const o2 = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'chat', sourceEventId: 'o2',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'Beta two', enqueueSegmentation: false,
    })
    const vec = makeUnitBasisVector(1024, 7)
    const epoch0 = (await engine.scopes.getScope(tenant, ns))?.deletionEpoch ?? 0
    // Commit the episode before upserting synthesis rev 2 so rev 2 stays clean (dirty = false) for dense/BM25 checks.
    await engine.v9.commitV9ExtractionAndReconciliation(tenant, {
      namespace: ns, expectedScopeEpoch: epoch0, sourceObservationIds: [o2.observation.observationId],
      episodes: [{
        episodeId: 'ep_live_tomb', sessionId: 's1', seqStart: 2, seqEnd: 2,
        validFrom: '2026-12-01T00:00:00Z', validTo: null, narrativeText: 'Explicitly tombstoned episode',
        supportGroups: [[{ observationId: o2.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('Beta two') }]],
        embeddingVector: vec,
      }],
      actions: [], embeddingSpaceId: 'test-1024', nowIso: '2026-12-01T00:01:00Z',
    })
    await engine.v9.upsertV9Synthesis(tenant, {
      namespace: ns, synthesisId: 'syn_shared', communityKey: 'ck', validFrom: '2026-12-01T00:00:00Z', validTo: null,
      coveredLogPosition: 1, summaryText: 'Rev one secret alpha',
      supportGroups: [[{ observationId: o1.observation.observationId, start: 0, end: 5, sourceContentHash: sha256Hex('Alpha one') }]],
      embeddingSpaceId: 'test-1024', embeddingVector: vec, expectedScopeEpoch: epoch0, nowIso: '2026-12-01T00:00:00Z', trust: 'internal',
    })
    await engine.v9.upsertV9Synthesis(tenant, {
      namespace: ns, synthesisId: 'syn_shared', communityKey: 'ck', validFrom: '2026-12-01T00:00:00Z', validTo: null,
      coveredLogPosition: 2, summaryText: 'Rev two live beta',
      supportGroups: [[{ observationId: o2.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('Beta two') }]],
      embeddingSpaceId: 'test-1024', embeddingVector: vec, expectedScopeEpoch: epoch0, nowIso: '2026-12-01T00:01:00Z', trust: 'internal',
    })

    // Delete o1 -> rev 1 tombstoned with target_revision = 1; rev 2 stays alive across dense, BM25, consolidation, and hydrate.
    await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'del_syn_v1',
      targets: [{ scopeId: ns, targetType: 'observation', targetId: o1.observation.observationId }],
    })
    const exported = await engine.deletion.exportTombstones(tenant)
    const synTomb = exported.find(t => t.targetType === 'v9_synthesis' && t.targetId === 'syn_shared')
    expect(synTomb?.targetRevision).toBe(1)

    const graph = await engine.v9.listActiveGraphForConsolidation(tenant, ns)
    expect(graph.existingSyntheses.map(s => `${s.synthesisId}:v${String(s.revision)}`)).toEqual(['syn_shared:v2'])

    const denseHits = await engine.v9.searchUnifiedDense(tenant, {
      namespaces: [ns], queryVector: vec, embeddingSpaceId: 'test-1024',
      temporalWindow: { startUtc: null, endUtc: null }, recordedCutoffIso: '2027-01-01T00:00:00Z',
      granularities: ['synthesis'], limit: 5,
    })
    expect(denseHits).toHaveLength(1)
    expect(denseHits[0]?.nodeId).toBe('L3:syn_shared:v2')
    expect(denseHits[0]?.trust).toBe('internal')

    const bm25Hits = await engine.v9.searchUnifiedBm25(tenant, {
      namespaces: [ns], query: 'beta', temporalWindow: { startUtc: null, endUtc: null },
      recordedCutoffIso: '2027-01-01T00:00:00Z', granularities: ['synthesis'], limit: 5,
    })
    expect(bm25Hits.map(h => h.nodeId)).toEqual(['L3:syn_shared:v2'])

    // Q03-R3-020: reject L0/L1 rev != 1 in getV9NodesByIds.
    const badRevMap = await engine.v9.getV9NodesByIds(tenant, {
      namespaces: [ns], nodeIds: ['L1:ep_live_tomb:v2', 'L1:ep_live_tomb:v1'],
      temporalWindow: { startUtc: null, endUtc: null }, recordedCutoffIso: '2027-01-01T00:00:00Z',
    })
    expect(badRevMap.has('L1:ep_live_tomb:v2')).toBe(false)
    expect(badRevMap.has('L1:ep_live_tomb:v1')).toBe(true)

    // Q03-R3-016: explicit v9_episode tombstone over live support hides it from consolidation AND purges on external replay.
    const epNow = (await engine.scopes.getScope(tenant, ns))?.deletionEpoch ?? 1
    await engine.conn.withTenantTransaction(tenant, client =>
      client.query(
        "INSERT INTO memory.v9_tombstones (tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch) VALUES ($1, 'tmb_ep_live', $2, 'v9_episode', 'ep_live_tomb', $3)",
        [tenant.tenantId, ns, epNow],
      ))
    const graphAfterTomb = await engine.v9.listActiveGraphForConsolidation(tenant, ns)
    expect(graphAfterTomb.episodes.some(e => e.episodeId === 'ep_live_tomb')).toBe(false)
    await engine.deletion.replayExternalTombstones(tenant, [{
      tenantId: tenant.tenantId, tombstoneId: 'tmb_ep_live', scopeId: ns, targetType: 'v9_episode',
      targetId: 'ep_live_tomb', targetRevision: null, deletionEpoch: epNow + 1,
      authorizedRequestId: 'replay_ep_live', reason: 'explicit_v9_tombstone', deletedAt: '2026-12-02T00:00:00Z',
    }])
    const epRow = await engine.conn.withTenantTransaction(tenant, client =>
      client.query<{ retention_status: string; narrative_text: string }>(
        "SELECT retention_status, narrative_text FROM memory.v9_episodes WHERE tenant_id = $1 AND episode_id = 'ep_live_tomb'",
        [tenant.tenantId],
      ))
    expect(epRow.rows[0]).toEqual({ retention_status: 'purged', narrative_text: '[PURGED]' })

    // Verify real backup.sh exports v9_tombstones (with target_revision) and layer0_tombstones.closure_fences,
    // and real restore_with_tombstones.sh preserves syn_shared:v2 while replaying without spurious epoch bumps (024/025).
    const fencePayload = [{ fact_id: 'f_fence', prior_revision: 1, revised_revision: 2, recorded_cutoff: '2026-12-01T00:02:00.000Z' }]
    await engine.conn.withTenantTransaction(tenant, async (client) => {
      await client.query(
        `INSERT INTO memory.layer0_tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id,
           deletion_epoch, authorized_request_id, reason, closure_fences
         ) VALUES ($1, 'tmb_l0_fence', $2, 'passage', 'pass_fence_1', $3, 'req_l0', 'fence_test', $4::jsonb)`,
        [tenant.tenantId, ns, epNow, JSON.stringify(fencePayload)],
      )
      await client.query(
        `INSERT INTO memory.tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id,
           target_revision, deletion_epoch, authorized_request_id, reason
         ) VALUES ($1, 'tmb_core_rev1', $2, 'fact', 'fact_rev_target', 1, $3, 'req_core_rev', 'rev_test')`,
        [tenant.tenantId, ns, epNow],
      )
    })
    const tmpDir = await mkdtemp(join(tmpdir(), 'orsus-q03-restore-'))
    const replayDir = await mkdtemp(join(tmpdir(), 'orsus-q03-replay-'))
    const restoredDb = `memory_test_q03rst_${Date.now().toString(36)}`
    const backupEnv = { ...process.env, MEMORY_PG_CONTAINER: isolated.container, POSTGRES_DB: isolated.database }
    try {
      await execFileAsync(join(INFRA_DIR, 'backup.sh'), [tmpDir], { timeout: 60_000, env: backupEnv })
      const files = (await execFileAsync('ls', [tmpDir])).stdout.split('\n').map(s => s.trim())
      const dumpFile = files.find(f => f.endsWith('.dump')) ?? ''
      const exportedTombFile = files.find(f => f.startsWith('tombstones_') && f.endsWith('.jsonl')) ?? ''
      const tombLines = (await readFile(join(tmpDir, exportedTombFile), 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as {
          tombstone_id: string
          target_type: string
          target_id: string
          target_revision: number | null
          closure_fences: unknown[]
        })
      expect(tombLines.find(t => t.tombstone_id === 'tmb_ep_live')?.target_type).toBe('v9_episode')
      expect(tombLines.find(t => t.target_type === 'v9_synthesis' && t.target_id === 'syn_shared')?.target_revision).toBe(1)
      expect(tombLines.find(t => t.tombstone_id === 'tmb_l0_fence')?.closure_fences).toEqual(fencePayload)

      await execFileAsync(
        join(INFRA_DIR, 'restore_with_tombstones.sh'),
        [join(tmpDir, dumpFile), join(tmpDir, exportedTombFile), restoredDb],
        { timeout: 60_000, env: backupEnv },
      )
      const rstEngine = createPgMemoryEngine(getTestPgConfig({ database: restoredDb }))
      try {
        const synRows = await rstEngine.conn.withTenantTransaction(tenant, client =>
          client.query<{ revision: number; retention_status: string }>(
            "SELECT revision, retention_status FROM memory.v9_syntheses WHERE tenant_id = $1 AND synthesis_id = 'syn_shared' ORDER BY revision ASC",
            [tenant.tenantId],
          ))
        expect(synRows.rows).toEqual([
          { revision: 1, retention_status: 'purged' },
          { revision: 2, retention_status: 'active' },
        ])
        const epRowRst = await rstEngine.conn.withTenantTransaction(tenant, client =>
          client.query<{ retention_status: string }>(
            "SELECT retention_status FROM memory.v9_episodes WHERE tenant_id = $1 AND episode_id = 'ep_live_tomb'",
            [tenant.tenantId],
          ))
        expect(epRowRst.rows[0]?.retention_status).toBe('purged')
        const l0RowRst = await rstEngine.conn.withTenantTransaction(tenant, client =>
          client.query<{ closure_fences: unknown[] }>(
            "SELECT closure_fences FROM memory.layer0_tombstones WHERE tenant_id = $1 AND tombstone_id = 'tmb_l0_fence'",
            [tenant.tenantId],
          ))
        expect(l0RowRst.rows[0]?.closure_fences).toEqual(fencePayload)

        // Q03-R4-024: replaying the exact same ledger (with non-null core target_revision=1) must NOT bump deletion_epoch.
        const epochBeforeReplay = (await rstEngine.scopes.getScope(tenant, ns))?.deletionEpoch ?? -1
        const replayEnv = { ...process.env, MEMORY_PG_CONTAINER: isolated.container, POSTGRES_DB: restoredDb }
        await execFileAsync(join(INFRA_DIR, 'backup.sh'), [replayDir], { timeout: 60_000, env: replayEnv })
        const replayFiles = (await execFileAsync('ls', [replayDir])).stdout.split('\n').map(s => s.trim())
        const replayDump = replayFiles.find(f => f.endsWith('.dump')) ?? ''
        const replayTombs = replayFiles.find(f => f.startsWith('tombstones_') && f.endsWith('.jsonl')) ?? ''
        await execFileAsync(
          join(INFRA_DIR, 'restore_with_tombstones.sh'),
          [join(replayDir, replayDump), join(replayDir, replayTombs), restoredDb],
          { timeout: 60_000, env: replayEnv },
        )
        const epochAfterReplay = (await rstEngine.scopes.getScope(tenant, ns))?.deletionEpoch ?? -2
        expect(epochAfterReplay).toBe(epochBeforeReplay)
      } finally {
        await rstEngine.close()
      }
    } finally {
      await execFileAsync('docker', ['exec', isolated.container, 'dropdb', '-U', 'postgres', '--force', '--if-exists', restoredDb])
      await rm(tmpDir, { recursive: true, force: true })
      await rm(replayDir, { recursive: true, force: true })
    }
  }, 90_000)

  it('Q03-R3-017 & 018: preserves deletion receipt IDs on retry and keeps declared bridge obs B when A is deleted', async () => {
    const tenant = createTestTenant('r03_017_018')
    const ns = 'project:r03_017_018'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    const obsA = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'chat', sourceEventId: 'a',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'Source A', enqueueSegmentation: true,
    })
    const obsB = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'orsus-bridge', sourceEventId: 'declared:b',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'Declared B',
      metadata: { orsus_write_origin: 'declared_write' }, enqueueSegmentation: false,
    })
    const scope = await engine.scopes.getScope(tenant, ns)
    const committed = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u1', expectedScopeEpochs: { [ns]: scope?.deletionEpoch ?? 0 },
      actions: [{
        kind: 'new', namespace: ns, cardinality: 'multiple', subjectId: 'proj', predicate: 'fact', value: 'dual',
        qualifiers: {}, epistemicKind: 'reported_fact', statement: 'Dual supported', validFrom: '2026-12-01T00:00:00Z',
        sourceRefs: [{ observationId: obsA.observation.observationId }, { observationId: obsB.observation.observationId }],
        evidenceLinks: [
          { parentType: 'observation', parentId: obsA.observation.observationId, parentRevision: 1, relation: 'supports', originalSourceId: obsA.observation.observationId, evidenceFamilyId: obsA.observation.observationId },
          { parentType: 'observation', parentId: obsB.observation.observationId, parentRevision: 1, relation: 'supports', originalSourceId: obsB.observation.observationId, evidenceFamilyId: obsB.observation.observationId },
        ],
      }],
    })
    const factId = committed.results[0]?.factId ?? ''
    const receipt1 = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'del_a_017_018',
      targets: [{ scopeId: ns, targetType: 'observation', targetId: obsA.observation.observationId }],
    })
    const receipt2 = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'del_a_017_018',
      targets: [{ scopeId: ns, targetType: 'observation', targetId: obsA.observation.observationId }],
    })
    expect(receipt1.revalidatedFactIds).toContain(factId)
    expect(receipt1.cancelledJobIds?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(receipt2.closureObservationIds).toEqual(receipt1.closureObservationIds)
    expect(receipt2.closureFactIds).toEqual(receipt1.closureFactIds)
    expect(receipt2.closureRelationEdgeIds).toEqual(receipt1.closureRelationEdgeIds)
    expect(receipt2.cancelledJobIds).toEqual(receipt1.cancelledJobIds)
    const obsBRow = await engine.conn.withTenantTransaction(tenant, client =>
      client.query<{ retention_status: string }>(
        'SELECT retention_status FROM memory.observations WHERE tenant_id = $1 AND observation_id = $2',
        [tenant.tenantId, obsB.observation.observationId],
      ))
    expect(obsBRow.rows[0]?.retention_status).toBe('active')
  })

  it('Q03-R3-019: serializes transitionJobStatus(cancel) against commitV9ExtractionAndReconciliation without deadlock', async () => {
    const tenant = createTestTenant('r03_019')
    const ns = 'project:r03_019'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    const obs = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'chat', sourceEventId: 'lock1',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'Lock race turn',
      enqueueSegmentation: false,
    })
    const job = await engine.jobs.enqueue(tenant, {
      scopeId: ns, jobType: 'segment', idempotencyKey: `retain:${obs.observation.observationId}`, payload: {},
    })
    const epoch = (await engine.scopes.getScope(tenant, ns))?.deletionEpoch ?? 0

    // Run both concurrent arrival orders; neither may deadlock, and cancel-first rejects reconcile cleanly.
    await engine.jobs.transitionJobStatus(tenant, { jobId: job.job.jobId, namespaces: [ns], action: 'cancel' })
    await expect(engine.v9.commitV9ExtractionAndReconciliation(tenant, {
      namespace: ns, expectedScopeEpoch: epoch, sourceObservationIds: [obs.observation.observationId],
      episodes: [{
        episodeId: 'ep_blocked_cancel', sessionId: 's1', seqStart: 1, seqEnd: 1,
        validFrom: '2026-12-01T00:00:00Z', validTo: null, narrativeText: 'Must not commit',
        supportGroups: [[{ observationId: obs.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('Lock race turn') }]],
      }],
      actions: [], nowIso: '2026-12-01T00:00:00Z',
    })).rejects.toBeInstanceOf(DeletionEpochConflictError)

    // Now test concurrent lock contention with a live job: one holds scope_state FOR UPDATE while cancel waits on scope_state.
    const obs2 = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's1', sourceId: 'chat', sourceEventId: 'lock2',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'Lock race turn 2',
      enqueueSegmentation: false,
    })
    const job2 = await engine.jobs.enqueue(tenant, {
      scopeId: ns, jobType: 'segment', idempotencyKey: `retain:${obs2.observation.observationId}`, payload: {},
    })
    let releaseHolder: () => void = () => {}
    let holderDone: Promise<void> = Promise.resolve()
    const holderReady = new Promise<void>((resolve) => {
      const done = new Promise<void>((r) => { releaseHolder = r })
      holderDone = engine.conn.withTenantTransaction(tenant, async (client) => {
        await client.query(
          'SELECT 1 FROM memory.scope_state WHERE tenant_id = $1 AND scope_id = $2 FOR UPDATE',
          [tenant.tenantId, ns],
        )
        resolve()
        await done
      })
    })
    await holderReady
    const cancelPromise = engine.jobs.transitionJobStatus(tenant, {
      jobId: job2.job.jobId, namespaces: [ns], action: 'cancel',
    })
    try {
      await waitUntil(async () => {
        const waiting = await engine.conn.withTenantTransaction(tenant, client =>
          client.query<{ cnt: string }>(
            "SELECT count(*)::text AS cnt FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'",
            [isolated.database],
          ))
        return Number(waiting.rows[0]?.cnt ?? '0') >= 1
      }, 5_000)
    } finally {
      releaseHolder()
      await holderDone
    }
    const cancelled = await cancelPromise
    expect(cancelled?.status).toBe('cancelled')
  }, 30_000)

  it('Q03-r4 PG parity: 010 deferred update, 011 gap, 012 late writer, 015 tomb rev floor, 017 two-phase/seq, 022 self-release', async () => {
    const tenant = createTestTenant('r04_pg_parity')
    const ns = 'project:r04_pg_parity'
    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    const o1 = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's_r4', sourceId: 'chat', sourceEventId: 'r4_1',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'R4 turn one', enqueueSegmentation: false,
    })
    const o2 = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's_r4', sourceId: 'chat', sourceEventId: 'r4_2',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'R4 turn two', enqueueSegmentation: false,
    })
    const o3 = await engine.observations.ingest(tenant, {
      namespace: ns, ownerId: 'u1', sessionId: 's_r4', sourceId: 'chat', sourceEventId: 'r4_3',
      speakerId: 'u1', speakerRole: 'user', sourceKind: 'direct_statement', content: 'R4 turn three', enqueueSegmentation: false,
    })
    const epoch0 = (await engine.scopes.getScope(tenant, ns))?.deletionEpoch ?? 0

    // Q03-R3-010: untrusted supersession stores epistemic_status = 'deferred', not 'supported'.
    const created = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u1', expectedScopeEpochs: { [ns]: epoch0 },
      actions: [{
        kind: 'new', namespace: ns, cardinality: 'single', subjectId: 'svc', predicate: 'mode', value: 'v1',
        qualifiers: { trust: 'untrusted' }, epistemicKind: 'inference', statement: 'Draft v1',
        validFrom: '2026-12-01T00:00:00Z', recordedAt: '2026-12-01T00:00:01Z',
        sourceRefs: [{ observationId: o1.observation.observationId }],
        evidenceLinks: [{
          parentType: 'observation', parentId: o1.observation.observationId, parentRevision: 1, relation: 'supports',
          originalSourceId: o1.observation.observationId, evidenceFamilyId: o1.observation.observationId,
        }],
      }],
    })
    const oldFactId = created.results[0]?.factId ?? ''
    const updated = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u1', expectedScopeEpochs: { [ns]: epoch0 },
      actions: [{
        kind: 'update', targetFactId: oldFactId, expectedRevision: 1, namespace: ns, cardinality: 'single',
        subjectId: 'svc', predicate: 'mode', value: 'v2', qualifiers: { trust: 'untrusted' },
        epistemicKind: 'inference', epistemicStatus: 'deferred', statement: 'Draft v2',
        changeValidAt: '2026-12-01T00:01:00Z', recordedAt: '2026-12-01T00:01:01Z', relationToPrior: 'supersedes',
        sourceRefs: [{ observationId: o2.observation.observationId }],
        evidenceLinks: [{
          parentType: 'observation', parentId: o2.observation.observationId, parentRevision: 1, relation: 'supports',
          originalSourceId: o2.observation.observationId, evidenceFamilyId: o2.observation.observationId,
        }],
      }],
    })
    const newFactId = updated.results[0]?.factId ?? ''
    const newHist = await engine.facts.getFactHistory(tenant, newFactId)
    expect(newHist[0]?.epistemicStatus).toBe('deferred')

    // Q03-R3-011 (initial gap), Q03-R4-022 (self-owner expired release), Q03-R3-012 (tokenless + late writer).
    const futureIso = new Date(Date.now() + 60_000).toISOString()
    await expect(engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 2, seq_end: 2,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-a', reservation_expires_at: futureIso,
    }, epoch0, [o2.observation.observationId])).rejects.toBeInstanceOf(ConflictError)

    await engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 1, seq_end: 1,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-a', reservation_expires_at: futureIso,
    }, epoch0, [o1.observation.observationId])
    // Self-owner immediate expiry releases lock so writer-b can reclaim immediately without waiting for TTL.
    await engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 1, seq_end: 1,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-a', reservation_expires_at: new Date(0).toISOString(),
    }, epoch0, [o1.observation.observationId])
    await engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 1, seq_end: 1,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-b', reservation_expires_at: futureIso,
    }, epoch0, [o1.observation.observationId])
    // Tokenless completion against writer-b's active reservation must fail.
    await expect(engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 1, seq_end: 1,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: [],
    }, epoch0, [o1.observation.observationId])).rejects.toBeInstanceOf(ConflictError)
    // Writer-b completes [1, 1]; delayed writer-a must abort atomically without committing ep_stale.
    await engine.v9.commitV9ExtractionAndReconciliation(tenant, {
      namespace: ns, expectedScopeEpoch: epoch0, sourceObservationIds: [o1.observation.observationId],
      episodes: [{
        episodeId: 'ep_r4_b', sessionId: 's_r4', seqStart: 1, seqEnd: 1,
        validFrom: '2026-12-01T00:00:00Z', validTo: null, narrativeText: 'Writer B win',
        supportGroups: [[{ observationId: o1.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('R4 turn one') }]],
      }],
      actions: [], nowIso: '2026-12-01T00:00:00Z',
      checkpointCompletion: {
        sessionId: 's_r4', seqStart: 1, seqEnd: 1, passageTargetTokens: 100, passageMaxTokens: 200,
        reservationToken: 'writer-b',
        sourceReceipt: {
          schema_version: 'retain-window-sources.v2', seq_start: 1, seq_end: 1,
          source_dispositions: [{ sequence: 1, disposition: 'grounded' }],
        },
      },
    })
    await expect(engine.v9.commitV9ExtractionAndReconciliation(tenant, {
      namespace: ns, expectedScopeEpoch: epoch0, sourceObservationIds: [o1.observation.observationId],
      episodes: [{
        episodeId: 'ep_r4_stale_a', sessionId: 's_r4', seqStart: 1, seqEnd: 1,
        validFrom: '2026-12-01T00:00:00Z', validTo: null, narrativeText: 'Writer A stale',
        supportGroups: [[{ observationId: o1.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('R4 turn one') }]],
      }],
      actions: [], nowIso: '2026-12-01T00:01:00Z',
      checkpointCompletion: {
        sessionId: 's_r4', seqStart: 1, seqEnd: 1, passageTargetTokens: 100, passageMaxTokens: 200,
        reservationToken: 'writer-a',
        sourceReceipt: {
          schema_version: 'retain-window-sources.v2', seq_start: 1, seq_end: 1,
          source_dispositions: [{ sequence: 1, disposition: 'grounded' }],
        },
      },
    })).rejects.toBeInstanceOf(ConflictError)
    const staleCnt = await engine.conn.withTenantTransaction(tenant, client =>
      client.query<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM memory.v9_episodes WHERE tenant_id = $1 AND episode_id = 'ep_r4_stale_a'",
        [tenant.tenantId],
      ))
    expect(staleCnt.rows[0]?.cnt).toBe('0')

    // MEM-FP-06: delayed tokenless atomic completion and mismatched tokenless checkpoint must both reject cleanly.
    await expect(engine.v9.commitV9ExtractionAndReconciliation(tenant, {
      namespace: ns, expectedScopeEpoch: epoch0, sourceObservationIds: [o1.observation.observationId],
      episodes: [{
        episodeId: 'ep_r4_tokenless_late', sessionId: 's_r4', seqStart: 1, seqEnd: 1,
        validFrom: '2026-12-01T00:00:00Z', validTo: null, narrativeText: 'Late tokenless write',
        supportGroups: [[{ observationId: o1.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('R4 turn one') }]],
      }],
      actions: [], nowIso: '2026-12-01T00:02:00Z',
      checkpointCompletion: {
        sessionId: 's_r4', seqStart: 1, seqEnd: 1, passageTargetTokens: 100, passageMaxTokens: 200,
        sourceReceipt: {
          schema_version: 'retain-window-sources.v2', seq_start: 1, seq_end: 1,
          source_dispositions: [{ sequence: 1, disposition: 'grounded' }],
        },
      },
    })).rejects.toBeInstanceOf(ConflictError)
    const tokenlessCnt = await engine.conn.withTenantTransaction(tenant, client =>
      client.query<{ cnt: string }>(
        "SELECT count(*)::text AS cnt FROM memory.v9_episodes WHERE tenant_id = $1 AND episode_id = 'ep_r4_tokenless_late'",
        [tenant.tenantId],
      ))
    expect(tokenlessCnt.rows[0]?.cnt).toBe('0')
    await expect(engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 1, seq_end: 1,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: ['ep_wrong'],
    }, epoch0, [o1.observation.observationId])).rejects.toBeInstanceOf(ConflictError)
    const idempotent = await engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 1, seq_end: 1,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: ['ep_r4_b'],
    }, epoch0, [o1.observation.observationId])
    expect(idempotent.completed_memcell_ids).toEqual(['ep_r4_b'])

    // Q03-R3-011 (post-completed gap): skipping live seq 2 after completed [1, 1] throws ConflictError.
    await expect(engine.v3.saveRetainCheckpoint(tenant, {
      tenant_id: tenant.tenantId, namespace: ns, session_id: 's_r4', seq_start: 3, seq_end: 3,
      passage_target_tokens: 100, passage_max_tokens: 200, completed_memcell_ids: null,
      reservation_owner: 'writer-c', reservation_expires_at: futureIso,
    }, epoch0, [o3.observation.observationId])).rejects.toBeInstanceOf(ConflictError)

    // Q03-R3-015: imported rev-specific tombstone for v2 forces upsertV9Synthesis to allocate v3 above active v1.
    await engine.v9.upsertV9Synthesis(tenant, {
      namespace: ns, synthesisId: 'syn_floor', communityKey: 'ck_floor',
      validFrom: '2026-12-01T00:00:00Z', validTo: null, coveredLogPosition: 1, summaryText: 'Floor rev one',
      supportGroups: [[{ observationId: o3.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('R4 turn three') }]],
      expectedScopeEpoch: epoch0, nowIso: '2026-12-01T00:00:00Z', trust: 'internal',
    })
    await engine.conn.withTenantTransaction(tenant, client =>
      client.query(
        `INSERT INTO memory.v9_tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id, target_revision, deletion_epoch
         ) VALUES ($1, 'tmb_floor_v2', $2, 'v9_synthesis', 'syn_floor', 2, $3)`,
        [tenant.tenantId, ns, epoch0],
      ))
    const rev3 = await engine.v9.upsertV9Synthesis(tenant, {
      namespace: ns, synthesisId: 'syn_floor', communityKey: 'ck_floor',
      validFrom: '2026-12-01T00:00:00Z', validTo: null, coveredLogPosition: 2, summaryText: 'Floor rev three live',
      supportGroups: [[{ observationId: o3.observation.observationId, start: 0, end: 4, sourceContentHash: sha256Hex('R4 turn three') }]],
      expectedScopeEpoch: epoch0, nowIso: '2026-12-01T00:02:00Z', trust: 'internal',
    })
    expect(rev3.revision).toBe(3)
    const floorGraph = await engine.v9.listActiveGraphForConsolidation(tenant, ns)
    expect(floorGraph.existingSyntheses.map(s => `${s.synthesisId}:v${String(s.revision)}`)).toEqual(['syn_floor:v3'])

    // Q03-R3-017: two-phase finalization persists closure arrays (and is idempotent); later request omits earlier obs.
    const phase1 = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'r4_del_1',
      targets: [{ scopeId: ns, targetType: 'observation', targetId: o1.observation.observationId }],
      stopAfterTombstonePhase: true,
    })
    const finalized = await engine.deletion.finalizeDeletionClosure(tenant, phase1.receiptId)
    const finalizedAgain = await engine.deletion.finalizeDeletionClosure(tenant, phase1.receiptId)
    expect(finalized.closureObservationIds).toContain(o1.observation.observationId)
    expect(finalizedAgain).toEqual(finalized)
    const del2 = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'r4_del_2',
      targets: [{ scopeId: ns, targetType: 'observation', targetId: o2.observation.observationId }],
    })
    expect(del2.closureObservationIds).toEqual([o2.observation.observationId])
  }, 60_000)
})
