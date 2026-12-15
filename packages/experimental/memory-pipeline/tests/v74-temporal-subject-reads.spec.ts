/** Exercise authoritative time and subject filters before results are limited and hydrated. */
import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import { expect, it, onTestFinished } from 'vitest'
import { createMigratedTestEngine } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { DEFAULT_PIPELINE_CONFIG } from '../src/config.ts'
import type { ProposedKnowledgeAction, QualifiedNamespace } from '../src/types.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const scope: QualifiedNamespace = 'project:temporal-status'
const isolated: QualifiedNamespace = 'project:temporal-isolated'
const january = '2026-01-01T00:00:00.000Z'
const february = '2026-02-01T00:00:00.000Z'
const march = '2026-03-01T00:00:00.000Z'
const april = '2026-04-01T00:00:00.000Z'

const backends = ['in-memory', 'SQLite', 'PostgreSQL'] as const

it.each(backends)('%s limits authoritative temporal and subject matches', async (backend) => {
  const tenant = 'v74-temporal-' + randomUUID()
  const pg = backend === 'PostgreSQL' ? await createMigratedTestEngine() : undefined
  const sqlite = backend === 'SQLite' ? createEmbeddedMemoryStorage({ dbPath: ':memory:' }) : undefined
  onTestFinished(async () => {
    await pg?.close()
    sqlite?.close()
  })
  const { embedding_space_id: embeddingSpaceId, embedding_dim: dimensions } = DEFAULT_PIPELINE_CONFIG.runtime
  if (pg !== undefined) {
    await pg.search.registerEmbeddingSpace({ tenantId: tenant, scopeSet: [scope, isolated] }, {
      embeddingSpaceId,
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: 'pinned-test-rev-001',
      tokenizerRevision: 'pinned-test-rev-001',
      dimensions,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      normalize: true,
      queryTemplateVersion: 'memory-query-v1',
      documentTemplateVersion: 'none',
      maxInputTokens: 8192,
      outputDtype: 'float32',
      distanceMetric: 'cosine',
      status: 'active',
    })
  }
  const adapter = pg === undefined ? sqlite : new PgStorageAdapter(pg)
  let recorded = january
  const { pipeline, storage } = createTestPipeline({
    ...(adapter === undefined ? {} : { storage: adapter }),
    now: () => new Date(recorded),
  })
  const principal = makePrincipal(tenant, [scope, isolated])
  async function fact(
    subject: string, statement: string, from: string, to: string | null,
    namespace: QualifiedNamespace = scope, event = false,
  ) {
    const observation = await pipeline.ingest(principal, {
      namespace, session_id: 'timeline', source_id: 'journal', source_event_id: statement, idempotency_key: statement,
      speaker_id: 'operator', speaker_role: 'user', event_time: from, content: statement,
    })
    const source = {
      observation_id: observation.observation_id, start: 0, end: Array.from(statement).length,
      source_content_hash: observation.content_sha256,
    }
    const action: ProposedKnowledgeAction = {
      kind: 'new',
      target_fact_id: null,
      proposition: {
        subject_id: subject, predicate: 'status', value: statement, statement,
        polarity: 'positive', modality: 'asserted',
        qualifiers: event ? { occurrence: statement } : {}, category: 'report',
        cardinality: 'multiple', epistemic_kind: 'reported_fact',
      },
      valid_from: from,
      valid_to: to,
      time_precision: 'instant',
      time_basis: 'event_timestamp',
      relation_to_prior: 'independent',
      reason_code: 'new_evidence',
      brief_justification: 'Journal report',
      uncertainty: 'low',
      source_refs: [source],
    }
    const { committed_facts: [row] } = await pipeline.proposeFacts(principal, { namespace, actions: [action] })
    if (row === undefined) throw new Error('Missing seeded fact')
    return { row, observation, source, action }
  }

  const revoked = await fact('Gauge', 'Withdrawn status', january, null)
  const open = await fact('Gauge', 'Ongoing status', january, null)
  await fact('Gauge', 'Closed at start', january, march)
  await fact('Gauge', 'Old occurrence', january, null, scope, true)
  const event = await fact('Event', 'Point at the bound', march, null, scope, true)
  const isolatedState = await fact('Gauge', 'Other namespace status', january, null, isolated)
  await fact('Unrelated', 'Unrelated finite status', january, february)
  for (const [id, seeded] of [['a-revoked-memcell', revoked], ['b-visible-memcell', open]] as const) {
    await storage.commitMemCell({
      memcell_id: id, tenant_id: tenant, namespace: scope, session_id: 'timeline',
      seq_start: seeded.observation.sequence, seq_end: seeded.observation.sequence,
      observation_ids: [seeded.observation.observation_id], source_event_ids: [seeded.row.statement],
      time_start: null, time_end: null, created_at: january, text: seeded.row.statement,
      content_hash: seeded.observation.content_sha256, retention_status: 'active',
      embedding_space_id: embeddingSpaceId,
    })
  }

  recorded = april
  await fact('Gauge', 'Recorded later', february, null)
  const witness = await fact('Witness', 'The isolated status ended March 1', april, null, isolated)
  const isolatedEpoch = (await storage.getScopeState(tenant, isolated)).deletion_epoch
  await storage.commitConsolidation({
    tenant_id: tenant, namespace: isolated, episode_id: null, pipeline_version: 'pipeline.v7.4', now_iso: april,
    expected_scope_epoch: isolatedEpoch, source_observation_ids: [witness.observation.observation_id],
    actions: [{
      action: {
        ...isolatedState.action, kind: 'invalidate', target_fact_id: isolatedState.row.fact_id,
        expected_target_revision: isolatedState.row.revision, valid_from: march,
        reason_code: 'state_change', source_refs: [],
      },
      closure_source_refs: [witness.source],
      slot_key: isolatedState.row.slot_key, proposition_key: isolatedState.row.proposition_key,
      independent_families: [], model_run_id: null,
    }],
  })
  await pipeline.forget(principal, {
    namespace: scope, request_id: 'withdraw-status', idempotency_key: 'withdraw-status',
    reason: 'Remove an earlier journal entry', target_observation_ids: [revoked.observation.observation_id],
  })

  const range = {
    tenant_id: tenant, namespaces: [scope], start_utc: march, end_utc: march, recorded_time_cutoff: march,
  }
  const first = await storage.searchByTimeRange({ ...range, limit: 1 })
  expect(first.facts.map(row => row.fact_id)).toEqual([open.row.fact_id])
  const memcellRange = await storage.searchByTimeRange({ ...range, start_utc: january, end_utc: january, limit: 1 })
  expect(memcellRange.memcells.map(row => row.memcell_id)).toEqual(['b-visible-memcell'])
  expect((await storage.searchByTimeRange({ ...range, limit: 10 })).facts.map(row => row.fact_id))
    .toEqual([open.row.fact_id, event.row.fact_id])
  const current = await storage.searchByTimeRange({ ...range, recorded_time_cutoff: april, limit: 10 })
  expect(current.facts.map(row => row.statement)).toEqual(['Ongoing status', 'Recorded later', 'Point at the bound'])
  expect((await storage.searchByTimeRange({ ...range, tenant_id: tenant + '-other', limit: 10 })).facts).toEqual([])
  const isolatedRange = { ...range, namespaces: [isolated], limit: 1 }
  expect((await storage.searchByTimeRange(isolatedRange)).facts.map(row => row.revision)).toEqual([1])
  expect((await storage.searchByTimeRange({ ...isolatedRange, recorded_time_cutoff: april })).facts).toEqual([])
  const beforeValidEnd = { ...isolatedRange, start_utc: february, end_utc: february, recorded_time_cutoff: april }
  expect((await storage.searchByTimeRange(beforeValidEnd)).facts.map(row => row.revision)).toEqual([2])
  expect((await storage.searchByTimeRange({ ...beforeValidEnd, activeOnly: true })).facts).toEqual([])

  const subject = {
    tenant_id: tenant, namespaces: [scope], subject_ids: [' Gauge '], read_at_utc: march, limit: 1,
  }
  const normalized = await storage.listActiveFactsBySubject({ ...subject, read_at_utc: april })
  expect(normalized.map(row => row.statement)).toEqual(['Recorded later'])
  expect(await storage.listActiveFactsBySubject({ ...subject, match_exact: true })).toEqual([])
  const exact = await storage.listActiveFactsBySubject({
    ...subject, subject_ids: ['Gauge'], match_exact: true, read_at_utc: april,
  })
  expect(exact.map(row => row.statement)).toEqual(['Recorded later'])
  expect(await storage.listActiveFactsBySubject({ ...subject, tenant_id: tenant + '-other' })).toEqual([])

  const accented = await fact('ÉMILIE', 'Accented subject', april, null)
  const accentedSubject = { ...subject, subject_ids: [' émilie '], read_at_utc: april }
  const snapshotSubject = { ...accentedSubject, snapshot: { valid_at_utc: april, recorded_at_utc: april } }
  for (const query of [accentedSubject, snapshotSubject]) {
    const normalizedAccented = await storage.listActiveFactsBySubject(query)
    expect(normalizedAccented.map(row => row.fact_id)).toEqual([accented.row.fact_id])
    const otherCase = await storage.listActiveFactsBySubject({ ...query, subject_ids: ['émilie'], match_exact: true })
    expect(otherCase).toEqual([])
    const exactAccented = await storage.listActiveFactsBySubject({ ...query, subject_ids: ['ÉMILIE'], match_exact: true })
    expect(exactAccented.map(row => row.fact_id)).toEqual([accented.row.fact_id])
  }
})
