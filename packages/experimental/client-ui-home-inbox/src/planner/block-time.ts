/** Local date and time conversion for editable Planner intervals. */
import { addDays } from './schedule.ts'

/** Separately editable dates and times shown in the Planner editor. */
export interface BlockTimeFields {
  readonly date: string
  readonly start: string
  readonly end: string
  readonly endDate?: string | undefined
}

/**
 * Format an instant as the browser's local calendar date and minute.
 * @param epochMs - persisted instant, in milliseconds.
 * @returns fields for the native date and time controls.
 */
export function blockLocalFields(epochMs: number): { readonly date: string; readonly time: string } {
  const local = new Date(epochMs)
  const iso = new Date(epochMs - local.getTimezoneOffset() * 60_000).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}

function localInstant(date: string, time: string, previous: number): number {
  if (date === '' || time === '') return Number.NaN
  const original = blockLocalFields(previous)
  // The repeated clock hour at the end of daylight time can name two different saved instants.
  if (original.date === date && original.time === time) return previous
  const instant = Date.parse(`${date}T${time}`)
  if (!Number.isFinite(instant)) return Number.NaN
  const local = blockLocalFields(instant)
  return local.date === date && local.time === time ? instant : Number.NaN
}

/**
 * Resolve the date used by the end clock. An earlier end time without an explicit date ends the next day.
 * @param fields - the date, times, and optional explicit end date.
 * @returns the local end date, or an empty value until the start date is available.
 */
export function blockEndDate(fields: BlockTimeFields): string {
  const { date, start, end, endDate } = fields
  if (endDate !== undefined) return endDate
  if (date === '' || end === '' || end >= start) return date
  const midnight = new Date(`${date}T00:00`)
  return Number.isNaN(midnight.getTime()) ? date : blockLocalFields(addDays(midnight, 1).getTime()).date
}

/**
 * Resolve the editor's interval through the browser's current time zone, preserving unchanged endpoints exactly.
 * @param fields - the separate form values.
 * @param previous - the current draft's instants.
 * @returns a valid ascending interval or undefined for incomplete, nonexistent, or out-of-order values.
 */
export function resolveBlockInterval(
  fields: BlockTimeFields, previous: { readonly start: number; readonly end: number },
): { readonly start: number; readonly end: number } | undefined {
  const start = localInstant(fields.date, fields.start, previous.start)
  const end = localInstant(blockEndDate(fields), fields.end, previous.end)
  return start < end ? { start, end } : undefined
}
