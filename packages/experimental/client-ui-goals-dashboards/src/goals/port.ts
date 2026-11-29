/** Browser view of the authenticated Goals Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  GoalsAddResultRequest, GoalsArchiveRequest, GoalsCheckInRequest, GoalsCheckInTarget, GoalsCreateRequest, GoalsMoveResultRequest,
  GoalsMutationReceipt, GoalsPostCheckInRequest, GoalsRemoveRequest, GoalsUpdateRequest, GoalsView,
} from './types.ts'

/** Browser port for the configured Space's objectives. */
export interface GoalsPort {
  /**
   * Read objectives without triggering binding refreshes.
   * @param signal - cancels an obsolete request.
   * @returns the view or an authentication, authorization, or query failure.
   */
  getTree(signal?: AbortSignal): Promise<RemoteResult<GoalsView>>
  /**
   * Create an objective for the active member.
   * @param request - Title and measurement period.
   * @param signal - cancels an obsolete request.
   * @returns The new objective ID or a failure.
   */
  createObjective?(request: GoalsCreateRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Update an owned objective's title or state.
   * @param request - Objective ID and fields to replace.
   * @param signal - cancels an obsolete request.
   * @returns The updated objective ID or a failure.
   */
  readonly updateObjective?: (request: GoalsUpdateRequest, signal?: AbortSignal) => Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Remove an owned objective.
   * @param request - Objective ID to remove.
   * @param signal - cancels an obsolete request.
   * @returns The removed objective ID or a failure.
   */
  removeObjective?(request: GoalsRemoveRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Archive or restore an owned objective while retaining its measurements.
   * @param request - objective identifier and destination state.
   * @param signal - cancels before admission.
   * @returns the retained objective ID or a failure.
   */
  setArchived?(request: GoalsArchiveRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Add a key result to an owned objective.
   * @param request - Parent objective and measurement source.
   * @param signal - cancels an obsolete request.
   * @returns The new key result ID or a failure.
   */
  addKeyResult?(request: GoalsAddResultRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Remove a key result that the caller set on their own objective.
   * @param request - the result to remove.
   * @param signal - cancels before admission.
   * @returns the removed key result identifier or a failure.
   */
  removeKeyResult?(request: { readonly resultId: string }, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Move a key result one place within an objective the caller owns.
   * @param request - the result and the direction.
   * @param signal - cancels before admission.
   * @returns the moved key result identifier or a failure.
   */
  moveKeyResult?(request: GoalsMoveResultRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Store a manual measurement of an owned key result.
   * @param request - Key result ID and measured value.
   * @param signal - cancels an obsolete request.
   * @returns The updated key result ID or a failure.
   */
  checkIn?(request: GoalsCheckInRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Post a goal-level check-in as the active member and apply its confidence to the objective.
   * @param request - objective, text, and the confidence assessed.
   * @param signal - cancels an obsolete request.
   * @returns the new check-in ID or a failure.
   */
  postCheckIn?(request: GoalsPostCheckInRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Publish an agent's draft check-in and apply its confidence.
   * @param request - the draft to publish.
   * @param signal - cancels an obsolete request.
   * @returns the published check-in ID or a failure.
   */
  publishCheckIn?(request: GoalsCheckInTarget, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /**
   * Delete a check-in or discard a draft. Confidence stays as the last published check-in left it.
   * @param request - the check-in to remove.
   * @param signal - cancels an obsolete request.
   * @returns the removed check-in ID or a failure.
   */
  removeCheckIn?(request: GoalsCheckInTarget, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
}
