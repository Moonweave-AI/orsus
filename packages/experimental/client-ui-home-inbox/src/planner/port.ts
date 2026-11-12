/**
 * Remote namespace used by the Planner page. The Host controller `planner` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { PlannerPlaceRequest, PlannerPlacement, PlannerView } from './types.ts'

/** Client-side view of the `planner` Remote namespace. */
export interface PlannerPort {
  /**
   * Read the calling member's tasks and resident capacity.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  getView(signal?: AbortSignal): Promise<RemoteResult<PlannerView>>
  /**
   * Write a time block as the task's start and end date properties.
   * @param request - the task, the block, and the texts the page displayed.
   * @param signal - cancels the call when the page unmounts.
   * @returns the instants that were written, or the failure the controller reported.
   */
  place(request: PlannerPlaceRequest, signal?: AbortSignal): Promise<RemoteResult<PlannerPlacement>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Planner namespace, present when the Host mounts the Planner controller. */
    planner: PlannerPort
  }
}
