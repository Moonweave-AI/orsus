import type { Context } from '@moonweaveai/cordis'
import type {
  ConversationMatch, ConversationNodeContext, ConversationNodeDefinition, TurnStoppedNode,
} from '@moonweaveai/orsus-client-ui-conversation/client'
import { CHAT_SYNTHETIC_SEQ_OFFSETS, chatNode, contextLocation } from './common.ts'
import { endFailure } from './turn-error.ts'

declare module '../contract/chat-nodes.ts' {
  interface ChatNodeDataMap {
    /** Turn ended by a cancellation request. */
    'turn-stopped': TurnStoppedNode
  }
}

interface TurnStoppedState {
  readonly turn: number
  readonly seq: number
  readonly time: number
  readonly byUser: boolean
}

function stateFrom(match: ConversationMatch): TurnStoppedState | undefined {
  if (match.event.type !== 'turn/end') return undefined
  const { turn, reason } = match.event.data
  // A cancellation that has a failure row, such as signing out, is reported there.
  if (reason.kind !== 'aborted' || endFailure(reason) !== undefined) return undefined
  return { turn, seq: match.event.seq, time: match.event.time, byUser: reason.reason.kind === 'user' }
}

/** Keep the notice between the closing Assistant and the turn-tail so the tail's branch action stays enabled. */
function noticeAnchor(context: ConversationNodeContext<TurnStoppedState>, seq: number): number {
  const location = contextLocation(context)
  const closing = location.kind === 'turn' || location.kind === 'step'
    ? location.turn.data.get('turn-tail')?.closing
    : undefined
  return closing === null || closing === undefined
    ? seq
    : closing.finalNode.seq + CHAT_SYNTHETIC_SEQ_OFFSETS.endNotice
}

/** Notice Definition for a turn that a person, a parent agent, or a plugin cancelled. */
export const turnStoppedDefinition: ConversationNodeDefinition<TurnStoppedState> = {
  kind: 'turn-stopped',
  target: 'chat',
  match: (event) => {
    if (event.type === 'turn/end' && event.data.reason.kind === 'aborted' && endFailure(event.data.reason) === undefined) {
      return { id: String(event.data.turn), role: 'start' }
    }
    return null
  },
  start: (_context, match) => {
    const state = stateFrom(match)
    if (state === undefined) throw new Error('turn-stopped start requires a cancelled turn/end')
    return state
  },
  update: context => context.state,
  buildViewNode: (context) => {
    const state = context.state
    if (state === undefined) return null
    const location = contextLocation(context)
    const turn = location.kind === 'turn' || location.kind === 'step' ? location.turn : undefined
    const node: TurnStoppedNode = {
      kind: 'turn-stopped',
      seq: state.seq,
      time: state.time,
      turn: state.turn,
      step: turn?.steps.at(-1)?.step ?? 0,
      byUser: state.byUser,
      ...turn?.start === undefined ? {} : { elapsedMs: Math.max(0, state.time - turn.start.time) },
    }
    return chatNode(context, 'turn-stopped', noticeAnchor(context, state.seq), node, { groupTree: 'turn' })
  },
}

/**
 * Register the stopped-turn notice contribution.
 * @param ctx - owning UI Conversation context.
 */
export function registerTurnStoppedConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(turnStoppedDefinition)
}
