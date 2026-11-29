/** Pure Home page model. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { budgetBar, failureMessage, formatAmount, formatDay, formatTime, formatUsd, dueWork, formatDueDay, formatAgo, sinceLeft, duePreset } from '../src/home/model.ts'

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
  const work = (values: readonly string[], now = noon, limit = 20) => dueWork({
    candidates: values.map(due => ({ id: due, title: due, due, mine: true })), limit,
  }, now)

  it('keeps a date-only deadline on its date and overdue only after that day ends', () => {
    const today = '2026-11-12T00:00:00.000Z'
    for (const now of [new Date(2026, 10, 12, 0, 1), new Date(2026, 10, 12, 23, 59)]) {
      expect(work([today], now.getTime()).tasks).toEqual([
        { id: today, title: today, dueAt: new Date(2026, 10, 12).getTime(), dateOnly: true, overdue: false, due: today, actions: [] },
      ])
    }
    expect(work([today], new Date(2026, 10, 13).getTime()).tasks[0]?.overdue).toBe(true)
  })

  it('leaves tomorrow and later out of Today', () => {
    const result = work(['2026-11-14T00:00:00.000Z', '2026-11-13T00:00:00.000Z', '2026-11-30T00:00:00.000Z'])
    expect(result.tasks).toEqual([])
  })

  it('orders timed deadlines, marks past ones overdue, and applies the limit', () => {
    const at = (hours: number) => new Date(noon + hours * 3_600_000).toISOString()
    const result = work([at(3), at(1), at(2), at(-240), at(40)], noon, 3)
    expect(result.tasks.map(task => [task.id, task.overdue])).toEqual([[at(-240), true], [at(1), false], [at(2), false]])
  })

  it('does not list a task that is not the viewer\'s', () => {
    const due = '2026-11-12T00:00:00.000Z'
    expect(dueWork({ candidates: [{ id: 'draft', title: 'Draft', due, mine: false }], limit: 20 }, noon).tasks).toEqual([])
  })

  it('formats a deadline day without a clock time', () => {
    expect(formatDueDay(new Date(2026, 10, 12).getTime(), 'en-US')).toBe('11/12')
  })
})

describe('since you left', () => {
  const now = 1_700_000_000_000
  const base = { generatedAt: now, awaiting: [{ id: 'i', createdAt: now - 60_000 }], lastVisitAt: now - 3_600_000 }
  const view = (patch: object) => ({ ...base, ...patch }) as never

  it('says nothing on a first visit or after a short absence', () => {
    expect(sinceLeft(view({ lastVisitAt: undefined }))).toBeUndefined()
    expect(sinceLeft(view({ lastVisitAt: now - 5 * 60_000 }))).toBeUndefined()
  })

  it('counts decisions that arrived after the last visit and a newer brief', () => {
    const brief = { id: 'b', title: 'T', body: '', createdAt: now - 1000, unread: true }
    expect(sinceLeft(view({ brief }))).toEqual({ since: now - 3_600_000, decisions: 1, finished: 0, failed: 0, runs: [], brief })
    expect(sinceLeft(view({}))).toEqual({ since: now - 3_600_000, decisions: 1, finished: 0, failed: 0, runs: [] })
  })

  it('counts the runs that ended while away', () => {
    const items = [{ id: 'r', taskId: 't', title: 'T', outcome: 'failed', endedAt: now - 1000 }]
    expect(sinceLeft(view({ awaiting: [], away: { since: now - 3_600_000, finished: 3, failed: 1, items } }))).toEqual({
      since: now - 3_600_000, decisions: 0, finished: 3, failed: 1, runs: items,
    })
  })

  it('says nothing when everything arrived before the last visit', () => {
    const brief = { id: 'b', title: 'T', body: '', createdAt: now - 7_200_000, unread: true }
    expect(sinceLeft(view({ brief, awaiting: [] }))).toBeUndefined()
  })
})

describe('due presets', () => {
  const wednesday = new Date(2026, 10, 11, 15).getTime()
  it('picks a calendar day at midnight UTC of the local date', () => {
    expect(duePreset('today', wednesday)).toBe('2026-11-11T00:00:00.000Z')
    expect(duePreset('tomorrow', wednesday)).toBe('2026-11-12T00:00:00.000Z')
    expect(duePreset('monday', wednesday)).toBe('2026-11-16T00:00:00.000Z')
    expect(duePreset('none', wednesday)).toBeNull()
  })

  it('moves a Monday to the next Monday and a Sunday to the following day', () => {
    expect(duePreset('monday', new Date(2026, 10, 16, 9).getTime())).toBe('2026-11-23T00:00:00.000Z')
    expect(duePreset('monday', new Date(2026, 10, 15, 9).getTime())).toBe('2026-11-16T00:00:00.000Z')
  })
})

describe('how long ago', () => {
  const now = 1_700_000_000_000
  it.each([[30_000, /1 minute/], [5 * 60_000, /5 minutes/], [3 * 3_600_000, /3 hours/], [2 * 86_400_000, /2 days/]])('words %i ms', (age, text) => {
    expect(formatAgo(now - age, now, 'en-US')).toMatch(text)
  })
})
