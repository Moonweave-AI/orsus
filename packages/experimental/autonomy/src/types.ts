/**
 * Autonomy vocabulary: classification results, per-session turn context, the
 * inbox port, and the `ctx.autonomy` service. Action classes and levels are
 * owned by the resident package and re-exported unchanged.
 * @module @moonweaveai/dsh-experimental-autonomy/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type {
  ActionClass, AutonomyLevel, Charter, DutyId, ResidentId,
} from '@moonweaveai/dsh-experimental-resident/types'

export { ACTION_CLASSES } from '@moonweaveai/dsh-experimental-resident/types'
export type { ActionClass, AutonomyLevel, DutyId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'

/** Id of an inbox draft that holds an action the effective level did not allow to run. */
export type AutonomyDraftId = Branded<'AutonomyDraftId'>

/**
 * Brand a draft id returned by an inbox provider.
 * @param value - id string minted by the inbox.
 * @returns the same string with its compile-time brand.
 */
export function AutonomyDraftId(value: string): AutonomyDraftId {
  return value as AutonomyDraftId
}

/**
 * Trust of the input that started or continued a turn. Spelled like the duty
 * package's trigger trust so a duty can pass its event trust unchanged.
 */
export type InputTrust = 'verified' | 'internal' | 'untrusted'

/** Why a call is rejected before any level applies. */
export interface ScopeViolation {
  readonly kind: 'scope-violation'
  /** Class the call would have had inside its scope. */
  readonly actionClass: ActionClass
  /** What lies outside the permitted scope, for the tool error text. */
  readonly reason: string
}

/** The class of a call, or a scope violation that no level can override. */
export type ActionClassification =
  | { readonly kind: 'class'; readonly actionClass: ActionClass }
  | ScopeViolation

/** What a classifier sees of one call. */
export interface ClassifierCall {
  /** Registered tool name. */
  readonly toolName: string
  /** Parsed, losslessly serializable model arguments. */
  readonly input: unknown
  /** Absolute directories file writes and shell working directories may touch. */
  readonly writeRoots: readonly string[]
}

/**
 * Dynamic classification, for example the class an MCP server declares in the
 * app center.
 * @param call - the call to classify.
 * @returns a classification, or undefined to defer to the next classifier.
 */
export type ToolClassifier = (call: ClassifierCall) => ActionClassification | undefined

/**
 * Directories a resident may write in addition to the built-in task worktree.
 * @param agent - the calling resident Agent.
 * @param charter - the resident's current charter.
 * @returns absolute directory paths.
 */
export type WriteScopeResolver = (agent: Agent, charter: Charter) => readonly string[]

/** Per-turn limits a duty or task places under the charter. */
export interface TurnAutonomy {
  /** The duty the turn runs for. */
  readonly duty?: { readonly id: DutyId; readonly autonomy: AutonomyLevel } | undefined
  /** A task-level cap, applied like the duty level. */
  readonly taskOverride?: AutonomyLevel | undefined
}

/** The levels that produced one effective level. */
export interface AutonomyEvaluation {
  /** Resident the Session belongs to. */
  readonly residentId: ResidentId
  /** Duty of the current turn, when bound. */
  readonly dutyId?: DutyId | undefined
  /** Result of classification. */
  readonly classification: ActionClassification
  /** `charter.autonomy[class]`. */
  readonly charterLevel: AutonomyLevel
  /** Duty level, when a duty is bound. */
  readonly dutyLevel?: AutonomyLevel | undefined
  /** Task override, when bound. */
  readonly taskLevel?: AutonomyLevel | undefined
  /** Whether untrusted input capped the level. */
  readonly untrusted: boolean
  /** `min` of the defined levels, capped at 1 while untrusted. */
  readonly effectiveLevel: AutonomyLevel
}

/** An out-of-level call, as handed to the inbox. */
export interface AutonomyActionRecord {
  /** Resident that attempted the call. */
  readonly residentId: ResidentId
  /** Calling Session. */
  readonly session: SessionId
  /** Duty of the current turn, when bound. */
  readonly dutyId?: DutyId | undefined
  /** Tool name. */
  readonly toolName: string
  /** Class the call resolved to. */
  readonly actionClass: ActionClass
  /** Level that applied. */
  readonly level: AutonomyLevel
  /** The model's arguments, kept so a human can run or edit the action. */
  readonly arguments: unknown
  /** Whether untrusted input capped the level. */
  readonly untrusted: boolean
}

/** An L3 call and what happened to it. */
export interface AutonomyActionReport extends AutonomyActionRecord {
  /** Whether the call failed. */
  readonly isError: boolean
}

/**
 * Inbox operations autonomy consumes. The human-inbox package provides them
 * through {@link AutonomyService.registerInbox}.
 */
export interface AutonomyInboxPort {
  /**
   * Store an action that did not run as an inbox draft.
   * @param record - the attempted action.
   * @returns the draft id the tool result reports to the model.
   */
  postDraft(record: AutonomyActionRecord): Promise<AutonomyDraftId>
  /**
   * Tell the humans about an action that ran at L3.
   * @param report - the action and its outcome.
   * @returns after the report is stored.
   */
  postReport(report: AutonomyActionReport): Promise<void>
}

/** Action-class classification, turn context, and the inbox seam for resident Agents. */
export interface AutonomyService {
  /**
   * Declare the class of a tool by name.
   * @param toolName - registered tool name.
   * @param actionClass - class the tool belongs to.
   * @returns an idempotent disposer that removes this declaration if it is current.
   */
  declare(toolName: string, actionClass: ActionClass): () => void
  /**
   * Add a dynamic classifier; the latest registration is asked first.
   * @param classifier - the classifier.
   * @returns an idempotent disposer for this registration.
   */
  registerClassifier(classifier: ToolClassifier): () => void
  /**
   * Add directories beyond the task worktree that residents may write.
   * @param resolver - maps a Session and charter to directories.
   * @returns an idempotent disposer for this registration.
   */
  registerWriteScope(resolver: WriteScopeResolver): () => void
  /**
   * Provide the inbox operations; at most one provider is active.
   * @param port - the inbox operations.
   * @returns an idempotent disposer for this provider registration.
   * @throws AutonomyInboxConflict when a provider is already registered.
   */
  registerInbox(port: AutonomyInboxPort): () => void
  /**
   * Classify one call in the context of a Session.
   * @param agent - calling Agent, for write scope lookup.
   * @param toolName - registered tool name.
   * @param input - parsed model arguments.
   * @param charter - the calling resident's charter.
   * @returns the class, or the scope violation.
   */
  classify(agent: Agent, toolName: string, input: unknown, charter: Charter): ActionClassification
  /**
   * Bind the duty and task limits of the Session's current turn.
   * @param session - the resident Session.
   * @param turn - limits for the turn, or undefined to clear them.
   */
  bindTurn(session: SessionId, turn: TurnAutonomy | undefined): void
  /**
   * Record the trust of an input the Session received. An untrusted input
   * caps the effective level at 1 until a verified input arrives; an internal
   * input changes nothing.
   * @param session - the resident Session.
   * @param trust - trust of the input.
   */
  noteInput(session: SessionId, trust: InputTrust): void
  /**
   * Compute the effective level of one call.
   * @param agent - calling Agent.
   * @param toolName - registered tool name.
   * @param input - parsed model arguments.
   * @param charter - the calling resident's charter.
   * @returns every level that went into the result.
   */
  evaluate(agent: Agent, toolName: string, input: unknown, charter: Charter): AutonomyEvaluation
  /**
   * The registered inbox operations.
   * @returns the port, or undefined when no provider is registered.
   */
  inbox(): AutonomyInboxPort | undefined
}
