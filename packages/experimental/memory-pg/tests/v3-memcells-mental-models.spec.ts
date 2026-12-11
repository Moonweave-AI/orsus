/**
 * Real PostgreSQL 17 + pgvector + ParadeDB BM25 integration tests for migration `004`
 * (v3 MemCells, consolidated Mental Models, Graphiti Edge Invalidation, fail-closed RLS,
 * `D_closure`, and `backup.sh` + `restore_with_tombstones.sh` non-resurrection).
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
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
      embeddings: [{ memcellId: second.memcellId, vector: vec }],
    })
    const alphaDense = await engine.v3.searchMemCellsDense(tenant, {
      scopeIds: ['project:v3'],
      embeddingSpaceId: 'v3-space-alpha',
      queryVector: vec,
      topK: 5,
    })
    expect(alphaDense.map(h => h.memcell.memcellId)).toEqual([first.memcellId])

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
      embeddingSpaceId: 'v3-space-alpha',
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
      embeddingSpaceId: 'v3-space-alpha',
      embeddingVector: makeUnitBasisVector(1024, 22),
      updatedAt: '2026-08-01T12:00:00.000Z',
    })
    expect(mm2.modelId).toBe(mm1.modelId)
    expect(mm2.version).toBe(2)

    const narrowed: TenantContext = { tenantId: tenant.tenantId, scopeSet: ['project:secret'] }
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

  it('purges MemCells & Mental Models via D_closure and prevents resurrection in real backup.sh + restore_with_tombstones.sh', async () => {
    const tenant = createTestTenant('v3_bak')
    const suffix = tenant.tenantId.slice(-10)
    const srcDb = `agent_memory_v3_src_${suffix}`
    const restoreDb = `agent_memory_v3_restore_${suffix}`

    // Create an isolated migrated source DB so real backup.sh + restore_with_tombstones.sh
    // run cleanly without dumping multi-GB historical evaluation tables.
    await execFileAsync('docker', [
      'exec',
      'cantilune-memory-pg',
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-c',
      `CREATE DATABASE "${srcDb}";`,
    ])
    await execFileAsync('sh', [
      '-c',
      `docker exec -i cantilune-memory-pg psql -U postgres -d "${srcDb}" -v ON_ERROR_STOP=1 < "${join(INFRA_DIR, 'init/01-extensions-and-roles.sql')}"`,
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

      const backupEnv = { ...process.env, POSTGRES_DB: srcDb }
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
        { env: process.env },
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
          'cantilune-memory-pg',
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
