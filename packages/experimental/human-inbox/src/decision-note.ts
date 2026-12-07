/**
 * Delivery of a decider's note to the agent that wrote the decided item.
 * @module @moonweaveai/cantilune-experimental-human-inbox/decision-note
 */

import type { Context } from '@moonweaveai/cordis'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { MAIN_TOPIC_KEY, type ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import { SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import type { HumanInboxItem, InboxItemId } from './types.ts'

type LiveAgent = Awaited<ReturnType<ResidentService['openThread']>>

function hasOpenTurn(session: LiveAgent['session'] | undefined): boolean {
  // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
  if (session === undefined || typeof session.seq !== 'number' || typeof session.eventAt !== 'function') return false
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const type = session.eventAt(SessionSeq(seq))?.type
    if (type === 'turn/start') return true
    if (type === 'turn/end') return false
  }
  return false
}

function liveAgentOf(ctx: Context, sessionId: SessionId): LiveAgent | undefined {
  const raw: unknown = ctx.get('agents' as string)
  if (typeof raw !== 'object' || raw === null || !('get' in raw) || typeof raw.get !== 'function') return undefined
  const found: unknown = (raw.get as (id: SessionId) => unknown)(sessionId)
  if (typeof found !== 'object' || found === null) return undefined
  return found as LiveAgent
}

declare module '@moonweaveai/cantilune-llm' {
  interface MessageSourceMap {
    /**
     * A human's note on a decided inbox item, injected into the resident that wrote the item.
     * The inbox writes every field; readers keep an unknown kind.
     * @persistenceAttribution
     */
    inbox_decision: {
      readonly kind: 'inbox_decision'
      readonly itemId: InboxItemId
      readonly verdict: 'approved' | 'rejected'
    }
  }
}

/** Topic of the resident thread that receives decision notes. */
export const DECISION_NOTE_TOPIC = TopicKey('inbox-decisions')

/**
 * Inject the decider's note into the author's decision thread as a logged user message. The message is
 * queued for the next step and does not wake an idle agent. The note travels as JSON string data, so its text
 * cannot pass for an instruction frame.
 * @param residents - resident registry that opens the author's thread.
 * @param item - the decided item. An item whose author is human gets no delivery; any state but `approved` reads as `rejected`.
 * @param note - the decider's note.
 * @returns after the message is queued.
 */
export async function deliverDecisionNote(
  residents: Pick<ResidentService, 'openThread'>, item: HumanInboxItem, note: string,
): Promise<void> {
  if (item.from.kind !== 'agent') return
  const verdict = item.state === 'approved' ? 'approved' : 'rejected'
  const agent = await residents.openThread(item.from.resident, DECISION_NOTE_TOPIC)
  agent.inject(createUserMessage({
    content: [{
      type: 'text',
      text: JSON.stringify({
        kind: 'inbox_decision_note', item: item.id, title: item.title, verdict, note,
      }),
    }],
    source: { kind: 'inbox_decision', itemId: item.id, verdict },
  }))
}

/** Options for {@link wakeAfterApproval}. */
export interface WakeAfterApprovalOptions {
  /** Explicit originating Session id when not carried directly on the item. */
  readonly sessionId?: SessionId | undefined
  /** Optional summary of an already-applied domain action or allowance. */
  readonly detail?: string | undefined
}

/**
 * Extract an originating Session id recorded on an inbox item, when present.
 * @param item - inbox item whose toolCall, review, or trigger may carry a Session id.
 * @returns originating Session id, or undefined when none is recorded.
 */
export function originatingSessionIdOf(item: HumanInboxItem): SessionId | undefined {
  if (item.toolCall?.sessionId !== undefined) return item.toolCall.sessionId
  if (item.review?.sessionId !== undefined) return item.review.sessionId
  const trigger = item.basis.trigger
  if (trigger?.startsWith('session ') === true) {
    const id = trigger.slice('session '.length).trim()
    if (id.length > 0) return SessionId(id)
  }
  return undefined
}

/**
 * Actively wake an idle originating Agent session after a human approves an Inbox item, so the agent
 * resumes the interrupted task instead of staying parked after `pending-approval`, `AUTONOMY_DRAFTED`,
 * or permission denial. Running agents are not double-woken.
 * @param ctx - Host context holding optional `agents` and `residents` services.
 * @param item - approved inbox item.
 * @param options - optional originating session id or applied-action detail.
 * @returns true when an idle Agent was woken via `followup`, false otherwise.
 */
export async function wakeAfterApproval(
  ctx: Context,
  item: HumanInboxItem,
  options: WakeAfterApprovalOptions = {},
): Promise<boolean> {
  if (item.state !== 'approved') return false
  const explicitSessionId = options.sessionId ?? originatingSessionIdOf(item)
  let target: LiveAgent | undefined = explicitSessionId === undefined ? undefined : liveAgentOf(ctx, explicitSessionId)

  if (target === undefined && item.from.kind === 'agent') {
    const residents = ctx.get('residents')
    if (residents !== undefined && typeof residents.threads === 'function') {
      const threads = residents.threads(item.from.resident)
      if (explicitSessionId !== undefined) {
        const matched = threads.find(thread => thread.sessionId === explicitSessionId)
        if (matched !== undefined && typeof residents.openThread === 'function') {
          target = await residents.openThread(item.from.resident, matched.topicKey)
        }
      }
      if (target === undefined) {
        for (const thread of threads) {
          const live = liveAgentOf(ctx, thread.sessionId)
          if (live !== undefined) {
            target = live
            break
          }
        }
      }
      if (target === undefined && typeof residents.openThread === 'function') {
        const topic = threads[0]?.topicKey ?? MAIN_TOPIC_KEY
        target = await residents.openThread(item.from.resident, topic)
      }
    }
  }

  if (target === undefined || target.status !== 'idle' || typeof target.followup !== 'function' || hasOpenTurn(target.session)) {
    return false
  }

  const suffix = options.detail === undefined ? '' : ` ${options.detail}`
  target.followup(createUserMessage({
    content: [{
      type: 'text',
      text: `The user approved "${item.title}" (inbox item ${item.id}).${suffix} Continue the interrupted task now.`,
    }],
    source: { kind: 'inbox_decision', itemId: item.id, verdict: 'approved' },
  }))
  return true
}
