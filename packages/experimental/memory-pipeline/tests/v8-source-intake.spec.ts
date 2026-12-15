/** Source evidence is searchable at accepted receipt time before the Retain projection. */

import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import type { CompleteMemoryStoragePort, SourcePassageLookupInput } from '../src/ports.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const namespace = 'project:source-intake' as const
const other = 'project:other-source-intake'
const occurred = '2026-02-01T00:00:00.000Z'
const cutoff = '2026-02-02T00:00:00.000Z'
const received = '2026-02-03T00:00:00.000Z'

it.each(['SQLite', 'PostgreSQL'] as const)('indexes accepted source spans independently of Retain on %s', async (backend) => {
  const embedded = backend === 'SQLite' ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : undefined
  const postgres = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  const adapter = postgres === undefined ? embedded : new PgStorageAdapter(postgres)
  if (adapter === undefined) throw new Error('Missing fixture store')
  const storage: CompleteMemoryStoragePort = adapter
  onTestFinished(async () => {
    embedded?.close()
    await postgres?.close()
  })

  const tenant = 'source-intake-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace, other])
  function make(spanWidth: number) {
    return createTestPipeline({
      storage,
      config: { retain: { source_span_max_codepoints: spanWidth } },
      now: () => new Date(received),
      modelOptions: { customJsonHandler() { throw new Error('No writer should be used at source acceptance') } },
    }).pipeline
  }
  const pipeline = make(12)
  const text = 'alpha 🥝 beta '.repeat(12) + 'calibrate'
  const request = {
    namespace, session_id: 'intake', source_id: 'transcript', source_event_id: 'line1',
    idempotency_key: 'line1', speaker_id: 'Rowan', speaker_role: 'user' as const, event_time: occurred,
    content: text, metadata: { recorded_at: occurred },
  } as const
  const accepted = await pipeline.ingest(principal, request)
  expect(accepted).toMatchObject({ source_materialization: 'searchable_text', accepted_at: received, sequence: 1 })
  const lookup: SourcePassageLookupInput = {
    tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: accepted.observation_id }],
    source_time: { kind: 'event', valid_time: { relation: 'at', at_utc: cutoff } },
    recorded_time_cutoff: received, limit: 100,
  }
  const passages = await storage.getSourcePassages(lookup)
  expect(passages.length).toBeGreaterThan(1)
  expect(passages.map(p => p.text).join('')).toBe(text)
  const points = Array.from(text)
  for (const passage of passages) {
    expect(passage).toMatchObject({ speaker_id: 'Rowan', speaker_role: 'user', sequence: 1, recorded_at: received })
    expect(passage.end_code_point - passage.start_code_point).toBeLessThanOrEqual(12)
    expect(passage.text).toBe(points.slice(passage.start_code_point, passage.end_code_point).join(''))
    expect(passage.text).toBe(text.slice(passage.char_start, passage.char_end))
  }
  const query = {
    tenant_id: tenant, namespaces: [namespace], source_atoms_only: true as const, limit: 2,
    valid_time: { relation: 'at' as const, at_utc: cutoff }, recorded_time_cutoff: received,
  } as const
  const tail = await storage.searchPassagesBm25({ ...query, query: 'calibrate' })
  expect(tail).toHaveLength(1)
  expect(tail[0]?.passage.text.trim()).toBe('calibrate')
  const authorized = await storage.verifyLiveCandidates(
    tenant, [namespace], tail.map(hit => hit.memory_version_id), query.valid_time, received,
  )
  expect([...authorized.values()]).toMatchObject([{
    object_kind: 'raw_passage', epistemic_kind: 'source_record', epistemic_status: 'unassessed',
  }])
  expect(await storage.searchPassagesBm25({ ...query, query: 'Rowan' })).toHaveLength(2)
  expect(await storage.searchPassagesBm25({ ...query, recorded_time_cutoff: cutoff, query: 'calibrate' })).toEqual([])
  expect(await storage.getSourcePassages({ ...lookup, recorded_time_cutoff: cutoff })).toEqual([])
  expect(await storage.getSourcePassages({ ...lookup, namespaces: [other] })).toEqual([])

  const proof = { namespace, observation_id: accepted.observation_id, start: points.length - 9, end: points.length } as const
  const earlyEvent = { kind: 'event' as const, valid_time: { relation: 'at' as const, at_utc: '2026-01-01T00:00:00.000Z' } }
  expect(await storage.getSourcePassages({ ...lookup, sources: [proof], source_time: earlyEvent })).toEqual([])
  expect(await storage.getSourcePassages({
    ...lookup, sources: [proof], source_time: { kind: 'verified_fact_proof' }, limit: 1,
  })).toMatchObject([{ passage_id: tail[0]?.passage_id }])
  expect(await storage.getSourcePassages({ ...lookup, source_time: { kind: 'verified_fact_proof' } })).toEqual([])

  const repeated = await make(40).ingest(principal, request)
  expect(repeated).toMatchObject({ dedup_hit: true, source_materialization: 'searchable_text' })
  expect(await storage.getSourcePassages(lookup)).toEqual(passages)
  const attachment = await pipeline.ingest(principal, {
    ...request, source_event_id: 'attachment', idempotency_key: 'attachment', content: null, object_uri: 'memory-object:document',
  })
  expect(attachment.source_materialization).toBe('locator_only')
  expect(await storage.getSourcePassages({
    ...lookup, sources: [{ namespace, observation_id: attachment.observation_id }],
  })).toEqual([])

  const [original] = await storage.getObservationsByIds(tenant, [accepted.observation_id], [namespace])
  if (original === undefined) throw new Error('Expected the same accepted observation')
  const declared = await storage.commitObservation({
    observation: {
      ...original, observation_id: 'declared', source_id: 'orsus-bridge', source_event_id: 'declaration',
      idempotency_key: 'declaration', dedup_key: 'declaration', session_id: 'declaration',
      original_source_id: 'orsus-bridge:declaration', evidence_family_id: 'orsus-bridge:declaration',
      speaker_id: 'system', speaker_role: 'system', source_kind: 'imported_record',
      metadata: { orsus_write_origin: 'declared_write' },
    },
    enqueue_segmentation_job: false, source_span_max_codepoints: 12,
  })
  expect(declared.source_materialization).toBe('searchable_text')
  const declarationScope = { ...lookup, sources: [{ namespace, observation_id: declared.observation.observation_id }] }
  const declaredAtoms = await storage.getSourcePassages(declarationScope)
  expect(declaredAtoms[0]).toMatchObject({
    speaker_id: 'system', speaker_role: 'system', source_kind: 'imported_record', epistemic_role: 'system_declared',
  })
  for (const sourceId of ['orsus-bridge', 'orsus-extraction-receipt', 'orsus-review-queue']) {
    const receipt = await storage.commitObservation({
      observation: {
        ...original, observation_id: 'receipt-' + sourceId, source_id: sourceId, source_event_id: 'receipt',
        idempotency_key: sourceId, dedup_key: sourceId, session_id: sourceId,
        original_source_id: sourceId + ':receipt', evidence_family_id: sourceId + ':receipt', metadata: {},
      },
      enqueue_segmentation_job: false, source_span_max_codepoints: 12,
    })
    expect(receipt.source_materialization).toBeUndefined()
    expect(await storage.getSourcePassages({
      ...lookup, sources: [{ namespace, observation_id: receipt.observation.observation_id }],
    })).toEqual([])
    expect(await storage.searchPassagesBm25({ ...query, session_id: sourceId, query: 'calibrate' })).toEqual([])
    const candidate = await storage.verifyLiveCandidates(
      tenant, [namespace], [`O:${receipt.observation.observation_id}:v1`], query.valid_time, received,
    )
    expect(candidate.size).toBe(0)
    expect(await storage.getObservationsByIds(tenant, [receipt.observation.observation_id], [namespace])).toHaveLength(1)
  }
  const beforeWithdrawal = await storage.getScopeState(tenant, namespace)
  await pipeline.forget(principal, {
    namespace, request_id: 'withdraw-line', idempotency_key: 'withdraw-line',
    target_observation_ids: [accepted.observation_id], reason: 'Withdraw the original source',
  })
  expect(await storage.getSourcePassages(lookup)).toEqual([])
  expect(await storage.searchPassagesBm25({ ...query, session_id: 'intake', query: 'calibrate' })).toEqual([])
  const afterWithdrawal = await storage.getScopeState(tenant, namespace)
  await expect(storage.commitObservation({
    observation: original, enqueue_segmentation_job: false, source_span_max_codepoints: 12,
    expected_scope_epoch: beforeWithdrawal.deletion_epoch, native_source_recorded_at: received,
  })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  await expect(storage.commitObservation({
    observation: original, enqueue_segmentation_job: false, source_span_max_codepoints: 12,
    expected_scope_epoch: afterWithdrawal.deletion_epoch, native_source_recorded_at: received,
  })).rejects.toMatchObject({ code: 'SOURCE_REVOKED' })

})


it.each(['SQLite', 'PostgreSQL'] as const)('ranks canonical words after source visibility checks on %s', async (backend) => {
  const pg = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  const sqlite = pg === undefined ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : undefined
  const storage = pg === undefined ? sqlite : new PgStorageAdapter(pg)
  if (storage === undefined) throw new Error('Missing fixture store')
  onTestFinished(async () => {
    sqlite?.close()
    await pg?.close()
  })
  const tenant = 'source-lexical-' + randomUUID()
  const principal = makePrincipal(tenant, [namespace, other])
  let clock = new Date(cutoff)
  const { pipeline } = createTestPipeline({ storage, now: () => clock })
  const ingest = (event: string, scope: typeof namespace | typeof other, sessionId: string, time: string, content: string) =>
    pipeline.ingest(principal, {
      namespace: scope, session_id: sessionId, source_id: 'transcript', source_event_id: event, idempotency_key: event,
      speaker_id: 'Rowan', speaker_role: 'user', event_time: time, content,
    })
  const normal = 'calibrate 校准 A-120 report from the astronomy station'
  const stronger = 'calibrate 校准 A-120 '.repeat(4).trim()
  const visible = await ingest('visible', namespace, 'main', occurred, normal)
  await ingest('future-event', namespace, 'main', received, stronger)
  await ingest('other-session', namespace, 'other', occurred, stronger)
  await ingest('other-scope', other, 'main', occurred, stronger)
  const withdrawn = await ingest('withdrawn', namespace, 'main', occurred, stronger)
  clock = new Date(received)
  await ingest('late-receipt', namespace, 'main', occurred, stronger)
  await pipeline.forget(principal, {
    namespace, request_id: 'source-lexical-withdrawal', idempotency_key: 'source-lexical-withdrawal',
    reason: 'Withdraw the original source', target_observation_ids: [withdrawn.observation_id],
  })
  const query = {
    tenant_id: tenant, namespaces: [namespace], session_id: 'main', source_atoms_only: true, limit: 1,
    valid_time: { relation: 'between', from_utc: occurred, to_utc: cutoff }, recorded_time_cutoff: cutoff,
  } as const
  for (const word of ['calibrate', '校准']) {
    const hits = await storage.searchPassagesBm25({ ...query, query: word })
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      observation_id: visible.observation_id,
      passage: { text: normal, start_code_point: 0, end_code_point: Array.from(normal).length },
    })
  }
  if (pg !== undefined) {
    await pg.conn.withTenantTransaction({ tenantId: tenant, scopeSet: [namespace] }, async (client) => {
      const { rows } = await client.query<{ passage_id: string; bm25_score: number }>(
        'SELECT * FROM memory.search_source_passages_bm25($1, $2, $3, $4, $5, 1, $6, $5)',
        ['', 'A-120', [namespace, other], 'main', cutoff, occurred],
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]?.passage_id).toContain(visible.observation_id)
      expect(rows[0]?.bm25_score).toBeGreaterThan(0)
    })
  }
})
