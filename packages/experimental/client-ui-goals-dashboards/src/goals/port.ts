/** Browser view of the authenticated Goals Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  GoalsAddResultRequest, GoalsArchiveRequest, GoalsCheckInRequest, GoalsCreateRequest, GoalsMutationReceipt,
  GoalsNorthStarRequest, GoalsNorthStarView, GoalsRemoveRequest, GoalsUpdateRequest, GoalsView,
} from './types.ts'

/** Browser port for the configured Space's objectives. */
export interface GoalsPort {
  /**
   * Read the north star and objectives without triggering binding refreshes.
   * @param signal - cancels an obsolete request.
   * @returns the view or an authentication, authorization, or query failure.
   */
  getTree(signal?: AbortSignal): Promise<RemoteResult<GoalsView>>
  /**
   * Set or update the Space's north star statement.
   * @param request - Title and statement.
   * @param signal - cancels an obsolete request.
   * @returns The stored statement or a failure.
   */
  setNorthStar?(request: GoalsNorthStarRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsNorthStarView>>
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
  updateObjective?(request: GoalsUpdateRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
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
   * Add a manual numeric key result to an owned objective.
   * @param request - Parent objective and numerical target.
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
   * Store a manual measurement of an owned key result.
   * @param request - Key result ID and measured value.
   * @param signal - cancels an obsolete request.
   * @returns The updated key result ID or a failure.
   */
  checkIn?(request: GoalsCheckInRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
}
