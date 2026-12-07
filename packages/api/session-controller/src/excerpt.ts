/** Redacted recent-conversation excerpt for one Session. */

import type { Context } from '@moonweaveai/cordis'
import { SessionQueryError } from '@moonweaveai/cantilune-session-query'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import {
  SESSION_EXCERPT_MAX_CHARACTERS,
  SESSION_EXCERPT_MAX_MESSAGES,
  type SessionExcerptMessage,
  type SessionExcerptRequest,
  type SessionExcerptValue,
} from './types.ts'

const DEFAULT_EXCERPT_MESSAGES = 6

/** Reads the newest user and assistant text of a Session without activating its Agent. */
export class SessionExcerpts {
  /** @param ctx - Host context carrying the Session query service. */
  constructor(private readonly ctx: Context) {}

  /**
   * Read the newest visible messages of a Session.
   * @param request - Session and message budget.
   * @param signal - cancellation for the persistence read.
   * @returns the messages, oldest first.
   * @throws RemoteError when `maxMessages` is not a positive integer within the limit or the Session does not exist.
   */
  async read(request: SessionExcerptRequest, signal: AbortSignal): Promise<SessionExcerptValue> {
    const budget = request.maxMessages ?? DEFAULT_EXCERPT_MESSAGES
    if (!Number.isSafeInteger(budget) || budget < 1 || budget > SESSION_EXCERPT_MAX_MESSAGES) {
      throw new RemoteError('gateway/bad-request', `maxMessages must be an integer from 1 to ${SESSION_EXCERPT_MAX_MESSAGES}`, {})
    }
    try {
      using source = await this.ctx.sessionQuery.observeSession(request.sessionId, { signal, projectionMode: 'none' })
      const messages: SessionExcerptMessage[] = []
      for (let index = source.events.length - 1; index >= 0 && messages.length < budget; index--) {
        const event = source.events[index]
        if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
        // Injected context and queued synthetic input are not part of what the member and the Agent said.
        if (event.type === 'user/message' && event.data.source.kind !== 'user') continue
        const message = event.type === 'user/message' ? event.data : event.data.message
        // v8 ignore next -- non-text blocks are only reasoning or images, dropped here.
        const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n')
        if (text.trim() === '') continue
        const truncated = text.length > SESSION_EXCERPT_MAX_CHARACTERS
        messages.push({
          role: event.type === 'user/message' ? 'user' : 'assistant',
          text: truncated ? text.slice(0, SESSION_EXCERPT_MAX_CHARACTERS) : text,
          truncated,
          time: event.time,
        })
      }
      return { messages: messages.reverse() }
    } catch (error: unknown) {
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${request.sessionId}" not found`, { sessionId: request.sessionId })
      }
      throw error
    }
  }
}
