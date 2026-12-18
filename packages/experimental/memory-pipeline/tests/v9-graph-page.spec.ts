/** Scope changes and entity graph history using the same V9 writer and Cordis reader on both stores. */

import { randomUUID } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import { FactId, ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import type { CompleteMemoryStoragePort } from '../src/ports.ts'
import { sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

async function openStore(backend: 'SQLite' | 'PostgreSQL'): Promise<CompleteMemoryStoragePort> {
  if (backend === 'SQLite') {
    const store = new InMemoryStorageAdapter()
    onTestFinished(() => { store.close() })
    return store
  }
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  return new PgStorageAdapter(engine)
}

it.each(['SQLite', 'PostgreSQL'] as const)('pages mixed V9 graph relations across scopes and both time axes (%s)', async (backend) => {
  const tenantId = `graph-pages-${randomUUID()}`
  const namespace = 'project:graph-pages'
  const scope = { layer: 'project', id: 'graph-pages' } as const
  const other = { layer: 'project', id: 'graph-pages-other' } as const
  const resident = ResidentId('graph-pages')
  const start = '2025-01-01T00:00:00.000Z'
  const recorded = '2025-03-01T00:00:00.000Z'
  const end = '2025-06-01T00:00:00.000Z'
  const storage = await openStore(backend)
  const { pipeline } = createTestPipeline({ storage, now: () => new Date(recorded) })
  const content = 'Ámber runs Birch. Cedar owns Delta. Elm used Fir.'
  const observation = await pipeline.ingest(makePrincipal(tenantId, [namespace]), {
    namespace, session_id: 'graph', source_id: 'graph', source_event_id: 'graph', idempotency_key: 'graph',
    speaker_id: 'writer', speaker_role: 'user', event_time: start, content,
  })
  const state = await storage.getScopeState(tenantId, namespace)
  const base = {
    kind: 'ADD' as const,
    valid_from: start,
    source_refs: [{
      namespace, observation_id: observation.observation_id, start: 0, end: content.length,
      source_content_hash: sha256Hex(content), source_coordinate_space: 'literal_v2' as const,
    }],
  }
  await storage.commitV9ExtractionAndReconciliation({
    tenant_id: tenantId, namespace, expected_scope_epoch: state.deletion_epoch, expected_acl_version: state.acl_version,
    source_observation_ids: [observation.observation_id], episodes: [], now_iso: recorded,
    actions: [
      {
        ...base, fact_id: 'fact_current', statement: 'Ámber runs Birch. Cedar owns Delta.', valid_to: null,
        relations: [
          { source: 'Ámber', relation: 'runs', target: 'Birch' },
          { source: 'Cedar', relation: 'owns', target: 'Delta' },
        ],
      },
      {
        ...base, fact_id: 'fact_ended', statement: 'Elm used Fir.', valid_to: end,
        relations: [{ source: 'Elm', relation: 'used', target: 'Fir' }],
      },
    ],
  })

  const ctx = new Context()
  const fiber = ctx.plugin(applyMemoryPipelineBridge, { pipeline, tenantId })
  try {
    await fiber
    const completeGraph = vi.spyOn(storage, 'listActiveGraphForConsolidation')
    const pages = vi.spyOn(storage, 'listGraphEdgePage')
    const read = (limit: number) => ctx.memory.listEdges(resident, { scope, limit })
    const first = await read(1)
    expect(pages.mock.calls.every(([input]) => input.limit === 1)).toBe(true)
    expect(pages.mock.calls.filter(([input]) => input.source === 'incidence')).toHaveLength(2)
    const all = await read(Number.MAX_SAFE_INTEGER)
    expect(first).toEqual(all.slice(0, 1))
    expect(all.map(e => [e.sourceEntity, e.relation, e.targetEntity]).sort()).toEqual([
      ['Cedar', 'owns', 'Delta'], ['Ámber', 'runs', 'Birch'],
    ])
    expect(await ctx.memory.listEdges(resident, { scope, asOf: start, limit: 10 })).toEqual([])
    const historic = await ctx.memory.listEdges(resident, { scope, asOf: start, recordedBy: recorded, limit: 10 })
    expect(historic).toHaveLength(3)
    expect(historic.find(e => e.relation === 'used')?.validTo).toEqual(new Date(end))
    expect(await ctx.memory.listEdges(resident, { scope, asOf: end, limit: 10 })).toEqual(all)
    const write = { resident, scope, validFrom: new Date(start), sourceEntity: 'Ámber', relation: 'runs', targetEntity: 'Birch' }
    const authored = await ctx.memory.recordEdge({ ...write, factId: FactId('fact_current') })
    const hidden = await ctx.memory.recordEdge({ ...write, scope: other, sourceEntity: 'Hidden' })
    await ctx.memory.recordEdge({ ...write, sourceEntity: 'Elsewhere', targetEntity: 'Only' })
    const filtered = await ctx.memory.listEdges(resident, { scope, entity: ' ÁMBER ', limit: 1 })
    expect(filtered.map(e => e.id)).toEqual([authored])
    expect((await read(10)).filter(e => e.relation === 'runs')).toHaveLength(2)
    expect((await ctx.memory.listEdges(resident, { scope: other, limit: 10 })).map(e => e.id)).toEqual([hidden])
    expect(await ctx.memory.listEdges(resident, { scope, recordedBy: recorded, limit: 10 })).toEqual(all)
    const sameTime = '2031-01-01T00:00:00.000Z'
    for (const [id, relation] of [['a-counter', 'contradicts'], ['b-link', 'supports'], ['c-link', 'supports']] as const) {
      await storage.saveGraphEdge({
        tenant_id: tenantId, namespace, edge_id: id, source_id: 'Earth', target_id: id,
        label: relation, relation, valid_from: start, valid_to: null, recorded_from: sameTime, recorded_to: null,
        retention_status: 'active', epistemic_status: 'supported', weight: 1, source_refs: [],
      })
    }
    const newest = await ctx.memory.listEdges(resident, { scope, limit: 1, recordedBy: sameTime })
    expect(newest.map(e => e.id)).toEqual(['a-counter'])
    expect(completeGraph).not.toHaveBeenCalled()
  } finally {
    await fiber.dispose()
  }
})
