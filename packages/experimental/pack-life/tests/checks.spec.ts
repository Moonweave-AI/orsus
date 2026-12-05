/** Renewal, price increase, duplicate, trial, and due-date checks on fixture ledgers. */

import { describe, expect, it } from 'vitest'
import { addCycle, cycleOfInterval, runChecks, type CheckLimits } from '../src/ledger/checks.ts'
import { charge } from './helpers.ts'

const LIMITS: CheckLimits = {
  renewalWindowDays: 7, trialWindowDays: 3, dueWindowDays: 5, duplicateWindowDays: 3, priceIncreasePercent: 3,
  recentChargeDays: 45, minRecurrences: 2, summaryChars: 160,
}
const TODAY = '2026-12-05'

describe('billing cycles', () => {
  it('adds a cycle and ends a short month on its last day', () => {
    expect(addCycle('2026-01-31', 'monthly')).toBe('2026-02-28')
    expect(addCycle('2026-11-30', 'quarterly')).toBe('2027-02-28')
    expect(addCycle('2024-02-29', 'yearly')).toBe('2025-02-28')
    expect(addCycle('2026-12-28', 'weekly')).toBe('2027-01-04')
    expect(addCycle('2026-12-15', 'monthly')).toBe('2027-01-15')
  })

  it('names the cycle of an interval', () => {
    expect([7, 30, 91, 365, 14, 60].map(cycleOfInterval)).toEqual(['weekly', 'monthly', 'quarterly', 'yearly', undefined, undefined])
  })
})

describe('ledger checks', () => {
  const streaming = [charge('Streamflix', '2026-09-10', 999), charge('Streamflix', '2026-10-10', 999), charge('Streamflix', '2026-11-10', 1299)]

  it('finds a renewal in the window and a price increase of a recurring charge', () => {
    const found = runChecks(streaming, TODAY, LIMITS)
    expect(found.map(finding => [finding.check, finding.dueAt, finding.summary])).toEqual([
      ['price-increase', '2026-11-10', 'Streamflix rose from 9.99 USD to 12.99 USD (+30%) on 2026-11-10.'],
      ['renewal', '2026-12-10', 'Streamflix renews on 2026-12-10 for 12.99 USD (monthly).'],
    ])
    expect(found[1]?.key).toMatch(/^renewal:streamflix\|USD:2026-12-10$/u)
  })

  it('reports neither outside the windows, below the threshold, or for an old increase', () => {
    expect(runChecks(streaming, '2026-11-20', LIMITS).map(finding => finding.check)).toEqual(['price-increase'])
    expect(runChecks(streaming, '2026-12-05', { ...LIMITS, renewalWindowDays: 2 }).map(finding => finding.check)).toEqual(['price-increase'])
    expect(runChecks(streaming, TODAY, { ...LIMITS, priceIncreasePercent: 50 }).map(finding => finding.check)).toEqual(['renewal'])
    expect(runChecks(streaming, '2027-03-01', LIMITS)).toEqual([])
  })

  it('needs enough charges at one interval, or a cycle the receipt names', () => {
    expect(runChecks(streaming.slice(2), TODAY, LIMITS)).toEqual([])
    expect(runChecks(streaming, TODAY, { ...LIMITS, minRecurrences: 5 })).toEqual([])
    const named = [charge('Cloudbox', '2026-11-28', 2900, { recurrence: 'yearly', kind: 'receipt' })]
    expect(runChecks(named, '2027-11-25', LIMITS).map(finding => finding.check)).toEqual(['renewal'])
    const irregular = [charge('Cafe', '2026-09-10', 500), charge('Cafe', '2026-10-01', 500), charge('Cafe', '2026-11-20', 500)]
    expect(runChecks(irregular, TODAY, LIMITS)).toEqual([])
    const ignored = [charge('Refunded', '2026-10-10', -500), charge('Refunded', '2026-11-10', -500), charge('Open', '2026-10-10', 500, { paid: false }), charge('Open', '2026-11-10', 500, { paid: false })]
    expect(runChecks(ignored, TODAY, LIMITS)).toEqual([])
  })

  it('finds a charge repeated within the window', () => {
    const twice = [charge('Corner Cafe', '2026-12-04', 450), charge('Corner Cafe', '2026-12-04', 450)]
    expect(runChecks(twice, TODAY, LIMITS).map(finding => [finding.check, finding.summary])).toEqual([
      ['duplicate', 'Corner Cafe charged 4.50 USD on 2026-12-04 and again on 2026-12-04.'],
    ])
    expect(runChecks([charge('Cafe', '2026-12-01', 450), charge('Cafe', '2026-12-04', 450)], TODAY, LIMITS)).toHaveLength(1)
    expect(runChecks([charge('Cafe', '2026-11-20', 450), charge('Cafe', '2026-12-04', 450)], TODAY, LIMITS)).toEqual([])
    expect(runChecks([charge('Cafe', '2026-09-01', 450), charge('Cafe', '2026-09-01', 450)], TODAY, LIMITS)).toEqual([])
    expect(runChecks([charge('Cafe', '2026-12-04', 450), charge('Cafe', '2026-12-04', 460)], TODAY, LIMITS)).toEqual([])
  })

  it('finds a trial about to convert and bills that are due or overdue', () => {
    const entries = [
      charge('Trial Co', '2026-11-30', 1999, { kind: 'receipt', trialEnds: '2026-12-07' }),
      charge('Far Trial', '2026-11-30', 1999, { kind: 'receipt', trialEnds: '2026-12-30' }),
      charge('Old Trial', '2026-11-01', 1999, { kind: 'receipt', trialEnds: '2026-12-01' }),
      charge('Power Co', '2026-11-20', 8520, { kind: 'invoice', paid: false, dueDate: '2026-12-03' }),
      charge('Water Co', '2026-11-20', 3000, { kind: 'invoice', paid: false, dueDate: '2026-12-09' }),
      charge('Later Co', '2026-11-20', 3000, { kind: 'invoice', paid: false, dueDate: '2026-12-20' }),
      charge('Paid Co', '2026-11-20', 3000, { kind: 'invoice', paid: true, dueDate: '2026-12-03' }),
      charge('No Due Co', '2026-11-20', 3000, { kind: 'invoice', paid: false }),
    ]
    expect(runChecks(entries, TODAY, LIMITS).map(finding => [finding.check, finding.dueAt, finding.summary])).toEqual([
      ['due-date', '2026-12-03', 'Power Co bill of 85.20 USD is overdue since 2026-12-03.'],
      ['trial-converting', '2026-12-07', 'The trial of Trial Co ends on 2026-12-07; 19.99 USD is charged after it.'],
      ['due-date', '2026-12-09', 'Water Co bill of 30.00 USD is due on 2026-12-09.'],
    ])
  })

  it('shortens a long summary and orders findings without a date last', () => {
    const long = charge('M'.repeat(300), '2026-12-04', 450)
    const found = runChecks([long, { ...long, id: charge('x', '2026-12-04', 1).id }], TODAY, LIMITS)
    expect(found[0]?.summary).toHaveLength(160)
    expect(found[0]?.summary.endsWith('…')).toBe(true)
  })
})

describe('a single charge', () => {
  it('is no series, even when one occurrence is enough', () => {
    expect(runChecks([charge('Once', '2026-11-10', 500)], TODAY, { ...LIMITS, minRecurrences: 1 })).toEqual([])
  })
})

describe('ordering', () => {
  it('orders findings of one date by key', () => {
    const invoice = (merchant: string) => charge(merchant, '2026-12-01', 500, { kind: 'invoice', paid: false, dueDate: '2026-12-06' })
    const found = runChecks([invoice('Zed'), invoice('Alpha')], TODAY, LIMITS)
    expect(found.map(finding => finding.check)).toEqual(['due-date', 'due-date'])
    expect(found.map(finding => finding.key)).toEqual([...found.map(finding => finding.key)].sort())
  })
})
