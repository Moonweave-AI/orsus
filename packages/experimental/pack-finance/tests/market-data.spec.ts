import { describe, expect, it } from 'vitest'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import {
  assertCcxtPublicEndpoint,
  MarketDataServiceImpl,
  resolveFinanceConfig,
  type FinanceHttpRequest,
  type FinanceHttpResponse,
  type FinanceTransport,
} from '../src/index.ts'

const ENCODER = new TextEncoder()

function jsonResponse(payload: unknown, status = 200, headers: Record<string, string> = {}): FinanceHttpResponse {
  return { status, headers, body: ENCODER.encode(JSON.stringify(payload)) }
}

function createMockTransport(handler: (request: FinanceHttpRequest) => FinanceHttpResponse): {
  readonly transport: FinanceTransport
  readonly requests: FinanceHttpRequest[]
} {
  const requests: FinanceHttpRequest[] = []
  return {
    requests,
    transport: {
      send(request) {
        requests.push(request)
        return Promise.resolve(handler(request))
      },
    },
  }
}

const FIXED_CLOCK: Clock = {
  ...systemClock,
  now: () => new Date('2025-03-15T12:00:00Z'),
  monotonicMs: () => 0,
}

describe('read-only point-in-time market-data adapters', () => {
  it('enforces asOf strictly on SEC EDGAR search, filings, and XBRL facts (filtering by filed date)', async () => {
    const mock = createMockTransport((req) => {
      if (req.url.includes('/LATEST/search-index')) {
        return jsonResponse({
          hits: {
            hits: [
              { _source: { adsh: '0000320193-25-000010', form: '10-K', file_date: '2025-02-20', display_names: ['Acme Corp'] } },
              { _source: { adsh: '0000320193-25-000042', form: '8-K', file_date: '2025-04-28', display_names: ['Acme Corp'] } },
              { _source: { adsh: '0000320193-25-000099', form: '8-K', display_names: ['Acme Corp'] } },
            ],
          },
        })
      }
      if (req.url.includes('/submissions/CIK0000320193.json')) {
        return jsonResponse({
          name: 'Acme Corp',
          filings: {
            recent: {
              accessionNumber: ['0000320193-25-000010', '0000320193-25-000042'],
              form: ['10-K', '10-Q'],
              filingDate: ['2025-02-20', '2025-05-01'],
              reportDate: ['2024-12-31', '2025-03-31'],
              primaryDocDescription: ['FY2024 10-K', 'Q1 2025 10-Q'],
            },
          },
        })
      }
      if (req.url.includes('/api/xbrl/companyfacts/CIK0000320193.json')) {
        return jsonResponse({
          entityName: 'Acme Corp',
          facts: {
            'us-gaap': {
              Revenues: {
                units: {
                  USD: [
                    // Original FY2024 filing before cutoff
                    { val: 4820000000, filed: '2025-02-20', end: '2024-12-31', fy: 2024, fp: 'FY', form: '10-K', accn: '0000320193-25-000010' },
                    // Restatement of FY2024 filed AFTER cutoff — must be dropped even though period end is 2024-12-31!
                    { val: 4790000000, filed: '2025-06-15', end: '2024-12-31', fy: 2024, fp: 'FY', form: '10-K/A', accn: '0000320193-25-000088' },
                    // Undated row — must be dropped!
                    { val: 9999999999, end: '2024-12-31' },
                  ],
                },
              },
            },
          },
        })
      }
      return jsonResponse({}, 404)
    })

    const spec = resolveFinanceConfig({ minIntervalMs: { 'sec-edgar': 0 } }, { env: {} })
    const service = new MarketDataServiceImpl({ spec, transport: mock.transport, clock: FIXED_CLOCK })

    const search = await service.secSearchFilings({ query: 'revenue', asOf: '2025-03-15' })
    expect(search.filings).toHaveLength(1)
    expect(search.filings[0]?.accessionNumber).toBe('0000320193-25-000010')
    expect(search.pit).toEqual({ asOf: '2025-03-15', droppedPostCutoffCount: 1, droppedUndatedCount: 1 })
    expect(search.evidence.contentHash).toMatch(/^[0-9a-f]{64}$/u)

    const filings = await service.secCompanyFilings({ cik: '320193', asOf: '2025-03-15' })
    expect(filings.cik).toBe('0000320193')
    expect(filings.filings).toHaveLength(1)
    expect(filings.pit.droppedPostCutoffCount).toBe(1)

    const xbrl = await service.secXbrlFacts({ cik: '320193', concept: 'Revenues', unit: 'USD', asOf: '2025-03-15' })
    expect(xbrl.facts).toHaveLength(1)
    expect(xbrl.facts[0]?.value).toBe(4820000000)
    expect(xbrl.pit).toEqual({ asOf: '2025-03-15', droppedPostCutoffCount: 1, droppedUndatedCount: 1 })

    // Missing asOf or endDate > asOf fails loud with CUTOFF_VIOLATION.
    await expect(service.secSearchFilings({ query: 'revenue' })).rejects.toMatchObject({ code: 'CUTOFF_VIOLATION' })
    await expect(service.secSearchFilings({ query: 'revenue', asOf: '2025-03-15', endDate: '2025-04-01' }))
      .rejects.toMatchObject({ code: 'CUTOFF_VIOLATION' })

    await service.dispose()
  })

  it('enforces ALFRED vintage realtime_start and observation date <= asOf on FRED series', async () => {
    const mock = createMockTransport(() => jsonResponse({
      observations: [
        { date: '2025-01-01', value: '315.2', realtime_start: '2025-02-12', realtime_end: '2025-03-15' },
        // Observation dated Feb 2025 but revised/released after cutoff — must be dropped!
        { date: '2025-02-01', value: '316.0', realtime_start: '2025-04-10', realtime_end: '9999-12-31' },
        // Missing FRED dot value — skipped
        { date: '2025-03-01', value: '.', realtime_start: '2025-03-10' },
        // Undated vintage — dropped
        { date: '2025-01-15', value: '315.5' },
      ],
    }))
    const spec = resolveFinanceConfig({ minIntervalMs: { fred: 0 } }, { env: {} })
    const service = new MarketDataServiceImpl({ spec, transport: mock.transport, clock: FIXED_CLOCK })

    const res = await service.fredSeriesObservations({ seriesId: 'CPIAUCSL', asOf: '2025-03-15' })
    expect(res.observations).toHaveLength(1)
    expect(res.observations[0]).toMatchObject({ date: '2025-01-01', value: 315.2, realtimeStart: '2025-02-12' })
    expect(res.pit).toEqual({ asOf: '2025-03-15', droppedPostCutoffCount: 1, droppedUndatedCount: 1 })
    expect(mock.requests[0]?.url).toContain('realtime_end=2025-03-15')
  })

  it('enforces point-in-time tradeDate and announceDate on AKShare and Baostock CN A-shares & HK equities', async () => {
    const mock = createMockTransport((req) => {
      if (req.url.includes('/bars')) {
        return jsonResponse({
          bars: [
            { tradeDate: '2025-03-14', open: 1500, high: 1520, low: 1490, close: 1515, volume: 22000 },
            { tradeDate: '2025-03-18', open: 1520, high: 1540, low: 1510, close: 1535, volume: 24000 },
          ],
        })
      }
      return jsonResponse({
        records: [
          { announceDate: '2025-03-10', reportPeriod: '2024-12-31', metric: 'revenue', value: 170000000000, currency: 'CNY' },
          { announceDate: '2025-04-20', reportPeriod: '2025-03-31', metric: 'revenue', value: 45000000000, currency: 'CNY' },
        ],
      })
    })
    const spec = resolveFinanceConfig({ minIntervalMs: { 'akshare-baostock': 0 } }, { env: {} })
    const service = new MarketDataServiceImpl({ spec, transport: mock.transport, clock: FIXED_CLOCK })

    const bars = await service.cnHkDailyBars({ symbol: '600519.SH', market: 'cn-a', asOf: '2025-03-15' })
    expect(bars.provider).toBe('baostock')
    expect(bars.bars).toHaveLength(1)
    expect(bars.pit.droppedPostCutoffCount).toBe(1)

    const hkFinancials = await service.cnHkFinancialReports({ symbol: '0700.HK', market: 'hk', asOf: '2025-03-15' })
    expect(hkFinancials.provider).toBe('akshare')
    expect(hkFinancials.records).toHaveLength(1)
    expect(hkFinancials.pit.droppedPostCutoffCount).toBe(1)

    await expect(service.cnHkDailyBars({ symbol: '0700.HK', market: 'hk', provider: 'baostock', asOf: '2025-03-15' }))
      .rejects.toMatchObject({ code: 'FINANCE_INPUT_INVALID' })
  })

  it('routes optional Tushare, Polygon, and Databento strictly through the credential gateway and refuses raw API keys', async () => {
    const noGatewaySpec = resolveFinanceConfig({}, { env: {} })
    const noGatewayService = new MarketDataServiceImpl({ spec: noGatewaySpec, clock: FIXED_CLOCK })
    await expect(noGatewayService.gatewayDailyBars({ provider: 'polygon', symbol: 'AAPL', asOf: '2025-03-15' }))
      .rejects.toMatchObject({ code: 'FINANCE_CREDENTIAL_GATEWAY_REQUIRED' })

    const mock = createMockTransport((req) => {
      if (req.url.includes('/tushare/')) {
        return jsonResponse({
          data: {
            fields: ['ts_code', 'trade_date', 'open', 'high', 'low', 'close', 'vol'],
            items: [
              ['600519.SH', '20250314', 1500, 1520, 1490, 1515, 22000],
              ['600519.SH', '20250320', 1530, 1550, 1520, 1545, 21000],
            ],
          },
        })
      }
      if (req.url.includes('/polygon/v2/aggs')) {
        return jsonResponse({
          results: [
            { t: Date.parse('2025-03-14T00:00:00Z'), o: 210, h: 215, l: 209, c: 214, v: 50000000 },
            { t: Date.parse('2025-03-19T00:00:00Z'), o: 215, h: 220, l: 214, c: 218, v: 48000000 },
          ],
        })
      }
      return jsonResponse({
        records: [
          { ts_event: '2025-03-14T16:00:00Z', open: 210, high: 215, low: 209, close: 214, volume: 50000000 },
        ],
      })
    })
    const gwSpec = resolveFinanceConfig({
      credentialGatewayBaseUrl: 'http://127.0.0.1:18080',
      minIntervalMs: { tushare: 0, polygon: 0, databento: 0 },
    }, { env: {} })
    const gwService = new MarketDataServiceImpl({ spec: gwSpec, transport: mock.transport, clock: FIXED_CLOCK })

    // Direct apiKey in request is always refused.
    await expect(gwService.gatewayDailyBars({ provider: 'polygon', symbol: 'AAPL', asOf: '2025-03-15', apiKey: 'raw_key' }))
      .rejects.toMatchObject({ code: 'FINANCE_CREDENTIAL_GATEWAY_REQUIRED' })

    const tushareBars = await gwService.gatewayDailyBars({ provider: 'tushare', symbol: '600519.SH', asOf: '2025-03-15' })
    expect(tushareBars.bars).toHaveLength(1)
    expect(tushareBars.pit.droppedPostCutoffCount).toBe(1)
    expect(mock.requests[0]?.url).toBe('http://127.0.0.1:18080/tushare/')

    const polygonBars = await gwService.gatewayDailyBars({ provider: 'polygon', symbol: 'AAPL', asOf: '2025-03-15' })
    expect(polygonBars.bars).toHaveLength(1)
    expect(mock.requests[1]?.url).toContain('http://127.0.0.1:18080/polygon/v2/aggs/ticker/AAPL/')

    const databentoBars = await gwService.gatewayDailyBars({ provider: 'databento', symbol: 'AAPL', asOf: '2025-03-15' })
    expect(databentoBars.bars).toHaveLength(1)
    expect(mock.requests[2]?.url).toContain('http://127.0.0.1:18080/databento/v0/timeseries.get_range')
  })

  it('restricts CCXT strictly to unauthenticated public endpoints and refuses historical live snapshots', async () => {
    expect(() => { assertCcxtPublicEndpoint('createOrder') }).toThrow(expect.objectContaining({ code: 'FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED' }))
    expect(() => { assertCcxtPublicEndpoint('private/account') }).toThrow(expect.objectContaining({ code: 'FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED' }))
    expect(() => { assertCcxtPublicEndpoint('withdraw') }).toThrow(expect.objectContaining({ code: 'FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED' }))

    const mock = createMockTransport((req) => {
      if (req.url.includes('/klines')) {
        return jsonResponse([
          [Date.parse('2025-03-14T00:00:00Z'), '82000', '84000', '81500', '83500', '1200'],
          [Date.parse('2025-03-17T00:00:00Z'), '84000', '86000', '83500', '85500', '1500'],
        ])
      }
      if (req.url.includes('/trades')) {
        return jsonResponse([
          { id: 't1', timestamp: Date.parse('2025-03-15T10:00:00Z'), price: 83600, amount: 0.25, side: 'buy' },
          { id: 't2', timestamp: Date.parse('2025-03-16T00:00:01Z'), price: 84100, amount: 0.5, side: 'sell' },
        ])
      }
      return jsonResponse({ timestamp: Date.parse('2025-03-15T12:00:00Z'), bid: 83590, ask: 83600 })
    })
    const spec = resolveFinanceConfig({ minIntervalMs: { 'ccxt-public': 0 } }, { env: {} })
    const service = new MarketDataServiceImpl({ spec, transport: mock.transport, clock: FIXED_CLOCK })

    const ohlcv = await service.ccxtPublicOhlcv({ exchange: 'binance', symbol: 'BTC/USDT', asOf: '2025-03-15' })
    expect(ohlcv.candles).toHaveLength(1)
    expect(ohlcv.pit.droppedPostCutoffCount).toBe(1)

    const trades = await service.ccxtPublicTrades({ exchange: 'binance', symbol: 'BTC/USDT', asOf: '2025-03-15' })
    expect(trades.trades).toHaveLength(1)
    expect(trades.pit.droppedPostCutoffCount).toBe(1)

    // Private endpoint or caller-supplied exchange keys are refused.
    await expect(service.ccxtPublicTrades({ exchange: 'binance', symbol: 'BTC/USDT', asOf: '2025-03-15', endpoint: 'myTrades' }))
      .rejects.toMatchObject({ code: 'FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED' })
    await expect(service.ccxtPublicOhlcv({ exchange: 'binance', symbol: 'BTC/USDT', asOf: '2025-03-15', apiKey: 'k', secret: 's' }))
      .rejects.toMatchObject({ code: 'FINANCE_TRADING_KEY_REFUSED' })

    // Live orderbook/ticker refuses historical asOf loudly with FINANCE_AS_OF_UNSUPPORTED,
    // refuses future asOf with CUTOFF_VIOLATION, and works when asOf matches todayUtc.
    await expect(service.ccxtPublicSnapshot({ exchange: 'binance', symbol: 'BTC/USDT', operation: 'orderbook', asOf: '2024-06-01' }))
      .rejects.toMatchObject({ code: 'FINANCE_AS_OF_UNSUPPORTED' })
    await expect(service.ccxtPublicSnapshot({ exchange: 'binance', symbol: 'BTC/USDT', operation: 'ticker', asOf: '2025-04-01' }))
      .rejects.toMatchObject({ code: 'CUTOFF_VIOLATION' })
    const liveToday = await service.ccxtPublicSnapshot({ exchange: 'binance', symbol: 'BTC/USDT', operation: 'ticker', asOf: '2025-03-15' })
    expect(liveToday.date).toBe('2025-03-15')
  })
})
