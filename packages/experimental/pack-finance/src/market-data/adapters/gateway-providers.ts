/**
 * Read-only point-in-time adapter for optional paid market-data providers (`tushare`, `polygon`,
 * `databento`) routed strictly through the Host credential gateway (`credentialGatewayBaseUrl`).
 * Refuses direct raw API keys and fails loud with `FINANCE_CREDENTIAL_GATEWAY_REQUIRED` when the
 * credential gateway is not configured.
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/adapters/gateway-providers
 */

import type { FinanceSpec, GatewayOnlyAdapterId } from '../../config.ts'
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
  GatewayBar,
  GatewayBarsRequest,
  GatewayBarsResult,
  GatewayFinancialRecord,
  GatewayFinancialsRequest,
  GatewayFinancialsResult,
} from '../types.ts'

const DECODER = new TextDecoder()
const SYMBOL_PATTERN = /^[A-Za-z0-9._:/-]{1,32}$/u

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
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

function requireGatewayBase(spec: FinanceSpec, provider: GatewayOnlyAdapterId, rawApiKey?: string): string {
  if (rawApiKey !== undefined && rawApiKey.trim() !== '') {
    throw new PackFinanceError(
      `FINANCE_CREDENTIAL_GATEWAY_REQUIRED: provider "${provider}" refuses direct API keys in request arguments; route credentials exclusively through the Host credential gateway.`,
      'FINANCE_CREDENTIAL_GATEWAY_REQUIRED',
    )
  }
  if (spec.credentialGatewayBaseUrl === undefined) {
    throw new PackFinanceError(
      `FINANCE_CREDENTIAL_GATEWAY_REQUIRED: optional paid provider "${provider}" requires credentialGatewayBaseUrl to be configured so secrets stay in the Host credential gateway.`,
      'FINANCE_CREDENTIAL_GATEWAY_REQUIRED',
    )
  }
  const serviceSegment = spec.gatewayServices[provider]
  return `${spec.credentialGatewayBaseUrl}/${serviceSegment}`
}

function parseJsonPayload(bytes: Uint8Array, provider: GatewayOnlyAdapterId): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(DECODER.decode(bytes))
    const obj = asRecord(parsed)
    if (obj === undefined) {
      throw new PackFinanceError(`gateway provider "${provider}" response must be a JSON object`, 'FINANCE_HTTP')
    }
    return obj
  } catch (error: unknown) {
    if (error instanceof PackFinanceError) throw error
    throw new PackFinanceError(`gateway provider "${provider}" returned malformed JSON`, 'FINANCE_HTTP', { cause: error })
  }
}

function normalizeCompactIsoDate(raw: unknown): string | undefined {
  const text = stringOf(raw)
  if (text === undefined) return undefined
  const compact = /^(\d{4})(\d{2})(\d{2})$/u.exec(text)
  if (compact?.[1] !== undefined && compact[2] !== undefined && compact[3] !== undefined) {
    return `${compact[1]}-${compact[2]}-${compact[3]}`
  }
  return text
}

function parseTushareRows(payload: Record<string, unknown>): readonly Record<string, unknown>[] {
  const data = asRecord(payload['data'])
  const fields = Array.isArray(data?.['fields']) ? data['fields'].filter((item): item is string => typeof item === 'string') : []
  const items = Array.isArray(data?.['items']) ? data['items'] : []
  const rows: Record<string, unknown>[] = []
  for (const item of items) {
    if (!Array.isArray(item)) continue
    const row: Record<string, unknown> = {}
    for (let idx = 0; idx < fields.length; idx += 1) {
      const key = fields[idx]
      if (key !== undefined) row[key] = item[idx]
    }
    rows.push(row)
  }
  return rows
}

/**
 * Fetch point-in-time historical OHLCV bars from `tushare`, `polygon`, or `databento` via the Host
 * credential gateway.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - paid provider id, symbol, optional dataset/dates, and `asOf`.
 * @returns point-in-time bars (`tradeDate <= asOf`) plus audit counts and evidence descriptor.
 */
export async function queryGatewayDailyBars(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: GatewayBarsRequest,
): Promise<GatewayBarsResult> {
  const symbol = request.symbol.trim()
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new PackFinanceError(`gateway symbol "${request.symbol}" is invalid`, 'FINANCE_INPUT_INVALID')
  }
  const gatewayBase = requireGatewayBase(spec, request.provider, request.apiKey)
  const asOf = resolveAsOf(request.asOf, spec, `${request.provider}_daily_bars`)
  const bounds = resolveDateBounds(asOf, request.startDate, request.endDate, `${request.provider}_daily_bars`)
  const limit = resolveLimit(request.limit, spec)

  let urlHref: string
  let bodyBytes: Uint8Array
  let retrievedAt: number
  let rawRows: readonly Record<string, unknown>[] = []

  if (request.provider === 'tushare') {
    urlHref = `${gatewayBase}/`
    const queryBody = JSON.stringify({
      api_name: 'daily',
      params: {
        ts_code: symbol,
        ...(bounds.startDate === undefined ? {} : { start_date: bounds.startDate.replaceAll('-', '') }),
        end_date: bounds.endDate.replaceAll('-', ''),
      },
      fields: 'ts_code,trade_date,open,high,low,close,vol',
    })
    const result = await client.postGatewayQuery({
      adapter: 'tushare',
      url: urlHref,
      body: queryBody,
      signal: request.signal,
    })
    bodyBytes = result.response.body
    retrievedAt = result.retrievedAt
    rawRows = parseTushareRows(parseJsonPayload(bodyBytes, 'tushare'))
  } else if (request.provider === 'polygon') {
    const start = bounds.startDate ?? bounds.endDate
    const url = new URL(`${gatewayBase}/v2/aggs/ticker/${encodeURIComponent(symbol)}/range/1/day/${start}/${bounds.endDate}`)
    url.searchParams.set('adjusted', 'true')
    url.searchParams.set('sort', 'asc')
    url.searchParams.set('limit', String(limit))
    urlHref = url.href
    const result = await client.get({
      adapter: 'polygon',
      url: urlHref,
      signal: request.signal,
    })
    bodyBytes = result.response.body
    retrievedAt = result.retrievedAt
    const payload = parseJsonPayload(bodyBytes, 'polygon')
    const results = Array.isArray(payload['results']) ? payload['results'] : []
    rawRows = results.flatMap((row) => {
      const obj = asRecord(row)
      return obj === undefined ? [] : [obj]
    })
  } else {
    const dataset = (request.dataset ?? 'XNAS.ITCH').trim()
    const url = new URL(`${gatewayBase}/v0/timeseries.get_range`)
    url.searchParams.set('dataset', dataset)
    url.searchParams.set('symbols', symbol)
    url.searchParams.set('schema', 'ohlcv-1d')
    url.searchParams.set('end', `${bounds.endDate}T23:59:59Z`)
    if (bounds.startDate !== undefined) url.searchParams.set('start', `${bounds.startDate}T00:00:00Z`)
    url.searchParams.set('encoding', 'json')
    urlHref = url.href
    const result = await client.get({
      adapter: 'databento',
      url: urlHref,
      signal: request.signal,
    })
    bodyBytes = result.response.body
    retrievedAt = result.retrievedAt
    const payload = parseJsonPayload(bodyBytes, 'databento')
    const records = Array.isArray(payload['records']) ? payload['records'] : []
    rawRows = records.flatMap((row) => {
      const obj = asRecord(row)
      return obj === undefined ? [] : [obj]
    })
  }

  interface CandidateBar {
    readonly bar: GatewayBar
    readonly rawDate: unknown
  }

  const candidates: CandidateBar[] = []
  for (const row of rawRows) {
    const open = numberOf(row['open'] ?? row['o'])
    const high = numberOf(row['high'] ?? row['h'])
    const low = numberOf(row['low'] ?? row['l'])
    const close = numberOf(row['close'] ?? row['c'])
    const volume = numberOf(row['volume'] ?? row['vol'] ?? row['v'])
    if (open === undefined || high === undefined || low === undefined || close === undefined || volume === undefined) continue
    const rawDate = normalizeCompactIsoDate(row['trade_date'] ?? row['tradeDate'] ?? row['date'])
      ?? row['t']
      ?? row['ts_event']
    const tradeDate = typeof rawDate === 'number' && Number.isFinite(rawDate)
      ? new Date(rawDate).toISOString().slice(0, 10)
      : typeof rawDate === 'string' ? rawDate.slice(0, 10) : ''
    candidates.push({
      rawDate,
      bar: { symbol, tradeDate, open, high, low, close, volume },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawDate)
  const bars = kept.slice(0, limit).map(item => item.bar)
  return {
    adapter: request.provider,
    symbol,
    bars,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: request.provider,
      url: urlHref,
      payload: bodyBytes,
      asOf,
      retrievedAt,
      title: `${request.provider} gateway bars for ${symbol} (as of ${asOf})`,
    }),
  }
}

/**
 * Fetch point-in-time financial disclosures from `tushare`, `polygon`, or `databento` routed
 * strictly through the Host credential gateway, enforcing `announceDate <= asOf`.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - paid provider id, symbol, and `asOf`.
 * @returns disclosures announced on or before `asOf` plus audit counts and evidence descriptor.
 */
export async function queryGatewayFinancialReports(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: GatewayFinancialsRequest,
): Promise<GatewayFinancialsResult> {
  const symbol = request.symbol.trim()
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new PackFinanceError(`gateway symbol "${request.symbol}" is invalid`, 'FINANCE_INPUT_INVALID')
  }
  const gatewayBase = requireGatewayBase(spec, request.provider, request.apiKey)
  const asOf = resolveAsOf(request.asOf, spec, `${request.provider}_financial_reports`)
  const limit = resolveLimit(request.limit, spec)

  let urlHref: string
  let bodyBytes: Uint8Array
  let retrievedAt: number
  let rawRows: readonly Record<string, unknown>[] = []

  if (request.provider === 'tushare') {
    urlHref = `${gatewayBase}/`
    const queryBody = JSON.stringify({
      api_name: 'income',
      params: { ts_code: symbol, end_date: asOf.replaceAll('-', '') },
      fields: 'ts_code,ann_date,end_date,revenue,n_income',
    })
    const result = await client.postGatewayQuery({
      adapter: 'tushare',
      url: urlHref,
      body: queryBody,
      signal: request.signal,
    })
    bodyBytes = result.response.body
    retrievedAt = result.retrievedAt
    rawRows = parseTushareRows(parseJsonPayload(bodyBytes, 'tushare'))
  } else if (request.provider === 'polygon') {
    const url = new URL(`${gatewayBase}/vX/reference/financials`)
    url.searchParams.set('ticker', symbol)
    url.searchParams.set('filing_date.lte', asOf)
    url.searchParams.set('limit', String(limit))
    urlHref = url.href
    const result = await client.get({
      adapter: 'polygon',
      url: urlHref,
      signal: request.signal,
    })
    bodyBytes = result.response.body
    retrievedAt = result.retrievedAt
    const payload = parseJsonPayload(bodyBytes, 'polygon')
    const results = Array.isArray(payload['results']) ? payload['results'] : []
    rawRows = results.flatMap((row) => {
      const obj = asRecord(row)
      return obj === undefined ? [] : [obj]
    })
  } else {
    throw new PackFinanceError(
      'FINANCE_AS_OF_UNSUPPORTED: databento provides market-data timeseries and reference definitions, not corporate financial statements.',
      'FINANCE_AS_OF_UNSUPPORTED',
    )
  }

  interface CandidateRecord {
    readonly record: GatewayFinancialRecord
    readonly rawAnnounceDate: unknown
  }

  const candidates: CandidateRecord[] = []
  for (const row of rawRows) {
    const rawAnnounceDate = normalizeCompactIsoDate(row['ann_date'] ?? row['announceDate'] ?? row['filing_date'])
    const announceDate = rawAnnounceDate ?? ''
    const reportPeriod = normalizeCompactIsoDate(row['end_date'] ?? row['reportPeriod'] ?? row['end_period']) ?? ''
    if (reportPeriod === '') continue
    const explicitMetric = stringOf(row['metric'])
    const explicitValue = numberOf(row['value'])
    if (explicitMetric !== undefined && explicitValue !== undefined) {
      candidates.push({
        rawAnnounceDate,
        record: {
          symbol,
          announceDate,
          reportPeriod,
          metric: explicitMetric,
          value: explicitValue,
          ...(stringOf(row['currency']) === undefined ? {} : { currency: stringOf(row['currency']) }),
        },
      })
      continue
    }
    const revenue = numberOf(row['revenue'])
    if (revenue !== undefined) {
      candidates.push({
        rawAnnounceDate,
        record: { symbol, announceDate, reportPeriod, metric: 'revenue', value: revenue },
      })
    }
    const netIncome = numberOf(row['n_income'] ?? row['net_income'])
    if (netIncome !== undefined) {
      candidates.push({
        rawAnnounceDate,
        record: { symbol, announceDate, reportPeriod, metric: 'net_income', value: netIncome },
      })
    }
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.rawAnnounceDate)
  const records = kept.slice(0, limit).map(item => item.record)
  return {
    adapter: request.provider,
    symbol,
    records,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: request.provider,
      url: urlHref,
      payload: bodyBytes,
      asOf,
      retrievedAt,
      title: `${request.provider} gateway financials for ${symbol} (as of ${asOf})`,
    }),
  }
}
