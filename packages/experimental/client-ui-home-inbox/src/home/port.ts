/**
 * Remote namespace used by the Home page. The Host controller `home` serves it; every method resolves to a Remote
 * result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { HomeView } from './types.ts'

/** Client-side view of the `home` Remote namespace. */
export interface HomePort {
  /**
   * Read the calling member's tasks, decisions, brief, and resident status.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  getToday(signal?: AbortSignal): Promise<RemoteResult<HomeView>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Home namespace, present when the Host mounts the Home controller. */
    home: HomePort
  }
}
