/**
 * REAL end-to-end live integration test exercising the complete 8-stage pipeline,
 * Ch. 20.1 REST API, and Orsus Cordis `ctx.memory` bridge against:
 * - REAL ParadeDB PostgreSQL 17 + pgvector + RLS (`@moonweaveai/orsus-experimental-memory-pg`)
 * - REAL mathematical kernel (`@moonweaveai/orsus-experimental-memory-math`)
 * - REAL local `<=3B` model worker on Apple M5 MPS (`Qwen3-Embedding-0.6B`, `Qwen3-Reranker-0.6B`,
 *   `mDeBERTa-v3-base-mnli-xnli`) via `@moonweaveai/orsus-experimental-memory-models` (`ModelGateway`)
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import {
  ModelGateway,
  PINNED_LOCAL_MODEL_REVISIONS,
  loadRuntimeCredentials,
} from '@moonweaveai/orsus-experimental-memory-models'
import { createPgMemoryEngine, type PgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import { SessionId } from '@moonweaveai/orsus-session'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getTestPgConfig } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { createMemoryMathAdapter } from '../src/adapters/math-adapter.ts'
import { createModelGatewayAdapter } from '../src/adapters/model-gateway.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { createMemoryHttpServer, type MemoryHttpServerHandle } from '../src/api/server.ts'
import { applyMemoryPipelineBridge, OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { startLiveMemoryServer } from '../src/live-server.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { GraphRelationEdge, PrincipalContext, QualifiedNamespace } from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createStubModelPort } from './helpers.ts'

const EMBEDDING_SPACE_ID = 'emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d1024-last_valid_token-ab1a3beade'
const QWEN_EMBED_REV = PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B']
  ?? '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3'

const ROOT_ENV_CANDIDATES = [
  resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', '.env'),
  resolve(import.meta.dirname, '..', '..', '..', '..', '.env'),
].filter(p => existsSync(p))

function createTestEngine(): PgMemoryEngine {
  return createPgMemoryEngine({
    host: process.env.MEMORY_PG_HOST ?? '127.0.0.1',
    port: Number(process.env.MEMORY_PG_PORT ?? '5439'),
    database: process.env.POSTGRES_DB ?? 'agent_memory',
    appUser: process.env.MEMORY_PG_APP_USER ?? 'memory_app',
    appPassword: process.env.MEMORY_PG_APP_PASSWORD ?? 'memory_app_dev',
    migratorUser: process.env.MEMORY_PG_MIGRATOR_USER ?? 'memory_migrator',
    migratorPassword: process.env.MEMORY_PG_MIGRATOR_PASSWORD ?? 'memory_migrator_dev',
    maxPoolSize: 8,
    statementTimeoutMs: 15_000,
  })
}

function registerFixtureEmbeddingSpace(engine: PgMemoryEngine, tenantId: string, namespace: QualifiedNamespace): Promise<unknown> {
  return engine.search.registerEmbeddingSpace(
    { tenantId, scopeSet: [namespace] },
    {
      embeddingSpaceId: EMBEDDING_SPACE_ID,
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: QWEN_EMBED_REV,
      tokenizerRevision: QWEN_EMBED_REV,
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      normalize: true,
      queryTemplateVersion: 'memory-query-v1',
      documentTemplateVersion: 'none',
      maxInputTokens: 8192,
      outputDtype: 'float16',
      distanceMetric: 'cosine',
      status: 'active',
    },
  )
}

it('switches Memory Settings from SQLite to a ready PostgreSQL database and back without copying facts', async () => {
  const databaseEngine = createTestEngine()
  try {
    await databaseEngine.migrate()
  } finally {
    await databaseEngine.close()
  }
  const { host, port, appUser, appPassword, database } = getTestPgConfig()
  const url = new URL(`postgresql://${host}:${port}/${database}?sslmode=disable&pool_max=6`)
  url.username = appUser
  url.password = appPassword
  const dir = mkdtempSync(join(tmpdir(), 'orsus-settings-switch-'))
  const ctx = new Context()
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
    path: join(dir, 'local.sqlite'),
    localModelDir: join(dir, 'models'),
    legacySqlitePath: join(dir, 'old.sqlite'),
    tenantId: `switch_${randomBytes(8).toString('hex')}`,
  })
  try {
    await fiber
    const engine = ctx.memoryEngine
    if (engine === undefined) throw new Error('Missing memory engine')
    const resident = ResidentId('local-only')
    const fact = await ctx.memory.remember({
      resident, statement: 'Only the local store contains this sentence.', entities: [], validFrom: new Date(),
      source: { session: SessionId('local-session'), seq: 1 }, trust: 'verified',
    })
    await expect(engine.testPostgresConnection({ connectionString: url.href })).resolves.toMatchObject({ ok: true })
    await expect(engine.updateEngineSettings({ storageMode: 'postgres', postgresUrl: url.href })).resolves.toMatchObject({
      storageMode: 'postgres', postgresSslMode: 'disable', postgresMaxPoolSize: 6, doctor: { database: { ready: true } },
    })
    await expect(ctx.memory.hasCurrentFact(resident, fact)).resolves.toBe(false)
    await expect(engine.updateEngineSettings({ storageMode: 'embedded' })).resolves.toMatchObject({
      storageMode: 'embedded', doctor: { database: { ready: true } },
    })
    await expect(ctx.memory.hasCurrentFact(resident, fact)).resolves.toBe(true)
  } finally {
    await fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('round-trips PostgreSQL graph source spans and fences a deleted edge in recall and projection', async () => {
  const engine = createTestEngine()
  try {
    await engine.migrate()
    const tenantId = `edge_spans_${randomBytes(6).toString('hex')}`
    const ns: QualifiedNamespace = 'project:graph-test'
    const ctx = { tenantId, scopeSet: [ns] }
    await engine.scopes.ensureScope(ctx, { scopeId: ns, namespaceKind: 'project' })
    const ingested = await engine.observations.ingest(ctx, {
      namespace: ns,
      ownerId: 'writer',
      sessionId: 'session',
      sourceId: 'chat',
      sourceEventId: 'graph-event',
      speakerId: 'writer',
      speakerRole: 'user',
      sourceKind: 'direct_statement',
      content: 'Graph source.',
      enqueueSegmentation: false,
    })
    const storage = new PgStorageAdapter(engine)
    const edge = {
      edge_id: 'source_span_relation',
      tenant_id: tenantId,
      namespace: ns,
      source_id: 'first-entity',
      target_id: 'second-entity',
      relation: 'related_to',
      valid_from: '2026-12-10T00:00:00.000Z',
      valid_to: null,
      recorded_from: '2026-12-10T00:01:00.000Z',
      recorded_to: null,
      epistemic_status: 'supported',
      retention_status: 'active',
      source_refs: [{
        observation_id: ingested.observation.observationId,
        start: 0,
        end: 5,
        source_content_hash: sha256Hex('Graph source.'),
        original_source_id: 'chat:graph-event',
        evidence_family_id: 'family',
        tool_result_path: 'message.text',
      }],
      weight: 1,
    } satisfies GraphRelationEdge
    const validAt = '2026-12-10T00:01:30.000Z'
    const readGraph = (activeOnly: boolean) => storage.listAuthorizedGraphEdges({
      tenant_id: tenantId,
      namespaces: [ns],
      recorded_time_cutoff: validAt,
      valid_time: { relation: 'at', at_utc: validAt },
      activeOnly,
    })
    const project = () => storage.getGraphProjection({
      tenant_id: tenantId, namespace: ns, center_id: null, max_hops: 1, max_nodes: 8,
    })
    await storage.saveGraphEdge(edge)
    expect(await storage.invalidateGraphEdges({
      tenant_id: tenantId,
      namespace: ns,
      source_id: edge.source_id,
      replacement_edge_id: edge.edge_id,
      valid_to: validAt,
      now_iso: validAt,
    })).toBe(0)
    expect(await readGraph(true)).toEqual([edge])
    expect(await readGraph(false)).toEqual([edge])
    expect((await project()).edges).toEqual([edge])

    const pipeline = new MemoryPipeline({ storage, models: createStubModelPort(), math: createMemoryMathAdapter() })
    const ctxRoot = new Context()
    const fiber = ctxRoot.plugin(applyMemoryPipelineBridge, { pipeline, tenantId, storageMode: 'postgres' })
    try {
      await fiber
      const memory = ctxRoot.memoryEngine
      if (memory === undefined) throw new Error('Memory engine was not registered')
      const receipt = await memory.forgetWithClosure(ResidentId('writer'), {
        scope: { layer: 'project', id: 'graph-test' },
        observationIds: [ingested.observation.observationId],
      })
      expect(receipt.purgedEdgesCount).toBe(1)
    } finally {
      await fiber.dispose()
    }
    expect(await readGraph(true)).toEqual([])
    expect(await readGraph(false)).toEqual([])
    expect((await project()).edges).toEqual([])
    await expect(storage.saveGraphEdge(edge)).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
  } finally {
    await engine.close()
  }
}, 30_000)

it('pages PostgreSQL facts by validity after applying scoped controls and search', async () => {
  const engine = createTestEngine()
  const tenantId = `paged_reader_${randomBytes(6).toString('hex')}`
  const resident = ResidentId('paged-reader')
  const scope = { layer: 'agent', id: resident } as const
  try {
    await engine.migrate()
    await registerFixtureEmbeddingSpace(engine, tenantId, 'agent_private:paged-reader')
    const storage = new PgStorageAdapter(engine)
    const pipeline = new MemoryPipeline({ storage, models: createStubModelPort(), math: createMemoryMathAdapter() })
    const ctx = new Context()
    const fiber = ctx.plugin(applyMemoryPipelineBridge, { pipeline, tenantId, storageMode: 'postgres' })
    try {
      await fiber
      const write = (index: number) => ctx.memory.remember({
        resident, scope, statement: `Issue ${String(index)}`, entity: 'Project', predicate: `row ${String(index)}`,
        entities: ['团队', 'Équipe'], tags: ['Lab'], kind: 'preference', trust: 'verified',
        source: { session: SessionId('issue-log'), seq: index }, validFrom: new Date(Date.UTC(2025, 0, 1) + index * 1000),
      })
      const oldest = await write(1)
      const newest = await write(3)
      const middle = await write(2)
      await ctx.memory.setFactPinned(resident, middle, true)
      await ctx.memory.pauseFact(resident, middle, true)
      const first = await ctx.memory.listFacts({ resident, limit: 1 })
      expect(first).toMatchObject({ items: [{ id: newest }], next: newest })
      expect(await ctx.memory.listFacts({ resident, limit: 1, after: newest, includePaused: false }))
        .toMatchObject({ items: [{ id: oldest }] })
      expect(await ctx.memory.listFacts({
        resident, limit: 1, search: '团队', entity: 'équipe', tags: ['lab'], kinds: ['preference'],
        trust: 'verified', pinnedOnly: true, pausedOnly: true,
      })).toMatchObject({ items: [{ id: middle, pinned: true, paused: true }] })
      const memory = ctx.memoryEngine
      if (memory === undefined) throw new Error('Memory engine was not registered')
      const validAt = new Date().toISOString()
      expect((await memory.queryFactsAsOf(resident, { validAt, subjectId: 'Project', predicate: 'row 2', limit: 1 })).facts)
        .toMatchObject([{ factId: middle, sourceCitations: [{ excerpt: 'Issue 2' }] }])
      expect((await memory.queryFactsAsOf(resident, { validAt, subjectId: 'Project', query: 'ISSUE 1', limit: 1 })).facts)
        .toMatchObject([{ factId: oldest }])
      expect((await memory.queryFactsAsOf(resident, { validAt, subjectId: 'project', predicate: 'row 2' })).facts)
        .toEqual([])
      const revised = await ctx.memory.updateFact(resident, oldest, { statement: 'Updated issue', scope })
      for (const id of [oldest, revised]) {
        const history = await ctx.memory.getFactHistory(resident, id, [scope])
        expect(history.versions.map(row => row.id)).toEqual([revised, oldest])
      }
      const space = { layer: 'space', id: 'lab' } as const
      expect((await ctx.memory.getFactHistory(resident, revised, [space])).versions).toEqual([])
      const shared = 'orsus-workspace:lab'
      const sync = await ctx.memory.backfillWorkspaceMemory({
        spaceId: space.id, principalId: 'alice', authorize() {},
        sources: (async function *() {
          yield {
            spaceId: space.id, kind: 'page' as const, id: 'plan', text: 'Confirm the launch date.',
            recordedAt: validAt, readable: () => true,
          }
        })(),
      })
      expect(sync.ingestedSources).toBe(1)
      if (!memory.pendingRetainSessions) throw new Error('Missing pending Retain query')
      expect(await memory.pendingRetainSessions([space, scope], [shared])).toEqual([{ scope: space, sessionId: shared }])
      expect(await memory.pendingRetainSessions([scope], [shared])).toEqual([])
    } finally {
      await fiber.dispose()
    }
  } finally {
    await engine.close()
  }
}, 30_000)

it('persists scoped PostgreSQL edge authorship, history, and fact deletion', async () => {
  const engine = createTestEngine()
  const tenantId = `graph_author_${randomBytes(6).toString('hex')}`
  const resident = ResidentId('author')
  const scope = { layer: 'project', id: 'authoring' } as const
  const validFrom = new Date('2025-01-01T00:00:00.000Z')
  const invalidatedAt = new Date('2025-08-01T00:00:00.000Z')
  try {
    await engine.migrate()
    await registerFixtureEmbeddingSpace(engine, tenantId, 'project:authoring')
    const storage = new PgStorageAdapter(engine)
    const pipeline = new MemoryPipeline({ storage, models: createStubModelPort(), math: createMemoryMathAdapter() })
    const ctx = new Context()
    const fiber = ctx.plugin(applyMemoryPipelineBridge, { pipeline, tenantId, storageMode: 'postgres' })
    try {
      await fiber
      const factId = await ctx.memory.remember({
        resident, scope, statement: 'Juniper belongs to Alder', entities: ['Juniper', 'Alder'],
        source: { session: SessionId('graph-author'), seq: 1 }, validFrom, trust: 'verified',
      })
      const id = await ctx.memory.recordEdge({
        resident, scope, sourceEntity: 'Juniper', relation: 'belongs to', targetEntity: 'Alder',
        validFrom, factId, multiValued: true,
      })
      await expect(ctx.memory.invalidateEdge(ResidentId('unrelated'), id, invalidatedAt))
        .rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
      const beforeInvalidation = await ctx.memory.listEdges(resident, { scope, limit: 10 })
      expect(beforeInvalidation).toMatchObject([{ id, factId, relation: 'belongs to', multiValued: true }])
      await ctx.memory.invalidateEdge(resident, id, invalidatedAt, undefined, [scope])
      expect(await ctx.memory.listEdges(resident, { scope, limit: 10 })).toEqual([])
      expect(await ctx.memory.listEdges(resident, { scope, limit: 10, includeInvalidated: true }))
        .toMatchObject([{ id, factId, invalidatedAt }])
      const archived = await ctx.memory.listEdges(resident, {
        scope, asOf: validFrom, recordedBy: new Date('2099-01-01T00:00:00.000Z'), limit: 10,
      })
      expect(archived.map(edge => edge.id)).toEqual([id])
      const memory = ctx.memoryEngine
      if (memory === undefined) throw new Error('Memory engine was not registered')
      const receipt = await memory.forgetWithClosure(resident, { scope, factIds: [factId] })
      expect(receipt.purgedEdgesCount).toBe(1)
      expect(await ctx.memory.listEdges(resident, { scope, limit: 10, includeInvalidated: true })).toEqual([])
    } finally {
      await fiber.dispose()
    }
  } finally {
    await engine.close()
  }
}, 30_000)

it('persists PostgreSQL entity profiles and scoped aliases until deletion', async () => {
  const engine = createTestEngine()
  const tenantId = `entity_directory_${randomBytes(6).toString('hex')}`
  const resident = ResidentId('researcher')
  const scope = { layer: 'space', id: 'research' } as const
  try {
    await engine.migrate()
    await registerFixtureEmbeddingSpace(engine, tenantId, 'team:research')
    const storage = new PgStorageAdapter(engine)
    const pipeline = new MemoryPipeline({ storage, models: createStubModelPort(), math: createMemoryMathAdapter() })
    const ctx = new Context()
    const fiber = ctx.plugin(applyMemoryPipelineBridge, { pipeline, tenantId, storageMode: 'postgres' })
    try {
      await fiber
      await ctx.memory.remember({
        resident, scope, statement: 'Pilot supports Earth.', entity: 'Pilot', entities: ['Pilot', 'Earth'],
        source: { session: SessionId('research'), seq: 1 }, validFrom: new Date('2025-01-01'), trust: 'verified',
      })
      await ctx.memory.updateEntitySummary(scope.id, 'Pilot', { entityType: 'project', summary: 'First flight' })
      expect(await ctx.memory.mergeEntities(scope.id, 'Mercury', ['Pilot'])).toBe(1)
      await ctx.memory.updateEntitySummary(scope.id, 'pilot', { summary: 'Renamed' })
      expect(await ctx.memory.listEntityAliases(scope.id)).toMatchObject([{ alias: 'Pilot', canonicalName: 'Mercury' }])
      expect(await ctx.memory.listEntityAliases('another')).toEqual([])
      expect(await ctx.memory.listEntitySummaries({ scopes: [scope] })).toMatchObject([
        { entityName: 'Mercury', entityType: 'project', summary: 'Renamed' },
      ])
      expect((await ctx.memory.listFacts({ resident, scopes: [scope], entity: 'Mercury', limit: 1 })).items)
        .toMatchObject([{ entity: 'Mercury', statement: 'Pilot supports Earth.' }])
      if (ctx.memoryEngine === undefined) throw new Error('Memory engine was not registered')
      await ctx.memoryEngine.forgetWithClosure(resident, { scope, deleteEntireScope: true })
      expect(await ctx.memory.listEntityAliases(scope.id)).toEqual([])
      expect(await ctx.memory.listEntitySummaries({ scopes: [scope] })).toEqual([])
    } finally {
      await fiber.dispose()
    }
  } finally {
    await engine.close()
  }
}, 30_000)

describe('LIVE End-to-End Integration: Real ParadeDB PG17 + Real Memory-Math + Real Local <=3B Models', () => {
  let engine: PgMemoryEngine | undefined
  let server: MemoryHttpServerHandle | undefined
  let pgReady = false
  let workerReady = false

  const tenantId = `live_e2e_${randomBytes(6).toString('hex')}`
  const ns: QualifiedNamespace = 'project:atlas-live'
  const principal: PrincipalContext = {
    tenant_id: tenantId,
    principal_id: 'alice_live',
    actor_type: 'user',
    allowed_namespaces: [ns],
    writable_namespaces: [ns],
    deletable_namespaces: [ns],
    acl_version: 1,
  }

  let gateway: ModelGateway

  beforeAll(async () => {
    const credentials = loadRuntimeCredentials({ envFilePaths: ROOT_ENV_CANDIDATES })
    gateway = new ModelGateway({
      profile: 'api_deepseek_local_06b',
      credentials,
      enableCaching: false,
    })

    const workerHealth = await gateway.localWorker.health(5000)
    workerReady = workerHealth.status === 'ok'

    engine = createTestEngine()
    await engine.migrate()
    const h = await engine.healthReady()
    pgReady = h.ready

    // Register the exact verified pinned Qwen3-Embedding-0.6B space in PG17!
    await registerFixtureEmbeddingSpace(engine, tenantId, ns)
  }, 30_000)

  afterAll(async () => {
    if (server !== undefined) {
      await server.close()
      server = undefined
    }
    if (engine !== undefined) {
      await engine.close()
      engine = undefined
    }
  })

  it('executes full Ch. 24 lifecycle over real PG17 + ParadeDB BM25 + pgvector + Qwen3-0.6B Embed/Rerank + REST API', async () => {
    expect(pgReady).toBe(true)
    expect(workerReady).toBe(true)
    if (!pgReady || !workerReady || engine === undefined) return

    const storage = new PgStorageAdapter(engine)
    const models = createModelGatewayAdapter({ gateway, defaultTenantId: tenantId })
    const math = createMemoryMathAdapter()
    const pipeline = new MemoryPipeline({
      storage,
      models,
      math,
      config: {
        runtime: {
          embedding_space_id: EMBEDDING_SPACE_ID,
          embedding_dim: 1024,
        },
      },
    })

    server = createMemoryHttpServer({
      pipeline,
      authenticate: req => (req.headers.authorization === 'Bearer live-token' ? principal : null),
    })
    const { url } = await server.listen(0, '127.0.0.1')
    const headers = {
      'content-type': 'application/json',
      authorization: 'Bearer live-token',
    }

    // 1. Live readiness check against real PG17 + real local worker
    const healthRes = await fetch(`${url}/v1/health/ready`)
    expect(healthRes.status).toBe(200)
    const healthBody = await healthRes.json() as {
      status: string
      components: { database: { ready: boolean }; indexes: { ready: boolean }; models: { ready: boolean } }
    }
    expect(healthBody.status).toBe('ready')
    expect(healthBody.components.database.ready).toBe(true)
    expect(healthBody.components.indexes.ready).toBe(true)
    expect(healthBody.components.models.ready).toBe(true)

    // 2. Stage 1: Ingest Dec 1 prototype decision (SQLite) + idempotency + IN-01 409 conflict
    const dec1Content = 'Project Atlas uses SQLite for early prototype storage on 2026-12-01.'
    const obs1Payload = {
      idempotency_key: `live-dec1-${tenantId}`,
      namespace: ns,
      session_id: 'sess_ch24_live',
      source_id: 'adr_live',
      source_event_id: 'dec1_evt',
      event_time: '2026-12-01T10:00:00.000Z',
      speaker_id: 'alice',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: dec1Content,
    }
    const post1 = await fetch(`${url}/v1/observations`, { method: 'POST', headers, body: JSON.stringify(obs1Payload) })
    expect([201, 202]).toContain(post1.status)
    const obs1 = await post1.json() as { observation_id: string; dedup_hit: boolean; content_sha256: string }
    expect(obs1.dedup_hit).toBe(false)

    // Replay returns 200 dedup_hit=true
    const post1Dup = await fetch(`${url}/v1/observations`, { method: 'POST', headers, body: JSON.stringify(obs1Payload) })
    expect(post1Dup.status).toBe(200)
    const obs1Dup = await post1Dup.json() as { observation_id: string; dedup_hit: boolean }
    expect(obs1Dup.dedup_hit).toBe(true)
    expect(obs1Dup.observation_id).toBe(obs1.observation_id)

    // Conflict under same source_event_id returns 409 on real PG!
    const post1Conflict = await fetch(`${url}/v1/observations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...obs1Payload, content: 'Tampered Dec 1 payload' }),
    })
    expect(post1Conflict.status).toBe(409)

    // 3. Commit Dec 1 SQLite fact via POST /v1/facts:propose (embedded & indexed in ParadeDB BM25 + pgvector!)
    const prop1Res = await fetch(`${url}/v1/facts:propose`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: ns,
        actions: [{
          kind: 'new',
          target_fact_id: null,
          proposition: {
            subject_id: 'project_atlas',
            predicate: 'storage_engine',
            value: 'SQLite',
            statement: dec1Content,
            polarity: 'positive',
            modality: 'asserted',
            qualifiers: {},
            category: 'architecture',
            cardinality: 'single',
            epistemic_kind: 'reported_fact',
          },
          relation_to_prior: 'independent',
          valid_from: '2026-12-01T10:00:00.000Z',
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: [{
            observation_id: obs1.observation_id,
            start: 0,
            end: codePointLength(dec1Content),
            source_content_hash: obs1.content_sha256,
          }],
          reason_code: 'new_evidence',
          brief_justification: 'Dec 1 prototype decision',
          uncertainty: 'low',
        }],
      }),
    })
    const prop1Text = await prop1Res.text()
    expect(prop1Res.status, `prop1 body: ${prop1Text}`).toBe(200)
    const prop1Json = JSON.parse(prop1Text) as {
      committed_facts: { fact_id: string }[]
      deferred_actions: unknown[]
    }
    expect(prop1Json.deferred_actions).toEqual([])
    const f1Id = prop1Json.committed_facts[0]!.fact_id

    // 5. Dec 5 architecture migration to PostgreSQL 17 via POST /v1/memories:correct (atomic bitemporal rows!)
    const dec5Content = 'Project Atlas migrated to PostgreSQL 17 with pgvector and ParadeDB BM25 on 2026-12-05.'
    const post2 = await fetch(`${url}/v1/observations`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        idempotency_key: `live-dec5-${tenantId}`,
        namespace: ns,
        session_id: 'sess_ch24_live',
        source_id: 'adr_live',
        source_event_id: 'dec5_evt',
        event_time: '2026-12-05T10:00:00.000Z',
        speaker_id: 'alice',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: dec5Content,
      }),
    })
    expect([201, 202]).toContain(post2.status)
    const obs2 = await post2.json() as { observation_id: string }

    const corrRes = await fetch(`${url}/v1/memories:correct`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: ns,
        target_fact_id: f1Id,
        corrected_statement: dec5Content,
        corrected_value: 'PostgreSQL 17',
        valid_from: '2026-12-05T10:00:00.000Z',
        change_type: 'supersedes',
        source_observation_ids: [obs2.observation_id],
        reason: 'Dec 5 production migration',
      }),
    })
    expect(corrRes.status).toBe(200)

    // 6. Verify real PG bitemporal history via GET /v1/memories/{id}/history
    const histRes = await fetch(`${url}/v1/memories/${encodeURIComponent(f1Id)}/history?namespace=${encodeURIComponent(ns)}`, {
      headers,
    })
    expect(histRes.status).toBe(200)
    const histJson = await histRes.json() as {
      versions: { fact_id: string; revision: number; valid_to: string | null; recorded_to: string | null }[]
    }
    expect(histJson.versions.length).toBeGreaterThanOrEqual(2)
    expect(histJson.versions[0]?.recorded_to).not.toBeNull()
    expect(histJson.versions[1]?.valid_to).toBe('2026-12-05T10:00:00.000Z')

    // 7. Stage 5: REAL ParadeDB BM25 + REAL Qwen3-Embedding-0.6B pgvector Dense + REAL Qwen3-Reranker-0.6B!
    const searchRes = await fetch(`${url}/v1/memory:search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: ns,
        query: 'What database engine does Project Atlas currently use with pgvector?',
        budget: { deadline_ms: 12_000 },
      }),
    })
    expect(searchRes.status).toBe(200)
    const searchJson = await searchRes.json() as {
      query_id: string
      degraded_channels: string[]
      candidates: { memory_version_id: string; text: string; rerank_logit?: number; rerank_degraded: boolean }[]
    }
    expect(searchJson.degraded_channels).toEqual([])
    expect(searchJson.candidates.length).toBeGreaterThanOrEqual(1)
    expect(searchJson.candidates.some(c => c.text.includes('PostgreSQL 17'))).toBe(true)
    expect(searchJson.candidates[0]?.rerank_degraded).toBe(false)
    expect(typeof searchJson.candidates[0]?.rerank_logit).toBe('number')

    // 8. Stage 6: Context Pack + REAL Final Read Linearization Gate + ExposureReceipt in PG!
    const ctxRes = await fetch(`${url}/v1/context:build`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: ns,
        query_id: searchJson.query_id,
        budget: { c_ctx: 8192, b_sys: 400, b_user: 200, b_tools: 200, b_recent: 400, b_out: 1000, b_margin: 192 },
      }),
    })
    expect(ctxRes.status).toBe(200)
    const packJson = await ctxRes.json() as {
      context_pack_id: string
      rendered_untrusted_section: string
      exposure_receipt: { reader_presented_ids: string[] }
    }
    expect(packJson.rendered_untrusted_section).toContain('<untrusted_memory_data')
    expect(packJson.exposure_receipt.reader_presented_ids.length).toBeGreaterThanOrEqual(1)

    // 9. Stage 7: Verified feedback persisted on PG!
    const fbRes = await fetch(`${url}/v1/feedback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        feedback_event_id: `live-fb-${tenantId}`,
        revision: 1,
        namespace: ns,
        task_run_id: 'live_run_1',
        query_id: searchJson.query_id,
        context_pack_id: packJson.context_pack_id,
        model_version: 'deepseek-v4-pro',
        task_outcome: 'success',
        feedback_source: 'environment_verifier',
        items: [{
          memory_version_id: packJson.exposure_receipt.reader_presented_ids[0]!,
          relevance: 1,
          presented: true,
          utilized: true,
          factual_validity: 'supported',
          attributed_reward: 1,
          fsrs_probe_rating: 3,
          attribution_method: 'tool_outcome',
          evidence_refs: ['pg17_verified'],
        }],
      }),
    })
    expect(fbRes.status).toBe(200)

    // 10. Stage 8: REAL recursive deletion closure `D_closure` on PG -> deleted facts disappear immediately!
    const forgetRes = await fetch(`${url}/v1/memories:forget`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        idempotency_key: `live-forget-${tenantId}`,
        namespace: ns,
        target_observation_ids: [obs2.observation_id],
        reason: 'live_integration_forget',
      }),
    })
    expect([200, 202]).toContain(forgetRes.status)
    const forgetJson = await forgetRes.json() as { deletion_epoch: number; closure: { observation_ids: string[] } }
    expect(forgetJson.deletion_epoch).toBeGreaterThanOrEqual(1)
    expect(forgetJson.closure.observation_ids).toContain(obs2.observation_id)

    // Post-deletion search MUST NOT return the forgotten Dec 5 PostgreSQL 17 observation/fact!
    const postForgetSearch = await fetch(`${url}/v1/memory:search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        namespace: ns,
        query: 'PostgreSQL 17 with pgvector and ParadeDB BM25',
      }),
    })
    expect(postForgetSearch.status).toBe(200)
    const postForgetJson = await postForgetSearch.json() as { candidates: { text: string }[] }
    expect(postForgetJson.candidates.some(c => c.text.includes('ParadeDB BM25'))).toBe(false)

    // 11. Orsus Cordis Bridge over LIVE PostgreSQL 17!
    const bridgeTenant = `live_bridge_${randomBytes(6).toString('hex')}`
    await engine.search.registerEmbeddingSpace(
      { tenantId: bridgeTenant, scopeSet: ['agent_private:alice'] },
      {
        embeddingSpaceId: EMBEDDING_SPACE_ID,
        modelId: 'Qwen/Qwen3-Embedding-0.6B',
        modelRevision: QWEN_EMBED_REV,
        tokenizerRevision: QWEN_EMBED_REV,
        dimensions: 1024,
        storageType: 'vector_1024',
        pooling: 'last_valid_token',
        normalize: true,
        queryTemplateVersion: 'memory-query-v1',
        documentTemplateVersion: 'none',
        maxInputTokens: 8192,
        outputDtype: 'float16',
        distanceMetric: 'cosine',
        status: 'active',
      },
    )
    const bridgePipeline = new MemoryPipeline({
      storage: new PgStorageAdapter(engine),
      models: createModelGatewayAdapter({ gateway, defaultTenantId: bridgeTenant }),
      math,
      config: {
        runtime: {
          embedding_space_id: EMBEDDING_SPACE_ID,
          embedding_dim: 1024,
        },
      },
    })
    const ctx = new Context()
    const fiber = ctx.plugin(applyMemoryPipelineBridge, {
      pipeline: bridgePipeline,
      tenantId: bridgeTenant,
    })
    await fiber
    const resident = ResidentId('alice')
    const factId = await ctx.memory.remember({
      resident,
      statement: 'Orsus bridge runs directly on verified PostgreSQL 17.',
      entities: ['Orsus', 'PostgreSQL 17'],
      entity: 'Orsus',
      predicate: 'memory_backend',
      validFrom: new Date('2026-12-09T00:00:00.000Z'),
      source: { session: SessionId('sess_bridge_pg'), seq: 1 },
      trust: 'verified',
    })
    const recalled = await ctx.memory.recall({ resident, text: 'PostgreSQL 17 memory backend', limit: 5 })
    expect(recalled.some(f => f.id === factId)).toBe(true)
    await fiber.dispose()
  }, 60_000)

  it('launches live HTTP server with loopback eval headers, historical recorded_at dense/BM25 search, ACL isolation, and forget barrier', async () => {
    expect(pgReady).toBe(true)
    expect(workerReady).toBe(true)

    const live = await startLiveMemoryServer({
      host: '127.0.0.1',
      port: 0,
      profile: 'api_deepseek_local_06b',
      envFilePaths: ROOT_ENV_CANDIDATES,
      enableCaching: false,
      now: () => new Date('2025-05-01T12:00:00Z'),
    })
    try {
      const evalTenant = `live_eval_srv_${randomBytes(5).toString('hex')}`
      const evalHeaders = {
        'content-type': 'application/json',
        'x-tenant-id': evalTenant,
        'x-principal-scopes': 'project:eval_live',
      }

      const readyResp = await fetch(`${live.url}/v1/health/ready`)
      expect(readyResp.status).toBe(200)

      const ingResp = await fetch(`${live.url}/v1/observations`, {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          idempotency_key: `eval:${evalTenant}:obs1`,
          tenant_id: evalTenant,
          namespace: 'project:eval_live',
          session_id: 'sess-eval-1',
          source_id: 'chat',
          source_event_id: 'ev-hist-1',
          event_time: '2025-05-01T10:00:00Z',
          speaker_id: 'u1',
          speaker_role: 'user',
          source_kind: 'direct_statement',
          content: 'Project Helios production database runs on ParadeDB PG17 in ap-northeast-1.',
          metadata: { recorded_at: '2025-05-01T10:00:00Z' },
        }),
      })
      expect([200, 202]).toContain(ingResp.status)
      const ingBody = await ingResp.json() as { observation_id: string }
      await live.pipeline.drainSourceEncoding({
        tenant_id: evalTenant,
        principal_id: 'live-eval-encoder',
        actor_type: 'service',
        allowed_namespaces: ['project:eval_live'],
        writable_namespaces: ['project:eval_live'],
        deletable_namespaces: [],
        acl_version: 1,
      }, 'project:eval_live')

      // Historical as-of dense-only search (tests passage_embeddings & recorded_at alignment!)
      const denseResp = await fetch(`${live.url}/v1/memory:search`, {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          tenant_id: evalTenant,
          namespace: 'project:eval_live',
          query: 'Where does Project Helios production database run?',
          valid_time: { relation: 'as_of', at_utc: '2025-05-02T00:00:00Z' },
          recorded_time_cutoff: '2025-05-02T00:00:00Z',
          channels: ['dense'],
        }),
      })
      expect(denseResp.status).toBe(200)
      const denseBody = await denseResp.json() as {
        query_id: string
        candidates: Array<{ object_id: string; source_refs?: Array<{ observation_id: string }> }>
      }
      expect(
        denseBody.candidates.some(
          c => c.object_id === ingBody.observation_id
            || (c.source_refs ?? []).some(r => r.observation_id === ingBody.observation_id),
        ),
      ).toBe(true)

      // Causal visibility gate: cutoff before recording must return zero hits
      const preCutoffResp = await fetch(`${live.url}/v1/memory:search`, {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          tenant_id: evalTenant,
          namespace: 'project:eval_live',
          query: 'Project Helios ParadeDB',
          valid_time: { relation: 'as_of', at_utc: '2025-05-01T11:00:00Z' },
          recorded_time_cutoff: '2025-05-01T11:00:00Z',
          channels: ['dense'],
        }),
      })
      expect(preCutoffResp.status).toBe(200)
      const preCutoffBody = await preCutoffResp.json() as { candidates: unknown[] }
      expect(preCutoffBody.candidates).toHaveLength(0)

      // ACL enforcement: unauthorized namespace returns 403
      const forbiddenResp = await fetch(`${live.url}/v1/memory:search`, {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          tenant_id: evalTenant,
          namespace: 'project:secret_other',
          query: 'Helios',
        }),
      })
      expect(forbiddenResp.status).toBe(403)

      // Context build returns rendered_text + source_observation_ids
      const ctxResp = await fetch(`${live.url}/v1/context:build`, {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          tenant_id: evalTenant,
          namespace: 'project:eval_live',
          query_id: denseBody.query_id,
          budget: { c_ctx: 4096, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
        }),
      })
      expect(ctxResp.status).toBe(200)
      const ctxBody = await ctxResp.json() as { rendered_text: string; source_observation_ids: string[] }
      expect(ctxBody.rendered_text).toContain('ap-northeast-1')
      expect(ctxBody.source_observation_ids).toContain(ingBody.observation_id)

      // Deletion barrier: forget observation -> subsequent search leaks zero hits
      const forgetResp = await fetch(`${live.url}/v1/memories:forget`, {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          idempotency_key: `forget:${evalTenant}:obs1`,
          namespace: 'project:eval_live',
          target_observation_ids: [ingBody.observation_id],
          reason: 'live server deletion verification',
        }),
      })
      expect(forgetResp.status).toBe(202)

      const postForgetResp = await fetch(`${live.url}/v1/memory:search`, {
        method: 'POST',
        headers: evalHeaders,
        body: JSON.stringify({
          tenant_id: evalTenant,
          namespace: 'project:eval_live',
          query: 'Project Helios ParadeDB ap-northeast-1',
          valid_time: { relation: 'as_of', at_utc: '2025-05-02T00:00:00Z' },
          recorded_time_cutoff: '2025-05-02T00:00:00Z',
        }),
      })
      expect(postForgetResp.status).toBe(200)
      const postForgetBody = await postForgetResp.json() as { candidates: unknown[] }
      expect(postForgetBody.candidates).toHaveLength(0)
    } finally {
      await live.close()
    }
  }, 45_000)

  it('preserves episodes past event_end_time, aligns historical recorded_from embeddings, and resolves exact bitemporal fact revisions (#39)', async () => {
    expect(pgReady).toBe(true)
    expect(workerReady).toBe(true)
    if (engine === undefined) throw new Error('engine not initialized')

    const t39 = `live_bitemp39_${randomBytes(5).toString('hex')}`
    const ns39: QualifiedNamespace = 'project:bitemp39'
    const p39: PrincipalContext = {
      tenant_id: t39,
      principal_id: 'alice39',
      actor_type: 'user',
      allowed_namespaces: [ns39],
      writable_namespaces: [ns39],
      deletable_namespaces: [ns39],
      acl_version: 1,
    }
    const qwenRev = PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B']
      ?? '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3'
    await engine.search.registerEmbeddingSpace(
      { tenantId: t39, scopeSet: [ns39] },
      {
        embeddingSpaceId: EMBEDDING_SPACE_ID,
        modelId: 'Qwen/Qwen3-Embedding-0.6B',
        modelRevision: qwenRev,
        tokenizerRevision: qwenRev,
        dimensions: 1024,
        storageType: 'vector_1024',
        pooling: 'last_valid_token',
        normalize: true,
        queryTemplateVersion: 'memory-query-v1',
        documentTemplateVersion: 'none',
        maxInputTokens: 8192,
        outputDtype: 'float16',
        distanceMetric: 'cosine',
        status: 'active',
      },
    )

    let currentIso = '2025-03-01T12:00:00.000Z'
    const storage39 = new PgStorageAdapter(engine)
    const pipe39 = new MemoryPipeline({
      storage: storage39,
      models: createModelGatewayAdapter({ gateway, defaultTenantId: t39 }),
      math: createMemoryMathAdapter(),
      now: () => new Date(currentIso),
      config: {
        runtime: {
          embedding_space_id: EMBEDDING_SPACE_ID,
          embedding_dim: 1024,
        },
      },
    })

    // 1. Ingest historical observation at 2025-03-01T09:00:00Z
    const r1 = await pipe39.ingest(p39, {
      idempotency_key: 'b39_obs1',
      namespace: ns39,
      session_id: 's39',
      source_id: 'chat',
      source_event_id: 'e39_1',
      event_time: '2025-03-01T09:00:00.000Z',
      speaker_id: 'u1',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Cache layer Alpha runs on Redis 6.2 cluster.',
    })
    const r2 = await pipe39.ingest(p39, {
      idempotency_key: 'b39_obs2',
      namespace: ns39,
      session_id: 's39',
      source_id: 'chat',
      source_event_id: 'e39_2',
      event_time: '2025-03-01T09:05:00.000Z',
      speaker_id: 'u1',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: 'Confirmed Redis 6.2 latency target is 2ms.',
    })

    // 2. Propose fact rev 1 at 2025-03-01, then supersede at 2025-03-05 -> rev 2 [Mar 1, Mar 5) & rev 3 [Mar 5, inf)
    currentIso = '2025-03-01T12:00:00.000Z'
    const stmt1 = 'Cache layer Alpha runs on Redis 6.2 cluster.'
    const prop1 = await pipe39.proposeFacts(p39, {
      namespace: ns39,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'alpha',
          predicate: 'cache_engine',
          value: 'Redis 6.2',
          statement: stmt1,
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'architecture',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2025-03-01T00:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: r1.observation_id,
          start: 0,
          end: codePointLength(stmt1),
          source_content_hash: sha256Hex(stmt1),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Initial Redis 6.2 cluster deployment',
        uncertainty: 'low',
      }],
    })
    expect(prop1.committed_facts).toHaveLength(1)
    const committedFact = prop1.committed_facts[0]
    if (committedFact === undefined) throw new Error('expected committed fact')
    const factId = committedFact.fact_id

    currentIso = '2025-03-05T12:00:00.000Z'
    const stmt2 = 'Cache layer Alpha migrated to Valkey 8.0 cluster.'
    const r3 = await pipe39.ingest(p39, {
      idempotency_key: 'b39_obs3',
      namespace: ns39,
      session_id: 's39',
      source_id: 'chat',
      source_event_id: 'e39_3',
      event_time: '2025-03-05T00:00:00.000Z',
      speaker_id: 'u1',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: stmt2,
    })
    expect(r2.observation_id).toBeTruthy()
    const corrResult = await pipe39.correctMemory(p39, {
      namespace: ns39,
      target_fact_id: factId,
      expected_revision: 1,
      corrected_statement: stmt2,
      corrected_value: 'Valkey 8.0',
      valid_from: '2025-03-05T00:00:00.000Z',
      change_type: 'supersedes',
      source_observation_ids: [r3.observation_id],
      reason: 'cache engine upgrade',
    })
    const replacementFact = corrResult.committed_facts[0]
    if (replacementFact === undefined) throw new Error('expected replacement fact')

    // Historical as-of query (valid=Mar 2, recorded=Mar 10): MUST return F1:v2 (Redis 6.2) in BOTH BM25 and Dense, NOT Valkey 8.0!
    currentIso = '2025-03-10T12:00:00.000Z'
    const histBm25 = await pipe39.search(p39, {
      namespace: ns39,
      query: 'Cache layer Alpha engine',
      valid_time: { relation: 'at', at_utc: '2025-03-02T00:00:00.000Z' },
      recorded_time_cutoff: '2025-03-10T00:00:00.000Z',
      retrieval_mode: 'bm25_only',
    })
    const histFactsBm25 = histBm25.candidates.filter(c => c.object_kind === 'fact')
    expect(histFactsBm25.some(c => c.object_id === factId && c.revision === 2 && c.text.includes('Redis 6.2'))).toBe(true)
    expect(histFactsBm25.some(c => c.text.includes('Valkey 8.0'))).toBe(false)

    const histDense = await pipe39.search(p39, {
      namespace: ns39,
      query: 'Cache layer Alpha engine',
      valid_time: { relation: 'at', at_utc: '2025-03-02T00:00:00.000Z' },
      recorded_time_cutoff: '2025-03-10T00:00:00.000Z',
      retrieval_mode: 'dense_only',
    })
    const histFactsDense = histDense.candidates.filter(c => c.object_kind === 'fact')
    expect(histFactsDense.some(c => c.object_id === factId && c.revision === 2 && c.text.includes('Redis 6.2'))).toBe(true)
    expect(histFactsDense.some(c => c.text.includes('Valkey 8.0'))).toBe(false)

    // Current as-of query (valid=Mar 8, recorded=Mar 10): MUST return F2 (Valkey 8.0) in BOTH BM25 and Dense, NOT stale F1:v1 or F1:v2!
    const curBm25 = await pipe39.search(p39, {
      namespace: ns39,
      query: 'Cache layer Alpha engine',
      valid_time: { relation: 'at', at_utc: '2025-03-08T00:00:00.000Z' },
      recorded_time_cutoff: '2025-03-10T00:00:00.000Z',
      retrieval_mode: 'bm25_only',
    })
    const curFactsBm25 = curBm25.candidates.filter(c => c.object_kind === 'fact')
    expect(curFactsBm25.some(c => c.object_id === replacementFact.fact_id && c.text.includes('Valkey 8.0'))).toBe(true)
    expect(curFactsBm25.some(c => c.text.includes('Redis 6.2'))).toBe(false)

    const curDense = await pipe39.search(p39, {
      namespace: ns39,
      query: 'Cache layer Alpha engine',
      valid_time: { relation: 'at', at_utc: '2025-03-08T00:00:00.000Z' },
      recorded_time_cutoff: '2025-03-10T00:00:00.000Z',
      retrieval_mode: 'dense_only',
    })
    const curFactsDense = curDense.candidates.filter(c => c.object_kind === 'fact')
    expect(curFactsDense.some(c => c.object_id === replacementFact.fact_id && c.text.includes('Valkey 8.0'))).toBe(true)
    expect(curFactsDense.some(c => c.text.includes('Redis 6.2'))).toBe(false)
  }, 60_000)

  it('linearizes multi-namespace Stage 5 + Stage 6 buildContext without falsely revoking secondary namespaces (#48)', async () => {
    expect(pgReady).toBe(true)
    expect(workerReady).toBe(true)
    if (engine === undefined) throw new Error('engine not initialized')

    const t48 = `live_multins48_${randomBytes(5).toString('hex')}`
    const primaryNs: QualifiedNamespace = 'project:primary_48'
    const secondaryNs: QualifiedNamespace = 'user:secondary_48'
    const p48: PrincipalContext = {
      tenant_id: t48,
      principal_id: 'alice48',
      actor_type: 'user',
      allowed_namespaces: [primaryNs, secondaryNs],
      writable_namespaces: [primaryNs, secondaryNs],
      deletable_namespaces: [primaryNs, secondaryNs],
      acl_version: 1,
    }
    await engine.search.registerEmbeddingSpace(
      { tenantId: t48, scopeSet: [primaryNs, secondaryNs] },
      {
        embeddingSpaceId: EMBEDDING_SPACE_ID,
        modelId: 'Qwen/Qwen3-Embedding-0.6B',
        modelRevision: QWEN_EMBED_REV,
        tokenizerRevision: QWEN_EMBED_REV,
        dimensions: 1024,
        storageType: 'vector_1024',
        pooling: 'last_valid_token',
        normalize: true,
        queryTemplateVersion: 'memory-query-v1',
        documentTemplateVersion: 'none',
        maxInputTokens: 8192,
        outputDtype: 'float16',
        distanceMetric: 'cosine',
        status: 'active',
      },
    )

    const pipe48 = new MemoryPipeline({
      storage: new PgStorageAdapter(engine),
      models: createModelGatewayAdapter({ gateway, defaultTenantId: t48 }),
      math: createMemoryMathAdapter(),
      config: {
        runtime: {
          embedding_space_id: EMBEDDING_SPACE_ID,
          embedding_dim: 1024,
        },
      },
    })

    const primaryText = 'Primary project namespace uses Kubernetes 1.31 on EKS.'
    const secondaryText = 'User secondary preference requires Japanese and English bilingual reports.'

    const obsPrimary = await pipe48.ingest(p48, {
      idempotency_key: 'mns48_1',
      namespace: primaryNs,
      session_id: 's48_a',
      source_id: 'chat',
      source_event_id: 'e48_1',
      event_time: '2026-11-01T10:00:00.000Z',
      speaker_id: 'u1',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: primaryText,
    })
    const obsSecondary = await pipe48.ingest(p48, {
      idempotency_key: 'mns48_2',
      namespace: secondaryNs,
      session_id: 's48_b',
      source_id: 'chat',
      source_event_id: 'e48_2',
      event_time: '2026-11-01T10:05:00.000Z',
      speaker_id: 'u1',
      speaker_role: 'user',
      source_kind: 'direct_statement',
      content: secondaryText,
    })

    const fPrimary = await pipe48.proposeFacts(p48, {
      namespace: primaryNs,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'primary_proj',
          predicate: 'k8s_version',
          value: 'Kubernetes 1.31 on EKS',
          statement: primaryText,
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'infrastructure',
          cardinality: 'single',
          epistemic_kind: 'observed_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-11-01T10:00:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: obsPrimary.observation_id,
          start: 0,
          end: codePointLength(primaryText),
          source_content_hash: sha256Hex(primaryText),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'Primary cluster spec',
        uncertainty: 'low',
      }],
    })
    const fSecondary = await pipe48.proposeFacts(p48, {
      namespace: secondaryNs,
      actions: [{
        kind: 'new',
        target_fact_id: null,
        proposition: {
          subject_id: 'alice48',
          predicate: 'report_language',
          value: 'Japanese and English bilingual',
          statement: secondaryText,
          polarity: 'positive',
          modality: 'asserted',
          qualifiers: {},
          category: 'preference',
          cardinality: 'single',
          epistemic_kind: 'reported_fact',
        },
        relation_to_prior: 'independent',
        valid_from: '2026-11-01T10:05:00.000Z',
        valid_to: null,
        time_precision: 'instant',
        time_basis: 'event_timestamp',
        source_refs: [{
          observation_id: obsSecondary.observation_id,
          start: 0,
          end: codePointLength(secondaryText),
          source_content_hash: sha256Hex(secondaryText),
        }],
        reason_code: 'new_evidence',
        brief_justification: 'User language preference',
        uncertainty: 'low',
      }],
    })
    expect(fPrimary.committed_facts).toHaveLength(1)
    expect(fSecondary.committed_facts).toHaveLength(1)

    // Multi-namespace Stage 5 search across primary + additional secondary namespace
    const searchRes = await pipe48.search(p48, {
      namespace: primaryNs,
      additional_namespaces: [secondaryNs],
      query: 'Kubernetes 1.31 EKS and bilingual Japanese English reports preference',
    })
    expect(searchRes.candidates.some(c => c.namespace === primaryNs)).toBe(true)
    expect(searchRes.candidates.some(c => c.namespace === secondaryNs)).toBe(true)

    // Stage 6 Final Read Linearization Gate MUST keep BOTH primary and secondary authorized namespaces (0 revoked!)
    const pack = await pipe48.buildContext(p48, {
      namespace: primaryNs,
      retrieval: searchRes,
      budget: { c_ctx: 8192, b_sys: 256, b_user: 128, b_tools: 128, b_recent: 128, b_out: 256, b_margin: 128 },
    })
    expect(pack.exposure_receipt.removed_at_gate_ids).toEqual([])
    expect(pack.rendered_untrusted_section).toContain('Kubernetes 1.31')
    expect(pack.rendered_untrusted_section).toContain('Japanese and English bilingual')
  }, 45_000)

  it('runs startLiveMemoryServer in zero-Docker embedded mode with api_gemini_balanced_local_light fast BAAI/bge-reranker-v2-m3 worker', async () => {
    expect(workerReady).toBe(true)
    if (!workerReady) return

    const dir = mkdtempSync(join(tmpdir(), 'orsus-live-embedded-'))
    const dbPath = join(dir, 'live-embedded.sqlite')
    const live = await startLiveMemoryServer({
      host: '127.0.0.1',
      port: 0,
      storageMode: 'embedded',
      embeddedDbPath: dbPath,
      profile: 'api_gemini_balanced_local_light',
      allowEvalHeaders: true,
      enableCaching: false,
    })

    try {
      expect(live.storageMode).toBe('embedded')
      expect(live.embeddedStorage).not.toBeNull()
      expect(live.engine).toBeNull()

      const tenant = `live_emb_${randomBytes(5).toString('hex')}`
      const nsEmb: QualifiedNamespace = 'project:orsus-embedded-live'
      const headers = {
        'content-type': 'application/json',
        'x-tenant-id': tenant,
        'x-principal-scopes': nsEmb,
      }

      const healthRes = await fetch(`${live.url}/v1/health/ready`)
      expect(healthRes.status).toBe(200)
      const healthJson = await healthRes.json() as { status: string }
      expect(healthJson.status).toBe('ready')

      const statement = 'Orsus desktop embedded mode uses node:sqlite with fast BAAI/bge-reranker-v2-m3.'
      const ingRes = await fetch(`${live.url}/v1/observations`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          idempotency_key: `emb_obs_${tenant}`,
          namespace: nsEmb,
          session_id: 'sess_emb_1',
          source_id: 'chat',
          source_event_id: 'emb_evt_1',
          event_time: '2026-12-09T12:00:00.000Z',
          speaker_id: 'user',
          speaker_role: 'user',
          source_kind: 'direct_statement',
          content: statement,
        }),
      })
      expect([201, 202]).toContain(ingRes.status)
      const ingBody = await ingRes.json() as { observation_id: string; content_sha256: string }

      const propRes = await fetch(`${live.url}/v1/facts:propose`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          namespace: nsEmb,
          actions: [{
            kind: 'new',
            target_fact_id: null,
            proposition: {
              subject_id: 'Orsus',
              predicate: 'default_storage',
              value: 'node:sqlite embedded',
              statement,
              polarity: 'positive',
              modality: 'asserted',
              qualifiers: {},
              category: 'architecture',
              cardinality: 'single',
              epistemic_kind: 'reported_fact',
            },
            relation_to_prior: 'independent',
            valid_from: '2026-12-09T12:00:00.000Z',
            valid_to: null,
            time_precision: 'instant',
            time_basis: 'event_timestamp',
            source_refs: [{
              observation_id: ingBody.observation_id,
              start: 0,
              end: codePointLength(statement),
              source_content_hash: ingBody.content_sha256,
            }],
            reason_code: 'new_evidence',
            brief_justification: 'Embedded architecture fact',
            uncertainty: 'low',
          }],
        }),
      })
      expect(propRes.status).toBe(200)

      const searchRes = await fetch(`${live.url}/v1/memory:search`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          namespace: nsEmb,
          query: 'What storage and reranker does Orsus desktop embedded mode use?',
        }),
      })
      expect(searchRes.status).toBe(200)
      const searchBody = await searchRes.json() as {
        candidates: Array<{ text: string; rerank_degraded: boolean }>
        degraded_channels: string[]
      }
      expect(searchBody.degraded_channels).toEqual([])
      expect(searchBody.candidates.some(c => c.text.includes('node:sqlite') && !c.rerank_degraded)).toBe(true)
    } finally {
      await live.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
