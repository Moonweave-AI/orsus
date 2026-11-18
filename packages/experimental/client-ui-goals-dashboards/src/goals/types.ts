/** Read-only Goals responses; actor and binding details stay on the Host. */
import type {
  KeyResultId, KeyResultState, KeyResultTarget, ObjectiveId, ObjectiveOwner, ObjectiveState,
} from '@moonweaveai/dsh-experimental-objectives'

/** A value sample without the identity of the person who wrote it. */
export interface GoalsHistoryPoint {
  readonly at: number
  readonly value: number
  readonly state: KeyResultState
}

/** A key result's public measurement and history. */
export interface GoalsKeyResult {
  readonly id: KeyResultId
  readonly title: string
  readonly target: KeyResultTarget
  readonly current: number
  readonly state: KeyResultState
  readonly progress: number
  readonly history: readonly GoalsHistoryPoint[]
  /** Whether the signed-in member may record this manual result. */
  readonly checkIn?: boolean
}

/** An objective with its own weighted progress, independent of its children. */
export interface GoalsNode {
  readonly id: ObjectiveId
  readonly title: string
  readonly owner: ObjectiveOwner
  readonly state: ObjectiveState
  readonly progress: number
  readonly keyResults: readonly GoalsKeyResult[]
  readonly children: readonly GoalsNode[]
}

/** The north star and complete objective tree for the configured Space. */
export interface GoalsView {
  /** Current viewer used to filter their own objectives. */
  readonly viewer?: string
  /** Whether the active member may create their own objectives. */
  readonly canCreate?: boolean
  readonly northStar?: { readonly title: string; readonly statement: string }
  readonly roots: readonly GoalsNode[]
}

/** New objective fields. The Host determines the owner. */
export interface GoalsCreateRequest {
  readonly title: string
  readonly startsAt: number
  readonly endsAt: number
}

/** A manual numerical result on an objective owned by the caller. */
export interface GoalsAddResultRequest {
  readonly objectiveId: string
  readonly title: string
  readonly start: number
  readonly goal: number
}

/** Record one manual measurement for an owned, active objective. */
export interface GoalsCheckInRequest {
  readonly resultId: string
  readonly value: number
}

/** Identity of the durable Objective or Key Result that was stored. */
export interface GoalsMutationReceipt {
  readonly id: string
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A live verified Space member is required. */
    'goals/unauthenticated': {}
    /** The member belongs to a different Space than the configured objectives. */
    'goals/forbidden': {}
    /** Inputs are outside the objective service's supported range. */
    'goals/invalid': {}
    /** The objective service reached its configured record quota. */
    'goals/limit': {}
  }
}
