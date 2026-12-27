/** What the turn watchdogs read to tell a stalled Agent from one that is waiting for a person. */

import type { Context } from '@moonweaveai/cordis'
import type { HumanInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId } from '@moonweaveai/orsus-experimental-space-chat'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { CommsContext } from './core.ts'

/** Parent links followed from a subagent Session to the turn's Session. */
const MAX_PARENT_HOPS = 8

/** Inbox item kinds that hold a tool call until a person answers. */
const ANSWERABLE_KINDS: ReadonlySet<string> = new Set(['approval', 'draft', 'proposal', 'requisition', 'question'])

interface OptionalApprovalListFace {
  listPending?(sessionId?: string): readonly unknown[]
}

interface OptionalSessionsFace {
  get(id: SessionId): { readonly header?: { readonly parentSession?: string | undefined } } | undefined
}

/**
 * Whether a Session is the turn's Session or a subagent Session below it.
 * @param ctx - host context, for the optional sessions service.
 * @param sessionId - Session to place.
 * @param turnSessionId - Session of the turn.
 * @returns true when `sessionId` belongs to the turn.
 */
export function isSessionWithin(ctx: Context, sessionId: string, turnSessionId: string): boolean {
  if (sessionId === turnSessionId) return true
  const sessions = (ctx as { get?(key: string): OptionalSessionsFace | undefined }).get?.('sessions')
  let current = sessionId
  for (let hop = 0; hop < MAX_PARENT_HOPS; hop += 1) {
    const parent = sessions?.get(current as SessionId)?.header?.parentSession
    if (parent === undefined) return false
    if (parent === turnSessionId) return true
    current = parent
  }
  return false
}

/**
 * Whether an Inbox item holds a tool call of one turn open.
 * @param ctx - host context.
 * @param item - Inbox item.
 * @param turnSessionId - Session of the turn.
 * @returns true for an open item whose tool call runs in the turn.
 */
export function holdsTurn(ctx: Context, item: HumanInboxItem, turnSessionId: string): boolean {
  const sessionId = item.toolCall?.sessionId
  return item.state === 'open' && ANSWERABLE_KINDS.has(item.kind)
    && sessionId !== undefined && isSessionWithin(ctx, sessionId, turnSessionId)
}

/**
 * Whether an Agent's turn is stopped on a person's answer, so a watchdog must not treat it as stalled. An item of
 * another Session does not count, also when the same Agent raised it.
 * @param ctx - host context, for the optional approval service.
 * @param c - comms context.
 * @param channelId - channel the turn serves.
 * @param resident - Agent taking the turn.
 * @param sessionId - Session of the turn, when known.
 * @returns true while an approval or a matching inbox item of this turn is open.
 */
export function isAwaitingApproval(
  ctx: Context,
  c: CommsContext,
  channelId: string,
  resident: string,
  sessionId: string | undefined,
): boolean {
  if (sessionId === undefined) return false
  const approval = (ctx as { get?(key: string): OptionalApprovalListFace | undefined }).get?.('approval')
  if (typeof approval?.listPending === 'function' && approval.listPending(sessionId).length > 0) {
    return true
  }
  const channel = c.chat.channel(ChannelId(channelId), { kind: 'agent', resident: ResidentId(resident) })
  if (channel === undefined) return false
  for (const member of channel.members) {
    if (member.kind !== 'human') continue
    const openItems = c.inbox.list(member.principal, undefined, {
      limit: c.limits.inboxWindow,
      states: ['open'],
    }).items
    if (openItems.some(item => holdsTurn(ctx, item, sessionId))) return true
  }
  return false
}
