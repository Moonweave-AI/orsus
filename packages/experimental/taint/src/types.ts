/**
 * Taint vocabulary: trust levels, sink classes, the `ctx.taint` service, and the Session record it writes.
 * Contains only types and declaration merges.
 * @module @moonweaveai/orsus-experimental-taint/types
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session } from '@moonweaveai/orsus-session'
import type { ToolDefinition, ToolEffect, ToolExecution } from '@moonweaveai/orsus-tools'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { SINK_CLASSES, SINK_POLICIES, TAINT_LEVELS, TAINT_REASONS } from './vocabulary.ts'

/** Trust of influence on the model, from `verified` (clean) to `untrusted`. Same spelling as the autonomy input trust. */
export type TaintLevel = (typeof TAINT_LEVELS)[number]

/** A sensitive operation class that taint gates. */
export type SinkClass = (typeof SINK_CLASSES)[number]

/** What a sink call does while the turn carries untrusted influence. */
export type SinkPolicy = (typeof SINK_POLICIES)[number]

/** Why an observation lowered the taint level. */
export type TaintReason = (typeof TAINT_REASONS)[number]

/** Where the current taint level came from. Names a message source or a tool, never content. */
export interface TaintCause {
  /** `message` for an admitted user message, `tool-result` for a labeled tool result. */
  readonly kind: 'message' | 'tool-result'
  /** Message source kind, or tool name. */
  readonly ref: string
  /** Session sequence number of the event that lowered the level. */
  readonly seq: number
}

/** Taint of one Session, folded from its log. A level below `verified` always has a cause. */
export type TaintState =
  | {
    /** No input below `verified` since the last human-verified input. */
    readonly level: 'verified'
    /** Always null while clean. */
    readonly cause: null
    /** The next message opens another job and clears nothing. */
    readonly jobStart?: true | undefined
  }
  | {
    /** Lowest trust that influenced the model since the last human-verified input. */
    readonly level: 'internal' | 'untrusted'
    /** The event that set the level. */
    readonly cause: TaintCause
    /** The next message opens another job and clears nothing. */
    readonly jobStart?: true | undefined
  }

/** Payload of the `plugin:taint/observed` Session record. */
export interface TaintObservedRecord {
  /** Trust the observed input carries; only a level below `verified` is recorded. */
  readonly trust: Exclude<TaintLevel, 'verified'>
  /** Tool whose result carried the label. */
  readonly tool: string
  /** Model-requested call id of that tool call. */
  readonly callId: string
  /** Which rule produced the label. */
  readonly reason: TaintReason
}

declare module '@moonweaveai/orsus-session/types' {
  interface PluginRecordMap {
    /** A tool result or producer lowered the Session's taint level; the record carries labels, never content. */
    'plugin:taint/observed': TaintObservedRecord
  }
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionStateMap {
    taint: TaintState
  }
}

/** What a sink classifier sees of one call. */
export interface SinkCall {
  /** Agent making the call; its Session carries the state a classifier or labeler may scope to. */
  readonly agent: Agent
  /** Model-requested call id. */
  readonly callId: ToolExecution['callId']
  /** Registered tool name. */
  readonly toolName: string
  /** Parsed model arguments. */
  readonly input: unknown
  /** The definition the calling Agent resolves for `toolName`. */
  readonly tool: Readonly<ToolDefinition> | undefined
  /** Effect the tool's provider attested for this call, when attested. */
  readonly effect: ToolEffect | undefined
}

/**
 * Classify a call. A plugin classifies its own tools through `registerSinkClassifier`: it answers a sink class for a
 * sensitive call, `routine` for a call that stays local or reads, and undefined for a tool it does not own.
 * @param call - the call to classify.
 * @returns the sink class, `routine` for a call that needs no decision under taint, or undefined to defer to the next classifier.
 */
export type SinkClassifier = (call: SinkCall) => SinkClass | 'routine' | undefined

/** What a sink describer produces: the action as it reads in an approval question, in each shipped locale. */
export interface SinkDescription {
  /** English noun phrase, such as `Clicking in the agent's desktop`. */
  readonly en: string
  /** Chinese noun phrase for the same action. */
  readonly zh: string
  /** Sentence, in each shipped locale, appended to the approval question: what approving this call also permits. */
  readonly approvalScope?: { readonly en: string; readonly zh: string } | undefined
}

/**
 * Describe a sink call for the approval question.
 * @param call - the call that is a sink.
 * @param sink - the sink class the call was classified as.
 * @returns the action description, or undefined to defer to the next describer and then to the tool name with its sink class.
 */
export type SinkDescriber = (call: SinkCall, sink: SinkClass) => SinkDescription | undefined

/** What a result labeler sees of one finished call. */
export interface ResultCall extends SinkCall {
  /** Whether the call failed. */
  readonly isError: boolean
  /** Canonical value of a successful call; absent for a failure. */
  readonly value: JsonValue | undefined
}

/**
 * Label a tool result.
 * @param call - the finished call.
 * @returns the trust of the result, or undefined to defer to the next labeler.
 */
export type ResultLabeler = (call: ResultCall) => TaintLevel | undefined

/** One input a producer reports to {@link TaintService.observe}. */
export interface TaintObservation {
  /** Trust the input carries. */
  readonly trust: TaintLevel
  /** Tool or producer name that supplied it. */
  readonly tool: string
  /** Call id the input arrived with. */
  readonly callId: string
  /** Rule that produced the label. */
  readonly reason: TaintReason
}

/** Outcome of the sink decision for one call. */
export type SinkVerdict =
  | { readonly kind: 'pass' }
  | { readonly kind: 'sink'; readonly sink: SinkClass; readonly policy: SinkPolicy }

/** Per-Session taint state and sink decisions. */
export interface TaintService {
  /**
   * Read the taint of a Session.
   * @param session - the Session.
   * @returns the lowest trust that influenced the model since the last human-verified input.
   */
  stateOf(session: Session): TaintState
  /**
   * Whether the Session carries untrusted influence.
   * @param session - the Session.
   * @returns true while the level is `untrusted`.
   */
  isTainted(session: Session): boolean
  /**
   * Report an input a producer labeled. Lowers the level when the label is lower; never raises it.
   * @param session - the Session the input reached.
   * @param observation - label, source tool, call id, and rule.
   * @returns true when the level was lowered.
   */
  observe(session: Session, observation: TaintObservation): boolean
  /**
   * Read the label that arguments of a call carried when the call was admitted.
   * @param exec - the execution the call ran under.
   * @returns the level, or undefined when the call was not seen by the gate.
   */
  labelOf(exec: ToolExecution): TaintLevel | undefined
  /**
   * Trust an agent-bus producer stamps on an outgoing envelope so the recipient inherits the sender's taint.
   * @param session - the sending Session.
   * @returns `untrusted` when the sender carries untrusted influence, otherwise `internal`.
   */
  envelopeTrust(session: Session): 'internal' | 'untrusted'
  /**
   * Decide whether a call is a sink and what its policy is under the current taint.
   * @param exec - the pending call.
   * @returns `pass` when the call is not a sink or the Session is not tainted.
   */
  verdictOf(exec: ToolExecution): SinkVerdict
  /**
   * Add a sink classifier, asked before configured rules.
   * @param classifier - the classifier.
   * @returns a disposer that removes it.
   */
  registerSinkClassifier(classifier: SinkClassifier): () => void
  /**
   * Add a describer that names a sink call's action in the approval question.
   * @param describer - the describer.
   * @returns a disposer that removes it.
   */
  registerSinkDescriber(describer: SinkDescriber): () => void
  /**
   * Add a result labeler, asked before configured rules.
   * @param labeler - the labeler.
   * @returns a disposer that removes it.
   */
  registerResultLabeler(labeler: ResultLabeler): () => void
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Per-Session taint state and sink decisions. */
    taint: TaintService
  }
}
