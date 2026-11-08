import { describe, expect, it } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a07.ts'

describe('a07 desktop feeds', () => {
  it('quotes a selected Yahoo Finance symbol', () => {
    const quote = feeds[0]?.commands.F2
    if (!quote || quote.driver === 'local') throw new Error('Missing Yahoo Finance quote')
    expect(quote.site).toBe('yahoo-finance')
    expect(quote.name).toBe('quote')
    expect(quote.input).toEqual({ kind: 'query', argument: 'symbol', pattern: '[A-Za-z][A-Za-z0-9]{0,8}(?:[.-][A-Za-z]{1,2})?' })
    expect(quote.fields).toEqual({ id: 'symbol', title: 'name' })
  })
})
