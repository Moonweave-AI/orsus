/**
 * Chat messages in a Session log, so a deleted message can be replaced before the next model step.
 * @module @moonweaveai/orsus-experimental-space-chat/deliveries
 */

import type { Message, UserMessage } from '@moonweaveai/orsus-llm'
import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import { z } from 'zod'

/** Stands for room history the thread already holds. */
const HISTORY_ABOVE = '(Earlier room messages are above in this conversation.)'

/** The `<room_blackboard>` lines of one delivered frame. */
function blackboardLines(text: string): string[] {
  const lines = text.split('\n')
  const start = lines.indexOf('<room_blackboard>')
  const end = lines.indexOf('</room_blackboard>', start)
  return start === -1 || end === -1 ? [] : lines.slice(start + 1, end)
}

/**
 * Keep in each delivered frame only the room history the thread does not hold yet. A frame quotes the
 * latest room messages; repeating them with every delivery fills the model's window with copies. Lines
 * a compaction removed from the thread are quoted again.
 * @param held - messages of the thread as the model receives them.
 * @param claimed - messages about to be added to the thread.
 * @returns `claimed`, with repeated history lines left out of chat frames.
 */
export function withoutRepeatedHistory(held: readonly Message[], claimed: readonly UserMessage[]): UserMessage[] {
  if (!claimed.some(message => message.source.kind === 'chat')) return [...claimed]
  const seen = new Set<string>()
  const remember = (message: Message): void => {
    if (message.role !== 'user' || message.source.kind !== 'chat') return
    for (const block of message.content) {
      if (block.type === 'text') for (const line of blackboardLines(block.text)) seen.add(line)
    }
  }
  held.forEach(remember)
  return claimed.map((message) => {
    if (message.source.kind !== 'chat') return message
    const content = message.content.map((block) => {
      if (block.type !== 'text') return block
      const repeated = new Set(blackboardLines(block.text).filter(line => seen.has(line)))
      if (repeated.size === 0) return block
      const lines = block.text.split('\n')
      const start = lines.indexOf('<room_blackboard>')
      const end = lines.indexOf('</room_blackboard>', start)
      const fresh = lines.slice(start + 1, end).filter(line => !repeated.has(line))
      return { ...block, text: [...lines.slice(0, start + 1), HISTORY_ABOVE, ...fresh, ...lines.slice(end)].join('\n') }
    })
    remember(message)
    return { ...message, content }
  })
}

/** One Session event that delivered a chat message. */
export interface LoggedChatMessage {
  /** Event that carries the delivery. */
  readonly seq: number
  /** The model message of that event. */
  readonly message: string
  readonly channelId: string
  readonly messageId: string
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Chat messages delivered to this Session. */
    chatDeliveries: readonly LoggedChatMessage[]
  }
}

/** Projection definition behind {@link LoggedChatMessage}. */
export const chatDeliveriesProjectionDefinition = {
  key: 'chatDeliveries',
  stateSchema: z.array(z.object({
    seq: z.number(), message: z.string(), channelId: z.string(), messageId: z.string(),
  })) as z.ZodType<readonly LoggedChatMessage[]>,
  init: (): readonly LoggedChatMessage[] => [],
  apply: (state, event) => {
    if (event.type !== 'user/message' || event.data.source.kind !== 'chat') return state
    const { id, source: { channelId, messageId } } = event.data
    return [...state, { seq: event.seq, message: id, channelId, messageId }]
  },
  stateVersion: 1,
} satisfies ProjectionDefinition<'chatDeliveries', readonly LoggedChatMessage[]>
