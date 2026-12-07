/** Pure view model of the Goals page. */
import { describe, expect, it } from 'vitest'
import {
  agoText, daysLeft, fmtNumber, fmtShortDate, formatKeyResultMetric, goalFraction, goalHealth, goalProgress, isLive,
  isoDateOf, keyResultFraction, normalizeKeyResultDisplay, reasonKey,
} from '../src/goals/model.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/goals/locales.ts'

const kr = (start: number, current: number, target: number) => ({ start, current, target })

describe('goal progress', () => {
  it('clamps a key result to 0..1 and treats an empty span as 0', () => {
    expect(keyResultFraction(kr(0, 5, 10))).toBe(0.5)
    expect(keyResultFraction(kr(0, 20, 10))).toBe(1)
    expect(keyResultFraction(kr(10, 0, 0))).toBe(1)
    expect(keyResultFraction(kr(0, -4, 10))).toBe(0)
    expect(keyResultFraction(kr(3, 3, 3))).toBe(0)
  })

  it('averages the key results, is 0 without any, and is 1 once achieved', () => {
    const krs = [{ ...kr(0, 10, 10), id: 'a', name: 'A', unit: '', updatedAt: 0 }, { ...kr(0, 0, 10), id: 'b', name: 'B', unit: '', updatedAt: 0 }]
    expect(goalFraction({ krs, state: 'active' })).toBe(0.5)
    expect(goalFraction({ krs: [], state: 'active' })).toBe(0)
    expect(goalFraction({ krs: [], state: 'achieved' })).toBe(1)
  })

  it('normalizes 0..1 percentage KRs to 0..100% display and avoids 0.75 / 1% output', () => {
    expect(normalizeKeyResultDisplay({ start: 0, current: 0.75, target: 1, unit: '%' })).toEqual({
      start: 0, current: 75, target: 100, unit: '%', isPercentScale: true,
    })
    expect(formatKeyResultMetric({ start: 0, current: 0.75, target: 1, unit: '%' })).toBe('75%')
    expect(formatKeyResultMetric({ start: 0, current: 5, target: 10, unit: '' })).toBe('5 / 10')
  })

  it('rolls up live linked-project task progress honestly when no KRs exist or alongside KRs', () => {
    const projects = new Map([
      ['p1', { done: 6, total: 6 }],
      ['p2', { done: 2, total: 4 }],
    ])
    expect(goalProgress({ krs: [], state: 'active', projects: ['p1'] }, projects)).toEqual({
      fraction: 1, source: 'projects', krCount: 0, doneTasks: 6, totalTasks: 6,
    })
    expect(goalFraction({ krs: [], state: 'active', projects: ['p1', 'p2'] }, projects)).toBe(0.8)
    const manualKrs = [{ ...kr(0, 5, 10), id: 'k1', name: 'K1', unit: '', updatedAt: 0 }]
    expect(goalProgress({ krs: manualKrs, state: 'active', projects: ['p1'] }, projects)).toEqual({
      fraction: 0.75, source: 'combined', krCount: 1, doneTasks: 6, totalTasks: 6,
    })
  })
})

describe('goal health and time', () => {
  it('derives done from the state, otherwise uses confidence or latest non-draft check-in', () => {
    expect(goalHealth({ state: 'achieved', confidence: 'off' })).toBe('done')
    expect(goalHealth({ state: 'active', confidence: 'risk' })).toBe('risk')
    expect(goalHealth({
      state: 'active',
      checkins: [{ draft: true, health: 'off' }, { health: 'risk' }],
    })).toBe('risk')
    expect(goalHealth({ state: 'active', checkins: [{ draft: true, health: 'off' }] })).toBe('on')
    expect(goalHealth({ state: 'active' })).toBe('on')
  })

  it('formats numbers, dates, and relative ages', () => {
    const t = makeTranslate(en)
    const now = Date.UTC(2026, 11, 15, 12, 0)
    expect(fmtNumber(10)).toBe('10')
    expect(fmtNumber(34.56)).toBe('34.6')
    expect(isoDateOf(Date.UTC(2026, 11, 31))).toBe('2026-12-31')
    expect(fmtShortDate(Date.UTC(2026, 11, 31), 'en-US')).toContain('31')
    expect(agoText(t, now - 10_000, now)).toBe(en['ago.now'])
    expect(agoText(t, now - 5 * 60_000, now)).toBe('5 min ago')
    expect(agoText(t, now - 3 * 3_600_000, now)).toBe('3 h ago')
    expect(agoText(t, now - 50 * 3_600_000, now)).toBe('2 d ago')
  })

  it('counts days up and goes negative after the end', () => {
    expect(daysLeft(86_400_000 * 3 - 1, 0)).toBe(3)
    expect(daysLeft(0, 86_400_000 * 2)).toBe(-2)
  })

  it('lists a goal that is neither archived nor trashed', () => {
    expect(isLive({})).toBe(true)
    expect(isLive({ archived: true })).toBe(false)
    expect(isLive({ trashedAt: 1 })).toBe(false)
  })
})

describe('failure copy', () => {
  it('maps a known Host key, an unknown key, and a missing reason', () => {
    expect(reasonKey({ key: 'goal.limit' })).toBe('reason.goal.limit')
    expect(reasonKey({ key: 'goal.something-new' })).toBe('reason.generic')
    expect(reasonKey(undefined)).toBe('reason.unavailable')
  })

  it('exports client pagesInject', async () => {
    const { pagesInject } = await import('../src/client/pages.ts')
    expect(pagesInject.length).toBeGreaterThan(0)
  })
})
