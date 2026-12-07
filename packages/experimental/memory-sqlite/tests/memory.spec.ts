/** The ctx.memory contract through the SQLite provider: as-of recall, invalidation, ranking, paging, and persistence. */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import { FactId, MemoryService, type MemoryItem } from '@moonweaveai/cantilune-experimental-memory'
import SqliteMemory, { MemorySqliteError } from '../src/index.ts'
import { alice, bob, day, failure, inspect, mount, owner, source, tempHome, write } from './support.ts'

const statements = (items: readonly { statement: string }[]): string[] => items.map(item => item.statement)
const count = (path: string, table: string, where = '1 = 1'): number =>
  Number(inspect(path).prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get()?.['n'])

describe('registration', () => {
  it('registers a MemoryService provider under ctx.memory and unregisters it on disposal', async () => {
    const { ctx, fiber, memory, clock } = await mount()
    expect(ctx.get('memory') instanceof MemoryService).toBe(true)
    expect(memory).toBeInstanceOf(SqliteMemory)
    expect(clock.pendingTimers()).toBe(1)
    await fiber.dispose()
    expect(ctx.get('memory')).toBeUndefined()
    expect(clock.pendingTimers()).toBe(0)
  })

  it('runs on the system clock with defaulted configuration when the code supplies neither', async () => {
    const ctx = new Context()
    const fiber = ctx.plugin(class extends SqliteMemory { constructor(c: Context) { super(c, { path: ':memory:' }) } })
    await fiber
    const memory = ctx.get('memory') as SqliteMemory
    expect(memory.config).toMatchObject({ journalMode: 'wal', untrustedRecallWeight: 0.3, cron: { expression: '0 3 * * *', timeZone: 'UTC' }, candidateLimit: 200 })
    const id = await memory.remember(write('system clock fact', { validFrom: new Date(0) }))
    expect(statements(await memory.recall({ resident: alice, text: 'system clock', limit: 5 }))).toEqual(['system clock fact'])
    expect(id).toBeTruthy()
    await fiber.dispose()
  })

  it('falls back to the default file below the Harness home when the code passes a bare configuration', async () => {
    const home = await tempHome()
    const ctx = new Context()
    const fiber = ctx.plugin(class extends SqliteMemory { constructor(c: Context) { super(c, { dshHome: home }) } })
    await fiber
    expect((ctx.get('memory') as SqliteMemory).config.location).toBe(join(home, 'memory', 'memory.sqlite'))
    await fiber.dispose()
  })

  it('resolves the file below the Harness home by default, honors an absolute path, and keeps `:memory:`', async () => {
    const home = await tempHome()
    const byDefault = await mount({ dshHome: home })
    expect(byDefault.memory.config.location).toBe(join(home, 'memory', 'memory.sqlite'))
    const relative = await mount({ dshHome: home, path: 'custom/m.sqlite', journalMode: 'delete' })
    expect(relative.memory.config.location).toBe(join(home, 'custom', 'm.sqlite'))
    const absolute = await mount({ path: join(home, 'abs.sqlite') })
    expect(absolute.memory.config.location).toBe(join(home, 'abs.sqlite'))
    expect((await mount()).memory.config.location).toBe(':memory:')
  })

  it('takes every tunable from configuration', async () => {
    const { memory } = await mount({
      untrustedRecallWeight: 0.5, consolidationCron: '30 4 * * *', consolidationTimeZone: 'Asia/Shanghai', candidateLimit: 5,
      recencyHalfLifeDays: 7, decayAfterDays: 2, decayFactor: 0.25, decayFloor: 0.2,
    })
    expect(memory.config).toMatchObject({
      untrustedRecallWeight: 0.5, cron: { expression: '30 4 * * *', timeZone: 'Asia/Shanghai' }, candidateLimit: 5,
      recencyHalfLifeDays: 7, decay: { afterMs: 2 * 86_400_000, factor: 0.25, floor: 0.2 },
    })
  })

  it.each([
    ['an invalid cron expression', { consolidationCron: 'sometime' }],
    ['an unknown time zone', { consolidationTimeZone: 'Mars/Base' }],
  ])('fails at load for %s and creates no file', async (_label, config) => {
    const home = await tempHome()
    await expect(mount({ dshHome: home, ...config })).rejects.toMatchObject({ code: 'MEMORY_SQLITE_CONFIG' })
    await expect(stat(join(home, 'memory'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('fails at load when embedding names a route but no embedder is supplied', async () => {
    await expect(mount({ embedding: { model: 'embed-1', dimensions: 4 } })).rejects.toBeInstanceOf(MemorySqliteError)
    await expect(mount({ embedding: { model: 'embed-1', dimensions: 4 } })).rejects.toMatchObject({ code: 'MEMORY_SQLITE_EMBEDDER_MISSING' })
  })
})

describe('as-of recall', () => {
  it('does not recall an invalidated fact now but still returns it at an earlier instant', async () => {
    const { memory } = await mount()
    const id = await memory.remember(write('alice lives in paris', { validFrom: day(1) }))
    await memory.invalidate(id, day(5), 'moved', owner)
    expect(await memory.recall({ resident: alice, text: 'paris', limit: 5 })).toEqual([])
    const past = await memory.recall({ resident: alice, text: 'paris', limit: 5, asOf: day(3), recordedBy: day(28) })
    expect(statements(past)).toEqual(['alice lives in paris'])
    expect(past[0]).toMatchObject({ id, invalidAt: day(5), validFrom: day(1) })
  })

  it('treats the interval as valid-from inclusive and invalid-at exclusive', async () => {
    const { memory } = await mount()
    const id = await memory.remember(write('alice lives in paris', { validFrom: day(2) }))
    await memory.invalidate(id, day(5), 'moved', owner)
    const at = async (asOf: Date) => (await memory.recall({ resident: alice, text: 'paris', limit: 5, asOf, recordedBy: day(28) })).length
    expect([await at(day(1)), await at(day(2)), await at(day(4)), await at(day(5)), await at(day(6))]).toEqual([0, 1, 1, 0, 0])
  })

  it('keeps the invalidated row with its actor, reason, and original statement', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const id = await memory.remember(write('alice lives in paris'))
    await memory.invalidate(id, day(5), 'moved', owner)
    const row = inspect(join(home, 'm.sqlite')).prepare('SELECT * FROM facts WHERE id = ?').get(id)
    expect(row).toMatchObject({
      statement: 'alice lives in paris', valid_from: day(1).getTime(), invalid_at: day(5).getTime(), invalidated_by: 'human:owner',
      invalid_reason: 'moved', created_at: day(10).getTime(), source_session: 's1', source_seq: 7, trust: 'internal',
    })
  })

  it('schedules a future invalidation without hiding the fact yet', async () => {
    const { memory } = await mount()
    const id = await memory.remember(write('contract runs until december'))
    await memory.invalidate(id, day(20), 'expiry', { kind: 'system', job: 'consolidation' })
    expect(await memory.recall({ resident: alice, text: 'contract', limit: 5 })).toHaveLength(1)
    expect(await memory.recall({ resident: alice, text: 'contract', limit: 5, asOf: day(21), recordedBy: day(28) })).toHaveLength(0)
  })

  it('records each actor kind', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const ids = [await memory.remember(write('one fact')), await memory.remember(write('two fact'))]
    await memory.invalidate(ids[0]!, day(2), 'wrong', { kind: 'agent', resident: alice })
    await memory.invalidate(ids[1]!, day(2), 'wrong', { kind: 'system', job: 'consolidation' })
    const rows = inspect(join(home, 'm.sqlite')).prepare('SELECT invalidated_by FROM facts ORDER BY statement').all()
    expect(rows.map(row => row['invalidated_by'])).toEqual(['agent:alice', 'system:consolidation'])
  })

  it('rejects invalid requests without changing anything', async () => {
    const { memory } = await mount()
    expect(await failure(() => memory.recall({ resident: alice, text: 'x', limit: 0 }))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
    expect(await failure(() => memory.recall({ resident: alice, text: 'x', limit: 1, asOf: new Date(Number.NaN) }))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
    expect(await failure(() => memory.remember(write('x', { validFrom: new Date(Number.NaN) })))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
    const id = await memory.remember(write('valid fact'))
    expect(await failure(() => memory.invalidate(id, new Date(Number.NaN), 'r', owner))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
    expect(await memory.recall({ resident: alice, text: 'valid', limit: 5 })).toHaveLength(1)
  })
})

describe('invalidation rules', () => {
  it('rejects an unknown fact, a second invalidation, an early instant, and another resident agent', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const path = join(home, 'm.sqlite')
    const id = await memory.remember(write('alice lives in paris', { validFrom: day(3) }))
    const ghost = FactId('ghost')
    expect(await failure(() => memory.invalidate(ghost, day(5), 'r', owner))).toEqual(['MEMORY_FACT_NOT_FOUND', ghost])
    expect(await failure(() => memory.invalidate(id, day(5), 'r', { kind: 'agent', resident: bob }))).toEqual(['MEMORY_FORBIDDEN', id])
    expect(await failure(() => memory.invalidate(id, day(2), 'r', owner))).toEqual(['MEMORY_INVALID_INTERVAL', id])
    expect(count(path, 'facts', 'invalid_at IS NOT NULL')).toBe(0)
    await memory.invalidate(id, day(5), 'first', owner)
    expect(await failure(() => memory.invalidate(id, day(6), 'second', owner))).toEqual(['MEMORY_FACT_ALREADY_INVALID', id])
    expect(inspect(path).prepare('SELECT invalid_at, invalid_reason FROM facts').get()).toMatchObject({ invalid_at: day(5).getTime(), invalid_reason: 'first' })
  })

  it('allows an invalidation at exactly the valid-from instant', async () => {
    const { memory } = await mount()
    const id = await memory.remember(write('never held', { validFrom: day(3) }))
    await memory.invalidate(id, day(3), 'void', owner)
    expect(await memory.recall({ resident: alice, text: 'never held', limit: 5, asOf: day(3), recordedBy: day(28) })).toEqual([])
  })

  it('corrects a resident fact and uniformly rejects absent, foreign, and inactive facts', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const path = join(home, 'm.sqlite')
    const id = await memory.remember(write('alice lives in paris', { validFrom: day(3) }))
    const ghost = FactId('ghost')

    // Invalid date argument
    expect(await failure(() => memory.correctFact(alice, id, new Date(Number.NaN), 'r', owner))).toEqual(['MEMORY_INVALID_REQUEST', undefined])

    // Absent fact
    expect(await failure(() => memory.correctFact(alice, ghost, day(5), 'r', owner))).toEqual(['MEMORY_FACT_NOT_FOUND', ghost])

    // Foreign resident fact
    expect(await failure(() => memory.correctFact(bob, id, day(5), 'r', owner))).toEqual(['MEMORY_FACT_NOT_FOUND', id])

    // Future instant (before validFrom)
    expect(await failure(() => memory.correctFact(alice, id, day(2), 'r', owner))).toEqual(['MEMORY_FACT_NOT_FOUND', id])

    // Successful correction
    await memory.correctFact(alice, id, day(5), 'human corrected', owner)
    const row = inspect(path).prepare('SELECT invalid_at, invalidated_by, invalid_reason FROM facts WHERE id = ?').get(id)
    expect(row).toMatchObject({ invalid_at: day(5).getTime(), invalidated_by: 'human:owner', invalid_reason: 'human corrected' })

    // Inactive fact (already invalidated)
    expect(await failure(() => memory.correctFact(alice, id, day(6), 'again', owner))).toEqual(['MEMORY_FACT_NOT_FOUND', id])
  })
})

describe('supersession', () => {
  it('invalidates the replaced fact at the new valid-from in the same write', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const old = await memory.remember(write('alice lives in paris', { entities: ['Alice', 'Paris'], validFrom: day(1) }))
    const next = await memory.remember(write('alice lives in berlin', { entities: [' alice ', 'Berlin'], validFrom: day(6), supersedes: old }))
    expect(statements(await memory.recall({ resident: alice, text: 'alice lives', limit: 5 }))).toEqual(['alice lives in berlin'])
    expect(statements(await memory.recall({ resident: alice, text: 'alice lives', limit: 5, asOf: day(3), recordedBy: day(28) }))).toEqual(['alice lives in paris'])
    const row = inspect(join(home, 'm.sqlite')).prepare('SELECT invalid_at, invalidated_by, invalid_reason FROM facts WHERE id = ?').get(old)
    expect(row).toMatchObject({ invalid_at: day(6).getTime(), invalidated_by: 'system:supersession', invalid_reason: `superseded by ${next}` })
  })

  it('rejects a replacement that shares no entity with the replaced fact and changes nothing', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const path = join(home, 'm.sqlite')
    const old = await memory.remember(write('alice lives in paris', { entities: ['Alice', 'Paris'], validFrom: day(1) }))
    memory.setEntityAliases(alice, 'Alice', ['Ally'])
    expect(await failure(() => memory.remember(write('bob lives in berlin', { entities: ['Bob'], validFrom: day(6), supersedes: old }))))
      .toEqual(['MEMORY_SQLITE_SUPERSEDES_UNRELATED', old])
    expect(await failure(() => memory.remember(write('ally moved', { entities: ['Ally'], validFrom: day(6), supersedes: old }))))
      .toEqual(['MEMORY_SQLITE_SUPERSEDES_UNRELATED', old])
    expect(await failure(() => memory.remember(write('no entities', { validFrom: day(6), supersedes: old }))))
      .toEqual(['MEMORY_SQLITE_SUPERSEDES_UNRELATED', old])
    expect(count(path, 'facts')).toBe(1)
    expect(count(path, 'facts', 'invalid_at IS NOT NULL')).toBe(0)
    expect(statements(await memory.recall({ resident: alice, text: 'alice lives', limit: 5 }))).toEqual(['alice lives in paris'])
  })

  it('stores nothing when the replaced fact cannot be invalidated', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const path = join(home, 'm.sqlite')
    const own = await memory.remember(write('own fact', { validFrom: day(4) }))
    const foreign = await memory.remember(write('bob fact', { resident: bob }))
    const done = await memory.remember(write('finished fact'))
    await memory.invalidate(done, day(2), 'done', owner)
    const ghost = FactId('ghost')
    expect(await failure(() => memory.remember(write('a', { supersedes: ghost })))).toEqual(['MEMORY_FACT_NOT_FOUND', ghost])
    expect(await failure(() => memory.remember(write('b', { supersedes: foreign })))).toEqual(['MEMORY_FORBIDDEN', foreign])
    expect(await failure(() => memory.remember(write('c', { supersedes: done })))).toEqual(['MEMORY_FACT_ALREADY_INVALID', done])
    expect(await failure(() => memory.remember(write('d', { validFrom: day(2), supersedes: own })))).toEqual(['MEMORY_INVALID_INTERVAL', own])
    expect(count(path, 'facts')).toBe(3)
    expect(count(path, 'facts_fts')).toBe(3)
    expect(count(path, 'facts', 'invalid_at IS NOT NULL')).toBe(1)
  })

  it('rejects superseding a zero-entity fact with one that names an entity', async () => {
    const { memory } = await mount()
    const empty = await memory.remember(write('deploy freeze is lifted', { entities: [], validFrom: day(1) }))
    expect(await failure(() => memory.remember(write('deploy freeze is lifted', { entities: ['Deploy'], validFrom: day(2), supersedes: empty }))))
      .toEqual(['MEMORY_SQLITE_SUPERSEDES_UNRELATED', empty])
  })

  it('refuses to confirm a fact whose scheduled end has not passed and keeps it current', async () => {
    const { memory } = await mount()
    const bounded = await memory.remember(write('freeze ends soon', { validFrom: day(1), trust: 'internal' }))
    await memory.invalidate(bounded, new Date(Date.UTC(2999, 0, 1)), 'scheduled end', owner)
    expect(await failure(() => memory.confirmFact(alice, bounded, day(5)))).toEqual(['MEMORY_INVALID_REQUEST', bounded])
    expect((await memory.listCurrent(alice, { limit: 10 })).items.map(item => [item.id, item.trust])).toEqual([[bounded, 'internal']])
  })

  it('finishes a confirmation that started before disposal instead of failing on a closed file', async () => {
    const { memory, fiber } = await mount()
    const id = await memory.remember(write('acme pays net 30', { entities: ['Acme'], validFrom: day(3), trust: 'untrusted' }))
    const read = memory.listCurrent.bind(memory)
    vi.spyOn(memory, 'listCurrent').mockImplementation(async (resident, page) => {
      await new Promise(resolve => setTimeout(resolve, 10))
      return read(resident, page)
    })
    const confirming = memory.confirmFact(alice, id, day(5))
    await fiber.dispose()
    await expect(confirming).resolves.toEqual(expect.any(String))
  })

  it('confirms facts with empty and non-empty entities and clamps clock skew', async () => {
    const { memory } = await mount()
    const emptyId = await memory.remember(write('deploy freeze is lifted', { entities: [], validFrom: day(4), trust: 'internal' }))
    const emptyVerified = await memory.confirmFact(alice, emptyId, day(2))
    const namedId = await memory.remember(write('acme pays net 30', { entities: ['Acme'], validFrom: day(3), trust: 'untrusted' }))
    const namedVerified = await memory.confirmFact(alice, namedId, day(5))
    const current = await memory.listCurrent(alice, { limit: 10 })
    expect(current.items.map(item => [item.id, item.trust, item.entities, item.validFrom])).toEqual([
      [namedVerified, 'verified', ['Acme'], day(5)],
      [emptyVerified, 'verified', [], day(4)],
    ])
  })
})

describe('ranking', () => {
  it('ranks facts that match more of the query higher', async () => {
    const { memory } = await mount()
    await memory.remember(write('travel notes for lisbon'))
    await memory.remember(write('paris travel guide with paris cafes'))
    await memory.remember(write('unrelated gardening note'))
    const items = await memory.recall({ resident: alice, text: 'paris travel', limit: 5 })
    expect(statements(items)).toEqual(['paris travel guide with paris cafes', 'travel notes for lisbon'])
    expect(items[0]!.score).toBeGreaterThan(items[1]!.score)
  })

  it('puts exact entity matches first, ignoring case, even when another fact matches the text better', async () => {
    const { memory } = await mount()
    await memory.remember(write('acme revenue grew sharply'))
    await memory.remember(write('quarterly numbers', { entities: ['ACME Corp'] }))
    const items = await memory.recall({ resident: alice, text: 'acme revenue', entities: [' acme corp '], limit: 5 })
    expect(statements(items)).toEqual(['quarterly numbers', 'acme revenue grew sharply'])
    expect(items[0]!.entities).toEqual(['ACME Corp'])
    expect(await memory.recall({ resident: alice, text: '', entities: ['acme corp'], limit: 5 })).toHaveLength(1)
  })

  it('matches entities through aliases in both directions', async () => {
    const { memory } = await mount()
    await memory.remember(write('bob owns the build', { entities: ['Bob'] }))
    await memory.remember(write('robert owns the roadmap', { entities: ['Robert'] }))
    memory.setEntityAliases(alice, ' Robert ', ['Bob', 'bob', 'Rob'])
    expect(statements(await memory.recall({ resident: alice, text: '', entities: ['robert'], limit: 5 })).sort()).toEqual(['bob owns the build', 'robert owns the roadmap'])
    expect(statements(await memory.recall({ resident: alice, text: '', entities: ['rob'], limit: 5 })).sort()).toEqual(['bob owns the build', 'robert owns the roadmap'])
    memory.setEntityAliases(alice, 'Robert', [])
    expect(statements(await memory.recall({ resident: alice, text: '', entities: ['bob'], limit: 5 }))).toEqual(['bob owns the build'])
  })

  it('weights untrusted facts by the configured factor and marks them', async () => {
    const { memory } = await mount({ untrustedRecallWeight: 0.3 })
    await memory.remember(write('the invoice is due friday', { trust: 'verified' }))
    await memory.remember(write('the invoice is due friday', { trust: 'untrusted' }))
    const [first, second] = await memory.recall({ resident: alice, text: 'invoice due friday', limit: 5 }) as [MemoryItem, MemoryItem]
    expect([first.trust, first.untrustedMarker, second.trust, second.untrustedMarker]).toEqual(['verified', false, 'untrusted', true])
    expect(second.score).toBeCloseTo(first.score * 0.3)
  })

  it('filters by minimum trust', async () => {
    const { memory } = await mount()
    for (const trust of ['verified', 'internal', 'untrusted'] as const) await memory.remember(write(`budget ${trust} figure`, { trust }))
    const levels = async (minTrust?: 'verified' | 'internal' | 'untrusted') =>
      (await memory.recall({ resident: alice, text: 'budget figure', limit: 5, ...minTrust === undefined ? {} : { minTrust } })).map(item => item.trust).sort()
    expect(await levels()).toEqual(['internal', 'untrusted', 'verified'])
    expect(await levels('internal')).toEqual(['internal', 'verified'])
    expect(await levels('verified')).toEqual(['verified'])
  })

  it('returns only the addressed resident facts and at most the limit', async () => {
    const { memory } = await mount()
    await memory.remember(write('shared topic one'))
    await memory.remember(write('shared topic two'))
    await memory.remember(write('shared topic three'))
    await memory.remember(write('shared topic of bob', { resident: bob }))
    expect(await memory.recall({ resident: alice, text: 'shared topic', limit: 2 })).toHaveLength(2)
    expect(statements(await memory.recall({ resident: bob, text: 'shared topic', limit: 9 }))).toEqual(['shared topic of bob'])
  })

  it('prefers a more recently valid fact among equally relevant ones', async () => {
    const { memory } = await mount()
    await memory.remember(write('weekly sync notes', { validFrom: day(1) }))
    await memory.remember(write('weekly sync notes', { validFrom: day(9) }))
    const items = await memory.recall({ resident: alice, text: 'weekly sync', limit: 5 })
    expect(items.map(item => item.validFrom)).toEqual([day(9), day(1)])
  })

  it('finds Chinese text by three-character windows', async () => {
    const { memory } = await mount()
    await memory.remember(write('我们决定下周发布新版本'))
    await memory.remember(write('周会改到周三'))
    expect(statements(await memory.recall({ resident: alice, text: '发布新版本', limit: 5 }))).toEqual(['我们决定下周发布新版本'])
  })

  it('returns nothing for a query with no usable token and no entity', async () => {
    const { memory } = await mount()
    await memory.remember(write('ab is short'))
    expect(await memory.recall({ resident: alice, text: 'ab', limit: 5 })).toEqual([])
    expect(await memory.recall({ resident: alice, text: '', limit: 5 })).toEqual([])
  })
})

it('checks current ownership at both interval edges without changing facts', async () => {
  const { memory, clock } = await mount()
  const fact = await memory.remember(write('eligible', { validFrom: day(11) }))
  await memory.invalidate(fact, day(13), 'withdrawn', owner)
  await expect(memory.hasCurrentFact(alice, fact)).resolves.toBe(false)
  clock.set(day(11))
  await expect(memory.hasCurrentFact(alice, fact)).resolves.toBe(true)
  await expect(memory.hasCurrentFact(bob, fact)).resolves.toBe(false)
  await expect(memory.hasCurrentFact(alice, FactId('missing'))).resolves.toBe(false)
  clock.set(new Date(day(13).getTime() - 1))
  await expect(memory.hasCurrentFact(alice, fact)).resolves.toBe(true)
  clock.set(day(13))
  await expect(memory.hasCurrentFact(alice, fact)).resolves.toBe(false)
})

describe('listCurrent', () => {
  it('pages the facts that hold now by later valid-from, then smaller id, and keeps the cursor valid after an invalidation', async () => {
    const { memory } = await mount()
    const ids = []
    for (const [name, from] of [['a', 1], ['b', 2], ['c', 3], ['d', 3], ['e', 4]] as const) ids.push(await memory.remember(write(`fact ${name}`, { validFrom: day(from) })))
    await memory.remember(write('future fact', { validFrom: day(20) }))
    const stale = await memory.remember(write('stale fact', { validFrom: day(5) }))
    await memory.invalidate(stale, day(6), 'old', owner)
    await memory.remember(write('bob fact', { resident: bob }))
    const tied = [ids[2]!, ids[3]!].sort()
    const first = await memory.listCurrent(alice, { limit: 2 })
    expect(first.items.map(item => item.id)).toEqual([ids[4], tied[0]])
    expect(first.next).toBe(tied[0])
    await memory.invalidate(tied[0]!, day(9), 'wrong', owner)
    const second = await memory.listCurrent(alice, { limit: 2, after: first.next! })
    expect(second.items.map(item => item.id)).toEqual([tied[1], ids[1]])
    const last = await memory.listCurrent(alice, { limit: 2, after: second.next! })
    expect(last.items.map(item => item.id)).toEqual([ids[0]])
    expect(last.next).toBeUndefined()
    expect(first.items[0]).toMatchObject({ statement: 'fact e', validFrom: day(4), source, trust: 'internal', entities: [] })
  })

  it('has no continuation when exactly one page remains', async () => {
    const { memory } = await mount()
    await memory.remember(write('only fact'))
    expect(await memory.listCurrent(alice, { limit: 1 })).toMatchObject({ items: [{ statement: 'only fact' }] })
    expect((await memory.listCurrent(alice, { limit: 1 })).next).toBeUndefined()
  })

  it('rejects a bad limit, an unknown cursor, and another resident cursor', async () => {
    const { memory } = await mount()
    const other = await memory.remember(write('bob fact', { resident: bob }))
    const ghost = FactId('ghost')
    expect(await failure(() => memory.listCurrent(alice, { limit: 0 }))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
    expect(await failure(() => memory.listCurrent(alice, { limit: 1, after: ghost }))).toEqual(['MEMORY_FACT_NOT_FOUND', ghost])
    expect(await failure(() => memory.listCurrent(alice, { limit: 1, after: other }))).toEqual(['MEMORY_FACT_NOT_FOUND', other])
  })
})

describe('episodes', () => {
  it('stores the summary, its Session range, and the commitments, and indexes the summary', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const path = join(home, 'm.sqlite')
    await memory.recordEpisode({
      resident: alice, session: SessionId('s9'), fromSeq: 3, toSeq: 11, summary: 'Agreed the shipping plan with the vendor',
      commitments: [{ to: 'dana', what: 'send the contract', due: day(12) }, { to: 'lee', what: 'review the plan' }],
    })
    const row = inspect(path).prepare('SELECT * FROM episodes').get()
    expect(row).toMatchObject({ resident: 'alice', session: 's9', from_seq: 3, to_seq: 11, summary: 'Agreed the shipping plan with the vendor', created_at: day(10).getTime() })
    expect(JSON.parse(String(row?.['commitments']))).toEqual([{ to: 'dana', what: 'send the contract', due: day(12).toISOString() }, { to: 'lee', what: 'review the plan' }])
    const hit = inspect(path).prepare("SELECT episode_id FROM episodes_fts WHERE episodes_fts MATCH '\"shipping\"'").get()
    expect(hit?.['episode_id']).toBe(row?.['id'])
  })
})

describe('durability', () => {
  it('serves the same facts after the plugin is disposed and loaded again from the same file', async () => {
    const home = await tempHome()
    const first = await mount({ dshHome: home })
    const id = await first.memory.remember(write('alice lives in paris', { entities: ['Alice'] }))
    await first.memory.invalidate(await first.memory.remember(write('alice lives in rome')), day(4), 'wrong', owner)
    await first.fiber.dispose()
    const second = await mount({ dshHome: home })
    expect(statements(await second.memory.recall({ resident: alice, text: 'alice lives', limit: 5 }))).toEqual(['alice lives in paris'])
    expect(statements(await second.memory.recall({ resident: alice, text: 'alice lives', limit: 5, asOf: day(2), recordedBy: day(28) })).sort()).toEqual(['alice lives in paris', 'alice lives in rome'])
    expect((await second.memory.listCurrent(alice, { limit: 5 })).items[0]?.id).toBe(id)
  })

  it('refuses to load a file written by a newer schema', async () => {
    const home = await tempHome()
    const first = await mount({ dshHome: home })
    await first.fiber.dispose()
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(home, 'memory', 'memory.sqlite'))
    db.exec('UPDATE meta SET schema_version = 99')
    db.close()
    await expect(mount({ dshHome: home })).rejects.toMatchObject({ code: 'MEMORY_SQLITE_SCHEMA_NEWER' })
  })
})
