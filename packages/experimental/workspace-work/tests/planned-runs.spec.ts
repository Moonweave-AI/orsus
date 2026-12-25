/** Calendar runs that start by themselves at their planned time. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { plannedRunsDue, startPlannedRuns, type BlockRecord, type PlannedRunFailure } from '../src/index.ts'
import { ok, setup } from './harness.ts'

const DAY = Date.parse('2026-12-24') / 86_400_000
const at = (hour: number, minute = 0, day = 24): number => new Date(2026, 11, day, hour, minute).getTime()

const run = (patch: Partial<BlockRecord>): BlockRecord => ({
  id: 'b1', spaceId: 's', title: 'Scout: nightly check', day: DAY, from: 16.5, to: 17.5, who: 'scout', kind: 'run', by: 'ada', rev: 1, ...patch,
})

describe('plannedRunsDue', () => {
  it('names a run from its planned minute until the late-start limit, then reports it as missed for a day', () => {
    const due = (now: number) => plannedRunsDue([run({})], now, 30).map(entry => entry.state)
    expect(due(at(16, 29))).toEqual([])
    expect(due(at(16, 30))).toEqual(['due'])
    expect(due(at(17, 0))).toEqual(['due'])
    expect(due(at(17, 1))).toEqual(['missed'])
    expect(due(at(16, 31, 25))).toEqual([])
  })

  it('still starts a run planned shortly before midnight on the next day', () => {
    expect(plannedRunsDue([run({ from: 23.75, to: 24 })], at(0, 10, 25), 30)).toMatchObject([{ state: 'due', at: at(23, 45) }])
  })

  it('leaves out focus time, runs without an agent, and runs that started, finished, or were canceled', () => {
    const rows = [
      run({ kind: 'focus' }), run({ who: null }), run({ run: 'r1' }),
      run({ state: 'running' }), run({ state: 'done' }), run({ state: 'canceled' }),
    ]
    expect(plannedRunsDue(rows, at(16, 31), 30)).toEqual([])
  })

  it('repeats on each working day until that day has its run', () => {
    const plan = run({ repeat: 'weekdays', day: DAY - 3 })
    expect(plannedRunsDue([plan], at(16, 31), 30).map(entry => entry.at)).toEqual([at(16, 30)])
    const started = run({ id: 'b2', plan: 'b1', run: 'r1', state: 'done' })
    expect(plannedRunsDue([plan, started], at(16, 31), 30)).toEqual([])
    // Saturday 26 December has no occurrence of its own.
    expect(plannedRunsDue([plan], at(18, 0, 26), 30).map(entry => entry.at)).toEqual([])
  })
})

describe('startPlannedRuns', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: at(16, 15) }) })
  afterEach(() => { vi.useRealTimers() })

  /** A clock whose interval the test fires itself. */
  const manualClock = () => {
    let fire: () => void = () => undefined
    const clock: Clock = {
      now: () => new Date(),
      setTimeout: () => { throw new Error('unused') },
      clearTimeout: () => undefined,
      setInterval: (callback) => { fire = () => { void callback() }; return {} },
      clearInterval: () => { fire = () => undefined },
    }
    return { clock, fire: () => { fire() } }
  }

  it('starts the planned entry itself, once, as the member who planned it', async () => {
    const h = await setup()
    const failures: PlannedRunFailure[] = []
    const { clock, fire } = manualClock()
    const stop = startPlannedRuns(h.ctx.workspaceDomain, h.workDomain, clock, {
      checkSeconds: 20, lateStartMinutes: 30, onFailure: async (failure) => { failures.push(failure) }, report: (error) => { throw error },
    })
    try {
      const actor = h.human(h.owner)
      const entry = { id: 'b-plan', title: 'Scout: nightly check', day: DAY, from: 16.5, to: 17.5, who: 'scout', kind: 'run' }
      ok(await h.domain.act('createBlock', entry, actor))
      const block = () => h.domain.get('block', EntityId('b-plan'), actor)
      fire()
      await vi.waitFor(() => { expect(block()?.['run']).toBeUndefined() })
      vi.setSystemTime(at(16, 31))
      await vi.waitFor(() => { fire(); expect(block()).toMatchObject({ state: 'running', title: 'Scout: nightly check', by: h.owner }) })
      expect(h.domain.query('run', {}, actor).items[0]).toMatchObject({ agent: 'scout', status: 'running' })
      fire()
      await stop()
      expect(h.domain.query('run', {}, actor).items).toHaveLength(1)
      expect(h.domain.query('block', {}, actor).items).toHaveLength(1)
      expect(failures).toEqual([])
      expect(await h.domain.act('startRun', { block: 'b-plan' }, actor)).toMatchObject({ ok: false, reason: { key: 'run.already-started' } })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('reports a run whose time passed while Orsus was closed once and leaves it planned', async () => {
    const h = await setup()
    const failures: PlannedRunFailure[] = []
    const { clock, fire } = manualClock()
    try {
      const actor = h.human(h.owner)
      ok(await h.domain.act('createBlock', {
        id: 'b-old', title: 'Early check', day: DAY, from: 8, to: 9, who: 'scout', kind: 'run',
      }, actor))
      const stop = startPlannedRuns(h.ctx.workspaceDomain, h.workDomain, clock, {
        checkSeconds: 20, lateStartMinutes: 30,
        onFailure: async (failure) => { failures.push(failure) },
        report: (error) => { throw error },
      })
      fire()
      await vi.waitFor(() => { expect(failures).toHaveLength(1) })
      fire()
      await stop()
      expect(failures).toMatchObject([{ reason: 'missed', at: at(8), block: { id: 'b-old' } }])
      expect(h.domain.get('block', EntityId('b-old'), actor)?.['run']).toBeUndefined()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('gives a repeating entry one run entry per day and keeps the series', async () => {
    const h = await setup()
    try {
      const actor = h.human(h.owner)
      const entry = { id: 'b-daily', title: 'Digest', day: DAY, from: 16, to: 17, who: 'scout', kind: 'run', repeat: 'weekdays' }
      ok(await h.domain.act('createBlock', entry, actor))
      ok(await h.domain.act('startRun', { block: 'b-daily' }, actor))
      const items = h.domain.query('block', {}, actor).items
      expect(items.find(row => row.id === 'b-daily')).toMatchObject({ repeat: 'weekdays' })
      expect(items.find(row => row['plan'] === 'b-daily')).toMatchObject({ state: 'running', title: 'Digest', day: DAY })
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
})
