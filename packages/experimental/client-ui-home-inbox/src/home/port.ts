/**
 * Remote namespace used by the Home page. The Host controller `home` serves it; every method resolves to a Remote
 * result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  HomeCaptureRequest, HomeCaptureResult, HomeDuplicateRequest, HomeDuplicateResult, HomeSectionsRequest, HomeTaskUpdateRequest,
  HomeTaskUpdateResult, HomeUndoCaptureRequest, HomeUndoCaptureResult, HomeView, HomeVisitResult,
} from './types.ts'

/** Client-side view of the `home` Remote namespace. */
export interface HomePort {
  /**
   * Read the calling member's tasks, decisions, brief, and resident status.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  getToday(signal?: AbortSignal): Promise<RemoteResult<HomeView>>
  /**
   * File a task in the authenticated member's Space.
   * @param request - title, request ID and title to use for the Inbox project on first capture.
   * @param signal - cancels a pending authorization or publication.
   * @returns stored task/project IDs or a refusal.
   */
  capture?(request: HomeCaptureRequest, signal?: AbortSignal): Promise<RemoteResult<HomeCaptureResult>>
  /**
   * Move a just-captured task to the trash while it is unchanged.
   * @param request - task id and the revision the capture returned.
   * @param signal - cancels a pending authorization or write.
   * @returns whether the task was trashed or had changed since capture.
   */
  undoCapture?(request: HomeUndoCaptureRequest, signal?: AbortSignal): Promise<RemoteResult<HomeUndoCaptureResult>>
  /**
   * Save or undo dismissal for the calling member.
   * @param dismissed - whether to hide the setup checklist.
   * @param signal - cancels a pending request when the page unmounts.
   * @returns the preference the Host stored.
   */
  setChecklistDismissed?(dismissed: boolean, signal?: AbortSignal): Promise<RemoteResult<{ readonly dismissed: boolean }>>
  /**
   * Change one task from a row menu: due date, owner, a manual step, trash, or restore.
   * @param request - task id and the change.
   * @param signal - cancels a pending authorization or write.
   * @returns whether the Space stored the change or the task had changed first.
   */
  updateTask?(request: HomeTaskUpdateRequest, signal?: AbortSignal): Promise<RemoteResult<HomeTaskUpdateResult>>
  /**
   * Find an open task with the same title before capture.
   * @param request - the title about to be captured.
   * @param signal - cancels the search.
   * @returns the first readable match, or none.
   */
  findDuplicate?(request: HomeDuplicateRequest, signal?: AbortSignal): Promise<RemoteResult<HomeDuplicateResult>>
  /**
   * Store the member's section order and hidden sections.
   * @param request - ids in display order and the hidden ids.
   * @param signal - cancels the write.
   * @returns the layout the Host stored.
   */
  setSections?(request: HomeSectionsRequest, signal?: AbortSignal): Promise<RemoteResult<HomeSectionsRequest>>
  /**
   * Record that the member is leaving Home, which starts the next "While you were away" summary.
   * @param signal - cancels the write.
   * @returns the stored visit time.
   */
  markVisit?(signal?: AbortSignal): Promise<RemoteResult<HomeVisitResult>>
}
