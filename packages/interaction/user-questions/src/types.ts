/** Client-safe question, answer, and event types. @module @moonweaveai/orsus-user-questions/types */

import type { Scoped } from '@moonweaveai/orsus-scope'
import type { Agent } from '@moonweaveai/orsus-agent/types'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-session-projection/types'

/** One selectable answer offered to the user. */
export interface AskUserQuestionOption {
  /** User-facing label. */
  label: string
  /** Optional extra context rendered by capable UIs. */
  description?: string
}

/**
 * A caller-declared presentation intent: the question IS this kind of
 * decision, so a UI that recognises the tag may present it as such instead of as a
 * generic option list. Tagged so further intents can be added; a UI that does
 * not know a tag renders the generic flow, and the answer encoding is identical
 * either way — an intent changes presentation only, never the protocol.
 */
export type AskUserQuestionIntent = {
  /**
   * Consent for Computer Use to control one application. A UI that knows the tag words the question, its detail and
   * its options in the reader's language; each option keeps its label as the value that is answered.
   */
  kind: 'app-access'
  /** Application name. */
  app: string
  /** Where the application's executable is. */
  path: string
  /** Whether the reply that asks may also be allowed all applications. */
  allApps: boolean
  /** The delegated agent the access is for, when the question comes from one. */
  delegate?: string
} | {
  /** A plan submitted for review: `detail` is the plan markdown `ask()` requires, and the decision approves or declines it. */
  kind: 'plan-review'
  /**
   * The option label that approves the plan; every other option declines it.
   * Named rather than positional so no UI infers the verdict from option order.
   * An `approve` naming no option of its own question is rejected at `ask()`.
   */
  approve: string
  /** Logged tool invocation whose arguments contain the reviewed plan. */
  callId?: ToolCallId
}

/** One question in a user-questions request. */
export interface AskUserQuestionItem {
  /** Stable caller-provided question id, echoed in the answer. */
  id: string
  /** The question to display. */
  question: string
  /** Optional supporting detail rendered with the question but kept out of option labels. */
  detail?: string
  /** Optional short heading/group label. */
  header?: string
  /** Optional choices the UI can render as a menu. */
  options?: AskUserQuestionOption[]
  /** Whether more than one option may be selected. Defaults to single-select. */
  multiSelect?: boolean
  /** Optional presentation intent for capable UIs; absent asks for the generic option list. */
  intent?: AskUserQuestionIntent
}

/** Answer to one question. */
export interface AskUserQuestionAnswerItem {
  /** The answered question id. */
  id: string
  /** Selected option labels. May accompany custom text for a multi-select question. */
  selected: string[]
  /** Optional free-text "Other" answer. */
  custom?: string
}

/** The human's answer. */
export interface AskUserQuestionAnswer {
  /** Structured answers keyed by question id. */
  answers: AskUserQuestionAnswerItem[]
}

/** `open` while the tool call may still return the answer; `continued` once the answer can only arrive as a new turn. */
export type UserQuestionState = 'open' | 'continued'

/** One unanswered timed `ask_user_question` call reconstructed from the Session log. */
export interface PendingUserQuestion {
  readonly callId: ToolCallId
  readonly questions: readonly AskUserQuestionItem[]
  readonly state: UserQuestionState
}

/**
 * One timed `ask_user_question` call and the answers it settled with: the
 * batch its own result carried when the user answered inside the window,
 * otherwise the batch its late reply carried, because that call's own result
 * recorded the timeout. A transcript row reads what the user finally answered
 * from here, and only a call listed here was a timed one.
 */
export interface SettledUserQuestion {
  /** The settled call. */
  readonly callId: ToolCallId
  /** The recorded batch, one entry per question; empty when the late reply carried none. */
  readonly answers: readonly AskUserQuestionAnswerItem[]
}

/**
 * Both halves of one Session's timed `ask_user_question` state, as every
 * Client reads them. A call made while the blocking legacy tool was in
 * effect appears in neither half.
 */
export interface UserQuestionProjectionView {
  /** Calls that can still take an answer, in ask order. */
  readonly active: readonly PendingUserQuestion[]
  /** Calls an answer settled, in settlement order. */
  readonly settled: readonly SettledUserQuestion[]
}

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /**
     * Late reply to a continued `ask_user_question` call, steered into the
     * agent by `orsus-user-questions` as an answer batch. Closing a question
     * panel persists no reply. Readers preserve this message without the
     * producer; only the `userQuestions` projection reads the kind to close
     * the question and record its answers.
     * @persistenceAttribution
     */
    'user-question-reply': { kind: 'user-question-reply'; callId: ToolCallId; outcome: 'answered' }
  }
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionMap {
    /** Timed questions that remain answerable in this Session, and the ones a late reply settled. */
    userQuestions: UserQuestionProjectionView
  }
}

/** Client-safe payload declared for the user-question answerer waterfall. */
export interface AskUserQuestionRequestEvent {
  /** Questions to display. */
  questions: AskUserQuestionItem[]
  /** Agent identity projected to the corresponding Client Context in transit. */
  agent?: Agent
  /** Service-issued identifier for this pending question ask. */
  requestId?: string
  /** Originating child Session id when routed up the `parentSession` chain to a root Agent. */
  sourceSessionId?: SessionId
  /** Cancellation lifetime of the pending request. */
  signal?: AbortSignal
  /**
   * Tool call the Client card is keyed by. Timed answerers attach to the
   * business wait stream before starting their local countdown.
   */
  wait?: {
    /** Tool call the Client card is keyed by. */
    callId: ToolCallId
    /** True for a foreground wait that requires a Client claim; absent for indefinite waits. */
    timed?: boolean
  }
}

/** Detached snapshot of one live in-flight `UserQuestionService.ask()` call. */
export interface PendingUserQuestionRequestSnapshot {
  /** Service-issued identifier for this pending question ask. */
  readonly requestId: string
  /** Originating Session whose tool call or consent check is waiting. */
  readonly sessionId: SessionId
  /** Live root Session that owns the interactive conversation surface. */
  readonly rootSessionId: SessionId
  /** Questions presented in this ask batch. */
  readonly questions: readonly AskUserQuestionItem[]
  /** Optional foreground tool call correlation when supplied by `askTimed` or a tool caller. */
  readonly wait?: {
    readonly callId: ToolCallId
    readonly timed?: boolean
  }
}

/** Abort reason stamped onto `AskUserQuestionRequestEvent.signal` when settled via an answerer or `resolvePending`. */
export interface UserQuestionSettledSignalReason {
  readonly kind: 'question-settled'
  readonly requestId: string
  readonly answer: AskUserQuestionAnswer
}

/**
 * Extract the settled answer when an `AskUserQuestionRequestEvent.signal` aborted because the question was answered.
 * Returns `undefined` when the abort was a timeout or caller cancellation rather than an accepted answer.
 * @param reason - `AbortSignal.reason` read from `AskUserQuestionRequestEvent.signal`.
 * @returns settled answer batch, or `undefined` when not settled with an answer.
 */
export function settledUserQuestionAnswerOf(reason: unknown): AskUserQuestionAnswer | undefined {
  if (typeof reason !== 'object' || reason === null || !('kind' in reason) || reason.kind !== 'question-settled') {
    return undefined
  }
  const answer = 'answer' in reason ? reason.answer : undefined
  if (typeof answer !== 'object' || answer === null || !('answers' in answer) || !Array.isArray(answer.answers)) {
    return undefined
  }
  return answer as AskUserQuestionAnswer
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Ask composed answerers for structured user input. Return an answer to
     * claim the request or call `next()` to delegate. Scope-filtered dispatch
     * (`@moonweaveai/orsus-scope`): agent-scoped listeners receive only that agent.
     * @param request - pending user-question request.
     * @mode waterfall
     */
    'user-questions/request'(
      this: Scoped<Agent>,
      request: AskUserQuestionRequestEvent,
      next: () => Promise<AskUserQuestionAnswer>,
    ): Promise<AskUserQuestionAnswer>
  }
}
