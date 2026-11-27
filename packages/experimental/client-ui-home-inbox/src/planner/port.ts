/**
 * Remote namespace used by the Planner page. The Host controller `planner` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  PlannerBlock, PlannerBlockId, PlannerCreateBlockRequest, PlannerDeleteBlockRequest, PlannerPlaceRequest, PlannerPlacement,
  PlannerTaskSummary, PlannerUpdateBlockRequest, PlannerView,
} from './types.ts'

/** Client-side view of the `planner` Remote namespace. */
export interface PlannerPort {
  /**
   * Read the calling member's tasks and resident capacity.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  getView(signal?: AbortSignal): Promise<RemoteResult<PlannerView>>
  /**
   * Read one readable task for the side peek. Absent where only the member's own calendar is read.
   * @param pageId - task page id.
   * @param signal - cancels the call when the preview closes.
   * @returns the task, or the failure the controller reported.
   */
  getTask?(pageId: string, signal?: AbortSignal): Promise<RemoteResult<PlannerTaskSummary>>
  /**
   * Write a time block as the task's start and end date properties.
   * @param request - the task, the block, and the texts the page displayed.
   * @param signal - cancels the call when the page unmounts.
   * @returns the instants that were written, or the failure the controller reported.
   */
  place(request: PlannerPlaceRequest, signal?: AbortSignal): Promise<RemoteResult<PlannerPlacement>>
  /**
   * List the calling member's planner time blocks.
   * @param signal - cancels the call when the page unmounts.
   * @returns ordered list of time blocks.
   */
  listBlocks?(signal?: AbortSignal): Promise<RemoteResult<readonly PlannerBlock[]>>
  /**
   * Create a new time block on the member's planner grid.
   * @param request - block fields and instants.
   * @param signal - cancels the call when the page unmounts.
   * @returns the created time block.
   */
  readonly createBlock?: (request: PlannerCreateBlockRequest, signal?: AbortSignal) => Promise<RemoteResult<PlannerBlock>>
  /**
   * Update an existing time block (move, resize, rename, or accept a proposal).
   * @param request - block identifier and fields to update.
   * @param signal - cancels the call when the page unmounts.
   * @returns the updated time block.
   */
  readonly updateBlock?: (request: PlannerUpdateBlockRequest, signal?: AbortSignal) => Promise<RemoteResult<PlannerBlock>>
  /**
   * Delete a time block from the member's planner grid.
   * @param request - block identifier to delete.
   * @param signal - cancels the call when the page unmounts.
   * @returns removed block identifier.
   */
  readonly deleteBlock?: (
    request: PlannerDeleteBlockRequest, signal?: AbortSignal,
  ) => Promise<RemoteResult<{ readonly id: PlannerBlockId }>>
}
