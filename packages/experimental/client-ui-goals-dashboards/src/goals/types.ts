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

/** Last change of a key result, as the Goals page shows it. */
export interface GoalsKeyResultChange {
  /** Epoch milliseconds of the change. */
  readonly at: number
  /** `binding` when the shared data wrote it, otherwise the member. */
  readonly by: 'binding' | GoalsMember
}

/** A goal-level check-in with its author resolved to a display name. */
export interface GoalsCheckIn {
  readonly id: string
  readonly author: GoalsParticipant
  readonly text: string
  /** Confidence the author assessed when writing. */
  readonly confidence: ObjectiveConfidence
  /** Epoch milliseconds of writing. */
  readonly at: number
  /** Present while an agent's check-in awaits publication by a member. */
  readonly draft?: true
  /** Whether the signed-in member may delete this check-in, or discard it when it is a draft. */
  readonly removable?: boolean
  /** Whether the signed-in member may publish this draft. */
  readonly publishable?: boolean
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
  /** Share of this result in the objective's weighted progress. */
  readonly weight: number
  /** Who changed this result last and when; the name is the Space display name when known. */
  readonly updatedBy: GoalsKeyResultChange
  /** Whether the signed-in member may record this manual result. */
  readonly checkIn?: boolean
  /** Whether the active member set this result and still owns its objective. */
  readonly removable?: boolean
  /** Whether the signed-in member owns the objective and may move this result among its key results. */
  readonly movable?: boolean
}

/** Move one key result a place within its objective. */
export interface GoalsMoveResultRequest {
  readonly resultId: string
  readonly direction: 'up' | 'down'
}

/** Progress of a linked project over its current business tasks. */
export interface GoalsProjectSummary {
  /** Completed tasks. */
  readonly done: number
  /** Tasks that are not cancelled. */
  readonly total: number
  /** Whether the project is still running. */
  readonly status: 'active' | 'archived'
  /** Display name of the project lead, when the lead is a known active person. */
  readonly leadName?: string
}

/** A Space project that an objective is linked to. */
export interface GoalsProject {
  /** Project page id. */
  readonly id: string
  /** Current project title. */
  readonly title: string
  /** Task progress and lead. Absent in the choice list and when the viewer cannot read the project's workstream. */
  readonly summary?: GoalsProjectSummary
}

/** An objective with its own weighted progress, independent of its children. */
export interface GoalsNode {
  readonly id: ObjectiveId
  readonly title: string
  /** Free-text explanation of the aim. Absent when none was written. */
  readonly description?: string
  readonly owner: ObjectiveOwner
  readonly state: ObjectiveState
  readonly confidence?: ObjectiveConfidence
  /** Whether the objective is hidden from the shared tree. Only the owner's own archived goals are listed. */
  readonly archived?: true
  /** Check-ins, newest first. Drafts appear only to the owner and the participants, who may publish them. */
  readonly checkIns: readonly GoalsCheckIn[]
  /** Whether the signed-in member may post a check-in: the owner or a participant. */
  readonly canCheckIn?: boolean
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
  /** The viewer's own archived objectives, flat, each with its key results and check-ins. Empty for a reader. */
  readonly archived: readonly GoalsNode[]
}

/** New objective fields. The Host determines the owner. */
export interface GoalsCreateRequest {
  readonly title: string
  readonly description?: string
  /** First key result, created with the objective in one request. A failure leaves no objective behind. */
  readonly keyResult?: GoalsFirstKeyResult
  readonly startsAt: number
  readonly endsAt: number
  readonly ownerId?: string
  readonly confidence?: ObjectiveConfidence
  readonly participants?: readonly GoalsMemberRef[]
  /** Project page ids to link. */
  readonly projectIds?: readonly string[]
}

/**
 * The key result of a create request, or of an add-result request without its objective id.
 * A manual result needs `start` and `goal`; `shared-task-rate` binds it to the Space's shared task completion rate.
 * The omitted source keeps existing manual callers compatible.
 */
export type GoalsFirstKeyResult = {
  readonly title: string
} & (
  | { readonly source?: 'manual'; readonly start: number; readonly goal: number; readonly unit?: string }
  | { readonly source: 'shared-task-rate' }
)

/** Add a key result to an existing objective. */
export type GoalsAddResultRequest = { readonly objectiveId: string } & GoalsFirstKeyResult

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
  /** Replaces the description; null or blank text clears it. */
  readonly description?: string | null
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

/** Post a check-in on an objective the member owns or contributes to. The Host sets the author. */
export interface GoalsPostCheckInRequest {
  readonly objectiveId: string
  readonly text: string
  readonly confidence: ObjectiveConfidence
}

/** Names one check-in to publish, discard, or delete. */
export interface GoalsCheckInTarget {
  readonly checkInId: string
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
