import { describe, expect, it } from 'vitest'
import {
  appendHistory, applyReading, BindingInvalidReading, KeyResultId, keyResultProgress, ObjectiveId, weightedProgress,
  type BindingReading, type KeyResult, type KeyResultTarget, type KeyResultView,
} from '../src/index.ts'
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
  const view = (weight: number, progress: number): KeyResultView => ({ ...kr({ kind: 'boolean' }, 0), weight, progress })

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
const ctx = (now: number, startedAt = now, maxHistory = 10) => ({ now, startedAt, maxHistory })

describe('applyReading', () => {
  const target: KeyResultTarget = { kind: 'number', start: 0, goal: 10 }
  const base = kr(target, 0, { state: 'no-data' })

  it('stores a value and appends history', () => {
    const next = applyReading(base, { value: 4, sampledAt: 100 }, ctx(200))
    expect(next).toMatchObject({ current: 4, state: 'ok', lastSampledAt: 100, lastRefreshStartedAt: 200, updatedAt: 200 })
    expect(next?.history).toEqual([{ at: 200, value: 4, state: 'ok', by: 'binding' }])
  })

  it('advances the sample time for an equal value without history, and ignores older samples afterwards', () => {
    const ok = kr(target, 10, { lastSampledAt: 100 })
    const advanced = applyReading(ok, { value: 10, sampledAt: 300 }, ctx(400))
    expect(advanced).toMatchObject({ current: 10, lastSampledAt: 300, history: [] })
    expect(applyReading(advanced!, { value: 1, sampledAt: 200 }, ctx(401))).toBeUndefined()
  })

  it('returns the same object for an equal value at the same sample time and never replaces a value at an equal time', () => {
    const ok = kr(target, 4, { lastSampledAt: 100 })
    expect(applyReading(ok, { value: 4, sampledAt: 100 }, ctx(400))).toBe(ok)
    expect(applyReading(ok, { value: 9, sampledAt: 100 }, ctx(400))).toBeUndefined()
    expect(applyReading(ok, { value: 9, sampledAt: 99 }, ctx(400))).toBeUndefined()
  })

  it('accepts an equal sample time again once the key result is not ok', () => {
    const empty = kr(target, 4, { lastSampledAt: 100, state: 'no-data' })
    expect(applyReading(empty, { value: 4, sampledAt: 100 }, ctx(400))).toMatchObject({ state: 'ok' })
  })

  it('rewrites an equal value when the state was not ok', () => {
    const missing = kr(target, 4, { state: 'source-missing' })
    expect(applyReading(missing, { value: 4, sampledAt: 1 }, ctx(2))).toMatchObject({ state: 'ok' })
  })

  it('marks a missing source and a zero denominator once', () => {
    const ok = kr({ kind: 'task-rate' }, 0.5)
    const missing = applyReading(ok, { missing: true }, ctx(5))
    expect(missing).toMatchObject({ state: 'source-missing', current: 0.5, updatedAt: 5, lastRefreshStartedAt: 5 })
    expect(applyReading(missing!, { missing: true }, ctx(6))).toBe(missing)
    const empty = applyReading(ok, { denominator: 0 }, ctx(7))
    expect(empty).toMatchObject({ state: 'no-data', current: 0.5 })
    expect(applyReading(empty!, { denominator: 0 }, ctx(8))).toBe(empty)
  })

  it('ignores any reading from a refresh that started before the committed one', () => {
    const newer = kr(target, 10, { lastSampledAt: 500, lastRefreshStartedAt: 600 })
    expect(applyReading(newer, { denominator: 0 }, ctx(700, 550))).toBeUndefined()
    expect(applyReading(newer, { missing: true }, ctx(700, 550))).toBeUndefined()
    expect(applyReading(newer, { value: 1, sampledAt: 900 }, ctx(700, 550))).toBeUndefined()
    expect(applyReading(newer, { denominator: 0 }, ctx(700, 600))).toMatchObject({ state: 'no-data' })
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
    expect(applyReading(base, { value: 1e12, sampledAt: 2 + 86_400_000 }, ctx(2))).toMatchObject({ current: 1e12 })
  })
})

describe('progress stays finite', () => {
  it('survives the largest allowed targets and weights', () => {
    const wide = kr({ kind: 'number', start: -1e12, goal: 1e12 }, 1e12)
    expect(keyResultProgress(wide)).toBe(1)
    const view = (weight: number): KeyResultView => ({ ...kr({ kind: 'boolean' }, 1), weight, progress: 1 })
    expect(weightedProgress([view(1e6), view(1e6)])).toBe(1)
    expect(keyResultProgress(kr({ kind: 'task-rate' }, Number.NaN))).toBe(0)
  })
})
