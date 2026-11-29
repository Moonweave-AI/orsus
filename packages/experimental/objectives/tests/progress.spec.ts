import { describe, expect, it } from 'vitest'
import {
  appendHistory, applyReading, BindingInvalidReading, KeyResultId, keyResultProgress, ObjectiveId, weightedProgress,
  type BindingReading, type KeyResult, type KeyResultTarget, type KeyResultView,
} from '../src/index.ts'
import { MAX_SAMPLE_SKEW_MS } from '../src/types.ts'
import { ada } from './harness.ts'

function kr(target: KeyResultTarget, current: number, patch: Partial<KeyResult> = {}): KeyResult {
  return {
    id: KeyResultId('kr'), objectiveId: ObjectiveId('o'), title: 't', target, weight: 1, binding: { kind: 'manual' }, current,
    state: 'ok', setBy: ada, history: [], createdAt: 1, updatedAt: 1, ...patch,
  }
}

describe('keyResultProgress', () => {
  it('moves from start to goal and clamps', () => {
    const target: KeyResultTarget = { kind: 'number', start: 10, goal: 110 }
    expect(keyResultProgress(kr(target, 60))).toBe(0.5)
    expect(keyResultProgress(kr(target, -5))).toBe(0)
    expect(keyResultProgress(kr(target, 500))).toBe(1)
  })

  it('handles a goal below the start', () => {
    const target: KeyResultTarget = { kind: 'number', start: 100, goal: 0 }
    expect(keyResultProgress(kr(target, 25))).toBe(0.75)
    expect(keyResultProgress(kr(target, 200))).toBe(0)
  })

  it('treats start equal to goal as complete only at the goal, without dividing by zero', () => {
    const target: KeyResultTarget = { kind: 'currency', start: 5, goal: 5, currency: 'USD' }
    expect(keyResultProgress(kr(target, 4))).toBe(0)
    expect(keyResultProgress(kr(target, 5))).toBe(1)
    expect(keyResultProgress(kr(target, 6))).toBe(1)
  })

  it('is 0 or 1 for booleans and the clamped reading for task rates', () => {
    expect(keyResultProgress(kr({ kind: 'boolean' }, 0))).toBe(0)
    expect(keyResultProgress(kr({ kind: 'boolean' }, 1))).toBe(1)
    expect(keyResultProgress(kr({ kind: 'task-rate' }, 0.4))).toBe(0.4)
    expect(keyResultProgress(kr({ kind: 'task-rate' }, 7))).toBe(1)
    expect(keyResultProgress(kr({ kind: 'task-rate' }, -1))).toBe(0)
  })

  it('is 0 without data whatever the stored value', () => {
    expect(keyResultProgress(kr({ kind: 'task-rate' }, 0.9, { state: 'no-data' }))).toBe(0)
  })

  it('keeps the last progress when the source is missing', () => {
    expect(keyResultProgress(kr({ kind: 'task-rate' }, 0.9, { state: 'source-missing' }))).toBe(0.9)
  })
})

describe('weightedProgress', () => {
  const view = (weight: number, progress: number): KeyResultView => ({ ...kr({ kind: 'boolean' }, 0), weight, progress, lastChange: { at: 0, by: 'binding' } })

  it('weights the mean and is 0 for no key results', () => {
    expect(weightedProgress([view(1, 1), view(3, 0)])).toBe(0.25)
    expect(weightedProgress([])).toBe(0)
  })
})

describe('appendHistory', () => {
  it('keeps the newest points', () => {
    const point = (at: number) => ({ at, value: at, state: 'ok' as const, by: 'binding' as const })
    expect(appendHistory([point(1), point(2)], point(3), 2).map(p => p.at)).toEqual([2, 3])
  })
})

const bad = (json: string): BindingReading => JSON.parse(json) as BindingReading
const ctx = (now: number, startedAt = now, startedSeq = 1, maxHistory = 10) => ({ now, startedAt, startedSeq, maxHistory })

describe('applyReading', () => {
  const target: KeyResultTarget = { kind: 'number', start: 0, goal: 10 }
  const base = kr(target, 0, { state: 'no-data' })

  it('stores a value and appends history', () => {
    const applied = applyReading(base, { value: 4, sampledAt: 100 }, ctx(200))
    expect(applied?.changed).toBe(true)
    expect(applied?.next).toMatchObject({
      current: 4, state: 'ok', lastSampledAt: 100, lastRefreshStartedAt: 200, lastRefreshSeq: 1, updatedAt: 200,
    })
    expect(applied?.next.history).toEqual([{ at: 200, value: 4, state: 'ok', by: 'binding' }])
  })

  it('advances the sample time for an equal value without history, and ignores older samples afterwards', () => {
    const ok = kr(target, 10, { lastSampledAt: 100 })
    const advanced = applyReading(ok, { value: 10, sampledAt: 300 }, ctx(400))
    expect(advanced?.changed).toBe(false)
    expect(advanced?.next).toMatchObject({ current: 10, lastSampledAt: 300, history: [] })
    expect(applyReading(advanced!.next, { value: 1, sampledAt: 200 }, ctx(401, 401, 2))).toMatchObject({
      changed: false, next: { current: 10, lastSampledAt: 300 },
    })
  })

  it('still advances the refresh stamp for an identical value and sample time, and never replaces a value at an equal time', () => {
    const ok = kr(target, 4, { lastSampledAt: 100, lastRefreshStartedAt: 50, lastRefreshSeq: 1 })
    const same = applyReading(ok, { value: 4, sampledAt: 100 }, ctx(400, 300, 2))
    expect(same).toMatchObject({ changed: false, next: { lastRefreshStartedAt: 300, lastRefreshSeq: 2, updatedAt: 1 } })
    expect(applyReading(ok, { value: 9, sampledAt: 100 }, ctx(400, 310, 3))).toMatchObject({
      changed: false, next: { current: 4, lastRefreshStartedAt: 310, lastRefreshSeq: 3 },
    })
    expect(applyReading(ok, { value: 9, sampledAt: 99 }, ctx(400, 320, 4))).toMatchObject({
      changed: false, next: { current: 4, lastRefreshStartedAt: 320, lastRefreshSeq: 4 },
    })
  })

  it('accepts an equal sample time again once the key result is not ok', () => {
    const empty = kr(target, 4, { lastSampledAt: 100, state: 'no-data' })
    expect(applyReading(empty, { value: 4, sampledAt: 100 }, ctx(400))?.next).toMatchObject({ state: 'ok' })
  })

  it('rewrites an equal value when the state was not ok', () => {
    const missing = kr(target, 4, { state: 'source-missing' })
    expect(applyReading(missing, { value: 4, sampledAt: 1 }, ctx(2))).toMatchObject({ changed: true, next: { state: 'ok' } })
  })

  it('marks a missing source and a zero denominator, and advances the stamp when the state already holds', () => {
    const ok = kr({ kind: 'task-rate' }, 0.5)
    const missing = applyReading(ok, { missing: true }, ctx(5))
    expect(missing).toMatchObject({ changed: true, next: { state: 'source-missing', current: 0.5, updatedAt: 5 } })
    const again = applyReading(missing!.next, { missing: true }, ctx(9, 9, 2))
    expect(again).toMatchObject({ changed: false, next: { lastRefreshStartedAt: 9, lastRefreshSeq: 2, updatedAt: 5 } })
    const empty = applyReading(ok, { denominator: 0 }, ctx(7))
    expect(empty).toMatchObject({ changed: true, next: { state: 'no-data', current: 0.5 } })
    const emptyAgain = applyReading(empty!.next, { denominator: 0 }, ctx(11, 11, 2))
    expect(emptyAgain).toMatchObject({ changed: false, next: { lastRefreshStartedAt: 11, lastRefreshSeq: 2 } })
  })

  it('lets a refresh that confirmed the same state block an older refresh', () => {
    const held = kr(target, 4, { state: 'source-missing', lastRefreshStartedAt: 100, lastRefreshSeq: 1 })
    const confirmed = applyReading(held, { missing: true }, ctx(310, 300, 2))
    expect(applyReading(confirmed!.next, { value: 1, sampledAt: 80 }, ctx(320, 150, 1))).toBeUndefined()
  })

  it('advances the stamp for a dropped sample, so an older refresh cannot rewrite the state afterwards', () => {
    const stored = kr(target, 10, { lastSampledAt: 200, lastRefreshStartedAt: 100, lastRefreshSeq: 1 })
    const dropped = applyReading(stored, { value: 10, sampledAt: 80 }, ctx(310, 300, 3))
    expect(dropped?.next).toMatchObject({ lastRefreshStartedAt: 300, lastRefreshSeq: 3 })
    expect(applyReading(dropped!.next, { missing: true }, ctx(320, 150, 2))).toBeUndefined()
    const conflicting = applyReading(stored, { value: 9, sampledAt: 200 }, ctx(310, 300, 3))
    expect(conflicting?.next).toMatchObject({ current: 10, lastRefreshStartedAt: 300 })
    expect(applyReading(conflicting!.next, { denominator: 0 }, ctx(320, 150, 2))).toBeUndefined()
  })

  it('distrusts a stored start later than the clock and resets it', () => {
    const parked = kr(target, 10, { lastRefreshStartedAt: 20_000, lastRefreshSeq: 9 })
    const reset = applyReading(parked, { denominator: 0 }, ctx(15_000, 16_000, 1))
    expect(reset?.next).toMatchObject({ state: 'no-data', lastRefreshStartedAt: 15_000, lastRefreshSeq: 1 })
  })

  it('checks the sample time against the later of the write time and the refresh start', () => {
    expect(applyReading(base, { value: 1, sampledAt: 100 + MAX_SAMPLE_SKEW_MS }, ctx(0, 100, 1))?.next).toMatchObject({ state: 'ok' })
  })

  it('ignores any reading from a refresh that started before the committed one, ordering ties by start sequence', () => {
    const newer = kr(target, 10, { lastSampledAt: 500, lastRefreshStartedAt: 600, lastRefreshSeq: 5 })
    expect(applyReading(newer, { denominator: 0 }, ctx(700, 550, 9))).toBeUndefined()
    expect(applyReading(newer, { missing: true }, ctx(700, 550, 9))).toBeUndefined()
    expect(applyReading(newer, { value: 1, sampledAt: 900 }, ctx(700, 550, 9))).toBeUndefined()
    expect(applyReading(newer, { denominator: 0 }, ctx(700, 600, 4))).toBeUndefined()
    expect(applyReading(newer, { denominator: 0 }, ctx(700, 600, 6))?.next).toMatchObject({ state: 'no-data' })
    const legacy = kr(target, 10, { lastRefreshStartedAt: 600 })
    expect(applyReading(legacy, { denominator: 0 }, ctx(700, 600, 0))?.next).toMatchObject({ state: 'no-data' })
  })

  it('never stores a refresh start later than the write time', () => {
    const applied = applyReading(base, { denominator: 0 }, ctx(100, 5000, 1))
    expect(applied?.next.lastRefreshStartedAt).toBe(100)
    const after = applyReading(applied!.next, { value: 2, sampledAt: 1 }, ctx(110, 110, 2))
    expect(after?.next).toMatchObject({ current: 2, state: 'ok' })
  })

  it('accepts only the exact reading shapes with own properties', () => {
    const shapes = [
      '{"denominator":-1}', '{"denominator":1}', '{"denominator":0,"value":1}', '{"missing":false}', '{"missing":true,"x":1}',
      '{}', '{"value":1}', '{"value":"1","sampledAt":1}', '{"value":1,"sampledAt":"1"}', '{"value":1,"sampledAt":1,"extra":1}',
      '{"value":1,"other":1}',
    ]
    for (const shape of shapes) expect(() => applyReading(base, bad(shape), ctx(2)), shape).toThrow(BindingInvalidReading)
    expect(() => applyReading(base, Object.create({ missing: true }) as BindingReading, ctx(2))).toThrow(BindingInvalidReading)
    expect(() => applyReading(base, Object.create({ denominator: 0 }) as BindingReading, ctx(2))).toThrow(BindingInvalidReading)
  })

  it('rejects non-finite or huge values and unusable or far-future sample times', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e13, -1e13]) {
      expect(() => applyReading(base, { value, sampledAt: 1 }, ctx(2))).toThrow(BindingInvalidReading)
    }
    for (const sampledAt of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER, 2 + 86_400_001]) {
      expect(() => applyReading(base, { value: 1, sampledAt }, ctx(2))).toThrow(BindingInvalidReading)
    }
    expect(applyReading(base, { value: 1e12, sampledAt: 2 + 86_400_000 }, ctx(2))?.next).toMatchObject({ current: 1e12 })
  })
})

describe('progress stays finite', () => {
  it('survives the largest allowed targets and weights', () => {
    const wide = kr({ kind: 'number', start: -1e12, goal: 1e12 }, 1e12)
    expect(keyResultProgress(wide)).toBe(1)
    const view = (weight: number): KeyResultView => ({ ...kr({ kind: 'boolean' }, 1), weight, progress: 1, lastChange: { at: 0, by: 'binding' } })
    expect(weightedProgress([view(1e6), view(1e6)])).toBe(1)
    expect(keyResultProgress(kr({ kind: 'task-rate' }, Number.NaN))).toBe(0)
  })
})
