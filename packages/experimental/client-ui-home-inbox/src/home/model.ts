/** Pure view model of the Home page: greeting, relative times, due labels, and the due instant that capture sends. */
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { AUTOMATION_SENDER } from '../sender.tsx'
import type { HomeAgendaRow, HomeNeed, HomeRisk } from './entity.ts'
import type { HomeKey, NS } from './locales.ts'

/** Translator supplied by the Home registration. */
export type HomeTranslate = TranslateNS<typeof NS>

/** Due choices of the capture row. */
export type DueChoice = 'none' | 'today' | 'tomorrow' | 'monday'

/** Due choices in menu order. */
export const DUE_CHOICES: readonly DueChoice[] = ['none', 'today', 'tomorrow', 'monday']

/** Milliseconds in one hour. */
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const NOON = 12
const EVENING = 18

/**
 * Greeting key for the local hour.
 * @param hour - local hour, 0 to 23.
 * @returns the dictionary key of the greeting.
 */
export function greetingKey(hour: number): 'greeting.morning' | 'greeting.afternoon' | 'greeting.evening' {
  if (hour < NOON) return 'greeting.morning'
  return hour < EVENING ? 'greeting.afternoon' : 'greeting.evening'
}

/**
 * Relative age of a request.
 * @param t - translator.
 * @param at - epoch milliseconds the request was posted.
 * @param now - epoch milliseconds of the reading.
 * @returns "just now", "3 min ago", "2 h ago", or "4 d ago".
 */
export function agoText(t: HomeTranslate, at: number, now: number): string {
  return kit.relativeAgeText(t, at, now)
}

/**
 * Local clock text of an instant.
 * @param at - epoch milliseconds.
 * @returns `HH:MM` in the viewer's time zone.
 */
export function clock(at: number): string {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** Day number of the viewer's calendar date, the form stored due days use. */
function calendarDay(at: number): number {
  const date = new Date(at)
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}

/**
 * Text of the time column of a task row.
 * @param t - translator.
 * @param dueAt - due instant, or undefined without a date.
 * @param now - epoch milliseconds of the reading.
 * @param dueDay - calendar day number of a date without a time; it decides over `dueAt`.
 * @returns "Overdue", "Today", "Tomorrow", "In 3 d", or "No date".
 */
export function dueText(t: HomeTranslate, dueAt: number | undefined, now: number, dueDay?: number): string {
  if (dueAt === undefined) return t('today.noDate')
  const days = (dueDay ?? calendarDay(dueAt)) - calendarDay(now)
  if (days < 0) return t('today.overdue')
  if (days === 0) return t('due.today')
  return days === 1 ? t('today.tomorrow') : t('today.inDays', { count: days })
}

/**
 * Column text of an agenda row: the start time of a block, the due text of a task.
 * @param t - translator.
 * @param row - agenda row.
 * @param now - epoch milliseconds of the reading.
 * @returns the text.
 */
export function timeText(t: HomeTranslate, row: HomeAgendaRow, now: number): string {
  return row.type === 'block' && row.startsAt !== undefined ? clock(row.startsAt) : dueText(t, row.dueAt, now, row.dueDay)
}

/**
 * Source line under an agenda row title.
 * @param t - translator.
 * @param row - agenda row.
 * @returns "Calendar · 09:00–10:00" for a block, "CAN-142 · Ada" for a task ("Task" without a key).
 */
export function sourceText(t: HomeTranslate, row: HomeAgendaRow): string {
  if (row.type === 'block') {
    const range = row.startsAt === undefined || row.endsAt === undefined ? '' : ` · ${clock(row.startsAt)}–${clock(row.endsAt)}`
    return `${t('today.calendar')}${range}`
  }
  const created = row.createdBy === undefined ? '' : ` · ${t('today.createdBy', { name: row.createdBy.name })}`
  return `${row.key ?? t('today.task')} · ${row.who?.name ?? t('today.unassigned')}${created}`
}

/**
 * Dictionary key of an inbox kind.
 * @param kind - inbox item kind.
 * @returns the label key; kinds Home has no wording for read "Update".
 */
export function kindKey(kind: HomeNeed['kind']): HomeKey {
  switch (kind) {
    case 'approval': return 'kind.approval'
    case 'decision': return 'kind.decision'
    case 'review': return 'kind.review'
    case 'failure': return 'kind.failure'
    case 'mention': return 'kind.mention'
    case 'info': return 'kind.other'
    case 'draft': return 'kind.draft'
    case 'requisition': return 'kind.requisition'
    case 'proposal': return 'kind.proposal'
    case 'question': return 'kind.question'
    case 'alert': return 'kind.alert'
    default: return 'kind.other'
  }
}

/** Badge tone of a risk level. */
export const RISK_TONE: Readonly<Record<HomeRisk, 'success' | 'warning' | 'danger'>> = { low: 'success', medium: 'warning', high: 'danger' }

/**
 * Steps of the checklist that still wait, skipping the optional invitation.
 * @param steps - checklist steps.
 * @returns the number of unfinished steps.
 */
export function stepsLeft(steps: readonly { readonly id: string; readonly done: boolean }[]): number {
  return steps.filter(step => !step.done).length
}

/**
 * Due instant for a capture choice.
 * @param choice - none, today, tomorrow, or next Monday.
 * @param now - epoch milliseconds of the reading.
 * @returns the end of that local day as an ISO-8601 instant, or undefined for no date.
 */
export function dueInstant(choice: DueChoice, now: number): string | undefined {
  if (choice === 'none') return undefined
  const today = new Date(now)
  const weekday = today.getDay()
  const offset = choice === 'today' ? 0 : choice === 'tomorrow' ? 1 : ((8 - weekday) % 7) || 7
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset, 23, 59, 59, 999)
  return day.toISOString()
}

/**
 * Time of an inbox reminder, for the confirmation text.
 * @param until - epoch milliseconds the item wakes.
 * @returns local clock text.
 */
export function reminderClock(until: number): string {
  return clock(until)
}

export { HOUR_MS }

/**
 * The name Home shows for the sender of a waiting item.
 * @param t - Home translator.
 * @param from - sender id and recorded name.
 * @returns a localized name for work sessions and automations, else the recorded name.
 */
export function actorNameOf(t: HomeTranslate, from: { readonly id: string; readonly name: string }): string {
  if (from.id === 'session') return t('workSession')
  return from.id === AUTOMATION_SENDER ? t('alert.automation') : from.name
}

const ALERT_REASONS = [
  'invalid-event', 'no-route', 'duplicate', 'cooldown', 'daily-cap', 'token-cap', 'concurrency-limit', 'paused', 'lifecycle',
  'autonomy-cap', 'quiet-hours',
] as const

/**
 * Plain words for the diagnostics of a failed automation run.
 * @param t - Home translator.
 * @param body - recorded lines, each `kind: detail`.
 * @returns the text to show; lines that are only codes are translated, and written explanations are kept.
 */
export function alertText(t: HomeTranslate, body: string): string {
  const lines = body.split('\n').map((line) => {
    const code = /^(?:[a-z0-9-]+: )?([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(line.trim())?.[1]
    if (code === undefined) return line
    const known = ALERT_REASONS.find(reason => reason === code)
    return t(known === undefined ? 'alert.reason.other' : `alert.reason.${known}`)
  })
  return [...new Set(lines)].join('\n')
}
