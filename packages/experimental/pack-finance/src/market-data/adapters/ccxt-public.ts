/**
 * Read-only point-in-time CCXT public market-data adapter.
 * Permits public market-data endpoints ONLY (OHLCV klines, public trades, and live ticker/orderbook
 * when `asOf` equals the current UTC day). Refuses any authenticated, private, order, account, margin,
 * or withdrawal endpoint with `FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED`, and refuses caller-supplied
 * exchange credentials with `FINANCE_TRADING_KEY_REFUSED`.
 * @module @moonweaveai/orsus-experimental-pack-finance/market-data/adapters/ccxt-public
 */

import type { FinanceSpec } from '../../config.ts'
import { PackFinanceError } from '../../errors.ts'
import type { FinanceHttpClient } from '../http.ts'
import {
  assertLiveSnapshotAsOf,
  createFinanceEvidenceSource,
  filterPointInTime,
  resolveAsOf,
  resolveDateBounds,
  resolveLimit,
  utcEndOfDayMs,
  utcStartOfDayMs,
} from '../pit.ts'
import { asRecord, numberOf, parsePayloadJson, parsePayloadObject } from '../payload.ts'
import type {
  CcxtCandle,
  CcxtOhlcvRequest,
  CcxtOhlcvResult,
  CcxtPublicTrade,
  CcxtSnapshotRequest,
  CcxtSnapshotResult,
  CcxtTradesRequest,
  CcxtTradesResult,
} from '../types.ts'

const EXCHANGE_PATTERN = /^[a-z0-9_-]{2,32}$/u
const PAIR_PATTERN = /^[A-Za-z0-9]{2,16}[/_-][A-Za-z0-9]{2,16}$/u
const ALLOWED_TIMEFRAMES = new Set(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'])

/** Public-only CCXT REST endpoint allowlist. */
export const ALLOWED_CCXT_PUBLIC_ENDPOINTS: ReadonlySet<string> = new Set([
  'klines',
  'ohlcv',
  'trades',
  'aggtrades',
  'ticker',
  'depth',
  'orderbook',
  'exchangeinfo',
  'markets',
])

const PRIVATE_ENDPOINT_PATTERNS: readonly RegExp[] = [
  /(?:order|trade_create|account|balance|position|margin|borrow|repay|withdraw|deposit|transfer)/i,
  /(?:private|api_key|listenkey|mytrades|openorders|allorders|user|wallet|funding|subaccount|swap|convert)/i,
]

/**
 * Verify that a CCXT endpoint name is strictly on the public market-data allowlist and not a private,
 * authenticated, order, account, or withdrawal endpoint.
 * @param endpoint - requested CCXT endpoint or method name.
 * @throws PackFinanceError `FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED` when the endpoint is private or outside the public allowlist.
 */
export function assertCcxtPublicEndpoint(endpoint: string): void {
  const normalized = endpoint.trim().toLowerCase().replace(/^\/+/u, '')
  if (
    normalized === ''
    || PRIVATE_ENDPOINT_PATTERNS.some(pattern => pattern.test(normalized))
    || !ALLOWED_CCXT_PUBLIC_ENDPOINTS.has(normalized)
  ) {
    throw new PackFinanceError(
      `FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED: CCXT endpoint "${endpoint}" is refused; pack-finance allows strictly unauthenticated public market-data endpoints (${[...ALLOWED_CCXT_PUBLIC_ENDPOINTS].join(', ')}).`,
      'FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED',
    )
  }
}

function assertNoExchangeCredentials(apiKey?: string, secret?: string): void {
  if ((apiKey !== undefined && apiKey.trim() !== '') || (secret !== undefined && secret.trim() !== '')) {
    throw new PackFinanceError(
      'FINANCE_TRADING_KEY_REFUSED: CCXT public market-data adapter refuses apiKey and secret fields; authenticated exchange access is permanently disabled.',
      'FINANCE_TRADING_KEY_REFUSED',
    )
  }
}

function normalizeExchangeAndSymbol(
  exchange: string,
  symbol: string,
): { readonly exchange: string; readonly symbol: string; readonly compactSymbol: string } {
  const cleanExchange = exchange.trim().toLowerCase()
  if (!EXCHANGE_PATTERN.test(cleanExchange)) {
    throw new PackFinanceError(`CCXT exchange "${exchange}" is invalid`, 'FINANCE_INPUT_INVALID')
  }
  const cleanSymbol = symbol.trim().toUpperCase()
  if (!PAIR_PATTERN.test(cleanSymbol)) {
    throw new PackFinanceError(`CCXT symbol "${symbol}" must be a spot pair such as BTC/USDT`, 'FINANCE_INPUT_INVALID')
  }
  const compactSymbol = cleanSymbol.replace(/[/_-]/gu, '')
  return { exchange: cleanExchange, symbol: cleanSymbol, compactSymbol }
}

/**
 * Fetch one CCXT public endpoint and decode its JSON body.
 * @param client - shared rate-limited HTTP client.
 * @param url - endpoint URL with its query.
 * @param subject - message prefix of malformed-body errors, for example `CCXT public trades`.
 * @param signal - optional cancellation signal.
 * @returns the response, its retrieval time, and the parsed body.
 * @throws PackFinanceError `FINANCE_HTTP` when the body is not JSON.
 */
async function getCcxtJson(
  client: FinanceHttpClient,
  url: URL,
  subject: string,
  signal: AbortSignal | undefined,
): Promise<{ readonly body: Uint8Array; readonly retrievedAt: number; readonly parsed: unknown }> {
  const { response, retrievedAt } = await client.get({
    adapter: 'ccxt-public',
    url: url.href,
    signal,
  })
  return { body: response.body, retrievedAt, parsed: parsePayloadJson(response.body, subject) }
}

/**
 * Read the candle columns of an object-form kline in array-form order.
 * @param obj - kline object, or `undefined` for a non-object entry.
 * @returns `[timestamp, open, high, low, close, volume]` raw values; `undefined` when `obj` is `undefined`.
 */
function candleColumns(obj: Record<string, unknown> | undefined): readonly unknown[] | undefined {
  if (obj === undefined) return undefined
  return [obj['timestamp'] ?? obj['openTime'], obj['open'], obj['high'], obj['low'], obj['close'], obj['volume']]
}

/**
 * Fetch public cryptocurrency OHLCV candles from CCXT public endpoints strictly filtered to `<= asOf`.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - exchange, symbol, timeframe, optional dates, and `asOf`.
 * @returns point-in-time public candles plus audit counts and evidence descriptor.
 */
export async function queryCcxtPublicOhlcv(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: CcxtOhlcvRequest,
): Promise<CcxtOhlcvResult> {
  assertNoExchangeCredentials(request.apiKey, request.secret)
  assertCcxtPublicEndpoint('klines')
  const { exchange, symbol, compactSymbol } = normalizeExchangeAndSymbol(request.exchange, request.symbol)
  const timeframe = (request.timeframe ?? '1d').trim()
  if (!ALLOWED_TIMEFRAMES.has(timeframe)) {
    throw new PackFinanceError(`CCXT timeframe "${timeframe}" is unsupported`, 'FINANCE_INPUT_INVALID')
  }
  const asOf = resolveAsOf(request.asOf, spec, 'ccxt_public_ohlcv')
  const bounds = resolveDateBounds(asOf, request.startDate, request.endDate, 'ccxt_public_ohlcv')
  const limit = resolveLimit(request.limit, spec)

  const url = new URL(`${spec.baseUrls.ccxtPublic}/klines`)
  url.searchParams.set('exchange', exchange)
  url.searchParams.set('symbol', compactSymbol)
  url.searchParams.set('interval', timeframe)
  url.searchParams.set('endTime', String(utcEndOfDayMs(bounds.endDate)))
  if (bounds.startDate !== undefined) url.searchParams.set('startTime', String(utcStartOfDayMs(bounds.startDate)))
  url.searchParams.set('limit', String(limit))

  const { body, retrievedAt, parsed } = await getCcxtJson(client, url, 'CCXT public klines', request.signal)
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(asRecord(parsed)?.['candles']) ? (asRecord(parsed)?.['candles'] as unknown[]) : []

  interface CandidateCandle {
    readonly candle: CcxtCandle
    readonly rawTimestamp: unknown
  }

  const candidates: CandidateCandle[] = []
  for (const entry of rawList) {
    const columns = Array.isArray(entry) ? entry : candleColumns(asRecord(entry))
    if (columns === undefined) continue
    const ts = numberOf(columns[0])
    const open = numberOf(columns[1])
    const high = numberOf(columns[2])
    const low = numberOf(columns[3])
    const close = numberOf(columns[4])
    const volume = numberOf(columns[5])
    if (open === undefined || high === undefined || low === undefined || close === undefined || volume === undefined) continue
    const date = ts !== undefined ? new Date(ts).toISOString().slice(0, 10) : ''
    candidates.push({
      rawTimestamp: ts,
      candle: { timestamp: ts ?? 0, date, open, high, low, close, volume },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawTimestamp)
  const candles = kept.slice(0, limit).map(item => item.candle)
  return {
    adapter: 'ccxt-public',
    exchange,
    symbol,
    timeframe,
    candles,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'ccxt-public',
      url: url.href,
      payload: body,
      asOf,
      retrievedAt,
      title: `CCXT public OHLCV ${exchange}:${symbol} ${timeframe} (as of ${asOf})`,
    }),
  }
}

/**
 * Fetch public cryptocurrency trades from CCXT public endpoints strictly filtered to `<= asOf`.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - exchange, symbol, optional endpoint check, and `asOf`.
 * @returns point-in-time public trades plus audit counts and evidence descriptor.
 */
export async function queryCcxtPublicTrades(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: CcxtTradesRequest,
): Promise<CcxtTradesResult> {
  assertNoExchangeCredentials(request.apiKey, request.secret)
  const endpoint = request.endpoint ?? 'trades'
  assertCcxtPublicEndpoint(endpoint)
  const { exchange, symbol, compactSymbol } = normalizeExchangeAndSymbol(request.exchange, request.symbol)
  const asOf = resolveAsOf(request.asOf, spec, 'ccxt_public_trades')
  const limit = resolveLimit(request.limit, spec)

  const url = new URL(`${spec.baseUrls.ccxtPublic}/${endpoint.toLowerCase()}`)
  url.searchParams.set('exchange', exchange)
  url.searchParams.set('symbol', compactSymbol)
  url.searchParams.set('limit', String(limit))

  const { body, retrievedAt, parsed } = await getCcxtJson(client, url, 'CCXT public trades', request.signal)
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(asRecord(parsed)?.['trades']) ? (asRecord(parsed)?.['trades'] as unknown[]) : []

  interface CandidateTrade {
    readonly trade: CcxtPublicTrade
    readonly rawTimestamp: unknown
  }

  const candidates: CandidateTrade[] = []
  for (const entry of rawList) {
    const obj = asRecord(entry)
    if (obj === undefined) continue
    const price = numberOf(obj['price'] ?? obj['p'])
    const amount = numberOf(obj['amount'] ?? obj['qty'] ?? obj['q'])
    if (price === undefined || amount === undefined) continue
    const ts = numberOf(obj['timestamp'] ?? obj['time'] ?? obj['T'])
    const rawId = obj['id'] ?? obj['a']
    const id = typeof rawId === 'string' || typeof rawId === 'number'
      ? String(rawId)
      : `${String(ts ?? 0)}-${String(price)}`
    const sideRaw = obj['side']
    const side = sideRaw === 'buy' || sideRaw === 'sell' ? sideRaw : undefined
    const date = ts !== undefined ? new Date(ts).toISOString().slice(0, 10) : ''
    candidates.push({
      rawTimestamp: ts,
      trade: {
        id,
        timestamp: ts ?? 0,
        date,
        price,
        amount,
        ...(side === undefined ? {} : { side }),
      },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawTimestamp)
  const trades = kept.slice(0, limit).map(item => item.trade)
  return {
    adapter: 'ccxt-public',
    exchange,
    symbol,
    trades,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'ccxt-public',
      url: url.href,
      payload: body,
      asOf,
      retrievedAt,
      title: `CCXT public trades ${exchange}:${symbol} (as of ${asOf})`,
    }),
  }
}

/**
 * Fetch a live public ticker or orderbook snapshot from CCXT public endpoints.
 * Refuses historical `asOf` cutoffs loudly with `FINANCE_AS_OF_UNSUPPORTED` because live orderbooks
 * and tickers cannot be reconstructed point-in-time.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - exchange, symbol, snapshot operation (`ticker` or `orderbook`), and `asOf`.
 * @returns live snapshot when `asOf` matches the current UTC day.
 */
export async function queryCcxtPublicSnapshot(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: CcxtSnapshotRequest,
): Promise<CcxtSnapshotResult> {
  assertNoExchangeCredentials(request.apiKey, request.secret)
  const endpoint = request.operation === 'orderbook' ? 'depth' : 'ticker'
  assertCcxtPublicEndpoint(endpoint)
  const { exchange, symbol, compactSymbol } = normalizeExchangeAndSymbol(request.exchange, request.symbol)
  const asOf = resolveAsOf(request.asOf, spec, `ccxt_public_${request.operation}`)
  assertLiveSnapshotAsOf(asOf, client.nowMs(), `ccxt_public_${request.operation}`)

  const url = new URL(`${spec.baseUrls.ccxtPublic}/${endpoint}`)
  url.searchParams.set('exchange', exchange)
  url.searchParams.set('symbol', compactSymbol)

  const { response, retrievedAt } = await client.get({
    adapter: 'ccxt-public',
    url: url.href,
    signal: request.signal,
  })
  const payload = parsePayloadObject(response.body, `CCXT public ${request.operation}`)
  const timestamp = numberOf(payload['timestamp'] ?? payload['closeTime']) ?? retrievedAt
  const date = new Date(timestamp).toISOString().slice(0, 10)
  return {
    adapter: 'ccxt-public',
    exchange,
    symbol,
    operation: request.operation,
    timestamp,
    date,
    payload,
    pit: {
      asOf,
      droppedPostCutoffCount: 0,
      droppedUndatedCount: 0,
    },
    evidence: createFinanceEvidenceSource({
      adapter: 'ccxt-public',
      url: url.href,
      payload: response.body,
      asOf,
      retrievedAt,
      title: `CCXT public ${request.operation} ${exchange}:${symbol} (as of ${asOf})`,
    }),
  }
}
