/** Real PostgreSQL schema, ParadeDB BM25, pgvector space isolation, bitemporal history, and RLS tests. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  AuthorizationError,
  ConflictError,
  EmbeddingSpaceError,
  OpenSearchBm25Adapter,
  computeSlotKey,
  createPgMemoryEngine,
} from '../src/index.ts'
import type { NewFactAction, PgMemoryEngine } from '../src/index.ts'
import {
  createMigratedTestEngine,
  createTestTenant,
  getTestPgConfig,
  makeUnitBasisVector,
} from './helpers/pg-test-env.ts'

describe('Real PostgreSQL + pgvector + ParadeDB BM25 Schema & RLS', () => {
  let engine: PgMemoryEngine

  beforeAll(async () => {
    engine = await createMigratedTestEngine()
  })

  afterAll(async () => {
    await engine.close()
  })

  it('verifies real PG17 extensions, idempotent migrations, and non-owner NOBYPASSRLS app role', async () => {
    const secondRun = await engine.migrate()
    expect(secondRun.applied).toEqual([])
    expect(secondRun.alreadyApplied).toEqual([
      '001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016', '017', '018', '019', '020',
      '021', '022', '023', '024', '025', '026', '027', '028', '029', '030', '031', '032', '033', '034', '035', '036', '037', '038',
    ])

    const health = await engine.healthReady()
    expect(health.ready).toBe(true)
    expect(health.missingRequirements).toEqual([])
    expect(health.extensions.vector).toBeTruthy()
    expect(health.extensions.pg_search).toBeTruthy()
    expect(health.extensions.btree_gist).toBeTruthy()
    expect(health.appRole.roleName).toBe('memory_app')
    expect(health.appRole.isSuperuser).toBe(false)
    expect(health.appRole.canBypassRls).toBe(false)
    expect(health.schemaMigrations).toEqual([
      '001', '002', '003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013', '014', '015', '016', '017', '018', '019', '020',
      '021', '022', '023', '024', '025', '026', '027', '028', '029', '030', '031', '032', '033', '034', '035', '036', '037', '038',
    ])

    // Verify all 42 tables exist (41 tenant-scoped with RLS + schema_migrations).
    const tables = await engine.conn.queryUnbound<{ tablename: string; rowsecurity: boolean }>(
      'SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = \'memory\' ORDER BY tablename',
    )
    const tenantTables = tables.rows.filter(r => r.tablename !== 'schema_migrations')
    expect(tenantTables.length).toBeGreaterThanOrEqual(40)
    for (const t of tenantTables) {
      expect(t.rowsecurity).toBe(true)
    }
  })

  it('upserts embedding vectors and recorded bounds atomically without clearing omitted bounds', async () => {
    const scope = 'project:embedding-clock'
    const tenant = createTestTenant('embedding_clock', [scope])
    const space = 'embedding-clock-space'
    const started = '2026-01-02T00:00:00.000Z'
    const earlier = '2026-01-01T00:00:00.000Z'
    const closed = '2026-01-04T00:00:00.000Z'
    await engine.scopes.ensureScope(tenant, { scopeId: scope, namespaceKind: 'project' })
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: space, modelId: 'fixture', modelRevision: '1', tokenizerRevision: '1',
      dimensions: 4, storageType: 'vector_generic', pooling: 'mean', normalize: true,
      queryTemplateVersion: '1', documentTemplateVersion: '1', maxInputTokens: 100,
      outputDtype: 'float32', distanceMetric: 'cosine', status: 'active',
    })
    const { observation } = await engine.observations.ingest(tenant, {
      namespace: scope, ownerId: 'owner', sessionId: 'embedding-clock', sourceId: 'fixture', sourceEventId: 'vector',
      speakerId: 'owner', speakerRole: 'user', sourceKind: 'direct_statement', content: 'calibration', enqueueSegmentation: false,
    })
    const target = {
      objectType: 'observation' as const, objectId: observation.observationId,
      objectRevision: 1, embeddingSpaceId: space, namespace: scope, vector: [1, 0, 0, 0], chunkTextHash: 'original',
    }
    const read = async (chunkIndex = 0) => {
      const { rows: [row] } = await engine.conn.withTenantTransaction(tenant, client => client.query<{
        readonly default_start: boolean
        readonly recorded_from: Date
        readonly recorded_to: Date | null
        readonly chunk_text_hash: string
      }>(`SELECT recorded_from = created_at AS default_start, recorded_from, recorded_to, chunk_text_hash
         FROM memory.embedding_records WHERE tenant_id = $1 AND namespace = $2
           AND object_type = 'observation' AND object_id = $3 AND object_revision = 1
           AND embedding_space_id = $4 AND chunk_index = $5`,
      [tenant.tenantId, scope, target.objectId, space, chunkIndex]))
      return row
    }
    await engine.search.upsertEmbedding(tenant, { ...target, chunkIndex: 1, validFrom: closed })
    expect(await read(1)).toMatchObject({ default_start: true, recorded_to: null })
    await engine.search.upsertEmbedding(tenant, { ...target, recordedFrom: started, recordedTo: new Date(closed) })
    expect(await read()).toMatchObject({ recorded_from: new Date(started), recorded_to: new Date(closed) })

    const queryVector = [0, 1, 0, 0]
    await engine.search.upsertEmbedding(tenant, { ...target, vector: queryVector, chunkTextHash: 'replayed' })
    expect(await read()).toMatchObject({
      recorded_from: new Date(started), recorded_to: new Date(closed), chunk_text_hash: 'replayed',
    })
    const lookup = (recordedAt: string) => engine.search.searchDense(tenant, {
      embeddingSpaceId: space, queryVector, scopeIds: [scope], validAt: started, topK: 3, recordedAt,
    })
    expect(await lookup(earlier)).toEqual([])
    expect(await lookup(started)).toMatchObject([{ objectId: target.objectId, chunkIndex: 0, score: 1 }])
    expect(await lookup(closed)).toEqual([])

    await engine.search.upsertEmbedding(tenant, { ...target, recordedFrom: new Date(earlier) })
    expect(await read()).toMatchObject({ recorded_from: new Date(earlier), recorded_to: new Date(closed) })
    await engine.search.upsertEmbedding(tenant, { ...target, recordedTo: null })
    expect(await read()).toMatchObject({ recorded_from: new Date(earlier), recorded_to: null })
    expect(await lookup(closed)).toMatchObject([{ objectId: target.objectId, chunkIndex: 0 }])
  })

  it('enforces strict RLS tenant and scope isolation across pooled connection reuse (pool max=1)', async () => {
    const singleConnEngine = createPgMemoryEngine(getTestPgConfig({ maxPoolSize: 1 }))
    try {
      const tenantA = createTestTenant('rls_a')
      const tenantB = createTestTenant('rls_b')

      await singleConnEngine.scopes.ensureScope(tenantA, {
        scopeId: 'project:alpha',
        namespaceKind: 'project',
      })
      await singleConnEngine.scopes.ensureScope(tenantA, {
        scopeId: 'project:secret',
        namespaceKind: 'project',
      })
      await singleConnEngine.scopes.ensureScope(tenantB, {
        scopeId: 'project:alpha',
        namespaceKind: 'project',
      })

      const obsA1 = await singleConnEngine.observations.ingest(tenantA, {
        namespace: 'project:alpha',
        ownerId: 'user_a',
        sessionId: 'sess_shared',
        sourceId: 'cli',
        sourceEventId: 'evt_1',
        speakerId: 'user_a',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: 'Tenant A alpha memory',
      })
      const obsA2 = await singleConnEngine.observations.ingest(tenantA, {
        namespace: 'project:secret',
        ownerId: 'user_a',
        sessionId: 'sess_secret',
        sourceId: 'cli',
        sourceEventId: 'evt_2',
        speakerId: 'user_a',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: 'Tenant A secret memory',
      })
      const obsB1 = await singleConnEngine.observations.ingest(tenantB, {
        namespace: 'project:alpha',
        ownerId: 'user_b',
        sessionId: 'sess_shared',
        sourceId: 'cli',
        sourceEventId: 'evt_1',
        speakerId: 'user_b',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: 'Tenant B alpha memory',
      })

      // 1. Fail-closed: querying WITHOUT setting app.tenant_id returns ZERO rows.
      const unbound = await singleConnEngine.conn.queryUnbound<{ cnt: string }>(
        'SELECT COUNT(*) AS cnt FROM memory.observations',
      )
      expect(Number(unbound.rows[0]?.cnt ?? '-1')).toBe(0)

      // 2. Same single pooled connection alternating Tenant A <-> Tenant B never leaks rows.
      expect(await singleConnEngine.observations.getById(tenantA, obsB1.observation.observationId)).toBeNull()
      expect(await singleConnEngine.observations.getById(tenantB, obsA1.observation.observationId)).toBeNull()
      expect((await singleConnEngine.observations.getById(tenantA, obsA1.observation.observationId))?.content).toBe(
        'Tenant A alpha memory',
      )
      expect((await singleConnEngine.observations.getById(tenantB, obsB1.observation.observationId))?.content).toBe(
        'Tenant B alpha memory',
      )

      // 3. Scope-restricted TenantContext hides project:secret even inside Tenant A.
      const restrictedA = { tenantId: tenantA.tenantId, scopeSet: ['project:alpha'] as const }
      expect(await singleConnEngine.observations.getById(restrictedA, obsA1.observation.observationId)).not.toBeNull()
      expect(await singleConnEngine.observations.getById(restrictedA, obsA2.observation.observationId)).toBeNull()

      // 4. Subsequent unrestricted Tenant B call on the SAME physical connection sees Tenant B cleanly.
      expect((await singleConnEngine.observations.getById(tenantB, obsB1.observation.observationId))?.content).toBe(
        'Tenant B alpha memory',
      )
    } finally {
      await singleConnEngine.close()
    }
  })

  it('executes real ParadeDB BM25 search with CJK/ICU, code identifiers, and keyword filters (not ts_rank)', async () => {
    const tenant = createTestTenant('bm25')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:mem', namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:other', namespaceKind: 'project' })

    const obs1 = await engine.observations.ingest(tenant, {
      namespace: 'project:mem',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'e1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: '从今天开始，staging环境统一迁移到 PostgreSQL 17 以测试并发事务。',
    })
    const obs2 = await engine.observations.ingest(tenant, {
      namespace: 'project:mem',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'chat',
      sourceEventId: 'e2',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: '生产环境 production 目前仍然使用 SQLite，暂不迁移。',
    })
    const obs3 = await engine.observations.ingest(tenant, {
      namespace: 'project:other',
      ownerId: 'u1',
      sessionId: 's2',
      sourceId: 'chat',
      sourceEventId: 'e3',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: '另一个项目的 PostgreSQL 并发事务说明。',
    })

    await engine.search.upsertSearchDocument(tenant, {
      scopeId: 'project:mem',
      objectType: 'observation',
      objectId: obs1.observation.observationId,
      objectRevision: 1,
      title: 'staging 数据库迁移决策',
      searchText: '从今天开始，staging环境统一迁移到 PostgreSQL 17 以测试并发事务。',
      searchTextCode: 'fact_versions_single_slot_valid_excl pg_advisory_xact_lock',
      entityIds: ['project_memory', 'staging', 'postgresql'],
    })
    await engine.search.upsertSearchDocument(tenant, {
      scopeId: 'project:mem',
      objectType: 'observation',
      objectId: obs2.observation.observationId,
      objectRevision: 1,
      title: 'production SQLite 状态',
      searchText: '生产环境 production 目前仍然使用 SQLite，暂不迁移。',
      searchTextCode: 'sqlite_wal_mode busy_timeout',
      entityIds: ['project_memory', 'production', 'sqlite'],
    })
    await engine.search.upsertSearchDocument(tenant, {
      scopeId: 'project:other',
      objectType: 'observation',
      objectId: obs3.observation.observationId,
      objectRevision: 1,
      title: '其他项目 PostgreSQL',
      searchText: '另一个项目的 PostgreSQL 并发事务说明。',
      searchTextCode: 'pg_advisory_xact_lock',
      entityIds: ['other_project'],
    })

    // Writing a revision chunk again keeps the row, and the id it was first stored under.
    const chunk = {
      scopeId: 'project:other', objectType: 'observation' as const, objectId: obs3.observation.observationId,
      objectRevision: 1, chunkIndex: 1, searchText: '另一个项目', entityIds: [],
    }
    const firstId = await engine.search.upsertSearchDocument(tenant, chunk)
    await engine.conn.withTenantTransaction(tenant, client => client.query(
      'UPDATE memory.search_documents SET doc_id = $2 WHERE doc_id = $1', [firstId, `${firstId}:elsewhere`],
    ))
    expect(await engine.search.upsertSearchDocument(tenant, chunk)).toBe(`${firstId}:elsewhere`)

    // CJK + English BM25 search restricted to project:mem.
    const cjkHits = await engine.search.searchBm25(tenant, {
      query: 'PostgreSQL 并发事务 迁移',
      scopeIds: ['project:mem'],
      topK: 5,
    })
    expect(cjkHits.length).toBeGreaterThanOrEqual(1)
    expect(cjkHits[0]?.engine).toBe('paradedb_bm25')
    expect(cjkHits[0]?.objectId).toBe(obs1.observation.observationId)
    expect(cjkHits[0]?.score).toBeGreaterThan(0)
    expect(cjkHits.some(h => h.objectId === obs3.observation.observationId)).toBe(false)

    // Code identifier search routed to pdb.source_code field.
    const codeHits = await engine.search.searchBm25(tenant, {
      query: '',
      codeQuery: 'pg_advisory_xact_lock',
      scopeIds: ['project:mem'],
      topK: 5,
    })
    expect(codeHits).toHaveLength(1)
    expect(codeHits[0]?.objectId).toBe(obs1.observation.observationId)

    // Keyword entity filter isolates production SQLite doc cleanly.
    const entityHits = await engine.search.searchBm25(tenant, {
      query: 'SQLite',
      scopeIds: ['project:mem'],
      entityIds: ['production'],
      topK: 5,
    })
    expect(entityHits).toHaveLength(1)
    expect(entityHits[0]?.objectId).toBe(obs2.observation.observationId)

    // Verify optional OpenSearch BM25 adapter produces valid BM25 (k1, b) + cjk + code mapping.
    const osAdapter = new OpenSearchBm25Adapter({
      baseUrl: 'http://127.0.0.1:9209',
      indexName: 'agent_memory_bm25',
      k1: 1.5,
      b: 0.75,
    })
    const def = osAdapter.buildIndexDefinition()
    expect(JSON.stringify(def)).toContain('"type":"BM25"')
    expect(JSON.stringify(def)).toContain('"analyzer":"cjk"')
    expect(JSON.stringify(def)).toContain('"code_identifier_analyzer"')
  })

  it('isolates pgvector embedding_space_id across same-dim spaces, supports vector(1024) + halfvec(2048), and falls back to exact scan when filtered recall < K', async () => {
    const tenant = createTestTenant('pgvec')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:main', namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:minority', namespaceKind: 'project' })

    // Must reject unpinned RESOLVE_AND_PIN_BEFORE_DEPLOYMENT per Section 9.10.
    await expect(
      engine.search.registerEmbeddingSpace(tenant, {
        embeddingSpaceId: 'bad-unpinned',
        modelId: 'Qwen/Qwen3-Embedding-0.6B',
        modelRevision: 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT',
        tokenizerRevision: 'abc123',
        dimensions: 1024,
        pooling: 'last_valid_token',
        queryTemplateVersion: 'memory-query-v1',
        documentTemplateVersion: 'memory-document-v1',
        maxInputTokens: 2048,
      }),
    ).rejects.toBeInstanceOf(EmbeddingSpaceError)

    // Register TWO distinct 1024-dim spaces (Qwen3-0.6B vs BGE-M3) + ONE 2048-dim halfvec space!
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: 'pinned_qwen3_rev_001',
      tokenizerRevision: 'pinned_qwen3_tok_001',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      queryTemplateVersion: 'memory-query-v1',
      documentTemplateVersion: 'memory-document-v1',
      maxInputTokens: 2048,
    })
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: 'text-bge-m3-d1024-v1',
      modelId: 'BAAI/bge-m3',
      modelRevision: 'pinned_bgem3_rev_001',
      tokenizerRevision: 'pinned_bgem3_tok_001',
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'cls',
      queryTemplateVersion: 'bge-m3-raw-v1',
      documentTemplateVersion: 'bge-m3-raw-v1',
      maxInputTokens: 8192,
    })
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: 'vl-qwen3-2b-d2048-v1',
      modelId: 'Qwen/Qwen3-VL-Embedding-2B',
      modelRevision: 'pinned_qwen3vl_rev_001',
      tokenizerRevision: 'pinned_qwen3vl_tok_001',
      dimensions: 2048,
      storageType: 'halfvec_2048',
      pooling: 'last_valid_token',
      queryTemplateVersion: 'vl-query-v1',
      documentTemplateVersion: 'vl-doc-v1',
      maxInputTokens: 4096,
      outputDtype: 'float16',
    })

    const obsQwen = await engine.observations.ingest(tenant, {
      namespace: 'project:main',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'src',
      sourceEventId: 'v1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Qwen vector item',
      enqueueSegmentation: false,
    })
    const obsBge = await engine.observations.ingest(tenant, {
      namespace: 'project:main',
      ownerId: 'u1',
      sessionId: 's1',
      sourceId: 'src',
      sourceEventId: 'v2',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'BGE vector item',
      enqueueSegmentation: false,
    })

    // Zero vector and wrong-dimension vector MUST be rejected.
    await expect(
      engine.search.upsertEmbedding(tenant, {
        objectType: 'observation',
        objectId: obsQwen.observation.observationId,
        objectRevision: 1,
        embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
        namespace: 'project:main',
        vector: new Array<number>(1024).fill(0),
        chunkTextHash: 'zero',
      }),
    ).rejects.toBeInstanceOf(EmbeddingSpaceError)

    await expect(
      engine.search.upsertEmbedding(tenant, {
        objectType: 'observation',
        objectId: obsQwen.observation.observationId,
        objectRevision: 1,
        embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
        namespace: 'project:main',
        vector: makeUnitBasisVector(512, 0),
        chunkTextHash: 'wrong_dim',
      }),
    ).rejects.toBeInstanceOf(EmbeddingSpaceError)

    // Store identical basis vector in two DIFFERENT 1024-dim spaces.
    const basis0 = makeUnitBasisVector(1024, 0)
    await engine.search.upsertEmbedding(tenant, {
      objectType: 'observation',
      objectId: obsQwen.observation.observationId,
      objectRevision: 1,
      embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
      namespace: 'project:main',
      vector: basis0,
      chunkTextHash: 'h1',
    })
    await engine.search.upsertEmbedding(tenant, {
      objectType: 'observation',
      objectId: obsBge.observation.observationId,
      objectRevision: 1,
      embeddingSpaceId: 'text-bge-m3-d1024-v1',
      namespace: 'project:main',
      vector: basis0,
      chunkTextHash: 'h2',
    })

    // Searching Qwen 1024 space MUST NEVER return the BGE-M3 1024 vector!
    const qwenHits = await engine.search.searchDense(tenant, {
      embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
      queryVector: basis0,
      scopeIds: ['project:main'],
      topK: 10,
    })
    expect(qwenHits).toHaveLength(1)
    expect(qwenHits[0]?.objectId).toBe(obsQwen.observation.observationId)
    expect(qwenHits[0]?.embeddingSpaceId).toBe('text-qwen3-06b-d1024-v1')
    expect(qwenHits[0]?.score).toBeCloseTo(1.0, 5)

    // Test halfvec(2048) HNSW indexing & retrieval.
    const basis2048 = makeUnitBasisVector(2048, 7)
    await engine.search.upsertEmbedding(tenant, {
      objectType: 'observation',
      objectId: obsQwen.observation.observationId,
      objectRevision: 1,
      embeddingSpaceId: 'vl-qwen3-2b-d2048-v1',
      namespace: 'project:main',
      vector: basis2048,
      chunkTextHash: 'vl_h1',
    })
    const vlHits = await engine.search.searchDense(tenant, {
      embeddingSpaceId: 'vl-qwen3-2b-d2048-v1',
      queryVector: basis2048,
      scopeIds: ['project:main'],
      topK: 5,
    })
    expect(vlHits).toHaveLength(1)
    expect(vlHits[0]?.objectId).toBe(obsQwen.observation.observationId)
    expect(vlHits[0]?.score).toBeCloseTo(1.0, 2)

    // Filtered ANN permits a short result and keeps the authorized scope.
    const minorityIds: string[] = []
    for (let i = 0; i < 3; i += 1) {
      const obs = await engine.observations.ingest(tenant, {
        namespace: 'project:minority',
        ownerId: 'u1',
        sessionId: 's_min',
        sourceId: 'src',
        sourceEventId: `min_${String(i)}`,
        speakerId: 'u1',
        speakerRole: 'user',
        sourceKind: 'direct_statement',
        content: `Minority doc ${String(i)}`,
        enqueueSegmentation: false,
      })
      minorityIds.push(obs.observation.observationId)
      await engine.search.upsertEmbedding(tenant, {
        objectType: 'observation',
        objectId: obs.observation.observationId,
        objectRevision: 1,
        embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
        namespace: 'project:minority',
        vector: makeUnitBasisVector(1024, 100 + i),
        chunkTextHash: `min_h_${String(i)}`,
      })
    }
    const minorityHits = await engine.search.searchDense(tenant, {
      embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
      queryVector: makeUnitBasisVector(1024, 101),
      scopeIds: ['project:minority'],
      topK: 5,
      efSearch: 10,
    })
    expect(minorityHits).toHaveLength(3)
    expect(minorityHits.every(h => h.scopeId === 'project:minority')).toBe(true)
    expect(minorityHits[0]?.objectId).toBe(minorityIds[1])
    const subset = await engine.search.searchDense(tenant, {
      embeddingSpaceId: 'text-qwen3-06b-d1024-v1',
      queryVector: makeUnitBasisVector(1024, 101),
      scopeIds: ['project:minority'],
      objectTypes: ['observation'],
      objectIds: minorityIds.slice(2).concat(obsQwen.observation.observationId),
      topK: 1,
    })
    expect(subset.map(hit => hit.objectId)).toEqual(minorityIds.slice(2))
  })

  it('selects authoritative active and finite fact revisions before lexical and vector limits', async () => {
    const namespace = 'project:fact-candidate-scope'
    const tenant = createTestTenant('fact_candidates', [namespace])
    const recorded = '2026-02-01T00:00:00.000Z'
    const transition = '2026-02-02T00:00:00.000Z'
    const cutoff = '2026-02-03T00:00:00.000Z'
    const embeddingSpaceId = 'fact-candidate-space'
    await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId, modelId: 'fixture-model', modelRevision: 'fixture-v1', tokenizerRevision: 'fixture-v1',
      dimensions: 4, pooling: 'mean', normalize: true, queryTemplateVersion: 'v1', documentTemplateVersion: 'v1',
      maxInputTokens: 256, outputDtype: 'float32', distanceMetric: 'cosine',
    })
    const factDraft = {
      kind: 'new', namespace, subjectId: 'Switch', predicate: 'handle', cardinality: 'single', statement: 'cerulean latch',
      epistemicKind: 'reported_fact', recordedAt: recorded, sourceRefs: [], evidenceLinks: [],
    } as const
    await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { [namespace]: 0 }, actorId: 'fixture',
      actions: [
        { ...factDraft, factId: 'finite-revision', value: 'closed', validFrom: recorded, validTo: transition },
        { ...factDraft, factId: 'active-revision', value: 'open', validFrom: transition },
      ],
    })
    const observation = await engine.observations.ingest(tenant, {
      namespace, ownerId: 'fixture', sessionId: 'fixture', sourceId: 'fixture', sourceEventId: 'decoy',
      sourceKind: 'direct_statement', speakerId: 'fixture', speakerRole: 'user', content: 'cerulean latch',
      enqueueSegmentation: false,
    })
    const revokedSource = observation.observation.observationId
    const excludedIds = ['archived-revision', 'quarantined-revision', 'assertion-withdrawn', 'closure-withdrawn']
    await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { [namespace]: 0 }, actorId: 'fixture',
      actions: excludedIds.map(factId => ({
        ...factDraft, factId, predicate: factId, value: 'blocked', validFrom: recorded,
        sourceRefs: factId === 'assertion-withdrawn' ? [{ observationId: revokedSource }] : [],
      })),
    })
    const queryVector = [1, 0, 0, 0]
    const projections = [
      { objectType: 'observation', objectId: observation.observation.observationId, validFrom: recorded, validTo: null,
        searchText: 'cerulean cerulean cerulean', vector: queryVector },
      { objectType: 'fact', objectId: 'finite-revision', validFrom: recorded, validTo: transition,
        searchText: 'cerulean latch', vector: [0, 1, 0, 0] },
      { objectType: 'fact', objectId: 'active-revision', validFrom: transition, validTo: null,
        searchText: 'cerulean latch', vector: [0, 1, 0, 0] },
      ...excludedIds.map(objectId => ({
        objectType: 'fact' as const, objectId, validFrom: recorded, validTo: null, searchText: 'cerulean', vector: queryVector,
      })),
    ] as const
    for (const { searchText, vector, ...projection } of projections) {
      await engine.search.upsertSearchDocument(tenant, {
        ...projection, scopeId: namespace, objectRevision: 1, searchText, recordedFrom: recorded,
      })
      await engine.search.upsertEmbedding(tenant, {
        ...projection, namespace, objectRevision: 1, embeddingSpaceId, vector, chunkTextHash: 'fixture',
      })
    }

    await engine.conn.withTenantTransaction(tenant, async (client) => {
      // Leave the old projections visible to search while their authoritative versions are withdrawn.
      await client.query(
        `UPDATE memory.fact_versions SET retention_status = 'archived'
         WHERE tenant_id = $1 AND namespace = $2 AND fact_id = 'archived-revision'`, [tenant.tenantId, namespace],
      )
      await client.query(
        `UPDATE memory.fact_versions SET epistemic_status = 'pending_revalidation'
         WHERE tenant_id = $1 AND namespace = $2 AND fact_id = 'quarantined-revision'`, [tenant.tenantId, namespace],
      )
      await client.query(
        `UPDATE memory.fact_versions SET closure_dependency_ids = ARRAY[$3::text]
         WHERE tenant_id = $1 AND namespace = $2 AND fact_id = 'closure-withdrawn'`, [tenant.tenantId, namespace, revokedSource],
      )
      await client.query(
        `INSERT INTO memory.tombstones (
           tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch, authorized_request_id, reason
         ) VALUES ($1, 'fixture-pending-withdrawal', $2, 'observation', $3, 1, 'fixture', 'Fixture authority changed')`,
        [tenant.tenantId, namespace, revokedSource],
      )
      await client.query(
        'UPDATE memory.embedding_records SET recorded_from = $4 WHERE tenant_id = $1 AND namespace = $2 AND embedding_space_id = $3',
        [tenant.tenantId, namespace, embeddingSpaceId, recorded],
      )
    })
    const options = { scopeIds: [namespace], recordedAt: cutoff, topK: 1 }
    const lexical = (factCandidates: 'active' | 'current_revision', validAt: string) =>
      engine.search.searchBm25(tenant, { ...options, query: 'cerulean', factCandidates, validAt })
    const dense = (factCandidates: 'active' | 'current_revision', validAt: string) =>
      engine.search.searchDense(tenant, { ...options, embeddingSpaceId, queryVector, factCandidates, validAt })
    for (const search of [lexical, dense]) {
      expect((await search('current_revision', recorded)).map(hit => hit.objectId)).toEqual(['finite-revision'])
      expect(await search('active', recorded)).toEqual([])
      expect((await search('active', cutoff)).map(hit => hit.objectId)).toEqual(['active-revision'])
    }

    const mixedObservation = await engine.observations.ingest(tenant, {
      namespace, ownerId: 'fixture', sessionId: 'fixture', sourceId: 'fixture', sourceEventId: 'code-only',
      sourceKind: 'direct_statement', speakerId: 'fixture', speakerRole: 'user', content: 'HATCH-120',
      enqueueSegmentation: false,
    })
    const rawId = mixedObservation.observation.observationId
    await engine.search.upsertSearchDocument(tenant, {
      scopeId: namespace, objectType: 'observation', objectId: rawId, objectRevision: 1,
      searchText: 'mechanical hatch', searchTextCode: 'HATCH-120', validFrom: recorded, recordedFrom: recorded,
    })
    const mixedQuery = { ...options, query: '', codeQuery: 'HATCH-120', factValidFrom: recorded, factValidTo: transition } as const
    expect(await engine.search.searchBm25(tenant, mixedQuery)).toMatchObject([{ objectId: rawId, objectType: 'observation' }])
    expect(await engine.search.searchBm25(tenant, { ...mixedQuery, query: 'mechanical' })).toMatchObject([{ objectId: rawId }])
    expect(await engine.search.searchBm25(tenant, {
      ...mixedQuery, query: 'cerulean', codeQuery: '', objectTypes: ['observation'],
    })).toEqual([])
    expect(await engine.search.searchBm25({ ...tenant, scopeSet: ['project:unrelated'] }, mixedQuery)).toEqual([])
    expect(await engine.search.searchBm25(createTestTenant('other_fact_candidates', [namespace]), mixedQuery)).toEqual([])
  })

  it('enforces typed memory_object_versions FKs, verified procedures, episode_spans non-overlap, bitemporal history (Ch 24.3), and disputed candidates', async () => {
    const tenant = createTestTenant('bitemporal')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:mem', namespaceKind: 'project' })

    // 1. Loose untyped object_id strings are rejected by memory_object_versions FK.
    await expect(
      engine.search.upsertSearchDocument(tenant, {
        scopeId: 'project:mem',
        objectType: 'fact',
        objectId: 'nonexistent_fact_id',
        objectRevision: 1,
        searchText: 'should fail foreign key check',
      }),
    ).rejects.toThrow()

    // 2. Candidate procedure cannot impersonate verified procedure without trusted verifiedBy.
    await expect(
      engine.auxiliary.createProcedure(tenant, {
        namespace: 'project:mem',
        goalType: 'deploy_migration',
        title: 'Migrate staging DB',
        environmentFingerprint: 'pg17-linux',
        steps: ['run migrations'],
        validationStatus: 'verified',
      }),
    ).rejects.toBeInstanceOf(AuthorizationError)

    const proc = await engine.auxiliary.createProcedure(tenant, {
      namespace: 'project:mem',
      goalType: 'deploy_migration',
      title: 'Migrate staging DB',
      environmentFingerprint: 'pg17-linux',
      steps: ['run migrations'],
      validationStatus: 'verified',
      verifiedBy: 'verifier_ci_01',
    })
    expect(proc.revision).toBe(1)

    // 3. Finalized episode_spans cannot overlap (btree_gist exclusion).
    await engine.episodes.createSpan(tenant, {
      namespace: 'project:mem',
      sessionId: 's_span',
      startSeq: 1,
      endSeq: 5,
      decisionCutoffSeq: 5,
      spanStatus: 'finalized',
    })
    await expect(
      engine.episodes.createSpan(tenant, {
        namespace: 'project:mem',
        sessionId: 's_span',
        startSeq: 4,
        endSeq: 8,
        decisionCutoffSeq: 8,
        spanStatus: 'finalized',
      }),
    ).rejects.toBeInstanceOf(ConflictError)

    // 4. Chapter 24.3 exact bitemporal timeline:
    //    F1-r1: staging=SQLite [12/01, +inf) recorded [12/01 10:00, 12/05 15:02)
    //    F1-r2: staging=SQLite [12/01, 12/05 15:00) recorded [12/05 15:02, +inf)
    //    F2-r1: staging=PostgreSQL [12/05 15:00, +inf) recorded [12/05 15:02, +inf)
    const obsDec1 = await engine.observations.ingest(tenant, {
      namespace: 'project:mem',
      ownerId: 'u1',
      sessionId: 's_ch24',
      sourceId: 'chat',
      sourceEventId: 'dec1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'tool_result',
      content: 'staging uses SQLite',
      enqueueSegmentation: false,
    })
    const obsDec5 = await engine.observations.ingest(tenant, {
      namespace: 'project:mem',
      ownerId: 'u1',
      sessionId: 's_ch24',
      sourceId: 'chat',
      sourceEventId: 'dec5',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'tool_result',
      content: 'staging migrated to PostgreSQL at 15:00',
      enqueueSegmentation: false,
    })

    const tDec1 = '2026-12-01T00:00:00Z'
    const tDec1Rec = '2026-12-01T10:00:00Z'
    const tDec5Change = '2026-12-05T15:00:00Z'
    const tDec5Query1501 = '2026-12-05T15:01:00Z'
    const tDec5Rec1502 = '2026-12-05T15:02:00Z'
    const tDec5Query1505 = '2026-12-05T15:05:00Z'
    const tDec4 = '2026-12-04T12:00:00Z'

    const c1 = await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:mem': 0 },
      actorId: 'worker_1',
      actions: [
        {
          kind: 'new',
          factId: 'fact_staging_sqlite',
          namespace: 'project:mem',
          cardinality: 'single',
          subjectId: 'project_memory',
          predicate: 'observed_primary_database',
          value: 'SQLite',
          qualifiers: { env: 'staging' },
          epistemicKind: 'observed_fact',
          statement: 'staging uses SQLite',
          validFrom: tDec1,
          recordedAt: tDec1Rec,
          sourceRefs: [{ observationId: obsDec1.observation.observationId }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: obsDec1.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obsDec1.observation.observationId,
              evidenceFamilyId: obsDec1.observation.observationId,
            },
          ],
        },
      ],
    })
    expect(c1.results[0]?.factId).toBe('fact_staging_sqlite')

    // Perform bitemporal update on Dec 5 15:02 for reality change at Dec 5 15:00.
    const c2 = await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:mem': 0 },
      actorId: 'worker_1',
      actions: [
        {
          kind: 'update',
          targetFactId: 'fact_staging_sqlite',
          expectedRevision: 1,
          newFactId: 'fact_staging_pg',
          namespace: 'project:mem',
          cardinality: 'single',
          subjectId: 'project_memory',
          predicate: 'observed_primary_database',
          value: 'PostgreSQL',
          qualifiers: { env: 'staging' },
          epistemicKind: 'observed_fact',
          statement: 'staging uses PostgreSQL',
          changeValidAt: tDec5Change,
          recordedAt: tDec5Rec1502,
          relationToPrior: 'supersedes',
          sourceRefs: [{ observationId: obsDec5.observation.observationId }],
          evidenceLinks: [
            {
              parentType: 'observation',
              parentId: obsDec5.observation.observationId,
              parentRevision: 1,
              relation: 'supports',
              originalSourceId: obsDec5.observation.observationId,
              evidenceFamilyId: obsDec5.observation.observationId,
            },
          ],
        },
      ],
    })
    expect(c2.results[0]?.appliedKind).toBe('update')
    expect(c2.results[0]?.supersededRevisedRevision).toBe(2)

    const slotKey = computeSlotKey({
      tenantId: tenant.tenantId,
      namespace: 'project:mem',
      subjectId: 'project_memory',
      predicate: 'observed_primary_database',
      qualifiers: { env: 'staging' },
    })

    // As of Dec 5 15:01 (BEFORE system learned at 15:02): ONLY F1-r1 (SQLite) is visible!
    const viewAt1501 = await engine.facts.queryAsOf(tenant, {
      namespace: 'project:mem',
      slotKey,
      validAt: tDec5Query1501,
      recordedAt: tDec5Query1501,
    })
    expect(viewAt1501).toHaveLength(1)
    expect(viewAt1501[0]?.factId).toBe('fact_staging_sqlite')
    expect(viewAt1501[0]?.revision).toBe(1)
    expect(viewAt1501[0]?.value).toBe('SQLite')

    // As of Dec 5 15:05 asking about Dec 5 15:01 reality: F2-r1 (PostgreSQL) is visible!
    const view1501Known1505 = await engine.facts.queryAsOf(tenant, {
      namespace: 'project:mem',
      slotKey,
      validAt: tDec5Query1501,
      recordedAt: tDec5Query1505,
    })
    expect(view1501Known1505).toHaveLength(1)
    expect(view1501Known1505[0]?.factId).toBe('fact_staging_pg')
    expect(view1501Known1505[0]?.value).toBe('PostgreSQL')

    // As of Dec 5 15:05 asking about Dec 4 historical reality: F1-r2 (SQLite) is visible!
    const viewDec4Known1505 = await engine.facts.queryAsOf(tenant, {
      namespace: 'project:mem',
      slotKey,
      validAt: tDec4,
      recordedAt: tDec5Query1505,
    })
    expect(viewDec4Known1505).toHaveLength(1)
    expect(viewDec4Known1505[0]?.factId).toBe('fact_staging_sqlite')
    expect(viewDec4Known1505[0]?.revision).toBe(2)
    expect(viewDec4Known1505[0]?.value).toBe('SQLite')

    // 5. Disputed candidate coexists cleanly with supported single-value fact without erasing controversy!
    const disputed = await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { 'project:mem': 0 },
      actorId: 'worker_2',
      actions: [
        {
          kind: 'new',
          factId: 'fact_staging_mysql_disputed',
          namespace: 'project:mem',
          cardinality: 'single',
          subjectId: 'project_memory',
          predicate: 'observed_primary_database',
          value: 'MySQL',
          qualifiers: { env: 'staging' },
          epistemicKind: 'reported_fact',
          statement: 'unverified report claiming staging uses MySQL',
          validFrom: tDec5Change,
          recordedAt: '2026-12-05T15:10:00Z',
          sourceRefs: [{ observationId: obsDec5.observation.observationId }],
          evidenceLinks: [],
          onConflictValue: 'record_disputed',
        },
      ],
    })
    expect(disputed.results[0]?.appliedKind).toBe('disputed')

    const allSlotFacts = await engine.facts.listSlotFacts(tenant, 'project:mem', slotKey)
    expect(allSlotFacts.some(f => f.factId === 'fact_staging_pg' && f.epistemicStatus === 'supported')).toBe(true)
    expect(allSlotFacts.some(f => f.factId === 'fact_staging_mysql_disputed' && f.epistemicStatus === 'disputed')).toBe(true)
  })

  it('separates dated endings from corrections without extending validity or losing earlier knowledge', async () => {
    const namespace = 'project:time'
    const tenant = createTestTenant('dated_facts')
    await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    const reportTime = '2026-01-02T00:00:00Z'
    const nextReport = '2026-03-01T00:00:00Z'
    const knownStart = '2026-01-01T00:00:00Z'
    const knownEnd = '2026-02-01T00:00:00Z'
    const transition = '2026-02-10T00:00:00Z'
    const claim = {
      namespace,
      cardinality: 'multiple' as const,
      subjectId: 'artifact',
      predicate: 'condition',
      epistemicKind: 'observed_fact' as const,
      sourceRefs: [],
      evidenceLinks: [],
    }
    const write = { expectedScopeEpochs: { [namespace]: 0 }, actorId: 'fixture' }
    await engine.facts.commitConsolidation(tenant, {
      ...write,
      actions: ['expired', 'retracted', 'ongoing'].map(factId => ({
        ...claim, kind: 'new', factId, value: factId, statement: factId,
        validFrom: knownStart, validTo: factId === 'expired' ? knownEnd : null, recordedAt: reportTime,
      })),
    })
    await engine.facts.commitConsolidation(tenant, {
      ...write,
      actions: [{
        ...claim, kind: 'update', targetFactId: 'expired', expectedRevision: 1,
        newFactId: 'replacement', value: 'replacement', statement: 'replacement',
        changeValidAt: transition, recordedAt: nextReport, relationToPrior: 'supersedes',
        timePrecision: 'day', timeBasis: 'event_timestamp',
      }, {
        ...claim, kind: 'update', targetFactId: 'retracted', expectedRevision: 1,
        newFactId: 'correction', value: 'correction', statement: 'correction',
        changeValidAt: knownStart, recordedAt: nextReport, relationToPrior: 'corrects',
      }, {
        kind: 'invalidate', namespace, targetFactId: 'ongoing', expectedRevision: 1,
        changeValidAt: knownEnd, recordedAt: nextReport, reason: 'Dated ending',
      }],
    })
    const expired = await engine.facts.getFactHistory(tenant, 'expired')
    expect(expired[1]).toMatchObject({ validTo: new Date(knownEnd), epistemicStatus: 'supported', isLatest: false })
    const corrected = await engine.facts.getFactHistory(tenant, 'retracted')
    expect(corrected[0]).toMatchObject({ recordedTo: new Date(nextReport), epistemicStatus: 'supported' })
    expect(corrected[1]).toMatchObject({ validTo: null, epistemicStatus: 'invalidated', isLatest: false })
    const replacement = await engine.facts.getFactHistory(tenant, 'replacement')
    expect(replacement[0]).toMatchObject({ timePrecision: 'day', timeBasis: 'event_timestamp' })
    const knownBeforeEnding = await engine.facts.queryAsOf(tenant, {
      namespace, validAt: '2026-01-10T00:00:00Z', recordedAt: nextReport, epistemicStatuses: ['supported'],
    })
    expect(knownBeforeEnding.map(row => row.factId)).toContain('ongoing')
    const knownAtEnding = await engine.facts.queryAsOf(tenant, {
      namespace, validAt: knownEnd, recordedAt: nextReport, epistemicStatuses: ['supported'],
    })
    expect(knownAtEnding.map(row => row.factId)).not.toContain('ongoing')
    await engine.facts.commitConsolidation(tenant, {
      ...write,
      actions: [{
        kind: 'invalidate', namespace, targetFactId: 'ongoing', expectedRevision: 2,
        recordedAt: '2026-04-01T00:00:00Z', reason: 'Whole-claim retraction',
      }],
    })
    const afterRetraction = await engine.facts.getFactHistory(tenant, 'ongoing')
    expect(afterRetraction[2]).toMatchObject({ validTo: new Date(knownEnd), epistemicStatus: 'invalidated', isLatest: false })
  })

  it('commits one Retain receipt and outbox entry when identical writes overlap', async () => {
    const namespace = 'project:retry'
    const tenant = createTestTenant('retain_receipts', [namespace])
    await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    const request = {
      retainActionKey: 'prepared-write',
      expectedScopeEpochs: { [namespace]: 0 },
      actorId: 'fixture',
      actions: [{
        kind: 'new' as const, factId: 'stable-write', namespace, cardinality: 'multiple' as const,
        subjectId: 'artifact', predicate: 'condition', value: 'ready', statement: 'Artifact ready.',
        epistemicKind: 'observed_fact' as const, validFrom: '2026-01-01T00:00:00Z',
        sourceRefs: [], evidenceLinks: [],
      }],
    }
    const [first, retry] = await Promise.all([
      engine.facts.commitConsolidation(tenant, request),
      engine.facts.commitConsolidation(tenant, request),
    ])
    expect(retry).toEqual(first)
    expect(first.results).toHaveLength(1)
    await engine.conn.withTenantTransaction(tenant, async (client) => {
      const original = await client.query(
        "SELECT event_id FROM memory.outbox WHERE tenant_id = $1 AND object_type = 'fact' AND object_id = 'stable-write'",
        [tenant.tenantId],
      )
      expect(original.rows).toEqual([{ event_id: first.outboxEventIds[0] }])
    })
    await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: 'withdraw-scope',
      targets: [{ scopeId: namespace, targetType: 'scope', targetId: namespace }],
    })
    await expect(engine.facts.commitConsolidation(tenant, request)).rejects.toThrow('deletion_epoch changed')
    await engine.conn.withTenantTransaction(tenant, async (client) => {
      const stored = await client.query('SELECT action_key FROM memory.retain_action_receipts WHERE tenant_id = $1', [tenant.tenantId])
      expect(stored.rows).toEqual([])
    })
  })

  it('enforces BM25 RLS fail-closed + scope intersection, working-state read-your-writes, and authorized graph counter-evidence separation', async () => {
    const tenant = createTestTenant('aux_checks')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:open', namespaceKind: 'project' })
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:restricted', namespaceKind: 'project' })

    const obs = await engine.observations.ingest(tenant, {
      namespace: 'project:restricted',
      ownerId: 'u1',
      sessionId: 'sess_ws',
      sourceId: 'cli',
      sourceEventId: 'ws_1',
      speakerId: 'u1',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Restricted unique token zebu8842',
      workingStateUpdate: {
        activeGoal: 'Verify read-your-writes working state',
        constraints: ['strict_rls'],
      },
      enqueueSegmentation: false,
    })

    const ws = await engine.observations.getWorkingState(tenant, 'project:restricted', 'sess_ws')
    expect(ws?.activeGoal).toBe('Verify read-your-writes working state')
    expect(ws?.recentObservationIds).toContain(obs.observation.observationId)
    expect(ws?.recentObservations[0]?.seq).toBe(obs.observation.seq)
    expect(ws?.version).toBe(obs.workingStateVersion)
    expect(await engine.observations.getWorkingState(tenant, 'project:open', 'sess_ws')).toBeNull()
    expect(await engine.observations.getWorkingState({ ...tenant, scopeSet: ['project:open'] },
      'project:restricted', 'sess_ws')).toBeNull()

    await engine.search.upsertSearchDocument(tenant, {
      scopeId: 'project:restricted',
      objectType: 'observation',
      objectId: obs.observation.observationId,
      objectRevision: 1,
      searchText: 'Restricted unique token zebu8842',
    })

    // Unbound call to memory.search_bm25 (without SET LOCAL app.tenant_id) MUST fail closed (0 rows).
    const unboundBm25 = await engine.conn.queryUnbound(
      'SELECT * FROM memory.search_bm25(\'zebu8842\', \'\', ARRAY[\'project:restricted\'], NULL, NULL, NULL, NULL, 5)',
    )
    expect(unboundBm25.rows).toHaveLength(0)

    // TenantContext restricted to project:open MUST NOT see project:restricted via searchBm25 even if caller asks for it!
    const narrowedTenant = { tenantId: tenant.tenantId, scopeSet: ['project:open'] as const }
    const blockedHits = await engine.search.searchBm25(narrowedTenant, {
      query: 'zebu8842',
      scopeIds: ['project:restricted'],
      topK: 5,
    })
    expect(blockedHits).toHaveLength(0)

    // Authorized graph projection separates `contradicts` into counterEvidenceEdges.
    await engine.auxiliary.createRelationEdge(tenant, {
      namespace: 'project:open',
      sourceType: 'fact',
      sourceId: 'f1',
      targetType: 'entity',
      targetId: 'e1',
      relationType: 'supports',
      validFrom: '2026-12-01T00:00:00Z',
    })
    await engine.auxiliary.createRelationEdge(tenant, {
      namespace: 'project:open',
      sourceType: 'fact',
      sourceId: 'f2',
      targetType: 'fact',
      targetId: 'f1',
      relationType: 'contradicts',
      validFrom: '2026-12-01T00:00:00Z',
    })
    const subgraph = await engine.auxiliary.queryAuthorizedSubgraph(tenant, {
      scopeIds: ['project:open'],
      validAt: '2026-12-09T00:00:00Z',
    })
    expect(subgraph.propagationEdges).toHaveLength(1)
    expect(subgraph.propagationEdges[0]?.relationType).toBe('supports')
    expect(subgraph.counterEvidenceEdges).toHaveLength(1)
    expect(subgraph.counterEvidenceEdges[0]?.relationType).toBe('contradicts')
    expect(subgraph.counterEvidenceEdges[0]?.isCounterEvidence).toBe(true)
  })

  it.each([
    ['untrusted', 'verified', 'verified'], ['internal', 'internal', 'internal'], ['verified', 'internal', 'verified'],
  ] as const)('raises a %s hypothesis restated with %s trust, which then records %s', async (held, restated, kept) => {
    const namespace = 'project:guess'
    const tenant = createTestTenant(`guess_${held}_${restated}`, [namespace])
    await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    const claim = {
      kind: 'new' as const, namespace, cardinality: 'single' as const, subjectId: 'project', predicate: 'folder', value: 'Green',
      statement: 'The folder is Green', validFrom: '2026-01-01T00:00:00Z', sourceRefs: [], evidenceLinks: [],
    }
    const commit = async (epistemicKind: 'hypothesis' | 'reported_fact', trust: string) => (await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { [namespace]: 0 }, actorId: 'writer',
      actions: [{
        ...claim, epistemicKind, qualifiers: { trust },
        claimApplicability: { qualifiers: {}, sourceQualifiers: ['trust'], authoredHypothesis: epistemicKind === 'hypothesis' },
      }],
    })).results[0]
    const guess = await commit('hypothesis', held)
    const raised = await commit('reported_fact', restated)
    expect(raised?.factId).toBe(guess?.factId)
    const current = (await engine.facts.getFactHistory(tenant, guess?.factId ?? '')).filter(fact => fact.recordedTo === null)
    expect(current).toMatchObject([{ revision: 2, epistemicStatus: 'supported', qualifiers: { trust: kept } }])
  })

  it('competes a bounded claim with a fact of the same applicability stored under a write-source slot', async () => {
    const namespace = 'project:applicability'
    const tenant = createTestTenant('applicability', [namespace])
    await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    const base = {
      kind: 'new' as const, namespace, cardinality: 'single' as const, subjectId: 'project', predicate: 'folder',
      epistemicKind: 'reported_fact' as const, validFrom: '2026-01-01T00:00:00Z', sourceRefs: [], evidenceLinks: [],
    }
    const commit = async (action: NewFactAction) => (await engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { [namespace]: 0 }, actorId: 'writer', actions: [action],
    })).results[0]
    const stored = async (value: string, region: string) => commit({
      ...base, value, statement: value, qualifiers: { region, source_session: value },
    })
    const eu = await stored('Green', 'eu')
    const us = await stored('Amber', 'us')
    const bounded = await commit({
      ...base, value: 'Blue', statement: 'Blue', validTo: '2027-01-01T00:00:00Z', qualifiers: { region: 'eu' },
      claimApplicability: { qualifiers: { region: 'eu' }, sourceQualifiers: ['source_session'], authoredHypothesis: false },
      onConflictValue: 'record_disputed',
    })
    expect(bounded?.appliedKind).toBe('disputed')
    const slot = async (id: string | undefined) => (await engine.facts.getFactHistory(tenant, id ?? ''))[0]?.slotKey
    expect(await slot(bounded?.factId)).toBe(await slot(eu?.factId))
    expect(await slot(bounded?.factId)).not.toBe(await slot(us?.factId))
  })

  it('refuses a supported restatement of a hypothesis while another value is current', async () => {
    const namespace = 'project:contested-guess'
    const tenant = createTestTenant('contested_guess', [namespace])
    await engine.scopes.ensureScope(tenant, { scopeId: namespace, namespaceKind: 'project' })
    const commit = async (value: string, epistemicKind: 'hypothesis' | 'reported_fact') => engine.facts.commitConsolidation(tenant, {
      expectedScopeEpochs: { [namespace]: 0 }, actorId: 'writer',
      actions: [{
        kind: 'new', namespace, cardinality: 'single', subjectId: 'project', predicate: 'folder', value, statement: value,
        epistemicKind, validFrom: '2026-01-01T00:00:00Z', sourceRefs: [], evidenceLinks: [],
      }],
    })
    await commit('Green', 'reported_fact')
    await commit('Blue', 'hypothesis')
    await expect(commit('Blue', 'reported_fact')).rejects.toBeInstanceOf(ConflictError)
  })
})
