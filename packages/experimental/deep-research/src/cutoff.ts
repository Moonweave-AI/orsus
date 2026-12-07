/**
 * Point-in-time cutoff (`asOf`) validation, conservative date resolution, archive snapshot parsing,
 * and candidate/URL filtering for `@moonweaveai/cantilune-experimental-deep-research`.
 * @module @moonweaveai/cantilune-experimental-deep-research/cutoff
 */

import type { CandidateSource } from './types.ts'

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/u
const ISO_MONTH_RE = /^(\d{4})-(\d{2})$/u
const ISO_YEAR_RE = /^(\d{4})$/u
const ISO_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[T\s]/u

const WAYBACK_PATH_RE = /^\/web\/(\d{4})(\d{2})(\d{2})(?:\d{0,6})?(?:[a-z_]+)?\/(.+)$/iu
const ARCHIVE_TODAY_HOSTS: ReadonlySet<string> = new Set(['archive.is', 'archive.ph', 'archive.today'])
const ARCHIVE_DOT_PATH_RE = /^\/(\d{4})\.(\d{2})\.(\d{2})(?:-\d+)?\/(.+)$/u
const ARCHIVE_COMPACT_PATH_RE = /^\/(\d{4})(\d{2})(\d{2})(?:\d{0,6})?\/(.+)$/u

/** Structured record of a candidate or fetch refused under an active `asOf` cutoff. */
export interface CutoffViolation {
  /** Stable cutoff refusal code. */
  readonly code: 'CUTOFF_VIOLATION'
  /** Locator or URL refused under the active cutoff. */
  readonly locator: string
  /** Actionable reason explaining why the source was skipped. */
  readonly reason: string
}

/** Result of checking one candidate or fetch URL against an active `asOf` cutoff. */
export type CutoffCheckResult =
  | { readonly ok: true; readonly effectiveDate: string }
  | { readonly ok: false; readonly violation: CutoffViolation }

/**
 * Check whether a string is a valid Gregorian calendar day in `YYYY-MM-DD` format.
 * @param value - date string to validate.
 * @returns `true` when `value` parses and round-trips to the exact same `YYYY-MM-DD`.
 */
export function isValidCalendarDay(value: string): boolean {
  if (!ISO_DAY_RE.test(value)) return false
  const ms = Date.parse(`${value}T00:00:00Z`)
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

/**
 * Conservatively map a date string (`YYYY-MM-DD`, ISO timestamp, `YYYY-MM`, or `YYYY`)
 * to its latest possible UTC calendar day (`YYYY-MM-DD`) so coarse dates never pass a cutoff early.
 * @param raw - publication or archive date string.
 * @returns conservative `YYYY-MM-DD`, or `undefined` when absent or unparseable.
 */
export function resolveConservativeDay(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  if (ISO_DAY_RE.test(trimmed)) {
    return isValidCalendarDay(trimmed) ? trimmed : undefined
  }
  const dt = ISO_DATETIME_RE.exec(trimmed)
  if (dt?.[1] !== undefined) {
    return isValidCalendarDay(dt[1]) ? dt[1] : undefined
  }
  const month = ISO_MONTH_RE.exec(trimmed)
  if (month?.[1] !== undefined && month[2] !== undefined) {
    const yearNum = Number(month[1])
    const monthNum = Number(month[2])
    if (monthNum < 1 || monthNum > 12) return undefined
    const endDay = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate()
    const resolved = `${month[1]}-${month[2]}-${String(endDay).padStart(2, '0')}`
    return isValidCalendarDay(resolved) ? resolved : undefined
  }
  const year = ISO_YEAR_RE.exec(trimmed)
  if (year?.[1] !== undefined) {
    const resolved = `${year[1]}-12-31`
    return isValidCalendarDay(resolved) ? resolved : undefined
  }
  return undefined
}

interface ParsedArchiveSnapshot {
  readonly snapshotDate: string
  readonly embeddedTarget: string
}

function parseArchiveSnapshot(url: string): ParsedArchiveSnapshot | undefined {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch (error) {
    // Non-URL locators are not web archive snapshots.
    void error
    return undefined
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
  const host = parsed.hostname.toLowerCase()
  const pathAndQuery = `${parsed.pathname}${parsed.search}`

  if (host === 'web.archive.org') {
    const match = WAYBACK_PATH_RE.exec(pathAndQuery)
    if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined && match[4] !== undefined) {
      const date = `${match[1]}-${match[2]}-${match[3]}`
      if (isValidCalendarDay(date)) {
        return { snapshotDate: date, embeddedTarget: match[4] }
      }
    }
    return undefined
  }

  if (ARCHIVE_TODAY_HOSTS.has(host)) {
    const dotted = ARCHIVE_DOT_PATH_RE.exec(pathAndQuery)
    if (dotted?.[1] !== undefined && dotted[2] !== undefined && dotted[3] !== undefined && dotted[4] !== undefined) {
      const date = `${dotted[1]}-${dotted[2]}-${dotted[3]}`
      if (isValidCalendarDay(date)) {
        return { snapshotDate: date, embeddedTarget: dotted[4] }
      }
    }
    const compact = ARCHIVE_COMPACT_PATH_RE.exec(pathAndQuery)
    if (compact?.[1] !== undefined && compact[2] !== undefined && compact[3] !== undefined && compact[4] !== undefined) {
      const date = `${compact[1]}-${compact[2]}-${compact[3]}`
      if (isValidCalendarDay(date)) {
        return { snapshotDate: date, embeddedTarget: compact[4] }
      }
    }
  }

  return undefined
}

/**
 * Extract the verified snapshot calendar day (`YYYY-MM-DD`) from a Wayback Machine or `archive.is`/`archive.ph`/`archive.today` URL.
 * @param url - candidate or fetch URL.
 * @returns snapshot `YYYY-MM-DD`, or `undefined` if `url` is not a dated archive snapshot.
 */
export function extractArchiveDate(url: string): string | undefined {
  return parseArchiveSnapshot(url)?.snapshotDate
}

/**
 * Extract the original archived `http(s)` URL embedded inside a dated web archive snapshot URL.
 * @param url - archive snapshot URL.
 * @returns original archived URL when parseable as `http(s)`, or `undefined`.
 */
export function unwrapArchiveUrl(url: string): string | undefined {
  const snapshot = parseArchiveSnapshot(url)
  if (snapshot === undefined) return undefined
  const target = snapshot.embeddedTarget.trim()
  if (!/^https?:\/\//i.test(target)) return undefined
  try {
    const parsed = new URL(target)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined
  } catch (error) {
    // Embedded archive path was not a valid absolute URL.
    void error
    return undefined
  }
}

/**
 * Enforce an active `asOf` cutoff on a URL fetched via `webFetch` or `browser`.
 * Refuses live non-archive URLs and archive snapshots strictly after `asOf`.
 * @param url - target or redirected fetch URL.
 * @param asOf - validated `YYYY-MM-DD` cutoff.
 * @returns `{ ok: true, effectiveDate }` for a pre-cutoff archive snapshot, or `{ ok: false, violation }`.
 */
export function evaluateUrlFetchCutoff(url: string, asOf: string): CutoffCheckResult {
  const archiveDate = extractArchiveDate(url)
  if (archiveDate === undefined) {
    return {
      ok: false,
      violation: {
        code: 'CUTOFF_VIOLATION',
        locator: url,
        reason: `CUTOFF_VIOLATION: refused live non-archive URL "${url}" under cutoff ${asOf}; use an archive snapshot dated <= ${asOf}`,
      },
    }
  }
  if (archiveDate > asOf) {
    return {
      ok: false,
      violation: {
        code: 'CUTOFF_VIOLATION',
        locator: url,
        reason: `CUTOFF_VIOLATION: archive snapshot "${url}" is dated ${archiveDate}, after cutoff ${asOf}`,
      },
    }
  }
  return { ok: true, effectiveDate: archiveDate }
}

/**
 * Enforce an active `asOf` cutoff on a candidate discovered via `seedSources`, `webSearch`, or `scholar`.
 * Drops undated sources, sources with `publishedAt > asOf`, and live non-archive web URLs.
 * @param candidate - candidate source fields relevant to cutoff evaluation.
 * @param asOf - validated `YYYY-MM-DD` cutoff.
 * @returns `{ ok: true, effectiveDate }` when admissible, or `{ ok: false, violation }` when skipped.
 */
export function evaluateCandidateCutoff(
  candidate: Pick<CandidateSource, 'kind' | 'locator' | 'publishedAt' | 'fetchUrl'>,
  asOf: string,
): CutoffCheckResult {
  const publishedDay = resolveConservativeDay(candidate.publishedAt)
  if (publishedDay !== undefined && publishedDay > asOf) {
    return {
      ok: false,
      violation: {
        code: 'CUTOFF_VIOLATION',
        locator: candidate.locator,
        reason: `CUTOFF_VIOLATION: source "${candidate.locator}" publishedAt ${publishedDay} exceeds cutoff ${asOf}`,
      },
    }
  }

  const targetUrl = candidate.fetchUrl ?? (candidate.kind === 'url' ? candidate.locator : undefined)
  const targetArchiveDate = targetUrl === undefined ? undefined : extractArchiveDate(targetUrl)
  if (targetArchiveDate !== undefined && targetArchiveDate > asOf) {
    return {
      ok: false,
      violation: {
        code: 'CUTOFF_VIOLATION',
        locator: targetUrl ?? candidate.locator,
        reason: `CUTOFF_VIOLATION: archive snapshot "${targetUrl ?? candidate.locator}" is dated ${targetArchiveDate}, after cutoff ${asOf}`,
      },
    }
  }

  if (candidate.kind === 'url') {
    const locatorArchiveDate = candidate.fetchUrl === undefined ? targetArchiveDate : extractArchiveDate(candidate.locator)
    if (locatorArchiveDate !== undefined && locatorArchiveDate > asOf) {
      return {
        ok: false,
        violation: {
          code: 'CUTOFF_VIOLATION',
          locator: candidate.locator,
          reason: `CUTOFF_VIOLATION: archive snapshot "${candidate.locator}" is dated ${locatorArchiveDate}, after cutoff ${asOf}`,
        },
      }
    }
    if (targetArchiveDate === undefined) {
      const reason = publishedDay === undefined
        ? `CUTOFF_VIOLATION: undated web source "${candidate.locator}" is dropped under cutoff ${asOf}`
        : `CUTOFF_VIOLATION: live non-archive URL "${targetUrl ?? candidate.locator}" is refused under cutoff ${asOf}; use an archive snapshot dated <= ${asOf}`
      return {
        ok: false,
        violation: {
          code: 'CUTOFF_VIOLATION',
          locator: targetUrl ?? candidate.locator,
          reason,
        },
      }
    }
    return { ok: true, effectiveDate: targetArchiveDate }
  }

  const effectiveDate = publishedDay ?? targetArchiveDate
  if (effectiveDate === undefined) {
    return {
      ok: false,
      violation: {
        code: 'CUTOFF_VIOLATION',
        locator: candidate.locator,
        reason: `CUTOFF_VIOLATION: undated ${candidate.kind} source "${candidate.locator}" is dropped under cutoff ${asOf}`,
      },
    }
  }
  return { ok: true, effectiveDate }
}
