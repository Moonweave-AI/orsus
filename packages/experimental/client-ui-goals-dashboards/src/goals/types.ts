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
  readonly northStar?: { readonly title: string; readonly statement: string }
  readonly roots: readonly GoalsNode[]
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A live verified Space member is required. */
    'goals/unauthenticated': {}
    /** The member belongs to a different Space than the configured objectives. */
    'goals/forbidden': {}
  }
}
