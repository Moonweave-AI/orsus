/**
 * Remote namespace used by the app center. The Host controller `appCenterPage` serves it. Every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { AppCenterReplace, AppCenterView } from './types.ts'

/** Client-side view of the `appCenterPage` Remote namespace. */
export interface AppCenterPort {
  /**
   * Read the owner document.
   * @param signal - cancels an obsolete request.
   * @returns the lists and read-only gaps, or the failure the controller reported.
   */
  read(signal?: AbortSignal): Promise<RemoteResult<AppCenterView>>
  /**
   * Replace both lists.
   * @param request - the revision fence and the two lists.
   * @param signal - cancels the call.
   * @returns the document stored after the write, or the failure the controller reported.
   */
  replace(request: AppCenterReplace, signal?: AbortSignal): Promise<RemoteResult<AppCenterView>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** App center namespace, present when the Host mounts the app center controller. */
    appCenterPage: AppCenterPort
  }
}
