/** Browser view of the authenticated Goals Remote namespace. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { GoalsAddResultRequest, GoalsCheckInRequest, GoalsCreateRequest, GoalsMutationReceipt, GoalsView } from './types.ts'

/** Browser port for the configured Space's objectives. */
export interface GoalsPort {
  /**
   * Read the north star and objectives without triggering binding refreshes.
   * @param signal - cancels an obsolete request.
   * @returns the view or an authentication, authorization, or query failure.
   */
  getTree(signal?: AbortSignal): Promise<RemoteResult<GoalsView>>
  /** Create an objective for the active member. */
  createObjective?(request: GoalsCreateRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /** Add a manual numeric key result to an owned objective. */
  addKeyResult?(request: GoalsAddResultRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
  /** Store a manual measurement of an owned key result. */
  checkIn?(request: GoalsCheckInRequest, signal?: AbortSignal): Promise<RemoteResult<GoalsMutationReceipt>>
}
