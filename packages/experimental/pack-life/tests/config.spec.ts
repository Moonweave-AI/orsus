/** Config validation at load. */

import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { resolved } from './helpers.ts'

describe('pack-life config', () => {
  it('compiles defaults', () => {
    const config = resolved()
    expect(config.databaseTitle).toBe('Bills and Subscriptions')
    expect(config.clickTools.some(pattern => pattern.test('browser_click'))).toBe(true)
    expect(config.oneClickHosts).toEqual([])
  })

  it('matches exact and wildcard one-click hosts', () => {
    const [exact, wild] = resolved({ oneClickMerchants: ['shop.example', '*.quick.example'] }).oneClickHosts
    expect(exact?.test('shop.example')).toBe(true)
    expect(exact?.test('x.shop.example')).toBe(false)
    expect(wild?.test('a.b.quick.example')).toBe(true)
    expect(wild?.test('quick.example')).toBe(false)
  })

  it.each([
    [{ databaseTitle: ' ' }, 'databaseTitle'],
    [{ timeZone: 'Mars/Base' }, 'timeZone'],
    [{ defaultCurrency: 'usd' }, 'defaultCurrency'],
    [{ maxImportRows: 0 }, 'maxImportRows'],
    [{ priceIncreasePercent: -1 }, 'priceIncreasePercent'],
    [{ priceIncreasePercent: 5000 }, 'priceIncreasePercent'],
    [{ clickToolPatterns: [] }, 'clickToolPatterns'],
    [{ controlArguments: [] }, 'controlArguments'],
    [{ oneClickMerchants: ['not a host'] }, 'oneClickMerchants'],
    [{ trialDays: 0 }, 'trialDays'],
    [{ trialSpendCapUsd: 0 }, 'trialSpendCapUsd'],
    [{ trialDailyBudgetUsd: -1 }, 'trialDailyBudgetUsd'],
    [{ trialMinUsefulRate: -0.1 }, 'trialMinUsefulRate'],
    [{ trialMinUsefulRate: 1.2 }, 'trialMinUsefulRate'],
    [{ trialDailyInterruptions: -1 }, 'trialDailyInterruptions'],
    [{ trialSeed: -1 }, 'trialSeed'],
    [{ trialDigestTimes: [] }, 'trialDigestTimes'],
    [{ trialDigestTimes: ['25:00'] }, 'trialDigestTimes'],
    [{ trialDigestTimes: ['08:00', '08:00'] }, 'trialDigestTimes'],
  ])('rejects %j', (input, key) => {
    expect(() => resolved(input)).toThrow(expect.objectContaining({ code: 'PACK_LIFE_CONFIG', message: expect.stringContaining(key) as string }))
  })

  it('rejects an invalid pattern with its cause', () => {
    expect(() => resolved({ extraFinalPurchasePatterns: ['('] })).toThrow(expect.objectContaining({ code: 'PACK_LIFE_CONFIG', cause: expect.any(SyntaxError) as SyntaxError }))
  })

  it('rejects a fractional limit that reaches the resolver', () => {
    const base = Config({})
    expect(() => resolveConfig(Object.assign({}, base, { summaryChars: 1.5 }))).toThrow(expect.objectContaining({ code: 'PACK_LIFE_CONFIG' }))
  })

  it('accepts UTC and a named zone', () => {
    expect(resolved({ timeZone: 'Asia/Shanghai' }).timeZone).toBe('Asia/Shanghai')
    expect(resolved({ timeZone: 'UTC' }).timeZone).toBe('UTC')
  })
})
