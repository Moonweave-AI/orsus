/**
 * Keyless PostgreSQL 17 integration tests covering Memory Settings storage switching,
 * graph source-span round-trips, paged fact queries, scoped edge authorship, and entity profiles.
 * Live model-worker (`127.0.0.1:8765`) end-to-end checks live in `pg-live-integration.e2e.ts`.
 */

import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { expect, it } from 'vitest'
import { createIsolatedTestDatabase, getTestPgConfig } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { createMemoryMathAdapter } from '../src/adapters/math-adapter.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { applyMemoryPipelineBridge, OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { GraphRelationEdge, QualifiedNamespace } from '../src/types.ts'
import { sha256Hex } from '../src/utils.ts'
import { createStubModelPort } from './helpers.ts'
import { registerFixtureEmbeddingSpace } from './pg-live-fixture.ts'

it('switches Memory Settings from SQLite to a ready PostgreSQL database and back without copying facts', async () => {
  const isolated = await createIsolatedTestDatabase('settings_switch', { maxPoolSize: 8, statementTimeoutMs: 15_000 })
  const { host, port, appUser, appPassword } = getTestPgConfig()
  const url = new URL(`postgresql://${host}:${port}/${isolated.database}?sslmode=disable&pool_max=6`)
  url.username = appUser
  url.password = appPassword
  let dir: string | undefined
  let fiber: ReturnType<Context['plugin']> | undefined
  try {
    dir = mkdtempSync(join(tmpdir(), 'orsus-settings-switch-'))
    const ctx = new Context()
    fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
      path: join(dir, 'local.sqlite'),
      localModelDir: join(dir, 'models'),
      legacySqlitePath: join(dir, 'old.sqlite'),
      tenantId: `switch_${randomBytes(8).toString('hex')}`,
    })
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
    if (fiber !== undefined) {
      await fiber.dispose()
    }
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
    await isolated.cleanup()
  }
})

it('round-trips PostgreSQL graph source spans and fences a deleted edge in recall and projection', async () => {
  const isolated = await createIsolatedTestDatabase('edge_spans', { maxPoolSize: 8, statementTimeoutMs: 15_000 })
  const engine = isolated.engine
  try {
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
    await isolated.cleanup()
  }
}, 30_000)

it('pages PostgreSQL facts by validity after applying scoped controls and search', async () => {
  const isolated = await createIsolatedTestDatabase('paged_reader', { maxPoolSize: 8, statementTimeoutMs: 15_000 })
  const engine = isolated.engine
  const tenantId = `paged_reader_${randomBytes(6).toString('hex')}`
  const resident = ResidentId('paged-reader')
  const scope = { layer: 'agent', id: resident } as const
  try {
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
    await isolated.cleanup()
  }
}, 30_000)

it('persists scoped PostgreSQL edge authorship, history, and fact deletion', async () => {
  const isolated = await createIsolatedTestDatabase('graph_author', { maxPoolSize: 8, statementTimeoutMs: 15_000 })
  const engine = isolated.engine
  const tenantId = `graph_author_${randomBytes(6).toString('hex')}`
  const resident = ResidentId('author')
  const scope = { layer: 'project', id: 'authoring' } as const
  const validFrom = new Date('2025-01-01T00:00:00.000Z')
  const invalidatedAt = new Date('2025-08-01T00:00:00.000Z')
  try {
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
      const receipts = await memory.listDeletionReceipts?.(resident, { scopes: [scope], limit: 10 })
      expect(receipts).toEqual([expect.objectContaining({ factIds: [factId], purgedFactsCount: 1, purgedEdgesCount: 1 })])
      expect(await storage.listDeletionReceipts(tenantId, ['project:authoring'], 10)).toHaveLength(1)
      expect(await storage.listDeletionReceipts(tenantId, ['project:other'], 10)).toEqual([])
      expect(await storage.listDeletionReceipts(tenantId, [], 10)).toEqual([])
      // A receipt whose closure has not finished reports when it was opened.
      await isolated.engine.conn.withTenantTransaction({ tenantId, scopeSet: ['project:authoring'] },
        client => client.query('UPDATE memory.deletion_receipts SET completed_at = NULL'))
      expect((await storage.listDeletionReceipts(tenantId, ['project:authoring'], 10))[0]?.completed_at).toEqual(expect.any(String))
    } finally {
      await fiber.dispose()
    }
  } finally {
    await isolated.cleanup()
  }
}, 30_000)

it('persists PostgreSQL entity profiles and scoped aliases until deletion', async () => {
  const isolated = await createIsolatedTestDatabase('entity_directory', { maxPoolSize: 8, statementTimeoutMs: 15_000 })
  const engine = isolated.engine
  const tenantId = `entity_directory_${randomBytes(6).toString('hex')}`
  const resident = ResidentId('researcher')
  const scope = { layer: 'space', id: 'research' } as const
  try {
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
    await isolated.cleanup()
  }
}, 30_000)
