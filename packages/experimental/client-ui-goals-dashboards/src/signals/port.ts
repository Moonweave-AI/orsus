/**
 * Remote namespace used by the signal radar. The Host controller `signalsPage` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { SignalsListRequest, SignalsRadarView } from './types.ts'

/** Client-side view of the `signalsPage` Remote namespace. */
export interface SignalsPort {
  /**
   * Read this window's stories.
   * @param request - optional relevance floor.
   * @param signal - cancels an obsolete request.
   * @returns the radar rows, or the failure the controller reported.
   */
  listStories(request: SignalsListRequest, signal?: AbortSignal): Promise<RemoteResult<SignalsRadarView>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Signal radar namespace, present when the Host mounts the signals controller. */
    signalsPage: SignalsPort
  }
}
