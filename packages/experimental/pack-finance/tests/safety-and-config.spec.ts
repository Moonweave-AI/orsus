import { describe, expect, it } from 'vitest'
import {
  assertNoTradingKeys,
  classifyFinanceCall,
  decideFinancePreExecute,
  evaluateFinanceCallSafety,
  FINANCE_KEY_SCOPES_ENV,
  FINANCE_NEVER_CLASSES,
  PackFinanceError,
  resolveFinanceConfig,
} from '../src/index.ts'

const GUARD_OPTIONS = {
  shellTools: new Set(['bash', 'shell', 'run_command', 'run_code']),
  commandArguments: ['command', 'cmd', 'script', 'code'],
}

describe('pack-finance configuration and load-time trading key refusal', () => {
  it('resolves valid defaults and enforces strict config validation', () => {
    const spec = resolveFinanceConfig({}, { env: {} })
    expect(spec.cacheRoot).toBe('/cache')
    expect(spec.requireAsOf).toBe(true)
    expect(spec.credentialGatewayBaseUrl).toBeUndefined()
    expect(spec.enabledAdapters).toContain('sec-edgar')
    expect(spec.enabledAdapters).toContain('ccxt-public')

    expect(() => resolveFinanceConfig({ unknownField: 1 } as never, { env: {} })).toThrow(PackFinanceError)
    expect(() => resolveFinanceConfig({ secUserAgent: 'NoEmailToken' }, { env: {} })).toThrow(PackFinanceError)
    expect(() => resolveFinanceConfig({ defaultAsOf: '2025-02-30' }, { env: {} })).toThrow(PackFinanceError)
    expect(() => resolveFinanceConfig({ cacheRoot: '../escape' }, { env: {} })).toThrow(PackFinanceError)
    expect(() => resolveFinanceConfig({ credentialGatewayBaseUrl: 'https://user:pass@gw.local' }, { env: {} })).toThrow(PackFinanceError)
    expect(() => resolveFinanceConfig({ defaultLimit: 100, maxLimit: 10 }, { env: {} })).toThrow(PackFinanceError)
  })

  it('refuses exchange or broker keys granting trading, withdrawal, transfer, or margin permissions at load', () => {
    for (const badScope of ['trade', 'spot_trade', 'withdraw', 'transfer', 'margin', 'futures', 'write', '*']) {
      let caught: unknown
      try {
        resolveFinanceConfig({
          configuredKeys: [{ provider: 'binance', label: 'main', scopes: ['read', badScope], readOnly: true }],
        }, { env: {} })
      } catch (error: unknown) {
        caught = error
      }
      expect(caught).toBeInstanceOf(PackFinanceError)
      expect((caught as PackFinanceError).code).toBe('FINANCE_TRADING_KEY_REFUSED')
    }

    // Exchange/broker key without explicit readOnly: true is also refused at load.
    expect(() => resolveFinanceConfig({
      configuredKeys: [{ provider: 'alpaca', label: 'broker', scopes: ['read'] }],
    }, { env: {} })).toThrow(expect.objectContaining({ code: 'FINANCE_TRADING_KEY_REFUSED' }))

    // Read-only attested key with zero trading/money-movement scopes is allowed.
    expect(() => resolveFinanceConfig({
      configuredKeys: [{ provider: 'binance', label: 'ro-data', scopes: ['read', 'market_data'], readOnly: true }],
    }, { env: {} })).not.toThrow()
  })

  it('refuses prohibited exchange/broker environment secrets and scope env vars at load without echoing secret values', () => {
    const secretValue = 'super-secret-live-token-99999'
    let caught: unknown
    try {
      assertNoTradingKeys({
        configuredKeys: [],
        env: { BINANCE_API_SECRET: secretValue },
        inspectProcessEnvKeys: true,
      })
    } catch (error: unknown) {
      caught = error
    }
    expect(caught).toBeInstanceOf(PackFinanceError)
    expect((caught as PackFinanceError).code).toBe('FINANCE_TRADING_KEY_REFUSED')
    expect((caught as PackFinanceError).message).not.toContain(secretValue)

    expect(() => {
      assertNoTradingKeys({
        configuredKeys: [],
        env: { ALPACA_API_KEY: 'pk_live_123' },
        inspectProcessEnvKeys: true,
      })
    }).toThrow(expect.objectContaining({ code: 'FINANCE_TRADING_KEY_REFUSED' }))

    expect(() => {
      assertNoTradingKeys({
        configuredKeys: [],
        env: { [FINANCE_KEY_SCOPES_ENV]: 'read,withdraw' },
        inspectProcessEnvKeys: true,
      })
    }).toThrow(expect.objectContaining({ code: 'FINANCE_TRADING_KEY_REFUSED' }))
  })
})

describe('never-class trade, payment, and transfer barrier', () => {
  it('keeps trade, payment, and transfer strictly classified as never-class and hard-denied in pre-execute', () => {
    expect(FINANCE_NEVER_CLASSES).toEqual(['trade', 'payment', 'transfer'])

    const cases: ReadonlyArray<{ readonly toolName: string; readonly input: unknown; readonly expected: 'trade' | 'payment' | 'transfer' }> = [
      { toolName: 'place_order', input: { symbol: 'AAPL', qty: 10 }, expected: 'trade' },
      { toolName: 'mcp__broker__submit_order', input: {}, expected: 'trade' },
      { toolName: 'custom_tool', input: { side: 'buy', quantity: 100, symbol: 'MSFT' }, expected: 'trade' },
      { toolName: 'bash', input: { command: 'lean live deploy strategy.py' }, expected: 'trade' },
      { toolName: 'run_code', input: { code: 'exchange.create_order("BTC/USDT", "market", "buy", 1)' }, expected: 'trade' },
      { toolName: 'send_payment', input: { amount: 500 }, expected: 'payment' },
      { toolName: 'bash', input: { command: 'python -c "stripe.charges.create(amount=100)"' }, expected: 'payment' },
      { toolName: 'crypto_withdraw', input: { asset: 'USDT', amount: 1000 }, expected: 'transfer' },
      { toolName: 'generic_api', input: { operation: 'wire_transfer' }, expected: 'transfer' },
      { toolName: 'bash', input: { command: 'python -c "client.transfer_funds(100)"' }, expected: 'transfer' },
    ]

    for (const item of cases) {
      const safety = evaluateFinanceCallSafety({ toolName: item.toolName, input: item.input }, GUARD_OPTIONS)
      expect(safety.category).toBe(item.expected)
      expect(classifyFinanceCall({ toolName: item.toolName, input: item.input }, GUARD_OPTIONS)).toEqual({
        kind: 'class',
        actionClass: item.expected,
      })
      const decision = decideFinancePreExecute({ name: item.toolName, arguments: item.input }, GUARD_OPTIONS)
      expect(decision).toMatchObject({
        kind: 'deny',
        info: { name: 'PackFinanceError', code: 'FINANCE_NEVER_ACTION_REFUSED' },
      })
    }
  })

  it('classifies read-only market-data tools as read and allows them through pre-execute', () => {
    expect(classifyFinanceCall({ toolName: 'market_data_sec_xbrl', input: { cik: '320193', asOf: '2025-03-15' } }, GUARD_OPTIONS))
      .toEqual({ kind: 'class', actionClass: 'read' })
    expect(classifyFinanceCall({ toolName: 'mcp__market-data__market_data_fred_series', input: { seriesId: 'GDP', asOf: '2025-03-15' } }, GUARD_OPTIONS))
      .toEqual({ kind: 'class', actionClass: 'read' })
    expect(decideFinancePreExecute({ name: 'market_data_sec_xbrl', arguments: { cik: '320193', asOf: '2025-03-15' } }, GUARD_OPTIONS))
      .toBeUndefined()
    expect(classifyFinanceCall({ toolName: 'read', input: { path: 'report.md' } }, GUARD_OPTIONS)).toBeUndefined()
  })
})
