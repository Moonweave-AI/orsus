/**
 * Chat messages in a Session log, so a deleted message can be replaced before the next model step.
 * @module @moonweaveai/orsus-experimental-space-chat/deliveries
 */

import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import { z } from 'zod'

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
