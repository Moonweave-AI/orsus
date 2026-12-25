/** Where a branch must cut the log so that it ends just before one sent message. */
import type { SessionEventLikeEntry } from '@moonweaveai/orsus-api-session-controller/client'

/**
 * Find the inclusive fork boundary that leaves out a message and everything opening its Turn.
 * @param entries - loaded Session history.
 * @param seq - event sequence number of the message.
 * @returns the last event to inherit, or undefined when the message is the first event.
 */
export function cutBeforeMessage(entries: readonly SessionEventLikeEntry[], seq: number): number | undefined {
  const earlier = entries.flatMap(entry => entry.type === 'event' && entry.event.seq < seq ? [entry.event] : [])
  const lastEnd = earlier.findLastIndex(event => event.type === 'turn/end')
  // A queued input splice or the Turn start ahead of the message would carry it into the branch.
  const opener = earlier.slice(lastEnd + 1).find(event => event.type === 'turn/start'
    || event.type === 'agent/inbox/spliced' || (event.type === 'user/message' && event.surfaceOp === 'append'))
  const cut = (opener === undefined ? seq : opener.seq) - 1
  return cut < 0 ? undefined : cut
}
