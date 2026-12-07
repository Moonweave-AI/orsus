/** Side chats: ephemeral, tool-less questions over a fork of a Session's conversation. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent, AgentHandle } from '@moonweaveai/cantilune-agent'
import { brandString } from '@moonweaveai/cantilune-brand'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SessionLogOffset } from '@moonweaveai/cantilune-session'
import { buildForkSeed } from '@moonweaveai/cantilune-session/fork'
import type { SessionId } from '@moonweaveai/cantilune-session'
import { SessionQueryError } from '@moonweaveai/cantilune-session-query'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import type { ApiSessionAgentController } from './agent.ts'
import { latestCompletedPrefixBoundary } from './commands.ts'
import type {
  SessionCloseSideChatRequest,
  SessionSideChatRequest,
  SessionSideChatValue,
  SideChatId,
} from './types.ts'

interface OpenSideChat {
  readonly handle: AgentHandle
  readonly parent: SessionId
  /** Serializes questions: a side chat answers one at a time. */
  tail: Promise<unknown>
}

/**
 * Owns the open side chats. A side chat forks the parent's latest completed turn into an in-memory Agent that
 * mounts no tools and writes nothing to the parent log or to storage; closing it, or stopping the controller,
 * discards it.
 */
export class SessionSideChats {
  /** Open side chats by id, which is also the side chat's Session id. */
  private readonly chats = new Map<string, OpenSideChat>()
  private readonly pending = new Set<SessionId>()

  /**
   * @param ctx - Host context carrying the Agent registry and Session query.
   * @param agents - composition owner for the tool-less Agent.
   * @param maxOpen - most side chats open at once.
   */
  constructor(
    private readonly ctx: Context,
    private readonly agents: ApiSessionAgentController,
    private readonly maxOpen: number,
  ) {
    ctx.effect(() => async () => {
      const open = [...this.chats.values()]
      this.chats.clear()
      await Promise.allSettled(open.map(chat => chat.handle.dispose()))
    }, 'session-controller.side-chats')
  }

  /**
   * Whether a Session id belongs to a side chat, for hiding it from Session lists and announcements.
   * @param sessionId - any Session id.
   * @returns true while the side chat exists or is being created.
   */
  owns(sessionId: SessionId): boolean {
    return this.pending.has(sessionId) || this.chats.has(sessionId)
  }

  /**
   * Ask one question, opening a side chat on the first call.
   * @param request - parent Session, optional open side chat, and the question.
   * @param signal - cancellation before the question is admitted; it does not stop an admitted turn.
   * @returns the side chat id and the assistant's answer.
   * @throws RemoteError when the text is blank, the parent has no completed turn, the limit is reached,
   * the side chat is unknown, or its turn fails.
   */
  async ask(request: SessionSideChatRequest, signal: AbortSignal): Promise<SessionSideChatValue> {
    if (request.text.trim() === '') {
      throw new RemoteError('gateway/bad-request', 'a side chat question needs text', {})
    }
    const sideChatId = request.sideChatId ?? await this.open(request.sessionId, signal)
    const chat = this.chats.get(sideChatId)
    if (chat === undefined || chat.parent !== request.sessionId) {
      throw new RemoteError('session/side-chat-not-found', `side chat "${sideChatId}" is not open`, { sideChatId })
    }
    const answer = chat.tail.then(() => this.answer(chat.handle.agent, request.text))
    chat.tail = answer.catch(() => undefined)
    return { sideChatId, reply: await answer }
  }

  /**
   * Discard one side chat.
   * @param request - side chat to close; an unknown id is already closed.
   */
  async close(request: SessionCloseSideChatRequest): Promise<void> {
    const chat = this.chats.get(request.sideChatId)
    if (chat === undefined) return
    this.chats.delete(request.sideChatId)
    await chat.handle.dispose()
  }

  private async open(parent: SessionId, signal: AbortSignal): Promise<SideChatId> {
    if (this.chats.size + this.pending.size >= this.maxOpen) {
      throw new RemoteError('gateway/bad-request', `at most ${this.maxOpen} side chats may be open`, {})
    }
    signal.throwIfAborted()
    const denied = this.ctx.sessions.checkUse(parent, 'fork')
    if (denied !== undefined) throw new RemoteError('session/not-found', `session "${parent}" not found`, { sessionId: parent })
    let observed
    try {
      observed = await this.ctx.sessionQuery.observeSession(parent, { signal })
    } catch (error: unknown) {
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${parent}" not found`, { sessionId: parent })
      }
      throw error
    }
    using source = observed
    const boundary = latestCompletedPrefixBoundary(source.events)
    if (boundary === undefined) {
      throw new RemoteError('session/fork-unavailable', `session "${parent}" has no completed turn to ask about`, { sessionId: parent })
    }
    const sessionId = brandString<SessionId>(`side-chat-${randomUUID()}`)
    this.pending.add(sessionId)
    try {
      const { provider, model } = this.ctx.agentDefaultModel.currentSelection()
      const handle = await this.ctx.agents.create({
        sessionId,
        seed: buildForkSeed(source.events, boundary),
        inheritedEventCount: SessionLogOffset(boundary + 1),
        meta: {
          // v8 ignore next -- a Session without a working directory is the only other case; both are one spread.
          ...source.header.cwd === undefined ? {} : { cwd: source.header.cwd },
          parentSession: parent,
          isSeeded: true,
        },
        agentOptions: { provider, model },
        setup: this.agents.composeToolless().setup,
        ephemeral: true,
      })
      const id = brandString<SideChatId>(sessionId)
      this.chats.set(id, { handle, parent, tail: Promise.resolve() })
      return id
    } finally {
      this.pending.delete(sessionId)
    }
  }

  private async answer(agent: Agent, text: string): Promise<string> {
    const first = agent.session.seq
    agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await agent.whenIdle()
    let reply: string | undefined
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    for (const event of agent.session.snapshotEvents(SessionLogOffset(first))) {
      if (event.type === 'assistant/message') {
        // v8 ignore next -- the tool-less Agent has no non-text assistant blocks beyond reasoning, filtered here.
        const joined = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
        if (joined !== '') reply = joined
      } else if (event.type === 'turn/end' && event.data.reason.kind === 'error') {
        throw new RemoteError('session/side-chat-failed', event.data.reason.error.message, { reason: event.data.reason.error.code })
      }
    }
    if (reply === undefined) {
      throw new RemoteError('session/side-chat-failed', 'the side chat turn produced no answer', { reason: 'no-answer' })
    }
    return reply
  }
}
