/** Scoped Explorer pagination, inspection and policy over the embedded v9 store. */
import { Context } from '@moonweaveai/cordis'
import { FactId, ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { expect, it, onTestFinished } from 'vitest'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import { createTestPipeline } from './helpers.ts'

async function explorer() {
  const resident = ResidentId('explorer')
  const ctx = new Context()
  const { pipeline } = createTestPipeline()
  const fiber = ctx.plugin(applyMemoryPipelineBridge, { pipeline, tenantId: 'explorer' })
  onTestFinished(() => fiber.dispose())
  await fiber
  const engine = ctx.memoryEngine
  if (engine === undefined) throw new Error('Missing memory engine')
  const write = (i: number, at = i, owner = resident) => ctx.memory.remember({
    resident: owner,
    statement: `Report ${String(i)}`,
    entities: [`团队 ${String(i)}`, 'Équipe'],
    entity: i % 2 === 0 ? 'even' : 'odd',
    predicate: `row ${String(i)}`,
    kind: i % 2 === 0 ? 'preference' : 'fact',
    tags: [`Tag ${String(i)}`],
    trust: i % 2 === 0 ? 'verified' : 'internal',
    pinned: i === 0,
    validFrom: new Date(Date.UTC(2026, 0, 1) + at * 1000),
    source: { session: SessionId('reports'), seq: i },
  })
  return { resident, memory: ctx.memory, engine, write, storage: pipeline.storage }
}

it('pages through every match including records beyond the first candidate window', async () => {
  const { resident, memory, engine, write, storage } = await explorer()
  const oldest = await write(0)
  const namespace = 'agent_private:explorer'
  const scope = await storage.getScopeState('explorer', namespace)
  const middle = await storage.commitConsolidation({
    tenant_id: 'explorer', namespace, episode_id: null, pipeline_version: 'pipeline.v9',
    expected_scope_epoch: scope.deletion_epoch, source_observation_ids: [], now_iso: '2026-01-02T00:00:00Z',
    actions: Array.from({ length: 259 }, (_, index) => {
      const key = `bulk-${String(index + 1)}`
      return {
        slot_key: key, proposition_key: key, independent_families: [], model_run_id: null, memory_kind: 'preference',
        action: {
          kind: 'new', target_fact_id: null, relation_to_prior: 'independent',
          proposition: {
            subject_id: 'bulk', predicate: key, value: key, statement: key, qualifiers: {},
            polarity: 'positive', modality: 'asserted', category: 'report', cardinality: 'multiple', epistemic_kind: 'reported_fact',
          },
          valid_from: new Date(Date.UTC(2026, 0, 1) + (index + 1) * 1000).toISOString(), valid_to: null,
          time_precision: 'instant', time_basis: 'event_timestamp', source_refs: [],
          reason_code: 'new_evidence', brief_justification: 'Report', uncertainty: 'low',
        },
      } as const
    }),
  })
  const newest = await write(260)
  const ids = [oldest, ...middle.map(item => FactId(item.fact_id)), newest]
  expect(ids).toHaveLength(261)
  await memory.setFactPinned(resident, newest, true)
  await memory.pauseFact(resident, newest, true)
  const page = await memory.listFacts({ resident, limit: 50 })
  expect(page.items.map(fact => fact.id)).toEqual(ids.slice(-50).reverse())
  const seen = [...page.items]
  let after = page.next
  while (after !== undefined && seen.length <= ids.length) {
    const next = await memory.listFacts({ resident, limit: 50, after })
    seen.push(...next.items)
    after = next.next
  }
  expect(seen.map(fact => fact.id)).toEqual(ids.slice().reverse())
  expect(after).toBeUndefined()

  const query = { resident, limit: 1, pinnedOnly: true }
  const pinned = await memory.listFacts(query)
  expect(pinned).toMatchObject({ items: [{ id: newest, pinned: true, paused: true }], next: newest })
  expect(await memory.listFacts({ ...query, after: newest })).toMatchObject({ items: [{ id: oldest }] })
  expect(await memory.listFacts({ ...query, includePaused: false })).toMatchObject({ items: [{ id: oldest }] })
  expect(await memory.listFacts({ ...query, pausedOnly: true })).toMatchObject({ items: [{ id: newest }] })
  expect(await memory.listFacts({ ...query, pausedOnly: true, includePaused: false })).toEqual({ items: [] })
  expect(await memory.listFacts({ resident, limit: 1, search: 'REPORT 260' })).toMatchObject({ items: [{ id: newest }] })
  expect(await memory.listFacts({ resident, limit: 1, search: '团队 260' })).toMatchObject({ items: [{ id: newest }] })
  expect(await memory.listFacts({ resident, limit: 1, search: '%_' })).toEqual({ items: [] })
  expect(await memory.listFacts({
    resident, limit: 1, tags: ['tag 0'], kinds: ['preference'], trust: 'verified', entity: 'équipe',
  })).toMatchObject({ items: [{ id: oldest }] })
  expect(await memory.listFacts({ resident, limit: 1, entity: 'bulk', kinds: ['preference'], trust: 'internal' }))
    .toMatchObject({ items: [{ id: ids[259], kind: 'preference' }] })
  await memory.setFactPinned(resident, oldest, false)
  expect(await memory.listFacts({ ...query, includePaused: false })).toEqual({ items: [] })

  const validAt = new Date().toISOString()
  const exact = await engine.queryFactsAsOf(resident, { validAt, subjectId: 'even', predicate: 'row 260', limit: 1 })
  expect(exact.facts).toMatchObject([{ factId: newest, paused: true, sourceCitations: [{ excerpt: 'Report 260' }] }])
  expect((await engine.queryFactsAsOf(resident, { validAt, subjectId: 'odd', predicate: 'row 260' })).facts).toEqual([])
  expect((await engine.queryFactsAsOf(resident, { validAt, query: 'REPORT 260', limit: 1 })).facts)
    .toMatchObject([{ factId: newest }])
})

it('orders equal validity instants by ID and rejects missing or unauthorized anchors', async () => {
  const { resident, memory, write } = await explorer()
  const a = await write(1, 1)
  const b = await write(2, 1)
  const other = await write(3, 1, ResidentId('other'))
  const [first, second] = [a, b].sort()
  const page = await memory.listCurrent(resident, { limit: 1 })
  expect(page).toMatchObject({ items: [{ id: first }], next: first })
  expect(await memory.listCurrent(resident, { limit: 1, after: first! })).toMatchObject({ items: [{ id: second }] })
  await memory.correctFact(resident, first!, new Date('2026-02-01T00:00:00Z'), 'Close report', { kind: 'human', principal: 'tester' })
  expect(await memory.listCurrent(resident, { limit: 1, after: first! })).toMatchObject({ items: [{ id: second }] })
  expect(await memory.listFacts({ resident, limit: 2, includeArchived: true }))
    .toMatchObject({ items: [{ id: first }, { id: second }] })
  expect(await memory.listFacts({ resident, limit: 10, scopes: [] })).toEqual({ items: [] })
  for (const after of [FactId('missing'), other]) {
    await expect(memory.listFacts({ resident, limit: 1, after })).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
  }
  await expect(memory.listFacts({ resident, limit: 0 })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
})
