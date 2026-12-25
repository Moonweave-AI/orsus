import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { abortableSleep, createFetchFinanceTransport } from '../src/market-data/http.ts'
import { loadBundledFinanceSkill } from '../src/skills.ts'
import { createFinanceTools } from '../src/tools.ts'
import { FINANCE_MCP_CONFIG_ENV, startFinanceMcpServer } from '../src/mcp.ts'
import {
  classifyFinanceCall,
  MarketDataServiceImpl,
  resolveFinanceConfig,
  type FinanceHttpRequest,
  type FinanceHttpResponse,
} from '../src/index.ts'

type ConfigInput = NonNullable<Parameters<typeof resolveFinanceConfig>[0]>

const ENCODER = new TextEncoder()
const FIXED_CLOCK: Clock = { ...systemClock, now: () => new Date('2025-03-15T12:00:00Z') }
const NO_SPACING = { 'akshare-baostock': 0, 'ccxt-public': 0, 'sec-edgar': 0, tushare: 0, polygon: 0, databento: 0, fred: 0 }

function reply(payload: unknown, status = 200, headers: Record<string, string> = {}): FinanceHttpResponse {
  return { status, headers, body: ENCODER.encode(typeof payload === 'string' ? payload : JSON.stringify(payload)) }
}

function service(answer: (request: FinanceHttpRequest) => FinanceHttpResponse, config: ConfigInput = {}) {
  const requests: FinanceHttpRequest[] = []
  const built = new MarketDataServiceImpl({
    spec: resolveFinanceConfig({ minIntervalMs: NO_SPACING, ...config }, { env: {} }),
    clock: FIXED_CLOCK,
    sleep: () => Promise.resolve(),
    transport: {
      send(request) {
        requests.push(request)
        return Promise.resolve(answer(request))
      },
    },
  })
  onTestFinished(() => built.dispose())
  return { built, requests }
}

const CN_BARS = { symbol: '600519.SH', market: 'cn-a', asOf: '2025-03-15' } as const

describe('what a caller is told when a market-data request fails', () => {
  it.each([
    [404, {}, 'FINANCE_NOT_FOUND'],
    [500, {}, 'FINANCE_HTTP'],
    [429, {}, 'FINANCE_RATE_LIMITED'],
    [503, { 'retry-after': '7200' }, 'FINANCE_RATE_LIMITED'],
  ] as const)('names an HTTP %i answer', async (status, headers, code) => {
    const { built } = service(() => reply({}, status, headers))
    await expect(built.cnHkDailyBars(CN_BARS)).rejects.toMatchObject({ code })
  })

  it('refuses an oversized answer, a disabled adapter, and calls after disposal', async () => {
    const small = service(() => reply({ bars: [], padding: 'x'.repeat(64) }), { maxResponseBytes: 16 })
    await expect(small.built.cnHkDailyBars(CN_BARS)).rejects.toMatchObject({ code: 'FINANCE_RESPONSE_TOO_LARGE' })
    const limited = service(() => reply({}), { enabledAdapters: ['fred'] })
    await expect(limited.built.cnHkDailyBars(CN_BARS)).rejects.toMatchObject({ code: 'FINANCE_ADAPTER_DISABLED' })
    await limited.built.dispose()
    await expect(limited.built.cnHkDailyBars(CN_BARS)).rejects.toMatchObject({ code: 'FINANCE_DISPOSED' })
    expect(limited.requests).toEqual([])
  })

  it('reports a failed fetch, a refused method, an oversized body, and a cancelled wait as coded errors', async () => {
    const offline = createFetchFinanceTransport(() => Promise.reject(new TypeError('offline')))
    const signal = new AbortController().signal
    const request = { method: 'GET', url: 'http://127.0.0.1:1/', headers: {}, signal, maxBytes: 4 } as const
    await expect(offline.send(request)).rejects.toMatchObject({ code: 'FINANCE_NETWORK' })
    await expect(offline.send({ ...request, method: 'DELETE' as 'GET' })).rejects.toMatchObject({ code: 'FINANCE_UNSUPPORTED_METHOD' })
    const large = createFetchFinanceTransport(() => Promise.resolve(new Response('too long for it')))
    await expect(large.send(request)).rejects.toMatchObject({ code: 'FINANCE_RESPONSE_TOO_LARGE' })
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(abortableSleep(1_000, cancelled.signal)).rejects.toMatchObject({ code: 'FINANCE_NETWORK' })
  })

  it('rejects answers that are not a JSON object and symbols that are not symbols', async () => {
    const answers = ['not json', '[1]', 'null']
    const { built, requests } = service(() => reply(answers.shift() ?? '{}'))
    for (const message of ['returned malformed JSON', 'response must be a JSON object', 'response must be a JSON object']) {
      await expect(built.cnHkDailyBars(CN_BARS)).rejects.toThrow(message)
    }
    await expect(built.cnHkDailyBars({ ...CN_BARS, symbol: 'no spaces allowed' })).rejects.toMatchObject({ code: 'FINANCE_INPUT_INVALID' })
    await expect(built.gatewayFinancialReports({ provider: 'tushare', symbol: 'a b', asOf: '2025-03-15' }))
      .rejects.toMatchObject({ code: 'FINANCE_INPUT_INVALID' })
    expect(requests).toHaveLength(3)
  })

  it('skips rows that are not objects or lack finite prices', async () => {
    const row = { tradeDate: '2025-03-14', open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }
    const { built } = service(() => reply({ rows: [null, 'x', { ...row, open: 'n/a' }, { ...row, open: ' ' }, row] }))
    expect((await built.cnHkDailyBars(CN_BARS)).bars).toEqual([expect.objectContaining({ open: 1, tradeDate: '2025-03-14' })])
    const empty = service(() => reply({ bars: 'none' }))
    expect((await empty.built.cnHkDailyBars(CN_BARS)).bars).toEqual([])
  })
})

describe('CCXT candles given as objects', () => {
  const day = Date.parse('2025-03-14T00:00:00Z')
  const prices = { open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 }

  it('reads a candles envelope of objects, by timestamp or openTime, and drops entries without a time', async () => {
    const { built } = service(() => reply({
      candles: [{ timestamp: day, ...prices }, { openTime: day, ...prices }, { ...prices }, 'noise', { timestamp: day }],
    }))
    const result = await built.ccxtPublicOhlcv({ exchange: 'binance', symbol: 'BTC/USDT', asOf: '2025-03-15' })
    expect(result.candles.map(candle => candle.date)).toEqual(['2025-03-14', '2025-03-14'])
    expect(result.pit.droppedUndatedCount).toBe(1)
  })

  it('returns no candles for an answer without a candle list', async () => {
    const { built } = service(() => reply({ status: 'empty' }))
    const result = await built.ccxtPublicOhlcv({ exchange: 'binance', symbol: 'BTC/USDT', asOf: '2025-03-15' })
    expect(result.candles).toEqual([])
  })
})

describe('gateway financial disclosures', () => {
  const config: ConfigInput = { credentialGatewayBaseUrl: 'http://127.0.0.1:18080' }

  it('asks Tushare through the gateway and keeps what was announced by asOf', async () => {
    const { built, requests } = service(() => reply({
      data: {
        fields: ['ts_code', 'ann_date', 'end_date', 'revenue'],
        items: [['600519.SH', '20250310', '20241231', 10], ['600519.SH', '20250401', '20250331', 11]],
      },
    }), config)
    const result = await built.gatewayFinancialReports({ provider: 'tushare', symbol: '600519.SH', asOf: '2025-03-15' })
    expect(result.records.map(record => record.announceDate)).toEqual(['2025-03-10'])
    expect(requests[0]).toMatchObject({ method: 'POST', url: 'http://127.0.0.1:18080/tushare/' })
  })

  it('asks Polygon with the cutoff in the query and refuses Databento, which has no statements', async () => {
    const { built, requests } = service(() => reply({ results: [] }), config)
    await built.gatewayFinancialReports({ provider: 'polygon', symbol: 'AAPL', asOf: '2025-03-15' })
    expect(requests[0]?.url).toContain('filing_date.lte=2025-03-15')
    await expect(built.gatewayFinancialReports({ provider: 'databento', symbol: 'AAPL', asOf: '2025-03-15' }))
      .rejects.toMatchObject({ code: 'FINANCE_AS_OF_UNSUPPORTED' })
    expect(requests).toHaveLength(1)
  })
})

describe('a gateway answer whose rows are not a list of objects', () => {
  it('yields only the object rows', async () => {
    const answers = [{ results: 'none' }, { results: [null, 7, { filing_date: '2025-03-01', end_date: '2024-12-31', revenue: 5 }] }]
    const { built } = service(() => reply(answers.shift()), { credentialGatewayBaseUrl: 'http://127.0.0.1:18080' })
    const query = { provider: 'polygon', symbol: 'AAPL', asOf: '2025-03-15' } as const
    expect((await built.gatewayFinancialReports(query)).records).toEqual([])
    expect((await built.gatewayFinancialReports(query)).records.map(record => record.announceDate)).toEqual(['2025-03-01'])
  })
})

describe('a tool call whose arguments are not an object', () => {
  it('is judged by its name alone', () => {
    const options = { shellTools: new Set(['bash']), commandArguments: ['command'] }
    expect(classifyFinanceCall({ toolName: 'custom_lookup', input: 'plain text' }, options)).toBeUndefined()
    expect(classifyFinanceCall({ toolName: 'place_order', input: null }, options)).toEqual({ kind: 'class', actionClass: 'trade' })
  })
})

describe('the model tools', () => {
  function host(answer: (request: FinanceHttpRequest) => FinanceHttpResponse) {
    const market = service(answer)
    const tools = createFinanceTools(market.built)
    const run = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const tool = tools.find(candidate => candidate.name === name)!
      return JSON.stringify(await tool.execute(args, { signal: new AbortController().signal } as never))
    }
    return { run, requests: market.requests }
  }

  it('return the service result as JSON for each read-only query', async () => {
    const { run, requests } = host((request) => {
      if (request.url.includes('search-index')) return reply({ hits: { hits: [] } })
      return reply({ bars: [], records: [], bid: 1, ask: 2, timestamp: Date.parse('2025-03-15T12:00:00Z') })
    })
    const calls: readonly [string, Record<string, unknown>][] = [
      ['finance_cn_hk_bars', { symbol: '600519.SH', market: 'cn-a', asOf: '2025-03-15', limit: 1 }],
      ['finance_cn_hk_financials', { symbol: '0700.HK', market: 'hk', asOf: '2025-03-15' }],
      ['finance_sec_search', { query: 'revenue', asOf: '2025-03-15' }],
      ['finance_ccxt_snapshot', { exchange: 'binance', symbol: 'BTC/USDT', operation: 'ticker', asOf: '2025-03-15' }],
    ]
    for (const [name, args] of calls) expect(await run(name, args)).toContain('evidence')
    expect(requests).toHaveLength(4)
  })
})

describe('the market-data MCP server', () => {
  it('answers a failed tool call with its code instead of ending the connection', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let output = ''
    stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
    const handle = await startFinanceMcpServer({
      env: { [FINANCE_MCP_CONFIG_ENV]: JSON.stringify({ inspectProcessEnvKeys: false }) },
      stdin,
      stdout,
      transport: { send: () => Promise.resolve(reply({}, 404)) },
    })
    onTestFinished(() => handle.close())
    for (const message of [
      { id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/call', params: { name: 'market_data_sec_search', arguments: { query: 'x', asOf: '2025-03-15' } } },
    ]) stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    await vi.waitFor(() => { expect(output).toContain('FINANCE_NOT_FOUND') })
    expect(output).toContain('"isError":true')
  })
})

describe('a bundled skill file that cannot be used', () => {
  it('stops the load with a configuration error', () => {
    expect(() => loadBundledFinanceSkill(new URL('./no-such-skill/SKILL.md', import.meta.url))).toThrow('cannot be read')
    expect(() => loadBundledFinanceSkill(new URL(import.meta.url))).toThrow('lacks front matter')
  })
})
