/** Exercise learned source indexing without a writer or a model worker. */

import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { buildObservationRecord } from '../src/observation.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import { startRetainWorker } from '../src/retain-worker.ts'
import { sourceDocumentText } from '../src/source-document.ts'
import { runSourceEmbeddingPage } from '../src/source-embeddings.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const namespace = 'project:learned-source' as const
const timestamp = '2026-06-01T12:00:00.000Z'
const vector = [1, 0, 0, 0, 0, 0, 0, 0]
const space = {
  id: 'source-fixture-v1', dimensions: vector.length, modelId: 'fixture', modelRevision: '1',
  maxInputTokens: 1024, pooling: 'mean_token', queryTemplateVersion: '1', documentTemplateVersion: '1',
} as const
const embeddingReceipt = {
  vectors: [vector], embedding_space_id: space.id, model_id: space.modelId, model_revision: space.modelRevision,
  tokens_used: 4, latency_ms: 1, cache_hit: false,
} as const

async function openTestStorage(backend: 'SQLite' | 'PostgreSQL', tightSearch = false) {
  if (backend === 'PostgreSQL') {
    const pg = await createMigratedTestEngine(tightSearch
      ? { denseSearch: { maxCandidates: 1, candidateMultiplier: 1 } } : {})
    onTestFinished(() => pg.close())
    return new PgStorageAdapter(pg)
  }
  const sqlite = createEmbeddedMemoryStorage({
    dbPath: ':memory:', ...(tightSearch ? { angularSearch: { probesPerSide: 1, candidateLimit: 1 } } : {}),
  })
  onTestFinished(() => { sqlite.close() })
  return sqlite
}

it.each(['SQLite', 'PostgreSQL'] as const)('indexes source atoms once without waiting for a writer on %s', async (backend) => {
  const storage = await openTestStorage(backend)
  const tenant = 'source-dense-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  const { pipeline, models } = createTestPipeline({
    storage, now: () => new Date(timestamp),
    modelOptions: { customJsonHandler() { throw new Error('Fixture writer unavailable') } },
  })
  const same = 'The quartz gauge passed its inspection.'
  const inputs = [['one', 'tester'], ['two', 'tester'], ['three', 'reviewer']] as const
  const ingested = await Promise.all(inputs.map(([event, speaker]) => pipeline.ingest(principal, {
    namespace, session_id: event, source_id: 'lab', source_event_id: event, idempotency_key: event,
    speaker_id: speaker, speaker_role: 'user', content: same, event_time: timestamp,
  })))
  expect(ingested).toHaveLength(3)
  for (const row of ingested) {
    if (row.source_embedding_job_id === undefined) throw new Error('Missing source projection job')
    expect(await pipeline.getJob(principal, row.source_embedding_job_id)).toMatchObject({
      job_type: 'encode', status: 'pending', payload: { stage: 'source_dense', observation_id: row.observation_id },
    })
  }
  const query = {
    tenant_id: tenant, namespaces: [namespace], valid_time: { relation: 'any' },
    recorded_time_cutoff: timestamp, limit: 10,
  } as const
  expect(await storage.searchPassagesBm25({ ...query, query: 'quartz' })).toHaveLength(3)

  const embed = vi.fn<MemoryModelPort['embed']>().mockResolvedValue({ ...embeddingReceipt, vectors: [vector, vector] })
  const deps = {
    storage, models: { ...models, embed, currentEmbeddingSpace: () => space },
    config: pipeline.config, telemetry: pipeline.telemetry,
  }
  const scope = await storage.getScopeState(tenant, namespace)
  const work = {
    tenant_id: tenant, namespace, expected_scope_epoch: scope.deletion_epoch, expected_acl_version: scope.acl_version,
  }
  await expect(runSourceEmbeddingPage(deps, {
    ...work,
    resume: {
      passage_id: 'zzzz',
      start_code_point: 900,
      embedding_space_id: space.id,
      model_fingerprint: 'previous-document-format',
    },
  })).resolves.toMatchObject({ state: 'ready', resumed: false, indexed: 3 })
  expect(embed).toHaveBeenCalledTimes(1)
  expect(embed).toHaveBeenCalledWith(expect.objectContaining({
    role: 'document', embedding_space_id: space.id, bypass_cache: true,
  }))
  expect(embed.mock.calls[0]?.[0].texts).toEqual(expect.arrayContaining(['tester', 'reviewer'].map(speaker =>
    sourceDocumentText({ text: same, speaker_id: speaker, speaker_role: 'user', event_time: timestamp }))))
  expect([...(embed.mock.calls[0]?.[0].texts ?? [])].sort()).toEqual(['tester', 'reviewer'].map(speaker =>
    sourceDocumentText({ text: same, speaker_id: speaker, speaker_role: 'user', event_time: timestamp })).sort())
  await expect(runSourceEmbeddingPage(deps, work)).resolves.toMatchObject({ indexed: 0, already_indexed: 3 })
  expect(embed).toHaveBeenCalledTimes(1)

  const dense = await storage.searchPassagesDense({ ...query, query_vector: vector, embedding_space_id: space.id, source_atoms_only: true })
  const expected = ingested.map(row => `L0:source:${row.observation_id}:0:${String(Array.from(same).length)}:v1`).sort()
  expect(dense.map(hit => hit.memory_version_id).sort()).toEqual(expected)
  const hydrated = await storage.verifyLiveCandidates(tenant, [namespace], expected, { relation: 'any' }, timestamp)
  expect([...hydrated.keys()].sort()).toEqual(expected)

  const [replaced] = dense
  if (replaced === undefined) throw new Error('Expected a learned source hit')
  await storage.upsertPassageEmbeddings({
    tenant_id: tenant, namespace, embedding_space_id: space.id, model_fingerprint: 'legacy-unattributed',
    embeddings: [{ passage_id: replaced.passage_id, vector }],
  })
  const sourceOnly = await storage.searchPassagesDense({
    ...query, query_vector: vector, embedding_space_id: space.id, source_atoms_only: true,
  })
  expect(sourceOnly.map(hit => hit.passage_id)).not.toContain(replaced.passage_id)
  const explicit = await storage.searchPassagesDense({ ...query, query_vector: vector, embedding_space_id: space.id })
  expect(explicit.map(hit => hit.passage_id)).toContain(replaced.passage_id)
})

it.each(['SQLite', 'PostgreSQL'] as const)('filters nearer ineligible atoms before the source probe limit on %s', async (backend) => {
  const storage = await openTestStorage(backend, true)
  const tenant = 'source-probe-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  const { pipeline, models } = createTestPipeline({ storage })
  const future = '2026-06-10T12:00:00.000Z'
  const cutoff = '2026-06-05T12:00:00.000Z'
  const selectedSpace = { ...space, dimensions: 1024 }
  const nearest = [1, ...Array<number>(1023).fill(0)]
  const eligible = [1, 0.02, ...Array<number>(1022).fill(0)]
  const embed: MemoryModelPort['embed'] = async ({ texts }) => ({
    ...embeddingReceipt,
    vectors: texts.map(text => text.includes('visible') ? eligible : nearest),
  })
  const rows = [
    { id: '00', session: 'selected', event: timestamp, recorded: future },
    { id: '01', session: 'selected', event: timestamp, recorded: future },
    { id: '02', session: 'selected', event: future, recorded: timestamp },
    { id: '03', session: 'selected', event: future, recorded: timestamp },
    { id: '04', session: 'other', event: timestamp, recorded: timestamp },
    { id: '05', session: 'other', event: timestamp, recorded: timestamp },
    { id: '06', session: 'selected', event: timestamp, recorded: timestamp },
    { id: '07', session: 'selected', event: timestamp, recorded: timestamp },
    { id: '08', session: 'selected', event: timestamp, recorded: timestamp },
    { id: 'ff', session: 'selected', event: timestamp, recorded: timestamp },
  ]
  let stalePassage = ''
  let tombstonedPassage = ''
  let liveObservation = ''
  for (const row of rows) {
    const content = row.id === 'ff' ? 'visible polar station' : 'nearby polar station ' + row.id
    const observation = buildObservationRecord({
      namespace, session_id: row.session, source_id: 'polar', source_event_id: row.id, idempotency_key: row.id,
      speaker_id: 'operator', speaker_role: 'user', content, event_time: row.event,
    }, { tenant_id: tenant, namespace, acl_version: principal.acl_version }, {
      uuid: row.id.padEnd(20, '0'), owner_id: principal.principal_id, received_at: row.recorded, source_kind: 'direct_statement', metadata: {},
    })
    await storage.commitObservation({ observation, enqueue_segmentation_job: false })
    if (row.id === '06') stalePassage = `source:${observation.observation_id}:0:${String(content.length)}`
    if (row.id === '08') tombstonedPassage = `source:${observation.observation_id}:0:${String(content.length)}`
    if (row.id === 'ff') liveObservation = observation.observation_id
  }
  const scope = await storage.getScopeState(tenant, namespace)
  const progress = await runSourceEmbeddingPage({
    storage, models: { ...models, embed, currentEmbeddingSpace: () => selectedSpace },
    config: pipeline.config, telemetry: pipeline.telemetry,
  }, {
    tenant_id: tenant, namespace, expected_scope_epoch: scope.deletion_epoch, expected_acl_version: scope.acl_version,
  })
  if (!('model_fingerprint' in progress)) throw new Error('Expected a configured fixture encoder')
  expect(progress.indexed).toBe(rows.length)
  await storage.upsertPassageEmbeddings({
    tenant_id: tenant, namespace, embedding_space_id: selectedSpace.id,
    model_fingerprint: 'source-encoder:v1:older-template',
    embeddings: [{ passage_id: stalePassage, vector: nearest }],
  })
  if (!(storage instanceof PgStorageAdapter)) {
    storage.runInTransaction((db) => {
      // Leave the derived vector available to the probe, as it may be during physical repair.
      db.prepare(`UPDATE observations SET retention_status = 'archived'
        WHERE tenant_id = ? AND observation_id = 'obs_07000000000000000000'`).run(tenant)
      db.prepare(`INSERT INTO layer0_tombstones
        (tenant_id, tombstone_id, namespace, target_type, target_id, deletion_epoch, authorized_request_id, deleted_at)
        VALUES (?, 'tmb-probe', ?, 'passage', ?, 1, 'withdraw-probe', ?)`).run(tenant, namespace, tombstonedPassage, cutoff)
    })
  }
  if (storage instanceof PgStorageAdapter) {
    const archived = await pipeline.forget(principal, {
      namespace, request_id: 'withdraw-probe', idempotency_key: 'withdraw-probe', reason: 'Withdraw an old source',
      target_observation_ids: ['obs_07000000000000000000', 'obs_08000000000000000000'],
    })
    expect(archived.closure.observation_ids).toContain('obs_07000000000000000000')
  }
  const result = await storage.searchPassagesDense({
    tenant_id: tenant, namespaces: [namespace], session_id: 'selected', source_atoms_only: true,
    source_model_fingerprint: progress.model_fingerprint,
    valid_time: { relation: 'between', from_utc: timestamp, to_utc: cutoff },
    recorded_time_cutoff: cutoff, limit: 1, embedding_space_id: selectedSpace.id, query_vector: nearest,
  })
  expect(result.map(hit => hit.observation_id)).toEqual([liveObservation])
})

it('drops an in-flight learned result after source deletion', async () => {
  const tenant = 'source-dense-revocation'
  const principal = makePrincipal(tenant, [namespace])
  const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  onTestFinished(() => { storage.close() })
  const { pipeline, models } = createTestPipeline({ storage, now: () => new Date(timestamp) })
  const source = await pipeline.ingest(principal, {
    namespace, session_id: 'one', source_id: 'lab', source_event_id: 'one', idempotency_key: 'one',
    speaker_id: 'tester', speaker_role: 'user', content: 'Inspect quartz gauge.', event_time: timestamp,
  })
  const scope = await storage.getScopeState(tenant, namespace)
  const embed: MemoryModelPort['embed'] = async () => {
    await pipeline.forget(principal, {
      namespace, request_id: 'withdraw', idempotency_key: 'withdraw', reason: 'Fixture withdrawal',
      target_observation_ids: [source.observation_id],
    })
    return embeddingReceipt
  }
  await expect(runSourceEmbeddingPage({
    storage, models: { ...models, embed, currentEmbeddingSpace: () => space },
    config: pipeline.config, telemetry: pipeline.telemetry,
  }, {
    tenant_id: tenant, namespace, observation_id: source.observation_id,
    expected_scope_epoch: scope.deletion_epoch, expected_acl_version: scope.acl_version,
  }))
    .rejects.toMatchObject({ code: 'SOURCE_REVOKED' })
  expect(await storage.searchPassagesDense({
    tenant_id: tenant, namespaces: [namespace], valid_time: { relation: 'any' }, recorded_time_cutoff: timestamp,
    limit: 4, query_vector: vector, embedding_space_id: space.id,
  })).toEqual([])
})

it.each(['SQLite', 'PostgreSQL'] as const)('drains durable source encoding without leasing writer work on %s', async (backend) => {
  const storage = await openTestStorage(backend)
  const tenant = 'source-drain-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  const { models, math } = createTestPipeline({ storage })
  const embed = vi.fn<MemoryModelPort['embed']>().mockResolvedValue(embeddingReceipt)
  const pipeline = new MemoryPipeline({
    storage, math, now: () => new Date(timestamp),
    models: { ...models, embed, currentEmbeddingSpace: () => space },
  })
  const source = await pipeline.ingest(principal, {
    namespace, session_id: 'one', source_id: 'lab', source_event_id: 'one', idempotency_key: 'one',
    speaker_id: 'tester', speaker_role: 'user', content: 'The quartz gauge is available.', event_time: timestamp,
  })
  if (source.source_embedding_job_id === undefined || source.segmentation_job_id === null) {
    throw new Error('Expected separate jobs for source encoding and Retain')
  }
  await expect(pipeline.drainSourceEncoding(principal, namespace)).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE' })
  const service = { ...principal, principal_id: 'encode-fixture', actor_type: 'service' } as const
  await expect(pipeline.drainSourceEncoding(service, namespace)).resolves.toEqual({ steps: 1, idle: true })
  expect(embed).toHaveBeenCalledTimes(1)
  await expect(pipeline.getJob(principal, source.segmentation_job_id)).resolves.toMatchObject({ status: 'pending', attempts: 0 })
  await expect(pipeline.getJob(principal, source.source_embedding_job_id)).resolves.toMatchObject({
    status: 'succeeded',
    result_ref: { embedding_space_id: space.id, indexed: 1, skipped_too_large: 0 },
  })
})

it.each(['SQLite', 'PostgreSQL'] as const)('reindexes existing source atoms only in the active encoder generation on %s', async (backend) => {
  const storage = await openTestStorage(backend)
  const tenant = 'source-reindex-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  const service = { ...principal, principal_id: 'reindex-fixture', actor_type: 'service' } as const
  const { models, math } = createTestPipeline({ storage })
  const rotated = { ...space, id: 'source-fixture-v2', modelRevision: '2' }
  let activeSpace: NonNullable<ReturnType<NonNullable<MemoryModelPort['currentEmbeddingSpace']>>> = space
  const embed = vi.fn<MemoryModelPort['embed']>().mockResolvedValue({
    ...embeddingReceipt, embedding_space_id: rotated.id, model_revision: rotated.modelRevision,
  })
  const pipeline = new MemoryPipeline({ storage, math, models: { ...models, embed, currentEmbeddingSpace: () => activeSpace } })
  const oldSource = await storage.commitObservation({
    observation: buildObservationRecord({
      namespace, session_id: 'old', source_id: 'lab', source_event_id: 'old', idempotency_key: 'old',
      speaker_id: 'tester', speaker_role: 'user', content: 'The quartz gauge was in service.', event_time: timestamp,
    }, { tenant_id: tenant, namespace, acl_version: principal.acl_version }, {
      uuid: randomUUID(), owner_id: principal.principal_id, received_at: timestamp, source_kind: 'direct_statement', metadata: {},
    }),
    enqueue_segmentation_job: false,
  })
  expect(oldSource.source_embedding_job_id).toBeUndefined()
  // The application and database can disagree about wall time.
  if (backend === 'PostgreSQL') {
    const aheadOfDatabase = Date.now() + 60_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(aheadOfDatabase)
  }
  try {
    const superseded = await pipeline.scheduleSourceEncodingReindex(service, namespace)
    if (superseded === null) throw new Error('Expected a durable reindex')
    activeSpace = rotated
    const current = await pipeline.scheduleSourceEncodingReindex(service, namespace)
    if (current === null) throw new Error('Expected a replacement reindex')
    expect(current.job_id).not.toBe(superseded.job_id)

    await expect(pipeline.drainSourceEncoding(service, namespace)).resolves.toEqual({ steps: 2, idle: true })
    expect(embed).toHaveBeenCalledTimes(1)
    await expect(pipeline.getJob(service, superseded.job_id)).resolves.toMatchObject({ status: 'cancelled' })
    await expect(pipeline.getJob(service, current.job_id)).resolves.toMatchObject({
      status: 'succeeded', result_ref: { embedding_space_id: rotated.id, indexed: 1 },
    })
    await expect(pipeline.scheduleSourceEncodingReindex(service, namespace)).resolves.toMatchObject({
      job_id: current.job_id, status: 'succeeded',
    })
    await expect(pipeline.drainSourceEncoding(service, namespace)).resolves.toEqual({ steps: 0, idle: true })
  } finally {
    if (backend === 'PostgreSQL') vi.useRealTimers()
  }

  const dense = await storage.searchPassagesDense({
    tenant_id: tenant, namespaces: [namespace], valid_time: { relation: 'any' }, recorded_time_cutoff: timestamp,
    limit: 4, query_vector: vector, embedding_space_id: rotated.id, source_atoms_only: true,
  })
  expect(dense).toHaveLength(1)
  expect(dense[0]?.memory_version_id).toContain(`L0:source:${oldSource.observation.observation_id}:`)
})

it('finishes a source encoding lease while semantic work is still running', async () => {
  const storage = await openTestStorage('SQLite')
  const tenant = 'source-worker-independence'
  const owner = makePrincipal(tenant, [namespace])
  const service = makePrincipal(tenant, [namespace], { actorType: 'service', deletableNamespaces: [] })
  const { models, math } = createTestPipeline({ storage })
  const embed = vi.fn<MemoryModelPort['embed']>().mockResolvedValue(embeddingReceipt)
  const pipeline = new MemoryPipeline({
    storage, math, now: () => new Date(timestamp),
    models: { ...models, embed, currentEmbeddingSpace: () => space },
  })
  const source = await pipeline.ingest(owner, {
    namespace, session_id: 'one', source_id: 'lab', source_event_id: 'one', idempotency_key: 'one',
    speaker_id: 'tester', speaker_role: 'user', content: 'The quartz gauge is operational.', event_time: timestamp,
  })
  const jobId = source.source_embedding_job_id
  if (jobId === undefined) throw new Error('Expected a source embedding job')

  const process = pipeline.processNextRetainJob.bind(pipeline)
  const writer = Promise.withResolvers<boolean>()
  const semanticStarted = vi.fn()
  vi.spyOn(pipeline, 'processNextRetainJob').mockImplementation(async (principal, workerId, options) => {
    if (options?.jobType === 'segment') {
      semanticStarted()
      return writer.promise
    }
    return process(principal, workerId, options)
  })
  const reportFailure = vi.fn()
  const stop = startRetainWorker({ pipeline, principals: [service], pollMs: 5, reportFailure })
  try {
    await vi.waitFor(async () => {
      expect(semanticStarted).toHaveBeenCalledOnce()
      expect((await pipeline.getJob(owner, jobId)).status).toBe('succeeded')
    })
    expect(embed).toHaveBeenCalledTimes(1)
    expect(reportFailure).not.toHaveBeenCalled()
  } finally {
    const stopped = stop()
    writer.resolve(true)
    await stopped
  }
})

it('reports an oversized attributed source as partial while its lexical span stays available', async () => {
  const storage = await openTestStorage('SQLite')
  const tenant = 'source-worker-input-limit'
  const owner = makePrincipal(tenant, [namespace])
  const service = makePrincipal(tenant, [namespace], { actorType: 'service', deletableNamespaces: [] })
  const { models, math } = createTestPipeline({ storage })
  const embed = vi.fn<MemoryModelPort['embed']>()
  const pipeline = new MemoryPipeline({
    storage, math, now: () => new Date(timestamp),
    models: { ...models, embed, countTokens: () => 10, currentEmbeddingSpace: () => ({ ...space, maxInputTokens: 4 }) },
  })
  const source = await pipeline.ingest(owner, {
    namespace, session_id: 'one', source_id: 'lab', source_event_id: 'one', idempotency_key: 'one',
    speaker_id: 'tester', speaker_role: 'user', content: 'The quartz gauge is operational.', event_time: timestamp,
  })
  const jobId = source.source_embedding_job_id
  if (jobId === undefined) throw new Error('Expected a source embedding job')
  await expect(pipeline.drainSourceEncoding(service, namespace)).resolves.toEqual({ steps: 1, idle: true })
  expect(embed).not.toHaveBeenCalled()
  await expect(pipeline.getJob(owner, jobId)).resolves.toMatchObject({
    status: 'dead', result_ref: { embedding_space_id: space.id, indexed: 0, skipped_too_large: 1 },
  })
  const lexical = await storage.searchPassagesBm25({
    tenant_id: tenant, namespaces: [namespace], query: 'quartz', valid_time: { relation: 'any' },
    recorded_time_cutoff: timestamp, limit: 5, source_atoms_only: true,
  })
  expect(lexical.map(hit => hit.observation_id)).toEqual([source.observation_id])
})
