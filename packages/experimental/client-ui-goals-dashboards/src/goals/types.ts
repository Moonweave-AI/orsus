/** Read-only Goals responses; actor and binding details stay on the Host. */
import type { WorkMetricsGoals } from './metrics-types.ts'
import type {
  KeyResultId, KeyResultState, KeyResultTarget, ObjectiveConfidence, ObjectiveId, ObjectiveOwner, ObjectiveState,
} from '@moonweaveai/dsh-experimental-objectives'

/** A value sample without the identity of the person who wrote it. */
export interface GoalsHistoryPoint {
  readonly at: number
  readonly value: number
  readonly state: KeyResultState
  /** Context written with a manual measurement. */
  readonly note?: string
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
  /** Whether measurements are entered manually or read from a resolver. */
  readonly measurementSource?: 'manual' | 'resolver'
  /** Whether the signed-in member may record this manual result. */
  readonly checkIn?: boolean
  /** Whether the active member set this result and still owns its objective. */
  readonly removable?: boolean
}

/** A Space project that an objective is linked to. */
export interface GoalsProject {
  /** Project page id. */
  readonly id: string
  /** Current project title. */
  readonly title: string
}

/** An objective with its own weighted progress, independent of its children. */
export interface GoalsNode {
  readonly id: ObjectiveId
  readonly title: string
  readonly owner: ObjectiveOwner
  readonly state: ObjectiveState
  readonly confidence?: ObjectiveConfidence
  /** Original reporting period for dates shown on the objective card. */
  readonly period?: { readonly startsAt: number; readonly endsAt: number }
  /** Display name of the human owner when provided by the Space registry. */
  readonly ownerName?: string
  /** Contributors besides the owner. Absent when there are none. */
  readonly participants?: readonly GoalsParticipant[]
  /** Linked projects the viewer can read. Absent when there are none or the viewer can read none. */
  readonly projects?: readonly GoalsProject[]
  readonly progress: number
  readonly keyResults: readonly GoalsKeyResult[]
  readonly children: readonly GoalsNode[]
}

/** Names one person or resident in a request. */
export interface GoalsMemberRef {
  readonly kind: 'human' | 'agent'
  /** Principal id of a person, or resident id of an agent. */
  readonly id: string
}

/** A person or resident with their display name. */
export interface GoalsMember extends GoalsMemberRef {
  readonly name: string
}

/** A contributor of an objective. */
export interface GoalsParticipant extends GoalsMember {
  /** Set when the member left the Space or the resident was archived. */
  readonly former?: true
}

/** The complete objective tree for the configured Space. */
export interface GoalsView {
  /** Current viewer used to filter their own objectives. */
  readonly viewer?: string
  /** Whether the active member may create their own objectives. */
  readonly canCreate?: boolean
  /** Eligible active human owners offered to the current member. */
  readonly ownerChoices?: readonly { readonly id: string; readonly name: string }[]
  /** Active people and residents of the Space that a writer may add as contributors. */
  readonly participantChoices?: readonly GoalsMember[]
  /** Active projects the viewer can read that a writer may link to an objective. */
  readonly projectChoices?: readonly GoalsProject[]
  /** Counts over the whole tree, from the shared work metrics. */
  readonly summary: WorkMetricsGoals
  readonly roots: readonly GoalsNode[]
}

/** New objective fields. The Host determines the owner. */
export interface GoalsCreateRequest {
  readonly title: string
  readonly startsAt: number
  readonly endsAt: number
  readonly ownerId?: string
  readonly confidence?: ObjectiveConfidence
  readonly participants?: readonly GoalsMemberRef[]
  /** Project page ids to link. */
  readonly projectIds?: readonly string[]
}

/**
 * Add a manual result or bind the objective to the Space's shared task completion rate.
 * The omitted source keeps existing manual callers compatible.
 */
export type GoalsAddResultRequest = {
  readonly objectiveId: string
  readonly title: string
} & (
  | { readonly source?: 'manual'; readonly start: number; readonly goal: number; readonly unit?: string }
  | { readonly source: 'shared-task-rate' }
)

/** Record one manual measurement for an owned, active objective. */
export interface GoalsCheckInRequest {
  readonly resultId: string
  readonly value: number
  readonly note?: string
}

/** Identity of the durable Objective or Key Result that was stored. */
export interface GoalsMutationReceipt {
  readonly id: string
}

/** Fields to update an owned objective's title or lifecycle state. */
export interface GoalsUpdateRequest {
  readonly objectiveId: string
  readonly title?: string
  readonly state?: ObjectiveState
  readonly startsAt?: number
  readonly endsAt?: number
  readonly ownerId?: string
  readonly confidence?: ObjectiveConfidence | null
  /** Replaces the contributor list; an empty list clears it. */
  readonly participants?: readonly GoalsMemberRef[]
  /** Replaces the linked projects; an empty list clears them. */
  readonly projectIds?: readonly string[]
}

/** Identifier of an owned objective to remove. */
export interface GoalsRemoveRequest {
  readonly objectiveId: string
}

/** Move a goal out of the shared tree or return it with its original key results. */
export interface GoalsArchiveRequest {
  readonly objectiveId: string
  readonly archived: boolean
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
