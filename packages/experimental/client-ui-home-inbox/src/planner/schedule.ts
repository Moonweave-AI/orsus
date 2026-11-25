/**
 * Instant parsing and local calendar arithmetic shared by the Host controller and the page.
 * Calendar dates are in the local time zone.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/planner/schedule
 */

/** Days that can start the displayed calendar week. */
export type WeekStart = 'monday' | 'sunday'

/** Hours shown in a day, from midnight through 23:00. */
export const HOURS: readonly number[] = Array.from({ length: 24 }, (_, hour) => hour)

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/
const HOUR_MS = 3_600_000

/**
 * Accept an ISO-8601 UTC instant and return its canonical form with milliseconds.
 * @param text - candidate instant.
 * @returns the canonical instant, or undefined when the text is not that instant.
 */
export function canonicalInstant(text: string): string | undefined {
  const match = INSTANT.exec(text)
  if (match === null) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const fraction = match[7] ?? '0'
  const parsed = Date.UTC(year, month - 1, day, hour, minute, second, Number(fraction.padEnd(3, '0')))
  const date = new Date(parsed)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) return undefined
  return date.toISOString()
}

/**
 * Read a stored pair as a block when both texts are instants and the end is later.
 * @param startText - stored start, or null.
 * @param endText - stored end, or null.
 * @returns epoch milliseconds of the block, or undefined when the pair is not a block.
 */
export function blockOf(startText: string | null, endText: string | null): { readonly start: number; readonly end: number } | undefined {
  if (startText === null || endText === null) return undefined
  const start = canonicalInstant(startText)
  const end = canonicalInstant(endText)
  if (start === undefined || end === undefined) return undefined
  const startMs = Date.parse(start)
  const endMs = Date.parse(end)
  if (endMs <= startMs) return undefined
  return { start: startMs, end: endMs }
}

/**
 * Local midnight of a date, without changing the input.
 * @param date - any instant.
 * @returns a new date at local midnight.
 */
export function startOfDay(date: Date): Date {
  const next = new Date(date)
  next.setHours(0, 0, 0, 0)
  return next
}

/**
 * Move a date by whole local days, without changing the input.
 * @param date - start date.
 * @param days - days to add. Negative moves backward.
 * @returns the shifted date.
 */
export function addDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

/**
 * Start of the local week containing the date, at midnight.
 * @param date - any instant in the week.
 * @param weekStart - which weekday starts the week.
 * @returns the first day of the week.
 */
export function startOfWeek(date: Date, weekStart: WeekStart = 'monday'): Date {
  const day = startOfDay(date)
  const firstDay = weekStart === 'monday' ? 1 : 0
  return addDays(day, -((day.getDay() - firstDay + 7) % 7))
}

/**
 * The seven local midnights of the week containing the anchor.
 * @param anchor - any instant in the week.
 * @param weekStart - which weekday starts the week.
 * @returns the week in display order.
 */
export function weekDays(anchor: Date, weekStart: WeekStart = 'monday'): readonly Date[] {
  const first = startOfWeek(anchor, weekStart)
  return [0, 1, 2, 3, 4, 5, 6].map(index => addDays(first, index))
}

/**
 * One hour block starting at a local hour.
 * @param day - local midnight of the day.
 * @param hour - hour from 0 through 23.
 * @returns canonical ISO-8601 start and end. The end is one hour after the start.
 */
export function slotRange(day: Date, hour: number): { readonly start: string; readonly end: string } {
  const start = new Date(day)
  start.setHours(hour, 0, 0, 0)
  return { start: start.toISOString(), end: new Date(start.getTime() + HOUR_MS).toISOString() }
}

/**
 * Whether an instant falls in a local hour of a local day.
 * @param epochMs - the instant.
 * @param day - local midnight of the day.
 * @param hour - hour from 0 through 23.
 * @returns true when the local calendar hour matches.
 */
export function sameHour(epochMs: number, day: Date, hour: number): boolean {
  const value = new Date(epochMs)
  return value.getFullYear() === day.getFullYear() && value.getMonth() === day.getMonth()
    && value.getDate() === day.getDate() && value.getHours() === hour
}
