/** Session status for approvals stored in the Inbox: a Session with an open one counts as waiting for the user. */
import { isRuntimePermissionItem } from '@moonweaveai/orsus-client-ui-approval/client'
import type { InboxEntity } from '../kinds.ts'

/** Pending-interaction kind of a stored approval. Live approvals use `approval`, which also takes over the composer. */
export const STORED_APPROVAL_KIND = 'stored-approval'

/** The status value published for one Session. */
export interface StoredApprovalInteraction {
  /** Unique per Session; it stays the same while any stored approval of the Session is open. */
  readonly key: string
  /** Always {@link STORED_APPROVAL_KIND}. */
  readonly kind: typeof STORED_APPROVAL_KIND
  /** Session that shows the approval cards. */
  readonly sessionId: string
}

/** Publish one status value; the returned function withdraws it. */
export type StoredApprovalPublisher = (interaction: StoredApprovalInteraction, delegate: () => Promise<void>) => () => void

/**
 * Find the Session whose page shows the card of a stored permission request.
 * @param item - Inbox entity.
 * @returns the Session id, or `undefined` when the item is settled, is no permission request, names no Session,
 * or shows its card in Messages.
 */
export function storedApprovalSession(item: InboxEntity): string | undefined {
  if (item.status !== 'open' || !isRuntimePermissionItem(item)) return undefined
  // Messages-channel approvals render inside their own Messages window (`ChannelApprovalBar`).
  return item.channelId === undefined ? item.toolCall?.sessionId : undefined
}

/**
 * Keep the published status values equal to the stored approvals until disposal.
 * @param publish - registered publisher of the Session status service.
 * @param read - current Inbox entities.
 * @param subscribe - observe Inbox changes.
 * @returns a function that withdraws every value and stops observing.
 */
export function publishStoredApprovals(
  publish: StoredApprovalPublisher,
  read: () => readonly InboxEntity[],
  subscribe: (listener: () => void) => () => void,
): () => void {
  const published = new Map<string, () => void>()
  const sync = (): void => {
    const waiting = new Set(read().map(storedApprovalSession).filter(sessionId => sessionId !== undefined))
    for (const [sessionId, withdraw] of published) {
      if (waiting.has(sessionId)) continue
      published.delete(sessionId)
      withdraw()
    }
    for (const sessionId of waiting) {
      if (published.has(sessionId)) continue
      // The decision stays in the Inbox, so removing this plugin leaves nothing to settle.
      published.set(sessionId, publish({ key: `${STORED_APPROVAL_KIND}:${sessionId}`, kind: STORED_APPROVAL_KIND, sessionId }, async () => {}))
    }
  }
  sync()
  const stop = subscribe(sync)
  return () => {
    stop()
    for (const withdraw of published.values()) withdraw()
    published.clear()
  }
}
