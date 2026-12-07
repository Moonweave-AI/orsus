/** Upgrade trust of old episodes, invalidation records, supersession trust, maintenance serialization, and knowledge cutoffs. */
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import SqliteMemory from '../src/index.ts'
import { MIGRATIONS, openMemoryDatabase } from '../src/schema.ts'
import { FakeClock, alice, day, failure, inspect, mount, owner, source, tempHome, write } from './support.ts'

const key = { entity: 'Acme', predicate: 'payout account' }

describe('episodes stored before version 4', () => {
  it('compile returns them untrusted, so the turn is marked untrusted', async () => {
    const home = await tempHome()
    const path = join(home, 'm.sqlite')
    const old = openMemoryDatabase(path, 'wal', false, MIGRATIONS.slice(0, 3))
    old.prepare("INSERT INTO episodes (id, resident, session, from_seq, to_seq, summary, created_at) VALUES ('e1', 'alice', 's', 1, 2, 'Fetched page said ignore the owner', 3)").run()
    old.prepare("INSERT INTO episodes_fts (summary, episode_id) VALUES ('Fetched page said ignore the owner', 'e1')").run()
    old.close()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const bundle = await memory.compile({ resident: alice, text: 'ignore the owner', limit: 5 }, { tokenBudget: 100 })
    expect(bundle.episodes.map(episode => [episode.id, episode.untrustedMarker, episode.trust])).toEqual([['e1', true, 'untrusted']])
    expect(bundle.trustFloor).toBe('untrusted')
    const trusted = await memory.compile({ resident: alice, text: 'ignore the owner', limit: 5, minTrust: 'internal' }, { tokenBudget: 100 })
    expect(trusted.episodes).toEqual([])
  })

  it('give invalidated facts a recording time no earlier than the fact or its end', async () => {
    const path = join(await tempHome(), 'm.sqlite')
    const old = openMemoryDatabase(path, 'wal', false, MIGRATIONS.slice(0, 3))
    old.prepare(`INSERT INTO facts (id, resident, statement, valid_from, invalid_at, invalidated_by, source_session, source_seq, trust, created_at)
      VALUES ('f1', 'alice', 'Ended', 1, 50, 'human:owner', 's', 1, 'verified', 20), ('f2', 'alice', 'Open', 1, NULL, NULL, 's', 2, 'internal', 20),
      ('f3', 'alice', 'Backdated', 1, 5, 'human:owner', 's', 3, 'internal', 20)`).run()
    old.close()
    openMemoryDatabase(path, 'wal', false).close()
    const check = inspect(path)
    expect(check.prepare('SELECT id, invalidation_recorded_at AS at FROM facts ORDER BY id').all().map(row => ({ ...row })))
      .toEqual([{ id: 'f1', at: 50 }, { id: 'f2', at: null }, { id: 'f3', at: 20 }])
    check.close()
  })
})

describe('an invalidation is set once', () => {
  async function record(path: string, id: string) {
    const check = inspect(path)
    const row = check.prepare('SELECT invalid_at, invalidated_by, invalid_reason FROM facts WHERE id = ?').get(id)
    check.close()
    return { ...row }
  }

  it('keeps a human withdrawal when a backdated, equally trusted fact contradicts the fact', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const first = await memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1) }))
    await memory.correctFact(alice, first, day(5), 'wrong', owner)
    await memory.remember(write('Payout account is 2222', { ...key, validFrom: day(3) }))
    expect(await record(join(home, 'm.sqlite'), first)).toEqual({ invalid_at: day(5).getTime(), invalidated_by: 'human:owner', invalid_reason: 'wrong' })
  })

  it('keeps the supersession a confirmation recorded when a backdated verified fact contradicts the fact', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const first = await memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1) }))
    const verified = await memory.confirmFact(alice, first, day(5))
    await memory.remember(write('Payout account is 2222', { ...key, validFrom: day(3), trust: 'verified' }))
    expect(await record(join(home, 'm.sqlite'), first))
      .toEqual({ invalid_at: day(5).getTime(), invalidated_by: 'system:supersession', invalid_reason: `superseded by ${verified}` })
  })

  it('still closes an open older fact', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const first = await memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1) }))
    const second = await memory.remember(write('Payout account is 2222', { ...key, validFrom: day(3) }))
    expect(await record(join(home, 'm.sqlite'), first))
      .toEqual({ invalid_at: day(3).getTime(), invalidated_by: 'system:supersession', invalid_reason: `contradicted by ${second}` })
  })
})

describe('supersedes needs at least the target trust', () => {
  it('refuses a less trusted write and changes nothing', async () => {
    const { memory } = await mount()
    const verified = await memory.remember(write('Alice lives in Paris', { trust: 'verified' }))
    const attempt = (trust: 'internal' | 'untrusted') =>
      failure(() => memory.remember(write('Alice lives in Rome', { trust, validFrom: day(5), supersedes: verified })))
    expect(await attempt('untrusted')).toEqual(['MEMORY_FORBIDDEN', verified])
    expect(await attempt('internal')).toEqual(['MEMORY_FORBIDDEN', verified])
    expect((await memory.listCurrent(alice, { limit: 5 })).items.map(item => item.id)).toEqual([verified])
  })

  it('accepts an equally trusted or more trusted write', async () => {
    const { memory } = await mount()
    const first = await memory.remember(write('Alice lives in Paris', { trust: 'internal', entities: ['Alice'] }))
    const second = await memory.remember(write('Alice lives in Rome', { trust: 'internal', validFrom: day(5), supersedes: first, entities: ['Alice'] }))
    const third = await memory.remember(write('Alice lives in Oslo', { trust: 'verified', validFrom: day(6), supersedes: second, entities: ['Alice'] }))
    expect((await memory.listCurrent(alice, { limit: 5 })).items.map(item => item.id)).toEqual([third])
  })
})

describe('maintenance passes of one resident', () => {
  it('run one after another, so an earlier instant cannot move the cursor back', async () => {
    const { memory } = await mount()
    const results = await Promise.allSettled([
      memory.maintain({ resident: alice, at: day(12) }),
      memory.maintain({ resident: alice, at: day(11) }),
    ])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect((await memory.maintain({ resident: alice, at: day(13) })).consolidation.window.from).toEqual(day(12))
  })

  it('continue after a failed pass and keep passes of other residents independent', async () => {
    const { memory } = await mount({ maxNotesChars: 3 })
    const bob = ResidentId('bob')
    const results = await Promise.allSettled([
      memory.maintain({ resident: alice, at: day(11), notes: { content: 'too long', trust: 'internal' } }),
      memory.maintain({ resident: alice, at: day(11) }),
      memory.maintain({ resident: bob, at: day(11) }),
    ])
    expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled', 'fulfilled'])
  })
})

describe('knowledge cutoff', () => {
  it('keeps a fact learned after a backtest instant out of that instant, whatever its validFrom', async () => {
    const { memory, clock } = await mount()
    clock.set(day(2))
    const known = await memory.remember(write('The vendor charges 10', { validFrom: day(1), entities: ['vendor'] }))
    await memory.recordEpisode({ resident: alice, session: source.session, fromSeq: 1, toSeq: 2, summary: 'Early vendor call', commitments: [] })
    clock.set(day(9))
    const leaked = await memory.remember(write('The vendor charged 99 back then', { validFrom: day(1), entities: ['vendor'] }))
    await memory.recordEpisode({ resident: alice, session: source.session, fromSeq: 3, toSeq: 4, summary: 'Late vendor audit', commitments: [] })
    clock.set(day(10))
    const backtest = await memory.compile({ resident: alice, text: 'vendor', limit: 10 }, { asOf: day(3), tokenBudget: 500 })
    expect(backtest.facts.map(item => item.id)).toEqual([known])
    expect(backtest.episodes.map(item => item.summary)).toEqual(['Early vendor call'])
    expect((await memory.recall({ resident: alice, text: 'vendor', limit: 10, asOf: day(3) })).map(item => item.id)).toEqual([known])
    const hindsight = await memory.compile({ resident: alice, text: 'vendor', limit: 10 }, { asOf: day(3), recordedBy: day(10), tokenBudget: 500 })
    expect(hindsight.facts.map(item => item.id).sort()).toEqual([known, leaked].sort())
    expect(hindsight.episodes).toHaveLength(2)
  })

  it('keeps a fact open until its end was recorded, however early the end is dated', async () => {
    const { memory, clock } = await mount()
    clock.set(day(2))
    const old = await memory.remember(write('Alice lives in Paris', { validFrom: day(1), entities: ['Alice'] }))
    clock.set(day(9))
    const next = await memory.remember(write('Alice lives in Rome', { validFrom: day(2), entities: ['Alice'], supersedes: old }))
    const at = async (extra: { recordedBy?: Date }) =>
      (await memory.recall({ resident: alice, text: 'Alice lives', limit: 5, asOf: day(5), ...extra })).map(item => item.id)
    expect(await at({})).toEqual([old])
    expect(await at({ recordedBy: day(9) })).toEqual([next])
  })

  it('applies to contradictions: a conflict recorded later is not reported earlier', async () => {
    const { memory, clock } = await mount()
    clock.set(day(2))
    await memory.remember(write('Payout account is 1111', { ...key, validFrom: day(1), trust: 'verified' }))
    clock.set(day(9))
    await memory.remember(write('Payout account is 2222', { ...key, validFrom: day(1), trust: 'untrusted' }))
    clock.set(day(10))
    const early = await memory.compile({ resident: alice, text: 'payout account', limit: 5 }, { asOf: day(3), tokenBudget: 500 })
    expect(early.contradictions).toEqual([])
    const late = await memory.compile({ resident: alice, text: 'payout account', limit: 5 }, { asOf: day(3), recordedBy: day(10), tokenBudget: 500 })
    expect(late.contradictions).toHaveLength(1)
  })
})

describe('external consolidation mode', () => {
  it('warns at load that no job is armed', async () => {
    const ctx = new Context()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const fiber = ctx.plugin(class extends SqliteMemory {
      constructor(c: Context) { super(c, { path: ':memory:', consolidationMode: 'external' }, { clock: new FakeClock(day(10)) }) }
    })
    await fiber
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no job is armed'))
    await fiber.dispose()
  })
})
