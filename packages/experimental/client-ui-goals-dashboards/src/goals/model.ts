/** Pure view model of the Goals page: progress, health, formatting, and time left of a `goal` entity. */
import type { I18nText } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { GoalCheckInEntity, GoalFields, GoalHealth, GoalKeyResultEntity } from './entity.ts'
import { en, type GoalsKey, type NS } from './locales.ts'

/** Translator supplied by the Goals registration. */
export type GoalsTranslate = TranslateNS<typeof NS>

/** Health shown on a goal row; `done` follows the goal state and is never stored. */
export type GoalCardHealth = GoalHealth | 'done'

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

/**
 * Progress of one key result between its start and target values.
 * @param kr - key result.
 * @returns a fraction clamped to 0..1; 0 when start and target are equal.
 */
export function keyResultFraction(kr: Pick<GoalKeyResultEntity, 'start' | 'current' | 'target'>): number {
  const span = kr.target - kr.start
  if (span === 0) return 0
  return Math.min(1, Math.max(0, (kr.current - kr.start) / span))
}

/**
 * Progress of a goal: the mean of its key results, or 1 once the goal is achieved.
 * @param goal - goal fields.
 * @returns a fraction in 0..1; 0 while there is no key result.
 */
export function goalFraction(goal: Pick<GoalFields, 'krs' | 'state'>): number {
  if (goal.state === 'achieved') return 1
  if (goal.krs.length === 0) return 0
  return goal.krs.reduce((sum, kr) => sum + keyResultFraction(kr), 0) / goal.krs.length
}

/**
 * Health of a goal row: `done` for an achieved goal, the owner's assessment when present,
 * otherwise the latest non-draft check-in's health, falling back to `on`.
 * @param goal - goal fields.
 * @returns the display health.
 */
export function goalHealth(
  goal: Pick<GoalFields, 'state' | 'confidence'> & { readonly checkins?: readonly Pick<GoalCheckInEntity, 'draft' | 'health'>[] },
): GoalCardHealth {
  if (goal.state === 'achieved') return 'done'
  return goal.confidence ?? goal.checkins?.find(item => !item.draft)?.health ?? 'on'
}

/**
 * Whole days from `now` to the goal end.
 * @param endsAt - epoch milliseconds the goal ends.
 * @param now - epoch milliseconds of the reading.
 * @returns days left, rounded up; negative once the goal has ended.
 */
export function daysLeft(endsAt: number, now: number): number {
  return Math.ceil((endsAt - now) / DAY_MS)
}

/**
 * Whether a goal appears in the live (non-archived, non-trashed) set.
 * @param goal - goal fields.
 * @returns true unless the goal is archived or trashed.
 */
export function isLive(goal: Pick<GoalFields, 'archived' | 'trashedAt'>): boolean {
  return goal.archived !== true && goal.trashedAt === undefined
}

/**
 * Format a key result number without trailing `.0`.
 * @param value - number to format.
 * @returns integer string or one-decimal string.
 */
export function fmtNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/**
 * Format an epoch millisecond timestamp as `YYYY-MM-DD` in UTC.
 * @param ms - epoch milliseconds.
 * @returns ISO date string.
 */
export function isoDateOf(ms: number): string {
  const date = new Date(ms)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Format an epoch millisecond timestamp as a short month-and-day label.
 * @param ms - epoch milliseconds.
 * @param locale - optional BCP 47 locale tag.
 * @returns short date string (e.g. "Dec 31").
 */
export function fmtShortDate(ms: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(ms)
}

/**
 * Relative age text for a check-in or activity entry.
 * @param t - translator.
 * @param at - epoch milliseconds of the event.
 * @param now - epoch milliseconds of the reading.
 * @returns localized relative time string.
 */
export function agoText(t: GoalsTranslate, at: number, now: number): string {
  const minutes = Math.floor((now - at) / MINUTE_MS)
  if (minutes < 1) return t('ago.now')
  if (minutes < 60) return t('ago.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? t('ago.hours', { count: hours }) : t('ago.days', { count: Math.floor(hours / 24) })
}

/**
 * Dictionary key that explains a failed action.
 * @param reason - the Host's localizable reason, or undefined when the call did not reach a decision.
 * @returns `reason.<key>` when the dictionary has it, `reason.unavailable` without a reason, else `reason.generic`.
 */
export function reasonKey(reason: I18nText | undefined): GoalsKey {
  if (reason === undefined) return 'reason.unavailable'
  const key = `reason.${reason.key}`
  return key in en ? key as GoalsKey : 'reason.generic'
}
