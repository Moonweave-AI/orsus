/** A single-valued claim competes by subject and predicate, whatever source, trust or label wrote it, in both stores. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@moonweaveai/cordis'
import { ExtractionId, FactId, ResidentId, type MemoryScope, type MemoryWrite, type Trust } from '@moonweaveai/orsus-experimental-memory'
import { createEmbeddedMemoryStorage, migrateLegacyMemorySqlite } from '@moonweaveai/orsus-experimental-memory-embedded'
import { SessionId } from '@moonweaveai/orsus-session'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../../memory-pg/tests/helpers/pg-test-env.ts'
import { PgStorageAdapter } from '../src/adapters/pg-storage.ts'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import type { CompleteMemoryStoragePort } from '../src/ports.ts'
import type { V9CommitWindowInput } from '@moonweaveai/orsus-experimental-memory-embedded'
import type { FactVersionRecord, ProposedKnowledgeAction, QualifiedNamespace, SourceRef } from '../src/types.ts'
import { computePropositionKey, computeSlotKey, sha256Hex } from '../src/utils.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'
import { registerFixtureEmbeddingSpace } from './pg-live-fixture.ts'

const owner = ResidentId('operator')
const space = { layer: 'space', id: 'work' } as const satisfies MemoryScope
const namespace: QualifiedNamespace = 'team:work'
const agentNamespace: QualifiedNamespace = 'agent_private:operator'
const then = new Date('2026-01-03T00:00:00Z')

describe.each(['SQLite', 'PostgreSQL'] as const)('single-valued claims in %s', (backend) => {
  let database: IsolatedTestDatabase | undefined
  beforeAll(async () => {
    if (backend === 'PostgreSQL') database = await createIsolatedTestDatabase('claim_slot', { maxPoolSize: 8 })
  }, 120_000)
  afterAll(async () => { await database?.cleanup() })

  async function fixture() {
    const tenant = `claims_${randomUUID().replaceAll('-', '')}`
    let adapter: CompleteMemoryStoragePort
    if (database === undefined) {
      const embedded = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
      onTestFinished(() => { embedded.close() })
      adapter = embedded
    } else {
      await registerFixtureEmbeddingSpace(database.engine, tenant, namespace)
      await registerFixtureEmbeddingSpace(database.engine, tenant, agentNamespace)
      adapter = new PgStorageAdapter(database.engine)
    }
    const { pipeline, storage } = createTestPipeline({ storage: adapter })
    const ctx = new Context()
    const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline, tenantId: tenant })
    onTestFinished(() => fiber.dispose())
    await fiber
    const engine = ctx.memoryEngine
    if (engine === undefined) throw new Error('Missing product engine')
    let seq = 0
    const claim = (statement: string, trust: Trust = 'internal', extra: Partial<MemoryWrite> = {}): Promise<FactId> => {
      seq += 1
      return ctx.memory.remember({
        resident: owner, scope: space, statement, entities: ['Project'], entity: 'Project', predicate: 'folder',
        validFrom: then, source: { session: SessionId(`chat-${String(seq)}`), seq }, trust,
        metadata: { refLabel: `Chat ${String(seq)}` }, ...extra,
      })
    }
    const rows = async (): Promise<FactVersionRecord[]> => (await storage.listFacts({
      tenant_id: tenant, namespaces: [namespace], activeOnly: true,
    })).toSorted((a, b) => a.statement.localeCompare(b.statement))
    const row = async (id: FactId): Promise<FactVersionRecord> => {
      const found = (await rows()).find(fact => fact.fact_id === id)
      if (found === undefined) throw new Error(`Missing current fact ${id}`)
      return found
    }
    const conflicts = () => engine.listConflicts(owner, [space])
    const principal = makePrincipal(tenant, [namespace, agentNamespace])
    const source = async (content: string): Promise<SourceRef> => {
      const receipt = await pipeline.ingest(principal, {
        namespace, idempotency_key: content, source_event_id: content, session_id: 'earlier', source_id: 'fixture',
        speaker_id: 'owner', speaker_role: 'user', content, event_time: then.toISOString(),
      })
      const { observation_id, content_sha256: source_content_hash } = receipt
      return { observation_id, start: 0, end: Array.from(content).length, source_content_hash }
    }
    const action = async (statement: string, qualifiers: Record<string, unknown>): Promise<ProposedKnowledgeAction> => ({
      kind: 'new', target_fact_id: null, relation_to_prior: 'independent', source_refs: [await source(statement)],
      valid_from: then.toISOString(), valid_to: null, time_precision: 'instant', time_basis: 'event_timestamp',
      reason_code: 'new_evidence', brief_justification: 'fixture', uncertainty: 'low', on_conflict: 'record_disputed',
      proposition: {
        subject_id: 'Project', predicate: 'folder', value: statement, statement, polarity: 'positive', modality: 'fact',
        qualifiers, category: 'space', cardinality: 'single', epistemic_kind: 'reported_fact',
      },
    })
    /** A fact as earlier releases wrote it: the write source is part of the slot key. */
    const earlier = async (statement: string, extra: Record<string, unknown> = {}): Promise<FactId> => {
      const committed = await pipeline.proposeFacts(principal, {
        namespace,
        actions: [await action(statement, {
          trust: 'internal', source_session: `old-${statement}`, source_seq: 1, entities: ['Project'], memory_kind: 'fact', ...extra,
        })],
      })
      const [fact] = committed.committed_facts
      if (fact === undefined) throw new Error('Missing earlier fact')
      return FactId(fact.fact_id)
    }
    return { tenant, ctx, memory: ctx.memory, engine, pipeline, storage, principal, claim, rows, row, conflicts, earlier, source, action }
  }

  it.each([
    ['verified', 'internal'], ['internal', 'verified'], ['verified', 'untrusted'], ['internal', 'internal'],
  ] as const)('keeps a %s value and records a different %s one as disputed beside it', async (first, second) => {
    const { claim, row, rows, conflicts } = await fixture()
    const current = await claim('Green folder', first)
    const candidate = await claim('Blue folder', second, { entity: 'PROJECT', tags: ['other'], clientId: 'another-client' })
    const [kept, competing] = [await row(current), await row(candidate)]
    expect(kept).toMatchObject({ epistemic_status: 'supported', statement: 'Green folder', revision: 1 })
    expect(competing).toMatchObject({ epistemic_status: 'disputed', slot_key: kept.slot_key })
    expect(kept.qualifiers).toMatchObject({ trust: first, source_session: 'chat-1', metadata: { refLabel: 'Chat 1' } })
    expect(competing.qualifiers).toMatchObject({ trust: second, source_session: 'chat-2', tags: ['other'], client_id: 'another-client' })
    expect(await rows()).toHaveLength(2)
    expect(await conflicts()).toMatchObject([{
      targetFactId: candidate, existingFactId: current, existingStatement: 'Green folder', candidateStatement: 'Blue folder',
    }])
  })

  const decide = (f: Awaited<ReturnType<typeof fixture>>, targetFactId: FactId, resolution: 'keep_fact' | 'keep_both') =>
    f.engine.resolveConflict(owner, { targetFactId, resolution, scope: space })

  it('recalls both statements of an open conflict as undecided, and neither after the losing one', async () => {
    const f = await fixture()
    const first = await f.claim('Green folder')
    await f.claim('Blue folder')
    const open = await f.memory.compile({ resident: owner, scope: space, text: 'Project folder', limit: 10 }, { tokenBudget: 2000 })
    expect(open.renderedContext).toContain('Open memory conflicts')
    expect(open.renderedContext).toContain('Green folder')
    expect(open.renderedContext).toContain('Blue folder')
    expect(open.contradictions).toEqual([])
    const [item] = await f.conflicts()
    expect(item).toMatchObject({ existingStatement: 'Green folder', existingCitations: [expect.anything()] })
    await decide(f, first, 'keep_fact')
    const decided = await f.memory.compile({ resident: owner, scope: space, text: 'Project folder', limit: 10 }, { tokenBudget: 2000 })
    expect(decided.renderedContext).not.toContain('Blue folder')
    expect(decided.renderedContext).not.toContain('Open memory conflicts')
  })

  it('counts the conflict warning toward the recall budget', async () => {
    const f = await fixture()
    await f.claim('Green folder')
    await f.claim('Blue folder')
    for (const tokenBudget of [2000, 260, 60]) {
      const bundle = await f.memory.compile({ resident: owner, scope: space, text: 'Project folder', limit: 10 }, { tokenBudget })
      expect(bundle.tokens).toBeLessThanOrEqual(tokenBudget)
      const found = await f.engine.searchWithEvidenceGaps(owner, { query: 'Project folder', scopes: [space], tokenBudget })
      expect(found.tokenBudgetUsed).toBeLessThanOrEqual(tokenBudget)
      // A warning that does not fit leaves neither disputed statement behind.
      if (tokenBudget === 60) expect(`${bundle.renderedContext ?? ''}${found.renderedContext}`).not.toContain('folder')
      else expect(bundle.renderedContext).toContain('Open memory conflicts')
    }
  })

  it('packs memory again into what the warning leaves when both do not fit', async () => {
    const f = await fixture()
    await f.claim('Green folder')
    await f.claim('Blue folder')
    await f.claim('Project likes tabs', 'internal', { predicate: 'style', kind: 'preference' })
    const query = { resident: owner, scope: space, text: 'Project folder', limit: 10 }
    const compile = (tokenBudget: number) => f.memory.compile(query, { tokenBudget })
    const whole = await compile(2000)
    const built = vi.spyOn(f.pipeline, 'buildContext')
    const squeezed = await compile(whole.tokens - 1)
    expect(built.mock.calls.length).toBeGreaterThan(1)
    // The second pass gets the room the warning leaves: less than the whole budget, and not nothing.
    const again = built.mock.calls[1]?.[1].budget
    if (again === undefined || !('memory_tokens' in again)) throw new Error('the second pass names no memory budget')
    expect(again.memory_tokens).toBeGreaterThan(0)
    expect(again.memory_tokens).toBeLessThan(whole.tokens - 1)
    expect(squeezed.tokens).toBeLessThanOrEqual(whole.tokens - 1)
  })

  it('leaves out evidence whose source excerpt the packed context does not report', async () => {
    const f = await fixture()
    const content = 'The project folder is green.'
    await f.source(content)
    const excerpts = async () => (await f.engine.searchWithEvidenceGaps?.(owner, { query: 'project folder', scopes: [space] }))
      ?.candidates.filter(candidate => candidate.text.includes(content))
    expect(await excerpts()).not.toEqual([])
    const build = f.pipeline.buildContext.bind(f.pipeline)
    vi.spyOn(f.pipeline, 'buildContext').mockImplementation(async (...args) => ({ ...await build(...args), presented_source_spans: [] }))
    expect(await excerpts()).toEqual([])
  })

  it('keeps only the warning when the packed memory does not shrink into the room it leaves', async () => {
    const f = await fixture()
    await f.claim('Green folder')
    await f.claim('Blue folder')
    await f.claim('Project likes tabs', 'internal', { predicate: 'style', kind: 'preference' })
    const query = { resident: owner, scope: space, text: 'Project folder', limit: 10 }
    const compile = (tokenBudget: number) => f.memory.compile(query, { tokenBudget })
    const build = f.pipeline.buildContext.bind(f.pipeline)
    const whole = await compile(2000)
    // Stands for content the packer must include however little room it is given.
    vi.spyOn(f.pipeline, 'buildContext').mockImplementation((principal, request) =>
      build(principal, { ...request, budget: { memory_tokens: 2000 } }))
    const bundle = await compile(whole.tokens - 1)
    expect(bundle.tokens).toBeLessThanOrEqual(whole.tokens - 1)
    expect(bundle.renderedContext).toContain('Open memory conflicts')
    expect(bundle.renderedContext).not.toContain('Project likes tabs')
  })

  it('leaves out a summary that draws on a disputed statement', async () => {
    const f = await fixture()
    const first = await f.claim('Green folder')
    const summary = 'The project keeps its work in the green folder.'
    const [source] = (await f.row(first)).source_refs
    if (source === undefined) throw new Error('Missing source')
    const now = new Date().toISOString()
    await f.storage.upsertV9Synthesis({
      tenant_id: f.tenant, namespace, synthesis_id: `synthesis_${f.tenant}`, community_key: 'folder', valid_from: now, valid_to: null,
      covered_log_position: 1, summary_text: summary, support_groups: [[source]],
      expected_scope_epoch: (await f.storage.getScopeState(f.tenant, namespace)).deletion_epoch, now_iso: now,
    })
    const recall = async () => (await f.pipeline.search(f.principal, { namespace, query: 'project green folder' }))
      .candidates.map(candidate => candidate.text)
    expect((await recall()).join('\n')).toContain(summary)
    await f.claim('Blue folder')
    expect((await recall()).join('\n')).not.toContain(summary)
  })

  it('does not ask again when the claim a person decided against returns, and asks about a different one', async () => {
    const f = await fixture()
    const first = await f.claim('Green folder')
    const second = await f.claim('Blue folder', 'verified')
    await decide(f, first, 'keep_fact')
    expect((await f.rows()).map(row => row.statement)).toEqual(['Green folder'])
    const history = await f.memory.getFactHistory(owner, second, [space])
    expect(history.versions.at(-1)?.invalidAt).toBeDefined()
    expect(await f.claim('Blue folder')).toBe(second)
    expect(await f.conflicts()).toEqual([])
    await f.claim('Red folder')
    expect(await f.conflicts()).toMatchObject([{ existingStatement: 'Green folder', candidateStatement: 'Red folder' }])
  })

  it('says that nothing was stored for a claim a person decided against, and asks again when a person writes it', async () => {
    const f = await fixture()
    const first = await f.claim('Green folder')
    const second = await f.claim('Blue folder')
    await decide(f, first, 'keep_fact')
    const again = {
      resident: owner, scope: space, statement: 'Blue folder', entities: ['Project'], entity: 'Project', predicate: 'folder',
      validFrom: then, source: { session: SessionId('chat-9'), seq: 9 },
    }
    expect(await f.engine.retainFact?.({ ...again, trust: 'internal' })).toMatchObject({
      factId: second, operation: 'NOOP', keptInstead: 'Green folder',
    })
    expect(await f.memory.recordFact({ ...again, trust: 'internal' })).toMatchObject({
      factId: second, operation: 'NOOP', reason: 'A person decided against this claim and kept: Green folder',
    })
    expect(await f.conflicts()).toEqual([])
    expect(await f.memory.recordFact({ ...again, trust: 'verified' })).toMatchObject({ operation: 'ADD' })
    expect(await f.conflicts()).toMatchObject([{ existingStatement: 'Green folder', candidateStatement: 'Blue folder' }])
  })

  it('opens the conflict again when the person restores the statement they decided against', async () => {
    const f = await fixture()
    const first = await f.claim('Green folder')
    const second = await f.claim('Blue folder')
    await decide(f, second, 'keep_fact')
    expect((await f.rows()).map(row => row.statement)).toEqual(['Blue folder'])
    const restored = await f.memory.restoreFact(owner, first, new Date(), [space])
    expect(await f.row(restored)).toMatchObject({ epistemic_status: 'disputed', statement: 'Green folder' })
    expect(await f.conflicts()).toMatchObject([{ existingStatement: 'Blue folder', candidateStatement: 'Green folder' }])
  })

  it('keeps both statements when they hold at different times, and asks about a third', async () => {
    const f = await fixture()
    await f.claim('Green folder')
    const second = await f.claim('Blue folder')
    await decide(f, second, 'keep_both')
    expect(await f.conflicts()).toEqual([])
    expect((await f.rows()).map(row => [row.statement, row.epistemic_status, row.cardinality])).toEqual([
      ['Blue folder', 'supported', 'multiple'], ['Green folder', 'supported', 'multiple'],
    ])
    await f.claim('Green folder')
    expect(await f.conflicts()).toEqual([])
    await f.claim('Red folder')
    const asked = await f.conflicts()
    expect(asked).toMatchObject([{ candidateStatement: 'Red folder' }])
    const [next] = asked
    if (next === undefined) throw new Error('Expected a conflict about the third claim')
    await expect(decide(f, FactId(next.targetFactId), 'keep_both')).resolves.toMatchObject({ ok: true })
    expect(await f.conflicts()).toEqual([])
  })

  it('refuses to keep both without an open conflict', async () => {
    const f = await fixture()
    const only = await f.claim('Green folder')
    await expect(decide(f, only, 'keep_both')).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  })

  /** A source message with its retained passage, cited the way consolidation cites it. */
  async function passageSource(f: Awaited<ReturnType<typeof fixture>>, content: string): Promise<SourceRef> {
    const ref = await f.source(content)
    const [passage] = await f.storage.getSourcePassages({
      tenant_id: f.tenant, namespaces: [namespace], sources: [{ namespace, observation_id: ref.observation_id }],
      source_time: { kind: 'event', valid_time: { relation: 'any' } }, recorded_time_cutoff: new Date().toISOString(), limit: 5,
    })
    if (passage === undefined) throw new Error('Missing retained passage')
    return { ...ref, passage_id: passage.passage_id }
  }

  /** Whether the retained passage with this text is still recalled as current. */
  async function recallsSource(f: Awaited<ReturnType<typeof fixture>>, text: string): Promise<boolean> {
    const hits = await f.storage.searchUnifiedBm25({
      tenant_id: f.tenant, namespaces: [namespace], query: text, recorded_time_cutoff: '2999-01-01T00:00:00.000Z',
      temporal_window: { start_utc: new Date(Date.now() + 60_000).toISOString(), end_utc: null },
      granularities: ['source_unit'], limit: 20,
    })
    return hits.some(hit => hit.text === text)
  }

  const cited = async (
    f: Awaited<ReturnType<typeof fixture>>, predicate: string, value: string, ref: SourceRef,
  ): Promise<FactId> => {
    const draft = await f.action(`${predicate} ${value}`, {})
    const committed = await f.pipeline.proposeFacts(f.principal, {
      namespace,
      actions: [{ ...draft, source_refs: [ref], proposition: { ...draft.proposition, predicate, value } }],
    })
    const [fact] = committed.committed_facts
    if (fact === undefined) throw new Error('Missing cited fact')
    return FactId(fact.fact_id)
  }

  it('keeps a passage that another current fact cites when the claim it shares it with is decided against', async () => {
    const f = await fixture()
    const shared = await passageSource(f, 'I live in Paris and my dog is Rex.')
    const paris = await cited(f, 'city', 'Paris', shared)
    await cited(f, 'dog', 'Rex', shared)
    const lyon = await cited(f, 'city', 'Lyon', await passageSource(f, 'I live in Lyon.'))
    expect((await f.row(paris)).slot_key).toBe((await f.row(lyon)).slot_key)
    await decide(f, lyon, 'keep_fact')
    expect((await f.rows()).map(row => row.value).toSorted()).toEqual(['Lyon', 'Rex'])
    expect(await recallsSource(f, 'I live in Paris and my dog is Rex.')).toBe(true)
    expect(await recallsSource(f, 'I live in Lyon.')).toBe(true)
  })

  it('keeps the passage that states both the old and the chosen value', async () => {
    const f = await fixture()
    const shared = await passageSource(f, 'We moved from Paris to Lyon.')
    await cited(f, 'city', 'Paris', shared)
    const lyon = await cited(f, 'city', 'Lyon', shared)
    await decide(f, lyon, 'keep_fact')
    expect(await recallsSource(f, 'We moved from Paris to Lyon.')).toBe(true)
  })

  it('brings back the source passages of a restored fact', async () => {
    const f = await fixture()
    const paris = await cited(f, 'city', 'Paris', await passageSource(f, 'I live in Paris.'))
    const lyon = await cited(f, 'city', 'Lyon', await passageSource(f, 'I live in Lyon.'))
    await decide(f, lyon, 'keep_fact')
    expect(await recallsSource(f, 'I live in Paris.')).toBe(false)
    await f.memory.restoreFact(owner, paris, new Date(), [space])
    expect(await recallsSource(f, 'I live in Paris.')).toBe(true)
  })

  it('brings back the statement passage of a restored declared write', async () => {
    const f = await fixture()
    const green = await f.claim('Green folder')
    const blue = await f.claim('Blue folder')
    await decide(f, blue, 'keep_fact')
    expect(await recallsSource(f, 'Green folder')).toBe(false)
    await f.memory.restoreFact(owner, green, new Date(), [space])
    expect(await recallsSource(f, 'Green folder')).toBe(true)
  })

  /** Save that the person said the folder is red now, replacing the given facts. */
  async function statedRed(
    f: Awaited<ReturnType<typeof fixture>>, targets: readonly FactId[], replaces = true,
    cite: (content: string) => Promise<SourceRef> = content => passageSource(f, content),
  ): Promise<FactId> {
    const source = await cite('Red folder now')
    const state = await f.storage.getScopeState(f.tenant, namespace)
    await f.storage.commitV9ExtractionAndReconciliation({
      tenant_id: f.tenant, namespace, expected_scope_epoch: state.deletion_epoch, source_observation_ids: [], episodes: [],
      now_iso: new Date().toISOString(),
      actions: [{
        kind: 'UPDATE', ...(replaces ? { replaces_targets: true as const } : {}), fact_id: 'fact_red', target_fact_ids: targets, statement: 'Red folder now',
        valid_from: '2026-02-01T00:00:00.000Z', valid_to: null, relations: [], source_refs: [source],
      }],
    })
    return FactId('fact_red')
  }

  it('moves the values a person said have changed to history, and keeps their pin', async () => {
    const f = await fixture()
    const green = await f.claim('Green folder', 'verified', { pinned: true })
    const blue = await f.claim('Blue folder')
    const red = await statedRed(f, [green, blue])
    expect((await f.rows()).map(row => row.statement)).toEqual(['Red folder now'])
    expect(await f.row(red)).toMatchObject({
      epistemic_status: 'supported', mandatory_constraint: true, supersedes_fact_id: green,
    })
    expect(await f.conflicts()).toEqual([])
    const history = await f.engine.getBitemporalHistory(
      owner, red, { scopes: [space], includeLineage: true, recordedAt: new Date().toISOString() })
    expect(history.versions.find(version => version.factId === green)).toMatchObject({
      statement: 'Green folder', epistemicStatus: 'superseded', validTo: '2026-02-01T00:00:00.000Z',
    })
    expect(await recallsSource(f, 'Green folder')).toBe(false)
    expect(await recallsSource(f, 'Red folder now')).toBe(true)
  })

  it('replaces or asks about values of two different relationships together', async () => {
    const stated = await fixture()
    const both = async (f: typeof stated) =>
      [await f.claim('Green folder'), await f.claim('Green label', 'internal', { predicate: 'label' })]
    await statedRed(stated, await both(stated))
    expect((await stated.rows()).map(row => row.statement)).toEqual(['Red folder now'])
    const asked = await fixture()
    await statedRed(asked, await both(asked), false)
    expect((await asked.rows()).map(row => row.statement)).toEqual(['Green folder', 'Green label', 'Red folder now'])
    expect(await asked.conflicts()).toMatchObject([{ candidateStatement: 'Red folder now' }])
    await decide(asked, FactId('fact_red'), 'keep_fact')
    expect((await asked.rows()).map(row => row.statement)).toEqual(['Red folder now'])
  })

  it('asks between the new value and an earlier one the person restores', async () => {
    const f = await fixture()
    const green = await f.claim('Green folder')
    await statedRed(f, [green])
    const restored = await f.memory.restoreFact(owner, green, new Date(), [space])
    expect(await f.row(restored)).toMatchObject({ epistemic_status: 'disputed' })
    expect(await f.conflicts()).toMatchObject([{ existingStatement: 'Red folder now', candidateStatement: 'Green folder' }])
    expect(await recallsSource(f, 'Green folder')).toBe(true)
  })

  it('stores nothing when an agent writes a replaced value again', async () => {
    const f = await fixture()
    const green = await f.claim('Green folder')
    await statedRed(f, [green], true, f.source)
    expect(await f.claim('Green folder')).toBe(green)
    expect((await f.rows()).map(row => row.statement)).toEqual(['Red folder now'])
  })

  it('asks about a stated change when the person decided about its value in the meantime', async () => {
    const f = await fixture()
    const green = await f.claim('Green folder')
    const blue = await f.claim('Blue folder')
    await decide(f, blue, 'keep_fact')
    await statedRed(f, [green])
    expect(await f.conflicts()).toMatchObject([{ existingStatement: 'Blue folder', candidateStatement: 'Red folder now' }])
  })

  /** Two current values from earlier writes, then a writer-model UPDATE that contradicts both. */
  async function updateOfTwo(f: Awaited<ReturnType<typeof fixture>>): Promise<Record<'first' | 'second' | 'newer', FactId>> {
    const ids = { first: 'fact_first', second: 'fact_second', newer: 'fact_newer' }
    const commit = async (actions: V9CommitWindowInput['actions']): Promise<void> => {
      const state = await f.storage.getScopeState(f.tenant, namespace)
      await f.storage.commitV9ExtractionAndReconciliation({
        tenant_id: f.tenant, namespace, expected_scope_epoch: state.deletion_epoch, source_observation_ids: [],
        episodes: [], actions, now_iso: new Date().toISOString(),
      })
    }
    const added = async (fact_id: string, statement: string) => ({
      fact_id, statement, valid_from: then.toISOString(), valid_to: null, relations: [],
      source_refs: [await passageSource(f, statement)],
    })
    await commit([
      { kind: 'ADD', ...await added(ids.first, 'The folder is green.') },
      { kind: 'ADD', ...await added(ids.second, 'The folder is mossy.') },
    ])
    await commit([{ kind: 'UPDATE', target_fact_ids: [ids.first, ids.second], ...await added(ids.newer, 'The folder is blue.') }])
    return { first: FactId(ids.first), second: FactId(ids.second), newer: FactId(ids.newer) }
  }

  const statements = async (f: Awaited<ReturnType<typeof fixture>>): Promise<string[]> =>
    (await f.rows()).map(row => row.statement)

  it('closes every value an update contradicted when the person keeps the new one', async () => {
    const f = await fixture()
    const { newer } = await updateOfTwo(f)
    await decide(f, newer, 'keep_fact')
    expect(await statements(f)).toEqual(['The folder is blue.'])
    expect(await f.conflicts()).toEqual([])
  })

  it('leaves the values an update contradicted when the person keeps one of them', async () => {
    const f = await fixture()
    await updateOfTwo(f)
    const [item] = await f.conflicts()
    if (item === undefined) throw new Error('Expected a conflict')
    await decide(f, FactId(item.existingFactId), 'keep_fact')
    expect(await statements(f)).toEqual(['The folder is green.', 'The folder is mossy.'])
    expect(await f.conflicts()).toEqual([])
  })

  it('leaves no open question for the values of an update after keeping both', async () => {
    const f = await fixture()
    const { newer } = await updateOfTwo(f)
    await decide(f, newer, 'keep_both')
    expect(await statements(f)).toHaveLength(3)
    expect(await f.conflicts()).toEqual([])
  })

  it('keeps the unaccepted value as the new one after the known value is recorded again', async () => {
    const { claim, conflicts, memory } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    const confirmed = await memory.confirmFact(owner, current, new Date(), [space])
    expect(await conflicts()).toMatchObject([{
      targetFactId: candidate, existingFactId: confirmed, existingStatement: 'Green folder', candidateStatement: 'Blue folder',
    }])
  })

  const compile = (f: Awaited<ReturnType<typeof fixture>>, over: Record<string, unknown> = {}) => f.memory.compile(
    { resident: owner, scope: space, text: 'Project folder', limit: 10, ...over }, { tokenBudget: 2000 })

  it('treats a decided-against claim as new once the statement kept instead is withdrawn', async () => {
    const f = await fixture()
    const green = await f.claim('Green folder')
    const blue = await f.claim('Blue folder')
    await decide(f, green, 'keep_fact')
    await f.engine.resolveConflict(owner, { targetFactId: green, resolution: 'invalidate_fact', scope: space })
    expect(await f.rows()).toEqual([])
    expect(await f.claim('Blue folder')).not.toBe(blue)
    expect((await f.rows()).map(row => row.statement)).toEqual(['Blue folder'])
  })

  it('forgets a statement in the fact that lost to it as well', async () => {
    const f = await fixture()
    const green = await f.claim('Green folder')
    const blue = await f.claim('Blue folder')
    await decide(f, green, 'keep_fact')
    const all = async (): Promise<string> => JSON.stringify(await f.storage.listFacts({
      tenant_id: f.tenant, namespaces: [namespace], listing: { include_archived: true },
    }))
    expect((await all()).match(/Green folder/gu)?.length).toBeGreaterThan(1)
    await f.pipeline.forget(f.principal, {
      namespace, request_id: 'forget-green', idempotency_key: 'forget-green', target_fact_ids: [String(green)], reason: 'Forget',
    })
    const left = await all()
    expect(left).toContain(String(blue))
    expect(left).toContain('Blue folder')
    expect(left).not.toContain('Green folder')
    // Nothing kept is left, so the claim is new; restoring it still brings its source back.
    expect(await recallsSource(f, 'Blue folder')).toBe(false)
    await f.memory.restoreFact(owner, blue, new Date(), [space])
    expect(await recallsSource(f, 'Blue folder')).toBe(true)
    expect((await f.rows()).map(row => row.statement)).toEqual(['Blue folder'])
  })

  it('retires the source of a claim withdrawn before it starts, and records a replacement as superseding', async () => {
    const f = await fixture()
    const revise = async (kind: 'invalidate' | 'update', id: FactId, statement: string, extra: object) => {
      const found = await f.row(id)
      const draft = await f.action(statement, found.qualifiers)
      return f.pipeline.proposeFacts(f.principal, {
        namespace,
        actions: [{
          ...draft, kind, target_fact_id: id, valid_from: found.valid_from,
          proposition: { ...draft.proposition, subject_id: found.subject_id, predicate: found.predicate }, ...extra,
        }],
      })
    }
    const draft = await f.action('Blue folder', {})
    const added = await f.pipeline.proposeFacts(f.principal, {
      namespace,
      actions: [{ ...draft, source_refs: [await passageSource(f, 'Blue folder next year')],
        valid_from: '2999-01-01T00:00:00.000Z' }],
    })
    const later = FactId(added.committed_facts[0]?.fact_id ?? '')
    await revise('invalidate', later, 'Blue folder', { lost_to: 'Green folder' })
    expect(await recallsSource(f, 'Blue folder next year')).toBe(false)
    const current = await f.claim('Green folder')
    const replaced = await revise('update', current, 'Red folder', {
      relation_to_prior: 'supersedes', valid_from: '2026-02-01T00:00:00.000Z',
    })
    expect(replaced.committed_facts.map(fact => fact.change_type)).toContain('supersedes')
  })

  it('names the preferred one of two values that hold under different conditions', async () => {
    const f = await fixture()
    const under = async (statement: string, device: string) => {
      const draft = await f.action(statement, { device, trust: 'internal' })
      const committed = await f.pipeline.proposeFacts(f.principal, {
        namespace, actions: [{ ...draft, applicability_qualifiers: ['device'] }],
      })
      return committed.committed_facts[0]?.fact_id
    }
    const laptop = await under('Project folder is green', 'laptop')
    const desk = await under('Project folder is blue', 'desk')
    const bundle = await compile(f, { kinds: ['fact'] })
    expect(bundle.contradictions.flatMap(found => [...found.facts]).toSorted()).toEqual([laptop, desk].toSorted())
  })

  it('names no preferred statement among undecided ones spelled with different capitals', async () => {
    const f = await fixture()
    await f.claim('Green folder', 'verified')
    await f.claim('Blue folder', 'internal', { predicate: 'Folder' })
    const bundle = await compile(f, { kinds: ['fact'] })
    expect(bundle.facts.map(fact => fact.statement).toSorted()).toEqual(['Blue folder', 'Green folder'])
    expect(bundle.contradictions).toEqual([])
  })

  it('leaves an open conflict unmentioned when the read returns neither side of it', async () => {
    const f = await fixture()
    await f.claim('Green folder')
    await f.claim('Blue folder')
    await f.claim('Project likes tabs', 'internal', { predicate: 'style', kind: 'preference' })
    const bundle = await compile(f, { kinds: ['preference'] })
    expect(bundle.renderedContext).toContain('Project likes tabs')
    expect(bundle.renderedContext).not.toContain('Open memory conflicts')
  })

  it('recalls sources without procedures, and searches for evidence as of a time', async () => {
    const f = await fixture()
    await f.claim('Green folder')
    expect((await compile(f, { includeProcedures: false })).renderedContext).toContain('Green folder')
    const found = await f.engine.searchWithEvidenceGaps?.(owner, {
      query: 'Green folder', scopes: [space], validAt: new Date().toISOString(),
    })
    expect(JSON.stringify(found)).toContain('Green folder')
  })

  it('keeps multiple-valued claims apart by source', async () => {
    const { claim, rows } = await fixture()
    const write = { entity: undefined, predicate: undefined }
    await claim('Green folder', 'internal', write)
    await claim('Blue folder', 'internal', write)
    const facts = await rows()
    expect(facts.map(fact => [fact.cardinality, fact.epistemic_status])).toEqual([['multiple', 'supported'], ['multiple', 'supported']])
    expect(facts[0]?.slot_key).not.toBe(facts[1]?.slot_key)
  })

  it('holds a later qualifier-free assertion against the claim through its canonical claim slot', async () => {
    const { claim, storage, tenant, action, pipeline } = await fixture()
    await claim('Green folder')
    const proposed = await action('Blue folder', {})
    const scope = await storage.getScopeState(tenant, namespace)
    const slot = sha256Hex('unrelated slot')
    const [ref] = proposed.source_refs
    await expect(storage.commitRetainFallback({
      tenant_id: tenant, namespace, episode_id: null, pipeline_version: pipeline.config.pipeline_version,
      expected_scope_epoch: scope.deletion_epoch, retain_action_key: 'fallback',
      source_observation_ids: [ref!.observation_id], now_iso: new Date().toISOString(),
      actions: [{
        action: { ...proposed, proposition: { ...proposed.proposition, subject_id: 'PROJECT' } },
        new_fact_id: 'reserved', slot_key: slot, proposition_key: computePropositionKey(slot, 'Blue folder', 'positive', 'fact'),
        independent_families: [ref!.observation_id], model_run_id: null,
      }],
    })).resolves.toMatchObject({ status: 'deferred', reason: 'slot_overlap' })
  })

  it('competes with and reinforces a fact stored under a slot key that names the write source, without rewriting it', async () => {
    const { earlier, claim, row, rows, conflicts, tenant } = await fixture()
    const old = await earlier('Green folder')
    const before = await row(old)
    expect(before.slot_key).not.toBe(computeSlotKey(tenant, namespace, 'Project', 'folder', {}))
    const candidate = await claim('Blue folder')
    expect(await row(candidate)).toMatchObject({ epistemic_status: 'disputed', slot_key: before.slot_key })
    expect(await row(old)).toEqual(before)
    expect(await conflicts()).toMatchObject([{ targetFactId: candidate, existingFactId: old }])
    expect(await claim('Green folder')).toBe(old)
    expect(await claim('Blue folder')).toBe(candidate)
    expect(await rows()).toHaveLength(2)
  })

  it('leaves a fact that applies to a narrower case out of the competition', async () => {
    const { earlier, claim, row } = await fixture()
    const narrow = await earlier('Green folder', { region: 'eu' })
    const candidate = await claim('Blue folder')
    expect(await row(candidate)).toMatchObject({ epistemic_status: 'supported' })
    expect((await row(candidate)).slot_key).not.toBe((await row(narrow)).slot_key)
  })

  it('reinforces an equal value from another source', async () => {
    const { claim, row, rows } = await fixture()
    const first = await claim('Green folder')
    expect(await claim('Green folder')).toBe(first)
    expect(await row(first)).toMatchObject({ revision: 2, qualifiers: { source_session: 'chat-1' } })
    expect((await row(first)).source_refs).toHaveLength(2)
    expect((await row(first)).independent_evidence_families).toHaveLength(2)
    expect(await claim('Green folder', 'untrusted')).toBe(first)
    expect((await row(first)).qualifiers['trust']).toBe('internal')
    expect(await rows()).toHaveLength(1)
  })

  it('raises the trust and pin of a fact a verified source restates', async () => {
    const { claim, rows, memory } = await fixture()
    const first = await claim('Green folder')
    const raised = await claim('Green folder', 'verified', { pinned: true })
    const facts = await rows()
    expect(facts).toMatchObject([{ fact_id: raised, epistemic_status: 'supported', supersedes_fact_id: first }])
    expect(facts[0]?.source_refs).toHaveLength(2)
    expect((await memory.listFacts({ resident: owner, scopes: [space], limit: 5 })).items)
      .toMatchObject([{ id: raised, trust: 'verified', pinned: true }])
    expect(await claim('Green folder', 'verified')).toBe(raised)
    expect(await rows()).toHaveLength(1)
  })

  it('does not let a restatement verify a disputed value', async () => {
    const { claim, row } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    expect(await claim('Blue folder', 'verified')).toBe(candidate)
    expect(await row(candidate)).toMatchObject({ epistemic_status: 'disputed', qualifiers: { trust: 'internal' } })
    expect(await row(current)).toMatchObject({ epistemic_status: 'supported' })
  })

  it.each(['internal', 'untrusted'] as const)('supports a kept %s candidate and withdraws the other value', async (trust) => {
    const { claim, rows, conflicts, engine } = await fixture()
    await claim('Green folder')
    const candidate = await claim('Blue folder', trust)
    await engine.resolveConflict(owner, { targetFactId: candidate, resolution: 'keep_fact', scope: space })
    expect(await conflicts()).toEqual([])
    expect(await rows()).toMatchObject([{ statement: 'Blue folder', epistemic_status: 'supported' }])
  })

  it('supports a disputed winner when a contradiction is resolved for it', async () => {
    const { claim, rows, conflicts, memory } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    await memory.resolveContradiction(owner, candidate, [current], new Date(), { kind: 'human', principal: 'member' }, [space])
    expect(await conflicts()).toEqual([])
    expect(await rows()).toMatchObject([{ statement: 'Blue folder', epistemic_status: 'supported' }])
  })

  it.each(['new', 'earlier'] as const)('keeps a confirmed or edited %s fact in the slot its competitors use', async (age) => {
    const { claim, earlier, row, memory, conflicts, pipeline, principal, source } = await fixture()
    const current = age === 'new' ? await claim('Green folder') : await earlier('Green folder')
    const { slot_key: slot } = await row(current)
    const confirmed = await memory.confirmFact(owner, current, new Date(), [space])
    expect((await row(confirmed)).slot_key).toBe(slot)
    const edited = await memory.updateFact(owner, confirmed, { statement: 'Red folder', scope: space, at: new Date() })
    expect((await row(edited)).slot_key).toBe(slot)
    const correction = await source('Amber folder')
    const corrected = await pipeline.correctMemory(principal, {
      namespace, target_fact_id: edited, corrected_statement: 'Amber folder', reason: 'fixture',
      source_observation_ids: [correction.observation_id],
    })
    const successor = corrected.committed_facts.at(-1)!
    expect(successor.slot_key).toBe(slot)
    const candidate = await claim('Blue folder')
    expect(await row(candidate)).toMatchObject({ epistemic_status: 'disputed', slot_key: slot })
    expect(await conflicts()).toMatchObject([{ targetFactId: candidate, existingFactId: successor.fact_id }])
  })

  it.each(['internal', 'untrusted'] as const)('supports a confirmed disputed %s value and withdraws the other', async (trust) => {
    const { claim, rows, conflicts, memory } = await fixture()
    await claim('Green folder')
    const candidate = await claim('Blue folder', trust)
    const confirmed = await memory.confirmFact(owner, candidate, new Date(), [space])
    expect(await conflicts()).toEqual([])
    expect(await rows()).toMatchObject([
      { fact_id: confirmed, statement: 'Blue folder', epistemic_status: 'supported', qualifiers: { trust: 'verified' } },
    ])
  })

  it('supports a replacement statement a person gives for a disputed value', async () => {
    const { claim, rows, conflicts, engine } = await fixture()
    await claim('Green folder')
    const candidate = await claim('Blue folder')
    await engine.resolveConflict(owner, {
      targetFactId: candidate, resolution: 'supersede_with_statement', statement: 'Red folder', scope: space,
    })
    expect(await conflicts()).toEqual([])
    expect(await rows()).toMatchObject([{ statement: 'Red folder', epistemic_status: 'supported' }])
  })

  it('keeps an edited disputed value disputed', async () => {
    const { claim, row, rows, conflicts, memory } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    const edited = await memory.updateFact(owner, candidate, { statement: 'Red folder', scope: space, at: new Date() })
    expect(await row(edited)).toMatchObject({ statement: 'Red folder', epistemic_status: 'disputed' })
    expect(await row(current)).toMatchObject({ epistemic_status: 'supported', revision: 1 })
    expect(await rows()).toHaveLength(2)
    expect(await conflicts()).toMatchObject([{ targetFactId: edited, existingFactId: current }])
  })

  it('closes a disputed value edited to the supported one and adds its source there', async () => {
    const { claim, row, rows, conflicts, memory } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    expect(await memory.updateFact(owner, candidate, { statement: 'Green folder', scope: space, at: new Date() })).toBe(current)
    expect(await conflicts()).toEqual([])
    expect(await rows()).toHaveLength(1)
    expect((await row(current)).source_refs).toHaveLength(2)
  })

  it('keeps a superseding write on a disputed value disputed', async () => {
    const { claim, row, conflicts } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    const replaced = await claim('Red folder', 'internal', { supersedes: candidate })
    expect(await row(replaced)).toMatchObject({ epistemic_status: 'disputed' })
    expect(await conflicts()).toMatchObject([{ targetFactId: replaced, existingFactId: current }])
  })

  it('lists no conflict while the competing value has not started yet', async () => {
    const { claim, row, conflicts } = await fixture()
    await claim('Green folder')
    const later = await claim('Blue folder', 'internal', { validFrom: new Date('2098-01-01T00:00:00Z') })
    expect(await conflicts()).toEqual([])
    expect((await row(later)).epistemic_status).toBe('disputed')
  })

  it('closes a disputed value updated to the supported one by an undated, unpinned proposal', async () => {
    const { claim, rows, conflicts, action, pipeline, principal } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    const proposed = await action('Green folder', { trust: 'internal' })
    await pipeline.proposeFacts(principal, {
      namespace,
      actions: [{
        ...proposed, kind: 'update', target_fact_id: candidate, relation_to_prior: 'contradicts', valid_from: null,
        applicability_qualifiers: [],
      }],
    })
    expect(await conflicts()).toEqual([])
    expect(await rows()).toMatchObject([{ fact_id: current, epistemic_status: 'supported' }])
  })

  it('refuses an agent that resolves a dispute and changes nothing', async () => {
    const { claim, rows, memory } = await fixture()
    const current = await claim('Green folder')
    const candidate = await claim('Blue folder')
    const before = await rows()
    await expect(memory.resolveContradiction(owner, candidate, [current], new Date(), { kind: 'agent', resident: owner }, [space]))
      .rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
    expect(await rows()).toEqual(before)
  })

  it('raises the hypothesis a supported claim restates, without a second row', async () => {
    const { claim, rows, conflicts } = await fixture()
    const guess = await claim('Green folder', 'untrusted')
    expect(await rows()).toMatchObject([{ epistemic_status: 'hypothesis' }])
    expect(await claim('Green folder')).toBe(guess)
    expect(await rows()).toMatchObject([
      { fact_id: guess, revision: 2, epistemic_status: 'supported', qualifiers: { trust: 'internal', source_session: 'chat-1' } },
    ])
    expect((await rows())[0]?.source_refs).toHaveLength(2)
    expect(await conflicts()).toEqual([])
  })

  it('raises an equal hypothesis to disputed while another value is current', async () => {
    const { claim, row, conflicts } = await fixture()
    const guess = await claim('Blue folder', 'untrusted')
    const current = await claim('Green folder')
    expect(await claim('Blue folder')).toBe(guess)
    expect(await row(guess)).toMatchObject({ epistemic_status: 'disputed' })
    expect(await row(current)).toMatchObject({ epistemic_status: 'supported' })
    expect(await conflicts()).toHaveLength(1)
  })

  it.each(['keep_fact', 'supersede_with_statement', 'confirm'] as const)(
    'lists two unconfirmed values as a conflict and settles it by %s', async (way) => {
      const { claim, rows, conflicts, engine, memory } = await fixture()
      const older = await claim('Green folder', 'untrusted')
      const newer = await claim('Blue folder', 'untrusted')
      expect(await conflicts()).toMatchObject([{
        targetFactId: newer, existingFactId: older, existingStatement: 'Green folder', candidateStatement: 'Blue folder',
        reason: 'Competing unconfirmed claims with no current value',
      }])
      if (way === 'confirm') await memory.confirmFact(owner, newer, new Date(), [space])
      else await engine.resolveConflict(owner, { targetFactId: newer, resolution: way, statement: 'Red folder', scope: space })
      expect(await conflicts()).toEqual([])
      expect(await rows()).toMatchObject([
        { statement: way === 'supersede_with_statement' ? 'Red folder' : 'Blue folder', epistemic_status: 'supported' },
      ])
    })

  it('negotiates a multi-agent proposal against the slot its applicability qualifiers name', async () => {
    const { claim, row, pipeline, principal, action } = await fixture()
    const current = await claim('Green folder')
    const proposed = await action('Blue folder', { trust: 'internal', source_session: 'another-agent' })
    const negotiate = (applicability: readonly string[] | undefined, expected: number) => pipeline.negotiateSlotConflict(
      principal, namespace, { ...proposed, applicability_qualifiers: applicability }, expected)
    await expect(negotiate([], 0)).resolves.toMatchObject({
      status: 'conflict_renegotiate', current_versions: [{ fact_id: current }], slot_key: (await row(current)).slot_key,
    })
    await expect(negotiate([], 1)).resolves.toMatchObject({ status: 'accepted' })
    await expect(negotiate([], 2)).resolves.toMatchObject({ status: 'conflict_renegotiate' })
    // Without the field every qualifier belongs to the claim, so this proposal names another slot.
    await expect(negotiate(undefined, 0)).resolves.toMatchObject({ status: 'accepted', current_versions: [] })
  })

  it('lets only one of two concurrent first claims be supported', async () => {
    const { claim, rows } = await fixture()
    await Promise.all([claim('Green folder'), claim('Blue folder')])
    const facts = await rows()
    expect(facts.map(fact => fact.epistemic_status).toSorted()).toEqual(['disputed', 'supported'])
    expect(facts[0]?.slot_key).toBe(facts[1]?.slot_key)
  })

  it('rejects an extraction the store commits only partly', async () => {
    const { ctx, storage } = await fixture()
    const resident = ResidentId('operator')
    vi.spyOn(storage, 'commitConsolidation').mockResolvedValue([])
    await expect(ctx.memory.commitExtraction({
      id: ExtractionId('partial'),
      episode: { resident, session: SessionId('work'), fromSeq: 1, toSeq: 1, summary: 'Folders.', commitments: [] },
      evidence: { sources: [{ seq: 1, at: then, speaker: 'owner', role: 'user', text: 'Green folder.' }], factSourceSeqs: [[1]] },
      facts: [{ statement: 'Green folder', entities: ['Project'], validFrom: then, trust: 'untrusted' }],
    })).rejects.toThrow('did not commit every fact')
  })

  it('replays an extraction that restates earlier claims without new evidence or facts', async () => {
    const { ctx, storage, tenant } = await fixture()
    const resident = ResidentId('operator')
    const home = { layer: 'agent', id: 'operator' } as const
    const list = () => storage.listFacts({ tenant_id: tenant, namespaces: [agentNamespace], activeOnly: true })
    const item = (statement: string, predicate: string) => ({
      statement, entities: ['Project'], entity: 'Project', predicate, validFrom: then,
    })
    const known = await ctx.memory.remember({
      resident, scope: home, ...item('Green folder', 'folder'), source: { session: SessionId('chat'), seq: 1 }, trust: 'verified',
    })
    const input = {
      id: ExtractionId('restating'),
      episode: { resident, session: SessionId('work'), fromSeq: 5, toSeq: 9, summary: 'Folders.', commitments: [] },
      evidence: {
        sources: [{ seq: 5, at: then, speaker: 'owner', role: 'user' as const, text: 'Green folder, friday.' }],
        factSourceSeqs: [[5], [5], [5], [5]],
      },
      facts: [
        item('Green folder', 'folder'), item('Friday', 'due'), item('Friday', 'due'), item('Blue folder', 'folder'),
      ].map(fact => ({ ...fact, trust: 'untrusted' as const })),
    }
    const commit = storage.commitObservation.bind(storage)
    const interrupted = vi.spyOn(storage, 'commitObservation').mockImplementation(observation =>
      observation.observation.source_id === 'orsus-extraction-receipt'
        ? Promise.reject(new Error('Recorder stopped.')) : commit(observation))
    await expect(ctx.memory.commitExtraction(input)).rejects.toThrow('Recorder stopped.')
    interrupted.mockRestore()
    const stored = (await list()).map(fact => [fact.fact_id, fact.revision, fact.source_refs.length, fact.epistemic_status]).toSorted()
    const receipt = await ctx.memory.commitExtraction(input)
    expect(receipt.facts).toHaveLength(4)
    expect(receipt.facts[0]).toBe(known)
    expect(receipt.facts[1]).toBe(receipt.facts[2])
    expect((await list()).map(fact => [fact.fact_id, fact.revision, fact.source_refs.length, fact.epistemic_status]).toSorted())
      .toEqual(stored)
    expect(stored).toHaveLength(3)
    expect((await list()).find(fact => fact.fact_id === receipt.facts[3])?.epistemic_status).toBe('disputed')
    await expect(ctx.memory.commitExtraction(input)).resolves.toEqual(receipt)
    await expect(ctx.memoryExtractionEvidence?.verifyCommittedExtraction(input)).resolves.toBe(true)
  })
})

describe('claims beside facts imported from the legacy SQLite store', () => {
  it('competes with and reinforces an imported single-valued fact', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orsus-legacy-claim-'))
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    const legacyPath = join(directory, 'memory.sqlite')
    const legacy = new DatabaseSync(legacyPath)
    legacy.exec(`
      CREATE TABLE meta (singleton INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL);
      INSERT INTO meta VALUES (1, 8);
      CREATE TABLE facts (
        id TEXT PRIMARY KEY, resident TEXT, statement TEXT, valid_from INTEGER, invalid_at INTEGER, source_session TEXT,
        source_seq INTEGER, trust TEXT, created_at INTEGER, entity TEXT, predicate TEXT, conflict_key TEXT,
        scope_layer TEXT, scope_id TEXT, kind TEXT, tags_json TEXT, metadata_json TEXT, access_count INTEGER
      );
      INSERT INTO facts VALUES ('imported', 'operator', 'Green folder', 1000, NULL, 'session:old', 1, 'internal', 1000,
        'Project', 'folder', 'project|folder', 'space', 'work', 'fact', '["old"]', '{"refLabel":"Old chat"}', 3);
    `)
    legacy.close()
    const target = createEmbeddedMemoryStorage({ dbPath: join(directory, 'agent-memory.sqlite') })
    onTestFinished(() => { target.close() })
    await migrateLegacyMemorySqlite(legacyPath, target, { tenantId: 'legacy_tenant' })
    const { pipeline, storage } = createTestPipeline({ storage: target })
    const ctx = new Context()
    const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline, tenantId: 'legacy_tenant' })
    onTestFinished(() => fiber.dispose())
    await fiber
    const claim = (statement: string, seq: number): Promise<FactId> => ctx.memory.remember({
      resident: owner, scope: space, statement, entities: ['Project'], entity: 'Project', predicate: 'folder',
      validFrom: then, source: { session: SessionId('new-chat'), seq }, trust: 'internal',
    })
    const rows = () => storage.listFacts({ tenant_id: 'legacy_tenant', namespaces: [namespace], activeOnly: true })
    const [imported] = await rows()

    const candidate = await claim('Blue folder', 1)
    expect((await rows()).find(fact => fact.fact_id === candidate))
      .toMatchObject({ epistemic_status: 'disputed', slot_key: imported?.slot_key })
    expect(await claim('Green folder', 2)).toBe('imported')
    const kept = (await rows()).find(fact => fact.fact_id === 'imported')
    expect(kept).toMatchObject({ epistemic_status: 'supported', qualifiers: { migrated_from: 'legacy_memory_sqlite' } })
    expect(kept?.source_refs).toHaveLength(2)
    expect(await rows()).toHaveLength(2)
  })
})
