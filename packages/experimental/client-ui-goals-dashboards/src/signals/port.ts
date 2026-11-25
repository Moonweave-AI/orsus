/**
 * Remote namespace used by the signal radar. The Host controller `signalsPage` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  SignalsAddSourceRequest, SignalsListRequest, SignalsRadarView, SignalsRemoveSourceRequest,
  SignalsSetSourceRequest, SignalsSourceView, SignalsDestinations, SignalsTriageRequest, SignalsTriageReceipt,
} from './types.ts'

/** Client-side view of the `signalsPage` Remote namespace. */
export interface SignalsPort {
  /**
   * Read this window's stories.
   * @param request - optional relevance floor.
   * @param signal - cancels an obsolete request.
   * @returns the radar rows, or the failure the controller reported.
   */
  listStories(request: SignalsListRequest, signal?: AbortSignal): Promise<RemoteResult<SignalsRadarView>>
  /**
   * List discovered and custom signal sources with their muted state.
   * @param signal - cancels an obsolete request.
   * @returns The source list or a failure.
   */
  listSources?(signal?: AbortSignal): Promise<RemoteResult<readonly SignalsSourceView[]>>
  /**
   * Mute or unmute a signal source for this Space.
   * @param request - Source ID and desired mute state.
   * @param signal - cancels an obsolete request.
   * @returns The stored source or a failure.
   */
  setSourceMuted?(request: SignalsSetSourceRequest, signal?: AbortSignal): Promise<RemoteResult<SignalsSourceView>>
  /**
   * Add a custom signal source.
   * @param request - Existing or future upstream source ID.
   * @param signal - cancels an obsolete request.
   * @returns The stored source or a failure.
   */
  addSource?(request: SignalsAddSourceRequest, signal?: AbortSignal): Promise<RemoteResult<SignalsSourceView>>
  /**
   * Remove a custom signal source.
   * @param request - Previously registered source ID.
   * @param signal - cancels an obsolete request.
   * @returns The removed ID or a failure.
   */
  removeSource?(request: SignalsRemoveSourceRequest, signal?: AbortSignal): Promise<RemoteResult<{ readonly id: string }>>
  /**
   * List current writable projects, owners, agents, and goal-risk recipients.
   * @param signal - cancels the request.
   * @returns authorized triage destinations.
   */
  destinations?(signal?: AbortSignal): Promise<RemoteResult<SignalsDestinations>>
  /**
   * Apply one triage action to a visible story.
   * @param request - selected story, action, and destination.
   * @param signal - cancels before admission.
   * @returns the stored task or inbox identity when applicable.
   */
  triage?(request: SignalsTriageRequest, signal?: AbortSignal): Promise<RemoteResult<SignalsTriageReceipt>>
}
