/**
 * Read-only point-in-time AKShare and Baostock adapter for China A-shares (`cn-a`) and Hong Kong (`hk`)
 * equities. Filters daily bars by `tradeDate <= asOf` and financial disclosures by `announceDate <= asOf`.
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/adapters/akshare-baostock
 */

import type { FinanceSpec } from '../../config.ts'
import { PackFinanceError } from '../../errors.ts'
import type { FinanceHttpClient } from '../http.ts'
import {
  createFinanceEvidenceSource,
  filterPointInTime,
  resolveAsOf,
  resolveDateBounds,
  resolveLimit,
} from '../pit.ts'
import type {
  CnHkBar,
  CnHkBarsRequest,
  CnHkBarsResult,
  CnHkFinancialRecord,
  CnHkFinancialsRequest,
  CnHkFinancialsResult,
  CnHkProvider,
} from '../types.ts'

const DECODER = new TextDecoder()
const SYMBOL_PATTERN = /^[A-Za-z0-9._-]{1,24}$/u

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function parseJson(bytes: Uint8Array, label: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(DECODER.decode(bytes))
    const obj = asRecord(parsed)
    if (obj === undefined) {
      throw new PackFinanceError(`akshare-baostock ${label} response must be a JSON object`, 'FINANCE_HTTP')
    }
    return obj
  } catch (error: unknown) {
    if (error instanceof PackFinanceError) throw error
    throw new PackFinanceError(`akshare-baostock ${label} returned malformed JSON`, 'FINANCE_HTTP', { cause: error })
  }
}

function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Fetch point-in-time China A-share or Hong Kong daily OHLCV bars via AKShare or Baostock.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - symbol, market (`cn-a` or `hk`), optional provider/dates, and `asOf`.
 * @returns daily bars with `tradeDate <= asOf` plus point-in-time audit and evidence descriptor.
 */
export async function queryCnHkDailyBars(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: CnHkBarsRequest,
): Promise<CnHkBarsResult> {
  const symbol = request.symbol.trim()
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new PackFinanceError(`CN/HK symbol "${request.symbol}" is invalid`, 'FINANCE_INPUT_INVALID')
  }
  const provider: CnHkProvider = request.provider ?? (request.market === 'hk' ? 'akshare' : 'baostock')
  if (request.market === 'hk' && provider === 'baostock') {
    throw new PackFinanceError('baostock supports China A-shares only; use provider "akshare" for Hong Kong equities', 'FINANCE_INPUT_INVALID')
  }
  const asOf = resolveAsOf(request.asOf, spec, 'cn_hk_daily_bars')
  const bounds = resolveDateBounds(asOf, request.startDate, request.endDate, 'cn_hk_daily_bars')
  const limit = resolveLimit(request.limit, spec)

  const url = new URL(`${spec.baseUrls.akshareBaostock}/v1/${provider}/bars`)
  url.searchParams.set('symbol', symbol)
  url.searchParams.set('market', request.market)
  url.searchParams.set('adjust', request.adjust ?? 'qfq')
  url.searchParams.set('as_of', asOf)
  url.searchParams.set('end_date', bounds.endDate)
  if (bounds.startDate !== undefined) url.searchParams.set('start_date', bounds.startDate)

  const { response, retrievedAt } = await client.get({
    adapter: 'akshare-baostock',
    url: url.href,
    signal: request.signal,
  })
  const payload = parseJson(response.body, 'bars')
  const rawBars = Array.isArray(payload['bars'])
    ? payload['bars']
    : Array.isArray(payload['rows']) ? payload['rows'] : []

  interface CandidateBar {
    readonly bar: CnHkBar
    readonly rawDate: unknown
  }

  const candidates: CandidateBar[] = []
  for (const row of rawBars) {
    const obj = asRecord(row)
    if (obj === undefined) continue
    const open = numberOf(obj['open'])
    const high = numberOf(obj['high'])
    const low = numberOf(obj['low'])
    const close = numberOf(obj['close'])
    const volume = numberOf(obj['volume'])
    if (open === undefined || high === undefined || low === undefined || close === undefined || volume === undefined) continue
    const rawDate = obj['tradeDate'] ?? obj['trade_date'] ?? obj['date']
    const tradeDate = stringOf(rawDate) ?? ''
    const amount = numberOf(obj['amount'])
    candidates.push({
      rawDate,
      bar: {
        symbol,
        market: request.market,
        tradeDate,
        open,
        high,
        low,
        close,
        volume,
        ...(amount === undefined ? {} : { amount }),
      },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawDate)
  const bars = kept.slice(0, limit).map(item => item.bar)
  return {
    adapter: 'akshare-baostock',
    provider,
    symbol,
    market: request.market,
    bars,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'akshare-baostock',
      url: url.href,
      payload: response.body,
      asOf,
      retrievedAt,
      title: `${provider.toUpperCase()} ${request.market} bars for ${symbol} (as of ${asOf})`,
    }),
  }
}

/**
 * Fetch point-in-time China A-share or Hong Kong financial disclosures filtered strictly by public
 * `announceDate <= asOf` so unannounced quarterly or annual results never leak.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - symbol, market, optional provider, and `asOf`.
 * @returns disclosures announced on or before `asOf` plus point-in-time audit and evidence descriptor.
 */
export async function queryCnHkFinancialReports(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: CnHkFinancialsRequest,
): Promise<CnHkFinancialsResult> {
  const symbol = request.symbol.trim()
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new PackFinanceError(`CN/HK symbol "${request.symbol}" is invalid`, 'FINANCE_INPUT_INVALID')
  }
  const provider: CnHkProvider = request.provider ?? (request.market === 'hk' ? 'akshare' : 'baostock')
  if (request.market === 'hk' && provider === 'baostock') {
    throw new PackFinanceError('baostock supports China A-shares only; use provider "akshare" for Hong Kong equities', 'FINANCE_INPUT_INVALID')
  }
  const asOf = resolveAsOf(request.asOf, spec, 'cn_hk_financial_reports')
  const limit = resolveLimit(request.limit, spec)

  const url = new URL(`${spec.baseUrls.akshareBaostock}/v1/${provider}/financials`)
  url.searchParams.set('symbol', symbol)
  url.searchParams.set('market', request.market)
  url.searchParams.set('as_of', asOf)

  const { response, retrievedAt } = await client.get({
    adapter: 'akshare-baostock',
    url: url.href,
    signal: request.signal,
  })
  const payload = parseJson(response.body, 'financials')
  const rawRecords = Array.isArray(payload['records'])
    ? payload['records']
    : Array.isArray(payload['rows']) ? payload['rows'] : []

  interface CandidateRecord {
    readonly record: CnHkFinancialRecord
    readonly rawAnnounceDate: unknown
  }

  const defaultCurrency = request.market === 'hk' ? 'HKD' : 'CNY'
  const candidates: CandidateRecord[] = []
  for (const row of rawRecords) {
    const obj = asRecord(row)
    if (obj === undefined) continue
    const metric = stringOf(obj['metric'])
    const value = numberOf(obj['value'])
    const reportPeriod = stringOf(obj['reportPeriod'] ?? obj['report_period'] ?? obj['end_date'])
    if (metric === undefined || value === undefined || reportPeriod === undefined) continue
    const rawAnnounceDate = obj['announceDate'] ?? obj['announce_date'] ?? obj['ann_date'] ?? obj['pubDate']
    const announceDate = stringOf(rawAnnounceDate) ?? ''
    const currency = stringOf(obj['currency']) ?? defaultCurrency
    candidates.push({
      rawAnnounceDate,
      record: {
        symbol,
        market: request.market,
        announceDate,
        reportPeriod,
        metric,
        value,
        currency,
      },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawAnnounceDate)
  const records = kept.slice(0, limit).map(item => item.record)
  return {
    adapter: 'akshare-baostock',
    provider,
    symbol,
    market: request.market,
    records,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'akshare-baostock',
      url: url.href,
      payload: response.body,
      asOf,
      retrievedAt,
      title: `${provider.toUpperCase()} ${request.market} financials for ${symbol} (as of ${asOf})`,
    }),
  }
}
