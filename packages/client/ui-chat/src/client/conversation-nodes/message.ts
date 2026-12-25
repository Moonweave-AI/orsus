import type { Context } from '@moonweaveai/cordis'
import type {
  ContextMessageNode, ConversationNodeDefinition, SteeringMessageNode, UserMessageNode,
} from '@moonweaveai/orsus-client-ui-conversation/client'
import { isAppendSurfaceEvent, isReplacementSurfaceEvent } from '@moonweaveai/orsus-session/surface'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { InboxState } from './inbox.ts'
import { chatNode, contextLocation } from './common.ts'
import { contextForm, contextProducer } from './event-projection.ts'

interface ReferencedUserMessageNode extends UserMessageNode {
  /** Labels cited by the immediately following session-reference context. */
  readonly referenceLabels?: readonly string[]
  /** Skill names the same step's `skill-invocation` injections loaded. */
  readonly skillNames?: readonly string[]
}

interface ReferencedSteeringMessageNode extends SteeringMessageNode {
  /** Labels cited by the immediately following session-reference context. */
  readonly referenceLabels?: readonly string[]
  /** Skill names the same step's `skill-invocation` injections loaded. */
  readonly skillNames?: readonly string[]
}

type MessageNode = ReferencedUserMessageNode | ReferencedSteeringMessageNode | (ContextMessageNode & { readonly waking?: boolean })

declare module '../contract/chat-nodes.ts' {
  interface ChatNodeDataMap {
    /** Ordinary turn-opening user message. */
    user: ReferencedUserMessageNode
    /** User message admitted into an active turn. */
    steering: ReferencedSteeringMessageNode
    /** Non-user context injected into model history. */
    context: ContextMessageNode
    /** Non-human input that starts a Turn. */
    'turn-trigger': ContextMessageNode
  }
}

function sameMessage(left: MessageNode, right: MessageNode): boolean {
  if (left.kind !== right.kind || left.seq !== right.seq || left.time !== right.time
    || left.content !== right.content || left.source !== right.source) return false
  if (left.kind === 'context' && right.kind === 'context') {
    return left.waking === right.waking && left.form === right.form
      && left.producer.role === right.producer.role && left.producer.label === right.producer.label
  }
  if (left.kind === 'context' || right.kind === 'context') return false
  return left.referenceLabels === right.referenceLabels && left.skillNames === right.skillNames
    && (left.kind !== 'steering' || right.kind !== 'steering' || left.messageId === right.messageId)
}

function isCompactionCheckpoint(event: Parameters<ConversationNodeDefinition['match']>[0]): boolean {
  if (event.type !== 'user/message' || !isReplacementSurfaceEvent(event)) return false
  const source = event.data.source as { kind?: unknown }
  return source.kind === 'compact-checkpoint'
}

/** Entries in a logged memory recall: one `- [layer…]` line per recalled fact, procedure or episode. */
function recalledMemoryCount(source: unknown, content: ContextMessageNode['content']): number {
  if ((source as { kind?: unknown }).kind !== 'memory-recall') return 0
  return content.reduce((total, block) => total + (block.type === 'text' ? block.text.match(/^- \[/gm)?.length ?? 0 : 0), 0)
}

/** Context presentation shared by user-role injections and developer messages. */
function contextMessage(
  event: Pick<ContextMessageNode, 'seq' | 'time'>,
  message: Pick<ContextMessageNode, 'content' | 'source'>,
): ContextMessageNode {
  const recalled = recalledMemoryCount(message.source, message.content)
  return {
    ...(recalled === 0 ? {} : { recalledMemories: recalled }),
    kind: 'context',
    seq: event.seq,
    time: event.time,
    content: message.content,
    source: message.source,
    producer: contextProducer(message.source),
    form: contextForm(message.source),
  }
}

/** User, steering, and injected-context classification; unchanged messages retain their materialized identity. */
export const messageDefinition: ConversationNodeDefinition<MessageNode> = {
  kind: 'input-message',
  target: 'chat',
  match: (event) => {
    if (event.type === 'user/message') {
      return isAppendSurfaceEvent(event) && !isCompactionCheckpoint(event)
        ? { id: String(event.data.id), role: 'start' }
        : null
    }
    return null
  },
  start: (_context, match, reader) => {
    const event = match.event
    if (event.type !== 'user/message') throw new Error('input-message start requires user/message')
    if (event.data.source.kind !== 'user') {
      const nextTurn = reader.previous<InboxState>('inbox-next-turn')?.state
      const nextStep = reader.previous<InboxState>('inbox-next-step')?.state
      const location = match.location
      const turnStart = location.kind === 'step' ? location.turn.start?.seq : undefined
      // An idle steer opens Step 1 without a next-turn claim in this Turn.
      // A human in that same next-step claim owns the opening instead of its notices.
      const idleSteer = location.kind === 'step' && location.step.step === 1
        && turnStart !== undefined && (nextStep?.claimSeq ?? -1) > turnStart
        && (nextTurn?.claimSeq ?? -1) < turnStart && nextStep?.claimedHuman === false
        && nextStep.currentClaimed.has(String(event.data.id))

      return {
        ...contextMessage(event, event.data),
        waking: nextTurn?.currentClaimed.has(String(event.data.id)) === true || idleSteer,
      }
    }
    const claimed = reader.previous<InboxState>('inbox-next-step')
      ?.state.currentClaimed.has(String(event.data.id)) === true
    return claimed
      ? {
        kind: 'steering',
        messageId: event.data.id,
        seq: event.seq,
        time: event.time,
        content: event.data.content,
        source: event.data.source,
      }
      : {
        kind: 'user',
        seq: event.seq,
        time: event.time,
        content: event.data.content,
        source: event.data.source,
      }
  },
  update: context => context.state,
  buildViewNode: (context) => {
    if (context.state === undefined) return null
    const waking = context.state.kind === 'context'
      && context.start?.event.type === 'user/message'
      && context.state.waking === true
    // Human input claimed for Step 1 opens an exchange; Notice-woken Turns and
    // later steering stay in the current exchange, so they never fold earlier Turns.
    const location = contextLocation(context)
    const human = context.state.kind === 'user' || context.state.kind === 'steering'
    const opensExchange = human && location.kind === 'step' && location.step.step === 1
    const kind = waking ? 'turn-trigger' : context.state.kind
    const groupTree = opensExchange ? 'exchange' : (human || waking) ? 'input' : undefined
    const current = context.current.get('chat') as ChatNode<'user' | 'steering' | 'context' | 'turn-trigger'> | null | undefined
    if (current !== null && current !== undefined && current.kind === kind
      && current.location === location && current.groupTree === groupTree
      && sameMessage(current.data, context.state)) return current
    return chatNode(context, kind, context.state.seq, context.state, { location, groupTree })
  },
}

/** Developer history uses the input-message lifecycle and context presentation. */
export const developerMessageDefinition: ConversationNodeDefinition<MessageNode> = {
  ...messageDefinition,
  kind: 'developer-message',
  match: event => event.type === 'developer/message'
    ? { id: String(event.data.message.id), role: 'start' }
    : null,
  start: (_context, match) => {
    const event = match.event
    if (event.type !== 'developer/message') throw new Error('developer-message start requires developer/message')
    return contextMessage(event, event.data.message)
  },
}

/**
 * Register user, steering, injected-context, and developer message contributions.
 * @param ctx - owning UI Conversation context.
 */
export function registerMessageConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(messageDefinition)
  ctx.uiConversation.events.register(developerMessageDefinition)
}
