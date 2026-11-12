/** Pure Home page model. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { budgetBar, failureMessage, formatAmount, formatDay, formatTime, formatUsd } from '../src/home/model.ts'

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
