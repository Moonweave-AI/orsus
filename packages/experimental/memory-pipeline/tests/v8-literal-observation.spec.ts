/** Observation receipts keep their original Unicode coordinates across ingestion and replay. */
import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { createMemoryMathAdapter } from '../src/adapters/math-adapter.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { createMemoryHttpServer } from '../src/api/server.ts'
import { MemoryPipeline } from '../src/pipeline.ts'
import type { MemoryModelPort } from '../src/ports.ts'
import type { ProposedKnowledgeAction } from '../src/types.ts'
import { codePointLength, sha256Hex } from '../src/utils.ts'
import { createStubModelPort, makePrincipal } from './helpers.ts'

const namespace = 'project:literal-observation' as const
const date = '2026-07-01T00:00:00.000Z'
const raw = '  Sensor e\u0301 🥝\r\nCalibration complete.\rEnd.  '
const equivalent = '  Sensor é 🥝\nCalibration complete.\nEnd.  '

it.each(['SQLite', 'PostgreSQL'] as const)('preserves literal source coordinates across HTTP and native retry on %s', async (backend) => {
  const pg = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  const local = pg === undefined ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : undefined
  const storage = pg === undefined ? local : new PgStorageAdapter(pg)
  if (storage === undefined) throw new Error('Expected fixture storage')
  onTestFinished(async () => {
    local?.close()
    await pg?.close()
  })
  const tenant = 'literal-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace])
  const selected = {
    id: 'literal-fixture-managed-v1', dimensions: 1024, modelId: 'fixture/encoder', modelRevision: '1',
    pooling: 'last_valid_token', queryTemplateVersion: '1', documentTemplateVersion: 'none', maxInputTokens: 8192,
  } as const
  const stub = createStubModelPort({ dim: selected.dimensions })
  const models: MemoryModelPort = {
    ...stub,
    currentEmbeddingSpace: () => selected,
    async embed(input) {
      if (input.embedding_space_id !== selected.id) throw new Error('Wrong fixture embedding space')
      return { ...await stub.embed(input), model_id: selected.modelId, model_revision: selected.modelRevision }
    },
  }
  const pipeline = new MemoryPipeline({ storage, models, math: createMemoryMathAdapter(), now: () => new Date(date) })
  expect(pipeline.config.runtime.embedding_space_id).not.toBe(selected.id)
  const api = createMemoryHttpServer({ pipeline, authenticate: () => principal })
  onTestFinished(() => api.close())
  const { url } = await api.listen(0)
  const request = {
    namespace, session_id: 'sensors', source_id: 'neutral-fixture', source_event_id: '1', idempotency_key: '1',
    speaker_id: 'Verifier', speaker_role: 'user' as const, content: raw, event_time: date,
  }
  const post = (content: string) => fetch(url + '/v1/observations', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...request, content }),
  })
  const response = await post(raw)
  expect(response.ok).toBe(true)
  const repeat = await pipeline.ingest(principal, { ...request, content: equivalent })
  expect(repeat).toMatchObject({ dedup_hit: true, source_coordinate_space: 'literal_v2', content_sha256: sha256Hex(raw) })
  expect(await response.json()).toMatchObject({
    observation_id: repeat.observation_id, source_coordinate_space: 'literal_v2', content_sha256: sha256Hex(raw),
  })
  await expect(pipeline.ingest(principal, { ...request, content: equivalent + 'different' }))
    .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONTENT_CONFLICT' })
  expect((await post('source \uD800')).status).toBe(422)
  expect((await post('source \0')).status).toBe(422)
  expect(await storage.getObservationsByIds(tenant, [repeat.observation_id], [namespace])).toMatchObject([{
    schema_version: 'observation.v2', content: raw, content_sha256: sha256Hex(raw), speaker_id: 'Verifier', speaker_role: 'user',
  }])
  const at = { relation: 'at' as const, at_utc: date }
  const passages = await storage.getSourcePassages({
    tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: repeat.observation_id }],
    source_time: { kind: 'event', valid_time: at }, recorded_time_cutoff: date, limit: 10,
  })
  expect(passages.map(passage => passage.text).join('')).toBe(raw)
  const points = Array.from(raw)
  const versions = passages.map(passage => `L0:${passage.passage_id}:v1`)
  const published = await storage.verifyLiveCandidates(tenant, [namespace], versions, at, date)
  for (const passage of passages) {
    expect(passage.text).toBe(points.slice(passage.start_code_point, passage.end_code_point).join(''))
    expect(passage.text).toBe(raw.slice(passage.char_start, passage.char_end))
    expect(published.get(`L0:${passage.passage_id}:v1`)?.source_refs).toMatchObject([{
      source_coordinate_space: 'literal_v2', source_content_hash: sha256Hex(raw),
      start: passage.start_code_point, end: passage.end_code_point,
    }])
  }
  const start = codePointLength(raw.slice(0, raw.indexOf('Calibration')))
  const proposal: ProposedKnowledgeAction = {
    kind: 'new', target_fact_id: null, relation_to_prior: 'independent',
    proposition: {
      subject_id: 'Sensor', predicate: 'calibration_status', value: 'complete', statement: 'Calibration complete.',
      qualifiers: {}, polarity: 'positive', modality: 'fact', category: 'fact',
      epistemic_kind: 'reported_fact', cardinality: 'multiple',
    },
    valid_from: date, valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp',
    reason_code: 'new_evidence', brief_justification: 'Fixture source', uncertainty: 'low',
    source_refs: [{
      observation_id: repeat.observation_id,
      start, end: start + codePointLength('Calibration complete.'), source_content_hash: sha256Hex(raw),
    }],
  }
  const [source] = proposal.source_refs
  if (source === undefined) throw new Error('Expected a fixture source')
  for (const replacement of [
    { source_content_hash: sha256Hex(equivalent) },
    { source_coordinate_space: 'canonical_v1' as const },
  ]) {
    await expect(pipeline.proposeFacts(principal, {
      namespace, actions: [{ ...proposal, source_refs: [{ ...source, ...replacement }] }],
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  }
  const { committed_facts: [fact] } = await pipeline.proposeFacts(principal, { namespace, actions: [proposal] })
  expect(fact?.source_refs)
    .toMatchObject([{ start, end: source.end, source_content_hash: sha256Hex(raw), source_coordinate_space: 'literal_v2' }])
  if (pg !== undefined) {
    expect(await pg.search.listEmbeddingSpaces({ tenantId: tenant })).toMatchObject([{
      embeddingSpaceId: selected.id, dimensions: selected.dimensions, modelId: selected.modelId, modelRevision: selected.modelRevision,
    }])
  }
  const dense = await pipeline.search(principal, {
    namespace, query: proposal.proposition.statement, retrieval_mode: 'dense_only', disable_reranker: true,
  }, { evidenceMode: 'fact' })
  expect(dense.candidates).toMatchObject([{ object_id: fact?.fact_id, channel_ranks: { dense: 1 } }])
})
