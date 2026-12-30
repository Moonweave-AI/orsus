/**
 * Service Definition for the user-questions capability seam (`ctx.userQuestions`): a UI-backed service for
 * pausing an agent tool call until the human answers a question. The model-
 * facing tool lives in `@moonweaveai/orsus-tool-ask-user`; UI packages compose
 * answerers on the Agent-scoped Cordis waterfall.
 *
 * @module @moonweaveai/orsus-user-questions
 */

import { randomUUID } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import { createUserMessage, HarnessError, type MessageId, type ToolCallId, type UserMessage } from '@moonweaveai/orsus-llm'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import { scopeTarget } from '@moonweaveai/orsus-scope'
import { Remote, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-session-projection'
import { hasAncestor } from '@moonweaveai/orsus-util-values'
import z from '@moonweaveai/schemastery'
import { userQuestionProjectionDefinition } from './projection.ts'
import { TimedQuestionWait } from './timed-wait.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    userQuestions: UserQuestionService
  }
}

import { settledUserQuestionAnswerOf } from './types.ts'
import type {
  AskUserQuestionAnswer, AskUserQuestionItem, AskUserQuestionRequestEvent, PendingUserQuestion,
  PendingUserQuestionRequestSnapshot, UserQuestionSettledSignalReason,
} from './types.ts'

export { settledUserQuestionAnswerOf } from './types.ts'
export type {
  AskUserQuestionAnswer, AskUserQuestionAnswerItem, AskUserQuestionIntent, AskUserQuestionItem,
  AskUserQuestionOption, PendingUserQuestion, PendingUserQuestionRequestSnapshot, SettledUserQuestion,
  UserQuestionProjectionView, UserQuestionSettledSignalReason, UserQuestionState,
} from './types.ts'
export { isTimedAskUserQuestionSchema, TIMED_WAIT_PARAMETER } from './projection.ts'

/** Request for a human answer. */
export interface AskUserQuestionRequest extends AskUserQuestionRequestEvent {}

/** Timed ask result returned when the foreground answer window closes. */
export type TimedUserQuestionResult = AskUserQuestionAnswer | { pending: true; callId: ToolCallId }

/** Stable error taxonomy for user-questions failures. */
export class UserQuestionError extends HarnessError {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'UserQuestionError'
  }
}

function abortedQuestion(cause?: unknown): UserQuestionError {
  return new UserQuestionError(
    'ask_user_question was aborted before the user answered',
    'ASK_ABORTED',
    cause === undefined ? undefined : { cause },
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function restoreUserQuestionError(reason: unknown): unknown {
  if (reason instanceof UserQuestionError) return reason
  if (isRecord(reason)
    && reason.name === 'UserQuestionError'
    && typeof reason.message === 'string'
    && typeof reason.code === 'string') {
    return new UserQuestionError(reason.message, reason.code, { cause: reason })
  }
  return reason
}

type QueuedReply = { messageId: MessageId; claimedTurn?: number }

interface InFlightUserQuestion {
  readonly requestId: string
  readonly sessionId?: SessionId
  readonly rootSessionId?: SessionId
  readonly questions: readonly AskUserQuestionItem[]
  readonly wait?: AskUserQuestionRequestEvent['wait']
  readonly resolve: (answer: AskUserQuestionAnswer) => void
}

function validateAnswerBatch(
  label: string,
  questions: readonly AskUserQuestionItem[],
  answer: AskUserQuestionAnswer,
): void {
  const answered = new Set(answer.answers.map(item => item.id))
  if (answered.size !== answer.answers.length
    || questions.length !== answer.answers.length
    || !questions.every(item => answered.has(item.id))) {
    throw new UserQuestionError(
      `the answer batch for ${label} must name each of its ${String(questions.length)} questions exactly once`,
      'BAD_ANSWER',
    )
  }
}

/** `ctx.userQuestions`: validation plus the scoped answerer waterfall. */
export class UserQuestionService extends TypertRemoteService {
  static Config = z.object({})
  private readonly waits = new Map<Agent, Map<ToolCallId, TimedQuestionWait>>()
  private readonly queuedReplies = new WeakMap<Session, Map<ToolCallId, QueuedReply>>()
  private readonly pending = new Map<string, InFlightUserQuestion>()

  constructor(ctx: Context) {
    super(ctx, 'userQuestions')
    ctx.inject(['sessionProjections'], (projectionCtx) => {
      projectionCtx.sessionProjections.register(userQuestionProjectionDefinition)
    })
    ctx.effect(() => () => {
      for (const calls of this.waits.values()) {
        for (const wait of calls.values()) wait.close(abortedQuestion())
      }
      this.waits.clear()
    }, 'userQuestions: foreground waits')
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      const source = message.source
      if (source.kind !== 'user-question-reply') return
      const calls = this.queuedReplies.get(agent.session) ?? new Map<ToolCallId, QueuedReply>()
      const reply = calls.get(source.callId)
      if (reply === undefined) {
        calls.set(source.callId, { messageId: message.id, claimedTurn: turn })
        this.queuedReplies.set(agent.session, calls)
      } else if (reply.messageId === message.id) {
        reply.claimedTurn = turn
      }
    }, { global: true })
    ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      const source = message.source
      if (source.kind === 'user-question-reply') this.releaseReply(agent.session, source.callId, message.id)
    }, { global: true })
    ctx.on('session/event', (session, event) => {
      if (event.type === 'user/message') {
        const source = event.data.source
        if (source.kind === 'user-question-reply') this.releaseReply(session, source.callId, event.data.id)
      } else if (event.type === 'turn/end') {
        const calls = this.queuedReplies.get(session)
        if (calls === undefined) return
        for (const [callId, reply] of calls) {
          if (reply.claimedTurn === event.data.turn) calls.delete(callId)
        }
      }
    }, { global: true })
  }

  private releaseReply(session: Session, callId: ToolCallId, messageId: MessageId): void {
    const calls = this.queuedReplies.get(session)
    if (calls?.get(callId)?.messageId !== messageId) return
    calls.delete(callId)
  }

  private resolveLiveRoot(agent: Agent): Agent {
    const agents = this.ctx.get('agents')
    if (agents === undefined || agents.get(agent.id) !== agent) {
      throw new UserQuestionError(
        'human interaction requires the exact live calling agent when an agent is supplied',
        'CALLER_NOT_LIVE')
    }
    const roots = agents.roots()
    if (roots.includes(agent)) return agent
    const sessions = this.ctx.get('sessions')
    const visited = new Set<SessionId>([agent.session.id])
    let currentSession: Session | undefined = agent.session
    while (currentSession !== undefined) {
      const parentId: SessionId | undefined = currentSession.header.parentSession
      if (parentId === undefined || visited.has(parentId)) break
      visited.add(parentId)
      const parentAgent = agents.get(parentId)
      if (parentAgent !== undefined) {
        if (roots.includes(parentAgent)) return parentAgent
        currentSession = parentAgent.session
        continue
      }
      currentSession = sessions?.get(parentId)
    }
    throw new UserQuestionError(
      'human interaction is unavailable while the calling agent is owned by another live agent; '
      + "include the unresolved question or decision in the child agent's final result",
      'DELEGATED_CALLER')
  }

  private continued(agent: Agent): readonly PendingUserQuestion[] {
    const state = this.ctx.get('sessionProjections')?.stateOf(agent.session, 'userQuestions')
    return (state?.questions.active ?? []).filter(question => question.state === 'continued')
  }

  /** The Session that `id` was started from, read from the live Session or its Agent. */
  private parentSessionOf(id: SessionId): SessionId | undefined {
    const session = this.ctx.get('sessions')?.get(id) ?? this.ctx.get('agents')?.get(id)?.session
    return session?.header.parentSession
  }

  /**
   * List active in-flight `ask()` requests in ask order, optionally filtered to one Agent/Session and its descendants.
   * @param target - Optional root Agent or Session id whose pending questions (including child agents) to return.
   * @returns Detached snapshots of matching live in-flight question asks.
   */
  listPending(target?: Agent | SessionId): PendingUserQuestionRequestSnapshot[] {
    const filterSessionId: SessionId | undefined = typeof target === 'string'
      ? target
      : target?.session.id
    const out: PendingUserQuestionRequestSnapshot[] = []
    for (const entry of this.pending.values()) {
      if (entry.sessionId === undefined || entry.rootSessionId === undefined) continue
      if (filterSessionId !== undefined
        && entry.sessionId !== filterSessionId
        && entry.rootSessionId !== filterSessionId
        && !hasAncestor(entry.sessionId, filterSessionId, id => this.parentSessionOf(id))) {
        continue
      }
      out.push({
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        rootSessionId: entry.rootSessionId,
        questions: entry.questions.map(q => ({
          ...q,
          ...(q.options === undefined ? {} : { options: q.options.map(opt => ({ ...opt })) }),
        })),
        ...(entry.wait === undefined ? {} : { wait: { ...entry.wait } }),
      })
    }
    return out
  }

  /**
   * Settle one in-flight `ask()` request by id with single-consumption semantics, aborting other active answerers.
   * @param requestId - Identifier of the pending question ask from {@link listPending} or `user-questions/request`.
   * @param answer - Complete structured answer batch naming each question of the ask once.
   * @returns `true` when a matching in-flight request was settled; `false` when unknown or already settled.
   * @throws {UserQuestionError} `BAD_ANSWER` when `answer` does not name each question of the pending ask once.
   */
  resolvePending(requestId: string, answer: AskUserQuestionAnswer): boolean {
    const entry = this.pending.get(requestId)
    if (entry === undefined) return false
    validateAnswerBatch(requestId, entry.questions, answer)
    entry.resolve({
      answers: answer.answers.map(item => ({
        id: item.id,
        selected: [...item.selected],
        ...(item.custom === undefined ? {} : { custom: item.custom }),
      })),
    })
    return true
  }

  /**
   * Answer a continued question. The reply is steered into the agent as a
   * user message whose source names the call; that message is also the
   * record that closes the question in the projection.
   * @param agent - Live root agent for the owning Session.
   * @param callId - Continued question identity.
   * @param answer - Complete structured answer batch, one item per question of the call.
   * @returns Whether the question is still continued; an accepted reply stays
   *   queued until the agent admits its user message.
   * @throws {UserQuestionError} `BAD_ANSWER` when the batch does not name each
   *   question of the call exactly once, or `REPLY_QUEUED` when a reply is
   *   already waiting for admission.
   */
  @Remote
  answer(agent: Agent, callId: ToolCallId, answer: AskUserQuestionAnswer): boolean {
    const rootAgent = this.resolveLiveRoot(agent)
    const question = this.continued(rootAgent).find(item => item.callId === callId)
    if (question === undefined) return false
    const queued = this.queuedReplies.get(rootAgent.session)
    const matches = (message: UserMessage): boolean =>
      message.source.kind === 'user-question-reply' && message.source.callId === callId
    if (queued?.has(callId) || rootAgent.inbox.nextTurn.some(matches) || rootAgent.inbox.nextStep.some(matches)) {
      throw new UserQuestionError('a reply is already queued for this question', 'REPLY_QUEUED')
    }
    validateAnswerBatch(callId, question.questions, answer)
    const message = createUserMessage({
      source: { kind: 'user-question-reply', callId, outcome: 'answered' },
      content: [{
        type: 'text',
        text: JSON.stringify({
          kind: 'answer_to_pending_question', tool: 'ask_user_question', callId,
          questions: question.questions, answers: answer.answers,
        }),
      }],
    })
    const calls = queued ?? new Map<ToolCallId, QueuedReply>()
    calls.set(callId, { messageId: message.id })
    this.queuedReplies.set(rootAgent.session, calls)
    try {
      rootAgent.steer(message)
    } catch (error: unknown) {
      this.releaseReply(rootAgent.session, callId, message.id)
      throw error
    }
    return true
  }

  /**
   * Let one answer UI hold a live timed wait. Closing the stream releases its claim.
   * @param agent - Live root agent owning the question.
   * @param callId - Foreground tool call to attach to.
   * @param signal - Remote stream cancellation, including Client disconnect.
   * @returns One Host-computed remaining duration, or no frames once the wait ended.
   */
  @Remote({ mode: 'stream' })
  async *attachWait(agent: Agent, callId: ToolCallId, signal: AbortSignal): AsyncIterable<{ remainingMs: number }> {
    const rootAgent = this.resolveLiveRoot(agent)
    const wait = this.waits.get(rootAgent)?.get(callId)
    if (wait !== undefined) yield* wait.attach(signal)
  }

  /**
   * Foreground wait whose first settlement the Client decides: the Client
   * rejects with `ASK_TIMED_OUT` when its countdown ends, and this method maps
   * that code to the pending result.
   * @param request - Questions, live owner agent, and abort signal.
   * @param callId - Tool call identity the Client card is keyed by.
   * @param timeoutMs - Positive foreground wait in milliseconds.
   * @returns The answer when it arrives inside the window, otherwise a pending
   *   result, also when no connected Client claimed the request by the deadline.
   * @throws {UserQuestionError} `BAD_TIMEOUT` for a non-integer, non-positive,
   *   or oversized wait.
   */
  async askTimed(
    request: AskUserQuestionRequest & { agent: Agent },
    callId: ToolCallId,
    timeoutMs: number,
  ): Promise<TimedUserQuestionResult> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new UserQuestionError('timeout must fit a positive platform timer', 'BAD_TIMEOUT')
    }
    const rootAgent = this.resolveLiveRoot(request.agent)
    const calls = this.waits.get(rootAgent) ?? new Map<ToolCallId, TimedQuestionWait>()
    if (calls.has(callId)) throw new UserQuestionError('the question call already has a foreground wait', 'DUPLICATE_WAIT')
    const wait = new TimedQuestionWait(Date.now() + timeoutMs, request.signal,
      new UserQuestionError('ask_user_question timed out before the user answered', 'ASK_TIMED_OUT'))
    calls.set(callId, wait)
    this.waits.set(rootAgent, calls)
    try {
      try {
        return await this.ask({ ...request, agent: rootAgent, signal: wait.signal, wait: { callId, timed: true } })
      } catch (error) {
        if (wait.signal.aborted) throw wait.signal.reason
        if (error instanceof UserQuestionError && error.code === 'NO_PROVIDER') {
          await wait.done
          throw wait.signal.reason
        }
        throw error
      }
    } catch (error) {
      if (error instanceof UserQuestionError && error.code === 'ASK_TIMED_OUT') return { pending: true, callId }
      if (wait.signal.aborted) throw abortedQuestion(error)
      throw error
    } finally {
      wait.close(abortedQuestion())
      calls.delete(callId)
      if (calls.size === 0) this.waits.delete(rootAgent)
    }
  }

  /**
   * Ask the scoped answerer waterfall and wait for the user's answer.
   *
   * When a caller supplies a delegated child agent whose `parentSession` chain
   * reaches a live runtime root, the prompt routes to that root so the user
   * sees it inline inside the root Work Session.
   *
   * @param request Questions, owner agent, and abort signal.
   * @returns The answer chosen or typed by the human.
   * @throws {UserQuestionError} code `ASK_ABORTED` when the supplied signal
   *   is already or becomes aborted, `CALLER_NOT_LIVE` when a supplied agent
   *   is not the registry's exact live instance, or `DELEGATED_CALLER` when
   *   that live agent is owned by another agent without a live root ancestor.
   */
  async ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
    if (request.signal?.aborted) {
      throw abortedQuestion()
    }
    if (request.questions.length === 0) {
      throw new UserQuestionError('ask_user_question requires at least one question', 'EMPTY_QUESTIONS')
    }
    const agent = request.agent === undefined ? undefined : this.resolveLiveRoot(request.agent)
    // A presentation intent asserts two things the types cannot: that the
    // named approve label is one of this question's own options, and that a
    // plan-review carries the plan it is a review of. A UI honouring the
    // intent answers with that label, and shows that detail as the plan, so
    // either gap would put a choice the asker never offered — or an approval of
    // something invisible — in front of the user. Caught at the asker, where
    // the mistake is, rather than in each UI.
    for (const question of request.questions) {
      const intent = question.intent
      if (intent?.kind !== 'plan-review') continue
      if (!(question.options ?? []).some(option => option.label === intent.approve)) {
        throw new UserQuestionError(
          `question ${question.id} declares intent ${intent.kind} whose approve label `
          + `${JSON.stringify(intent.approve)} names none of its options`,
          'BAD_INTENT')
      }
      if (question.detail === undefined) {
        throw new UserQuestionError(
          `question ${question.id} declares intent ${intent.kind} without the detail it reviews`,
          'BAD_INTENT')
      }
    }
    const noAnswerer = () => Promise.reject(new UserQuestionError(
      'no user-questions answerer accepted the request',
      'NO_PROVIDER',
    ))
    const id = request.requestId !== undefined && !this.pending.has(request.requestId)
      ? request.requestId
      : randomUUID()
    const dispatchAbort = new AbortController()
    const onCallerAbort = (): void => { dispatchAbort.abort(request.signal?.reason) }
    request.signal?.addEventListener('abort', onCallerAbort, { once: true })

    const dispatchReq: AskUserQuestionRequestEvent = {
      ...request,
      requestId: id,
      signal: dispatchAbort.signal,
      ...(agent === undefined ? {} : { agent }),
      ...(request.agent !== undefined && agent !== undefined && request.agent !== agent
        ? { sourceSessionId: request.agent.session.id }
        : {}),
    }

    let settled = false
    let settledAnswer: AskUserQuestionAnswer | undefined
    let resolvePendingAnswer!: (answer: AskUserQuestionAnswer) => void
    const pendingAnswer = new Promise<AskUserQuestionAnswer>((resolve) => {
      resolvePendingAnswer = resolve
    })
    const finishAnswer = (answer: AskUserQuestionAnswer): AskUserQuestionAnswer => {
      if (!settled) {
        settled = true
        settledAnswer = answer
        this.pending.delete(id)
        const settledReason: UserQuestionSettledSignalReason = {
          kind: 'question-settled',
          requestId: id,
          answer,
        }
        if (!dispatchAbort.signal.aborted) dispatchAbort.abort(settledReason)
        resolvePendingAnswer(answer)
      }
      return settledAnswer ?? answer
    }

    this.pending.set(id, {
      requestId: id,
      ...(request.agent === undefined ? {} : { sessionId: request.agent.session.id }),
      ...(agent === undefined ? {} : { rootSessionId: agent.session.id }),
      questions: request.questions,
      ...(request.wait === undefined ? {} : { wait: request.wait }),
      resolve: (answer) => { finishAnswer(answer) },
    })

    const rawWaterfall = Promise.resolve().then(() => (
      agent === undefined
        ? this.ctx.waterfall('user-questions/request', dispatchReq, noAnswerer)
        : this.ctx.waterfall(scopeTarget(agent, agent), 'user-questions/request', dispatchReq, noAnswerer)
    ))
    const waterfallOutcome = rawWaterfall.then(
      answer => finishAnswer(answer),
      (error: unknown): Promise<AskUserQuestionAnswer> => {
        if (settledAnswer !== undefined) return Promise.resolve(settledAnswer)
        const settledElsewhere = settledUserQuestionAnswerOf(dispatchAbort.signal.reason)
        if (settledElsewhere !== undefined) {
          return Promise.resolve(finishAnswer(settledElsewhere))
        }
        settled = true
        this.pending.delete(id)
        if (!dispatchAbort.signal.aborted) dispatchAbort.abort(error)
        const restored = restoreUserQuestionError(error)
        if (restored instanceof UserQuestionError) {
          return Promise.reject(restored)
        }
        if (request.signal?.aborted) {
          return Promise.reject(abortedQuestion(error))
        }
        return rawWaterfall
      },
    )

    try {
      return await Promise.race([pendingAnswer, waterfallOutcome])
    } finally {
      this.pending.delete(id)
      request.signal?.removeEventListener('abort', onCallerAbort)
      if (!dispatchAbort.signal.aborted) dispatchAbort.abort()
    }
  }
}

export default UserQuestionService
