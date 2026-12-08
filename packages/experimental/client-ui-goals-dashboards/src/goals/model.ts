/** Pure view model of the Goals page: progress, health, formatting, and time left of a `goal` entity. */
import type { I18nText } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { GoalCheckInEntity, GoalFields, GoalHealth, GoalKeyResultEntity } from './entity.ts'
import { en, type GoalsKey, type NS } from './locales.ts'

/** Translator supplied by the Goals registration. */
export type GoalsTranslate = TranslateNS<typeof NS>

/** Health shown on a goal row; `done` follows the goal state and is never stored. */
export type GoalCardHealth = GoalHealth | 'done'

/** Linked project task counts used when rolling up live goal progress. */
export interface GoalProjectTaskCounts {
  readonly id?: string | undefined
  readonly done: number
  readonly total: number
}

/** Real-time progress calculation summary for a goal. */
export interface GoalProgressSummary {
  readonly fraction: number
  readonly source: 'achieved' | 'krs' | 'projects' | 'combined' | 'none'
  readonly krCount: number
  readonly doneTasks: number
  readonly totalTasks: number
}

/** Normalized display values for a key result, converting legacy 0..1 percentage rates to 0..100%. */
export interface KeyResultDisplayValues {
  readonly start: number
  readonly current: number
  readonly target: number
  readonly unit: string
  readonly isPercentScale: boolean
}

const DAY_MS = 86_400_000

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
  return {
    start,
    current,
    target,
    unit: kr.unit,
    isPercentScale: kr.unit === '%' && start === 0 && target === 100,
  }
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
  return `${fmtNumber(display.current)} / ${fmtNumber(display.target)}${display.unit}`
}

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

function sumLinkedProjectTasks(
  projectIds: readonly string[] | undefined,
  projects: readonly GoalProjectTaskCounts[] | ReadonlyMap<string, GoalProjectTaskCounts> | undefined,
): { readonly doneTasks: number; readonly totalTasks: number } {
  if (projectIds === undefined || projectIds.length === 0 || projects === undefined) {
    return { doneTasks: 0, totalTasks: 0 }
  }
  const byId: ReadonlyMap<string, GoalProjectTaskCounts> = Array.isArray(projects)
    ? new Map(
      (projects as readonly GoalProjectTaskCounts[])
        .filter((project): project is GoalProjectTaskCounts & { readonly id: string } => typeof project.id === 'string')
        .map(project => [project.id, project] as const),
    )
    : (projects as ReadonlyMap<string, GoalProjectTaskCounts>)
  let doneTasks = 0
  let totalTasks = 0
  for (const projectId of new Set(projectIds)) {
    const info = byId.get(projectId)
    if (info === undefined || info.total <= 0) continue
    doneTasks += Math.min(info.total, Math.max(0, info.done))
    totalTasks += info.total
  }
  return { doneTasks, totalTasks }
}

/**
 * Compute honest, real-time goal progress from key results and active linked-project tasks.
 * @param goal - goal fields including state, key results, and optional linked project ids.
 * @param projects - optional lookup of active task counts per linked project.
 * @returns progress fraction in 0..1 along with the contributing source and counts.
 */
export function goalProgress(
  goal: Pick<GoalFields, 'krs' | 'state'> & { readonly projects?: readonly string[] | undefined },
  projects?: readonly GoalProjectTaskCounts[] | ReadonlyMap<string, GoalProjectTaskCounts>,
): GoalProgressSummary {
  const { doneTasks, totalTasks } = sumLinkedProjectTasks(goal.projects, projects)
  const krCount = goal.krs.length
  if (goal.state === 'achieved') {
    return { fraction: 1, source: 'achieved', krCount, doneTasks, totalTasks }
  }
  if (krCount === 0) {
    if (totalTasks > 0) {
      return {
        fraction: Math.min(1, Math.max(0, doneTasks / totalTasks)),
        source: 'projects',
        krCount: 0,
        doneTasks,
        totalTasks,
      }
    }
    return { fraction: 0, source: 'none', krCount: 0, doneTasks: 0, totalTasks: 0 }
  }
  const weightOf = (kr: GoalKeyResultEntity): number => (
    typeof kr.weight === 'number' && Number.isFinite(kr.weight) && kr.weight > 0 ? kr.weight : 1
  )
  const krWeightedSum = goal.krs.reduce((sum, kr) => sum + keyResultFraction(kr) * weightOf(kr), 0)
  const krWeightTotal = goal.krs.reduce((sum, kr) => sum + weightOf(kr), 0)
  const hasAutoKr = goal.krs.some(kr => kr.auto === true)
  if (totalTasks > 0 && !hasAutoKr) {
    const projectFraction = Math.min(1, Math.max(0, doneTasks / totalTasks))
    return {
      fraction: (krWeightedSum + projectFraction) / (krWeightTotal + 1),
      source: 'combined',
      krCount,
      doneTasks,
      totalTasks,
    }
  }
  return {
    fraction: krWeightTotal > 0 ? krWeightedSum / krWeightTotal : 0,
    source: 'krs',
    krCount,
    doneTasks,
    totalTasks,
  }
}

/**
 * Progress of a goal: achieved goals are 1, otherwise computed from key results and active linked-project tasks.
 * @param goal - goal fields.
 * @param projects - optional lookup of active task counts per linked project.
 * @returns a fraction in 0..1; 0 while there are neither key results nor linked active tasks.
 */
export function goalFraction(
  goal: Pick<GoalFields, 'krs' | 'state'> & { readonly projects?: readonly string[] | undefined },
  projects?: readonly GoalProjectTaskCounts[] | ReadonlyMap<string, GoalProjectTaskCounts>,
): number {
  return goalProgress(goal, projects).fraction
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
  return lab.relativeAgeText(t, at, now)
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
