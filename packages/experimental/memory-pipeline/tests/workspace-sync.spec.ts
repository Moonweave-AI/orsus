/** Explicit workspace sync uses the native observation journal and deletion barriers. */

import { Context } from '@moonweaveai/cordis'
import type { MemoryBackfillOptions, MemoryWorkspaceSource } from '@moonweaveai/orsus-experimental-memory'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { SessionId } from '@moonweaveai/orsus-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryPipelineServiceAdapter } from '../src/cordis-bridge.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const tenant = 'tenant-sync'
const spaceId = 'space-1'
const namespace = 'team:space-1'
const shared = 'orsus-workspace:space-1'
const source: MemoryWorkspaceSource = {
  spaceId, kind: 'page', id: 'page-1', text: 'The calibration task is due in January.',
  recordedAt: '2026-01-01T00:00:00.000Z', readable: () => true,
}

function request(...rows: MemoryWorkspaceSource[]): MemoryBackfillOptions {
  return {
    spaceId, principalId: 'alice', authorize() {},
    sources: (async function *() { yield* rows })(),
  }
}

function fixture() {
  const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  const model = vi.fn(() => { throw new Error('No foreground model calls') })
  const { pipeline } = createTestPipeline({ storage, modelOptions: { customJsonHandler: model } })
  const adopted = vi.fn()
  function open() {
    const ctx = new Context()
    const memory = new MemoryPipelineServiceAdapter(ctx, { pipeline, tenantId: tenant, onSessionSourcesAdopted: adopted })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    return memory
  }
  onTestFinished(() => { storage.close() })
  return { storage, pipeline, memory: open(), open, adopted, model }
}

it('indexes shared and bound sources in their own scopes and skips unchanged revisions across adapter restarts', async () => {
  const { storage, memory, open, adopted, model } = fixture()
  const conversation: MemoryWorkspaceSource = {
    ...source, kind: 'session', sessionId: SessionId('alice-thread'), id: '19',
    role: 'user', speaker: 'human', text: 'This is my private travel itinerary.',
  }
  expect(await memory.hasIngestionWatermarks(spaceId)).toBe(false)
  const result = await memory.backfillWorkspaceMemory(request(source, conversation))
  expect(result).toMatchObject({ processedSources: 2, ingestedSources: 2, skippedWatermarks: 0, ingestedFacts: 0 })
  expect(adopted.mock.calls).toEqual([
    [shared, 'space:space-1', { layer: 'space', id: spaceId }],
    ['alice-thread', 'session:alice-thread', { layer: 'session', id: 'alice-thread' }],
  ])
  const rows = await storage.listSessionObservations(tenant, namespace, shared, 1, 10)
  expect(rows).toMatchObject([{ source_id: 'orsus-workspace', content: source.text }])
  expect(await storage.pendingRetainSessions(tenant, [namespace, 'session:alice-thread'], [shared, 'alice-thread'])).toEqual([
    { namespace: 'session:alice-thread', sessionId: 'alice-thread' }, { namespace, sessionId: shared },
  ])
  expect(await storage.pendingRetainSessions(tenant, [namespace], ['alice-thread'])).toEqual([])
  expect(await storage.listSessionObservations(tenant, namespace, 'alice-thread', 1, 10)).toEqual([])
  expect(await storage.listSessionObservations(tenant, 'session:alice-thread', 'alice-thread', 1, 10))
    .toMatchObject([{ content: conversation.text }])
  const cutoff = new Date().toISOString()
  expect(await storage.searchPassagesBm25({
    tenant_id: tenant, namespaces: [namespace], query: 'calibration', source_atoms_only: true, limit: 1,
    recorded_time_cutoff: cutoff, valid_time: { relation: 'at', at_utc: cutoff },
  })).toHaveLength(1)
  const restarted = open()
  expect(await restarted.hasIngestionWatermarks(spaceId)).toBe(true)
  expect(await restarted.hasIngestionWatermarks('space-2')).toBe(false)
  const writes = vi.spyOn(storage, 'commitObservation')
  expect(await restarted.backfillWorkspaceMemory(request(source, conversation)))
    .toMatchObject({ ingestedSources: 0, skippedWatermarks: 2 })
  expect(writes).not.toHaveBeenCalled()
  expect(await restarted.backfillWorkspaceMemory({ ...request(source), force: true }))
    .toMatchObject({ ingestedSources: 0, skippedWatermarks: 1 })
  expect(await restarted.backfillWorkspaceMemory(request({ ...source, text: 'A changed revision.' })))
    .toMatchObject({ ingestedSources: 1, skippedWatermarks: 0 })
  expect(await storage.listSessionObservations(tenant, namespace, shared, 1, 10)).toHaveLength(2)
  expect(model).not.toHaveBeenCalled()
})

it('keeps a forgotten observation withdrawn on incremental and forced sync', async () => {
  const { memory, storage, pipeline } = fixture()
  await memory.backfillWorkspaceMemory(request(source))
  const [row] = await storage.listSessionObservations(tenant, namespace, shared, 1, 10)
  if (row === undefined) throw new Error('Expected a source before withdrawal')
  await pipeline.forget(makePrincipal(tenant, [namespace]), {
    namespace, request_id: 'withdraw', idempotency_key: 'withdraw',
    target_observation_ids: [row.observation_id], reason: 'Withdraw source',
  })
  for (const force of [false, true]) {
    expect(await memory.backfillWorkspaceMemory({ ...request(source), force }))
      .toMatchObject({ ingestedSources: 0, skippedSources: 1 })
    expect(await storage.getObservationsByIds(tenant, [row.observation_id], [namespace])).toEqual([])
    expect(await storage.pendingRetainSessions(tenant, [namespace], [shared])).toEqual([])
  }
})

it('rejects missing authority, stale source permissions, cross-space input and cancellation before writes', async () => {
  const { memory, storage } = fixture()
  const commit = vi.spyOn(storage, 'commitObservation')
  await expect(memory.backfillWorkspaceMemory({ spaceId, principalId: 'alice' })).rejects.toThrow('authorized')
  await expect(memory.backfillWorkspaceMemory(request({ ...source, readable: () => false }))).rejects.toThrow('access changed')
  await expect(memory.backfillWorkspaceMemory(request({ ...source, spaceId: 'another' }))).rejects.toThrow('outside')
  await expect(memory.backfillWorkspaceMemory({ ...request(source), signal: AbortSignal.abort() }))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(commit).not.toHaveBeenCalled()
})
