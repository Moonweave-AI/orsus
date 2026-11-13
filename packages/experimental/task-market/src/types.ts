/**
 * Task-market records: calls for proposals, bids, and awards over project-graph tasks.
 * @module @moonweaveai/dsh-experimental-task-market/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { MemberRef, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ProjectGraphAccess } from '@moonweaveai/dsh-project-graph'
import type { BusEnvelope } from '@moonweaveai/dsh-experimental-agent-bus'

export type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
export type { CircleId } from '@moonweaveai/dsh-experimental-org'
export type { ProjectGraphAccess } from '@moonweaveai/dsh-project-graph'
export type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'

/** Storage identity of one task call. */
export type TaskCallId = Branded<'TaskCallId'>

/**
 * Brand a stored task-call id.
 * @param value - id minted by the market or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function TaskCallId(value: string): TaskCallId {
  return brandString<TaskCallId>(value)
}

/** Every stored call state. The union is closed; switch on it and end with `assertNever`. */
export const TASK_CALL_STATES = ['open', 'awarded', 'expired', 'failed'] as const

/** Whether a call accepts bids, has an awardee, expired without an award, or failed with a recorded reason. */
export type TaskCallState = (typeof TASK_CALL_STATES)[number]

/** Every reason a call ends in state `failed`. */
export const TASK_CALL_FAILURE_CODES = [
  'revision-conflict', 'not-coordinator', 'task-write-failed', 'cfp-send-failed', 'unexpected',
] as const

/** Why a call failed. Switch on `code`; `detail` is text for the coordinator. */
export interface TaskCallFailure {
  readonly code: (typeof TASK_CALL_FAILURE_CODES)[number]
  readonly detail: string
}

/** One recorded bid on an open call. */
export interface TaskBid {
  readonly resident: ResidentId
  readonly estimateMicros: number
  /** Current load in `[0, 1]`. */
  readonly load: number
  /** Historical acceptance rate in `[0, 1]`. */
  readonly acceptanceRate: number
  readonly skills: readonly string[]
  readonly history: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** One call for proposals stored in domain `task_call`. */
export interface TaskCall {
  readonly id: TaskCallId
  readonly taskRef: string
  readonly circleId: CircleId
  readonly skills: readonly string[]
  /** Epoch milliseconds after which the call expires. */
  readonly deadline: number
  readonly criteria: string
  readonly state: TaskCallState
  readonly bids: readonly TaskBid[]
  readonly awardee?: ResidentId | undefined
  /** True when the call expired with no bids. Consumed by workforce (P4). */
  readonly capabilityGap?: true | undefined
  /** Present exactly when `state` is `failed`. The task is free for a new call. */
  readonly failure?: TaskCallFailure | undefined
  readonly threadId: string
  readonly spaceId: string
  readonly projectId: string
  /**
   * Agreement revision observed when the call opened, then the revision the award wrote.
   * Award reads a fresh revision for its compare-and-set.
   */
  readonly taskRevision: number
  readonly coordinator: MemberRef
  /** Graph actor who posted the call; award reuses this identity for the owner write. */
  readonly actorId: string
}

/** Fields a coordinator supplies to post a call. */
export interface CallForProposalsRequest {
  readonly taskRef: string
  readonly circleId: CircleId
  readonly skills: readonly string[]
  /** Instant at or after which the call expires. */
  readonly deadline: Date
  readonly criteria: string
  readonly access: ProjectGraphAccess
  readonly budgetRef: string
  /** Existing thread. Omit to open a thread with the circle. */
  readonly threadId?: string | undefined
}

/** Result of awarding a call. */
export interface AwardResult {
  readonly call: TaskCall
  readonly score?: number | undefined
  /** Set when the owner was claimed but the `award` or `handoff` envelope was not delivered; text for the coordinator. */
  readonly notificationFailure?: string | undefined
}

/** One due call handled by {@link TaskMarketService.sweep}. */
export type SweepOutcome =
  | { readonly kind: 'awarded'; readonly call: TaskCall; readonly score?: number | undefined; readonly notificationFailure?: string | undefined }
  | { readonly kind: 'expired'; readonly call: TaskCall }
  | {
    readonly kind: 'failed'
    readonly id: TaskCallId
    readonly taskRef: string
    readonly reason: TaskCallFailure
    /** The stored failed call, or absent when writing the failure record also failed. */
    readonly call?: TaskCall | undefined
  }

/** Every reason an envelope did not become a bid. */
export type BidIgnoredReason =
  | 'closed' | 'not-a-bid' | 'malformed-json' | 'invalid-bid' | 'missing-task-ref' | 'no-open-call'
  | 'wrong-thread' | 'not-in-circle' | 'late' | 'no-skill-match'

/** What {@link TaskMarketService.observeEnvelope} did with an envelope. */
export type BidOutcome =
  | { readonly recorded: true; readonly callId: TaskCallId }
  | { readonly recorded: false; readonly reason: BidIgnoredReason; readonly detail: string }

/**
 * Task market: coordinators post calls, the bus records bids, and award claims the
 * single task owner through project-graph compare-and-set.
 */
export interface TaskMarketService {
  /**
   * Post a `cfp` envelope to the circle. The caller must currently fill that circle's coordinator role.
   * @param actor - coordinator posting the call.
   * @param request - task, circle, skills, deadline, and graph access.
   * @returns the stored open call.
   * @throws TaskMarketCallFailed when CFP delivery fails. Inspect `recorded`; false means failure storage is unconfirmed.
   */
  callForProposals(actor: MemberRef, request: CallForProposalsRequest): Promise<TaskCall>
  /**
   * Record a `bid` envelope against an open call. An envelope that cannot be a bid is ignored with a reason.
   * A bid must cite the task, arrive on the call's thread from a current circle member before the deadline, and match a skill.
   * @param envelope - delivered envelope.
   * @returns whether the bid was stored, or why it was ignored.
   */
  observeEnvelope(envelope: BusEnvelope): Promise<BidOutcome>
  /**
   * Award the highest-scoring bid: compare-and-set the task owner against a freshly read revision, then send
   * `award` and `handoff`. A conflict is retried once with a newer revision; a second conflict marks the call `failed`.
   * Ties choose the lower load. The actor must be both the stored coordinator and the circle's current coordinator.
   * @param actor - coordinator awarding the call.
   * @param id - open call.
   * @returns the awarded call and winning score, with notificationFailure when ownership committed but delivery is unconfirmed.
   * @throws TaskMarketCallFailed when owner assignment or award storage fails. Inspect `recorded` and the failure detail before retrying.
   */
  award(actor: MemberRef, id: TaskCallId): Promise<AwardResult>
  /**
   * Resolve due open calls. Calls with bids are awarded; calls with none expire with a capability gap; a call
   * that cannot be awarded is stored as `failed`. One call's failure never stops the others.
   * A host scheduler must call this; the market has no timer.
   * @returns one outcome per due call, in call-id order.
   */
  sweep(): Promise<readonly SweepOutcome[]>
  /**
   * Read one call.
   * @param id - stored call id.
   * @returns the call, or `undefined` when none has that id.
   */
  call(id: TaskCallId): TaskCall | undefined
  /**
   * List stored calls, newest first by deadline.
   * @returns every stored call.
   */
  calls(): readonly TaskCall[]
  /**
   * Calls that expired with no bids.
   * @returns capability-gap records for workforce (P4).
   */
  capabilityGaps(): readonly TaskCall[]
}
