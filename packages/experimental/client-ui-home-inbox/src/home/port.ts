/**
 * Remote namespace used by the Home page. The Host controller `home` serves it; every method resolves to a Remote
 * result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { HomeRadar } from './supplements.ts'
import type { HomeCaptureRequest, HomeCaptureResult, HomeView } from './types.ts'

/** Optional projection of the signal radar Remote used in Today’s summary. */
export interface HomeSignalsPort {
  /**
   * Read the current member's radar summary.
   * @param request - optional minimum story relevance.
   * @param signal - cancels the call when the page reloads or unmounts.
   * @returns readable stories, counts and truncation when available, or the remote failure.
   */
  listStories(request: { readonly minRelevance?: number }, signal?: AbortSignal): Promise<RemoteResult<HomeRadar>>
}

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
   * Save or undo dismissal for the calling member.
   * @param dismissed - whether to hide the setup checklist.
   * @param signal - cancels a pending request when the page unmounts.
   * @returns the preference the Host stored.
   */
  setChecklistDismissed?(dismissed: boolean, signal?: AbortSignal): Promise<RemoteResult<{ readonly dismissed: boolean }>>
}
