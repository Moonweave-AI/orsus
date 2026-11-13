import { describe, expect, it } from 'vitest'
import {
  appendHistory, applyReading, BindingInvalidReading, KeyResultId, keyResultProgress, ObjectiveId, weightedProgress,
  type KeyResult, type KeyResultTarget, type KeyResultView,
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

describe('applyReading', () => {
  const base = kr({ kind: 'number', start: 0, goal: 10 }, 0, { state: 'no-data' })

  it('stores a value and appends history', () => {
    const next = applyReading(base, { value: 4, sampledAt: 100 }, 200, 10)
    expect(next).toMatchObject({ current: 4, state: 'ok', lastSampledAt: 100, updatedAt: 200 })
    expect(next?.history).toEqual([{ at: 200, value: 4, state: 'ok', by: 'binding' }])
  })

  it('returns the same object for an equal value and ignores older samples', () => {
    const ok = kr({ kind: 'number', start: 0, goal: 10 }, 4, { lastSampledAt: 100 })
    expect(applyReading(ok, { value: 4, sampledAt: 300 }, 400, 10)).toBe(ok)
    expect(applyReading(ok, { value: 9, sampledAt: 99 }, 400, 10)).toBeUndefined()
  })

  it('rewrites an equal value when the state was not ok', () => {
    const missing = kr({ kind: 'number', start: 0, goal: 10 }, 4, { state: 'source-missing' })
    expect(applyReading(missing, { value: 4, sampledAt: 1 }, 2, 10)).toMatchObject({ state: 'ok' })
  })

  it('marks a missing source and a zero denominator once', () => {
    const ok = kr({ kind: 'task-rate' }, 0.5)
    const missing = applyReading(ok, { missing: true }, 5, 10)
    expect(missing).toMatchObject({ state: 'source-missing', current: 0.5, updatedAt: 5 })
    expect(applyReading(missing!, { missing: true }, 6, 10)).toBe(missing)
    const empty = applyReading(ok, { denominator: 0 }, 7, 10)
    expect(empty).toMatchObject({ state: 'no-data', current: 0.5 })
    expect(applyReading(empty!, { denominator: 0 }, 8, 10)).toBe(empty)
  })

  it('rejects a non-finite value and an unusable sample time', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => applyReading(base, { value, sampledAt: 1 }, 2, 10)).toThrow(BindingInvalidReading)
    }
    for (const sampledAt of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(() => applyReading(base, { value: 1, sampledAt }, 2, 10)).toThrow(BindingInvalidReading)
    }
  })
})
