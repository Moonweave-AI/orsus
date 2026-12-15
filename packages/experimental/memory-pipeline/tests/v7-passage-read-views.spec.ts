/** Exercise passage time and scope filtering before ranking in both durable storage adapters. */

import { randomUUID } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { applyMemoryPipelineBridge, namespaceToOrsusScope } from '../src/cordis-bridge.ts'
import type { CompleteMemoryStoragePort } from '../src/ports.ts'
import type { QualifiedNamespace, ValidTimeFilter } from '../src/types.ts'
import { sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const scope: QualifiedNamespace = 'user:passage-read-view'
const isolated: QualifiedNamespace = 'user:passage-isolated'
const recordedCutoff = '2026-03-05T00:00:00.000Z'
const validCutoff = '2026-03-03T00:00:00.000Z'
const early = '2026-03-01T00:00:00.000Z'
const later = '2026-03-06T00:00:00.000Z'
const space = 'passage-read-test'

async function verifyViews(storage: CompleteMemoryStoragePort) {
  if (
    storage.commitMemCell === undefined
    || storage.upsertMemCellEmbeddings === undefined
    || storage.searchMemCellsBm25 === undefined
    || storage.searchMemCellsDense === undefined
    || storage.searchByTimeRange === undefined
  ) throw new Error('Expected passage storage support')

  const tenant = `views_${randomUUID()}`
  let now = early
  const { pipeline } = createTestPipeline({ storage, now: () => new Date(now) })
  const principal = makePrincipal(tenant, [scope, isolated])
  const fixtures = [
    { id: 'visible', namespace: scope, start: '2026-03-02T00:00:00.000Z', end: validCutoff, recorded: early, quality: 1 },
    { id: 'crosses', namespace: scope, start: early, end: later, recorded: early, quality: 12 },
    { id: 'late_record', namespace: scope, start: early, end: early, recorded: later, quality: 12 },
    { id: 'hidden', namespace: isolated, start: early, end: early, recorded: early, quality: 12 },
    { id: 'revoked', namespace: scope, start: early, end: early, recorded: early, quality: 12 },
  ]
  const candidateIds: string[] = []
  for (const row of fixtures) {
    now = row.recorded
    const text = `${row.id} ${'quartz '.repeat(row.quality)}`
    const observation = await pipeline.ingest(principal, {
      namespace: row.namespace,
      source_id: 'dialogue',
      session_id: row.id,
      source_event_id: row.id,
      idempotency_key: row.id,
      speaker_id: 'Kai',
      speaker_role: 'user',
      event_time: row.start,
      content: text,
    })
    const { memcell } = await storage.commitMemCell({
      memcell_id: `${tenant}_${row.id}`,
      tenant_id: tenant,
      namespace: row.namespace,
      session_id: row.id,
      seq_start: observation.sequence,
      seq_end: observation.sequence,
      observation_ids: [observation.observation_id],
      source_event_ids: [row.id],
      time_start: row.start,
      time_end: row.end,
      text,
      content_hash: sha256Hex(text),
      retention_status: 'active',
      embedding_space_id: space,
      created_at: row.recorded,
    })
    await storage.upsertMemCellEmbeddings({
      tenant_id: tenant,
      namespace: row.namespace,
      embedding_space_id: space,
      model_fingerprint: 'fixture',
      embeddings: [{ memcell_id: memcell.memcell_id, vector: row.quality === 1 ? [0.6, 0.8, 0, 0] : [1, 0, 0, 0] }],
    })
    candidateIds.push(`MC:${memcell.memcell_id}:v1`)
    if (row.id === 'revoked') {
      now = later
      await pipeline.forget(principal, {
        request_id: 'forget_revoked',
        idempotency_key: 'forget_revoked',
        namespace: scope,
        target_observation_ids: [observation.observation_id],
        reason: 'Remove one source before passage retrieval',
      })
    }
  }

  const expected = [`MC:${tenant}_visible:v1`]
  candidateIds.push(`MC:${tenant}_visible:v2`)
  const queries: readonly ValidTimeFilter[] = [
    { relation: 'at', at_utc: validCutoff },
    { relation: 'between', from_utc: '2026-03-01T20:00:00-04:00', to_utc: validCutoff },
  ]
  for (const validTime of queries) {
    const input = {
      tenant_id: tenant,
      namespaces: [scope],
      valid_time: validTime,
      recorded_time_cutoff: recordedCutoff,
      limit: 1,
    }
    const lexical = await storage.searchMemCellsBm25({ ...input, query: 'quartz' })
    const dense = await storage.searchMemCellsDense({ ...input, query_vector: [1, 0, 0, 0], embedding_space_id: space })
    const verified = await storage.verifyLiveCandidates(tenant, [scope], candidateIds, validTime, recordedCutoff)
    expect(lexical.map(hit => hit.memory_version_id)).toEqual(expected)
    expect(dense.map(hit => hit.memory_version_id)).toEqual(expected)
    expect([...verified.keys()]).toEqual(expected)
  }

  const temporal = await storage.searchByTimeRange({
    tenant_id: tenant,
    namespaces: [scope],
    start_utc: early,
    end_utc: validCutoff,
    recorded_time_cutoff: recordedCutoff,
    limit: 5,
  })
  expect(temporal.memcells.map(cell => cell.session_id)).toEqual(['crosses', 'visible'])
  await expect(storage.listAuthorizedGraphEdges({
    tenant_id: tenant,
    namespaces: [scope],
    valid_time: { relation: 'between', from_utc: early, to_utc: validCutoff },
    recorded_time_cutoff: recordedCutoff,
  })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  return tenant
}

describe('Durable passage read views', () => {
  it('filters before ranking in SQLite', async () => {
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    onTestFinished(() => { storage.close() })
    await verifyViews(storage)
  })

  it('filters before ranking under PostgreSQL RLS', async () => {
    const engine = await createMigratedTestEngine()
    onTestFinished(() => engine.close())
    const tenantId = await verifyViews(new PgStorageAdapter(engine))
    const query = 'SELECT * FROM memory.search_memcells_bm25($1, $5, $2::text[], NULL, $3, 1, NULL, $4)'
    const args = ['quartz', [scope], recordedCutoff, validCutoff, '']
    expect((await engine.conn.queryUnbound(query, args)).rows).toEqual([])
    const unauthorized = await engine.conn.withTenantTransaction({ tenantId, scopeSet: [isolated] }, client => client.query(query, args))
    expect(unauthorized.rows).toEqual([])
  })

  it('hydrates grounded PostgreSQL citations and preserves candidates without exact spans', async () => {
    const engine = await createMigratedTestEngine()
    onTestFinished(() => engine.close())
    const storage = new PgStorageAdapter(engine)
    const { pipeline } = createTestPipeline({ storage, now: () => new Date(early), modelOptions: { failEmbedWithZero: true } })
    const tenant = `citations_${randomUUID()}`
    const principal = makePrincipal(tenant, [scope])
    const content = '🚉 Café quartz.'
    const objectUri = 'https://example.invalid/receipts/quartz'
    const sessionId = 'receipt-citations'
    const request = {
      namespace: scope,
      session_id: sessionId,
      source_id: 'dialogue',
      source_event_id: 'citation-turn',
      idempotency_key: 'citation-turn',
      speaker_id: 'Kai',
      speaker_role: 'user',
      content,
      object_uri: objectUri,
      event_time: early,
    } as const
    const observation = await pipeline.ingest(principal, request)
    const storedDigest = sha256Hex(content)
    expect(observation).toMatchObject({ content_sha256: storedDigest, source_coordinate_space: 'literal_v2' })
    expect(await pipeline.ingest(principal, request)).toMatchObject({
      dedup_hit: true,
      observation_id: observation.observation_id,
      content_sha256: storedDigest,
      source_coordinate_space: 'literal_v2',
    })
    const observationId = observation.observation_id
    const points = Array.from(content)
    const start = 2
    const end = points.length - 1
    const exact = points.slice(start, end).join('')
    const rawPassages = [
      { id: 'exact-passage', text: exact, start, end, charStart: 3, charEnd: content.length - 1 },
      { id: 'offsetless-passage', text: 'Café', start: 0, end: 0, charStart: 0, charEnd: 0 },
    ]
    await storage.commitRawPassages({
      tenant_id: tenant,
      namespace: scope,
      observation_id: observationId,
      passages: rawPassages.map((passage, ordinal) => ({
        passage_id: passage.id,
        tenant_id: tenant,
        namespace: scope,
        observation_id: observationId,
        session_id: sessionId,
        sequence: observation.sequence,
        passage_ordinal: ordinal,
        start_code_point: passage.start,
        end_code_point: passage.end,
        char_start: passage.charStart,
        char_end: passage.charEnd,
        speaker_id: 'Kai',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        epistemic_role: 'user_stated',
        event_time: early,
        recorded_at: early,
        resolved_time_anchors: [],
        text: passage.text,
        indexed_text: `[Kai] ${passage.text}`,
        content_hash: sha256Hex(passage.text),
        retention_status: 'active',
        embedding_space_id: space,
        created_at: early,
      })),
    })
    for (const [id, text, fragmentIndex] of [['whole-cell', content, undefined], ['retained-fragment', 'quartz.', 0]] as const) {
      await storage.commitMemCell({
        memcell_id: id,
        tenant_id: tenant,
        namespace: scope,
        session_id: sessionId,
        seq_start: observation.sequence,
        seq_end: observation.sequence,
        fragment_index: fragmentIndex,
        observation_ids: [observationId],
        source_event_ids: ['citation-turn'],
        time_start: early,
        time_end: early,
        text,
        content_hash: sha256Hex(text),
        retention_status: 'active',
        embedding_space_id: space,
        created_at: early,
      })
    }
    await storage.upsertMentalModel({
      model_id: 'scope-timeline',
      tenant_id: tenant,
      namespace: scope,
      model_key: 'scope_timeline',
      model_kind: 'timeline',
      title: 'Scope timeline',
      content: 'Kai noted the quartz at the café.',
      source_fact_ids: [],
      source_memcell_ids: ['whole-cell'],
      source_observation_ids: [observationId],
      version: 1,
      dirty: false,
      content_hash: sha256Hex('Kai noted the quartz at the café.'),
      embedding_space_id: space,
      updated_at: early,
    })
    const ids = ['MC:whole-cell:v1', 'L0:exact-passage:v1', 'L0:offsetless-passage:v1', 'MC:retained-fragment:v1', 'MM:scope-timeline:v1']
    const candidates = await storage.verifyLiveCandidates(tenant, [scope], ids, { relation: 'any' }, recordedCutoff)
    expect([...candidates.keys()]).toEqual(ids)
    for (const id of ids) expect(candidates.get(id)?.source_observation_ids).toEqual([observationId])
    const source = { observation_id: observationId, source_content_hash: observation.content_sha256 }
    expect(candidates.get('MC:whole-cell:v1')?.source_refs).toMatchObject([{ ...source, start: 0, end: points.length }])
    expect(candidates.get('L0:exact-passage:v1')?.source_refs).toMatchObject([{ ...source, start, end, passage_id: 'exact-passage' }])
    for (const id of ['L0:offsetless-passage:v1', 'MC:retained-fragment:v1', 'MM:scope-timeline:v1']) {
      expect(candidates.get(id)?.source_refs).toEqual([])
    }

    const { committed_facts: [fact] } = await pipeline.proposeFacts(principal, { namespace: scope, actions: [{
      kind: 'new',
      target_fact_id: null,
      proposition: {
        subject_id: 'Kai',
        predicate: 'noted',
        value: exact,
        statement: `Kai noted ${exact}.`,
        polarity: 'positive',
        modality: 'asserted',
        qualifiers: {},
        category: 'note',
        cardinality: 'single',
        epistemic_kind: 'reported_fact',
      },
      relation_to_prior: 'independent',
      valid_from: early,
      valid_to: null,
      time_precision: 'instant',
      time_basis: 'event_timestamp',
      source_refs: [{ ...source, start, end }],
      reason_code: 'new_evidence',
      brief_justification: 'The source records the note',
      uncertainty: 'low',
    }] })
    if (fact === undefined) throw new Error('Expected a committed fact')
    const ctx = new Context()
    const fiber = ctx.plugin(applyMemoryPipelineBridge, { pipeline, tenantId: tenant, storageMode: 'postgres' })
    onTestFinished(() => fiber.dispose())
    await fiber
    if (ctx.memoryEngine === undefined) throw new Error('Expected the Memory Studio engine')
    const history = await ctx.memoryEngine.getBitemporalHistory(ResidentId('Kai'), fact.fact_id, {
      scope: namespaceToOrsusScope(scope),
    })
    expect(history.versions).toMatchObject([{ sourceCitations: [{ observationId, excerpt: exact }] }])
    expect(history.sourceObservations).toMatchObject([{ observationId, content }])
  })
})

it('uses persisted receipt time for PostgreSQL bare observation search and hydration', async () => {
  const engine = await createMigratedTestEngine()
  onTestFinished(() => engine.close())
  const storage = new PgStorageAdapter(engine)
  const tenant = 'observation-clock-' + randomUUID()
  const ctx = { tenantId: tenant, scopeSet: [scope] }
  const principal = makePrincipal(tenant, [scope])
  const { pipeline } = createTestPipeline({ storage, now: () => new Date(later) })
  const queryVector = [1, 0, 0, 0]
  await engine.search.registerEmbeddingSpace(ctx, {
    embeddingSpaceId: space, modelId: 'fixture', modelRevision: '1', tokenizerRevision: '1',
    dimensions: 4, storageType: 'vector_generic', pooling: 'mean', normalize: true,
    queryTemplateVersion: '1', documentTemplateVersion: '1', maxInputTokens: 100,
    outputDtype: 'float32', distanceMetric: 'cosine', status: 'active',
  })
  for (const [word, metadataTime] of [['chronometer', early], ['barometer', '2031-01-01T00:00:00Z']] as const) {
    const source = await pipeline.ingest(principal, {
      namespace: scope, source_id: 'fixture', source_event_id: word, idempotency_key: word, session_id: word,
      speaker_id: 'speaker', speaker_role: 'user', content: word, event_time: early, metadata: { recorded_at: metadataTime },
    })
    const [stored] = await storage.getObservationsByIds(tenant, [source.observation_id], [scope])
    if (stored === undefined) throw new Error('Expected a committed observation')
    expect(stored.received_at).toBe(later)
    await storage.indexObservationForSearch(stored, space, queryVector)

    const version = `O:${source.observation_id}:v1`
    const validTime = { relation: 'at', at_utc: validCutoff } as const
    const lookup = (recorded_time_cutoff: string) => ({
      tenant_id: tenant, namespaces: [scope], valid_time: validTime, recorded_time_cutoff, limit: 3,
    })
    const lexical = await storage.searchBm25({ ...lookup(recordedCutoff), query: word })
    const earlyDense = await storage.searchDense({
      ...lookup(recordedCutoff), query_vector: queryVector, embedding_space_id: space,
    })
    expect(lexical).toEqual([])
    expect(earlyDense).toEqual([])
    expect((await storage.searchBm25({ ...lookup(later), query: word })).map(hit => hit.memory_version_id)).toContain(version)
    expect((await storage.searchDense({
      ...lookup(later), query_vector: queryVector, embedding_space_id: space,
    })).map(hit => hit.memory_version_id)).toContain(version)

    // Simulate a stale predecessor search projection independently of the hydration decision.
    await engine.search.upsertSearchDocument(ctx, {
      scopeId: scope, objectType: 'observation', objectId: source.observation_id, objectRevision: 1,
      searchText: word, validFrom: early, recordedFrom: early,
    })
    expect((await storage.searchBm25({ ...lookup(recordedCutoff), query: word }))).toHaveLength(1)
    expect(await storage.verifyLiveCandidates(tenant, [scope], [version], validTime, recordedCutoff)).toEqual(new Map())
    expect((await storage.verifyLiveCandidates(tenant, [scope], [version], validTime, later)).get(version)).toMatchObject({
      recorded_from: later, valid_from: early, object_kind: 'raw_observation',
      source_refs: [{ observation_id: source.observation_id, source_content_hash: source.content_sha256 }],
    })
  }
})
