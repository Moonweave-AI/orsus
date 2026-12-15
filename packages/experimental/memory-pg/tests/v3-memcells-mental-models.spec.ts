/**
 * Real PostgreSQL 17 + pgvector + ParadeDB BM25 integration tests for migration `004`
 * (v3 MemCells, consolidated Mental Models, Graphiti Edge Invalidation, fail-closed RLS,
 * `D_closure`, and `backup.sh` + `restore_with_tombstones.sh` non-resurrection).
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createPgMemoryEngine,
  resolveMemCellRepositoryConfig,
  sha256Hex,
  type PgMemoryEngine,
  type TenantContext,
} from '../src/index.ts'
import {
  createMigratedTestEngine,
  createTestTenant,
  getTestPgConfig,
  getTestPgContainer,
  makeUnitBasisVector,
} from './helpers/pg-test-env.ts'

const execFileAsync = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const INFRA_DIR = resolve(HERE, '../../../../memory-system/infra')
const FUTURE_CUTOFF = '2026-12-31T23:59:59.000Z'

function alphaHash(input: string): string {
  return Array.from(sha256Hex(input).slice(0, 12))
    .map(ch => String.fromCharCode(97 + (Number.parseInt(ch, 16) % 26)))
    .join('')
}

describe('Real PostgreSQL 17 Migration 004: v3 MemCells & Mental Models', () => {
  let engine: PgMemoryEngine

  beforeAll(async () => {
    engine = await createMigratedTestEngine()
  })

  afterAll(async () => {
    await engine.close()
  })

  it('validates resolveMemCellRepositoryConfig bounds and confirms migration 004 tables + RLS', async () => {
    const spec = resolveMemCellRepositoryConfig({ bm25OverfetchFloor: 32, defaultHnswEfSearch: 48 })
    expect(spec.bm25OverfetchFloor).toBe(32)
    expect(spec.defaultHnswEfSearch).toBe(48)
    expect(() => resolveMemCellRepositoryConfig({ minVectorL2Norm: 0 })).toThrow()

    const tables = await engine.conn.queryUnbound<{ tablename: string; rowsecurity: boolean }>(
      `SELECT tablename, rowsecurity
         FROM pg_tables
        WHERE schemaname = 'memory'
          AND tablename IN ('memcells', 'memcell_embeddings', 'mental_models', 'mental_model_embeddings', 'v3_tombstones')
        ORDER BY tablename`,
    )
    expect(tables.rows).toEqual([
      { tablename: 'memcell_embeddings', rowsecurity: true },
      { tablename: 'memcells', rowsecurity: true },
      { tablename: 'mental_model_embeddings', rowsecurity: true },
      { tablename: 'mental_models', rowsecurity: true },
      { tablename: 'v3_tombstones', rowsecurity: true },
    ])
  })

  it('preserves an incomplete passage for restart and fences the completion write against deletion', async () => {
    const tenant = createTestTenant('retain_marker')
    const namespace = 'project:retain-marker'
    const scope = await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    const stamp = '2026-08-01T10:00:00.000Z'
    const text = 'The archive is in the east room.'
    const stored = await engine.observations.ingest(tenant, {
      ownerId: 'owner',
      namespace,
      sessionId: 'retain_marker',
      sourceId: 'chat',
      sourceEventId: 'archive',
      receivedAt: stamp,
      speakerId: 'owner',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: text,
      enqueueSegmentation: false,
    })
    const observationId = stored.observation.observationId
    const batchKey = sha256Hex(JSON.stringify([observationId]))
    const record = {
      memcellId: 'retain_marker_cell',
      namespace,
      sessionId: 'retain_marker',
      seqStart: stored.observation.seq,
      seqEnd: stored.observation.seq,
      observationIds: [observationId],
      sourceEventIds: ['archive'],
      timeStart: stamp,
      timeEnd: stamp,
      text,
      contentHash: sha256Hex(text),
      retentionStatus: 'active',
      embeddingSpaceId: 'retain-marker',
      completedRetainBatchKeys: [],
      expectedScopeEpoch: scope.deletionEpoch,
      batchObservationIds: [observationId],
      createdAt: stamp,
    } as const
    const interval = {
      tenant_id: tenant.tenantId,
      namespace,
      session_id: record.sessionId,
      seq_start: record.seqStart,
      seq_end: record.seqEnd,
      passage_target_tokens: 64,
      passage_max_tokens: 96,
      completed_memcell_ids: null,
    }
    await engine.v3.saveRetainCheckpoint(tenant, interval, scope.deletionEpoch, [observationId])
    const prepared = { ...interval, prepared_plan: '{"schema_version":"retain-plan.v1"}' }
    await engine.v3.saveRetainCheckpoint(tenant, prepared, scope.deletionEpoch, [observationId])
    const initial = await engine.v3.commitMemCell(tenant, record)
    expect(initial.dedupHit).toBe(false)

    const restarted = createPgMemoryEngine(getTestPgConfig())
    try {
      await expect(restarted.v3.getRetainCheckpoint(tenant, namespace, record.sessionId)).resolves.toMatchObject(prepared)
      const fragmentIds = ['first_fragment', 'second_fragment', 'third_fragment']
      for (const [fragmentIndex, memcellId] of fragmentIds.entries()) {
        await restarted.v3.commitMemCell(tenant, {
          ...record, memcellId, fragmentIndex, contentHash: sha256Hex(memcellId),
        })
      }
      const nearby = await restarted.v3.getAdjacentMemCells(tenant, {
        namespace, sessionId: record.sessionId, anchorSeqStart: record.seqStart,
        anchorSeqEnd: record.seqEnd, anchorFragmentIndex: 1, radius: 1,
      })
      expect(nearby.map(passage => passage.memcellId)).toEqual([fragmentIds[0], fragmentIds[2]])
      const retry = await restarted.v3.commitMemCell(tenant, record)
      expect(retry.dedupHit).toBe(true)
      expect(retry.memcell.completedRetainBatchKeys).toEqual([])
      const finished = { ...record, completedRetainBatchKeys: [batchKey] }
      await restarted.v3.commitMemCell(tenant, finished)
      const completed = await engine.v3.commitMemCell(tenant, record)
      expect(completed.memcell.completedRetainBatchKeys).toEqual([batchKey])
      await engine.deletion.executeDeletion(tenant, {
        authorizedRequestId: 'forget-retry-source',
        targets: [{ scopeId: namespace, targetType: 'observation', targetId: observationId }],
      })
      const cleared = await restarted.v3.getRetainCheckpoint(tenant, namespace, record.sessionId)
      expect(cleared?.prepared_plan).toBeUndefined()
      expect(cleared?.completed_memcell_ids).toBeNull()
      await expect(restarted.v3.commitMemCell(tenant, finished)).rejects.toMatchObject({
        code: 'DELETION_EPOCH_CONFLICT',
      })
    } finally {
      await restarted.close()
    }
  })

  it('commits multilingual (zh/en/ja/code) MemCells & Mental Models with ParadeDB BM25, fail-closed RLS, pgvector space isolation, and Graphiti edge invalidation', async () => {
    const tenant = createTestTenant('v3_ml')
    const otherTenant = createTestTenant('v3_other')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:v3', namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:secret', namespaceKind: 'project' })
    await engine.scopes.ensureScope(otherTenant, { scopeId: 'project:v3', namespaceKind: 'project' })

    const tag = alphaHash(tenant.tenantId)
    const samples = [
      { id: 'zh', text: `我们在成都天府新区上线了智能记忆架构 ${tag}zh`, query: '智能记忆架构' },
      { id: 'en', text: `Circuit breakers trip after five consecutive timeouts ${tag}en`, query: 'consecutive timeouts' },
      { id: 'ja', text: `札幌データセンターの同期レプリケーションを有効化 ${tag}ja`, query: '同期レプリケーション' },
      { id: 'code', text: `Invoke invalidateGraphEdges for ERR_V3_CONFLICT_${tag}`, query: `ERR_V3_CONFLICT_${tag}` },
    ]

    const committedIds: { memcellId: string; obsId: string }[] = []
    for (const [idx, s] of samples.entries()) {
      const obs = await engine.observations.ingest(tenant, {
        namespace: 'project:v3',
        ownerId: 'u_v3',
        sessionId: 'sess_v3',
        sourceId: 'cli',
        sourceEventId: `v3_${s.id}`,
        receivedAt: `2026-08-01T10:0${String(idx)}:00.000Z`,
        speakerId: 'u_v3',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: s.text,
        enqueueSegmentation: false,
      })
      const mcId = `mc_${tenant.tenantId}_${s.id}`
      const res = await engine.v3.commitMemCell(tenant, {
        memcellId: mcId,
        namespace: 'project:v3',
        sessionId: 'sess_v3',
        seqStart: obs.observation.seq,
        seqEnd: obs.observation.seq,
        observationIds: [obs.observation.observationId],
        sourceEventIds: [`v3_${s.id}`],
        timeStart: `2026-08-01T10:0${String(idx)}:00.000Z`,
        timeEnd: `2026-08-01T10:0${String(idx)}:00.000Z`,
        text: s.text,
        contentHash: sha256Hex(s.text),
        retentionStatus: 'active',
        embeddingSpaceId: 'v3-space-alpha',
        createdAt: `2026-08-01T10:0${String(idx)}:00.000Z`,
      })
      expect(res.dedupHit).toBe(false)
      committedIds.push({ memcellId: mcId, obsId: obs.observation.observationId })
    }

    const first = committedIds[0]
    const second = committedIds[1]
    if (!first || !second) throw new Error('Expected committed memcells')

    // Idempotent duplicate MemCell by contentHash.
    const dup = await engine.v3.commitMemCell(tenant, {
      memcellId: 'mc_dup_ignored',
      namespace: 'project:v3',
      sessionId: 'sess_v3',
      seqStart: 1,
      seqEnd: 1,
      observationIds: [first.obsId],
      sourceEventIds: ['v3_zh'],
      timeStart: null,
      timeEnd: null,
      text: samples[0]?.text ?? '',
      contentHash: sha256Hex(samples[0]?.text ?? ''),
      retentionStatus: 'active',
      embeddingSpaceId: 'v3-space-alpha',
      createdAt: '2026-08-01T10:00:00.000Z',
    })
    expect(dup.dedupHit).toBe(true)
    expect(dup.memcell.memcellId).toBe(first.memcellId)

    // Multilingual ParadeDB BM25 search hits all 4 languages.
    for (const [idx, s] of samples.entries()) {
      const hits = await engine.v3.searchMemCellsBm25(tenant, {
        scopeIds: ['project:v3'],
        query: s.query,
        topK: 5,
      })
      expect(hits[0]?.memcell.memcellId).toBe(committedIds[idx]?.memcellId)
    }

    // Fail-closed unbound calls to memory.search_memcells_bm25 & search_mental_models_bm25 return 0 rows.
    const unboundMc = await engine.conn.queryUnbound(
      "SELECT * FROM memory.search_memcells_bm25('consecutive', '', ARRAY['project:v3'], NULL, NULL, 5)",
    )
    expect(unboundMc.rows).toHaveLength(0)
    const unboundMm = await engine.conn.queryUnbound(
      "SELECT * FROM memory.search_mental_models_bm25('consecutive', '', ARRAY['project:v3'], NULL, NULL, 5)",
    )
    expect(unboundMm.rows).toHaveLength(0)

    // Cross-tenant RLS isolation on MemCells.
    const crossTenantHits = await engine.v3.searchMemCellsBm25(otherTenant, {
      scopeIds: ['project:v3'],
      query: 'consecutive timeouts',
      topK: 5,
    })
    expect(crossTenantHits).toHaveLength(0)

    // Space-isolated pgvector MemCell embeddings across same-dim (1024) spaces.
    const vec = makeUnitBasisVector(1024, 21)
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: 'v3-space-beta',
      modelId: 'fixture-generic',
      modelRevision: 'generic-rev',
      tokenizerRevision: 'generic-tokenizer',
      dimensions: 1024,
      storageType: 'vector_generic',
      pooling: 'mean',
      queryTemplateVersion: 'query-v1',
      documentTemplateVersion: 'document-v1',
      maxInputTokens: 4096,
    })
    await engine.v3.upsertMemCellEmbeddings(tenant, {
      namespace: 'project:v3',
      embeddingSpaceId: 'v3-space-alpha',
      modelFingerprint: 'alpha-fp',
      embeddings: [{ memcellId: first.memcellId, vector: vec }],
    })
    await engine.v3.upsertMemCellEmbeddings(tenant, {
      namespace: 'project:v3',
      embeddingSpaceId: 'v3-space-beta',
      modelFingerprint: 'beta-fp',
      embeddings: [
        { memcellId: second.memcellId, vector: vec },
        { memcellId: first.memcellId, vector: makeUnitBasisVector(1024, 22) },
      ],
    })
    const alphaDense = await engine.v3.searchMemCellsDense(tenant, {
      scopeIds: ['project:v3'],
      embeddingSpaceId: 'v3-space-alpha',
      queryVector: vec,
      topK: 5,
    })
    expect(alphaDense.map(h => h.memcell.memcellId)).toEqual([first.memcellId])
    const betaDense = await engine.v3.searchMemCellsDense(tenant, {
      scopeIds: ['project:v3'], sessionId: 'sess_v3', embeddingSpaceId: 'v3-space-beta', queryVector: vec,
      recordedAt: '2026-08-01T10:00:00.000Z', latestEventAt: '2026-08-01T10:00:00.000Z', topK: 5,
    })
    expect(betaDense.map(h => h.memcell.memcellId)).toEqual([first.memcellId])
    expect(betaDense[0]?.rank).toBe(1)

    // MentalModel upsert + version bump + BM25 + dense + dirty marking + narrowed scope RLS.
    const mm1 = await engine.v3.upsertMentalModel(tenant, {
      modelId: `mm_${tenant.tenantId}_profile`,
      namespace: 'project:v3',
      modelKey: 'scope_profile',
      modelKind: 'profile',
      title: 'Scope Profile',
      content: `Chengdu deployment ${tag}profile uses circuit breakers.`,
      sourceFactIds: ['fact_v3_1'],
      sourceMemcellIds: [first.memcellId],
      sourceObservationIds: [first.obsId],
      version: 1,
      dirty: false,
      contentHash: sha256Hex('mm1'),
      embeddingSpaceId: 'v3-space-beta',
      embeddingVector: makeUnitBasisVector(1024, 22),
      updatedAt: '2026-08-01T11:00:00.000Z',
    })
    expect(mm1.version).toBe(1)

    const mm2 = await engine.v3.upsertMentalModel(tenant, {
      modelId: 'mm_ignored_key_collision',
      namespace: 'project:v3',
      modelKey: 'scope_profile',
      modelKind: 'profile',
      title: 'Scope Profile',
      content: `Chengdu deployment ${tag}profile updated with Sapporo replication.`,
      sourceFactIds: ['fact_v3_1'],
      sourceMemcellIds: [first.memcellId],
      sourceObservationIds: [first.obsId],
      version: 1,
      dirty: false,
      contentHash: sha256Hex('mm2'),
      embeddingSpaceId: 'v3-space-beta',
      embeddingVector: makeUnitBasisVector(1024, 22),
      updatedAt: '2026-08-01T12:00:00.000Z',
    })
    expect(mm2.modelId).toBe(mm1.modelId)
    expect(mm2.version).toBe(2)
    const modelDenseQuery = {
      scopeIds: ['project:v3'], modelKind: 'profile', embeddingSpaceId: 'v3-space-beta',
      queryVector: makeUnitBasisVector(1024, 22), topK: 5,
    } as const
    expect(await engine.v3.searchMentalModelsDense(tenant, {
      ...modelDenseQuery, recordedAt: '2026-08-01T11:00:00.000Z',
    })).toEqual([])
    expect((await engine.v3.searchMentalModelsDense(tenant, {
      ...modelDenseQuery, recordedAt: '2026-08-01T12:00:00.000Z',
    })).map(hit => [hit.model.modelId, hit.rank])).toEqual([[mm2.modelId, 1]])

    const narrowed: TenantContext = { tenantId: tenant.tenantId, scopeSet: ['project:secret'] }
    const recent = await engine.v3.listRecentMemCells(tenant, {
      scopeIds: ['project:v3'], limit: 1, recordedAt: FUTURE_CUTOFF,
    })
    expect(recent).toHaveLength(1)
    const hiddenRecent = await engine.v3.listRecentMemCells(narrowed, {
      scopeIds: ['project:v3'], limit: 1, recordedAt: FUTURE_CUTOFF,
    })
    expect(hiddenRecent).toEqual([])
    expect(await engine.v3.listMentalModels(narrowed, { scopeIds: ['project:v3'] })).toHaveLength(0)

    const dirtyMarked = await engine.v3.markMentalModelsDirtyForSources(tenant, {
      namespace: 'project:v3',
      factIds: ['fact_v3_1'],
    })
    expect(dirtyMarked).toBe(1)
    expect((await engine.v3.listMentalModels(tenant, { scopeIds: ['project:v3'], dirtyOnly: true })).map(m => m.modelId)).toEqual([
      mm1.modelId,
    ])

    // Graphiti Edge Invalidation with new 'updates' relation type.
    await engine.auxiliary.createRelationEdge(tenant, {
      namespace: 'project:v3',
      sourceType: 'entity',
      sourceId: 'entity:service_a',
      targetType: 'entity',
      targetId: 'entity:old_region',
      relationType: 'related_to',
      validFrom: '2026-01-01T00:00:00.000Z',
    })
    const invCount = await engine.v3.invalidateGraphEdges(tenant, {
      namespace: 'project:v3',
      sourceId: 'entity:service_a',
      relation: 'related_to',
      validTo: '2026-08-01T00:00:00.000Z',
      nowIso: '2026-08-01T00:00:00.000Z',
    })
    expect(invCount).toBe(1)
    // Same-timestamp and retroactive invalidation MUST clamp valid_to > valid_from (never violate relation_edges_check).
    await engine.auxiliary.createRelationEdge(tenant, {
      namespace: 'project:v3',
      sourceType: 'entity',
      sourceId: 'entity:service_a',
      targetType: 'entity',
      targetId: 'entity:new_region',
      relationType: 'updates',
      validFrom: '2026-08-01T00:00:00.000Z',
    })
    const sameTsInv = await engine.v3.invalidateGraphEdges(tenant, {
      namespace: 'project:v3',
      sourceId: 'entity:service_a',
      relation: 'updates',
      validTo: '2026-08-01T00:00:00.000Z',
      nowIso: '2026-08-01T00:00:00.000Z',
    })
    expect(sameTsInv).toBe(1)
  })

  it('fences mental model writes against deletion and rebuilds surviving evidence with a fresh identity', async () => {
    const namespace = 'project:observer-fence'
    const tenant = createTestTenant('observer_fence', [namespace])
    const initial = await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    const observation = await engine.observations.ingest(tenant, {
      namespace,
      ownerId: 'observer_tester',
      sessionId: 'fenced_session',
      sourceId: 'cli',
      sourceEventId: 'revoked_turn',
      speakerId: 'observer_tester',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Retained text before deletion.',
      enqueueSegmentation: false,
    })
    const obsId = observation.observation.observationId
    const observedModel = {
      modelId: 'mm_old_timeline',
      namespace,
      expectedScopeEpoch: initial.deletionEpoch,
      modelKey: 'scope_timeline',
      modelKind: 'timeline',
      title: 'Observation timeline',
      content: 'Derived text before deletion',
      sourceFactIds: [],
      sourceMemcellIds: [],
      sourceObservationIds: [obsId],
      version: 1,
      dirty: false,
      contentHash: sha256Hex('derived text'),
      embeddingSpaceId: '',
      updatedAt: '2026-08-01T15:02:00.000Z',
    } as const
    await engine.v3.upsertMentalModel(tenant, observedModel)
    await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'forget_observer_source',
      targets: [{ scopeId: namespace, targetType: 'observation', targetId: obsId }],
    })
    await expect(engine.v3.upsertMentalModel(tenant, observedModel)).rejects.toMatchObject({
      code: 'DELETION_EPOCH_CONFLICT',
    })
    const current = await engine.scopes.getScope(tenant, namespace)
    if (current === null) throw new Error('Expected scoped state')
    await expect(engine.v3.upsertMentalModel(tenant, {
      ...observedModel,
      modelId: 'mm_new_identity_with_revoked_source',
      expectedScopeEpoch: current.deletionEpoch,
    })).rejects.toMatchObject({ code: 'DELETION_EPOCH_CONFLICT' })
    const rebuilt = await engine.v3.upsertMentalModel(tenant, {
      ...observedModel,
      modelId: 'mm_rebuilt_timeline',
      expectedScopeEpoch: current.deletionEpoch,
      content: 'No revoked information',
      contentHash: sha256Hex('surviving text'),
      sourceObservationIds: [],
    })
    expect(rebuilt.modelId).toBe('mm_rebuilt_timeline')
    expect(await engine.v3.listMentalModels(tenant, { scopeIds: [namespace] })).toEqual([rebuilt])
  })

  it('purges MemCells & Mental Models via D_closure and prevents resurrection in real backup.sh + restore_with_tombstones.sh', async () => {
    const tenant = createTestTenant('v3_bak')
    const suffix = tenant.tenantId.slice(-10)
    const srcDb = `agent_memory_v3_src_${suffix}`
    const restoreDb = `agent_memory_v3_restore_${suffix}`
    const container = await getTestPgContainer()
    const containerEnv = { ...process.env, MEMORY_PG_CONTAINER: container }

    // Create an isolated migrated source DB so real backup.sh + restore_with_tombstones.sh
    // run cleanly without dumping multi-GB historical evaluation tables.
    await execFileAsync('docker', [
      'exec',
      container,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-c',
      `CREATE DATABASE "${srcDb}";`,
    ])
    const bootstrap = await readFile(join(INFRA_DIR, 'init/01-extensions-and-roles.sql'), 'utf8')
    await execFileAsync('docker', [
      'exec', container, 'psql', '-U', 'postgres', '-d', srcDb, '-v', 'ON_ERROR_STOP=1', '-c', bootstrap,
    ])

    const srcEngine = createPgMemoryEngine(getTestPgConfig({ database: srcDb }))
    const backupDir1 = await mkdtemp(join(tmpdir(), 'orsus-v3-bak1-'))
    const backupDir2 = await mkdtemp(join(tmpdir(), 'orsus-v3-bak2-'))
    try {
      await srcEngine.migrate()
      await srcEngine.scopes.ensureScope(tenant, { scopeId: 'project:v3bak', namespaceKind: 'project' })

      const secretToken = `zxqvthree${alphaHash(tenant.tenantId)}`
      const keepToken = `mvkvthree${alphaHash(`${tenant.tenantId}:keep`)}`
      const embSpaceId = `v3-bak-space-${tenant.tenantId}`

      const obsSecret = await srcEngine.observations.ingest(tenant, {
        namespace: 'project:v3bak',
        ownerId: 'u_bak',
        sessionId: 'sess_v3bak',
        sourceId: 'cli',
        sourceEventId: 'v3bak_secret',
        speakerId: 'u_bak',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: `Secret v3 payload ${secretToken}`,
        enqueueSegmentation: false,
      })
      const obsKeep = await srcEngine.observations.ingest(tenant, {
        namespace: 'project:v3bak',
        ownerId: 'u_bak',
        sessionId: 'sess_v3bak',
        sourceId: 'cli',
        sourceEventId: 'v3bak_keep',
        speakerId: 'u_bak',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: `Surviving v3 payload ${keepToken}`,
        enqueueSegmentation: false,
      })

      const mcSecretId = `mc_secret_${tenant.tenantId}`
      const mcKeepId = `mc_keep_${tenant.tenantId}`
      const mmSecretId = `mm_secret_${tenant.tenantId}`
      const secretVec = makeUnitBasisVector(1024, 37)

      await srcEngine.v3.commitMemCell(tenant, {
        memcellId: mcSecretId,
        namespace: 'project:v3bak',
        sessionId: 'sess_v3bak',
        seqStart: obsSecret.observation.seq,
        seqEnd: obsSecret.observation.seq,
        observationIds: [obsSecret.observation.observationId],
        sourceEventIds: ['v3bak_secret'],
        timeStart: null,
        timeEnd: null,
        text: `Secret v3 dialogue ${secretToken}`,
        contentHash: sha256Hex(secretToken),
        retentionStatus: 'active',
        embeddingSpaceId: embSpaceId,
        embeddingVector: secretVec,
        createdAt: '2026-08-01T15:00:00.000Z',
      })
      await srcEngine.v3.commitMemCell(tenant, {
        memcellId: mcKeepId,
        namespace: 'project:v3bak',
        sessionId: 'sess_v3bak',
        seqStart: obsKeep.observation.seq,
        seqEnd: obsKeep.observation.seq,
        observationIds: [obsKeep.observation.observationId],
        sourceEventIds: ['v3bak_keep'],
        timeStart: null,
        timeEnd: null,
        text: `Surviving v3 dialogue ${keepToken}`,
        contentHash: sha256Hex(keepToken),
        retentionStatus: 'active',
        embeddingSpaceId: embSpaceId,
        createdAt: '2026-08-01T15:01:00.000Z',
      })
      await srcEngine.v3.upsertMentalModel(tenant, {
        modelId: mmSecretId,
        namespace: 'project:v3bak',
        modelKey: `entity:${secretToken}`,
        modelKind: 'entity',
        title: `Profile ${secretToken}`,
        content: `Synthesized summary referencing ${secretToken}`,
        sourceFactIds: [],
        sourceMemcellIds: [mcSecretId],
        sourceObservationIds: [obsSecret.observation.observationId],
        version: 1,
        dirty: false,
        contentHash: sha256Hex(`mm:${secretToken}`),
        embeddingSpaceId: embSpaceId,
        embeddingVector: secretVec,
        updatedAt: '2026-08-01T15:02:00.000Z',
      })

      const backupEnv = { ...containerEnv, POSTGRES_DB: srcDb }
      // 1. Pre-deletion backup.
      await execFileAsync(join(INFRA_DIR, 'backup.sh'), [backupDir1], { env: backupEnv })
      const dump1Name = (await readdir(backupDir1)).find(f => f.endsWith('.dump'))
      if (!dump1Name) throw new Error('Expected pg_dump file')

      // 2. Delete obsSecret via D_closure -> MUST purge mcSecret, mmSecret, and both embeddings!
      const receipt = await srcEngine.deletion.executeDeletion(tenant, {
        authorizedRequestId: 'req_v3_bak_del',
        targets: [{ scopeId: 'project:v3bak', targetType: 'observation', targetId: obsSecret.observation.observationId }],
      })
      expect(receipt.purgedCounts.memcells).toBe(1)
      expect(receipt.purgedCounts.memcellEmbeddings).toBe(1)
      expect(receipt.purgedCounts.mentalModels).toBe(1)
      expect(receipt.purgedCounts.mentalModelEmbeddings).toBe(1)

      expect(
        await srcEngine.v3.searchMemCellsBm25(tenant, { scopeIds: ['project:v3bak'], query: secretToken, topK: 5 }),
      ).toHaveLength(0)
      expect(
        await srcEngine.v3.searchMentalModelsBm25(tenant, { scopeIds: ['project:v3bak'], query: secretToken, topK: 5 }),
      ).toHaveLength(0)
      expect(
        await srcEngine.v3.searchMentalModelsDense(tenant, {
          scopeIds: ['project:v3bak'],
          embeddingSpaceId: embSpaceId,
          queryVector: secretVec,
          topK: 5,
        }),
      ).toHaveLength(0)

      // 3. Export post-deletion tombstones (includes v3_tombstones) and restore pre-deletion dump.
      await execFileAsync(join(INFRA_DIR, 'backup.sh'), [backupDir2], { env: backupEnv })
      const tomb2Name = (await readdir(backupDir2)).find(f => f.endsWith('.jsonl'))
      if (!tomb2Name) throw new Error('Expected tombstone ledger')

      await execFileAsync(
        join(INFRA_DIR, 'restore_with_tombstones.sh'),
        [join(backupDir1, dump1Name), join(backupDir2, tomb2Name), restoreDb],
        { env: containerEnv },
      )

      const restoredEngine = createPgMemoryEngine(getTestPgConfig({ database: restoreDb }))
      try {
        expect(
          await restoredEngine.v3.searchMemCellsBm25(tenant, { scopeIds: ['project:v3bak'], query: secretToken, topK: 5 }),
        ).toHaveLength(0)
        expect(
          await restoredEngine.v3.searchMemCellsDense(tenant, {
            scopeIds: ['project:v3bak'],
            embeddingSpaceId: embSpaceId,
            queryVector: secretVec,
            topK: 5,
          }),
        ).toHaveLength(0)
        expect(
          await restoredEngine.v3.searchMentalModelsBm25(tenant, {
            scopeIds: ['project:v3bak'],
            query: secretToken,
            recordedAt: FUTURE_CUTOFF,
            topK: 5,
          }),
        ).toHaveLength(0)
        expect(
          await restoredEngine.v3.searchMentalModelsDense(tenant, {
            scopeIds: ['project:v3bak'],
            embeddingSpaceId: embSpaceId,
            queryVector: secretVec,
            topK: 5,
          }),
        ).toHaveLength(0)

        // Surviving MemCell MUST remain retrievable!
        const keepHits = await restoredEngine.v3.searchMemCellsBm25(tenant, {
          scopeIds: ['project:v3bak'],
          query: keepToken,
          topK: 5,
        })
        expect(keepHits.map(h => h.memcell.memcellId)).toEqual([mcKeepId])
      } finally {
        await restoredEngine.close()
      }
    } finally {
      await srcEngine.close()
      await rm(backupDir1, { recursive: true, force: true })
      await rm(backupDir2, { recursive: true, force: true })
      for (const dbName of [srcDb, restoreDb]) {
        await execFileAsync('docker', [
          'exec',
          container,
          'psql',
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-c',
          `DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`,
        ]).catch(() => undefined)
      }
    }
  }, 60_000)

  it('fetches fact #1 of >100 facts cleanly by ID via getFactsByIds with PG RLS, activeOnly, supersession, and tombstone filtering', async () => {
    const tenant = createTestTenant('v3_fids')
    const otherTenant = createTestTenant('v3_fids_other')
    const ns = 'project:v3_fids'
    const otherNs = 'project:v3_fids_other'

    await engine.scopes.ensureScope(tenant, { scopeId: ns, namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenant, { scopeId: otherNs, namespaceKind: 'project' })
    await engine.scopes.ensureScope(otherTenant, { scopeId: ns, namespaceKind: 'project' })

    const obs = await engine.observations.ingest(tenant, {
      namespace: ns,
      ownerId: 'u_fids',
      sessionId: 'sess_fids',
      sourceId: 'cli',
      sourceEventId: 'fids_seed_1',
      speakerId: 'u_fids',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Seed observation for 120 PG facts.',
      enqueueSegmentation: false,
    })

    const scopeState = await engine.scopes.getScope(tenant, ns)
    if (!scopeState) throw new Error('Expected scopeState')
    const actions = Array.from({ length: 120 }, (_, i) => ({
      kind: 'new' as const,
      namespace: ns,
      cardinality: 'single' as const,
      subjectId: `entity_${String(i + 1).padStart(3, '0')}`,
      predicate: 'attribute',
      value: `val_${String(i + 1).padStart(3, '0')}`,
      epistemicKind: 'reported_fact' as const,
      statement: `PG entity ${String(i + 1)} has value ${String(i + 1)}.`,
      validFrom: '2026-01-01T00:00:00.000Z',
      validTo: null,
      recordedAt: '2026-01-01T00:00:00.000Z',
      sourceRefs: [{ observationId: obs.observation.observationId, start: 0, end: 10 }],
      evidenceLinks: [
        {
          parentType: 'observation' as const,
          parentId: obs.observation.observationId,
          parentRevision: 1,
          relation: 'supports' as const,
          originalSourceId: obs.observation.observationId,
          evidenceFamilyId: `pg_fam_${String(i + 1)}`,
        },
      ],
    }))

    const commitRes = await engine.facts.commitConsolidation(tenant, {
      actorId: 'u_fids',
      expectedScopeEpochs: { [ns]: scopeState.deletionEpoch },
      requiredSources: [{ objectType: 'observation', objectId: obs.observation.observationId }],
      actions,
    })
    expect(commitRes.results).toHaveLength(120)
    const firstId = commitRes.results[0]?.factId
    const secondId = commitRes.results[1]?.factId
    const midId = commitRes.results[59]?.factId
    const lastId = commitRes.results[119]?.factId
    if (!firstId || !secondId || !midId || !lastId) throw new Error('Expected 120 applied facts')

    // Fetch fact #1 despite 119 newer facts (zero 60-fact recency cap), preserving requested order.
    const fetched = await engine.facts.getFactsByIds(tenant, {
      namespaces: [ns],
      factIds: [firstId, midId, lastId],
      activeOnly: true,
    })
    expect(fetched.map(f => f.factId)).toEqual([firstId, midId, lastId])
    expect(fetched[0]?.isLatest).toBe(true)

    // Cross-namespace and cross-tenant RLS MUST return empty.
    expect(
      await engine.facts.getFactsByIds(tenant, {
        namespaces: [otherNs],
        factIds: [firstId],
        activeOnly: true,
      }),
    ).toHaveLength(0)
    expect(
      await engine.facts.getFactsByIds(otherTenant, {
        namespaces: [ns],
        factIds: [firstId],
        activeOnly: true,
      }),
    ).toHaveLength(0)

    // Supersede fact #1 and tombstone fact #2.
    await engine.facts.commitConsolidation(tenant, {
      actorId: 'u_fids',
      expectedScopeEpochs: { [ns]: scopeState.deletionEpoch },
      requiredSources: [{ objectType: 'observation', objectId: obs.observation.observationId }],
      actions: [
        {
          kind: 'update',
          targetFactId: firstId,
          expectedRevision: 1,
          namespace: ns,
          cardinality: 'single',
          subjectId: 'entity_001',
          predicate: 'attribute',
          value: 'val_001_updated',
          epistemicKind: 'reported_fact',
          statement: 'PG entity 1 now has updated value.',
          changeValidAt: '2026-06-01T00:00:00.000Z',
          newValidTo: null,
          recordedAt: '2026-06-01T00:00:00.000Z',
          relationToPrior: 'supersedes',
          sourceRefs: [{ observationId: obs.observation.observationId, start: 0, end: 10 }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: obs.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obs.observation.observationId,
              evidenceFamilyId: 'pg_fam_001_upd',
            },
          ],
        },
      ],
    })
    await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: `del_f2_${tenant.tenantId}`,
      targets: [{ scopeId: ns, targetType: 'fact', targetId: secondId }],
    })

    // activeOnly: true MUST exclude superseded fact #1 AND tombstoned fact #2.
    const activeOnlyHits = await engine.facts.getFactsByIds(tenant, {
      namespaces: [ns],
      factIds: [firstId, secondId, midId],
      activeOnly: true,
    })
    expect(activeOnlyHits.map(f => f.factId)).toEqual([midId])

    // activeOnly: false returns latest non-tombstoned revision of fact #1 + midId, still excluding tombstoned fact #2.
    const allLiveHits = await engine.facts.getFactsByIds(tenant, {
      namespaces: [ns],
      factIds: [firstId, secondId, midId],
      activeOnly: false,
    })
    expect(allLiveHits.map(f => f.factId)).toEqual([firstId, midId])
    expect(allLiveHits[0]?.validTo?.toISOString()).toBe('2026-06-01T00:00:00.000Z')
    expect(allLiveHits[0]?.isLatest).toBe(false)
  })
})
