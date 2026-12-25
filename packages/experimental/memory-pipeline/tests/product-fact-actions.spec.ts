/** Product fact actions across the owning scope, durable version lineage and independent controls. */
import { Context } from '@moonweaveai/cordis'
import { conflictingGroups, FactId, ResidentId, type MemoryScope } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { applyMemoryPipelineBridge } from '../src/cordis-bridge.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

const owner = ResidentId('operator')
const space = { layer: 'space', id: 'work' } as const
const session = { layer: 'session', id: 'meeting' } as const
const source = { session: SessionId('meeting'), seq: 9 }
const actor = { kind: 'human', principal: 'member' } as const
const then = new Date('2025-01-03T00:00:00Z')
const later = new Date('2025-02-01T00:00:00Z')

async function fixture() {
  const ctx = new Context()
  const { pipeline, storage } = createTestPipeline()
  const fiber = ctx.plugin({ apply: applyMemoryPipelineBridge }, { pipeline })
  onTestFinished(() => fiber.dispose())
  await fiber
  const engine = ctx.memoryEngine
  if (engine === undefined) throw new Error('Missing product engine')
  const add = async (scope: MemoryScope, statement = 'Keep project files in the green folder.') => {
    const { factId } = await ctx.memory.recordFact({
      resident: owner, scope, statement, entities: ['Project'], source, validFrom: then,
      tags: ['old'], metadata: { refLabel: 'Meeting' }, kind: 'preference', trust: 'internal', pinned: true,
    })
    if (factId === undefined) throw new Error('Missing retained fact')
    return factId
  }
  return { memory: ctx.memory, engine, add, storage, pipeline }
}

it('edits the selected scope and keeps metadata, source links and explicit controls across verification', async () => {
  const { memory, add, engine } = await fixture()
  const fact = await add(space)
  const list = async () => (await memory.listFacts({ resident: owner, scopes: [space], limit: 20 })).items
  expect(await list()).toMatchObject([{ id: fact, pinned: true, paused: false }])
  const [created] = (await memory.getFactHistory(owner, fact, [space])).versions
  expect(created?.firstRecordedFrom).toEqual(created?.recordedFrom)
  await memory.setFactPinned(owner, fact, false, [space])
  await memory.pauseFact(owner, fact, true, 'orsus', [space])
  const statement = 'Keep project files in the blue folder.'
  const edited = await memory.updateFact(owner, fact, {
    statement, scope: space, entities: ['Project', 'Folder'], tags: ['blue'], at: later,
  })
  const expected = {
    scope: space, statement, source, tags: ['blue'], metadata: { refLabel: 'Meeting' },
    kind: 'preference', pinned: false, paused: true, entities: ['Project', 'Folder'],
  }
  expect(await list()).toMatchObject([{ ...expected, id: edited, trust: 'internal', supersedesFactId: fact }])
  const before = await engine.getBitemporalHistory(owner, edited, { scope: space })
  expect(before.versions[0]?.sourceCitations).toMatchObject([{ excerpt: statement }])
  const verified = await memory.confirmFact(owner, edited, new Date('2025-03-02T00:00:00Z'), [space])
  expect(await list()).toMatchObject([{ ...expected, id: verified, trust: 'verified', supersedesFactId: edited }])
  for (const id of [fact, edited, verified]) {
    const history = await memory.getFactHistory(owner, id, [space, session])
    expect(history.versions.map(row => row.id)).toEqual([verified, edited, fact])
    expect(history.versions[2]).toMatchObject({ revision: 2, firstRecordedFrom: created?.recordedFrom })
    expect(history.sourceObservations?.map(row => row.content).sort())
      .toEqual([statement, 'Keep project files in the green folder.'].sort())
  }
  expect((await memory.getFactHistory(owner, verified, [session])).versions).toEqual([])
  expect((await memory.getFactHistory(owner, verified, [])).versions).toEqual([])
  const original = await engine.getBitemporalHistory(owner, fact, { scope: space })
  expect(original.versions.every(row => row.factId === fact)).toBe(true)
  expect(original.sourceObservations).toMatchObject([{ content: 'Keep project files in the green folder.' }])
  expect((await engine.getBitemporalHistory(owner, verified, { scope: space })).versions[0]?.sourceCitations)
    .toEqual(before.versions[0]?.sourceCitations)
  await memory.pauseFact(owner, verified, false, 'orsus', [space])
  expect((await memory.recall({ resident: owner, scopes: [space], text: 'blue folder', limit: 5 })).map(item => item.id))
    .toContain(verified)
  await expect(memory.confirmFact(owner, edited, then, [space])).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
})

it('inspects the version known before an edit through its replacement, with only its original evidence', async () => {
  const { memory, engine, add } = await fixture()
  const first = await add(space)
  const initial = await engine.getBitemporalHistory(owner, first, { scope: space })
  const recordedAt = initial.versions[0]!.recordedFrom
  const edited = await memory.updateFact(owner, first, { statement: 'The folder is blue.', scope: space, at: later })
  const point = { scope: space, validAt: then.toISOString(), recordedAt }
  expect((await engine.getBitemporalHistory(owner, edited, point)).versions).toEqual([])
  const query = { ...point, includeLineage: true }
  const earlier = await engine.getBitemporalHistory(owner, edited, query)
  expect(earlier.versions).toMatchObject([{ factId: first, statement: 'Keep project files in the green folder.' }])
  expect(earlier.sourceObservations).toMatchObject([{ content: 'Keep project files in the green folder.' }])
  expect(await engine.getBitemporalHistory(owner, edited, { ...query, scope: session }))
    .toEqual({ factId: edited, versions: [], sourceObservations: [] })
  expect((await engine.getBitemporalHistory(owner, edited, { ...query, recordedAt: then.toISOString() })).versions)
    .toEqual([])
})

it('does not bridge history across a withdrawn source', async () => {
  const { memory, add, engine } = await fixture()
  const first = await add(space)
  const second = await memory.updateFact(owner, first, { statement: 'Middle version.', scope: space, at: later })
  const last = await memory.updateFact(owner, second, { statement: 'Latest version.', scope: space })
  const search = { resident: owner, scopes: [space], search: 'middle version', limit: 1, includeArchived: true }
  expect(await memory.listFacts(search)).toMatchObject({ items: [{ id: second }] })
  await engine.forgetWithClosure(owner, { scope: space, factIds: [second], reason: 'Remove the middle version' })
  expect(await memory.listFacts(search)).toEqual({ items: [] })
  expect((await memory.getFactHistory(owner, second, [space])).versions).toEqual([])
  const history = await memory.getFactHistory(owner, last, [space])
  expect(history.versions.map(row => row.id)).toEqual([last])
  expect(history.versions[0]).not.toHaveProperty('supersedesFactId')
  expect(history.sourceObservations).toMatchObject([{ content: 'Latest version.' }])
  const earlier = await engine.getBitemporalHistory(owner, last, {
    scope: space, includeLineage: true, validAt: then.toISOString(),
  })
  expect(earlier).toEqual({ factId: last, versions: [], sourceObservations: [] })
})

it('denies inaccessible targets before writing observations, even in a previously used namespace', async () => {
  const { memory, storage, add } = await fixture()
  const fact = await add(space)
  const other = await add(session, 'Private meeting.')
  const write = vi.spyOn(storage, 'commitObservation')
  const missing = { code: 'MEMORY_FACT_NOT_FOUND' }
  await expect(memory.updateFact(owner, fact, { statement: 'Invalid edit', scope: session })).rejects.toMatchObject(missing)
  expect(write).not.toHaveBeenCalled()
  await expect(memory.confirmFact(owner, fact, later, [])).rejects.toMatchObject(missing)
  await expect(memory.setFactPinned(owner, fact, false, [session])).rejects.toMatchObject(missing)
  await expect(memory.pauseFact(owner, fact, true, 'orsus', [])).rejects.toMatchObject(missing)
  await expect(memory.restoreFact(owner, fact, later, [session])).rejects.toMatchObject(missing)
  await expect(memory.correctFact(owner, fact, later, 'Archive', actor, [])).rejects.toMatchObject(missing)
  await expect(memory.resolveContradiction(owner, other, [fact], later, actor, [session])).rejects.toMatchObject(missing)
  expect((await memory.listFacts({ resident: owner, scopes: [space], limit: 5 })).items)
    .toMatchObject([{ id: fact, paused: false, pinned: true }])
})

it('applies only authorized batch actions and restores retained assertions in the original scope', async () => {
  const { memory, add } = await fixture()
  const first = await add(space)
  const second = await add(session, 'Meeting only.')
  const batch = await memory.batchMutateFacts(owner, [first, second], 'unpin', actor, later, undefined, [space])
  expect(batch.succeeded).toEqual([first])
  expect(batch.failed).toMatchObject([{ factId: second }])
  await memory.correctFact(owner, first, later, 'Withdrawn', actor, [space])
  const restored = await memory.restoreFact(owner, first, new Date('2025-05-15T00:00:00Z'), [space])
  expect((await memory.listFacts({ resident: owner, scopes: [space], limit: 5 })).items)
    .toMatchObject([{ id: restored, source, pinned: false, scope: space }])
})

it('checks currentness by id without scanning the first page', async () => {
  const { memory, add } = await fixture()
  const fact = await add({ layer: 'agent', id: owner })
  const firstPage = vi.spyOn(memory, 'listCurrent')
  await expect(memory.hasCurrentFact(owner, fact)).resolves.toBe(true)
  await expect(memory.hasCurrentFact(owner, FactId('absent'))).resolves.toBe(false)
  const future = new Date(Date.now() + 60_000)
  const successor = await memory.remember({
    resident: owner, statement: 'Replace after the handover.', entities: ['Project'],
    source, validFrom: future, trust: 'internal', supersedes: fact,
  })
  await expect(memory.hasCurrentFact(owner, fact)).resolves.toBe(true)
  await expect(memory.hasCurrentFact(owner, successor)).resolves.toBe(false)
  await expect(memory.confirmFact(owner, fact, later)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  await expect(memory.confirmFact(owner, successor, future)).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
  expect(firstPage).not.toHaveBeenCalled()
})

it('keeps successive edits, withdrawal, restore and verification ordered on the same clock tick', async () => {
  const { memory, add } = await fixture()
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(later)
    const fact = await add(space)
    const edited = await memory.updateFact(owner, fact, { statement: 'A new statement', at: later, scope: space })
    await memory.correctFact(owner, edited, later, 'Withdrawn', actor, [space])
    const restored = await memory.restoreFact(owner, edited, later, [space])
    const verified = await memory.confirmFact(owner, restored, later, [space])
    vi.setSystemTime(later.getTime() + 10)
    expect((await memory.listFacts({ resident: owner, scopes: [space], limit: 5 })).items)
      .toMatchObject([{ id: verified, trust: 'verified', statement: 'A new statement' }])
  } finally {
    vi.useRealTimers()
  }
})

it('rejects weaker and cross-scope supersessions before writing a source', async () => {
  const { memory, storage, add } = await fixture()
  const fact = await add(space)
  const write = vi.spyOn(storage, 'commitObservation')
  const replacement = {
    resident: owner, scope: space, statement: 'Replace the approved fact', entities: ['Project'],
    source, validFrom: later, trust: 'untrusted', supersedes: fact,
  } as const
  await expect(memory.remember(replacement)).rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
  await expect(memory.recordFact({ ...replacement, scope: session, trust: 'verified' }))
    .rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
  expect(write).not.toHaveBeenCalled()
})

it('keeps independent multi-value statements out of review', async () => {
  const { engine, memory, add } = await fixture()
  await add(space, 'File the blue folder.')
  await add(space, 'Call the supplier.')
  expect(await engine.listConflicts(owner, [space])).toEqual([])
  expect(conflictingGroups((await memory.listFacts({ resident: owner, scopes: [space], limit: 2 })).items)).toEqual([])
})

it('archives only matching unpinned facts and intersects client, session, entity and date filters', async () => {
  const { memory, add } = await fixture()
  const pinned = await add(space, 'Keep this one.')
  const another = await add(session, 'Outside the allowed scope.')
  await memory.setFactPinned(owner, another, false, [session])
  const write = {
    resident: owner, scope: space, source, validFrom: then,
    entities: ['Project', 'Folder'], trust: 'internal', clientId: 'mcp',
  } as const
  const target = await memory.remember({ ...write, statement: 'Archive this one.' })
  const neighbor = await memory.remember({ ...write, statement: 'Other client.', clientId: 'orsus' })
  const filter = { scopes: [space], entity: 'project', sessionId: 'meeting', clientId: 'mcp', before: later }
  expect(await memory.forgetByFilter(owner, { ...filter, scopes: [] }, actor, later)).toBe(0)
  expect(await memory.forgetByFilter(owner, { ...filter, sessionId: 'other' }, actor, later)).toBe(0)
  expect(await memory.forgetByFilter(owner, { ...filter, before: then }, actor, later)).toBe(0)
  expect(await memory.forgetByFilter(owner, filter, actor, later)).toBe(1)
  expect(await memory.forgetByFilter(owner, filter, actor, later)).toBe(0)
  const list = async () => (await memory.listFacts({ resident: owner, scopes: [space, session], limit: 10 })).items
  expect((await list()).map(row => row.id).sort()).toEqual([pinned, another, neighbor].sort())
  expect(await memory.forgetByFilter(owner, { scopes: [space], entity: 'Project' }, actor, later)).toBe(1)
  expect((await list()).map(row => row.id).sort()).toEqual([pinned, another].sort())
  await memory.restoreFact(owner, target, later, [space])
  expect((await list()).map(row => row.statement)).toContain('Archive this one.')
})

it('rolls back the filtered archive if a selected fact becomes pinned before commit', async () => {
  const { memory, add, storage } = await fixture()
  const fact = await add(space)
  await memory.setFactPinned(owner, fact, false, [space])
  const original = storage.commitConsolidation.bind(storage)
  vi.spyOn(storage, 'commitConsolidation').mockImplementationOnce(async (input) => {
    await memory.setFactPinned(owner, fact, true, [space])
    return original(input)
  })
  await expect(memory.forgetByFilter(owner, { scopes: [space], entity: 'Project' }, actor, later))
    .rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
  expect((await memory.listFacts({ resident: owner, scopes: [space], limit: 1 })).items)
    .toMatchObject([{ id: fact, pinned: true }])
})

it.each([
  ['keep_fact', 'Blue folder'],
  ['invalidate_fact', 'Green folder'],
  ['supersede_with_statement', 'Amber folder'],
] as const)('settles a disputed value with %s in its authorized scope', async (resolution, expected) => {
  const { engine, memory } = await fixture()
  const folder = (statement: string) => memory.remember({
    resident: owner, scope: space, statement, entities: ['Project'], entity: 'Project',
    predicate: 'folder', source, validFrom: then, trust: 'internal',
  })
  await folder('Green folder')
  const candidate = await folder('Blue folder')
  const request = { resolution, targetFactId: candidate, statement: 'Amber folder' }
  await expect(engine.resolveConflict(owner, { ...request, scope: session })).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
  expect(await engine.listConflicts(owner, [])).toEqual([])
  expect(await engine.listConflicts(owner, [space])).toMatchObject([{
    targetFactId: candidate, scope: space, existingStatement: 'Green folder', candidateStatement: 'Blue folder',
  }])
  await engine.resolveConflict(owner, { ...request, scope: space })
  expect(await engine.listConflicts(owner, [space])).toEqual([])
  const { items } = await memory.listFacts({ resident: owner, scopes: [space], limit: 10 })
  expect(items).toMatchObject([{ statement: expected, epistemicStatus: 'supported' }])
  await expect(engine.resolveConflict(owner, { ...request, scope: space })).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
})

async function disputed() {
  const host = await fixture()
  const folder = (statement: string) => host.memory.remember({
    resident: owner, scope: space, statement, entities: ['Project'], entity: 'Project',
    predicate: 'folder', source, validFrom: then, trust: 'internal',
  })
  const older = await folder('Green folder')
  const newer = await folder('Blue folder')
  const statements = async () => (await host.memory.listFacts({ resident: owner, scopes: [space], limit: 10 })).items
  return { ...host, older, newer, statements }
}

it('keeps the fact shown as known when a person keeps it', async () => {
  const { engine, older, statements } = await disputed()
  const [item] = await engine.listConflicts(owner, [space])
  expect(item?.existingFactId).toBe(older)
  await engine.resolveConflict(owner, { targetFactId: item!.existingFactId, resolution: 'keep_fact', scope: space })
  expect(await statements()).toMatchObject([{ statement: 'Green folder', epistemicStatus: 'supported' }])
})

it('keeps a disputed fact whose counterpart was forgotten', async () => {
  const { engine, older, newer, statements } = await disputed()
  await engine.forgetWithClosure(owner, { scope: space, factIds: [older] })
  const [item] = await engine.listConflicts(owner, [space])
  expect(item).toMatchObject({ targetFactId: newer, existingFactId: newer, existingStatement: 'Blue folder' })
  expect(item?.candidateStatement).toBeUndefined()
  await engine.resolveConflict(owner, { targetFactId: item!.existingFactId, resolution: 'keep_fact', scope: space })
  expect(await statements()).toMatchObject([{ statement: 'Blue folder', epistemicStatus: 'supported' }])
})

it.each([false, true])('calls the later recorded of two supported facts new, listed reversed: %s', async (reversed) => {
  const { engine, storage, older, newer } = await disputed()
  const list = storage.listFacts.bind(storage)
  vi.spyOn(storage, 'listFacts').mockImplementation(async (input) => {
    const rows = (await list(input)).map(row => ({ ...row, epistemic_status: 'supported' as const }))
    return rows.toSorted((a, b) => (a.fact_id === older ? -1 : b.fact_id === older ? 1 : 0) * (reversed ? -1 : 1))
  })
  expect(await engine.listConflicts(owner, [space])).toMatchObject([{
    targetFactId: newer, existingFactId: older, existingStatement: 'Green folder', candidateStatement: 'Blue folder',
  }])
})

const single = (statement: string) => ({
  resident: owner, scope: space, statement, entities: ['Project'], entity: 'Project', predicate: 'folder',
  source, validFrom: then, trust: 'internal' as const,
})

it('makes an edited fact single-valued when the edit names its entity and predicate', async () => {
  const { memory, add, storage } = await fixture()
  const fact = await add(space)
  const edited = await memory.updateFact(owner, fact, {
    statement: 'Blue folder', entity: 'Project', predicate: 'folder', scope: space, at: later,
  })
  const [row] = await storage.listFacts({ tenant_id: 'default', namespaces: ['team:work'], fact_id: edited })
  expect(row).toMatchObject({ cardinality: 'single', subject_id: 'Project', predicate: 'folder' })
})

it('corrects a multiple-valued fact without naming a claim slot', async () => {
  const { add, pipeline, storage } = await fixture()
  const fact = await add(space)
  const principal = makePrincipal('default', ['team:work'])
  const receipt = await pipeline.ingest(principal, {
    namespace: 'team:work', idempotency_key: 'fix', source_event_id: 'fix', session_id: 'fix', source_id: 'fixture',
    speaker_id: 'owner', speaker_role: 'user', content: 'Use the red folder.', event_time: later.toISOString(),
  })
  const corrected = await pipeline.correctMemory(principal, {
    namespace: 'team:work', target_fact_id: fact, corrected_statement: 'Use the red folder.', reason: 'fixture',
    source_observation_ids: [receipt.observation_id],
  })
  const successor = corrected.committed_facts.at(-1)!
  expect(await storage.listFacts({ tenant_id: 'default', namespaces: ['team:work'], fact_id: successor.fact_id }))
    .toMatchObject([{ cardinality: 'multiple', statement: 'Use the red folder.' }])
})

it('lists no conflict for one value and leaves it when a person keeps it', async () => {
  const { memory, engine, add } = await fixture()
  const only = await memory.remember(single('Green folder'))
  const many = await add(space)
  expect(await engine.listConflicts(owner, [space])).toEqual([])
  for (const targetFactId of [only, many]) {
    await expect(engine.resolveConflict(owner, { targetFactId, resolution: 'keep_fact', scope: space }))
      .resolves.toEqual({ ok: true, factId: targetFactId })
  }
  expect((await memory.listFacts({ resident: owner, scopes: [space], limit: 5 })).items.map(item => item.id).toSorted())
    .toEqual([only, many].toSorted())
})

it('withdraws a disputed value when a person resolves the contradiction for the supported one', async () => {
  const { memory, engine } = await fixture()
  const current = await memory.remember(single('Green folder'))
  const candidate = await memory.remember(single('Blue folder'))
  await memory.resolveContradiction(owner, current, [candidate], later, actor, [space])
  expect(await engine.listConflicts(owner, [space])).toEqual([])
  expect((await memory.listFacts({ resident: owner, scopes: [space], limit: 5 })).items).toMatchObject([{ id: current }])
})

it('reports a verified restatement the store does not confirm', async () => {
  const { memory, storage } = await fixture()
  await memory.remember(single('Green folder'))
  const commit = storage.commitConsolidation.bind(storage)
  vi.spyOn(storage, 'commitConsolidation').mockImplementationOnce(commit).mockResolvedValueOnce([])
  await expect(memory.remember({ ...single('Green folder'), source: { ...source, seq: 10 }, trust: 'verified' }))
    .rejects.toThrow('The fact could not be confirmed.')
})
