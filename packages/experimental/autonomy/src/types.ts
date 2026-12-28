/**
 * Autonomy vocabulary: classification results, per-session turn context, the
 * inbox port, and the `ctx.autonomy` service. Action classes and levels are
 * owned by the resident package and re-exported unchanged.
 * @module @moonweaveai/orsus-experimental-autonomy/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { ToolDefinition, ToolEffect, ToolExecution } from '@moonweaveai/orsus-tools'
import type { ApprovalSource, InboxBasis, InboxItemId, ToolApprovalDetail } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { ApprovalScope } from './allowance-types.ts'
import type { ActionClassPolicy, AutonomyActionClass, Stage2ActionClass } from './action-classes.ts'
import type { HarnessActionDecision, HarnessActionRequest } from './harness-action-types.ts'
import type { ContextualRiskReviewer, RiskAuditEntry, RiskRule } from './risk-policy.ts'
import type {
  ActionClass, AutonomyLevel, Charter, DutyId, PrincipalId, ResidentId,
} from '@moonweaveai/orsus-experimental-resident/types'

export * from './allowance-types.ts'
export type * from './harness-action-types.ts'
import type { PermissionMode } from './risk-policy.ts'

export type { ActionClassKind, ActionClassPolicy, AutonomyActionClass, Stage2ActionClass } from './action-classes.ts'
export type {
  ContextualReviewRequest, ContextualReviewVerdict, ExternalReviewAction, OutsideInfluence, StandingAnswer,
  ContextualRiskReviewer, LocalizedRiskReason,
  PathGuardVerdict, PermissionMode, RiskAssessment, RiskAssessmentInput, RiskAuditEntry, RiskImpactScope,
  RiskPolicyDecision, RiskRule, RiskRuleEffect, RiskTier, ShellSegmentAssessment,
} from './risk-policy.ts'
export { ACTION_CLASSES } from '@moonweaveai/orsus-experimental-resident/types'
export type { ActionClass, AutonomyLevel, DutyId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
export type { InboxItemId } from '@moonweaveai/orsus-experimental-human-inbox/types'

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
  | {
    readonly kind: 'class'
    readonly actionClass: AutonomyActionClass
    /** Set when nothing declared or ruled on the tool, so it received the default class. */
    readonly fallback?: true
  }
  | ScopeViolation

/** What a classifier sees of one call. */
export interface ClassifierCall {
  /** Registered tool name. */
  readonly toolName: string
  /** Parsed, losslessly serializable model arguments. */
  readonly input: unknown
  /** Absolute directories used to classify proposed file and shell actions. */
  readonly writeRoots: readonly string[]
  /** Resident whose charter governs the call; absent for a call of an ordinary Work Session. */
  readonly residentId?: ResidentId | undefined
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
  /** Permission the producer's person chose for this work; with it the duty's level does not limit the work. */
  readonly permission?: PermissionMode | undefined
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

/** What a human decided about one call, as the inbox records it. */
export interface AutonomyApprovalDecision {
  /** The lifetime the human chose in the decision; absent or `once` approves this call only. */
  readonly scope?: ApprovalScope | undefined
  /** The deciding human. */
  readonly by: PrincipalId
  /** Id of the inbox item that holds the decision. */
  readonly itemId: string
  /** Epoch milliseconds when the human decided. */
  readonly at: number
  /** Original reason shown on a suspended call's Inbox item. */
  readonly reviewedReason?: string | undefined
}

/** Held by the gate while one described call waits for approval. */
export interface AutonomyApprovalClaim {
  /** Whether a human approved the inbox item posted for this call. */
  approved(): boolean
  /** Drop the description. */
  release(): void
  /**
   * Read the human's decision on the call's item.
   * @returns the decision after a human approved it; undefined before, or when the inbox records none.
   */
  decision?(): AutonomyApprovalDecision | undefined
}

/** An out-of-level call, as handed to the inbox. */
export interface AutonomyActionRecord {
  /** True when the risk policy rated the call at its highest tier, so its approval covers that one call only. */
  readonly highRisk?: boolean | undefined
  /** Resident that attempted the call. */
  readonly residentId: ResidentId
  /** Calling Session. */
  readonly session: SessionId
  /** Duty of the current turn, when bound. */
  readonly dutyId?: DutyId | undefined
  /** Tool name. */
  readonly toolName: string
  /** Class the call resolved to. */
  readonly actionClass: AutonomyActionClass
  /** Level that applied. */
  readonly level: AutonomyLevel
  /** The model's arguments, kept so a human can run or edit the action. */
  readonly arguments: unknown
  /** Whether untrusted input capped the level. */
  readonly untrusted: boolean
}

/** The fact a {@link MemoryConfirmationRequest} names, spelled as the human inbox records it in `basis.facts`. */
export type ConfirmableFactId = NonNullable<InboxBasis['facts']>[number]

/** A resident's request that a human confirm one of its facts as `verified`. */
export interface MemoryConfirmationRequest {
  readonly residentId: ResidentId
  /** The stored fact the human would confirm. */
  readonly fact: ConfirmableFactId
  /** The fact's statement, shown to the human. */
  readonly statement: string
  /** The Session that asked. */
  readonly session: SessionId
}

/** A human's approval of a {@link MemoryConfirmationRequest}. */
export interface MemoryConfirmation {
  readonly residentId: ResidentId
  readonly fact: ConfirmableFactId
  /** The approving human. */
  readonly principal: PrincipalId
  /** Id of the inbox item the human decided. */
  readonly itemId: InboxItemId
  /** Instant when the human approved the confirmation. */
  readonly at: Date
}

/**
 * Applies an approved confirmation. A rejection is logged by autonomy; the inbox item stays decided.
 * @param confirmation - the approval.
 */
export type MemoryConfirmationHandler = (confirmation: MemoryConfirmation) => Promise<void>

/** Inbox section of memory confirmation items; the human inbox applies its approver and urgency rules to them. */
export { MEMORY_CONFIRMATION_SECTION } from '@moonweaveai/orsus-experimental-human-inbox/types'

/** Identity of one unattended activation: the Session and the log position of its turn start. */
export type AutonomyActivationId = Branded<'AutonomyActivationId'>

/**
 * Brand the identity of an activation.
 * @param value - `<session id>#<turn start sequence>`.
 * @returns the same string with its compile-time brand.
 */
export function AutonomyActivationId(value: string): AutonomyActivationId {
  return value as AutonomyActivationId
}

/** An unattended activation: a turn that a duty trigger started, with no human waiting on it. */
export interface AutonomyActivation {
  /** Stable identity: the Session and the log position of the turn start. */
  readonly id: AutonomyActivationId
  /** Duty the turn runs for. */
  readonly dutyId: DutyId
}

/** What the gate hands the inbox to hold a suspended activation. */
export interface AutonomySuspension {
  readonly residentId: ResidentId
  readonly activation: AutonomyActivation
  readonly toolName: string
  readonly callId: ToolCallId
  /** Complete JSON text of the call's arguments. */
  readonly arguments: string
  /** Class the call resolved to. */
  readonly actionClass: AutonomyActionClass
  /** Why the call needs a decision. */
  readonly reason: string
  /** Session of the call. */
  readonly session: SessionId
  /** Whether the turn carried untrusted input, which the approver is told. */
  readonly untrusted: boolean
  /** What made the policy ask, kept on the approval item. */
  readonly askedBy?: ApprovalSource | undefined
  /** Optional SHA-256 (hex) digest binding the suspended tool definition and effect lease across restarts. */
  readonly toolDigest?: string | undefined
}

/** Durable approvals for unattended activations. */
export interface AutonomyContinuationPort {
  /**
   * Hold the call for a human decision.
   * @param suspension - the activation and call.
   * @returns the id of the open approval item; the same id while an identical call is already held.
   */
  suspend(suspension: AutonomySuspension): Promise<InboxItemId>
  /**
   * Admit a call once through an approved continuation.
   * @param query - Session, tool, and hash of the arguments JSON text.
   * @returns the approval decision that admitted it, or undefined when none applies.
   */
  consume(
    query: {
      readonly session: SessionId
      readonly toolName: string
      readonly argumentsHash: string
      readonly toolDigest?: string | undefined
    },
  ): Promise<AutonomyApprovalDecision | undefined>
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
  /**
   * Describe a call before requesting its approval, so the human reviews the plugin and the whole arguments.
   * @param detail - identity and complete argument JSON of the call.
   * @returns the claim that reports whether a human approved this call's inbox item, and how.
   */
  describeApproval(detail: ToolApprovalDetail): AutonomyApprovalClaim
  /**
   * Post a proposal that asks a human to confirm a fact as `verified`. A provider without it cannot take confirmations.
   * @param request - the resident, fact, statement, and asking Session.
   * @returns the id of the inbox item.
   */
  postMemoryConfirmation?(request: MemoryConfirmationRequest): Promise<InboxItemId>
  /** Durable approvals for unattended activations; a provider without it keeps the activation waiting for the decision. */
  readonly continuations?: AutonomyContinuationPort | undefined
}

/** A provider's decision that a call is a sensitive operation (a sink) needing a human, or refusal, before it runs. */
export interface SinkAsk {
  /** `refuse` denies the call without a prompt; `approve` needs a human decision on this call. */
  readonly policy: 'refuse' | 'approve'
  /** Sink class reported by the taint gate (for example `'external-send'` or `'unclassified-tool'`). */
  readonly sink?: string
  /** Audited approval reason; set with `approve`. */
  readonly reason?: string
  /** Localized prompt text; set with `approve`. */
  readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
}

/** Action-class classification, turn context, and the inbox seam for resident Agents. */
export interface AutonomyService {
  /**
   * Declare the class of a tool by name.
   * @param toolName - registered tool name.
   * @param actionClass - class the tool belongs to.
   * @returns an idempotent disposer that removes this declaration if it is current.
   */
  declare(toolName: string, actionClass: AutonomyActionClass): () => void
  /**
   * Register how a Stage 2 class limits calls. The plugin registers every class of `STAGE2_ACTION_POLICIES` when it
   * starts; a deployment or package may replace a routine or sensitive policy, and a never class stays never.
   * @param actionClass - the class.
   * @param policy - its kind and the charter class that bounds it.
   * @returns an idempotent disposer that restores the previous policy if this registration is current.
   * @throws AutonomyNeverClassChanged when the class is a never class and the policy is not `never`.
   */
  registerActionClass(actionClass: Stage2ActionClass, policy: ActionClassPolicy): () => void
  /**
   * The limit of a class.
   * @param actionClass - any class a tool declares.
   * @returns `routine` with its charter class for the nine charter classes, and the registered policy for a Stage 2 class.
   * An unregistered Stage 2 class is `sensitive`, so a missing registration cannot widen access.
   */
  actionClassPolicy(actionClass: AutonomyActionClass): ActionClassPolicy
  /**
   * The unattended activation that the open turn of a Session belongs to.
   * @param session - exact live Session.
   * @returns the activation, or undefined for a foreground turn, no open turn, or unreadable turn state.
   */
  activationOf(session: Session): AutonomyActivation | undefined

  /**
   * Whether a ceiling below Full access binds the current turn: a trigger or duty limit, a persistent resident cap, a
   * spent trigger budget, or unreadable turn state. Full access never lifts such a ceiling.
   * @param session - Session of the resident.
   * @param resident - the resident.
   * @returns whether the matrix and its ceilings must be applied even at Full access.
   */
  limitsFullAccess(session: Session, resident: ResidentId): boolean
  /**
   * Whether the open turn of a Session works only on prompts the person at this Host typed.
   * @param session - exact live Session.
   * @returns false once a member, room, schedule, trigger, or other agent asked for work in the turn, and for no open
   * turn or unreadable turn state.
   */
  promptedByOwner(session: Session): boolean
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
   * Provide the inbox operations; at most one provider is active.
   * @param port - the inbox operations.
   * @returns an idempotent disposer for this provider registration.
   * @throws AutonomyInboxConflict when a provider is already registered.
   */
  registerInbox(port: AutonomyInboxPort): () => void
  /**
   * Add a provider that names calls needing a decision for a reason outside the autonomy level, such as untrusted input.
   * The autonomy gate then asks once with the provider's reason, with the whole call shown and no standing allowance
   * applied, or defers a refusal to the provider without prompting or changing a charter.
   * @param gate - returns the decision for a pending call (see {@link SinkAsk}), or undefined when the provider has none.
   * @returns an idempotent disposer.
   */
  registerSinkGate(gate: (exec: ToolExecution) => {
    readonly policy: 'refuse' | 'approve'
    readonly reason?: string
    readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
  } | undefined): () => void
  /**
   * The decision of the registered sink gates for one call.
   * @param exec - the pending call.
   * @returns the decision (see {@link SinkAsk}): `refuse` when any gate refuses, else the first `approve`, else undefined.
   */
  sinkAskOf(exec: ToolExecution): {
    readonly policy: 'refuse' | 'approve'
    readonly reason?: string
    readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
  } | undefined
  /**
   * Record that a human approved this call through the autonomy gate with its sink reason shown.
   * @param exec - the approved call.
   */
  noteSinkApproved(exec: ToolExecution): void
  /**
   * Whether {@link noteSinkApproved} recorded this call, so the sink provider need not ask again.
   * @param exec - the pending call.
   * @returns true when a human approved it through the autonomy gate.
   */
  sinkApproved(exec: ToolExecution): boolean
  /**
   * Whether the autonomy gate is currently probing downstream listeners before running its own
   * single fresh-approval prompt for this sink call, so downstream sink providers skip duplicate
   * `describeToolApproval` registration.
   * @param exec - the pending call.
   * @returns true while autonomy owns the in-flight sink approval for this call.
   */
  isAwaitingSinkApproval?(exec: ToolExecution): boolean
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
   * List the lifetimes a human may choose when approving one call. A sensitive call, such as a command, an outside
   * send, a merge, or a workforce change, is approved one call at a time and can only be allowed `once` or `always`.
   * @param residentId - resident whose call it is.
   * @param toolName - registered tool name.
   * @param input - parsed model arguments of the call.
   * @returns the scopes in menu order. A tool that only its definition classifies, such as an MCP tool, is judged by
   * the default class, which is sensitive; the gate decides with the definition when the human decides.
   */
  approvalScopes(residentId: ResidentId, toolName: string, input: unknown): readonly ApprovalScope[]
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
   * Ask a human to confirm a stored fact as `verified`. Only a human decision on the posted item can apply it.
   * @param request - the resident, fact, statement, and asking Session.
   * @returns the id of the inbox item.
   * @throws AutonomyMemoryConfirmationUnavailable when no inbox provider is registered or the port lacks confirmation support.
   * @throws AutonomyNoRecipient when the resident has no human recipient.
   */
  requestMemoryConfirmation(request: MemoryConfirmationRequest): Promise<InboxItemId>
  /**
   * Register the one function that applies an approved memory confirmation; at most one is active.
   * @param handler - applies the approval.
   * @returns an idempotent disposer for this registration.
   * @throws AutonomyMemoryConfirmationConflict when a handler is already registered.
   */
  registerMemoryConfirmation(handler: MemoryConfirmationHandler): () => void
  /**
   * Report whether the open turn of a Session has no verified input, the state in which every effective level is
   * capped at L1. A turn that took any unverified input, a Session without an open turn, and an unreadable turn
   * state all count as untrusted. This is a read; it changes nothing.
   * @param session - exact live Session.
   * @returns true when the turn is capped at L1 for lack of verified input.
   */
  turnUntrusted(session: Session): boolean
  /**
   * Report the admitted input trust of the open turn of a Session: `verified` when the turn holds verified input,
   * `internal` when it admitted internal input without any untrusted input, and `untrusted` otherwise (including
   * when no turn is open or its state is unreadable). This is a read; it changes nothing.
   * @param session - exact live Session.
   * @returns the turn's admitted input trust.
   */
  turnInputTrust(session: Session): InputTrust
  /**
   * Compute the effective level of one call.
   * @param agent - calling Agent.
   * @param toolName - registered tool name.
   * @param input - parsed model arguments.
   * @param charter - the calling resident's charter.
   * @param effect - the provider-attested effect of this call. `read` classifies it as a read; `write` never
   * classifies as a read; absent leaves classification to the declarations and classifiers.
   * @param tool - the definition the Agent resolves for the name, when known.
   * @param classified - the result of {@link AutonomyService.classify} for this same call, reused instead of classifying again.
   * @returns every level that went into the result.
   */
  evaluate(
    agent: Agent, toolName: string, input: unknown, charter: Charter, effect?: ToolEffect, tool?: Readonly<ToolDefinition>,
    classified?: ActionClassification,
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
  /**
   * Register a contextual risk reviewer consulted for Tier 2 actions under `auto` ("Approve for me") mode.
   * The most recently registered reviewer wins until disposed.
   * @param reviewer - contextual reviewer implementation.
   * @returns an idempotent disposer that removes this registration.
   */
  registerContextualReviewer?(reviewer: ContextualRiskReviewer): () => void
  /**
   * Read the active explicitly registered contextual reviewer, if any.
   * @returns the active reviewer, or undefined when none is registered.
   */
  contextualReviewer?(): ContextualRiskReviewer | undefined
  /**
   * Decide what a command-line agent wants to do, by the rules that apply to a Session's own tools: lasting answers, the
   * risk rules, and the reviewer. For an agent's Session the caller handles full access and the `never` policy. Without
   * those rules the decision is `ask`.
   * @param request - the action, for an agent's Session or for a run without one.
   * @returns the decision; `ask` carries the card fields and stores a lasting answer through `remember`. Never rejects.
   */
  decideHarnessAction?(request: HarnessActionRequest): Promise<HarnessActionDecision>
  /**
   * Add a static `allow` / `ask` / `deny` rule to the smart risk policy evaluator.
   * @param rule - rule to add.
   * @returns an idempotent disposer that removes this rule.
   */
  addRiskRule?(rule: RiskRule): () => void
  /**
   * Remember an approved Tier 2 pattern for one session so repeated safe calls do not re-prompt.
   * @param sessionId - Session id.
   * @param pattern - canonical pattern key or glob pattern.
   * @param grantedBy - person whose lasting choice this is, when known; named on the approvals the pattern answers.
   */
  rememberSessionPattern?(sessionId: SessionId, pattern: string, grantedBy?: PrincipalId): void
  /**
   * List remembered Tier 2 patterns for one session.
   * @param sessionId - Session id.
   * @returns remembered pattern strings.
   */
  rememberedPatterns?(sessionId: SessionId): readonly string[]
  /**
   * Read the structured risk audit log recorded for one session.
   * @param sessionId - Session id.
   * @returns chronological audit entries.
   */
  riskAuditLog?(sessionId: SessionId): readonly RiskAuditEntry[]
  /**
   * Read the bounded global risk audit log across sessions (including persisted entries loaded across restarts).
   * @param filter - optional Session, Resident, or tail limit filter.
   * @returns chronological matching audit entries.
   */
  allRiskAuditLog?(filter?: {
    readonly sessionId?: SessionId | undefined
    readonly residentId?: ResidentId | undefined
    readonly limit?: number | undefined
  }): readonly RiskAuditEntry[]
}
