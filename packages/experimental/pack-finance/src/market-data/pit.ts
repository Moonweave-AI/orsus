/**
 * Point-in-time (`asOf`) validation, row filtering, live-endpoint cutoff refusal, and content-addressed
 * evidence hashing shared by every finance market-data adapter.
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/pit
 */

import { createHash } from 'node:crypto'
import { ContentHash } from '@moonweaveai/cantilune-experimental-evidence'
import { isValidIsoDay, latestCalendarDay } from '@moonweaveai/cantilune-experimental-research-loop'
import type { FinanceAdapterId, FinanceSpec } from '../config.ts'
import { PackFinanceError } from '../errors.ts'
import type { FinanceEvidenceSource, PointInTimeAudit } from './types.ts'

const SENSITIVE_QUERY_KEYS = new Set([
  'api_key',
  'apikey',
  'api-key',
  'token',
  'access_token',
  'secret',
  'signature',
  'key',
  'password',
])

/**
 * Resolve and validate the active `YYYY-MM-DD` point-in-time cutoff for a market-data request.
 * Throws `CUTOFF_VIOLATION` when `asOf` is malformed or absent while `spec.requireAsOf` is enabled.
 * @param requestedAsOf - caller-supplied `asOf` value.
 * @param spec - resolved finance pack specification.
 * @param operation - human-readable operation name for diagnostics.
 * @returns validated `YYYY-MM-DD` cutoff date.
 * @throws PackFinanceError `CUTOFF_VIOLATION` when no valid `asOf` date can be resolved.
 */
export function resolveAsOf(
  requestedAsOf: string | undefined,
  spec: Pick<FinanceSpec, 'defaultAsOf' | 'requireAsOf'>,
  operation: string,
): string {
  const candidate = requestedAsOf !== undefined && requestedAsOf.trim() !== ''
    ? requestedAsOf.trim()
    : spec.defaultAsOf
  if (candidate === undefined || candidate === '') {
    if (spec.requireAsOf) {
      throw new PackFinanceError(
        `CUTOFF_VIOLATION: ${operation} requires an explicit point-in-time asOf (YYYY-MM-DD) cutoff.`,
        'CUTOFF_VIOLATION',
      )
    }
    return new Date().toISOString().slice(0, 10)
  }
  if (!isValidIsoDay(candidate)) {
    throw new PackFinanceError(
      `CUTOFF_VIOLATION: ${operation} received invalid asOf "${candidate}"; expected YYYY-MM-DD.`,
      'CUTOFF_VIOLATION',
    )
  }
  return candidate
}

/**
 * Validate optional `startDate` and `endDate` query bounds against `asOf`.
 * Refuses any date bound exceeding `asOf` with `CUTOFF_VIOLATION`.
 * @param asOf - validated `YYYY-MM-DD` cutoff.
 * @param startDate - optional inclusive start date.
 * @param endDate - optional inclusive end date.
 * @param operation - operation name for error diagnostics.
 * @returns validated `{ startDate, endDate }` with `endDate` defaulting to `asOf`.
 * @throws PackFinanceError `CUTOFF_VIOLATION` when `startDate` or `endDate` exceeds `asOf`,
 *   or `FINANCE_INPUT_INVALID` on malformed or inverted ranges.
 */
export function resolveDateBounds(
  asOf: string,
  startDate: string | undefined,
  endDate: string | undefined,
  operation: string,
): { readonly startDate?: string | undefined; readonly endDate: string } {
  let cleanStart: string | undefined
  if (startDate !== undefined && startDate.trim() !== '') {
    cleanStart = startDate.trim()
    if (!isValidIsoDay(cleanStart)) {
      throw new PackFinanceError(`${operation}: startDate "${cleanStart}" must be YYYY-MM-DD`, 'FINANCE_INPUT_INVALID')
    }
    if (cleanStart > asOf) {
      throw new PackFinanceError(
        `CUTOFF_VIOLATION: ${operation} startDate ${cleanStart} exceeds point-in-time cutoff asOf=${asOf}.`,
        'CUTOFF_VIOLATION',
      )
    }
  }
  let cleanEnd = asOf
  if (endDate !== undefined && endDate.trim() !== '') {
    cleanEnd = endDate.trim()
    if (!isValidIsoDay(cleanEnd)) {
      throw new PackFinanceError(`${operation}: endDate "${cleanEnd}" must be YYYY-MM-DD`, 'FINANCE_INPUT_INVALID')
    }
    if (cleanEnd > asOf) {
      throw new PackFinanceError(
        `CUTOFF_VIOLATION: ${operation} endDate ${cleanEnd} exceeds point-in-time cutoff asOf=${asOf}.`,
        'CUTOFF_VIOLATION',
      )
    }
  }
  if (cleanStart !== undefined && cleanStart > cleanEnd) {
    throw new PackFinanceError(`${operation}: startDate ${cleanStart} must not exceed endDate ${cleanEnd}`, 'FINANCE_INPUT_INVALID')
  }
  return { startDate: cleanStart, endDate: cleanEnd }
}

/**
 * Filter a sequence of market-data records strictly to those publicly available on or before `asOf`.
 * Drops both undated rows and post-cutoff rows, recording exact audit counts.
 * @param items - raw normalized upstream records.
 * @param asOf - validated `YYYY-MM-DD` point-in-time cutoff.
 * @param extractTimestamp - returns the authoritative public availability timestamp (date string or epoch ms) for one record.
 * @returns kept items and point-in-time filtering audit counts.
 */
export function filterPointInTime<T>(
  items: readonly T[],
  asOf: string,
  extractTimestamp: (item: T) => unknown,
): { readonly kept: readonly T[]; readonly audit: PointInTimeAudit } {
  const kept: T[] = []
  let droppedPostCutoffCount = 0
  let droppedUndatedCount = 0
  for (const item of items) {
    const raw = extractTimestamp(item)
    const day = latestCalendarDay(raw)
    if (day === undefined) {
      droppedUndatedCount += 1
    } else if (day > asOf) {
      droppedPostCutoffCount += 1
    } else {
      kept.push(item)
    }
  }
  return {
    kept,
    audit: {
      asOf,
      droppedPostCutoffCount,
      droppedUndatedCount,
    },
  }
}

/**
 * Guard an inherently live-only endpoint (such as a live orderbook or ticker snapshot) that cannot
 * reconstruct historical state for past `asOf` dates.
 * @param asOf - validated `YYYY-MM-DD` point-in-time cutoff.
 * @param nowMs - current epoch milliseconds from the service clock.
 * @param operation - endpoint or tool name for diagnostics.
 * @throws PackFinanceError `FINANCE_AS_OF_UNSUPPORTED` when `asOf` is in the past, or `CUTOFF_VIOLATION` when `asOf` is in the future.
 */
export function assertLiveSnapshotAsOf(asOf: string, nowMs: number, operation: string): void {
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10)
  if (asOf < todayUtc) {
    throw new PackFinanceError(
      `FINANCE_AS_OF_UNSUPPORTED: ${operation} is a live-only endpoint and cannot honor historical point-in-time cutoff asOf=${asOf} (current UTC day is ${todayUtc}).`,
      'FINANCE_AS_OF_UNSUPPORTED',
    )
  }
  if (asOf > todayUtc) {
    throw new PackFinanceError(
      `CUTOFF_VIOLATION: ${operation} requested future cutoff asOf=${asOf} beyond current UTC day ${todayUtc}.`,
      'CUTOFF_VIOLATION',
    )
  }
}

/**
 * Resolve a bounded item limit from caller input and validated pack defaults.
 * @param requested - optional caller limit.
 * @param spec - resolved default and max limit.
 * @returns integer limit within `[1, spec.maxLimit]`.
 * @throws PackFinanceError `FINANCE_INPUT_INVALID` when `requested` is not a positive integer within bounds.
 */
export function resolveLimit(
  requested: number | undefined,
  spec: Pick<FinanceSpec, 'defaultLimit' | 'maxLimit'>,
): number {
  if (requested === undefined) return spec.defaultLimit
  if (!Number.isInteger(requested) || requested < 1 || requested > spec.maxLimit) {
    throw new PackFinanceError(`limit must be an integer between 1 and ${String(spec.maxLimit)}`, 'FINANCE_INPUT_INVALID')
  }
  return requested
}

/**
 * Remove any sensitive query parameters from a URL before recording it in an evidence locator.
 * @param rawUrl - upstream request URL.
 * @returns credential-free canonical URL string.
 */
export function sanitizeEvidenceLocator(rawUrl: string): string {
  if (!URL.canParse(rawUrl)) return rawUrl
  const parsed = new URL(rawUrl)
  parsed.username = ''
  parsed.password = ''
  for (const key of [...parsed.searchParams.keys()]) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key)
    }
  }
  return parsed.href
}

/**
 * Compute a SHA-256 content-addressed {@link FinanceEvidenceSource} descriptor from a response payload.
 * @param options - adapter id, request URL, canonical payload bytes or string, `asOf` watermark, retrieval time, and title.
 * @returns immutable evidence descriptor compatible with `ctx.evidence.addSource()`.
 */
export function createFinanceEvidenceSource(options: {
  readonly adapter: FinanceAdapterId
  readonly url: string
  readonly payload: Uint8Array | string
  readonly asOf: string
  readonly retrievedAt: number
  readonly title: string
  readonly kind?: 'url' | 'dataset' | undefined
}): FinanceEvidenceSource {
  const hash = createHash('sha256').update(options.payload).digest('hex')
  return {
    kind: options.kind ?? 'url',
    locator: sanitizeEvidenceLocator(options.url),
    contentHash: ContentHash(hash),
    retrievedAt: options.retrievedAt,
    asOf: options.asOf,
    adapter: options.adapter,
    title: options.title,
  }
}

/**
 * Compute UTC end-of-day epoch milliseconds (`23:59:59.999Z`) for a validated `YYYY-MM-DD` date.
 * @param isoDay - validated `YYYY-MM-DD` calendar day.
 * @returns epoch milliseconds at the end of that UTC day.
 */
export function utcEndOfDayMs(isoDay: string): number {
  return Date.parse(`${isoDay}T23:59:59.999Z`)
}

/**
 * Compute UTC start-of-day epoch milliseconds (`00:00:00.000Z`) for a validated `YYYY-MM-DD` date.
 * @param isoDay - validated `YYYY-MM-DD` calendar day.
 * @returns epoch milliseconds at the start of that UTC day.
 */
export function utcStartOfDayMs(isoDay: string): number {
  return Date.parse(`${isoDay}T00:00:00.000Z`)
}
