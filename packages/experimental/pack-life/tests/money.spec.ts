/** Amount and date parsing. */

import { describe, expect, it } from 'vitest'
import { currencyExponent, formatMinor, parseAmountMinor, parseDate } from '../src/money.ts'

describe('amounts', () => {
  it.each([
    ['$1,234.50', 'USD', 123_450],
    ['(12.30)', 'USD', -1230],
    ['-9,99 €', 'EUR', -999],
    ['1.234,50', 'EUR', 123_450],
    ['¥1,234', 'JPY', 1234],
    ['12', 'USD', 1200],
    ['.50', 'USD', 50],
    ['12.5', 'USD', 1250],
    ['5.', 'USD', 500],
    ['1.234', 'USD', 123_400],
    ['1.234', 'BHD', 1234],
    ['USD 29.00', 'USD', 2900],
  ])('reads %s as %i minor units of %s', (text, currency, expected) => {
    expect(parseAmountMinor(text, currency)).toBe(expected)
  })

  it('refuses text without an unambiguous number', () => {
    expect(parseAmountMinor('abc', 'USD')).toBeUndefined()
    expect(parseAmountMinor('.', 'USD')).toBeUndefined()
    expect(parseAmountMinor('1.2345', 'USD')).toBe(1_234_500)
    expect(parseAmountMinor('1,23', 'JPY')).toBeUndefined()
    expect(parseAmountMinor('1.2,35', 'JPY')).toBeUndefined()
    expect(parseAmountMinor('9'.repeat(30), 'USD')).toBeUndefined()
  })

  it('prints minor units', () => {
    expect(formatMinor(1230, 'USD')).toBe('12.30')
    expect(formatMinor(-5, 'USD')).toBe('-0.05')
    expect(formatMinor(1234, 'JPY')).toBe('1234')
    expect(formatMinor(1234, 'BHD')).toBe('1.234')
    expect([currencyExponent('JPY'), currencyExponent('BHD'), currencyExponent('CNY')]).toEqual([0, 3, 2])
  })
})

describe('dates', () => {
  it.each([
    ['2026-12-01', 'mdy', '2026-12-01'],
    ['2026/12/1 10:22:33', 'mdy', '2026-12-01'],
    ['2026年12月3日', 'mdy', '2026-12-03'],
    ['12/01/2026', 'mdy', '2026-12-01'],
    ['12/01/2026', 'dmy', '2026-01-12'],
    ['2026-02-30', 'mdy', undefined],
    ['13/45/2026', 'mdy', undefined],
    ['soon', 'mdy', undefined],
  ] as const)('reads %s as %s', (text, order, expected) => {
    expect(parseDate(text, order)).toBe(expected)
  })
})
