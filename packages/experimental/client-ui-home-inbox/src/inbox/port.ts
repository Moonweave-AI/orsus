/**
 * Remote namespace used by the Inbox page. The Host controller `inbox` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { InboxDecisionReport, InboxDecisionRequest, InboxView } from './types.ts'

/** Client-side view of the `inbox` Remote namespace. */
export interface InboxPort {
  /**
   * Read the calling member's scanned inbox.
   * @param signal - cancels the call when the page unmounts or reloads.
   * @returns the view, or the failure the controller reported.
   */
  list(signal?: AbortSignal): Promise<RemoteResult<InboxView>>
  /**
   * Settle items through `ctx.humanInbox.decide`. Each settled id is audited by that service.
   * @param request - ids, decision, and optional note.
   * @param signal - cancels the call when the page unmounts.
   * @returns which ids were settled and which the service refused.
   */
  decide(request: InboxDecisionRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Inbox namespace, present when the Host mounts the Inbox controller. */
    inbox: InboxPort
  }
}
