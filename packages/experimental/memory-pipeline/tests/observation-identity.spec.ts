import { InMemoryStorageAdapter } from '../src/adapters/in-memory-storage.ts'
import { expect, it, onTestFinished } from 'vitest'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const source = 'project:source'
const target = 'project:target'
const tenant = 'observation-identity'
const payload = {
  namespace: source,
  session_id: 'source-session',
  source_id: 'inbox',
  source_event_id: 'event-1',
  idempotency_key: 'retry-event-1',
  speaker_id: 'Mara',
  speaker_role: 'user',
  content: 'The receipt has arrived.',
} as const

it('accepts exact retries and rejects identity reuse across sessions or namespaces', async () => {
  const storage = new InMemoryStorageAdapter()
  onTestFinished(() => { storage.close() })
  const { pipeline } = createTestPipeline({ storage })
  const originalPrincipal = makePrincipal(tenant, [source])
  const targetPrincipal = makePrincipal(tenant, [target])
  const first = await pipeline.ingest(originalPrincipal, payload)
  const same = await pipeline.ingest(originalPrincipal, payload)
  expect(same).toMatchObject({ observation_id: first.observation_id, sequence: 1, dedup_hit: true })
  const expected = {
    code: 'IDEMPOTENCY_CONTENT_CONFLICT',
    status: 409,
    message: 'Source event cannot be reused with different content, namespace, or session',
    details: undefined,
  }
  await expect(pipeline.ingest(originalPrincipal, {
    ...payload, session_id: 'other-session',
  })).rejects.toMatchObject(expected)
  await expect(pipeline.ingest(targetPrincipal, {
    ...payload, namespace: target,
  })).rejects.toMatchObject(expected)
  const batch = await pipeline.ingestBatch(targetPrincipal, {
    import_id: 'reused-source',
    source_id: payload.source_id,
    items: [{ ...payload, namespace: target }],
  })
  expect(batch.results).toMatchObject([{
    status: 'conflict',
    error: { code: expected.code, message: expected.message },
  }])
  const fresh = await pipeline.ingest(targetPrincipal, {
    ...payload, namespace: target, source_event_id: 'event-2', idempotency_key: 'unique-event-2',
  })
  expect(fresh).toMatchObject({ sequence: 1, dedup_hit: false })
  expect(fresh.observation_id).not.toBe(first.observation_id)
})
