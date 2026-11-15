/**
 * Autonomy vocabulary: classification results, per-session turn context, the
 * inbox port, and the `ctx.autonomy` service. Action classes and levels are
 * owned by the resident package and re-exported unchanged.
 * @module @moonweaveai/dsh-experimental-autonomy/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { Session, SessionId } from '@moonweaveai/dsh-session'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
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
  /** Absolute directories used to classify proposed file and shell actions. */
  readonly writeRoots: readonly string[]
  /** Resident whose charter governs the call. */
  readonly residentId: ResidentId
  /**
   * The definition the calling Agent resolves for `toolName`, when the caller looked it up.
   * Classifiers read fields such as `mcpServer` from it instead of parsing the name.
   */
  readonly tool?: Readonly<ToolDefinition> | undefined
}

/**
 * Dynamic classification, for example the class an MCP server declares in the
 * app center.
 * @param call - the call to classify.
 * @returns a classification, or undefined to defer to the next classifier.
 */
export type ToolClassifier = (call: ClassifierCall) => ActionClassification | undefined

/**
 * Additional directories for lexical classification of draft actions.
 * @param agent - the calling resident Agent.
 * @param charter - the resident's current charter.
 * @returns absolute directory paths.
 */
export type WriteScopeResolver = (agent: Agent, charter: Charter) => readonly string[]

declare const autonomyTurnTokenBrand: unique symbol

/** Process-local identity of one live committed Session turn. */
export type AutonomyTurnToken = symbol & { readonly [autonomyTurnTokenBrand]: true }

/** Per-turn limits a duty or task places under the charter. */
export interface TurnAutonomy {
  /** The duty the turn runs for. */
  readonly duty?: { readonly id: DutyId; readonly autonomy: AutonomyLevel } | undefined
  /** A task-level cap, applied like the duty level. */
  readonly taskOverride?: AutonomyLevel | undefined
}

/** Input to {@link AutonomyService.decideExternal}. */
export interface ExternalAutonomyInput {
  /** Class the action belongs to. External automation calls use `external-send`. */
  readonly actionClass: ActionClass
  /** Trust of the event that requested the action. */
  readonly trust: InputTrust
  /** The authorizer already approved this exact action set. */
  readonly standingApproval: boolean
  /** An inbox approval for this attempt was just accepted. */
  readonly freshApproval: boolean
  /** Charter level for the class, when the authorizer is a resident. Absent uses the policy cap. */
  readonly authorizerLevel?: AutonomyLevel | undefined
}

/** Result of {@link AutonomyService.decideExternal}. */
export interface ExternalAutonomyDecision {
  readonly outcome: 'allow' | 'approval' | 'deny'
  readonly detail?: string | undefined
}

/** Ceilings a producer asks to install on the next turn of a Session. */
export interface TriggerLimitInput {
  readonly dutyId: DutyId
  readonly dutyAutonomy: AutonomyLevel
  readonly autonomyCap: AutonomyLevel
  readonly budgetCap: number
}

/** The levels that produced one effective level. */
export interface AutonomyEvaluation {
  /** Whether the exact Session is live and its current turn state is fully observed. */
  readonly available: boolean
  /** Current producer state. A changed token invalidates pending approval. */
  readonly authority?: symbol | undefined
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
  /** Level 1 when a persistent cap applies to the resident, for example one stored for the watchdog. */
  readonly capLevel?: AutonomyLevel | undefined
  /** Whether untrusted input capped the level. */
  readonly untrusted: boolean
  /** Zero when unavailable. Otherwise the lowest defined level, including the persistent cap, capped at 1 while untrusted. */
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
   * Report an L3 action whose tool body was entered. A rejection is surfaced
   * to the model alongside the tool result because the effect may have happened.
   * @param record - the invoked action.
   */
  postReport(record: AutonomyActionRecord): Promise<void>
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
   * Add directories beyond the task worktree to draft classification.
   * @param resolver - maps a Session and charter to directories.
   * @returns an idempotent disposer for this registration.
   */
  registerWriteScope(resolver: WriteScopeResolver): () => void
  /**
   * Register one exact definition whose body only observes local state. The
   * provider must perform its own read authorization and must not launch code,
   * write, or contact an external endpoint through this definition.
   * @param tool - the same definition registered with the tool runtime.
   * @returns an idempotent disposer for this registration.
   * @throws TypeError when the definition lacks an own execution function.
   */
  registerReadTool(tool: Readonly<ToolDefinition>): () => void
  /**
   * Read the current identity of a registered read tool.
   * @param tool - the exact definition resolved by the tool runtime.
   * @returns the process-local registration identity, if present.
   */
  readToolLease(tool: Readonly<ToolDefinition>): symbol | undefined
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
   * @param tool - the definition the Agent resolves for the name, when known.
   * @returns the class, or the scope violation.
   */
  classify(agent: Agent, toolName: string, input: unknown, charter: Charter, tool?: Readonly<ToolDefinition>): ActionClassification
  /**
   * Capture the current turn before starting a producer operation that can wait.
   * @param session - exact live Session that owns the input.
   * @returns the committed live turn's token, if a turn is open.
   */
  turnToken(session: Session): AutonomyTurnToken | undefined
  /**
   * Bind duty and task limits and reset input trust within the captured turn.
   * @param session - exact live Session that owns the turn.
   * @param token - token captured by the producer before it could wait.
   * @param limits - current duty and task limits, or undefined to clear them.
   * @returns whether the update was accepted for the current turn.
   */
  bindTurn(session: Session, token: AutonomyTurnToken, limits: TurnAutonomy | undefined): boolean
  /**
   * Record trust authenticated by the current Host producer. Unknown and
   * untrusted input cap the effective level at L1. Internal input preserves
   * the cap and only a verified input lifts it.
   * @param session - exact live Session that claimed the input.
   * @param token - token captured by the producer before it could wait.
   * @param trust - the producer's trust decision.
   * @returns whether the update was accepted for the current turn.
   */
  noteInput(session: Session, token: AutonomyTurnToken, trust: InputTrust): boolean
  /**
   * Compute the effective level of one call.
   * @param agent - calling Agent.
   * @param toolName - registered tool name.
   * @param input - parsed model arguments.
   * @param charter - the calling resident's charter.
   * @param readTool - whether a live lease attests the exact resolved definition as read-only.
   * @param tool - the definition the Agent resolves for the name, when known.
   * @returns every level that went into the result.
   */
  evaluate(
    agent: Agent, toolName: string, input: unknown, charter: Charter, readTool?: boolean, tool?: Readonly<ToolDefinition>,
  ): AutonomyEvaluation
  /**
   * Decide an external action from the authorizer's allowance and the policy cap.
   * Allowance 0 denies the action. Any higher allowance still requires a standing or fresh approval.
   * @param input - the action class, trust, and approvals already on record.
   * @returns allow, approval, or deny.
   */
  decideExternal?(input: ExternalAutonomyInput): ExternalAutonomyDecision
  /**
   * Remember ceilings for the Session and bind them when a turn is already open.
   * A later `turn/start` copies ceilings stored before the turn opened.
   * @param session - the resident Session the trigger will run on.
   * @param limits - duty and task ceilings. `budgetCap` counts tokens that assistant messages report from this call on;
   * once spent, every action evaluates to level 0.
   * @returns false when a live turn rejected the binding.
   */
  applyTriggerLimits?(session: Session, limits: TriggerLimitInput): boolean
  /**
   * The registered inbox operations.
   * @returns the port, or undefined when no provider is registered.
   */
  inbox(): AutonomyInboxPort | undefined
}
