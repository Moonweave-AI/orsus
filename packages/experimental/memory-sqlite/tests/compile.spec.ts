/** Compiled recall: as-of bundles, trust-ordered contradictions, budget limits, episodes, and recorded use. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/cantilune-session'
import { estimateTokens, type MemoryWrite } from '@moonweaveai/cantilune-experimental-memory'
import { alice, bob, day, inspect, mount, source, tempHome, write } from './support.ts'

const key = { entity: 'Acme', predicate: 'payout account' }
/** Compiles at `asOf`; the cutoff is the clock's day 10 unless `recordedBy` is given, so cases read valid time. */
const compileAt = (memory: Awaited<ReturnType<typeof mount>>['memory'], text: string, extra: { asOf?: Date; recordedBy?: Date; tokenBudget?: number; minTrust?: 'internal' } = {}) =>
  memory.compile({ resident: alice, text, limit: 20, ...extra.minTrust === undefined ? {} : { minTrust: extra.minTrust } },
    {
      tokenBudget: extra.tokenBudget ?? 1000,
      ...extra.asOf === undefined ? {} : { asOf: extra.asOf },
      ...extra.asOf === undefined && extra.recordedBy === undefined ? {} : { recordedBy: extra.recordedBy ?? day(10) },
    })

describe('as-of compile', () => {
  it('returns the facts and episodes that held and existed at the instant, not later ones', async () => {
    const { memory, clock } = await mount()
    clock.set(day(2))
    const old = await memory.remember(write('The deploy window is Tuesday', { validFrom: day(1) }))
    await memory.recordEpisode({ resident: alice, session: SessionId('s1'), fromSeq: 1, toSeq: 3, summary: 'Planned the deploy window', commitments: [] })
    clock.set(day(6))
    await memory.invalidate(old, day(5), 'moved', { kind: 'human', principal: 'owner' })
    const next = await memory.remember(write('The deploy window is Wednesday', { validFrom: day(5) }))
    await memory.recordEpisode({ resident: alice, session: SessionId('s1'), fromSeq: 4, toSeq: 6, summary: 'Moved the deploy window', commitments: [] })
    clock.set(day(10))

    const now = await compileAt(memory, 'deploy window')
    expect(now.facts.map(item => item.id)).toEqual([next])
    expect(now.episodes.map(item => item.summary)).toEqual(expect.arrayContaining(['Planned the deploy window', 'Moved the deploy window']))
    const past = await compileAt(memory, 'deploy window', { asOf: day(3), recordedBy: day(3) })
    expect(past.facts.map(item => item.id)).toEqual([old])
    expect(past.episodes.map(item => item.summary)).toEqual(['Planned the deploy window'])
    const before = await compileAt(memory, 'deploy window', { asOf: day(0), recordedBy: day(0) })
    expect(before).toMatchObject({ facts: [], episodes: [], contradictions: [], trustFloor: 'verified', tokens: 0, omitted: 0 })
  })

  it('refuses a bad budget, limit, or instant and a resident cannot see another resident', async () => {
    const { memory } = await mount()
    await memory.remember(write('Alice only', { resident: alice }))
    await memory.remember(write('Bob only', { resident: bob }))
    await expect(memory.compile({ resident: alice, text: 'x', limit: 1 }, { tokenBudget: 0 })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(memory.compile({ resident: alice, text: 'x', limit: 0 }, { tokenBudget: 5 })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await expect(compileAt(memory, 'only', { asOf: new Date(Number.NaN) })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    expect((await compileAt(memory, 'only')).facts.map(item => item.statement)).toEqual(['Alice only'])
  })

  it('filters by minimum trust and weights untrusted episodes below trusted ones', async () => {
    const { memory } = await mount()
    await memory.remember(write('Internal deploy fact', { trust: 'internal' }))
    await memory.remember(write('Untrusted deploy fact', { trust: 'untrusted' }))
    await memory.recordEpisode({ resident: alice, session: SessionId('s1'), fromSeq: 1, toSeq: 2, summary: 'deploy talk from a fetched page', commitments: [], trust: 'untrusted' })
    await memory.recordEpisode({ resident: alice, session: SessionId('s1'), fromSeq: 3, toSeq: 4, summary: 'deploy talk with the owner', commitments: [] })
    const all = await compileAt(memory, 'deploy talk fact')
    expect(all.episodes.map(item => [item.summary, item.untrustedMarker])).toEqual([['deploy talk with the owner', false], ['deploy talk from a fetched page', true]])
    expect(all.trustFloor).toBe('untrusted')
    const trusted = await compileAt(memory, 'deploy talk fact', { minTrust: 'internal' })
    expect(trusted.facts.map(item => item.statement)).toEqual(['Internal deploy fact'])
    expect(trusted.episodes.map(item => item.untrustedMarker)).toEqual([false])
    expect(trusted.trustFloor).toBe('internal')
  })
})

describe('contradictions by trust', () => {
  async function pair(older: MemoryWrite['trust'], newer: MemoryWrite['trust']) {
    const mounted = await mount()
    const first = await mounted.memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1), trust: older }))
    const second = await mounted.memory.remember(write('Payout account is 2222', { ...key, validFrom: day(2), trust: newer }))
    return { ...mounted, first, second }
  }

  it.each([
    ['higher', 'internal', 'verified'],
    ['equal', 'internal', 'internal'],
    ['higher than untrusted', 'untrusted', 'internal'],
  ] as const)('closes the older fact when the new fact is %s trust', async (_name, older, newer) => {
    const { memory, first, second } = await pair(older, newer)
    const bundle = await compileAt(memory, 'payout account')
    expect(bundle.facts.map(item => item.id)).toEqual([second])
    expect(bundle.contradictions).toEqual([])
    const past = await compileAt(memory, 'payout account', { asOf: day(1, 12) })
    expect(past.facts.map(item => item.id)).toEqual([first])
  })

  it.each([
    ['internal', 'untrusted', 'internal'],
    ['verified', 'internal', 'verified'],
    ['verified', 'untrusted', 'verified'],
  ] as const)('keeps both facts and reports the conflict when the %s older fact meets a newer %s one', async (older, newer, preferredTrust) => {
    const { memory, first, second } = await pair(older, newer)
    const bundle = await compileAt(memory, 'payout account')
    const preferred = preferredTrust === older ? first : second
    expect(bundle.contradictions).toEqual([{ entity: 'Acme', predicate: 'payout account', preferred, facts: [preferred, preferred === first ? second : first] }])
    expect(bundle.facts.map(item => item.id).sort()).toEqual([first, second].sort())
    expect(bundle.trustFloor).toBe(newer)
  })

  it('reports a conflict found only through the key when the newer, weaker fact is the sole text match', async () => {
    const { memory, first, second } = await pair('verified', 'untrusted')
    const bundle = await memory.compile({ resident: alice, text: '2222', entities: [], limit: 5 }, { tokenBudget: 500 })
    expect(bundle.contradictions[0]?.facts).toEqual([first, second])
    expect(bundle.facts.find(item => item.id === first)?.score).toBe(0)
  })

  it('ends a backdated or weaker fact where a newer, at-least-as-trusted fact begins, and leaves a later weaker fact open', async () => {
    const { memory } = await mount()
    const newer = await memory.remember(write('Account is B', { ...key, validFrom: day(5), trust: 'internal' }))
    const backdated = await memory.remember(write('Account is A', { ...key, validFrom: day(2), trust: 'internal' }))
    expect((await compileAt(memory, 'account')).facts.map(item => item.id)).toEqual([newer])
    expect((await compileAt(memory, 'account', { asOf: day(3) })).facts.map(item => item.id)).toEqual([backdated])
    const weak = await memory.remember(write('Account is C', { ...key, validFrom: day(1), trust: 'untrusted' }))
    const bundle = await compileAt(memory, 'account')
    expect(bundle.facts.map(item => item.id)).toEqual([newer])
    expect((await compileAt(memory, 'account', { asOf: day(3) })).facts.map(item => item.id)).toEqual([backdated])
    expect((await compileAt(memory, 'account', { asOf: day(1, 12) })).facts.map(item => item.id)).toEqual([weak])
    const later = await memory.remember(write('Account is D', { ...key, validFrom: day(7), trust: 'untrusted' }))
    const conflict = await compileAt(memory, 'account')
    expect(conflict.contradictions[0]).toMatchObject({ preferred: newer, facts: [newer, later] })
  })

  it('keeps a backdated fact open to the nearest later, at-least-as-trusted start when two later facts exist', async () => {
    const { memory } = await mount()
    const early = await memory.remember(write('Account is E', { ...key, validFrom: day(5), trust: 'internal' }))
    await memory.remember(write('Account is F', { ...key, validFrom: day(7), trust: 'internal' }))
    const backdated = await memory.remember(write('Account is A', { ...key, validFrom: day(2), trust: 'internal' }))
    expect((await compileAt(memory, 'account', { asOf: day(3) })).facts.map(item => item.id)).toEqual([backdated])
    expect((await compileAt(memory, 'account', { asOf: day(6) })).facts.map(item => item.id)).toEqual([early])
  })

  it('scores a text-matching episode above zero when other episodes do not match', async () => {
    const { memory } = await mount()
    const episode = (summary: string, seq: number) =>
      memory.recordEpisode({ resident: alice, session: SessionId('s1'), fromSeq: seq, toSeq: seq + 1, summary, commitments: [] })
    await episode('Reviewed the quarterly budget', 1)
    await episode('Walked the dog', 3)
    await episode('Fixed the printer', 5)
    await episode('Renewed the zebra licence', 7)
    const bundle = await compileAt(memory, 'zebra')
    expect(bundle.episodes.map(item => item.summary)).toEqual(['Renewed the zebra licence'])
    expect(bundle.episodes[0]?.score).toBeGreaterThan(0)
  })

  it('does not close facts that repeat a statement, lack metadata, or belong to another resident or relationship', async () => {
    const { memory } = await mount()
    const same = await memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1) }))
    await memory.remember(write(' payout ACCOUNT is 1111 ', { ...key, validFrom: day(2) }))
    const bare = await memory.remember(write('Payout account is 9999'))
    const other = await memory.remember(write('Owner is Ada', { entity: 'Acme', predicate: 'owner', validFrom: day(2) }))
    const foreign = await memory.remember(write('Payout account is 3333', { ...key, resident: bob, validFrom: day(3) }))
    const current = (await memory.listCurrent(alice, { limit: 10 })).items.map(item => item.id)
    expect(current).toEqual(expect.arrayContaining([same, bare, other]))
    expect(current).toHaveLength(4)
    expect((await memory.listCurrent(bob, { limit: 10 })).items.map(item => item.id)).toEqual([foreign])
  })

  it('skips facts that already ended, never held, or end before the new fact begins', async () => {
    const { memory } = await mount()
    const ended = await memory.remember(write('Account is A', { ...key, validFrom: day(1) }))
    await memory.invalidate(ended, day(2), 'wrong', { kind: 'human', principal: 'owner' })
    const neverHeld = await memory.remember(write('Account is X', { ...key, validFrom: day(3) }))
    await memory.remember(write('Account is Y', { ...key, validFrom: day(3) }))
    const latest = await memory.remember(write('Account is Z', { ...key, validFrom: day(5) }))
    expect((await compileAt(memory, 'account')).facts.map(item => item.id)).toEqual([latest])
    expect((await compileAt(memory, 'account', { asOf: day(1, 12) })).facts.map(item => item.id)).toEqual([ended])
    expect(neverHeld).toBeDefined()
  })

  it('compiles by entity alone when the text has no searchable term', async () => {
    const { memory } = await mount()
    const id = await memory.remember(write('Acme pays on Fridays', { entities: ['Acme'] }))
    const bundle = await memory.compile({ resident: alice, text: '', entities: ['acme'], limit: 5 }, { tokenBudget: 50 })
    expect(bundle.facts.map(item => item.id)).toEqual([id])
    expect(bundle.episodes).toEqual([])
  })

  it('records the closure with the supersession actor and reason', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const first = await memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1) }))
    const second = await memory.remember(write('Payout account is 2222', { ...key, validFrom: day(3) }))
    const db = inspect(join(home, 'm.sqlite'))
    expect({ ...db.prepare('SELECT invalid_at, invalidated_by, invalid_reason FROM facts WHERE id = ?').get(first) })
      .toEqual({ invalid_at: day(3).getTime(), invalidated_by: 'system:supersession', invalid_reason: `contradicted by ${second}` })
    db.close()
  })

  it('applies the same rule to extractions', async () => {
    const { memory } = await mount()
    const first = await memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1) }))
    const receipt = await memory.commitExtraction({
      id: 'x1' as never, episode: { resident: alice, session: source.session, fromSeq: 1, toSeq: 2, summary: 'Account changed', commitments: [] },
      facts: [{ statement: 'Payout account is 2222', entities: [], ...key, validFrom: day(4), trust: 'internal' }],
    })
    expect((await compileAt(memory, 'payout account')).facts.map(item => item.id)).toEqual(receipt.facts)
    expect(receipt.facts).not.toContain(first)
  })
})

describe('token budget', () => {
  const eight = (n: number): string => `Fact ${n}`.padEnd(8, '.')
  async function seeded() {
    const mounted = await mount({ charsPerToken: 4 })
    for (const n of [1, 2, 3]) await mounted.memory.remember(write(`${eight(n)} deploy`, { validFrom: day(n) }))
    return mounted
  }

  it('fits exactly at the sum of the estimates and drops one fact one token below', async () => {
    const { memory } = await seeded()
    const full = await compileAt(memory, 'deploy', { tokenBudget: 100 })
    const cost = full.facts.reduce((sum, item) => sum + estimateTokens(item.statement, 4), 0)
    expect(full).toMatchObject({ tokens: cost, omitted: 0 })
    expect(full.facts).toHaveLength(3)
    const exact = await compileAt(memory, 'deploy', { tokenBudget: cost })
    expect(exact.facts).toHaveLength(3)
    const short = await compileAt(memory, 'deploy', { tokenBudget: cost - 1 })
    expect(short.facts).toHaveLength(2)
    expect([short.tokens <= cost - 1, short.omitted]).toEqual([true, 1])
  })

  it('returns an empty bundle for a budget smaller than any single fact', async () => {
    const { memory } = await seeded()
    expect(await compileAt(memory, 'deploy', { tokenBudget: 1 })).toMatchObject({ facts: [], tokens: 0, omitted: 3, trustFloor: 'verified' })
  })

  it('counts estimated tokens with the configured characters per token', async () => {
    const { memory } = await mount({ charsPerToken: 8 })
    await memory.remember(write('abcdefgh deploy'))
    expect((await compileAt(memory, 'deploy', { tokenBudget: 2 })).tokens).toBe(2)
    expect((await compileAt(memory, 'deploy', { tokenBudget: 1 })).facts).toEqual([])
  })

  it('never splits a contradiction: all members fit together or none is returned', async () => {
    const { memory } = await mount({ charsPerToken: 1 })
    const first = await memory.remember(write('aaaaa', { ...key, validFrom: day(1), trust: 'verified' }))
    const second = await memory.remember(write('bbbbbb', { ...key, validFrom: day(2), trust: 'untrusted' }))
    expect((await compileAt(memory, 'bbbbbb', { tokenBudget: 11 })).facts.map(item => item.id).sort()).toEqual([first, second].sort())
    expect(await compileAt(memory, 'bbbbbb', { tokenBudget: 10 })).toMatchObject({ facts: [], contradictions: [], omitted: 1 })
  })
})

describe('recorded use', () => {
  it('marks only the facts that fit the budget, and nothing when recordUse is false', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite', charsPerToken: 1 })
    const small = await memory.remember(write('deploy a', { validFrom: day(2) }))
    const large = await memory.remember(write('deploy ' + 'b'.repeat(30), { validFrom: day(1) }))
    const db = inspect(join(home, 'm.sqlite'))
    const used = (id: string): unknown => db.prepare('SELECT last_used_at FROM facts WHERE id = ?').get(id)?.['last_used_at']
    await memory.compile({ resident: alice, text: 'deploy', limit: 5, recordUse: false }, { tokenBudget: 10 })
    expect([used(small), used(large)]).toEqual([null, null])
    await memory.compile({ resident: alice, text: 'deploy', limit: 5 }, { tokenBudget: 10 })
    expect([used(small), used(large)]).toEqual([day(10).getTime(), null])
    db.close()
  })
})
