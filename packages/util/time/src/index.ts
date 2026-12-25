/**
 * Time vocabulary shared across packages: the clock port for time-driven code
 * and zone validation for the wire boundaries that accept a caller's zone.
 * Zone validation canonicalizes only and owns no failure vocabulary — each
 * boundary declares and throws its own refusal. It also names the calendar day of an instant. This library formats no time.
 * @module @moonweaveai/orsus-util-time
 */

export { ClockError, MAX_CLOCK_DELAY_MS, normalizeTimerDelay, systemClock } from './clock.ts'
export type { Clock, ClockCallback, ClockErrorCode, TimerHandle } from './clock.ts'

const DAY_MS = 86_400_000

/**
 * Calendar day of an instant in the zone of the running process or browser, as the day number that stored dates use.
 * Dividing the instant by the length of a day names the UTC day instead, which is a different day for part of every day
 * outside UTC.
 * @param ms - epoch milliseconds of the instant.
 * @returns days from 1970-01-01 to the local calendar date.
 */
export function localDayOf(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

/** Strict browser-zone profile: UTC or an IANA Area/Location-style identifier. */
const IANA_TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/

/**
 * Validate and canonicalize one caller-supplied IANA zone at a wire boundary.
 *
 * The canonical name is what a later reader needs: a zone identity is stored on
 * durable records and resolved again by another process, so an alias accepted
 * here would not compare equal to the zone a reader derives.
 * @param value - the caller's reported zone name.
 * @returns the canonical zone, or `undefined` when the name is unusable.
 */
export function canonicalClientTimeZone(value: string): string | undefined {
  if (value.length === 0 || value.trim() !== value
    || (value !== 'UTC' && !IANA_TIME_ZONE.test(value))) return undefined
  try {
    const canonical = new Intl.DateTimeFormat('en-US', { timeZone: value })
      .resolvedOptions().timeZone
    /* v8 ignore next -- Intl returns UTC or a canonical IANA Area/Location for accepted input. */
    if (canonical !== 'UTC' && !IANA_TIME_ZONE.test(canonical)) return undefined
    return canonical
  } catch {
    // Intl rejects unsupported zone names; the caller maps that parser rejection.
    return undefined
  }
}
