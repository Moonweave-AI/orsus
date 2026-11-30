/**
 * What Home needs to decide an item it lists. The workspace `inbox` kind is the single source of Inbox items and
 * decisions; this port adapts its actions to Home's request and report.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { InboxDecisionReport, InboxDecisionRequest } from './types.ts'

/** The decision call Home makes. */
export interface InboxPort {
  /**
   * Decide items.
   * @param request - ids and decision.
   * @param signal - cancels the call when the page unmounts.
   * @returns which ids were settled and which the workspace refused.
   */
  decide(request: InboxDecisionRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
}
