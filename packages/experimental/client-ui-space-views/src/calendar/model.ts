/**
 * Pure calendar model: saved settings, time-zone and week-start validation, date parsing, month and week grids,
 * and per-day item buckets with explicit caps.
 */

import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'
import { GANTT_DAY_MS as DAY_MS, indexValues, parseDay, textOrder } from '../gantt/model.ts'

/** Saved view passed to the renderer. */
export type CalendarSourceView = SpaceViewOwnerProps['view']
/** One database column definition. */
export type CalendarProperty = SpaceViewOwnerProps['properties'][number]

/** Ritual kinds a page may supply. The list mirrors the rituals package kinds; an unknown kind draws the generic label. */
export const CALENDAR_RITUAL_KINDS = [
  'standup', 'weekly-review', 'monthly-objectives', 'sprint-planning', 'sprint-review', 'incident', 'retro',
] as const

/** Ritual kind of an occurrence. */
export type CalendarRitualKind = (typeof CALENDAR_RITUAL_KINDS)[number]

/** One scheduled ritual occurrence the page supplies. */
export interface CalendarOccurrence {
  /** Stable id of the occurrence, such as the ritual run id. */
  readonly id: string
  readonly kind: CalendarRitualKind
  /** Ritual name shown on the calendar. */
  readonly title: string
  /** Scheduled instant in epoch milliseconds. The view places it on the local day of the calendar time zone. */
  readonly at: number
  /** Circle the ritual belongs to, shown in the day list when present. */
  readonly circleName?: string | undefined
}

/** Range one grid shows. */
export type CalendarMode = 'month' | 'week'

/** Properties and options read from a saved calendar view. */
export interface CalendarSettings {
  /** Property id of the date, or of the start date when the view saved a pair. */
  readonly start: string
  /** Property id of the end date of a saved pair, or null for single-day rows. */
  readonly end: string | null
  /** Property whose cell text is shown as a category label, or null. */
  readonly colorBy: string | null
  /** Whether ritual occurrences supplied by the page are drawn. */
  readonly includeRituals: boolean
}

/** Largest number of rows plus occurrences one calendar processes; the rest are reported in a notice. */
export const CALENDAR_ITEM_CAP = 20_000
/** Items listed for one day before the day list reports the rest as a count. */
export const CALENDAR_DAY_LIST_CAP = 100
/** Items one month cell draws before "+N more". */
export const CALENDAR_MONTH_CELL_ITEMS = 3
/** Items one week cell draws before "+N more". */
export const CALENDAR_WEEK_CELL_ITEMS = 8
/** First supported calendar day, 0100-01-01. Earlier years are not parsed as dates. */
export const CALENDAR_MIN_DAY = -683003
/** Last supported calendar day, 9999-12-31. */
export const CALENDAR_MAX_DAY = 2932896

/** Local-time conversion in one validated IANA time zone. */
export interface CalendarZone {
  readonly name: string
  /** Day number of the local date of an instant, or null when the instant is outside the supported years. */
  readonly localDay: (epochMs: number) => number | null
  /** Local `HH:mm` of an instant. Defined only for instants `localDay` accepts. */
  readonly localTime: (epochMs: number) => string
}

/**
 * Time zone of the viewer's browser.
 * @returns the IANA name, or `UTC` when the browser reports none.
 */
export function viewerZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/**
 * Build the conversions for an IANA time zone.
 * @param name - IANA zone name such as `America/New_York`.
 * @returns the conversions, or null when the runtime does not know the zone.
 */
export function resolveZone(name: string): CalendarZone | null {
  let dateFormat: Intl.DateTimeFormat
  let timeFormat: Intl.DateTimeFormat
  try {
    dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: name, year: 'numeric', month: 'numeric', day: 'numeric' })
    timeFormat = new Intl.DateTimeFormat('en-US', { timeZone: name, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  } catch (_error: unknown) {
    // An unknown zone name is reported to the caller as null; the view shows its own notice.
    return null
  }
  const localDay = (epochMs: number): number | null => {
    if (!Number.isFinite(epochMs) || Math.abs(epochMs) > 8.64e15) return null
    const fields: Record<string, number> = {}
    for (const part of dateFormat.formatToParts(epochMs)) fields[part.type] = Number(part.value)
    const day = dayOf(Number(fields['year']), Number(fields['month']), Number(fields['day']))
    return day !== null && day >= CALENDAR_MIN_DAY && day <= CALENDAR_MAX_DAY ? day : null
  }
  const localTime = (epochMs: number): string => timeFormat.format(epochMs)
  return { name, localDay, localTime }
}

function dayOf(year: number, month: number, date: number): number | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(date) || year < 100) return null
  return Math.floor(Date.UTC(year, month - 1, date) / DAY_MS)
}

/**
 * Check a week-start day.
 * @param value - ISO weekday, 1 for Monday to 7 for Sunday.
 * @returns true for a whole number from 1 to 7.
 */
export function validWeekStart(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 7
}

/**
 * ISO weekday of a day number.
 * @param day - UTC day number.
 * @returns 1 for Monday to 7 for Sunday.
 */
export function weekdayOf(day: number): number {
  return (((day + 3) % 7) + 7) % 7 + 1
}

function monthParts(day: number): { year: number; month: number; date: number } {
  const date = new Date(day * DAY_MS)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), date: date.getUTCDate() }
}

function monthLength(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
}

/**
 * Clamp a day to the supported calendar years.
 * @param day - UTC day number.
 * @returns the nearest supported day.
 */
export function clampDay(day: number): number {
  return Math.min(CALENDAR_MAX_DAY, Math.max(CALENDAR_MIN_DAY, day))
}

/**
 * Move a day by whole months, keeping the day of the month or the month's last day when it is shorter.
 * @param day - UTC day number.
 * @param months - signed number of months.
 * @returns the moved day, clamped to the supported years.
 */
export function shiftMonth(day: number, months: number): number {
  const { year, month, date } = monthParts(day)
  const target = new Date(Date.UTC(year, month + months, 1))
  const last = monthLength(target.getUTCFullYear(), target.getUTCMonth())
  return clampDay(Math.floor(target.getTime() / DAY_MS) + Math.min(date, last) - 1)
}

/** Days one grid shows. `weeks` hold day numbers from the first column to the last. */
export interface CalendarGrid {
  readonly mode: CalendarMode
  readonly first: number
  readonly last: number
  /** Day numbers of the month a month grid shows; the week grid has none outside its range. */
  readonly monthFirst: number
  readonly monthLast: number
  /** Day numbers of the first week, which name the seven columns. */
  readonly columns: readonly number[]
  readonly weeks: readonly (readonly number[])[]
}

/**
 * Lay out the grid that contains a day.
 * @param focus - UTC day number the grid must contain.
 * @param mode - month grid with leading and trailing days, or the single week of `focus`.
 * @param weekStart - ISO weekday of the first column, 1 to 7.
 * @returns the weeks of the grid.
 */
export function buildGrid(focus: number, mode: CalendarMode, weekStart: number): CalendarGrid {
  const { year, month, date } = monthParts(focus)
  const monthFirst = focus - (date - 1)
  const monthLast = monthFirst + monthLength(year, month) - 1
  const anchor = mode === 'month' ? monthFirst : focus
  const first = anchor - ((weekdayOf(anchor) - weekStart + 7) % 7)
  const end = mode === 'month' ? monthLast : focus
  const count = Math.ceil((end - first + 1) / 7)
  const weeks = Array.from({ length: count }, (_week, row) => Array.from({ length: 7 }, (_day, column) => first + row * 7 + column))
  const columns = Array.from({ length: 7 }, (_day, column) => first + column)
  return { mode, first, last: first + count * 7 - 1, monthFirst, monthLast, columns, weeks }
}

/** One dated row or ritual occurrence placed on the calendar. */
export interface CalendarItem {
  readonly key: string
  readonly kind: 'row' | 'ritual'
  /** Page id of a row, or the occurrence id of a ritual. */
  readonly id: string
  readonly title: string
  readonly startDay: number
  readonly endDay: number
  /** Local `HH:mm` of a ritual occurrence, or the empty string for a row. */
  readonly time: string
  readonly ritualKind: CalendarRitualKind | null
  /** Circle name of a ritual, or the `colorBy` cell text of a row. Null when empty. */
  readonly label: string | null
}

/** Why the calendar cannot place items, or null when it can. */
export type CalendarProblem = 'invalid' | 'missing-dates' | 'time-zone' | 'week-start' | null

/** Items and counts derived from the saved view and the host data. */
export interface CalendarModel {
  readonly problem: CalendarProblem
  /** True when the saved end-date property is no longer on the database. */
  readonly missingEnd: boolean
  readonly zone: CalendarZone | null
  /** Day number of today in the calendar time zone. */
  readonly today: number
  /** Rows that have no usable date. */
  readonly undated: number
  /** Ritual occurrences with an unusable instant. */
  readonly skipped: number
  /** Items beyond {@link CALENDAR_ITEM_CAP}. Zero when nothing was dropped. */
  readonly dropped: number
  /** Rows first, ordered by start day, title, then id, followed by occurrences by instant, title, then id. */
  readonly items: readonly CalendarItem[]
}

function problemModel(problem: Exclude<CalendarProblem, null>, zone: CalendarZone | null, today: number): CalendarModel {
  return { problem, missingEnd: false, zone, today, undated: 0, skipped: 0, dropped: 0, items: [] }
}

/**
 * Read the calendar settings stored on a view.
 * @param view - saved view.
 * @returns the settings, or null when `date` or `includeRituals` is missing or malformed.
 */
export function calendarSettings(view: CalendarSourceView): CalendarSettings | null {
  const config = view.config
  if (config === null) return null
  const date = config['date']
  const refs = Array.isArray(date) ? date : [date]
  const [start, end = null] = refs
  const colorBy = config['colorBy']
  const includeRituals = config['includeRituals']
  const text = (value: unknown): value is string => typeof value === 'string' && value !== ''
  if (!text(start) || (end !== null && !text(end)) || refs.length > 2 || typeof includeRituals !== 'boolean') return null
  if (colorBy !== undefined && !text(colorBy)) return null
  return { start, end, colorBy: colorBy ?? null, includeRituals }
}

function rowDay(text: string, zone: CalendarZone): number | null {
  const trimmed = text.trim()
  if (/^\d{4}-\d{2}-\d{2}[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    // Date.parse rolls an impossible date such as February 30 into the next month, so the date part is checked first.
    if (parseDay(trimmed.slice(0, 10)) === null) return null
    const instant = Date.parse(trimmed.replace(' ', 'T'))
    return Number.isNaN(instant) ? null : zone.localDay(instant)
  }
  const day = parseDay(trimmed)
  return day !== null && day >= CALENDAR_MIN_DAY && day <= CALENDAR_MAX_DAY ? day : null
}

function cellText(row: SpaceViewRow, property: CalendarProperty, values: ReadonlyMap<string, string>): string {
  if (property.type === 'created-time') return row.createdAt
  if (property.type === 'last-edited') return row.updatedAt
  return values.get(`${row.id}\u0000${property.id}`) ?? ''
}

function ordered<T extends { readonly title: string; readonly id: string }>(left: T, right: T): number {
  return textOrder(left.title, right.title) || textOrder(left.id, right.id)
}

/**
 * Derive the calendar items. A row needs a valid start date; an end date before the start, or one that does not parse,
 * leaves the row on its start day. Date-only text is a calendar date in no zone; a timestamp with `Z` or an offset
 * is placed on its local date in the calendar zone.
 * @param input - saved settings, host data, time zone, week start, and the current instant.
 * @returns the model. `problem` is set when nothing can be drawn.
 */
export function buildCalendar(input: {
  readonly settings: CalendarSettings | null
  readonly properties: readonly CalendarProperty[]
  readonly rows: readonly SpaceViewRow[]
  readonly values: SpaceViewOwnerProps['values']
  readonly occurrences: readonly CalendarOccurrence[]
  readonly timeZone: string
  readonly weekStart: number
  readonly now: number
}): CalendarModel {
  const { settings, properties } = input
  const zone = resolveZone(input.timeZone)
  const instant = Number.isFinite(input.now) ? input.now : Date.now()
  const today = zone?.localDay(instant) ?? Math.floor(instant / DAY_MS)
  if (settings === null) return problemModel('invalid', zone, today)
  if (zone === null) return problemModel('time-zone', zone, today)
  if (!validWeekStart(input.weekStart)) return problemModel('week-start', zone, today)
  const startProperty = properties.find(property => property.id === settings.start)
  if (startProperty === undefined) return problemModel('missing-dates', zone, today)
  const endProperty = settings.end === null ? undefined : properties.find(property => property.id === settings.end)
  const colorProperty = settings.colorBy === null ? undefined : properties.find(property => property.id === settings.colorBy)
  const values = indexValues(input.values)
  const rows: CalendarItem[] = []
  const rituals: CalendarItem[] = []
  let undated = 0
  let skipped = 0
  let dropped = 0
  for (const row of input.rows) {
    const startDay = rowDay(cellText(row, startProperty, values), zone)
    if (startDay === null) {
      undated += 1
      continue
    }
    if (rows.length >= CALENDAR_ITEM_CAP) {
      dropped += 1
      continue
    }
    const endDay = endProperty === undefined ? null : rowDay(cellText(row, endProperty, values), zone)
    const label = colorProperty === undefined ? '' : cellText(row, colorProperty, values).trim()
    rows.push({
      key: `row:${row.id}`, kind: 'row', id: row.id, title: row.title, startDay, endDay: endDay === null || endDay < startDay ? startDay : endDay,
      time: '', ritualKind: null, label: label === '' ? null : label,
    })
  }
  if (settings.includeRituals) {
    for (const occurrence of input.occurrences) {
      const day = zone.localDay(occurrence.at)
      if (day === null) {
        skipped += 1
        continue
      }
      if (rows.length + rituals.length >= CALENDAR_ITEM_CAP) {
        dropped += 1
        continue
      }
      rituals.push({
        key: `ritual:${occurrence.id}`, kind: 'ritual', id: occurrence.id, title: occurrence.title, startDay: day, endDay: day,
        time: zone.localTime(occurrence.at), ritualKind: occurrence.kind, label: occurrence.circleName ?? null,
      })
    }
  }
  rows.sort((left, right) => left.startDay - right.startDay || ordered(left, right))
  rituals.sort((left, right) => left.startDay - right.startDay || textOrder(left.time, right.time) || ordered(left, right))
  const missingEnd = settings.end !== null && endProperty === undefined
  return { problem: null, missingEnd, zone, today, undated, skipped, dropped, items: [...rows, ...rituals] }
}

/** One item on one day. `continued` is true for the days after the item's first day. */
export interface CalendarEntry {
  readonly item: CalendarItem
  readonly continued: boolean
}

/** Items of one day. `entries` stops at {@link CALENDAR_DAY_LIST_CAP}; `rows` and `rituals` count every item. */
export interface CalendarDay {
  readonly entries: readonly CalendarEntry[]
  readonly rows: number
  readonly rituals: number
}

/** Items of a visible range, by day. */
export interface CalendarBuckets {
  readonly days: ReadonlyMap<number, CalendarDay>
  /** Distinct rows overlapping the range. */
  readonly rows: number
  /** Distinct ritual occurrences inside the range. */
  readonly rituals: number
}

/**
 * Place items on the days of a range. An item spanning a month boundary appears on every day it covers inside the range.
 * @param items - model items, rows before occurrences.
 * @param first - first day of the range.
 * @param last - last day of the range.
 * @returns the days that hold items, and the distinct counts.
 */
export function bucketItems(items: readonly CalendarItem[], first: number, last: number): CalendarBuckets {
  const days = new Map<number, { entries: CalendarEntry[]; rows: number; rituals: number }>()
  let rows = 0
  let rituals = 0
  for (const item of items) {
    if (item.endDay < first || item.startDay > last) continue
    if (item.kind === 'row') rows += 1
    else rituals += 1
    for (let day = Math.max(item.startDay, first); day <= Math.min(item.endDay, last); day += 1) {
      let bucket = days.get(day)
      if (bucket === undefined) {
        bucket = { entries: [], rows: 0, rituals: 0 }
        days.set(day, bucket)
      }
      if (item.kind === 'row') bucket.rows += 1
      else bucket.rituals += 1
      if (bucket.entries.length < CALENDAR_DAY_LIST_CAP) bucket.entries.push({ item, continued: day > item.startDay })
    }
  }
  return { days, rows, rituals }
}

/**
 * Instant at the start of a UTC day, for `Intl` formatters pinned to `UTC`.
 * @param day - UTC day number.
 * @returns the date.
 */
export function dayDate(day: number): Date {
  return new Date(day * DAY_MS)
}

/**
 * Day a navigation key moves to from a focused day.
 * @param key - `KeyboardEvent.key`.
 * @param day - focused day.
 * @param mode - month moves by month on Page Up and Page Down; week moves by seven days.
 * @param weekStart - ISO weekday of the first column, for Home and End.
 * @returns the target day clamped to the supported years, or null when the key does not navigate.
 */
export function navigationTarget(key: string, day: number, mode: CalendarMode, weekStart: number): number | null {
  const column = (weekdayOf(day) - weekStart + 7) % 7
  switch (key) {
    case 'ArrowLeft': return clampDay(day - 1)
    case 'ArrowRight': return clampDay(day + 1)
    case 'ArrowUp': return clampDay(day - 7)
    case 'ArrowDown': return clampDay(day + 7)
    case 'Home': return clampDay(day - column)
    case 'End': return clampDay(day - column + 6)
    case 'PageUp': return mode === 'month' ? shiftMonth(day, -1) : clampDay(day - 7)
    case 'PageDown': return mode === 'month' ? shiftMonth(day, 1) : clampDay(day + 7)
    default: return null
  }
}
