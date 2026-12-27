/** Pure view model of the Goals page: progress, pace against plan, periods, and formatting. */
import type { I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { GoalCheckInEntity, GoalFields, GoalHealth, GoalKeyResultEntity } from './entity.ts'
import { en, type GoalsKey, type NS } from './locales.ts'

export {
  dueKeyResultsOf, formatCardKrMetric, krStepOf, movementDayText, movementsOf,
  type DueKeyResultItem, type GoalMovement,
} from './movements.ts'

/** Translator supplied by the Goals registration. */
export type GoalsTranslate = TranslateNS<typeof NS>

/** Health shown on a goal; `done` follows the goal state and is never stored. */
export type GoalCardHealth = GoalHealth | 'done'

/** Overview stage tab identifier. */
export type GoalStageTab = 'now' | 'next' | 'finished'

/** Normalized display values for a key result, converting legacy 0..1 percentage rates to 0..100%. */
export interface KeyResultDisplayValues {
  readonly start: number
  readonly current: number
  readonly target: number
  readonly unit: string
  readonly isPercentScale: boolean
}

/** Goal pace comparison against its linear plan from `startsAt` to `endsAt`. */
export interface GoalPace {
  readonly expectedShare: number
  readonly deltaPoints: number
  readonly needsHelp: boolean
  readonly dot: 'ok' | 'warn' | 'bad' | 'neutral'
  readonly fullText: string
}

/** Selectable calendar quarter or all-periods filter option. */
export interface GoalPeriodOption {
  readonly id: string
  readonly label: string
  readonly startsAt: number
  readonly endsAt: number
}

const DAY_MS = 86_400_000
const MAX_KR_MAGNITUDE = 1e12

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

/**
 * Clamp a key result edit within the supported numeric range.
 * @param value - raw numeric value.
 * @returns finite value bounded to `[-1e12, 1e12]`.
 */
export function clampKrMagnitude(value: number): number {
  return Math.min(MAX_KR_MAGNITUDE, Math.max(-MAX_KR_MAGNITUDE, value))
}

/**
 * Normalize key result numeric values for display so 0..1 `task-rate` percentages render on a 0..100% scale.
 * @param kr - key result fields.
 * @returns normalized start, current, target, unit, and percentage-scale indicator.
 */
export function normalizeKeyResultDisplay(
  kr: Pick<GoalKeyResultEntity, 'start' | 'current' | 'target' | 'unit'>,
): KeyResultDisplayValues {
  const isLegacyRate = kr.unit === '%' && kr.start === 0 && kr.target === 1 && kr.current >= 0 && kr.current <= 1
  const start = isLegacyRate ? 0 : kr.start
  const target = isLegacyRate ? 100 : kr.target
  const current = isLegacyRate ? Math.round(kr.current * 1000) / 10 : kr.current
  return { start, current, target, unit: kr.unit, isPercentScale: kr.unit === '%' && start === 0 && target === 100 }
}

/**
 * Sign between the current and the target value: a value that should fall reads as a direction, since "11 / 8" would look finished.
 * @param kr - start and target of the key result.
 * @returns an arrow for a falling target, otherwise a slash.
 */
export function towardsTarget(kr: Pick<GoalKeyResultEntity, 'start' | 'target'>): '→' | '/' {
  return kr.target < kr.start ? '→' : '/'
}

/**
 * Format a key result's current/target metric concisely (`75%` for 0..100% KRs, otherwise `current / target[unit]`).
 * @param kr - key result fields.
 * @returns formatted metric label.
 */
export function formatKeyResultMetric(
  kr: Pick<GoalKeyResultEntity, 'start' | 'current' | 'target' | 'unit'>,
): string {
  const display = normalizeKeyResultDisplay(kr)
  if (display.isPercentScale) return `${fmtNumber(display.current)}%`
  return `${fmtNumber(display.current)} ${towardsTarget(display)} ${fmtNumber(display.target)}${display.unit}`
}

/**
 * Health of a goal: `done` for an achieved goal, the owner's assessment when present,
 * otherwise the latest non-draft check-in's health, or `undefined` when unassessed.
 * @param goal - goal fields.
 * @returns the display health, or `undefined` when no health assessment exists.
 */
export function goalHealth(
  goal: Pick<GoalFields, 'state' | 'confidence'> & { readonly checkins?: readonly Pick<GoalCheckInEntity, 'draft' | 'health'>[] },
): GoalCardHealth | undefined {
  if (goal.state === 'achieved') return 'done'
  return goal.confidence ?? goal.checkins?.find(item => !item.draft)?.health
}

/**
 * Stage tab a live goal belongs to (`now`, `next`, or `finished`).
 * @param goal - goal fields.
 * @param now - current epoch milliseconds.
 * @returns stage tab identifier.
 */
export function goalStageOf(goal: Pick<GoalFields, 'state' | 'startsAt'>, now: number): GoalStageTab {
  if (goal.state === 'achieved' || goal.state === 'dropped') return 'finished'
  if (goal.state === 'draft' || goal.startsAt > now) return 'next'
  return 'now'
}

/**
 * Expected progress share at `now` along the linear plan from `startsAt` to `endsAt`.
 * @param goal - goal period bounds.
 * @param now - current epoch milliseconds.
 * @returns expected share in `[0, 1]`.
 */
export function expectedPlanShare(goal: Pick<GoalFields, 'startsAt' | 'endsAt'>, now: number): number {
  const span = Math.max(DAY_MS, goal.endsAt - goal.startsAt)
  return clamp01((now - goal.startsAt) / span)
}

/**
 * Compute pace status against the linear plan and explicit health assessment.
 * @param goal - goal fields.
 * @param now - current epoch milliseconds.
 * @param t - translator.
 * @returns pace summary, dot tone, and short/full labels.
 */
export function goalPaceOf(
  goal: Pick<GoalFields, 'state' | 'confidence' | 'progress' | 'startsAt' | 'endsAt' | 'checkins'>,
  now: number,
  t: GoalsTranslate,
): GoalPace {
  const h = goalHealth(goal)
  if (h === 'done') return { expectedShare: 1, deltaPoints: 0, needsHelp: false, dot: 'ok', fullText: t('health.done') }
  if (goal.state === 'draft' || goal.startsAt > now) {
    const label = t('pace.starts', { date: goalDate(t, goal.startsAt) })
    return { expectedShare: 0, deltaPoints: 0, needsHelp: false, dot: 'neutral', fullText: label }
  }
  const expectedShare = expectedPlanShare(goal, now)
  const deltaPoints = Math.round(goal.progress * 100) - Math.round(expectedShare * 100)
  const behind = deltaPoints < -2
  const ahead = deltaPoints > 2
  const needsHelp = behind || h === 'risk' || h === 'off'
  const dot: GoalPace['dot'] = h === 'off' ? 'bad' : needsHelp ? 'warn' : 'ok'
  const healthPrefix = h !== undefined ? `${t(`health.${h}`)} · ` : ''
  if (behind) {
    const points = Math.abs(deltaPoints)
    return { expectedShare, deltaPoints, needsHelp: true, dot, fullText: `${healthPrefix}${t('pace.behindPlan', { points })}` }
  }
  if (h === 'off' || h === 'risk') {
    const paceSuffix = ahead ? ` · ${t('pace.aheadPlan', { points: deltaPoints })}` : ` · ${t('pace.onPlan')}`
    return { expectedShare, deltaPoints, needsHelp: true, dot, fullText: `${t(`health.${h}`)}${paceSuffix}` }
  }
  if (ahead) {
    return { expectedShare, deltaPoints, needsHelp: false, dot: 'ok', fullText: `${healthPrefix}${t('pace.aheadPlan', { points: deltaPoints })}` }
  }
  return { expectedShare, deltaPoints, needsHelp: false, dot: 'ok', fullText: `${healthPrefix}${t('pace.onPlan')}` }
}

/**
 * Compute the single-line next step summary shared between the Goals Overview card and the Goal detail page.
 * @param goal - goal fields.
 * @param options - linked tasks, projects, approvals, and translator.
 * @returns one concise localized line naming the immediate next step with consistent numbers and names.
 */
export function goalNextStepOf(
  goal: Pick<GoalFields, 'state' | 'krs' | 'projects' | 'checkins'> & { readonly id: string },
  options: {
    readonly tasks?: readonly { readonly project: string; readonly title: string; readonly status: string }[] | undefined
    readonly projectMap?: ReadonlyMap<string, { readonly name: string }> | undefined
    readonly approvals?: readonly { readonly goalId?: string | undefined; readonly title: string }[] | undefined
    readonly t: GoalsTranslate
  },
): string {
  const { tasks = [], projectMap, approvals = [], t } = options
  const pendingApproval = approvals.find(item => item.goalId === goal.id)
  if (pendingApproval !== undefined) return `${t('hero.reviewApproval')} · ${pendingApproval.title}`
  if (goal.checkins.some(ci => ci.draft === true)) return t('hero.publishDraft')
  const nextKr = [...goal.krs].filter(kr => kr.progress < 1).sort((a, b) => a.progress - b.progress)[0]
  if (nextKr !== undefined) {
    return t('card.nextKr', { name: nextKr.name, metric: formatKeyResultMetric(nextKr) })
  }
  const nextTask = tasks.find(task => goal.projects.includes(task.project) && task.status !== 'done')
  if (nextTask !== undefined) return t('card.nextTask', { title: nextTask.title })
  const linkedProjectName = goal.projects.map(id => projectMap?.get(id)?.name).find(Boolean)
  if (linkedProjectName !== undefined) return t('card.nextProject', { name: linkedProjectName })
  if (goal.krs.length > 0 && goal.state === 'achieved') return t('card.allDone')
  return goal.krs.length > 0 ? t('card.allDone') : t('kr.noneShort')
}

/**
 * Compare two active goals so the goal needing help most comes first (behind plan first, then nearest end).
 * @param left - first goal.
 * @param right - second goal.
 * @param now - current epoch milliseconds.
 * @returns negative when `left` ranks ahead of `right`.
 */
export function compareGoalsByNeed(
  left: Pick<GoalFields, 'state' | 'confidence' | 'progress' | 'startsAt' | 'endsAt' | 'checkins' | 'title'>,
  right: Pick<GoalFields, 'state' | 'confidence' | 'progress' | 'startsAt' | 'endsAt' | 'checkins' | 'title'>,
  now: number,
): number {
  const leftDelta = Math.round(left.progress * 100) - Math.round(expectedPlanShare(left, now) * 100)
  const rightDelta = Math.round(right.progress * 100) - Math.round(expectedPlanShare(right, now) * 100)
  const leftHealth = goalHealth(left)
  const rightHealth = goalHealth(right)
  const leftHelp = leftDelta < -2 || leftHealth === 'off' || leftHealth === 'risk'
  const rightHelp = rightDelta < -2 || rightHealth === 'off' || rightHealth === 'risk'
  if (leftHelp !== rightHelp) return leftHelp ? -1 : 1
  if (leftHelp && rightHelp) {
    if (leftDelta !== rightDelta) return leftDelta - rightDelta
    const severity = (h: GoalCardHealth | undefined): number => (h === 'off' ? 0 : h === 'risk' ? 1 : 2)
    if (severity(leftHealth) !== severity(rightHealth)) return severity(leftHealth) - severity(rightHealth)
  }
  return left.endsAt - right.endsAt || left.title.localeCompare(right.title)
}

/**
 * Build the calendar quarter metadata containing `ms` (UTC).
 * @param ms - epoch milliseconds.
 * @param t - translator.
 * @param includeYear - whether to include the year in the label.
 * @returns period option for that quarter.
 */
export function quarterPeriodOf(ms: number, t: GoalsTranslate, includeYear = false): GoalPeriodOption {
  const date = new Date(ms)
  const year = date.getUTCFullYear()
  const qIndex = Math.floor(date.getUTCMonth() / 3) as 0 | 1 | 2 | 3
  const keys = ['period.q1', 'period.q2', 'period.q3', 'period.q4'] as const
  const quarter = t(keys[qIndex])
  const startsAt = Date.UTC(year, qIndex * 3, 1, 0, 0, 0, 0)
  const endsAt = Date.UTC(year, (qIndex + 1) * 3, 0, 23, 59, 59, 999)
  return { id: `${year}-Q${qIndex + 1}`, label: includeYear ? t('period.withYear', { quarter, year }) : quarter, startsAt, endsAt }
}

/**
 * List selectable periods from live goals alongside the current quarter.
 * @param goals - live goals.
 * @param now - current epoch milliseconds.
 * @param t - translator.
 * @returns ordered period options.
 */
export function periodOptionsOf(
  goals: readonly Pick<GoalFields, 'startsAt' | 'endsAt'>[],
  now: number,
  t: GoalsTranslate,
): readonly GoalPeriodOption[] {
  const current = quarterPeriodOf(now, t, true)
  const byId = new Map<string, GoalPeriodOption>([[current.id, current]])
  for (const goal of goals) {
    const endQ = quarterPeriodOf(goal.endsAt, t, true)
    byId.set(endQ.id, endQ)
  }
  return [...byId.values()].sort((a, b) => a.startsAt - b.startsAt)
}

/**
 * Whether a goal's `[startsAt, endsAt]` overlaps a selected quarter option (`undefined` matches every goal).
 * @param goal - goal period bounds.
 * @param period - selected quarter option, or `undefined` for all periods.
 * @returns true when the goal overlaps the period.
 */
export function overlapsPeriod(goal: Pick<GoalFields, 'startsAt' | 'endsAt'>, period: GoalPeriodOption | undefined): boolean {
  return period === undefined || (goal.startsAt <= period.endsAt && goal.endsAt >= period.startsAt)
}

/**
 * Calendar days from today to a goal's last day.
 * @param endsAt - epoch milliseconds the goal ends; its UTC date is the last day.
 * @param now - epoch milliseconds of the reading; today is its local date.
 * @returns days left: 0 on the last day, negative afterwards.
 */
export function daysLeft(endsAt: number, now: number): number {
  const today = new Date(now)
  return Math.floor(endsAt / DAY_MS) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / DAY_MS
}

/**
 * Format remaining or overdue days for a deadline.
 * @param endsAt - deadline epoch milliseconds.
 * @param now - current epoch milliseconds.
 * @param t - translator.
 * @returns localized days-left or days-overdue string.
 */
export function daysLeftText(endsAt: number, now: number, t: GoalsTranslate): string {
  const remaining = daysLeft(endsAt, now)
  if (remaining < 0) return remaining === -1 ? t('daysOverdue.one') : t('daysOverdue', { days: -remaining })
  if (remaining === 0) return t('daysLeft.today')
  return remaining === 1 ? t('daysLeft.one') : t('daysLeft', { days: remaining })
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
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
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
 * The goal pages' date label, worded by the dictionary.
 * @param t - translator.
 * @param ms - epoch milliseconds.
 * @returns "Dec 31" in English and "12 月 31 日" in Chinese.
 */
export function goalDate(t: GoalsTranslate, ms: number): string {
  const date = new Date(ms)
  return t('date.short', { short: fmtShortDate(ms, 'en-US'), month: date.getUTCMonth() + 1, day: date.getUTCDate() })
}

/**
 * Relative age text for a check-in or activity entry.
 * @param t - translator.
 * @param at - epoch milliseconds of the event.
 * @param now - epoch milliseconds of the reading.
 * @returns localized relative time string.
 */
export function agoText(t: GoalsTranslate, at: number, now: number): string {
  return kit.relativeAgeText(t, at, now)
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
