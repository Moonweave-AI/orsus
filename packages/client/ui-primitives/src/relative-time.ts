/**
 * Compact relative-time bucketing shared by every surface that dates a
 * session. Bucketing is here so two surfaces naming the same session agree;
 * the words stay in each plugin's own dictionary, per locale-owned copy.
 *
 * @module @moonweaveai/orsus-client-ui-primitives/relative-time
 */

/** Relative-time bucket of a dated row's trailing label. */
export type RelativeTimeUnit = 'now' | 'minutes' | 'hours' | 'days' | 'months' | 'years'

/** Structured relative time: the bucket plus its magnitude (0 for 'now'). */
export interface RelativeTime {
  unit: RelativeTimeUnit
  n: number
}

/**
 * Compact relative time, as a structured bucket the renderer localizes
 * ("now"/"5min"/"3h"/"2d"/"4mo"/"1y" in en).
 * @param at - epoch ms of the dated moment.
 * @param now - current epoch ms (injected for pure rendering).
 * @returns the row's trailing time bucket and magnitude.
 */
export function relativeTime(at: number, now: number): RelativeTime {
  const MIN = 60_000
  const HOUR = 3_600_000
  const DAY = 86_400_000
  const diff = Math.max(0, now - at)
  if (diff < MIN) return { unit: 'now', n: 0 }
  if (diff < HOUR) return { unit: 'minutes', n: Math.floor(diff / MIN) }
  if (diff < DAY) return { unit: 'hours', n: Math.floor(diff / HOUR) }
  if (diff < 30 * DAY) return { unit: 'days', n: Math.floor(diff / DAY) }
  if (diff < 365 * DAY) return { unit: 'months', n: Math.floor(diff / (30 * DAY)) }
  return { unit: 'years', n: Math.floor(diff / (365 * DAY)) }
}

/**
 * Format a moment as local wall-clock `HH:mm:ss`.
 * @param date - a valid date.
 * @returns zero-padded local time of day.
 */
export function clockTime(date: Date): string {
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(part => String(part).padStart(2, '0')).join(':')
}

/**
 * Create a formatter for phrases such as "2 days ago". Chinese phrases get the space that product texts put between a
 * number and the word after it.
 * @param locale - BCP 47 tag; omitted uses the browser's language.
 * @param style - length of the unit names.
 * @returns a function from a signed amount and its unit to the phrase.
 */
export function relativeTimeFormat(
  locale?: string, style: Intl.RelativeTimeFormatStyle = 'long',
): (amount: number, unit: Intl.RelativeTimeFormatUnit) => string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style })
  return (amount, unit) => format.format(amount, unit).replace(/(\d)(?=\p{Script=Han})/gu, '$1 ')
}

/**
 * Calendar day of a moment as the person at this browser sees it, as the day number that stored dates use.
 * Dividing the moment by the length of a day names the UTC day instead, which differs for part of every day outside UTC.
 * @param ms - epoch milliseconds of the moment.
 * @returns days from 1970-01-01 to the local calendar date.
 */
export function localDayOf(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
}
