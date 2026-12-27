/** Pure view model, pace ranking, 3-point linear forecast, and movement projection of the Goals page. */
import { describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { buildGoalTrend } from '../src/goals/chart.ts'
import type { GoalFields } from '../src/goals/entity.ts'
import { en } from '../src/goals/locales.ts'
import {
  agoText, compareGoalsByNeed, daysLeft, dueKeyResultsOf, expectedPlanShare, fmtNumber, fmtShortDate,
  formatCardKrMetric, formatKeyResultMetric, goalHealth, goalPaceOf, goalStageOf, isLive, isoDateOf,
  krStepOf, movementDayText, movementsOf, normalizeKeyResultDisplay, overlapsPeriod, periodOptionsOf,
  reasonKey,
} from '../src/goals/model.ts'
import { defaultGoalEnd } from '../src/goals/NewGoalDialog.tsx'

const DAY = 86_400_000
const t = makeTranslate(en)

describe('goal progress', () => {
  it('normalizes 0..1 percentage KRs to 0..100% display and avoids 0.75 / 1% output', () => {
    expect(normalizeKeyResultDisplay({ start: 0, current: 0.75, target: 1, unit: '%' })).toEqual({
      start: 0, current: 75, target: 100, unit: '%', isPercentScale: true,
    })
    expect(formatKeyResultMetric({ start: 0, current: 0.75, target: 1, unit: '%' })).toBe('75%')
    expect(formatKeyResultMetric({ start: 0, current: 5, target: 10, unit: '' })).toBe('5 / 10')
    expect(formatKeyResultMetric({ start: 14, current: 11, target: 8, unit: '' })).toBe('11 → 8')
    expect(formatCardKrMetric(t, { start: 0, current: 9, target: 12, unit: '' })).toBe('9 of 12')
    expect(krStepOf({ start: 0, current: 9, target: 12, unit: '' })).toBe(1)
    expect(krStepOf({ start: 0, current: 34.5, target: 50, unit: '%' })).toBe(0.5)
  })
})

describe('goal health and time', () => {
  it('derives done from the state, otherwise uses confidence or latest non-draft check-in, leaving unassessed goals undefined', () => {
    expect(goalHealth({ state: 'achieved', confidence: 'off' })).toBe('done')
    expect(goalHealth({ state: 'active', confidence: 'risk' })).toBe('risk')
    expect(goalHealth({
      state: 'active',
      checkins: [{ draft: true, health: 'off' }, { health: 'risk' }],
    })).toBe('risk')
    expect(goalHealth({ state: 'active', checkins: [{ draft: true, health: 'off' }] })).toBeUndefined()
    expect(goalHealth({ state: 'active' })).toBeUndefined()
  })

  it('formats numbers, dates, and relative ages', () => {
    const now = Date.UTC(2026, 11, 15, 12, 0)
    expect(fmtNumber(10)).toBe('10')
    expect(fmtNumber(34.56)).toBe('34.6')
    expect(isoDateOf(Date.UTC(2026, 11, 31))).toBe('2026-12-31')
    expect(fmtShortDate(Date.UTC(2026, 11, 31), 'en-US')).toContain('31')
    expect(agoText(t, now - 10_000, now)).toBe(en['ago.now'])
    expect(agoText(t, now - 5 * 60_000, now)).toBe('5 min ago')
    expect(agoText(t, now - 3 * 3_600_000, now)).toBe('3 h ago')
    expect(agoText(t, now - 50 * 3_600_000, now)).toBe('2 d ago')
    expect(movementDayText(t, now - 3_600_000, now)).toBe('Today')
    expect(movementDayText(t, now - DAY, now)).toBe('Yesterday')
  })

  it('names Today and Yesterday by the local calendar date', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    try {
      const now = new Date(2026, 11, 25, 7, 0).getTime()
      expect(movementDayText(t, new Date(2026, 11, 25, 1, 0).getTime(), now)).toBe('Today')
      expect(movementDayText(t, new Date(2026, 11, 24, 10, 0).getTime(), now)).toBe('Yesterday')
      expect(movementDayText(t, new Date(2026, 11, 23, 1, 0).getTime(), now)).toContain('23')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('counts calendar days to the last day, whatever the hour', () => {
    const endsAt = Date.parse('2026-12-31T23:59:59.999Z')
    expect(daysLeft(endsAt, new Date(2026, 11, 2, 0, 5).getTime())).toBe(29)
    expect(daysLeft(endsAt, new Date(2026, 11, 2, 23, 55).getTime())).toBe(29)
    expect(daysLeft(endsAt, new Date(2026, 11, 31, 23, 55).getTime())).toBe(0)
    expect(daysLeft(endsAt, new Date(2027, 0, 1, 0, 5).getTime())).toBe(-1)
  })

  it('lists a goal that is neither archived nor trashed', () => {
    expect(isLive({})).toBe(true)
    expect(isLive({ archived: true })).toBe(false)
    expect(isLive({ trashedAt: 1 })).toBe(false)
  })
})

describe('stages, periods, and hero need ranking', () => {
  const now = Date.UTC(2026, 10, 15, 12, 0)

  it('classifies Now, Next, and Finished goals and matches quarter periods', () => {
    expect(goalStageOf({ state: 'active', startsAt: now - 10 * DAY }, now)).toBe('now')
    expect(goalStageOf({ state: 'active', startsAt: now + 10 * DAY }, now)).toBe('next')
    expect(goalStageOf({ state: 'achieved', startsAt: now - 20 * DAY }, now)).toBe('finished')
    expect(goalStageOf({ state: 'dropped', startsAt: now - 20 * DAY }, now)).toBe('finished')

    const periods = periodOptionsOf([
      { startsAt: now - 10 * DAY, endsAt: now + 30 * DAY },
      { startsAt: now + 30 * DAY, endsAt: now + 90 * DAY },
    ], now, t)
    expect(periods.length).toBeGreaterThanOrEqual(2)
    expect(overlapsPeriod({ startsAt: now - 10 * DAY, endsAt: now + 30 * DAY }, periods[0])).toBe(true)
  })

  it('computes expected plan share and ranks behind-plan goals first, then nearest end', () => {
    expect(expectedPlanShare({ startsAt: 0, endsAt: 100 * DAY }, 50 * DAY)).toBe(0.5)
    const behind = {
      id: 'behind', title: 'Behind goal', startsAt: now - 50 * DAY, endsAt: now + 50 * DAY,
      state: 'active' as const, confidence: 'risk' as const, progress: 0.25, checkins: [],
    }
    const onPlanSoon = {
      id: 'soon', title: 'On plan soon', startsAt: now - 50 * DAY, endsAt: now + 10 * DAY,
      state: 'active' as const, confidence: 'on' as const, progress: 0.84, checkins: [],
    }
    const onPlanLater = {
      id: 'later', title: 'On plan later', startsAt: now - 50 * DAY, endsAt: now + 40 * DAY,
      state: 'active' as const, confidence: 'on' as const, progress: 0.57, checkins: [],
    }

    expect(goalPaceOf(behind, now, t)).toMatchObject({ needsHelp: true, deltaPoints: -25, dot: 'warn' })
    expect(goalPaceOf(onPlanSoon, now, t)).toMatchObject({ needsHelp: false, dot: 'ok' })

    const ordered = [onPlanLater, onPlanSoon, behind].sort((a, b) => compareGoalsByNeed(a, b, now))
    expect(ordered.map(g => g.id)).toEqual(['behind', 'soon', 'later'])
  })
})

describe('TrendChart plan and 3-point linear pace forecast', () => {
  const start = Date.UTC(2026, 9, 1, 0, 0)
  const end = start + 100 * DAY
  const now = start + 50 * DAY

  const baseGoal = (history: { readonly at: number; readonly value: number; readonly note?: string }[]): Pick<
    GoalFields, 'startsAt' | 'endsAt' | 'progress' | 'state' | 'krs' | 'checkins'
  > => {
    const latest = history.at(-1)?.value ?? 0
    return {
      startsAt: start,
      endsAt: end,
      state: 'active',
      progress: latest / 100,
      krs: [{
        id: 'kr-1', name: 'Retention', unit: '%', start: 0, current: latest, target: 100,
        progress: latest / 100, updatedAt: history.at(-1)?.at ?? start, history,
      }],
      checkins: [],
    }
  }

  it('draws the plan line from start (0,0) to end (1,1) and omits forecast when fewer than 3 points exist', () => {
    const zeroPts = buildGoalTrend(baseGoal([]), now, t)
    expect(zeroPts.plan).toEqual([{ x: 0, y: 0 }, { x: 1, y: 1 }])
    expect(zeroPts.recordedCount).toBe(0)
    expect(zeroPts.forecast).toBeUndefined()

    const twoPts = buildGoalTrend(baseGoal([
      { at: start + 10 * DAY, value: 12 },
      { at: start + 30 * DAY, value: 28 },
    ]), now, t)
    expect(twoPts.recordedCount).toBe(2)
    expect(twoPts.forecast).toBeUndefined()
  })

  it('projects linear pace once 3 or more recorded points exist, including behind-pace and early-completion cases', () => {
    const behindSeries = buildGoalTrend(baseGoal([
      { at: start + 10 * DAY, value: 6 },
      { at: start + 30 * DAY, value: 18, note: 'Onboarding shipped' },
      { at: start + 50 * DAY, value: 30 },
    ]), now, t, { detailedTicks: true })
    expect(behindSeries.recordedCount).toBe(3)
    expect(behindSeries.forecast).toBeDefined()
    expect(behindSeries.forecast?.x).toBe(1)
    expect(behindSeries.forecastPct).toBe(60)
    expect(behindSeries.points.filter(point => point.text?.includes('Onboarding shipped'))).toHaveLength(1)

    const aheadSeries = buildGoalTrend(baseGoal([
      { at: start + 10 * DAY, value: 20 },
      { at: start + 25 * DAY, value: 50 },
      { at: start + 40 * DAY, value: 80 },
    ]), start + 40 * DAY, t)
    expect(aheadSeries.forecast).toBeDefined()
    expect(aheadSeries.forecast?.y).toBe(1)
    expect(aheadSeries.forecast?.x).toBeCloseTo(0.5, 2)
    expect(aheadSeries.forecastPct).toBe(100)
  })
})

describe('movements and due key results', () => {
  const now = Date.UTC(2026, 10, 15, 12, 0)

  it('derives real KR value deltas and selects overdue manual KRs ahead of fresh ones', () => {
    const goals = [{
      id: 'g1',
      title: 'Grow revenue',
      state: 'active' as const,
      startsAt: now - 20 * DAY,
      krs: [
        {
          id: 'k-fresh', name: 'Retention', unit: '%', start: 20, current: 31, target: 40, progress: 11 / 20,
          updatedAt: now - DAY, updatedBy: 'yuki',
          history: [
            { at: now - 10 * DAY, value: 26, by: 'yuki' },
            { at: now - DAY, value: 31, note: 'Cohort email', by: 'yuki' },
          ],
        },
        {
          id: 'k-stale', name: 'Enterprise trials', unit: '', start: 0, current: 3, target: 10, progress: 0.3,
          updatedAt: now - 10 * DAY, updatedBy: 'sam',
        },
        {
          id: 'k-auto', name: 'Task rate', unit: '%', start: 0, current: 0.5, target: 1, progress: 0.5,
          auto: true as const, updatedAt: now - 15 * DAY, updatedBy: 'sam',
          history: [{ at: now - 2 * DAY, value: 0.5 }],
        },
      ],
    }]

    const moves = movementsOf(goals, now)
    expect(moves[0]).toMatchObject({ krId: 'k-fresh', deltaText: '+5%', withinWeek: true, note: 'Cohort email' })
    const autoMove = moves.find(m => m.krId === 'k-auto')
    expect(autoMove?.by).toBeUndefined()
    expect(moves.some(m => !m.withinWeek)).toBe(true)

    const due = dueKeyResultsOf(goals, now)
    expect(due.map(item => item.kr.id)).toEqual(['k-stale', 'k-fresh'])
    expect(due[0]?.overdue).toBe(true)
    expect(due[1]?.overdue).toBe(false)
  })
})

describe('failure copy and default due date', () => {
  it('maps a known Host key, an unknown key, and a missing reason', () => {
    expect(reasonKey({ key: 'goal.limit' })).toBe('reason.goal.limit')
    expect(reasonKey({ key: 'goal.something-new' })).toBe('reason.generic')
    expect(reasonKey(undefined)).toBe('reason.unavailable')
  })

  it('exports client pagesInject', async () => {
    const { pagesInject } = await import('../src/client/pages.ts')
    expect(pagesInject.length).toBeGreaterThan(0)
  })

  it('picks the quarter end, or the next quarter end within two weeks of it', () => {
    expect(defaultGoalEnd(Date.parse('2026-11-02T00:00:00Z'))).toBe('2026-12-31')
    expect(defaultGoalEnd(Date.parse('2026-12-20T00:00:00Z'))).toBe('2027-03-31')
    expect(defaultGoalEnd(Date.parse('2027-02-01T00:00:00Z'))).toBe('2027-03-31')
  })
})

describe('goal curve', () => {
  const start = Date.UTC(2026, 9, 1)
  const curveOf = (history: { at: number; value: number }[], checkins: GoalFields['checkins'] = []) => buildGoalTrend({
    startsAt: start, endsAt: start + 100 * DAY, progress: (history.at(-1)?.value ?? 0) / 10, state: 'active', checkins,
    krs: [{ id: 'kr', name: 'Pages', start: 0, current: history.at(-1)?.value ?? 0, target: 10, unit: '', progress: 0, updatedAt: start, history }],
  }, start + 50 * DAY, t, { readCheckIns: true })

  it('draws values entered on one day as one step and forecasts only from separate steps', () => {
    const day = start + 50 * DAY
    const together = curveOf([{ at: day - 3000, value: 0 }, { at: day - 2000, value: 3 }, { at: day - 1000, value: 5 }])
    expect(together.points.map(point => [point.x, point.y])).toEqual([[0, 0], [expect.closeTo(0.5, 3), 0.5]])
    expect(together.forecast).toBeUndefined()
    const apart = curveOf([{ at: start + 10 * DAY, value: 1 }, { at: start + 30 * DAY, value: 3 }, { at: start + 50 * DAY, value: 5 }])
    expect(apart.forecastPct).toBe(100)
  })

  it('reads a check-in between two values without increasing the recorded count', () => {
    const { points, recordedCount } = curveOf(
      [{ at: start + 10 * DAY, value: 2 }, { at: start + 50 * DAY, value: 6 }],
      [{ id: 'c', who: 'p', at: start + 30 * DAY, text: 'Export stuck', health: 'risk' }],
    )
    expect(recordedCount).toBe(2)
    expect(points.find(point => point.x === 0.3)?.y).toBeCloseTo(0.4)
    expect(points.find(point => point.x === 0.3)?.text).toContain('Export stuck')
  })
})
