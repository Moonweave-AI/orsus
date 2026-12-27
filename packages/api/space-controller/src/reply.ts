/**
 * Turns an @-mention into a real session prompt and stores the assistant text as a reply comment.
 * @module @moonweaveai/orsus-api-space-controller/src/reply
 */

import { addAbortListener } from 'node:events'
import type { AgentHandle } from '@moonweaveai/orsus-agent'
import type { SessionPromptRequest } from '@moonweaveai/orsus-api-session-controller'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import type { CommentMentioned } from '@moonweaveai/orsus-space'
import { commentPrompt } from './prompt.ts'

/** Explicit directory selection for a new reply or task Session; reused Sessions keep their immutable cwd. */
export interface ReplySessionRequest {
  readonly mountWorkspaceId: string | null
  readonly existingSessionId: string | null
  /** Trusted initiating directory for a new unmounted Session; null explicitly selects the Host default. */
  readonly unmountedCwd: string | null
}

/** Session operations the mention bridge needs from the host. */
export interface ReplyRuntime {
  /**
   * Open the agent's session, creating one when it does not have one yet.
   * A selected mount requires the reused Session's canonical immutable cwd to match.
   * A mount takes priority over the trusted initiating directory for a new Session.
   * @param request - Explicit mount, reused Session, and unmounted directory selection.
   * @returns the session id.
   */
  openSession(request: ReplySessionRequest): Promise<string>
  /**
   * Install the agent's current instructions for the next request.
   * @param sessionId - session that will answer.
   * @param instructions - system prompt text.
   * @param revision - instructions revision already stored on the agent.
   * @param modelId - `provider/model` when both parts are present.
   * @param toolPreset - preset id to mount when a preset registry is present.
   */
  installPersona(sessionId: string, instructions: string, revision: number, modelId: string, toolPreset: string): Promise<void>
  /**
   * Admit one user message into the session.
   * @param sessionId - session that will answer.
   * @param text - task or mention prompt.
   * @param inputs - explicitly admitted image or uploaded-file content.
   */
  prompt(sessionId: string, text: string, inputs?: SessionPromptRequest['content']): Promise<void>
  /**
   * Resolve with the assistant text when the turn settles.
   * @param sessionId - session that was prompted.
   * @param signal - cancels the pending turn observation.
   * @returns trimmed assistant text, or null when the turn had none.
   */
  whenSettled(sessionId: string, signal: AbortSignal): Promise<string | null>
}

/**
 * Serialize mentions per agent and store the answer while the author and agent retain access.
 */
export class CommentReplyBridge {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly sessions = new Map<string, AgentHandle>()
  private readonly pendingDispatches = new Map<string, { payload: CommentMentioned; lifetime: AbortController }>()
  private readonly shutdown = new AbortController()

  /**
   * Create the per-agent reply queue.
   * @param spaces - space ledger.
   * @param runtime - session runtime.
   * @param openOwnedSession - opens the Agent the mention is answered in; the queue disposes the returned handle.
   * @param pageText - reads the page text the author delegated to the agent.
   * @param onRecord - records the page context before the prompt is admitted.
   * @param inputs - resolves the comment's explicitly attached immutable files under its author's access.
   */
  constructor(
    private readonly spaces: SpaceRegistry,
    private readonly runtime: ReplyRuntime,
    private readonly openOwnedSession: (signal: AbortSignal, payload: CommentMentioned) => Promise<AgentHandle>,
    private readonly pageText: (payload: CommentMentioned) => Promise<string | null>,
    private readonly onRecord?: (sessionId: string, payload: CommentMentioned, pageText: string | null) => number | undefined,
    private readonly inputs?: (sessionId: string, payload: CommentMentioned) => Promise<SessionPromptRequest['content']>,
  ) {}

  /**
   * Answer one mention after earlier mentions for the same agent.
   * @param payload - stored comment, agent, and page.
   */
  handle(payload: CommentMentioned): Promise<void> {
    const previous = this.tails.get(payload.agent.id) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(() => this.run(payload))
    this.tails.set(payload.agent.id, run)
    void run.finally(() => { if (this.tails.get(payload.agent.id) === run) this.tails.delete(payload.agent.id) }).catch(() => undefined)
    return run
  }

  /** Stop admitting prompts and dispose the automatic Agents after their queued replies settle. */
  async close(): Promise<void> {
    this.shutdown.abort(new Error('The Space controller stopped before the automatic reply finished. Mention the AI member again to retry.'))
    const replies = await Promise.allSettled(this.tails.values())
    const disposed = await Promise.allSettled([...this.sessions.values()].map(handle => handle.dispose()))
    this.sessions.clear()
    this.pendingDispatches.clear()
    const failures = [...replies, ...disposed].filter(result => result.status === 'rejected').map((result): unknown => result.reason)
    if (failures.length > 0) throw new AggregateError(failures, 'Automatic comment replies could not be fully closed.')
  }

  /**
   * Recheck the live automatic reply before its Session dispatches a model request.
   * A refusal also ends the bridge's wait so the comment can show the failure immediately.
   * @param sessionId - Session named by the request.
   * @throws When a pending reply no longer has authority to dispatch.
   */
  assertPendingDispatch(sessionId: string): void {
    const attempt = this.pendingDispatches.get(sessionId)
    attempt?.lifetime.signal.throwIfAborted()
    if (this.sessions.has(sessionId)) this.shutdown.signal.throwIfAborted()
    if (attempt === undefined) return
    try {
      this.assertMentionAccess(attempt.payload)
    } catch (error) {
      attempt.lifetime.abort(error)
      throw error
    }
  }

  private async run(payload: CommentMentioned): Promise<void> {
    if (!this.discussionOpen(payload)) return
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, this.shutdown.signal])
    let sessionId: string | null = null
    try {
      signal.throwIfAborted()
      this.assertMentionAccess(payload)
      const handle = await this.openOwnedSession(signal, payload)
      sessionId = String(handle.agent.id)
      // A continued discussion keeps the handle that owns its Agent.
      if (!this.sessions.has(sessionId)) this.sessions.set(sessionId, handle)
      signal.throwIfAborted()
      await this.spaces.markReply(payload.comment.id, 'pending', null, sessionId)
      if (!this.discussionOpen(payload)) return
      await this.spaces.bindWorkSet({
        spaceId: payload.page.spaceId,
        runId: null,
        sessionId,
        purpose: 'mention',
        authorizedBy: payload.comment.accessPrincipalId ?? payload.comment.authorId,
        aiMemberId: payload.agent.id,
        readablePageIds: [payload.page.id],
        writablePageIds: [],
        searchRootIds: [payload.page.id],
        includeChildren: false,
        followReferences: false,
        toolPreset: payload.agent.toolPreset,
        maxTokens: null,
        instruction: null,
      })
      await this.spaces.stampAssignment(sessionId, payload.agent.id, 0)
      const pageText = await this.pageText(payload)
      const revisionId = payload.comment.revisionId
      const sessionSeq = this.onRecord?.(sessionId, payload, pageText) ?? null
      await this.spaces.cite({
        spaceId: payload.page.spaceId,
        sessionId,
        sessionSeq,
        pageId: payload.page.id,
        revisionId,
        relativePath: payload.page.mountRelativePath,
        purpose: 'read',
        includedInPrompt: pageText !== null,
      })
      await this.runtime.installPersona(
        sessionId,
        payload.agent.instructions,
        payload.agent.instructionsRevision,
        payload.agent.modelId,
        payload.agent.toolPreset,
      )
      const inputs = await this.inputs?.(sessionId, payload)
      if (!this.discussionOpen(payload)) return
      signal.throwIfAborted()
      this.assertMentionAccess(payload)
      const settled = this.runtime.whenSettled(sessionId, signal)
      void settled.catch(() => undefined)
      this.pendingDispatches.set(sessionId, { payload, lifetime })
      await this.runtime.prompt(sessionId, commentPrompt({
        pageTitle: payload.page.title,
        anchor: payload.comment.selection?.quote ?? payload.comment.anchor,
        body: payload.comment.body,
        pageText,
      }), inputs)
      const text = await settled
      signal.throwIfAborted()
      if (text === null || text.trim().length === 0) {
        this.assertMentionAccess(payload)
        await this.spaces.markReply(payload.comment.id, 'failed', 'the agent finished without text', sessionId)
        return
      }
      await this.spaces.addReply(payload.comment.id, text, sessionId)
    } catch (error) {
      const failure: unknown = signal.aborted && error instanceof Error && error.cause === signal.reason ? signal.reason : error
      await this.storeFailure(payload, failure, sessionId)
    } finally {
      if (sessionId !== null) {
        const agent = this.sessions.get(sessionId)?.agent
        const shutdown = this.shutdown.signal
        // An auxiliary request can catch a refusal and continue the same turn.
        if (lifetime.signal.aborted && agent !== undefined && !shutdown.aborted) {
          const stopped = Promise.withResolvers<void>()
          using _listener = addAbortListener(shutdown, () => { stopped.resolve() })
          await Promise.race([agent.whenIdle(), stopped.promise])
        }
        if (!shutdown.aborted) this.pendingDispatches.delete(sessionId)
      }
      lifetime.abort()
    }
  }

  private assertMentionAccess(payload: CommentMentioned): void {
    const accessId = payload.comment.accessPrincipalId ?? payload.comment.authorId
    this.spaces.assertCommentReplyAgent(payload.page.spaceId, payload.agent.id, accessId)
    this.spaces.assertPageAction(payload.page.id, accessId, 'comment')
    this.spaces.assertPageAction(payload.page.id, accessId, 'read', payload.comment.revisionId)
  }

  private discussionOpen(payload: CommentMentioned): boolean {
    const comments = this.spaces.listComments(payload.page.id)
    let current = comments.find(comment => comment.id === payload.comment.id)
    const seen = new Set<string>()
    while (current !== undefined) {
      if (current.deletedAt !== null || current.resolvedAt !== null || seen.has(current.id)) return false
      if (current.parentId === null) return true
      seen.add(current.id)
      const parentId = current.parentId
      current = comments.find(comment => comment.id === parentId)
    }
    return false
  }

  private async storeFailure(payload: CommentMentioned, error: unknown, sessionId: string | null): Promise<void> {
    const message = error instanceof Error ? error.message : 'reply failed'
    try {
      await this.spaces.markReply(payload.comment.id, 'failed', message, sessionId)
    } catch (markError) {
      throw new AggregateError([error, markError], 'the mention failed and its failure receipt could not be stored')
    }
  }
}
