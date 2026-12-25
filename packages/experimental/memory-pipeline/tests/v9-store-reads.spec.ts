/** What the V9 multi-scale store commits, returns, and hides, held to the same cases in SQLite and PostgreSQL. */
import { randomUUID } from 'node:crypto'
import { createEmbeddedMemoryStorage, type V9CommitWindowInput } from '@moonweaveai/orsus-experimental-memory-embedded'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { retireDecidedPassagesInTx } from '../../memory-pg/src/repos/decided-passages.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { DEFAULT_EMBEDDING_SPACE_ID } from '../src/config.ts'
import type { CompleteMemoryStoragePort, V9UnifiedStorageHit } from '../src/ports.ts'
import type { QualifiedNamespace, SourceRef } from '../src/types.ts'
import { createTestPipeline, makePrincipal, semanticTestVector } from './helpers.ts'
import { registerFixtureEmbeddingSpace } from './pg-live-fixture.ts'

const namespace: QualifiedNamespace = 'project:v9-reads'
const elsewhere: QualifiedNamespace = 'project:v9-other'
const space = DEFAULT_EMBEDDING_SPACE_ID
const at = '2026-02-01T00:00:00.000Z'
const now: { readonly start_utc: string; readonly end_utc: string | null } = { start_utc: '2026-03-01T00:00:00.000Z', end_utc: null }
const beforeEverything = { start_utc: '2000-01-01T00:00:00.000Z', end_utc: '2000-01-02T00:00:00.000Z' }
const cutoff = '2999-01-01T00:00:00.000Z'

describe.each(['SQLite', 'PostgreSQL'] as const)('V9 store reads in %s', (backend) => {
  let database: IsolatedTestDatabase | undefined
  beforeAll(async () => {
    if (backend === 'PostgreSQL') database = await createIsolatedTestDatabase('v9_reads', { maxPoolSize: 8 })
  }, 120_000)
  afterAll(async () => { await database?.cleanup() })

  async function fixture() {
    const tenant = `v9_reads_${randomUUID().replaceAll('-', '')}`
    let storage: CompleteMemoryStoragePort
    if (database === undefined) {
      const embedded = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
      onTestFinished(() => { embedded.close() })
      await embedded.registerEmbeddingSpace({
        tenant_id: tenant, embedding_space_id: space, model_id: 'fixture', model_revision: '1', tokenizer_revision: '1',
        dimensions: 1024, pooling: 'last_valid_token', normalize: true, query_template_version: 'memory-query-v1',
        document_template_version: 'none', status: 'active', created_at: at,
      })
      storage = embedded
    } else {
      for (const scopeId of [namespace, elsewhere]) {
        await database.engine.scopes.ensureScope({ tenantId: tenant, scopeSet: [scopeId] }, { scopeId, namespaceKind: 'project' })
        await registerFixtureEmbeddingSpace(database.engine, tenant, scopeId)
      }
      storage = new PgStorageAdapter(database.engine)
    }
    const { pipeline } = createTestPipeline({ storage })
    const principal = makePrincipal(tenant, [namespace, elsewhere])
    /** A retained message and the reference a claim cites it by, with or without its passage. */
    const source = async (content: string, passage = true): Promise<SourceRef> => {
      const receipt = await pipeline.ingest(principal, {
        namespace, idempotency_key: content, source_event_id: content, session_id: 'talk', source_id: 'fixture',
        speaker_id: 'owner', speaker_role: 'user', content, event_time: at,
      })
      const ref = {
        observation_id: receipt.observation_id, start: 0, end: Array.from(content).length,
        source_content_hash: receipt.content_sha256,
      }
      if (!passage) return ref
      const [found] = await storage.getSourcePassages({
        tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: receipt.observation_id }],
        source_time: { kind: 'event', valid_time: { relation: 'any' } }, recorded_time_cutoff: cutoff, limit: 5,
      })
      if (found === undefined) throw new Error('Missing retained passage')
      await storage.upsertPassageEmbeddings({
        tenant_id: tenant, namespace, embedding_space_id: space, model_fingerprint: 'fixture',
        embeddings: [{ passage_id: found.passage_id, vector: semanticTestVector(content) }],
      })
      return { ...ref, passage_id: found.passage_id }
    }
    const epoch = async () => (await storage.getScopeState(tenant, namespace)).deletion_epoch
    const commit = async (actions: V9CommitWindowInput['actions'], episodes: V9CommitWindowInput['episodes'] = []) =>
      storage.commitV9ExtractionAndReconciliation({
        tenant_id: tenant, namespace, expected_scope_epoch: await epoch(), source_observation_ids: [], episodes, actions,
        now_iso: new Date().toISOString(), embedding_space_id: space, model_fingerprint: 'fixture',
      })
    const claim = (fact_id: string, statement: string, source_refs: readonly SourceRef[]) => ({
      fact_id, statement, valid_from: at, valid_to: null, relations: [], source_refs, embedding_vector: semanticTestVector(statement),
    })
    const statements = async () => (await storage.listFacts({ tenant_id: tenant, namespaces: [namespace], activeOnly: true }))
      .map(fact => fact.statement).toSorted()
    return { tenant, principal, pipeline, storage, source, commit, claim, statements, epoch }
  }

  /** One record of every scale about the same blue folder, plus its vectors. */
  async function fourScales() {
    const f = await fixture()
    const ref = await f.source('The folder is blue.')
    await f.commit([{ kind: 'ADD', ...f.claim('fact_blue', 'The folder is blue.', [ref]) }], [{
      episode_id: 'episode_blue', session_id: 'talk', seq_start: 1, seq_end: 1, valid_from: at, valid_to: null,
      narrative_text: 'They said the folder is blue.', support_groups: [[ref]],
      embedding_vector: semanticTestVector('They said the folder is blue.'),
    }])
    await f.storage.upsertV9Synthesis({
      tenant_id: f.tenant, namespace, synthesis_id: 'synthesis_blue', community_key: 'folder', valid_from: at, valid_to: null,
      covered_log_position: 1, summary_text: 'The folder is known to be blue.', support_groups: [[ref]],
      embedding_space_id: space, embedding_vector: semanticTestVector('The folder is known to be blue.'),
      expected_scope_epoch: await f.epoch(), now_iso: at,
    })
    const base = { tenant_id: f.tenant, namespaces: [namespace], recorded_time_cutoff: cutoff, temporal_window: now, limit: 20 }
    const searches = (over: Partial<typeof base> & { readonly exclude_node_ids?: readonly string[] } = {}) => Promise.all([
      f.storage.searchUnifiedDense({ ...base, ...over, query_vector: semanticTestVector('folder blue'), embedding_space_id: space }),
      f.storage.searchUnifiedBm25({ ...base, ...over, query: 'folder blue' }),
      f.storage.searchUnifiedTemporal({ ...base, ...over }),
    ])
    return { ...f, ref, base, searches }
  }

  const scales = (hits: readonly V9UnifiedStorageHit[]) => hits.map(hit => hit.granularity).toSorted()

  it('returns every scale from each search until the caller excludes it', async () => {
    const f = await fourScales()
    const found = await f.searches()
    for (const hits of found) expect(scales(hits)).toEqual(['assertion', 'episode', 'source_unit', 'synthesis'])
    const seen = found[0].map(hit => hit.node_id)
    for (const hits of await f.searches({ exclude_node_ids: seen })) expect(hits).toEqual([])
  })

  it('keeps a claim that arrived twice while one of its sources is left', async () => {
    const f = await fixture()
    const first = await f.source('The folder is blue.')
    await f.commit([{ kind: 'ADD', ...f.claim('fact_blue', 'The folder is blue.', [first]) }])
    const second = await f.source('As I said, the folder is blue.')
    await f.commit([{ kind: 'NOOP', target_fact_id: 'fact_blue', source_refs: [second] }])
    const facts = await f.storage.listFacts({ tenant_id: f.tenant, namespaces: [namespace], activeOnly: true })
    expect(facts.map(fact => fact.source_refs.map(ref => ref.observation_id))).toEqual([[first.observation_id, second.observation_id]])

    const forget = (observation_id: string) => f.pipeline.forget(f.principal, {
      request_id: observation_id, idempotency_key: observation_id, namespace, target_observation_ids: [observation_id], reason: 'test',
    })
    await forget(first.observation_id)
    expect(await f.statements()).toEqual(['The folder is blue.'])
    await forget(second.observation_id)
    expect(await f.statements()).toEqual([])
  })

  /** A fact that was stated, then stated again in a later message. */
  async function statedTwice() {
    const f = await fixture()
    const first = await f.source('The folder is blue.')
    const relations = [{ source: 'Project', relation: 'folder', target: 'blue' }]
    await f.commit([{ kind: 'ADD', ...f.claim('fact_blue', 'The folder is blue.', [first]), relations }])
    const repeat = (ref: SourceRef) => f.commit([{ kind: 'NOOP', target_fact_id: 'fact_blue', source_refs: [ref] }])
    const read = async (recorded_time_cutoff?: string) => (await f.storage.listFacts({
      tenant_id: f.tenant, namespaces: [namespace],
      ...(recorded_time_cutoff === undefined ? { activeOnly: true } : { recorded_time_cutoff }),
    })).map(fact => ({ revision: fact.revision, sources: fact.source_refs.map(ref => ref.observation_id), from: fact.recorded_from }))
    return { ...f, first, repeat, read }
  }

  it('records nothing new when the same source states a claim again', async () => {
    const f = await statedTwice()
    await f.repeat(f.first)
    expect(await f.read()).toMatchObject([{ revision: 1, sources: [f.first.observation_id] }])
  })

  it('returns a restated claim once, and its first revision for a time before the second source', async () => {
    const f = await statedTwice()
    const second = await f.source('As I said, the folder is blue.')
    await f.repeat(second)
    const [current] = await f.read()
    expect(current).toMatchObject({ revision: 2, sources: [f.first.observation_id, second.observation_id] })
    const before = new Date(Date.parse(current?.from ?? '') - 1).toISOString()
    expect(await f.read(before)).toMatchObject([{ revision: 1, sources: [f.first.observation_id] }])

    const assertions = async (recorded_time_cutoff: string) => {
      const base = {
        tenant_id: f.tenant, namespaces: [namespace], recorded_time_cutoff, temporal_window: now,
        granularities: ['assertion'] as const, limit: 20,
      }
      const hits = await Promise.all([
        f.storage.searchUnifiedDense({ ...base, query_vector: semanticTestVector('The folder is blue.'), embedding_space_id: space }),
        f.storage.searchUnifiedBm25({ ...base, query: 'folder blue' }),
        f.storage.searchUnifiedTemporal(base),
      ])
      const incidences = await f.storage.listEligibleIncidencesByEntities({ ...base, entity_norms: ['blue'] })
      return [...hits.map(found => found.map(hit => hit.node_id)), incidences.map(match => match.incidence.fact_version_id)]
    }
    expect(await assertions(cutoff)).toEqual(
      Array.from({ length: 4 }, () => ['F:fact_blue:v2']))
    expect((await assertions(before)).map(found => found.length)).toEqual([1, 1, 1, 1])
  })

  it('keeps the first source of a restated claim when the second one is forgotten', async () => {
    const f = await statedTwice()
    const second = await f.source('As I said, the folder is blue.')
    await f.repeat(second)
    await f.pipeline.forget(f.principal, {
      request_id: 'second', idempotency_key: 'second', namespace,
      target_observation_ids: [second.observation_id], reason: 'test',
    })
    expect(await f.read()).toMatchObject([{ sources: [f.first.observation_id] }])
  })

  it('leaves a disputed pair disputed, and asked about once, when one side is stated again', async () => {
    const f = await fixture()
    await f.commit([{ kind: 'ADD', ...f.claim('fact_green', 'The folder is green.', [await f.source('The folder is green.')]) }])
    await f.commit([{
      kind: 'UPDATE', target_fact_ids: ['fact_green'],
      ...f.claim('fact_blue', 'The folder is blue.', [await f.source('The folder is blue.')]),
    }])
    const asked = async () => (await f.storage.listFacts({
      tenant_id: f.tenant, namespaces: [namespace], activeOnly: true, conflict_candidates: true,
    })).map(fact => [fact.fact_id, fact.epistemic_status, fact.slot_key]).toSorted()
    const before = await asked()
    await f.commit([{ kind: 'NOOP', target_fact_id: 'fact_blue', source_refs: [await f.source('I said blue.')] }])
    expect(before.map(row => row[0])).toEqual(['fact_blue', 'fact_green'])
    expect(await asked()).toEqual(before)
  })

  it('returns nothing for a time before anything was true', async () => {
    const f = await fourScales()
    const ids = (await f.searches())[2].map(hit => hit.node_id)
    for (const hits of await f.searches({ temporal_window: beforeEverything })) expect(hits).toEqual([])
    const later = await f.storage.getV9NodesByIds({ ...f.base, temporal_window: beforeEverything, node_ids: ids })
    expect([...later.keys()]).toEqual([])
  })

  it('hydrates only the record identifiers that name a readable record', async () => {
    const f = await fourScales()
    const ids = (await f.searches())[2].map(hit => hit.node_id)
    const unknown = [
      'L0:missing:v1', 'L1:missing:v1', 'F:missing:v1', 'L3:missing:v1', 'L1:episode_blue:v2', 'not-an-id',
    ]
    const read = await f.storage.getV9NodesByIds({ ...f.base, node_ids: [...ids, ...unknown] })
    expect([...read.keys()].toSorted()).toEqual(ids.toSorted())
    const outside = await f.storage.getV9NodesByIds({ ...f.base, namespaces: [elsewhere], node_ids: ids })
    expect([...outside.keys()]).toEqual([])
  })

  it('presents to a reader only the versions that are live in the asserted scope', async () => {
    const f = await fourScales()
    const live = ['L1:episode_blue:v1', 'L2:fact_blue:v1', 'L3:synthesis_blue:v1']
    const gone = ['L1:missing:v1', 'L2:missing:v1', 'L3:missing:v1']
    const reader = { principal_id: 'reader', actor_type: 'user', namespace } as const
    const finalize = (query_id: string, ids: readonly string[], over: {
      readonly namespaces?: readonly QualifiedNamespace[]
      readonly candidate_namespaces?: Record<string, QualifiedNamespace>
      readonly reader?: typeof reader | { readonly principal_id: string; readonly actor_type: 'user'; readonly namespace: QualifiedNamespace }
    } = {}) => f.storage.finalizeReadLinearization({
      tenant_id: f.tenant, namespaces: [namespace], query_id, context_pack_id: 'pack', reader, retrieved_ids: ids,
      presented_ids: ids, now_iso: new Date().toISOString(), ...over,
    })
    const receipt = await finalize('all', [...live, ...gone])
    expect(receipt.presented_ids).toEqual(live)
    expect(receipt.removed_at_gate_ids).toEqual(gone)
    const misplaced = await finalize('asserted elsewhere', live, {
      namespaces: [namespace, elsewhere], candidate_namespaces: Object.fromEntries(live.map(id => [id, elsewhere])),
    })
    expect(misplaced.presented_ids).toEqual([])
    const unreadable = await finalize('other scope', live, { namespaces: [elsewhere], reader: { ...reader, namespace: elsewhere } })
    expect(unreadable.presented_ids).toEqual([])
  })

  it('verifies retained sources and actions against the time a reader asks about', async () => {
    const f = await fourScales()
    const [observationId] = [f.ref.observation_id]
    const step = async (trajectory_id: string, event_time: string | null) => {
      await f.storage.saveTrajectory({
        trajectory_id, tenant_id: f.tenant, namespace, observation_id: observationId, episode_id: null, session_id: 'talk',
        sequence: 1, environment_id: 'mac', domain: 'files', goal: trajectory_id, action_taken: 'move', state_before: 'here',
        state_after: 'there', outcome: 'succeeded', pitfall_or_constraint: null, preconditions: [], source_refs: [f.ref],
        content_hash: trajectory_id, retention_status: 'active', event_time, recorded_at: at,
      })
    }
    await step('timed', at)
    await step('untimed', null)
    const passage = `L0:${String(f.ref.passage_id)}:v1`
    const known = [passage, 'T:timed:v1', 'T:untimed:v1', 'F:fact_blue:v1']
    const verify = (at_utc: string) => f.storage.verifyLiveCandidates(
      f.tenant, [namespace], [...known, `L0:${String(f.ref.passage_id)}:v2`, 'T:timed:v2', 'E:missing:v1'], { relation: 'at', at_utc }, cutoff)
    expect([...(await verify(now.start_utc)).keys()].toSorted()).toEqual(known.toSorted())
    const early = [...(await verify(beforeEverything.start_utc)).keys()]
    expect(early).not.toContain(passage)
    expect(early).not.toContain('F:fact_blue:v1')
  })

  it('searches mental models with a kind left out', async () => {
    const f = await fixture()
    await expect(f.storage.searchMentalModelsBm25({
      tenant_id: f.tenant, namespaces: [namespace], query: 'folder', recorded_time_cutoff: cutoff, limit: 5,
      exclude_model_kinds: ['topic'], model_kind: 'profile',
    })).resolves.toEqual([])
  })

  it('removes every scale when the whole scope is deleted', async () => {
    const f = await fourScales()
    await f.storage.executeDeletionClosure({
      tenant_id: f.tenant, namespace, request_id: 'forget', observation_ids: [], episode_ids: [], fact_ids: [],
      delete_entire_namespace: true, now_iso: new Date().toISOString(),
    })
    for (const hits of await f.searches()) expect(hits).toEqual([])
  })

  it('accepts a summary for a scope nothing was written to yet', async () => {
    const f = await fixture()
    await expect(f.storage.upsertV9Synthesis({
      tenant_id: f.tenant, namespace, synthesis_id: 'synthesis_first', community_key: 'none', valid_from: at, valid_to: null,
      covered_log_position: 0, summary_text: 'Nothing is known yet.', support_groups: [], expected_scope_epoch: 0, now_iso: at,
    })).resolves.toMatchObject({ revision: 1 })
  })

  it('keeps every statement when an update names claims of one slot and a claim that is gone, so the person can be asked', async () => {
    const f = await fixture()
    await f.commit([{ kind: 'ADD', ...f.claim('first', 'The folder is green.', [await f.source('The folder is green.')]) }])
    await f.commit([{
      kind: 'UPDATE', target_fact_ids: ['first'], ...f.claim('second', 'The folder is red.', [await f.source('The folder is red.')]),
    }])
    await f.commit([{
      kind: 'UPDATE', target_fact_ids: ['first', 'second', 'gone'],
      ...f.claim('third', 'The folder is blue.', [await f.source('The folder is blue.')]),
    }])
    expect(await f.statements()).toEqual(['The folder is blue.', 'The folder is green.', 'The folder is red.'])
    const facts = await f.storage.listFacts({ tenant_id: f.tenant, namespaces: [namespace], activeOnly: true })
    expect(new Set(facts.map(fact => fact.slot_key)).size).toBe(1)
  })

  it('stops recalling a passage as current only when the last claim citing it is withdrawn', async () => {
    const f = await fixture()
    const shared = await f.source('Rex lives in Paris.')
    const uncited = await f.source('The sky is grey.', false)
    await f.commit([
      { kind: 'ADD', ...f.claim('city', 'Rex is in Paris.', [shared]) },
      { kind: 'ADD', ...f.claim('dog', 'Rex is a dog.', [shared]) },
      { kind: 'ADD', ...f.claim('sky', 'The sky is grey.', [uncited]) },
    ])
    const withdraw = (target: string) => f.commit([{
      kind: 'INVALIDATE', target_fact_ids: [target], effective_at: '2026-02-02T00:00:00.000Z', closure_source_refs: [],
    }])
    expect((await withdraw('sky')).passages_superseded).toBe(0)
    expect((await withdraw('city')).passages_superseded).toBe(0)
    expect((await withdraw('dog')).passages_superseded).toBe(1)
    const current = await f.storage.searchUnifiedDense({
      tenant_id: f.tenant, namespaces: [namespace], query_vector: semanticTestVector('Rex lives in Paris.'),
      embedding_space_id: space, recorded_time_cutoff: cutoff, temporal_window: now, granularities: ['source_unit'], limit: 5,
    })
    expect(current.map(hit => hit.text)).not.toContain('Rex lives in Paris.')
  })
})

describe('PostgreSQL source references read back from storage', () => {
  let database: IsolatedTestDatabase
  beforeAll(async () => { database = await createIsolatedTestDatabase('v9_refs') }, 120_000)
  afterAll(async () => { await database.cleanup() })

  it('retires the passage a usable reference names and ignores entries that name none', async () => {
    const tenant = `v9_refs_${randomUUID().replaceAll('-', '')}`
    await registerFixtureEmbeddingSpace(database.engine, tenant, namespace)
    const storage = new PgStorageAdapter(database.engine)
    const { pipeline } = createTestPipeline({ storage })
    const receipt = await pipeline.ingest(makePrincipal(tenant, [namespace]), {
      namespace, idempotency_key: 'declared', source_event_id: 'declared', session_id: 'talk', source_id: 'fixture',
      speaker_id: 'owner', speaker_role: 'user', content: 'The folder is blue.', event_time: at,
    })
    const [passage] = await storage.getSourcePassages({
      tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: receipt.observation_id }],
      source_time: { kind: 'event', valid_time: { relation: 'any' } }, recorded_time_cutoff: cutoff, limit: 5,
    })
    if (passage === undefined) throw new Error('Missing retained passage')
    await storage.upsertPassageEmbeddings({
      tenant_id: tenant, namespace, embedding_space_id: space, model_fingerprint: 'fixture',
      embeddings: [{ passage_id: passage.passage_id, vector: semanticTestVector(passage.text) }],
    })
    const context = { tenantId: tenant, scopeSet: [namespace] }
    const retire = (refs: unknown) => database.engine.conn.withTenantTransaction(context, client =>
      retireDecidedPassagesInTx(client, tenant, namespace, refs, 'fact_lost', new Date().toISOString()))
    const superseded = () => database.engine.conn.withTenantTransaction(context, async (client) => {
      const marks = await client.query<{ superseded_by_fact_id: string | null }>(
        'SELECT superseded_by_fact_id FROM memory.raw_passages WHERE tenant_id = $1', [tenant])
      return marks.rows
    })
    await retire('not a list')
    await retire([null, 'text', { observationId: 1 }])
    expect(await superseded()).toEqual([{ superseded_by_fact_id: null }])
    await retire([{ observationId: receipt.observation_id, passageId: passage.passage_id }])
    expect(await superseded()).toEqual([{ superseded_by_fact_id: 'fact_lost' }])
  })
})

describe('PostgreSQL passages written before newer source fields', () => {
  let database: IsolatedTestDatabase
  beforeAll(async () => { database = await createIsolatedTestDatabase('v9_old') }, 120_000)
  afterAll(async () => { await database.cleanup() })

  it('cites an older passage by its observation and dates it by when it was recorded', async () => {
    const tenant = `v9_old_${randomUUID().replaceAll('-', '')}`
    await registerFixtureEmbeddingSpace(database.engine, tenant, namespace)
    const storage = new PgStorageAdapter(database.engine)
    const { pipeline } = createTestPipeline({ storage })
    const receipt = await pipeline.ingest(makePrincipal(tenant, [namespace]), {
      namespace, idempotency_key: 'old', source_event_id: 'old', session_id: 'talk', source_id: 'fixture',
      speaker_id: 'owner', speaker_role: 'user', content: 'The folder is blue.', event_time: at,
    })
    const [passage] = await storage.getSourcePassages({
      tenant_id: tenant, namespaces: [namespace], sources: [{ namespace, observation_id: receipt.observation_id }],
      source_time: { kind: 'event', valid_time: { relation: 'any' } }, recorded_time_cutoff: cutoff, limit: 5,
    })
    if (passage === undefined) throw new Error('Missing retained passage')
    await storage.upsertPassageEmbeddings({
      tenant_id: tenant, namespace, embedding_space_id: space, model_fingerprint: 'fixture',
      embeddings: [{ passage_id: passage.passage_id, vector: semanticTestVector(passage.text) }],
    })
    await database.engine.conn.withTenantTransaction({ tenantId: tenant, scopeSet: [namespace] }, async (client) => {
      await client.query(
        `UPDATE memory.observations SET canonical_content_sha256 = NULL,
           metadata = metadata - 'original_source_id' - 'evidence_family_id' WHERE tenant_id = $1`, [tenant])
      await client.query('UPDATE memory.raw_passages SET event_time = NULL WHERE tenant_id = $1', [tenant])
    })
    const [hit] = await storage.searchUnifiedDense({
      tenant_id: tenant, namespaces: [namespace], query_vector: semanticTestVector(passage.text), embedding_space_id: space,
      recorded_time_cutoff: cutoff, temporal_window: { start_utc: cutoff, end_utc: null }, granularities: ['source_unit'], limit: 5,
    })
    expect(hit?.valid_from).toBe(hit?.recorded_from)
    expect(hit?.exact_span).toMatchObject({
      source_coordinate_space: 'canonical_v1', original_source_id: receipt.observation_id,
      evidence_family_id: receipt.observation_id,
    })
  })
})
