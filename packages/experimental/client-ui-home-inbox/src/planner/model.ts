/** Pure Planner page model: titles, hour placement, and failure messages. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { PlannerKey, NS } from './locales.ts'
import { addDays, sameHour, startOfDay, startOfWeek, type WeekStart } from './schedule.ts'
import type { PlannerDueTask, PlannerMilestone, PlannerTask } from './types.ts'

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

const STATUS_KEYS = [
  'status.draft', 'status.queued', 'status.running', 'status.waiting', 'status.paused', 'status.failed', 'status.rework',
  'status.review', 'status.done', 'status.cancelled',
] as const satisfies readonly PlannerKey[]

/**
 * Dictionary key of a task status.
 * @param status - stored status.
 * @returns the key, or undefined for a status the page has no name for.
 */
export function statusKey(status: string): typeof STATUS_KEYS[number] | undefined {
  return STATUS_KEYS.find(key => key === `status.${status}`)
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

/** The task tray: what still needs a time, split by whether a due date already places it in the visible range. */
export interface TrayTasks {
  /** Undated tasks with no block, title order. */
  readonly loose: readonly PlannerTask[]
  /** Tasks with no block whose due date falls in the visible range, earliest due date first. */
  readonly due: readonly PlannerTask[]
}

/**
 * Tasks that still need a time. A task leaves the tray once it has a block or a due date: a block puts it on the
 * grid, and a due date puts it on the day's due strip. A dated task stays listed under `due` only while its date is
 * in the visible range, so the tray can offer it a block for the days on screen.
 * @param tasks - the view's tasks and calendar items.
 * @param dueTasks - the dated tasks the member may read.
 * @param range - the visible range, or undefined to list no due group (the month view).
 * @returns the undated and the due-in-range tasks without a block.
 */
export function trayTasks(
  tasks: readonly PlannerTask[], dueTasks: readonly PlannerDueTask[], range: { readonly start: Date; readonly end: Date } | undefined,
): TrayTasks {
  const dueAt = new Map(dueTasks.map(task => [task.id, Date.parse(task.due)]))
  const open = tasks.filter(task => !isPlaced(task))
  const due = range === undefined ? [] : open.flatMap((task) => {
    const at = dueAt.get(task.id)
    return at !== undefined && at >= range.start.getTime() && at < range.end.getTime() ? [{ task, at }] : []
  }).sort((a, b) => a.at - b.at).map(({ task }) => task)
  return { loose: open.filter(task => !dueAt.has(task.id)), due }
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

/** Calendar span the page shows. */
export type PlannerMode = 'month' | 'week' | 'day'

/**
 * Move the visible anchor by one day, week or month. A month step lands on the first of that month.
 * @param anchor - the current anchor.
 * @param mode - which view is showing.
 * @param direction - 1 moves forward and -1 moves backward.
 * @returns the next anchor.
 */
export function shiftAnchor(anchor: Date, mode: PlannerMode, direction: -1 | 1): Date {
  if (mode === 'month') {
    const next = startOfDay(anchor)
    next.setDate(1)
    next.setMonth(next.getMonth() + direction)
    return next
  }
  return addDays(anchor, direction * (mode === 'week' ? 7 : 1))
}

/**
 * The days of a month grid: whole weeks from the week containing the first of the month through its last day.
 * @param anchor - any instant in the month.
 * @param weekStart - which weekday starts the week.
 * @returns 28, 35 or 42 local midnights in display order.
 */
export function monthDays(anchor: Date, weekStart: WeekStart = 'monday'): readonly Date[] {
  const first = startOfDay(anchor)
  first.setDate(1)
  const month = first.getMonth()
  const days: Date[] = []
  let day = startOfWeek(first, weekStart)
  do {
    for (let index = 0; index < 7; index += 1) days.push(addDays(day, index))
    day = addDays(day, 7)
  } while (day.getMonth() === month)
  return days
}

/**
 * Format a month for the page title.
 * @param anchor - any instant in the month.
 * @param locale - active UI locale when available.
 * @returns the month and year.
 */
export function formatMonthTitle(anchor: Date, locale?: string): string {
  return anchor.toLocaleDateString(locale, { year: 'numeric', month: 'long' })
}

/**
 * Local range currently on screen.
 * @param anchor - the current anchor.
 * @param mode - day spans one local day, week spans seven, and month spans its whole grid.
 * @param weekStart - which weekday starts the week.
 * @returns the inclusive start and exclusive end.
 */
export function visibleRange(anchor: Date, mode: PlannerMode, weekStart: WeekStart = 'monday'): { readonly start: Date; readonly end: Date } {
  if (mode === 'month') {
    const first = startOfDay(anchor)
    first.setDate(1)
    const start = startOfWeek(first, weekStart)
    return { start, end: addDays(start, monthDays(anchor, weekStart).length) }
  }
  if (mode === 'week') {
    const start = startOfWeek(anchor, weekStart)
    return { start, end: addDays(start, 7) }
  }
  const start = startOfDay(anchor)
  return { start, end: addDays(start, 1) }
}

/** Due dates and milestones that fall on one local day. */
export interface DayMarkers {
  readonly due: readonly PlannerDueTask[]
  readonly milestones: readonly PlannerMilestone[]
}

const NO_MARKERS: DayMarkers = { due: [], milestones: [] }

/** The form in which the task editor stores a deadline chosen as a date. */
const DATE_ONLY_SUFFIX = 'T00:00:00.000Z'

/**
 * Whether a stored deadline names a calendar date without a time of day.
 * @param instant - stored ISO-8601 instant.
 * @returns true for midnight UTC.
 */
export function isDateOnly(instant: string): boolean {
  return instant.endsWith(DATE_ONLY_SUFFIX)
}

/**
 * Find the calendar day of a deadline or milestone date. A date-only value keeps its date in every time zone.
 * @param instant - stored ISO-8601 instant.
 * @returns a local time on that day.
 */
export function dueDay(instant: string): Date {
  return new Date(isDateOnly(instant) ? instant.slice(0, -1) : instant)
}

/**
 * Group due tasks and milestones by their calendar day.
 * @param dueTasks - dated tasks.
 * @param milestones - dated milestones.
 * @returns a lookup by local day.
 */
export function markersByDay(
  dueTasks: readonly PlannerDueTask[], milestones: readonly PlannerMilestone[],
): (day: Date) => DayMarkers {
  const days = new Map<string, { due: PlannerDueTask[]; milestones: PlannerMilestone[] }>()
  const entry = (instant: string) => {
    const key = dueDay(instant).toDateString()
    let found = days.get(key)
    if (found === undefined) {
      found = { due: [], milestones: [] }
      days.set(key, found)
    }
    return found
  }
  for (const task of dueTasks) entry(task.due).due.push(task)
  for (const milestone of milestones) entry(milestone.date).milestones.push(milestone)
  return day => days.get(day.toDateString()) ?? NO_MARKERS
}

/**
 * Identify a milestone across projects; a milestone id is unique only within its project's plan.
 * @param milestone - one listed milestone.
 * @returns the combined identity.
 */
export function milestoneKey(milestone: Pick<PlannerMilestone, 'id' | 'projectId'>): string {
  return JSON.stringify([milestone.projectId, milestone.id])
}

/**
 * Start of a block dropped on a month day: the first working hour with a free hour, else 09:00.
 * @param tasks - scheduled items to avoid.
 * @param day - local midnight of the day.
 * @param duration - block length in milliseconds.
 * @returns epoch milliseconds of the start.
 */
export function firstFreeStart(tasks: readonly PlannerTask[], day: Date, duration: number): number {
  const at = (hour: number): number => {
    const value = new Date(day)
    value.setHours(hour, 0, 0, 0)
    return value.getTime()
  }
  const free = WORKING_HOURS.map(at).find(start =>
    !tasks.some(task => isPlaced(task) && task.start < start + duration && task.end > start))
  return free ?? at(WORKING_HOURS[0])
}

const WORKING_HOURS = [9, 10, 11, 12, 13, 14, 15, 16, 17] as const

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
