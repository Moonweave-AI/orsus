/**
 * Vocabulary of the trace graders: event references, typed findings per grader, and the ports through which the
 * graders read data that no Session event carries.
 * @module @moonweaveai/cantilune-experimental-bench/traces/types
 */

import type { FeedbackVerdict } from '@moonweaveai/cantilune-experimental-intervention/types'
import type { SessionEvent } from '@moonweaveai/cantilune-session'

/** Name of one deterministic trace grader. */
export type TraceGrader = 'loop' | 'repeated-failure' | 'cost' | 'approvals' | 'interruption' | 'silent-ticks'

/** Points at one event of one recorded Session. */
export interface EventRef {
  /** Session that holds the event. */
  readonly sessionId: string
  /** `seq` of the event inside that Session. */
  readonly seq: number
}

/** Fields every finding carries. */
export interface FindingBase {
  /** Session the finding rests on. */
  readonly sessionId: string
  /** One sentence that names what was found, with the measured values; it holds no Host path. */
  readonly summary: string
  /** Events the finding rests on, in `seq` order; bounded by `maxEventRefs`. */
  readonly refs: readonly EventRef[]
}

/** The same tool call, or a cycle of tool calls, repeated past the configured count. */
export interface LoopFinding extends FindingBase {
  readonly grader: 'loop'
  /** `repeat` is one call repeated back to back; `cycle` is a sequence of distinct calls that repeats. */
  readonly kind: 'repeat' | 'cycle'
  /** Tool names of one period, in call order; one name for `repeat`. */
  readonly tools: readonly string[]
  /** Number of times the period occurs back to back. */
  readonly repetitions: number
}

/** The same tool failed repeatedly without a success in between. */
export interface RepeatedFailureFinding extends FindingBase {
  readonly grader: 'repeated-failure'
  /** Tool that kept failing. */
  readonly tool: string
  /** Failures in the run. */
  readonly failures: number
  /** Error code of the last failure, or `undefined` when the result carried none. */
  readonly errorCode: string | undefined
}

/** Cost of the Session above the configured limit. */
export interface CostFinding extends FindingBase {
  readonly grader: 'cost'
  /** Model usage cost in USD, from the logged assistant messages. */
  readonly modelUsd: number
  /** Media spend in USD, from the media service; 0 when no source is wired. */
  readonly mediaUsd: number
  /** Sum of both. */
  readonly totalUsd: number
  /** Configured limit in USD. */
  readonly limitUsd: number
}

/** Approvals asked of a human above the configured count, for the whole Session or for one action class. */
export interface ApprovalFinding extends FindingBase {
  readonly grader: 'approvals'
  /** `task` counts every approval of the Session; `class` counts the approvals of one action class. */
  readonly scope: 'task' | 'class'
  /** Action class of a `class` finding; absent for `task`. */
  readonly actionClass?: string | undefined
  /** Approvals asked. */
  readonly asked: number
  /** Approvals that ended `allowed-once`. */
  readonly allowed: number
  /** Configured limit. */
  readonly limit: number
}

/** A delivered notification the human dismissed or rated unhelpful. */
export interface InterruptionFinding extends FindingBase {
  readonly grader: 'interruption'
  /** Notification title as sent. */
  readonly title: string
  /** The rating the human gave. */
  readonly verdict: FeedbackVerdict
}

/** The share of silent heartbeat ticks outside the configured bounds. */
export interface SilentTickFinding extends FindingBase {
  readonly grader: 'silent-ticks'
  /** `too-silent`: above the maximum; `too-noisy`: below the minimum. */
  readonly direction: 'too-silent' | 'too-noisy'
  /** Ticks that ended `nothing-to-report`. */
  readonly silent: number
  /** All ticks of the Session. */
  readonly total: number
  /** `silent / total`. */
  readonly ratio: number
}

/** A finding of any deterministic grader. */
export type TraceFinding =
  | LoopFinding
  | RepeatedFailureFinding
  | CostFinding
  | ApprovalFinding
  | InterruptionFinding
  | SilentTickFinding

/** A recorded Session as the graders read it. */
export interface SessionTrace {
  /** Session id. */
  readonly sessionId: string
  /** The complete raw event log, in `seq` order. */
  readonly events: readonly SessionEvent[]
}

/** Reads recorded Sessions; the production reader is {@link sessionQueryReader}. */
export interface TraceSessionSource {
  /**
   * Read one Session log.
   * @param sessionId - Session to read.
   * @returns the complete raw event log.
   * @throws when the Session cannot be read or fails replay validation.
   */
  read(sessionId: string): Promise<SessionTrace>
}

/** Total media spend of a Session; `ctx.media` satisfies it. */
export interface MediaSpendSource {
  /**
   * Sum the cost of the succeeded media jobs of one Session.
   * @param sessionId - Session to total.
   * @returns micros of one US dollar.
   */
  spendMicros(sessionId: string): number
}

/** One delivered notification as a `notify` tool call recorded it. */
export interface DeliveredNotification {
  /** Session that sent it. */
  readonly sessionId: string
  /** Title the model sent. */
  readonly title: string
  /** Body the model sent. */
  readonly body: string
  /** Epoch milliseconds of the tool result. */
  readonly at: number
}

/** Looks up the human's rating of a delivered notification; the intervention service stores ratings by notification id. */
export interface NotificationFeedbackSource {
  /**
   * Find the rating of one delivered notification.
   * @param notification - the delivery read from the Session log.
   * @returns the rating, or `undefined` when the human has not rated it or no stored record matches.
   */
  verdictOf(notification: DeliveredNotification): FeedbackVerdict | undefined
}

/** Names the action class of an approval from the tool and arguments it asked about. */
export type ApprovalClassifier = (toolName: string, args: unknown) => string
