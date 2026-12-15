/** Public projections of a session whose raw writes completed with unresolved Retain transitions. */
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createMemoryHttpServer } from '../src/api/server.ts'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import type { FlushSessionResult, QualifiedNamespace } from '../src/types.ts'
import { createTestPipeline, makePrincipal, modelFixtureRows } from './helpers.ts'

it('retains the session-wide partial status when the latest flush added no unresolved window', async () => {
  const namespace: QualifiedNamespace = 'agent_private:planner'
  const tenantId = 'partial_product_projection'
  const sessionId = 'partial'
  const resident = ResidentId('planner')
  const principal = makePrincipal(tenantId, [namespace], { principalId: resident })
  const { pipeline } = createTestPipeline()
  const result = {
    namespace,
    session_id: sessionId,
    memcells: [],
    added_facts: [],
    updated_facts: [],
    extended_facts: [],
    invalidated_fact_ids: [],
    edges_created: 0,
    edges_invalidated: 0,
    model_run_ids: [],
    unresolved_transition_count: 0,
    unresolved_transition_windows: [],
    session_unresolved_transition_count: 2,
  } satisfies FlushSessionResult
  const flush = vi.spyOn(pipeline, 'flushSession').mockResolvedValue(result)
  const ctx = new Context()
  const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline, tenantId })
  onTestFinished(() => fiber.dispose())
  await fiber
  const engine = ctx.memoryEngine
  if (engine?.flushSession === undefined) throw new Error('Expected the Cordis flush method')
  await expect(engine.flushSession(resident, sessionId)).resolves.toMatchObject({
    sessionId,
    unresolvedTransitionCount: 0,
    sessionUnresolvedTransitionCount: 2,
    retainProjection: { status: 'partial', reason: 'unresolved_transition' },
  })

  const server = createMemoryHttpServer({ pipeline, authenticate: () => principal })
  onTestFinished(() => server.close())
  const { url } = await server.listen(0)
  const post = () => fetch(`${url}/v1/sessions:flush`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ namespace, session_id: sessionId }),
  })
  const partial = await post()
  expect(partial.status).toBe(200)
  expect(await partial.json()).toEqual({
    ...result,
    retain_projection: { status: 'partial', reason: 'unresolved_transition', unresolved_transition_count: 2 },
  })
  flush.mockResolvedValueOnce({ ...result, session_unresolved_transition_count: 0 })
  const legacy = await post()
  expect(legacy.status).toBe(200)
  expect(await legacy.json()).toMatchObject({ retain_projection: { status: 'unknown', reason: 'source_disposition_unknown' } })

  flush.mockResolvedValue({
    ...result,
    session_unresolved_transition_count: 0,
    session_source_summary: {
      schema_version: 'retain-session-sources.v1',
      unknown_prefix: false,
      completed_through_sequence: 2,
      expected_source_count: 2,
      grounded_source_count: 1,
      nonassertion_source_count: 1,
      unsupported_source_count: 0,
      unresolved_source_count: 0,
    },
  })
  const complete = await post()
  expect(complete.status).toBe(200)
  expect(await complete.json()).toMatchObject({
    retain_projection: { status: 'complete' },
    session_source_summary: { expected_source_count: 2, grounded_source_count: 1 },
    added_facts: [],
  })
  await expect(engine.flushSession(resident, sessionId)).resolves.toMatchObject({
    retainProjection: { status: 'complete' },
    addedFactsCount: 0,
    sessionSourceSummary: { expectedSourceCount: 2, groundedSourceCount: 1 },
  })
})

it.each(['explicit', 'background'] as const)('keeps the raw receipt and unresolved status through %s derivation and retry', async (mode) => {
  const namespace: QualifiedNamespace = 'project:projection'
  const sessionId = 'partial_then_clean'
  const tenantId = 'partial_ingest_projection'
  const principal = makePrincipal(tenantId, [namespace])
  const worker = makePrincipal(tenantId, [namespace], { actorType: 'service' })
  const firstText = 'Quill just moved from the West workshop to the North workshop. Supply requests for the new workshop will go to the North desk starting today.'
  const laterText = 'Quill filed the inventory this morning. The inventory retained its original title and date, and a copy of the complete document is kept in the archive.'
  const { pipeline, storage } = createTestPipeline({
    config: { reflect: { session_scenes_enabled: false } },
    modelOptions: {
      customJsonHandler(input) {
        if (input.task_type === 'extract_window') {
          const units = modelFixtureRows(input, 'units')
          const joined = units.map(u => typeof u['text'] === 'string' ? u['text'] : '').join('')
          if (joined.includes('from the West workshop')) {
            throw new Error('Synthetic permanent extraction error for West workshop move')
          }
          if (joined.includes('filed the inventory')) {
            return {
              episodes: [],
              assertions: [{
                statement: 'Quill filed the inventory this morning.',
                valid_from: '2026-05-03T09:00:00.000Z',
                valid_to: null,
                relations: [{ source: 'Quill', relation: 'filed', target: 'inventory' }],
                unit_indices: [0],
              }],
            }
          }
          return { episodes: [], assertions: [] }
        }
        return {}
      },
    },
  })
  const observation = {
    namespace,
    session_id: sessionId,
    source_id: 'transcript',
    source_event_id: 'move',
    idempotency_key: 'move',
    speaker_id: 'Quill',
    speaker_role: 'user' as const,
    event_time: '2026-05-02T09:00:00.000Z',
    content: firstText,
    ...(mode === 'explicit' ? { explicit_instruction: 'correct' as const } : {}),
  }
  const accepted = await pipeline.ingest(principal, observation)
  if (mode === 'background') {
    expect(accepted.source_disposition).toBeUndefined()
    await pipeline.drainSessionDerivations(worker, { namespace, session_id: sessionId })
  }
  const first = mode === 'explicit' ? accepted : await pipeline.ingest(principal, observation)
  expect(first).toMatchObject({
    dedup_hit: mode === 'background',
    unresolved_transition_count: 1,
    session_unresolved_transition_count: 1,
    unresolved_transition_windows: [{ seq_start: first.sequence, seq_end: first.sequence, unresolved_transition_count: 1 }],
    source_disposition: 'unresolved',
  })
  if (mode === 'explicit') expect(first).toMatchObject({ fast_path_status: 'partial', fast_path_converged: false })
  await expect(storage.getObservationsByIds(tenantId, [first.observation_id], [namespace]))
    .resolves.toMatchObject([{ content: firstText }])
  const exact = await pipeline.ingestBatch(principal, { import_id: 'retry', source_id: 'transcript', items: [observation] })
  expect(exact).toMatchObject({
    succeeded: 0, duplicates: 1, failed: 0, partial: 1,
    results: [{ receipt: { observation_id: first.observation_id, unresolved_transition_count: 1 } }],
  })

  await pipeline.ingest(principal, {
    ...observation,
    source_event_id: 'inventory',
    idempotency_key: 'inventory',
    event_time: '2026-05-03T09:00:00.000Z',
    content: laterText,
  })
  if (mode === 'background') {
    await pipeline.drainSessionDerivations(worker, { namespace, session_id: sessionId })
  }
  const older = await pipeline.ingest(principal, observation)
  expect(older).toMatchObject({
    dedup_hit: true,
    session_unresolved_transition_count: 1,
    source_disposition: 'unresolved',
    source_receipts: [{
      seq_start: first.sequence,
      seq_end: first.sequence,
      source_dispositions: [{ sequence: first.sequence, disposition: 'unresolved' }],
    }],
  })
  expect(older.unresolved_transition_count).toBeUndefined()
  if (mode === 'explicit') expect(older).toMatchObject({ fast_path_status: 'partial', fast_path_converged: false })
})

it.each(['accepted', 'sibling'] as const)('discards old ingress projection when %s is deleted during settlement', async (target) => {
  const namespace: QualifiedNamespace = 'project:projection_race'
  const tenantId = 'partial_projection_race'
  const sessionId = 'projection_race'
  const principal = makePrincipal(tenantId, [namespace])
  const content = 'Quill stored the receipt in the North workshop.'
  const { pipeline, storage } = createTestPipeline({
    modelOptions: {
      customJsonHandler(input) {
        if (input.task_type !== 'extract_window') return {}
        return {
          episodes: [],
          assertions: [{
            statement: content,
            valid_from: '2026-05-02T09:00:00.000Z',
            valid_to: null,
            relations: [{ source: 'Quill', relation: 'stored_receipt', target: 'North workshop' }],
            unit_indices: [0],
          }],
        }
      },
    },
  })
  const write = {
    namespace,
    session_id: sessionId,
    source_id: 'chat',
    source_event_id: 'accepted',
    idempotency_key: 'accepted',
    speaker_id: 'Quill',
    speaker_role: 'user' as const,
    content,
  }
  const sibling = await pipeline.ingest(principal, {
    ...write, session_id: 'other_session', source_event_id: 'sibling', idempotency_key: 'sibling',
  })

  const readCheckpoint = storage.getRetainCheckpoint.bind(storage)
  let revokedAfterFlush = false
  vi.spyOn(storage, 'getRetainCheckpoint').mockImplementation(async (tenant, scope, session) => {
    const checkpoint = await readCheckpoint(tenant, scope, session)
    if (session === sessionId && checkpoint?.completed_source_receipt !== undefined && !revokedAfterFlush) {
      revokedAfterFlush = true
      expect(checkpoint.completed_source_receipt.source_dispositions).toEqual([{ sequence: 1, disposition: 'grounded' }])
      const [accepted] = await storage.listSessionObservations(tenant, scope, session, 1, 1)
      if (accepted === undefined) throw new Error('Expected the original observation before deletion')
      await pipeline.forget(principal, {
        namespace, request_id: 'competing_forget', idempotency_key: 'competing_forget', reason: 'Source is withdrawn',
        target_observation_ids: [target === 'accepted' ? accepted.observation_id : sibling.observation_id],
      })
    }
    return checkpoint
  })

  const receipt = await pipeline.ingest(principal, { ...write, explicit_instruction: 'remember' })
  expect(revokedAfterFlush).toBe(true)
  expect(receipt).toMatchObject({
    dedup_hit: false,
    fast_path_converged: false,
    fast_path_status: target === 'accepted' ? 'not_converged' : 'unknown',
  })
  expect(receipt).not.toHaveProperty('source_disposition')
  expect(receipt).not.toHaveProperty('source_disposition_cause')
  expect(receipt).not.toHaveProperty('source_receipts')
  expect(receipt).not.toHaveProperty('session_source_summary')
  expect(receipt).not.toHaveProperty('unresolved_transition_count')
  expect(receipt).not.toHaveProperty('unresolved_transition_windows')
  expect(receipt).not.toHaveProperty('session_unresolved_transition_count')
})
