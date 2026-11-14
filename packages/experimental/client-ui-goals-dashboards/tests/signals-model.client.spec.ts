/** Pure signal radar model: failure keys, number and date formatting, and dictionaries. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { en, zh } from '../src/signals/locales.ts'
import { FILTERS, PROPOSAL_DISPLAY, failureKey, formatTime, percent } from '../src/signals/model.ts'

describe('failureKey', () => {
  it.each([
    [new RemoteError('signalsPage/unauthenticated', 'x', { reason: 'r' }), 'error.unauthenticated'],
    [new RemoteError('signalsPage/forbidden', 'x', { reason: 'r' }), 'error.forbidden'],
    [new RemoteError('gateway/bad-request', 'x', {}), 'error.invalid'],
    [new RemoteError('gateway/internal', 'x', {}), 'error.generic'],
  ] as const)('maps %#', (error, key) => {
    expect(failureKey(error)).toBe(key)
  })
})

describe('formatting and dictionaries', () => {
  it('rounds fractions to whole percents', () => {
    expect([percent(0), percent(0.254), percent(0.255), percent(1)]).toEqual([0, 25, 26, 100])
  })

  it('formats an instant in the browser locale', () => {
    expect(formatTime(0)).toBe(new Date(0).toLocaleString())
  })

  it('names a dictionary entry in both languages for every key the model uses', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    for (const row of FILTERS) expect(en[row.key]).toBeTypeOf('string')
    for (const row of Object.values(PROPOSAL_DISPLAY)) expect(zh[row.key]).toBeTypeOf('string')
  })
})
