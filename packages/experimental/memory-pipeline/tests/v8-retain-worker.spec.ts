/** Durable Retain claims are scoped and independent of raw-source acceptance. */

import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { createMemoryHttpServer } from '../src/api/server.ts'
import { MemoryPipelineError } from '../src/errors.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const namespace = 'project:projection-worker' as const
const otherNamespace = 'project:other-worker'

function observation(sessionId: string, eventId: string, text: string) {
  return {
    namespace, session_id: sessionId, source_id: 'work log', source_event_id: eventId,
    idempotency_key: eventId, speaker_id: 'Rowan', speaker_role: 'user' as const, content: text,
  }
}

it.each(['SQLite', 'PostgreSQL'] as const)('keeps accepted sources available after a %s writer failure', async (backend) => {
  const engine = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  onTestFinished(async () => { await engine?.close() })
  const tenant = 'worker-' + randomUUID()
  const user = makePrincipal(tenant, [namespace, otherNamespace])
  const worker = makePrincipal(tenant, [namespace], { actorType: 'service' })
  const first = createTestPipeline({
    ...(engine === undefined ? {} : { storage: new PgStorageAdapter(engine) }),
    config: { reflect: { session_scenes_enabled: false } },
  })
  const lost = await first.pipeline.ingest(user, observation('blocked', 'failure', 'Berylplate stays searchable.'))
  const sibling = await first.pipeline.ingest(user, observation('blocked', 'sibling', 'Citrineplate stays searchable.'))
  const other = await first.pipeline.ingest(user, observation('independent', 'success', 'The independent task is complete.'))
  const malformed = await first.storage.enqueueJob({
    tenant_id: tenant, job_type: 'segment', idempotency_key: 'malformed-trigger',
    status: 'pending', available_at: new Date(0).toISOString(),
    payload: { projection: 'retain.v8', namespace, session_id: 'independent', target_seq: 0, acl_version: 1 },
  })
  const foreign = await first.pipeline.ingest(user, {
    ...observation('independent', 'foreign', 'A different project owns this source.'), namespace: otherNamespace,
  })
  const failingId = lost.segmentation_job_id
  const siblingId = sibling.segmentation_job_id
  const otherId = other.segmentation_job_id
  const foreignId = foreign.segmentation_job_id
  if (failingId === null || siblingId === null || otherId === null || foreignId === null) {
    throw new Error('Expected atomic source projection triggers')
  }

  let blockedCalls = 0
  const restarted = createTestPipeline({
    storage: first.storage,
    config: { reflect: { session_scenes_enabled: false } },
    modelOptions: {
      customJsonHandler(input) {
        if (input.task_type === 'extract_window' && input.input_source_ids.includes(lost.observation_id)) {
          blockedCalls += 1
          throw new MemoryPipelineError({ code: 'LLM_NOT_CONFIGURED', message: 'Writer route is unavailable' })
        }
        return
      },
    },
  })
  const drained = await restarted.pipeline.drainSessionDerivations(worker, { namespace, session_id: 'blocked' })
  expect(drained).toEqual({ processed: 1, ready_queue_empty: true })
  expect(blockedCalls).toBe(1)
  await expect(restarted.pipeline.getJob(user, failingId)).resolves.toMatchObject({ status: 'retry', last_error: 'LLM_NOT_CONFIGURED' })
  await expect(restarted.pipeline.getJob(user, siblingId)).resolves.toMatchObject({ status: 'pending' })
  await expect(restarted.pipeline.getJob(worker, foreignId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await restarted.pipeline.drainSessionDerivations(worker, { namespace, session_id: 'independent' }))
    .toEqual({ processed: 2, ready_queue_empty: true })
  await expect(restarted.pipeline.getJob(user, malformed.job_id)).resolves.toMatchObject({
    status: 'dead', last_error: 'INVALID_RETAIN_JOB',
  })
  await expect(restarted.pipeline.getJob(user, otherId)).resolves.toMatchObject({ status: 'succeeded' })
  await expect(restarted.pipeline.getJob(user, foreignId)).resolves.toMatchObject({ status: 'pending' })

  const search = {
    tenant_id: tenant, namespaces: [namespace], source_atoms_only: true as const, limit: 2,
    valid_time: { relation: 'any' as const }, recorded_time_cutoff: new Date().toISOString(),
  }
  for (const [query, source] of [['Berylplate', lost], ['Citrineplate', sibling]] as const) {
    const hits = await first.storage.searchPassagesBm25({ ...search, query })
    expect(hits.map(hit => hit.passage.observation_id)).toEqual([source.observation_id])
  }
  expect(await restarted.pipeline.ingest(user, observation('blocked', 'failure', 'Berylplate stays searchable.')))
    .toMatchObject({ dedup_hit: true, observation_id: lost.observation_id, segmentation_job_id: failingId })
})

it('cancels a PostgreSQL derivation if the scope ACL changes during writer inference', async () => {
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  const tenant = 'acl-worker-' + randomUUID()
  const user = makePrincipal(tenant, [namespace])
  const worker = makePrincipal(tenant, [namespace], { actorType: 'service' })
  const storage = new PgStorageAdapter(engine)
  const { pipeline, models } = createTestPipeline({ storage, config: { reflect: { session_scenes_enabled: false } } })
  const accepted = await pipeline.ingest(user, observation('acl', 'event', 'I received the caliper.'))
  if (accepted.segmentation_job_id === null) throw new Error('Expected a durable segment job')

  const generate = models.generateJson.bind(models)
  const spy = vi.spyOn(models, 'generateJson').mockImplementation(async (input) => {
    if (input.task_type === 'extract_window') {
      await engine.scopes.bumpAclVersion({ tenantId: tenant, scopeSet: [namespace] }, namespace)
    }
    return generate(input)
  })
  onTestFinished(() => { spy.mockRestore() })
  await pipeline.drainSessionDerivations(worker, { namespace, session_id: 'acl' })
  expect(await pipeline.getJob(user, accepted.segmentation_job_id)).toMatchObject({ status: 'cancelled' })
  expect(await storage.getRetainCheckpoint(tenant, namespace, 'acl')).toMatchObject({ completed_memcell_ids: null })
  expect((await storage.getObservationsByIds(tenant, [accepted.observation_id], [namespace]))[0]?.content)
    .toBe('I received the caliper.')
})

it('acknowledges an explicit directive whose projection receipt becomes unavailable after intake', async () => {
  const { pipeline, storage } = createTestPipeline()
  const principal = makePrincipal('unknown-projection', [namespace])
  const read = vi.spyOn(storage, 'getRetainCheckpoint').mockRejectedValueOnce(new MemoryPipelineError({
    code: 'DEPENDENCY_UNAVAILABLE', message: 'Fixture unavailable checkpoint',
  }))
  onTestFinished(() => { read.mockRestore() })
  const accepted = await pipeline.ingest(principal, {
    ...observation('uncertain', 'explicit', 'Save the right caliper.'), explicit_instruction: 'remember',
  })
  expect(accepted).toMatchObject({
    dedup_hit: false, fast_path_status: 'unknown', derivation_failure: { code: 'DERIVATION_OUTCOME_UNKNOWN' },
  })
  expect(accepted.source_materialization).toBeUndefined()
  expect(accepted.source_receipts).toBeUndefined()
  expect(await storage.listSessionObservations(principal.tenant_id, namespace, 'uncertain', 1, 2))
    .toMatchObject([{ observation_id: accepted.observation_id, content: 'Save the right caliper.' }])
})

it('returns an HTTP raw acceptance receipt and an explicit 503 for a missing writer', async () => {
  let writerCalls = 0
  const { pipeline } = createTestPipeline({
    modelOptions: {
      customJsonHandler() {
        writerCalls += 1
        throw new MemoryPipelineError({ code: 'LLM_NOT_CONFIGURED', message: 'Fixture writer is not configured' })
      },
    },
  })
  const principal = makePrincipal('http-projection', [namespace])
  const adapter = createMemoryHttpServer({ pipeline, authenticate: () => principal })
  const { url } = await adapter.listen(0)
  onTestFinished(() => adapter.close())
  const post = (path: string, data: object) => fetch(url + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  })
  const accepted = await post('/v1/observations', observation('http', 'write', 'The raw message can be searched.'))
  expect(accepted.status).toBe(202)
  expect(await accepted.json()).toMatchObject({ source_materialization: 'searchable_text', derivation_scheduling: 'worker_unavailable' })
  expect(writerCalls).toBe(0)

  const flushed = await post('/v1/sessions:flush', { namespace, session_id: 'http' })
  expect(flushed.status).toBe(503)
  expect(await flushed.json()).toMatchObject({
    retain_projection: { status: 'partial', reason: 'derivation_failed' },
    derivation_failure: { code: 'LLM_NOT_CONFIGURED', seq_start: 1, seq_end: 1 },
  })
})
