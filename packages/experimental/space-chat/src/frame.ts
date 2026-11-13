/**
 * Fixed model-facing frame for a delivered chat message.
 * @module @moonweaveai/dsh-experimental-space-chat/frame
 */

import { memberKey } from '@moonweaveai/dsh-experimental-agent-bus'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import type { ChatMessage } from './types.ts'

declare module '@moonweaveai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * A chat message delivered into a resident work thread.
     * The service writes every field; historical readers keep unknown kinds.
     */
    chat: {
      readonly kind: 'chat'
      readonly messageId: string
      readonly channelId: string
      readonly author: string
    }
  }
}

/** Source stored on the delivered `user/message`. */
export interface ChatMessageSource {
  readonly kind: 'chat'
  readonly messageId: string
  readonly channelId: string
  readonly author: string
}

/** JSON object form of a member, safe to place in the frame. */
function publicMember(member: MemberRef): { kind: 'human'; principal: string } | { kind: 'agent'; resident: string } {
  return member.kind === 'human'
    ? { kind: 'human', principal: member.principal }
    : { kind: 'agent', resident: member.resident }
}

/** Keep one JSON value on a single frame line, including line and direction controls. */
function frameJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\p{Cf}]/gu, character =>
    character.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''))
}

/**
 * Render the fixed frame. The labels name the author, channel, and references.
 * @param message - message being delivered.
 * @returns the model-facing text block.
 */
export function frameChatMessage(message: Pick<ChatMessage, 'author' | 'channelId' | 'refs' | 'content'>): string {
  return [
    '[CHAT MESSAGE]',
    `author_json: ${frameJson(publicMember(message.author))}`,
    `channel: ${message.channelId}`,
    `references_json: ${frameJson(message.refs)}`,
    `content_json: ${frameJson(message.content)}`,
  ].join('\n')
}

/**
 * Source fields for a delivered chat message. `author` is {@link memberKey}.
 * @param message - message being delivered.
 * @returns the `chat` source.
 */
export function chatSource(message: Pick<ChatMessage, 'id' | 'channelId' | 'author'>): ChatMessageSource {
  return {
    kind: 'chat',
    messageId: message.id,
    channelId: message.channelId,
    author: memberKey(message.author),
  }
}
