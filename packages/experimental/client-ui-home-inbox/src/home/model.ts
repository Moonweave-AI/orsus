/** Pure view model of the Home page: greeting, relative times, due labels, and the due instant that capture sends. */
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { HomeAgendaRow, HomeNeed, HomeRisk } from './entity.ts'
import type { HomeKey, NS } from './locales.ts'

/** Translator supplied by the Home registration. */
export type HomeTranslate = TranslateNS<typeof NS>

/** Due choices of the capture row. */
export type DueChoice = 'none' | 'today' | 'tomorrow' | 'monday'

/** Due choices in menu order. */
export const DUE_CHOICES: readonly DueChoice[] = ['none', 'today', 'tomorrow', 'monday']

const MINUTE_MS = 60_000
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
  const minutes = Math.floor((now - at) / MINUTE_MS)
  if (minutes < 1) return t('ago.now')
  if (minutes < 60) return t('ago.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? t('ago.hours', { count: hours }) : t('ago.days', { count: Math.floor(hours / 24) })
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

function startOfDay(at: number): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * Text of the time column of a task row.
 * @param t - translator.
 * @param dueAt - due instant, or undefined without a date.
 * @param now - epoch milliseconds of the reading.
 * @returns "Overdue", "Today", "Tomorrow", "In 3 d", or "No date".
 */
export function dueText(t: HomeTranslate, dueAt: number | undefined, now: number): string {
  if (dueAt === undefined) return t('today.noDate')
  const days = Math.floor((dueAt - startOfDay(now)) / DAY_MS)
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
  return row.type === 'block' && row.startsAt !== undefined ? clock(row.startsAt) : dueText(t, row.dueAt, now)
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
  return `${row.key ?? t('today.task')} · ${row.who?.name ?? t('today.unassigned')}`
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
