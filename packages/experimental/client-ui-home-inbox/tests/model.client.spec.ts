/** Pure Home page model. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { budgetBar, failureMessage, formatAmount, formatDay, formatTime, formatUsd, dueWork, formatDueDay } from '../src/home/model.ts'

describe('formatting', () => {
  it('shows the clock on the same local day and adds the date on another day, never the seconds', () => {
    const day = new Date(2026, 10, 12, 18, 0, 45).getTime()
    const same = new Date(2026, 10, 12, 9, 5, 30).getTime()
    const other = new Date(2026, 10, 11, 9, 5, 30).getTime()
    expect(formatTime(same, day)).toBe(new Date(same).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit' }))
    expect(formatTime(other, day)).toBe(new Date(other).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))
    expect(formatTime(same, day)).not.toBe(new Date(same).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }))
    expect(formatDay(day)).toBe(new Date(day).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))
  })

  it('formats a budget figure as a short number', () => {
    expect(formatAmount(40)).toBe(new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(40))
    expect(formatAmount(2.5)).toBe(new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(2.5))
  })

  it('formats dollars and shows cents only when the amount has them', () => {
    expect(formatUsd(10)).toBe(new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(10))
    expect(formatUsd(2.5)).toBe(new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(2.5))
  })
})

describe('budget bar', () => {
  it('fills by the share of the cost limit that is spent', () => {
    expect(budgetBar({ limitUsd: 10, spentUsd: 2.5 })).toEqual({ kind: 'limited', percent: 25, over: false, limit: 10 })
  })

  it('caps the fill at 100 and marks an exhausted budget', () => {
    expect(budgetBar({ limitUsd: 10, spentUsd: 10 })).toEqual({ kind: 'limited', percent: 100, over: true, limit: 10 })
    expect(budgetBar({ limitUsd: 10, spentUsd: 25 })).toEqual({ kind: 'limited', percent: 100, over: true, limit: 10 })
  })

  it('falls back to the token limit when the cost limit is absent or zero', () => {
    expect(budgetBar({ limitTokens: 5000, spentUsd: 1 })).toEqual({ kind: 'tokens', limit: 5000 })
    expect(budgetBar({ limitUsd: 0, limitTokens: 5000, spentUsd: 0 })).toEqual({ kind: 'tokens', limit: 5000 })
  })

  it('reports no limit when neither is set', () => {
    expect(budgetBar({ spentUsd: 4 })).toEqual({ kind: 'unlimited' })
  })
})

describe('failure messages', () => {
  it('asks an unauthenticated caller to sign in and words every other failure generically', () => {
    expect(failureMessage(new RemoteError('home/unauthenticated', 'x', { reason: 'r' }))).toEqual({ key: 'error.unauthenticated' })
    expect(failureMessage(new RemoteError('gateway/internal', 'x', {}))).toEqual({ key: 'error.generic' })
  })
})

describe('due work in the viewer\'s time zone', () => {
  const noon = new Date(2026, 10, 12, 12).getTime()
  const work = (values: readonly string[], now = noon) => dueWork({
    candidates: values.map(due => ({ id: due, title: due, due, mine: true })), windowHours: 24, limit: 20,
  }, now)

  it('keeps a date-only deadline on its date and overdue only after that day ends', () => {
    const today = '2026-11-12T00:00:00.000Z'
    for (const now of [new Date(2026, 10, 12, 0, 1), new Date(2026, 10, 12, 23, 59)]) {
      expect(work([today], now.getTime()).tasks).toEqual([
        { id: today, title: today, dueAt: new Date(2026, 10, 12).getTime(), dateOnly: true, overdue: false },
      ])
    }
    expect(work([today], new Date(2026, 10, 13).getTime()).tasks[0]?.overdue).toBe(true)
    expect(work([today]).week).toEqual({ total: 1, counts: [1, 0, 0, 0, 0, 0, 0, 0] })
  })

  it('lists tomorrow\'s date inside the window, leaves the day after out, and counts both this week', () => {
    const result = work(['2026-11-14T00:00:00.000Z', '2026-11-13T00:00:00.000Z', '2026-11-30T00:00:00.000Z'])
    expect(result.tasks.map(task => task.id)).toEqual(['2026-11-13T00:00:00.000Z'])
    expect(result.week.total).toBe(2)
  })

  it('orders timed deadlines, marks past ones overdue, and applies the window, limit and week', () => {
    const at = (hours: number) => new Date(noon + hours * 3_600_000).toISOString()
    const values = [at(1), at(2), at(3), at(-240), at(144), at(240)]
    const result = dueWork({ candidates: values.map(due => ({ id: due, title: due, due, mine: true })), windowHours: 2, limit: 3 }, noon)
    expect(result.tasks.map(task => [task.id, task.overdue])).toEqual([[at(-240), true], [at(1), false], [at(2), false]])
    expect(result.week.total).toBe(5)
    expect(result.week.counts.reduce((total, count) => total + count, 0)).toBe(4)
  })

  it('counts a task that is not the viewer\'s without listing it', () => {
    const due = '2026-11-12T00:00:00.000Z'
    const result = dueWork({ candidates: [{ id: 'draft', title: 'Draft', due, mine: false }], windowHours: 24, limit: 20 }, noon)
    expect(result.tasks).toEqual([])
    expect(result.week.total).toBe(1)
  })

  it('formats a deadline day without a clock time', () => {
    expect(formatDueDay(new Date(2026, 10, 12).getTime(), 'en-US')).toBe('11/12')
  })
})
