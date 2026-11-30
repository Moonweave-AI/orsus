/** Pure helpers of the Projects and Calendar pages: day arithmetic, grouping, and recurrence. */

import type { BlockEntity, MilestoneEntity, TaskEntity, TaskStatus } from './types.ts'

const DAY_MS = 86_400_000

/** Status order the task list groups by. */
export const STATUS_ORDER: readonly TaskStatus[] = ['progress', 'review', 'todo', 'backlog', 'done', 'canceled']

/**
 * UTC epoch day of a timestamp.
 * @param ms - epoch milliseconds.
 * @returns whole days since 1970-01-01.
 */
export function dayOf(ms: number): number {
  return Math.floor(ms / DAY_MS)
}

/**
 * Format an epoch day.
 * @param day - UTC epoch day.
 * @param locale - BCP 47 locale.
 * @param options - `Intl.DateTimeFormat` options; the zone is always UTC.
 * @returns the formatted date.
 */
export function formatDay(day: number, locale: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(day * DAY_MS))
}

/**
 * First day of the week containing `day`.
 * @param day - UTC epoch day.
 * @param sunday - true when weeks start on Sunday.
 * @returns the epoch day of the week's first day.
 */
export function weekStartOf(day: number, sunday = false): number {
  const weekday = (day + 4) % 7
  return day - (sunday ? weekday : (weekday + 6) % 7)
}

/**
 * Days of the six-week month grid that contains `day`.
 * @param day - any day of the month.
 * @param sunday - true when weeks start on Sunday.
 * @returns 42 epoch days.
 */
export function monthGrid(day: number, sunday = false): readonly number[] {
  const first = new Date(day * DAY_MS)
  first.setUTCDate(1)
  const start = weekStartOf(dayOf(first.getTime()), sunday)
  return Array.from({ length: 42 }, (_, index) => start + index)
}

/**
 * Move a day by whole months, clamping to the target month's length.
 * @param day - UTC epoch day.
 * @param months - signed month count.
 * @returns the moved epoch day.
 */
export function shiftMonth(day: number, months: number): number {
  const moved = new Date(day * DAY_MS)
  const target = moved.getUTCMonth() + months
  moved.setUTCDate(1)
  moved.setUTCMonth(target)
  const last = new Date(Date.UTC(moved.getUTCFullYear(), moved.getUTCMonth() + 1, 0)).getUTCDate()
  moved.setUTCDate(Math.min(new Date(day * DAY_MS).getUTCDate(), last))
  return dayOf(moved.getTime())
}

/**
 * Whether a block appears on a day, including weekly and weekday repeats after its first day.
 * @param block - calendar block.
 * @param day - UTC epoch day.
 * @returns true when the block occupies that day.
 */
export function occursOn(block: BlockEntity, day: number): boolean {
  if (block.state === 'canceled') return false
  if (block.day === day) return true
  if (day < block.day || block.repeat === undefined) return false
  if (block.repeat === 'weekly') return (day - block.day) % 7 === 0
  return (day + 4) % 7 >= 1 && (day + 4) % 7 <= 5
}

/**
 * Tasks that still belong on a list: not trashed or archived.
 * @param tasks - cached tasks.
 * @returns visible tasks.
 */
export function liveTasks(tasks: readonly TaskEntity[]): readonly TaskEntity[] {
  return tasks.filter(task => task.trashed !== true && task.archived !== true)
}

/** One status group of the task list. */
export interface TaskGroup {
  readonly status: TaskStatus
  readonly tasks: readonly TaskEntity[]
}

/**
 * Group tasks by status in {@link STATUS_ORDER}, omitting empty groups.
 * @param tasks - visible tasks.
 * @returns groups with tasks ordered by priority then due day.
 */
export function groupTasks(tasks: readonly TaskEntity[]): readonly TaskGroup[] {
  const byDue = (a: TaskEntity, b: TaskEntity): number => b.prio - a.prio || (a.due ?? Infinity) - (b.due ?? Infinity)
  return STATUS_ORDER
    .map(status => ({ status, tasks: tasks.filter(task => task.status === status).sort(byDue) }))
    .filter(group => group.tasks.length > 0)
}

/**
 * Milestones and open tasks due on a day, for the all-day row.
 * @param day - UTC epoch day.
 * @param tasks - visible tasks.
 * @param milestones - cached milestones.
 * @returns due task titles and milestone titles.
 */
export function dueOn(
  day: number,
  tasks: readonly TaskEntity[],
  milestones: readonly MilestoneEntity[],
): readonly { id: string; title: string; milestone: boolean }[] {
  return [
    ...tasks.filter(task => task.due === day && task.status !== 'done' && task.status !== 'canceled')
      .map(task => ({ id: task.id, title: task.title, milestone: false })),
    ...milestones.filter(item => item.at === day && item.trashed !== true)
      .map(item => ({ id: item.id, title: item.title, milestone: true })),
  ]
}

/**
 * Share of a project's visible tasks that are done.
 * @param tasks - visible tasks of any project.
 * @param project - project id.
 * @returns done and total counts.
 */
export function progressOf(tasks: readonly TaskEntity[], project: string): { done: number; total: number } {
  const own = tasks.filter(task => task.project === project && task.status !== 'canceled')
  return { done: own.filter(task => task.status === 'done').length, total: own.length }
}
