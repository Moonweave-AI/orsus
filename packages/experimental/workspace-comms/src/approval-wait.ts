/** What the turn watchdogs read to tell a stalled Agent from one that is waiting for a person. */

import type { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId } from '@moonweaveai/orsus-experimental-space-chat'
import type { CommsContext } from './core.ts'

/** Session event types that show a running turn is still making progress. */
export const WATCHDOG_PROGRESS_EVENTS: ReadonlySet<string> = new Set([
  'tool/start',
  'tool/call',
  'tool/result',
  'tool/end',
  'assistant/delta',
  'assistant/stream',
  'assistant/chunk',
])

interface OptionalApprovalListFace {
  listPending?(sessionId?: string): readonly unknown[]
}

/**
 * Whether an Agent's turn is stopped on a person's answer, so a watchdog must not treat it as stalled.
 * @param ctx - host context, for the optional approval service.
 * @param c - comms context.
 * @param channelId - channel the turn serves.
 * @param resident - Agent taking the turn.
 * @param sessionId - Session of the turn, when known.
 * @returns true while an approval or a matching inbox item is open.
 */
export function isAwaitingApproval(
  ctx: Context,
  c: CommsContext,
  channelId: string,
  resident: string,
  sessionId: string | undefined,
): boolean {
  if (c.liveActivities?.(channelId).some(item => item.agentId === resident && item.phase === 'waiting-approval') === true) {
    return true
  }
  if (sessionId === undefined) return false
  const approval = (ctx as { get?(key: string): OptionalApprovalListFace | undefined }).get?.('approval')
  if (typeof approval?.listPending === 'function' && approval.listPending(sessionId).length > 0) {
    return true
  }
  const channel = c.chat.channel(ChannelId(channelId), { kind: 'agent', resident: ResidentId(resident) })
  if (channel !== undefined) {
    for (const member of channel.members) {
      if (member.kind !== 'human') continue
      const openItems = c.inbox.list(member.principal, undefined, {
        limit: c.limits.inboxWindow,
        states: ['open'],
      }).items
      if (openItems.some(item =>
        item.state === 'open'
        && (item.kind === 'approval' || item.kind === 'draft' || item.kind === 'proposal' || item.kind === 'requisition')
        && (item.toolCall?.sessionId === sessionId || (item.from.kind === 'agent' && item.from.resident === resident)))) {
        return true
      }
    }
  }
  return false
}
