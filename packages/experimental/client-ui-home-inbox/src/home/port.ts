/**
 * Remote namespace used by the Home page. The Host controller `home` serves it; every method resolves to a Remote
 * result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { HomeView } from './types.ts'

/** Optional projection of the signal radar Remote used in Today’s summary. */
export interface HomeSignalsPort {
  /** Read the authorized radar summary. Older Hosts may omit the count. */
  listStories(request: { readonly minRelevance?: number }, signal?: AbortSignal): Promise<RemoteResult<{ readonly newToday?: number }>>
}

/** Client-side view of the `home` Remote namespace. */
export interface HomePort {
  /**
   * Read the calling member's tasks, decisions, brief, and resident status.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  getToday(signal?: AbortSignal): Promise<RemoteResult<HomeView>>
}
