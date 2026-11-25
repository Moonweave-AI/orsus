/** Pure Planner page model: titles, hour placement, and failure messages. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { PlannerKey, NS } from './locales.ts'
import { addDays, sameHour, startOfDay, startOfWeek, type WeekStart } from './schedule.ts'
import type { PlannerTask } from './types.ts'

/** Translate in the Planner namespace. */
export type PlannerTranslate = TranslateNS<typeof NS>

/** A translated failure notice. `message` fills `error.place`. */
export interface FailureMessage {
  /** Dictionary key. */
  readonly key: PlannerKey
  /** Space registry message, present for `error.place`. */
  readonly message?: string
}

/**
 * Map a failed call to a plain notice. A Space refusal keeps that error's message.
 * @param error - the failure the controller reported.
 * @returns the dictionary key, and the Space message when the registry refused the write.
 */
export function failureMessage(error: RemoteFailure): FailureMessage {
  if (error.code === 'planner/unauthenticated') return { key: 'error.unauthenticated' }
  if (error.code === 'planner/invalid-request') return { key: error.details.reason === 'stale-placement' ? 'error.stalePlacement' : 'error.invalid' }
  if (error.code === 'planner/not-stored') return { key: 'error.confirm' }
  if (error.code === 'planner/place-failed') return { key: 'error.place', message: error.details.message }
  return { key: 'error.generic' }
}

/**
 * Format the calendar day of a local midnight for the page title.
 * @param day - local midnight.
 * @param locale - active UI locale when available.
 * @returns the weekday and date in the browser's locale, without a clock time.
 */
export function formatDayTitle(day: Date, locale?: string): string {
  return day.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })
}

/**
 * Format the span of a calendar week.
 * @param anchor - any instant in the week.
 * @param weekStart - which weekday starts the week.
 * @param locale - active UI locale when available.
 * @returns the first and last dates, without a year or a clock time.
 */
export function formatWeekTitle(anchor: Date, weekStart: WeekStart = 'monday', locale?: string): string {
  const start = startOfWeek(anchor, weekStart)
  const end = addDays(start, 6)
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
  return `${start.toLocaleDateString(locale, options)} – ${end.toLocaleDateString(locale, options)}`
}

/**
 * Format a local hour label.
 * @param day - local midnight of the column.
 * @param hour - hour from 0 through 23.
 * @returns the hour in the browser's locale.
 */
export function formatHour(day: Date, hour: number): string {
  const value = new Date(day)
  value.setHours(hour, 0, 0, 0)
  return value.toLocaleTimeString(undefined, { hour: 'numeric' })
}

/**
 * Format an instant as hour and minute.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param locale - active UI locale when available.
 * @returns the clock time in the browser's locale.
 */
export function formatClock(epochMs: number, locale?: string): string {
  return new Date(epochMs).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
}

/**
 * A short weekday and date for a week column.
 * @param day - local midnight.
 * @param locale - active UI locale when available.
 * @returns the weekday and date in the browser's locale.
 */
export function formatWeekday(day: Date, locale?: string): string {
  return day.toLocaleDateString(locale, { weekday: 'short', day: 'numeric' })
}

/**
 * Whether a task has both ends of a block.
 * @param task - one task from the view.
 * @returns true when both epoch fields are present.
 */
export function isPlaced(task: PlannerTask): task is PlannerTask & { readonly start: number; readonly end: number } {
  return task.start !== undefined && task.end !== undefined
}

/**
 * Tasks with no block to draw.
 * @param tasks - the view's tasks.
 * @returns tasks missing a start or an end.
 */
export function unscheduled(tasks: readonly PlannerTask[]): readonly PlannerTask[] {
  return tasks.filter(task => !isPlaced(task))
}

/**
 * Tasks whose start falls in one local hour.
 * @param tasks - the view's tasks.
 * @param day - local midnight of the column.
 * @param hour - hour from 0 through 23.
 * @returns placed tasks that start in that hour.
 */
export function tasksInHour(
  tasks: readonly PlannerTask[],
  day: Date,
  hour: number,
): readonly (PlannerTask & { readonly start: number; readonly end: number })[] {
  return tasks.filter(isPlaced).filter(task => sameHour(task.start, day, hour))
}

/**
 * Whether any placed task starts in a half-open local range.
 * @param tasks - the view's tasks.
 * @param start - inclusive local midnight.
 * @param end - exclusive local midnight.
 * @returns true when one placed task starts in the range.
 */
export function hasBlock(tasks: readonly PlannerTask[], start: Date, end: Date): boolean {
  return tasks.some(task => isPlaced(task) && task.start >= start.getTime() && task.start < end.getTime())
}

/**
 * Move the visible anchor by one day, or by one week in week mode.
 * @param anchor - the current anchor.
 * @param mode - which view is showing.
 * @param direction - 1 moves forward and -1 moves backward.
 * @returns the next anchor.
 */
export function shiftAnchor(anchor: Date, mode: 'day' | 'week', direction: -1 | 1): Date {
  return addDays(anchor, direction * (mode === 'week' ? 7 : 1))
}

/**
 * Local range currently on screen.
 * @param anchor - the current anchor.
 * @param mode - day spans one local day and week spans seven.
 * @param weekStart - which weekday starts the week.
 * @returns the inclusive start and exclusive end.
 */
export function visibleRange(anchor: Date, mode: 'day' | 'week', weekStart: WeekStart = 'monday'): { readonly start: Date; readonly end: Date } {
  if (mode === 'week') {
    const start = startOfWeek(anchor, weekStart)
    return { start, end: addDays(start, 7) }
  }
  const start = startOfDay(anchor)
  return { start, end: addDays(start, 1) }
}

/** Visible part of a task on one day, including its horizontal lane during overlaps. */
export interface CalendarBlock<T extends PlannerTask = PlannerTask> {
  task: T & { start: number; end: number }
  startMinute: number
  endMinute: number
  lane: number
  laneCount: number
}

/**
 * Clip scheduled intervals to the local day and lay overlapping intervals side by side.
 * @param tasks - tasks that may intersect the day.
 * @param day - local calendar day to show.
 * @returns the visible task portions in start-time order with their column assignments.
 */
export function dayBlocks<T extends PlannerTask>(tasks: readonly T[], day: Date): CalendarBlock<T>[] {
  const midnight = startOfDay(day).getTime()
  const tomorrow = addDays(startOfDay(day), 1).getTime()
  const minute = (instant: number) => {
    const local = new Date(instant)
    return local.getHours() * 60 + local.getMinutes()
  }
  const placed = tasks.filter((task): task is T & { start: number; end: number } => isPlaced(task))
  const blocks = placed.filter(task => task.start < tomorrow && task.end > midnight).map((task) => {
    const startMinute = task.start <= midnight ? 0 : minute(task.start)
    const endMinute = task.end >= tomorrow ? 1440 : minute(task.end)
    return { task, startMinute, endMinute: Math.max(startMinute + 1, endMinute), lane: 0, laneCount: 1 }
  }).sort((a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute)
  let group: CalendarBlock<T>[] = []
  let ends: number[] = []
  const finish = () => {
    for (const block of group) block.laneCount = ends.length
    group = []
    ends = []
  }
  for (const block of blocks) {
    if (ends.every(end => end <= block.startMinute)) finish()
    const free = ends.findIndex(end => end <= block.startMinute)
    block.lane = free < 0 ? ends.length : free
    ends[block.lane] = block.endMinute
    group.push(block)
  }
  finish()
  return blocks
}
