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
export const TASK_CALL_STATES = ['open', 'awarded', 'expired'] as const

/** Whether a call still accepts bids, has an awardee, or expired without an award. */
export type TaskCallState = (typeof TASK_CALL_STATES)[number]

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
  readonly threadId: string
  readonly spaceId: string
  readonly projectId: string
  /** Agreement revision observed when the call opened; used as the award CAS precondition. */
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
}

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
   */
  callForProposals(actor: MemberRef, request: CallForProposalsRequest): Promise<TaskCall>
  /**
   * Record a `bid` envelope against an open call. Invalid payloads are ignored.
   * @param envelope - delivered envelope.
   * @returns after the bid is stored or skipped.
   */
  observeEnvelope(envelope: BusEnvelope): Promise<void>
  /**
   * Award the highest-scoring bid, send `award` and `handoff`, then compare-and-set the task owner.
   * Ties choose the lower load. The actor must be the stored coordinator.
   * @param actor - coordinator awarding the call.
   * @param id - open call.
   * @returns the awarded call and winning score.
   */
  award(actor: MemberRef, id: TaskCallId): Promise<AwardResult>
  /**
   * Expire due open calls. Calls with bids are awarded; calls with none record a capability gap.
   * @returns calls that changed state.
   */
  sweep(): Promise<readonly TaskCall[]>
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
