/** Pure view model of the Goals page: progress, health, and time left of a `goal` entity. */
import type { I18nText } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { GoalFields, GoalHealth, GoalKeyResultEntity } from './entity.ts'
import { en, type GoalsKey, type NS } from './locales.ts'

/** Translator supplied by the Goals registration. */
export type GoalsTranslate = TranslateNS<typeof NS>

/** Health shown on a goal card; `done` follows the goal state and is never stored. */
export type GoalCardHealth = GoalHealth | 'done'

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
 * Health of a goal card.
 * @param goal - goal fields.
 * @returns `done` for an achieved goal, the owner's assessment when present, otherwise `on`.
 */
export function goalHealth(goal: Pick<GoalFields, 'state' | 'confidence'>): GoalCardHealth {
  return goal.state === 'achieved' ? 'done' : goal.confidence ?? 'on'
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
 * Whether a goal appears in the active list.
 * @param goal - goal fields.
 * @returns true unless the goal is archived or trashed.
 */
export function isLive(goal: Pick<GoalFields, 'archived' | 'trashedAt'>): boolean {
  return goal.archived !== true && goal.trashedAt === undefined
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
