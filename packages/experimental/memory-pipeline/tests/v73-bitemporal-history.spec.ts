/** Exact point-in-time history must hold both axes after a closure witness is revoked. */
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { expect, it, onTestFinished } from 'vitest'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

it('keeps the original recorded assertion without reviving it across the suppressed transition', async () => {
  const tenantId = 'history_temporal_witness'
  const resident = ResidentId('history-reader')
  const namespace = 'agent_private:history-reader'
  const effectiveChange = '2026-02-01T00:00:00.000Z'
  const knownChange = '2026-03-01T00:00:00.000Z'
  const beforeChange = '2026-02-15T00:00:00.000Z'
  const oldWorldTime = '2026-01-20T00:00:00.000Z'
  const afterChange = '2026-04-01T00:00:00.000Z'
  let clock = '2026-01-05T00:00:00.000Z'
  const { pipeline } = createTestPipeline({ now: () => new Date(clock) })
  const ctx = new Context()
  const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline, tenantId })
  onTestFinished(() => fiber.dispose())
  await fiber
  const engine = ctx.memoryEngine
  if (engine === undefined) throw new Error('Missing bitemporal history service')
  const principal = makePrincipal(tenantId, [namespace], { principalId: resident })
  const ingest = (id: string, time: string, content: string) => pipeline.ingest(principal, {
    namespace,
    session_id: 'dated-assignments',
    source_id: 'inventory',
    source_event_id: id,
    idempotency_key: id,
    event_time: time,
    speaker_id: 'operator',
    speaker_role: 'user',
    content,
  })
  const original = 'Gauge is on shelf C.'
  const note = await ingest('initial', '2026-01-01T00:00:00.000Z', original)
  const seeded = await pipeline.proposeFacts(principal, {
    namespace,
    actions: [{
      kind: 'new',
      target_fact_id: null,
      proposition: {
        subject_id: 'Gauge', predicate: 'storage', value: 'shelf C', statement: original,
        cardinality: 'single', polarity: 'positive', modality: 'asserted',
        category: 'inventory', epistemic_kind: 'reported_fact', qualifiers: {},
      },
      valid_from: '2026-01-01T00:00:00.000Z',
      valid_to: null,
      time_precision: 'instant',
      time_basis: 'event_timestamp',
      source_refs: [{
        observation_id: note.observation_id, source_content_hash: note.content_sha256,
        start: 0, end: original.length,
      }],
      relation_to_prior: 'independent', reason_code: 'new_evidence', uncertainty: 'low', brief_justification: 'Inventory record',
    }],
  })
  const [fact] = seeded.committed_facts
  if (fact === undefined) throw new Error('Missing initial fact')

  clock = knownChange
  const moved = await ingest('moved', effectiveChange, 'Gauge moved to shelf D.')
  await pipeline.correctMemory(principal, {
    namespace,
    target_fact_id: fact.fact_id,
    corrected_statement: 'Gauge is on shelf D.',
    corrected_value: 'shelf D',
    change_type: 'supersedes',
    valid_from: effectiveChange,
    source_observation_ids: [moved.observation_id],
    reason: 'Recorded storage change',
  })

  const past = () => engine.getBitemporalHistory(resident, fact.fact_id, { validAt: oldWorldTime, recordedAt: beforeChange })
  const revised = () => engine.getBitemporalHistory(resident, fact.fact_id, { validAt: oldWorldTime, recordedAt: afterChange })
  expect((await past()).versions).toMatchObject([{ revision: 1, validTo: null, recordedTo: knownChange }])
  const scope = { layer: 'agent', id: resident } as const
  const otherScope = { layer: 'project', id: 'another-project' } as const
  const point = { validAt: oldWorldTime, recordedAt: beforeChange }
  expect((await engine.getBitemporalHistory(resident, fact.fact_id, { ...point, scope })).versions)
    .toMatchObject([{ revision: 1 }])
  expect((await engine.getBitemporalHistory(resident, fact.fact_id, { ...point, scopes: [otherScope, scope] })).versions)
    .toMatchObject([{ revision: 1 }])
  expect((await engine.getBitemporalHistory(resident, fact.fact_id, { ...point, scopes: [otherScope] })).versions).toEqual([])
  expect((await engine.getBitemporalHistory(resident, fact.fact_id, { ...point, scopes: [] })).versions).toEqual([])
  await expect(engine.getBitemporalHistory(resident, fact.fact_id, { ...point, scope, scopes: [otherScope] }))
    .rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  expect((await revised()).versions).toMatchObject([{ revision: 2, validTo: effectiveChange, recordedFrom: knownChange }])
  expect((await engine.getBitemporalHistory(resident, fact.fact_id, { recordedAt: knownChange })).versions)
    .toMatchObject([{ revision: 2 }])
  expect((await engine.getBitemporalHistory(resident, fact.fact_id, { validAt: effectiveChange, recordedAt: afterChange })).versions)
    .toEqual([])
  expect((await engine.queryFactsAsOf(resident, { validAt: oldWorldTime, recordedAt: beforeChange })).facts)
    .toMatchObject([{ factId: fact.fact_id, revision: 1 }])
  const listed = (asOf: string, recordedBy: string) => ctx.memory.listFacts({
    resident, asOf: new Date(asOf), recordedBy: new Date(recordedBy), entity: 'Gauge', limit: 1,
  })
  expect((await listed(effectiveChange, beforeChange)).items).toMatchObject([{ id: fact.fact_id, revision: 1 }])
  expect((await listed(oldWorldTime, afterChange)).items).toMatchObject([{ id: fact.fact_id, revision: 2 }])
  expect((await listed(effectiveChange, afterChange)).items).toMatchObject([{ statement: 'Gauge is on shelf D.' }])

  clock = '2026-05-01T00:00:00.000Z'
  await pipeline.forget(principal, {
    namespace,
    request_id: 'forget-move',
    idempotency_key: 'forget-move',
    reason: 'Withdraw the source of the recorded transition',
    target_observation_ids: [moved.observation_id],
  })

  expect((await past()).versions).toMatchObject([{ revision: 1, validTo: null, recordedTo: knownChange, statement: original }])
  expect(await revised()).toEqual({ factId: fact.fact_id, versions: [], sourceObservations: [] })
  expect((await engine.queryFactsAsOf(resident, { validAt: oldWorldTime, recordedAt: afterChange })).facts).toEqual([])
  expect((await listed(oldWorldTime, beforeChange)).items).toMatchObject([{ id: fact.fact_id, revision: 1 }])
  expect((await listed(oldWorldTime, afterChange)).items).toEqual([])
})
