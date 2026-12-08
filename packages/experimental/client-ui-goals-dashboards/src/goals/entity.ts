/**
 * Browser-safe vocabulary of the `goal` workspace kind: the entity the Host serves and the action inputs that the Goals
 * page sends. The file has no value imports, so the Host and the browser bundle share it.
 * @module @moonweaveai/orsus-experimental-client-ui-goals-dashboards/goals/entity
 */

/** Name of the goal entity kind on the workspace domain. */
export const GOAL_KIND = 'goal'

/** Health a member or agent assesses; `done` is derived from the goal state and never stored. */
export type GoalHealth = 'on' | 'risk' | 'off'

/** One key result of a goal as the Goals page shows it. */
export type GoalKeyResultEntity = {
  readonly id: string
  readonly name: string
  /** Unit text shown after the numbers; empty when the result has none. */
  readonly unit: string
  readonly start: number
  readonly current: number
  readonly target: number
  /** Relative contribution weight when rolling up goal progress (defaults to 1). */
  readonly weight?: number
  /** Present when a resolver, not a person, writes the value. Such a result is read-only. */
  readonly auto?: true
  /** Epoch milliseconds of the newest value change or definition edit. */
  readonly updatedAt: number
  /** Person id of who made that change; absent when a binding refresh wrote it. */
  readonly updatedBy?: string
}

/** One check-in of a goal. */
export type GoalCheckInEntity = {
  readonly id: string
  /** Present while the check-in is a draft that awaits a member. */
  readonly draft?: true
  /** Person id of the author. */
  readonly who: string
  readonly health: GoalHealth
  readonly text: string
  /** Epoch milliseconds of writing. */
  readonly at: number
}

/** Lifecycle state of a goal. */
export type GoalState = 'draft' | 'active' | 'achieved' | 'dropped'

/** The `goal` entity: an objective with its key results and check-ins, resolved for one viewer. */
export type GoalFields = {
  readonly title: string
  readonly desc?: string
  /** Person id of the owner; null when unassigned or owned by a circle. */
  readonly owner: string | null
  /** Circle id when a circle owns the goal. */
  readonly ownerCircle?: string
  /** Person ids of the participants, without the owner. */
  readonly people: string[]
  /** Epoch milliseconds the goal period starts. */
  readonly startsAt: number
  /** Epoch milliseconds the goal period ends. A date-only deadline is the end of its UTC day. */
  readonly endsAt: number
  readonly state: GoalState
  /** Owner assessment; absent when none was given. */
  readonly confidence?: GoalHealth
  readonly archived?: true
  /** Epoch milliseconds the goal moved to the trash; absent when it is not trashed. */
  readonly trashedAt?: number
  /** Person id of the creator. */
  readonly by?: string
  /** Space project ids this goal reports on. */
  readonly projects: string[]
  readonly krs: GoalKeyResultEntity[]
  /** Newest first. */
  readonly checkins: GoalCheckInEntity[]
}

/** Longest goal title, in characters, that the action layer accepts. */
export const GOAL_TITLE_MAX = 120

/** Input of `createGoal`. */
export interface CreateGoalInput {
  readonly title: string
  readonly desc?: string
  /** Person id, or null for no owner; defaults to the acting person. */
  readonly owner?: string | null
  /** ISO date `YYYY-MM-DD`; the goal ends at the end of that UTC day. */
  readonly end?: string
  readonly people?: readonly string[]
  readonly projects?: readonly string[]
}

/** Fields `updateGoal` may change. */
export interface UpdateGoalPatch {
  readonly title?: string
  /** Empty text clears the description. */
  readonly desc?: string
  /** Person id, or null to clear the owner. */
  readonly owner?: string | null
  readonly end?: string
  readonly people?: readonly string[]
  readonly confidence?: GoalHealth
  /** `true` marks the goal achieved, `false` makes it active again. */
  readonly done?: boolean
}

/** Input of `updateGoal`. */
export interface UpdateGoalInput {
  readonly id: string
  readonly patch: UpdateGoalPatch
}

/** Input of `archiveGoal`; `archived: false` restores. */
export interface ArchiveGoalInput {
  readonly id: string
  readonly archived?: boolean
}

/** Input of `deleteGoal`, `restoreGoal`, and `purgeGoal`. */
export interface GoalIdInput {
  readonly id: string
}

/** Input of `linkProject`. */
export interface LinkProjectInput {
  readonly goal: string
  readonly project: string
  readonly unlink?: boolean
}

/** Input of `createKeyResult`. */
export interface CreateKeyResultInput {
  readonly goal: string
  readonly name: string
  readonly start: number
  readonly target: number
  readonly unit?: string
  /** First value; defaults to `start`. */
  readonly current?: number
}

/** Fields `updateKeyResult` may change. */
export interface UpdateKeyResultPatch {
  readonly name?: string
  readonly current?: number
  readonly target?: number
}

/** Input of `updateKeyResult`. */
export interface UpdateKeyResultInput {
  readonly goal: string
  readonly kr: string
  readonly patch: UpdateKeyResultPatch
}

/** Input of `deleteKeyResult`. */
export interface DeleteKeyResultInput {
  readonly goal: string
  readonly kr: string
}

/** Input of `moveKeyResult`; `by` is -1 to move up and 1 to move down. */
export interface MoveKeyResultInput {
  readonly goal: string
  readonly kr: string
  readonly by: -1 | 1
}

/** Input of `checkIn`. */
export interface CheckInInput {
  readonly goal: string
  readonly health: GoalHealth
  readonly text: string
  /** Store it as a draft that changes no confidence until a member publishes it. */
  readonly draft?: boolean
}

/** Input of `publishCheckIn` and `deleteCheckIn`. */
export interface CheckInTargetInput {
  readonly goal: string
  readonly checkin: string
}

/** Input of `discardCheckIn`; accepts `checkin` or `id`. */
export interface DiscardCheckInInput {
  readonly goal: string
  readonly checkin?: string
  readonly id?: string
}

/** Names of the goal actions registered on the workspace domain. */
export const GOAL_ACTIONS = [
  'createGoal', 'updateGoal', 'archiveGoal', 'deleteGoal', 'restoreGoal', 'purgeGoal', 'linkProject', 'createKeyResult',
  'updateKeyResult', 'deleteKeyResult', 'moveKeyResult', 'checkIn', 'publishCheckIn', 'discardCheckIn', 'deleteCheckIn',
] as const
