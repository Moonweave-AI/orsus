/**
 * Remote namespace used by the Inbox page. The Host controller `inbox` serves it; every method resolves to a
 * Remote result instead of throwing.
 */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type {
  InboxActRequest, InboxAnswerRequest, InboxDecisionReport, InboxDecisionRequest, InboxLaterRequest, InboxReadRequest,
  InboxReopenRequest, InboxReplyRequest, InboxSearchRequest, InboxSearchResult, InboxSnoozeRequest, InboxView,
} from './types.ts'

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
  /**
   * Search every stored item, including those the list left out when the scan limit cut it.
   * @param request - the text to find.
   * @param signal - cancels the call when the query changes.
   * @returns matching items, newest first.
   */
  search?(request: InboxSearchRequest, signal?: AbortSignal): Promise<RemoteResult<InboxSearchResult>>
  /** Move items into or out of the viewer's own Later queue. */
  setLater?(request: InboxLaterRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
  /** Defer open items until the indicated timestamp. */
  snooze?(request: InboxSnoozeRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
  /** Reopen one personal acknowledgement. */
  reopen?(request: InboxReopenRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
  /** Store a reply to the item's human sender. */
  reply?(request: InboxReplyRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
  /** Deliver an answer to the Session that asked an open question. */
  answer?(request: InboxAnswerRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
  /** Run one listed action of an alert, such as Retry. */
  act?(request: InboxActRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
  /** Set or clear the viewer's read flag. */
  setRead?(request: InboxReadRequest, signal?: AbortSignal): Promise<RemoteResult<InboxDecisionReport>>
  /** Mark every unread item of the viewer as read. */
  markAllRead?(signal?: AbortSignal): Promise<RemoteResult<{ readonly marked: number }>>
}
