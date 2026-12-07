/** Pure view model of the Goals page. */
import { describe, expect, it } from 'vitest'
import {
  agoText, daysLeft, fmtNumber, fmtShortDate, goalFraction, goalHealth, isLive, isoDateOf, keyResultFraction,
  reasonKey,
} from '../src/goals/model.ts'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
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
