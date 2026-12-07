/** Nightly consolidation: duplicate folding, decay of unused facts, and the cron-driven pass. */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import { alice, bob, day, failure, inspect, mount, owner, tempHome, write } from './support.ts'

const DAY = 86_400_000
const weights = (path: string): Record<string, number> => Object.fromEntries(
  inspect(path).prepare('SELECT statement, recall_weight FROM facts ORDER BY statement').all().map(row => [String(row['statement']), Number(row['recall_weight'])]),
)
const window = (from: number, to: number) => ({ from: day(from), to: day(to) })

describe('duplicate folding', () => {
  it('keeps the earliest-valid duplicate and invalidates the others at their own valid-from', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'm.sqlite' })
    const first = await memory.remember(write('Alice prefers tea', { validFrom: day(1), entities: ['Alice', 'Tea'] }))
    const second = await memory.remember(write('  alice   PREFERS tea ', { validFrom: day(2), entities: ['tea', 'ALICE'] }))
    await memory.remember(write('Alice prefers tea', { validFrom: day(1), entities: ['Alice'] }))
    await memory.remember(write('Alice prefers tea', { validFrom: day(1), entities: ['Alice', 'Tea'], trust: 'untrusted' }))
    await memory.remember(write('Alice prefers coffee', { validFrom: day(1), entities: ['Alice', 'Tea'] }))
    const report = await memory.consolidate(alice, window(9, 11))
    expect(report).toEqual({ resident: alice, window: window(9, 11), merged: 1, invalidated: [], decayed: 0 })
    expect(report.selfSummary).toBeUndefined()
    const row = inspect(join(home, 'm.sqlite')).prepare('SELECT invalid_at, invalidated_by, invalid_reason FROM facts WHERE id = ?').get(second)
    expect(row).toMatchObject({ invalid_at: day(2).getTime(), invalidated_by: 'system:consolidation', invalid_reason: `merged into ${first}` })
    const survivors = (await memory.listCurrent(alice, { limit: 10 })).items
    expect(survivors).toHaveLength(4)
    expect(survivors.map(item => item.id)).toContain(first)
    expect(await memory.recall({ resident: alice, text: 'prefers tea', entities: ['tea'], limit: 10, asOf: day(2), recordedBy: day(28) })).not.toEqual([])
    expect((await memory.recall({ resident: alice, text: 'prefers tea', limit: 10, asOf: day(3), recordedBy: day(28) })).map(item => item.id)).not.toContain(second)
  })

  it('examines a group when any member was created inside the window, and ignores groups created outside it', async () => {
    const { memory, clock } = await mount()
    clock.set(day(5))
    const early = await memory.remember(write('old duplicate'))
    clock.set(day(10))
    await memory.remember(write('old duplicate'))
    clock.set(day(11))
    await memory.remember(write('stale one', { validFrom: day(2) }))
    await memory.remember(write('stale one', { validFrom: day(3) }))
    expect((await memory.consolidate(alice, window(20, 30))).merged).toBe(0)
    const report = await memory.consolidate(alice, { from: day(9), to: day(10, 12) })
    expect(report.merged).toBe(1)
    const items = (await memory.listCurrent(alice, { limit: 10 })).items
    expect(items.map(item => item.id)).toContain(early)
    expect(items.map(item => item.statement).sort()).toEqual(['old duplicate', 'stale one', 'stale one'])
  })

  it('never merges facts of different residents', async () => {
    const { memory } = await mount()
    await memory.remember(write('shared words'))
    await memory.remember(write('shared words', { resident: bob }))
    expect((await memory.consolidate(alice, window(9, 11))).merged).toBe(0)
    expect((await memory.consolidate(bob, window(9, 11))).merged).toBe(0)
  })

  it('does not examine facts that are already invalidated', async () => {
    const { memory } = await mount()
    const dead = await memory.remember(write('dup fact'))
    await memory.invalidate(dead, day(5), 'wrong', owner)
    await memory.remember(write('dup fact'))
    expect((await memory.consolidate(alice, window(9, 11))).merged).toBe(0)
  })

  it('rejects an empty, reversed, or invalid window', async () => {
    const { memory } = await mount()
    expect(await failure(() => memory.consolidate(alice, window(5, 5)))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
    expect(await failure(() => memory.consolidate(alice, window(6, 5)))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
    expect(await failure(() => memory.consolidate(alice, { from: new Date(Number.NaN), to: day(5) }))).toEqual(['MEMORY_INVALID_REQUEST', undefined])
  })
})

describe('decay', () => {
  it('multiplies the weight of old unused facts down to the floor and then stops counting them', async () => {
    const home = await tempHome()
    const { memory, clock } = await mount({ dshHome: home, path: 'm.sqlite', decayAfterDays: 30 })
    const path = join(home, 'm.sqlite')
    clock.set(day(1))
    await memory.remember(write('old unused fact'))
    const passes: number[] = []
    for (let pass = 0; pass < 5; pass += 1) passes.push((await memory.consolidate(alice, window(1, 40 + pass))).decayed)
    expect(passes).toEqual([1, 1, 1, 1, 0])
    expect(weights(path)['old unused fact']).toBeCloseTo(0.1)
  })

  it('decays a fact at most once per interval however often passes run', async () => {
    const home = await tempHome()
    const { memory, clock } = await mount({ dshHome: home, path: 'm.sqlite', decayAfterDays: 30, decayIntervalHours: 24 })
    const path = join(home, 'm.sqlite')
    clock.set(day(1))
    await memory.remember(write('old unused fact'))
    const hourly = async (hour: number) => (await memory.consolidate(alice, { from: day(1), to: day(40, hour) })).decayed
    expect([await hourly(0), await hourly(1), await hourly(12), await hourly(23)]).toEqual([1, 0, 0, 0])
    expect(weights(path)['old unused fact']).toBeCloseTo(0.5)
    expect((await memory.consolidate(alice, window(1, 41))).decayed).toBe(1)
    expect(weights(path)['old unused fact']).toBeCloseTo(0.25)
  })

  it('spares facts that are recent, recently recalled, or already invalid', async () => {
    const home = await tempHome()
    const { memory, clock } = await mount({ dshHome: home, path: 'm.sqlite', decayAfterDays: 30 })
    const path = join(home, 'm.sqlite')
    clock.set(day(1))
    await memory.remember(write('recalled fact'))
    await memory.remember(write('withdrawn fact'))
    await memory.remember(write('forgotten fact'))
    clock.set(day(35))
    await memory.remember(write('recent fact'))
    expect((await memory.recall({ resident: alice, text: 'recalled fact', limit: 1 })).length).toBe(1)
    const withdrawn = (await memory.listCurrent(alice, { limit: 10 })).items.find(item => item.statement === 'withdrawn fact')!
    await memory.invalidate(withdrawn.id, day(30), 'wrong', owner)
    const report = await memory.consolidate(alice, window(1, 40))
    expect(report.decayed).toBe(1)
    expect(weights(path)).toEqual({ 'recalled fact': 1, 'withdrawn fact': 1, 'forgotten fact': 0.5, 'recent fact': 1 })
  })

  it('ranks a decayed fact below an equally relevant one', async () => {
    const { memory, clock } = await mount({ decayAfterDays: 30 })
    clock.set(day(1))
    await memory.remember(write('standing order alpha', { validFrom: day(1) }))
    clock.set(day(36))
    await memory.remember(write('standing order bravo', { validFrom: day(1) }))
    await memory.consolidate(alice, { from: day(1), to: day(40) })
    expect(statements(await memory.recall({ resident: alice, text: 'standing order', limit: 5 }))).toEqual(['standing order bravo', 'standing order alpha'])
  })
})

const statements = (items: readonly { statement: string }[]): string[] => items.map(item => item.statement)

describe('nightly pass', () => {
  async function nightly() {
    const mounted = await mount()
    const calls: Array<[ResidentId, Date, Date]> = []
    const original = mounted.memory.consolidate.bind(mounted.memory)
    const spy = vi.spyOn(mounted.memory, 'consolidate').mockImplementation(async (resident, window) => {
      calls.push([resident, window.from, window.to])
      return original(resident, window)
    })
    /** Advance the clock and wait until the job has finished and armed the next night. */
    const pass = async (ms: number): Promise<void> => {
      const rearmed = mounted.clock.nextTimer()
      mounted.clock.advance(ms)
      await rearmed
    }
    return { ...mounted, calls, spy, pass }
  }

  it('consolidates every resident at the cron time with a window that continues from the previous pass', async () => {
    const { memory, calls, pass } = await nightly()
    await memory.remember(write('nightly duplicate'))
    await memory.remember(write('nightly duplicate'))
    await memory.remember(write('bob duplicate', { resident: bob }))
    await memory.remember(write('bob duplicate', { resident: bob }))
    await pass(3 * 3_600_000)
    expect(calls).toEqual([[alice, new Date(0), day(10, 3)], [bob, new Date(0), day(10, 3)]])
    expect((await memory.listCurrent(alice, { limit: 5 })).items).toHaveLength(1)
    expect((await memory.listCurrent(bob, { limit: 5 })).items).toHaveLength(1)
    await pass(DAY)
    expect(calls.slice(2)).toEqual([[alice, day(10, 3), day(11, 3)], [bob, day(10, 3), day(11, 3)]])
  })

  it('logs a resident that fails and still consolidates the others', async () => {
    const { memory, ctx, calls, spy, pass } = await nightly()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    await memory.remember(write('alice fact'))
    await memory.remember(write('bob fact', { resident: bob }))
    spy.mockRejectedValueOnce(new Error('disk full'))
    await pass(3 * 3_600_000)
    expect(calls.map(call => call[0])).toEqual([bob])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('resident "alice" failed: Error: disk full'))
  })

  it('reports a pass that cannot list residents and keeps the schedule', async () => {
    const home = await tempHome()
    const { ctx, memory, clock } = await mount({ dshHome: home, path: 'm.sqlite' })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    await memory.remember(write('alice fact'))
    const other = new DatabaseSync(join(home, 'm.sqlite'))
    other.exec('ALTER TABLE facts RENAME TO facts_moved')
    const rearmed = clock.nextTimer()
    clock.advance(3 * 3_600_000)
    await rearmed
    other.close()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('nightly consolidation failed'))
    expect(clock.pendingTimers()).toBe(1)
  })

  it('does nothing when no resident has facts', async () => {
    const { spy, pass } = await nightly()
    await pass(3 * 3_600_000)
    expect(spy).not.toHaveBeenCalled()
  })
})
