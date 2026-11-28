/** Pure Home model: time and money formatting, budget fill, due-task placement, the since-you-left summary, and failure messages. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { HomeKey, NS } from './locales.ts'
import { dueDay, isDateOnly } from '../planner/model.ts'
import type { HomeBrief, HomeDue, HomeResidentBudget, HomeView } from './types.ts'

const MS_PER_HOUR = 3_600_000
/** Days after today that the weekly due count includes. */
const WEEK_DAYS_AHEAD = 7

/** Translate in the Home namespace. */
export type HomeTranslate = TranslateNS<typeof NS>

const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DAY_CLOCK: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/**
 * Whether two instants fall on the same calendar day in the browser's time zone.
 * @param epochMs - the instant to place.
 * @param dayEpochMs - the page's generated instant.
 * @returns true when year, month, and day match locally.
 */
function sameLocalDay(epochMs: number, dayEpochMs: number): boolean {
  const left = new Date(epochMs)
  const right = new Date(dayEpochMs)
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate()
}

/**
 * Format an epoch-millisecond instant for a list row.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param dayEpochMs - the page's generated instant; times on that local day omit the date.
 * @param locale - active UI locale when available.
 * @returns hour and minute when it is the same local day, otherwise month, day, hour, and minute. Seconds are omitted.
 */
export function formatTime(epochMs: number, dayEpochMs: number, locale?: string): string {
  return new Date(epochMs).toLocaleString(locale, sameLocalDay(epochMs, dayEpochMs) ? CLOCK : DAY_CLOCK)
}

/**
 * Format a dollar amount as a short number for the budget row.
 * @param usd - amount in US dollars.
 * @param locale - active UI locale when available.
 * @returns the number with cents only when the amount has them, and without a currency word.
 */
export function formatAmount(usd: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: Number.isInteger(usd) ? 0 : 2 }).format(usd)
}

/**
 * Format the calendar day of an instant for the page title.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param locale - active UI locale when available.
 * @returns the weekday and date in the browser's locale and time zone, without a clock time.
 */
export function formatDay(epochMs: number, locale?: string): string {
  return new Date(epochMs).toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })
}

/**
 * Format a US dollar amount for the member's locale.
 * @param usd - amount in US dollars.
 * @param locale - active UI locale when available.
 * @returns the amount with its currency symbol; cents appear only when the amount has them.
 */
export function formatUsd(usd: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(usd) ? 0 : 2 }).format(usd)
}

/** How a resident's daily cost budget is drawn. */
export type BudgetBar =
  /** A cost limit exists: the filled share is the spent amount over the limit, capped at 100. */
  | { readonly kind: 'limited'; readonly percent: number; readonly over: boolean; readonly limit: number }
  /** Only a token limit exists; there is no usage to draw. */
  | { readonly kind: 'tokens'; readonly limit: number }
  /** No limit is set. */
  | { readonly kind: 'unlimited' }

/**
 * Decide how to draw a resident's budget.
 * @param budget - the resident's daily budget from the Host.
 * @returns a filled bar when a cost limit above zero exists, otherwise a token-limit note or no limit.
 */
export function budgetBar(budget: HomeResidentBudget): BudgetBar {
  if (budget.limitUsd !== undefined && budget.limitUsd > 0) {
    return {
      kind: 'limited',
      percent: Math.min(100, Math.round(budget.spentUsd / budget.limitUsd * 100)),
      over: budget.spentUsd >= budget.limitUsd,
      limit: budget.limitUsd,
    }
  }
  return budget.limitTokens === undefined ? { kind: 'unlimited' } : { kind: 'tokens', limit: budget.limitTokens }
}

/** A translated failure notice: dictionary key and parameters. */
export interface FailureMessage {
  /** Dictionary key. */
  readonly key: HomeKey
}

/**
 * Map a failed call to a plain notice.
 * @param error - the failure the controller reported.
 * @returns the dictionary key for the notice.
 */
export function failureMessage(error: RemoteFailure): FailureMessage {
  return error.code === 'home/unauthenticated' ? { key: 'error.unauthenticated' } : { key: 'error.generic' }
}

/** One task that is overdue or due within the due window, placed in the viewer's time zone. */
export interface HomeDueTask {
  /** Task page id. */
  readonly id: string
  /** Task title. */
  readonly title: string
  /** Epoch milliseconds of the due time, or of the start of a date-only deadline's local day. */
  readonly dueAt: number
  /** Whether the deadline is a date without a time of day. */
  readonly dateOnly: boolean
  /** Whether the due time has passed; a date-only deadline passes when its day ends. */
  readonly overdue: boolean
}

/** The due work shown on the Home page. */
export interface HomeDueWork {
  /** The viewer's overdue and soon due tasks, earliest due first, up to the configured limit. */
  readonly tasks: readonly HomeDueTask[]
  /** Every candidate that is overdue or due through the next seven days, with daily counts from today. */
  readonly week: { readonly total: number; readonly counts: readonly number[] }
}

/** Local midnight `days` after the day of `epochMs`. */
function localMidnight(epochMs: number, days: number): number {
  const day = new Date(epochMs)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() + days)
  return day.getTime()
}

/**
 * Place dated tasks on local calendar days.
 * @param due - candidates and limits from the Host.
 * @param now - the page's generated instant.
 * @returns the listed tasks and the weekly counts.
 */
export function dueWork(due: HomeDue, now: number): HomeDueWork {
  const horizon = now + due.windowHours * MS_PER_HOUR
  const dayEnds = Array.from({ length: WEEK_DAYS_AHEAD + 1 }, (_, index) => localMidnight(now, index + 1))
  const weekLimit = localMidnight(now, WEEK_DAYS_AHEAD + 1)
  const today = localMidnight(now, 0)
  const counts = dayEnds.map(() => 0)
  let total = 0
  const tasks: HomeDueTask[] = []
  for (const candidate of due.candidates) {
    const dateOnly = isDateOnly(candidate.due)
    const dueAt = dateOnly ? dueDay(candidate.due).getTime() : Date.parse(candidate.due)
    if (dueAt < weekLimit) total += 1
    if (dueAt >= today) {
      const bin = dayEnds.findIndex(end => end > dueAt)
      const count = counts[bin]
      if (count !== undefined) counts[bin] = count + 1
    }
    if (!candidate.mine || dueAt > horizon) continue
    const overdue = dateOnly ? now >= localMidnight(dueAt, 1) : dueAt < now
    tasks.push({ id: candidate.id, title: candidate.title, dueAt, dateOnly, overdue })
  }
  return { tasks: tasks.toSorted((left, right) => left.dueAt - right.dueAt).slice(0, due.limit), week: { total, counts } }
}

/**
 * Format the day of a date-only deadline.
 * @param epochMs - start of its local day.
 * @param locale - active UI locale when available.
 * @returns month and day without a clock time.
 */
export function formatDueDay(epochMs: number, locale?: string): string {
  return new Date(epochMs).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' })
}

/** Shortest absence that earns a since-you-left summary. */
const MIN_AWAY_MS = 10 * 60_000

/** What arrived while the member was away from Home. */
export interface SinceLeft {
  /** Epoch milliseconds when the member last left Home. */
  readonly since: number
  /** Decisions that arrived since then, among the listed ones. */
  readonly decisions: number
  /** The brief, when it was posted since then. */
  readonly brief?: HomeBrief
}

/**
 * Summarize what changed since the member's last visit from the view's own decisions and brief.
 * @param view - the page's data.
 * @param lastVisit - epoch milliseconds of the previous visit, when known.
 * @returns the summary, or undefined on a first visit, a short absence, or when nothing arrived.
 */
export function sinceLeft(view: HomeView, lastVisit: number | undefined): SinceLeft | undefined {
  if (lastVisit === undefined || view.generatedAt - lastVisit < MIN_AWAY_MS) return undefined
  const decisions = view.awaiting.filter(item => item.createdAt > lastVisit).length
  const brief = view.brief !== undefined && view.brief.createdAt > lastVisit ? view.brief : undefined
  if (decisions === 0 && brief === undefined) return undefined
  return { since: lastVisit, decisions, ...(brief === undefined ? {} : { brief }) }
}

/**
 * Describe how long ago an instant was, in the member's locale.
 * @param epochMs - the earlier instant.
 * @param now - the page's generated instant.
 * @param locale - active UI locale when available.
 * @returns a phrase such as "3 hours ago", in minutes, hours or days.
 */
export function formatAgo(epochMs: number, now: number, locale?: string): string {
  const minutes = Math.max(1, Math.round((now - epochMs) / 60_000))
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (minutes < 60) return format.format(-minutes, 'minute')
  if (minutes < 60 * 24) return format.format(-Math.round(minutes / 60), 'hour')
  return format.format(-Math.round(minutes / (60 * 24)), 'day')
}
