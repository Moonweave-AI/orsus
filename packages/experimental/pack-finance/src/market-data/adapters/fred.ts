/**
 * Read-only point-in-time FRED / ALFRED macroeconomic series adapter.
 * Passes ALFRED vintage bounds (`realtime_end=asOf`, `observation_end=endDate <= asOf`) and post-filters
 * every observation on both `date <= asOf` and `realtime_start <= asOf` so subsequent macro revisions
 * never leak into historical simulations.
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/adapters/fred
 */

import { latestCalendarDay } from '@moonweaveai/cantilune-experimental-research-loop'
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
import type { FredObservation, FredSeriesRequest, FredSeriesResult } from '../types.ts'

const DECODER = new TextDecoder()
const SERIES_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/u

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function effectiveReleaseDay(dateRaw: unknown, realtimeStartRaw: unknown): string | undefined {
  const obsDay = latestCalendarDay(dateRaw)
  const vintageDay = latestCalendarDay(realtimeStartRaw)
  if (obsDay === undefined || vintageDay === undefined) return undefined
  return obsDay >= vintageDay ? obsDay : vintageDay
}

/**
 * Fetch macroeconomic series observations from FRED / ALFRED strictly as known on `asOf`.
 * @param client - shared rate-limited HTTP client.
 * @param spec - validated finance pack specification.
 * @param request - series id, optional start/end dates, and `asOf`.
 * @returns point-in-time filtered FRED observations and evidence descriptor.
 */
export async function queryFredSeries(
  client: FinanceHttpClient,
  spec: FinanceSpec,
  request: FredSeriesRequest,
): Promise<FredSeriesResult> {
  const seriesId = request.seriesId.trim()
  if (!SERIES_ID_PATTERN.test(seriesId)) {
    throw new PackFinanceError(`FRED seriesId "${request.seriesId}" must match ${SERIES_ID_PATTERN.source}`, 'FINANCE_INPUT_INVALID')
  }
  const asOf = resolveAsOf(request.asOf, spec, 'fred_series_observations')
  const bounds = resolveDateBounds(asOf, request.startDate, request.endDate, 'fred_series_observations')
  const limit = resolveLimit(request.limit, spec)

  const url = new URL(`${spec.baseUrls.fred}/series/observations`)
  url.searchParams.set('series_id', seriesId)
  url.searchParams.set('file_type', 'json')
  url.searchParams.set('realtime_start', '1776-07-04')
  url.searchParams.set('realtime_end', asOf)
  url.searchParams.set('observation_end', bounds.endDate)
  if (bounds.startDate !== undefined) url.searchParams.set('observation_start', bounds.startDate)

  const { response, retrievedAt } = await client.get({
    adapter: 'fred',
    url: url.href,
    signal: request.signal,
  })

  let parsed: unknown
  try {
    parsed = JSON.parse(DECODER.decode(response.body))
  } catch (error: unknown) {
    throw new PackFinanceError('FRED series/observations returned malformed JSON', 'FINANCE_HTTP', { cause: error })
  }
  const root = asRecord(parsed)
  const rawObservations = Array.isArray(root?.['observations']) ? root['observations'] : []

  interface CandidateObs {
    readonly obs: FredObservation
    readonly availabilityDay: string | undefined
  }

  const candidates: CandidateObs[] = []
  for (const row of rawObservations) {
    const obj = asRecord(row)
    if (obj === undefined) continue
    const rawValue = obj['value']
    if (rawValue === '.' || rawValue === null || rawValue === undefined) continue
    const numeric = typeof rawValue === 'number' ? rawValue : Number(rawValue)
    if (!Number.isFinite(numeric)) continue
    const date = typeof obj['date'] === 'string' ? obj['date'].trim() : ''
    const realtimeStart = typeof obj['realtime_start'] === 'string' ? obj['realtime_start'].trim() : ''
    const realtimeEnd = typeof obj['realtime_end'] === 'string' && obj['realtime_end'].trim() !== ''
      ? obj['realtime_end'].trim()
      : undefined
    candidates.push({
      availabilityDay: effectiveReleaseDay(obj['date'], obj['realtime_start']),
      obs: {
        date,
        value: numeric,
        realtimeStart,
        ...(realtimeEnd === undefined ? {} : { realtimeEnd }),
      },
    })
  }

  const { kept, audit } = filterPointInTime(candidates, asOf, item => item.availabilityDay)
  const observations = kept.slice(0, limit).map(item => item.obs)
  return {
    adapter: 'fred',
    seriesId,
    observations,
    pit: audit,
    evidence: createFinanceEvidenceSource({
      adapter: 'fred',
      url: url.href,
      payload: response.body,
      asOf,
      retrievedAt,
      title: `FRED/ALFRED series ${seriesId} (as of ${asOf})`,
    }),
  }
}
