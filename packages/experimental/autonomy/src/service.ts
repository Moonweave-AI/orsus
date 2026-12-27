/**
 * `ctx.autonomy`: classification, per-Session turn context, and effective levels.
 * @module @moonweaveai/orsus-experimental-autonomy/service
 */

import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session, SessionEvent, SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import type { ToolDefinition, ToolEffect, ToolExecution } from '@moonweaveai/orsus-tools'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import type { Charter, PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { AUTONOMY_CAPS } from '@moonweaveai/orsus-experimental-resident'
import { ACTION_CLASSES } from '@moonweaveai/orsus-experimental-resident/types'
import { lastAssistantStreamChunk } from '@moonweaveai/orsus-llm/assistant-stream'
import { approvalScopesOf } from './allowance-scope.ts'
import type { ApprovalScope } from './allowance-types.ts'
import { STAGE2_ACTION_POLICIES, isStage2ActionClass, type ActionClassPolicy, type Stage2ActionClass } from './action-classes.ts'
import { ActionClassifier, DEFAULT_ACTION_CLASS } from './classifier.ts'
import { askWithoutRules } from './harness-action.ts'
import type { HarnessActionDecision, HarnessActionRequest } from './harness-action-types.ts'
import { inputTrustOf, turnPrompterAfter, type TurnPrompter } from './input-trust.ts'
import { RiskPolicyEvaluator } from './risk-policy.ts'
import type { AutonomyCapRecord } from './caps-types.ts'
import {
  AutonomyInboxConflict, AutonomyNeverClassChanged, AutonomySensitiveClassRelaxed,
  AutonomyMemoryConfirmationConflict, AutonomyMemoryConfirmationUnavailable,
  AutonomyMemoryConfirmationUnhandled,
} from './errors.ts'
import {
  AutonomyActivationId,
  type ActionClass, type ActionClassification, type AutonomyActionClass, type AutonomyActivation, type AutonomyEvaluation,
  type ClassifierCall,
  type AutonomyInboxPort, type AutonomyLevel, type AutonomyService, type AutonomyTurnToken,
  type ContextualRiskReviewer, type ExternalAutonomyDecision, type ExternalAutonomyInput, type InboxItemId,
  type InputTrust, type MemoryConfirmation, type MemoryConfirmationHandler, type MemoryConfirmationRequest,
  type RiskAuditEntry, type RiskRule, type SinkAsk, type ToolClassifier, type TriggerLimitInput,
  type TurnAutonomy, type WriteScopeResolver,
} from './types.ts'

/** Legacy untrusted cap constant retained for compatibility; untrusted turns are gated by taint sinks instead of global L1 clamping. */
export const UNTRUSTED_LEVEL_CAP: AutonomyLevel = 1

/**
 * Lowest of the defined levels across charter, duty, task, and persistent cap limits.
 * Untrusted turns are not globally clamped to L1; genuine untrusted-to-external-send sinks are gated by taint.
 * @param charterLevel - `charter.autonomy[class]`.
 * @param limits - duty and task levels that apply; undefined entries are ignored.
 * @param _untrusted - whether untrusted input is active (tracked separately on evaluation; does not clamp levels).
 * @returns the effective level.
 */
export function effectiveLevel(
  charterLevel: AutonomyLevel,
  limits: readonly (AutonomyLevel | undefined)[],
  _untrusted: boolean,
): AutonomyLevel {
  let level = charterLevel
  for (const limit of limits) if (limit !== undefined && limit < level) level = limit
  return level
}

/** Combine turn limits so the earliest duty keeps its id and the lowest level of every trigger wins. */
function strictest(
  earlier: readonly (TurnAutonomy | undefined)[],
  incoming: { readonly duty: NonNullable<TurnAutonomy['duty']>; readonly taskOverride: AutonomyLevel },
): { readonly duty: NonNullable<TurnAutonomy['duty']>; readonly taskOverride: AutonomyLevel } {
  const duties = [...earlier.flatMap(item => item?.duty === undefined ? [] : [item.duty]), incoming.duty]
  const tasks = [...earlier.flatMap(item => item?.taskOverride === undefined ? [] : [item.taskOverride]), incoming.taskOverride]
  return {
    duty: {
      id: (earlier.find(item => item?.duty !== undefined)?.duty ?? incoming.duty).id,
      autonomy: Math.min(...duties.map(item => item.autonomy)) as AutonomyLevel,
    },
    taskOverride: Math.min(...tasks) as AutonomyLevel,
  }
}

interface SessionAutonomy {
  /** Log position of the `turn/start` event that opened the turn. */
  readonly startSeq: SessionSeq
  readonly token: AutonomyTurnToken
  observedSeq: SessionSeq
  readonly limits?: TurnAutonomy | undefined
  readonly verified: boolean
  /** Whether `verified` came from an observed human prompt, which later untrusted input withdraws. */
  readonly byPrompt: boolean
  /** Whether the turn took input that no authenticated human prompt can vouch for. */
  readonly tainted: boolean
  /** Whether the turn admitted an `internal`-trust input (such as a harness heartbeat duty or `noteInput(..., 'internal')`). */
  readonly internal: boolean
  /** Who asked for the turn's work, or undefined before the first request. */
  prompter?: TurnPrompter | undefined
  readonly authority: symbol
}

/** Implementation of {@link AutonomyService}. */
export class AutonomyServiceImpl implements AutonomyService {
  /** Unified 4-tier risk classifier and smart auto-approval policy evaluator. */
  readonly riskPolicy: RiskPolicyEvaluator
  private readonly classifier: ActionClassifier
  private readonly scopes: { readonly resolve: WriteScopeResolver }[] = []
  private readonly sessions = new WeakMap<Session, SessionAutonomy>()
  private readonly pendingLimits = new WeakMap<Session, TurnAutonomy>()
  /** Triggers installed during a live turn whose queued follow-up runs in a later turn. */
  private readonly queuedTurns = new WeakMap<Session, number>()
  /** Token ceiling and spend of the trigger work that is still open on a Session. */
  private readonly budgets = new WeakMap<Session, { cap: number; spent: number }>()
  private harnessDecider: ((request: HarnessActionRequest) => Promise<HarnessActionDecision>) | undefined
  /** Who chose each remembered pattern of a Session, when known. */
  private readonly patternGrantors = new Map<SessionId, Map<string, PrincipalId>>()
  private readonly reviewers: { readonly reviewer: ContextualRiskReviewer }[] = []
  private inboxProvider: { readonly port: AutonomyInboxPort } | undefined
  private confirmationHandler: { readonly handle: MemoryConfirmationHandler } | undefined

  /**
   * @param mergeDeployPatterns - validated shell merge/deploy pattern sources.
   * @param isLive - whether the Host store still owns this exact Session object.
   * @param capOf - the stored level 1 cap of a resident, read at every evaluation; defaults to no caps.
   * @param verifies - whether a user message appended to this Session can lift the untrusted-input limit;
   * defaults to never, so only {@link noteInput} lifts it.
   * @param historyUnverified - whether the Session log holds any unverified input, or cannot show that it
   * holds none; such a Session is never verified by a prompt again.
   * @param getSession - optional live Session reader used to walk `header.parentSession` for inherited trust.
   * @param riskPolicyOptions - optional static risk rules, clock, and audit observer for the 4-tier smart policy engine.
   */
  constructor(
    mergeDeployPatterns: readonly string[],
    private readonly isLive: (session: Session) => boolean,
    private readonly capOf: (resident: ResidentId) => AutonomyCapRecord | undefined = () => undefined,
    private readonly verifies: (session: Session) => boolean = () => false,
    private readonly historyUnverified: (session: Session) => boolean = () => true,
    private readonly getSession: (id: SessionId) => Session | undefined = () => undefined,
    riskPolicyOptions?: {
      readonly rules?: readonly RiskRule[] | undefined
      readonly maxGlobalAuditEntries?: number | undefined
      readonly initialAuditEntries?: readonly RiskAuditEntry[] | undefined
      readonly retainAuditsOnDispose?: boolean | undefined
      readonly now?: (() => number) | undefined
      readonly onAudit?: ((entry: RiskAuditEntry) => void) | undefined
    },
  ) {
    this.classifier = new ActionClassifier(mergeDeployPatterns)
    this.riskPolicy = new RiskPolicyEvaluator(riskPolicyOptions)
  }

  private readonly sinkGates: { readonly ask: (exec: ToolExecution) => SinkAsk | undefined }[] = []
  private readonly sinkApprovals = new WeakSet<ToolExecution>()
  private readonly awaitingSinkApprovals = new WeakSet<ToolExecution>()

  private readonly policies = new Map<Stage2ActionClass, ActionClassPolicy>()

  /** @inheritdoc */
  declare(toolName: string, actionClass: AutonomyActionClass): () => void {
    return this.classifier.declare(toolName, actionClass)
  }

  /** @inheritdoc */
  registerActionClass(actionClass: Stage2ActionClass, policy: ActionClassPolicy): () => void {
    const builtIn = STAGE2_ACTION_POLICIES[actionClass].kind
    if (builtIn === 'never' && policy.kind !== 'never') throw new AutonomyNeverClassChanged(actionClass)
    if (builtIn === 'sensitive' && policy.kind === 'routine') throw new AutonomySensitiveClassRelaxed(actionClass)
    const previous = this.policies.get(actionClass)
    this.policies.set(actionClass, policy)
    return () => {
      if (this.policies.get(actionClass) !== policy) return
      if (previous === undefined) this.policies.delete(actionClass)
      else this.policies.set(actionClass, previous)
    }
  }

  /** @inheritdoc */
  actionClassPolicy(actionClass: AutonomyActionClass): ActionClassPolicy {
    if (!isStage2ActionClass(actionClass)) return { kind: 'routine', charterClass: actionClass }
    const builtIn = STAGE2_ACTION_POLICIES[actionClass]
    // A charter class keeps its own level bound; every other unregistered class is bounded by workforce.
    return this.policies.get(actionClass)
      ?? (builtIn.kind === 'never' || ACTION_CLASSES.includes(actionClass as ActionClass) ? builtIn : { kind: 'sensitive', charterClass: 'workforce' })
  }

  /** @inheritdoc */
  limitsFullAccess(session: Session, resident: ResidentId): boolean {
    const state = this.current(session)
    if (state === null || this.budgetSpent(session)) return true
    return [state?.limits?.duty?.autonomy, state?.limits?.taskOverride, this.capOf(resident)?.level]
      .some(level => level !== undefined && level < 4)
  }

  /** @inheritdoc */
  activationOf(session: Session): AutonomyActivation | undefined {
    const state = this.current(session)
    const dutyId = state?.limits?.duty?.id
    return state === null || state === undefined || dutyId === undefined
      ? undefined
      : { id: AutonomyActivationId(`${session.id}#${String(state.startSeq)}`), dutyId }
  }

  /** @inheritdoc */
  promptedByOwner(session: Session): boolean {
    return this.current(session)?.prompter === 'owner'
  }

  /**
   * Look up an explicit tool class declaration registered via `declare`.
   * @param toolName - registered tool name.
   * @returns declared action class, or undefined when none is declared.
   */
  declaredClassOf(toolName: string): AutonomyActionClass | undefined {
    return this.classifier.declaredClassOf(toolName)
  }

  /**
   * The class a plugin's registered classifier gives one call, without built-in, declared, or default classes.
   * @param call - the call; an ordinary Work Session passes no `residentId`.
   * @returns the class, or undefined when no registered classifier classifies the call.
   */
  registeredClassOf(call: ClassifierCall): AutonomyActionClass | undefined {
    return this.classifier.registeredClassOf(call)
  }

  /** @inheritdoc */
  registerClassifier(classifier: ToolClassifier): () => void {
    return this.classifier.register(classifier)
  }

  /** @inheritdoc */
  registerWriteScope(resolver: WriteScopeResolver): () => void {
    const entry = { resolve: resolver }
    this.scopes.push(entry)
    return () => {
      const index = this.scopes.indexOf(entry)
      if (index >= 0) this.scopes.splice(index, 1)
    }
  }

  /** @inheritdoc */
  approvalScopes(residentId: ResidentId, toolName: string, input: unknown): readonly ApprovalScope[] {
    // Directories matter only to the scope check, which a scope violation reports with the class the call would have.
    return approvalScopesOf(toolName, this.classifier.classify({ toolName, input, writeRoots: [], residentId }).actionClass)
  }

  /** @inheritdoc */
  registerSinkGate(gate: (exec: ToolExecution) => SinkAsk | undefined): () => void {
    const entry = { ask: gate }
    this.sinkGates.push(entry)
    return () => {
      const index = this.sinkGates.indexOf(entry)
      if (index >= 0) this.sinkGates.splice(index, 1)
    }
  }

  /** @inheritdoc */
  sinkAskOf(exec: ToolExecution): SinkAsk | undefined {
    let approve: SinkAsk | undefined
    for (const { ask } of this.sinkGates) {
      const decision = ask(exec)
      if (decision?.policy === 'refuse') return decision
      approve ??= decision
    }
    return approve
  }

  /** @inheritdoc */
  noteSinkApproved(exec: ToolExecution): void {
    this.sinkApprovals.add(exec)
  }

  /** @inheritdoc */
  sinkApproved(exec: ToolExecution): boolean {
    return this.sinkApprovals.has(exec)
  }

  /**
   * Mark a pending sink call as owned by the autonomy gate's approval prompt while probing
   * downstream listeners for hard refusals.
   * @param exec - the pending call.
   * @returns a release callback that clears the mark.
   */
  markAwaitingSinkApproval(exec: ToolExecution): () => void {
    this.awaitingSinkApprovals.add(exec)
    return () => { this.awaitingSinkApprovals.delete(exec) }
  }

  /** @inheritdoc */
  isAwaitingSinkApproval(exec: ToolExecution): boolean {
    return this.awaitingSinkApprovals.has(exec)
  }

  /** @inheritdoc */
  registerInbox(port: AutonomyInboxPort): () => void {
    if (this.inboxProvider !== undefined) throw new AutonomyInboxConflict()
    const entry = { port }
    this.inboxProvider = entry
    return () => {
      if (this.inboxProvider === entry) this.inboxProvider = undefined
    }
  }

  /** @inheritdoc */
  inbox(): AutonomyInboxPort | undefined {
    return this.inboxProvider?.port
  }

  /** @inheritdoc */
  registerContextualReviewer(reviewer: ContextualRiskReviewer): () => void {
    const entry = { reviewer }
    this.reviewers.unshift(entry)
    return () => {
      const idx = this.reviewers.indexOf(entry)
      if (idx >= 0) this.reviewers.splice(idx, 1)
    }
  }

  /** @inheritdoc */
  contextualReviewer(): ContextualRiskReviewer | undefined {
    return this.reviewers[0]?.reviewer
  }

  /**
   * Install the function behind {@link decideHarnessAction}.
   * @param decide - decides one action of a command-line agent.
   * @returns a disposer that removes it.
   */
  registerHarnessDecider(decide: (request: HarnessActionRequest) => Promise<HarnessActionDecision>): () => void {
    this.harnessDecider = decide
    return () => { if (this.harnessDecider === decide) this.harnessDecider = undefined }
  }

  /** @inheritdoc */
  async decideHarnessAction(request: HarnessActionRequest): Promise<HarnessActionDecision> {
    if (this.harnessDecider === undefined) {
      return askWithoutRules('The rules of Orsus for command-line agents are not available, so a person decides.')
    }
    return await this.harnessDecider(request)
  }

  /** @inheritdoc */
  addRiskRule(rule: RiskRule): () => void {
    return this.riskPolicy.addRule(rule)
  }

  /** @inheritdoc */
  rememberSessionPattern(sessionId: SessionId, pattern: string, grantedBy?: PrincipalId): void {
    this.riskPolicy.rememberPattern(sessionId, pattern)
    if (grantedBy === undefined) return
    const grantors = this.patternGrantors.get(sessionId) ?? new Map<string, PrincipalId>()
    grantors.set(pattern, grantedBy)
    this.patternGrantors.set(sessionId, grantors)
  }

  /**
   * Forget what was chosen "for this session", when another job starts in the Session.
   * @param sessionId - Session id.
   */
  forgetSessionPatterns(sessionId: SessionId): void {
    this.riskPolicy.forgetPatterns(sessionId)
    this.patternGrantors.delete(sessionId)
  }

  /**
   * Name who chose to have a remembered pattern allowed for one Session.
   * @param sessionId - Session id.
   * @param pattern - remembered pattern, as it was stored.
   * @returns the person, or `undefined` when none was reported.
   */
  rememberedGrantor(sessionId: SessionId, pattern: string): PrincipalId | undefined {
    return this.patternGrantors.get(sessionId)?.get(pattern)
  }

  /** @inheritdoc */
  rememberedPatterns(sessionId: SessionId): readonly string[] {
    return this.riskPolicy.rememberedPatterns(sessionId)
  }

  /** @inheritdoc */
  riskAuditLog(sessionId: SessionId): readonly RiskAuditEntry[] {
    return this.riskPolicy.auditLog(sessionId)
  }

  /** @inheritdoc */
  allRiskAuditLog(filter?: {
    readonly sessionId?: SessionId | undefined
    readonly residentId?: ResidentId | undefined
    readonly limit?: number | undefined
  }): readonly RiskAuditEntry[] {
    return this.riskPolicy.allAuditLog(filter)
  }

  /**
   * Resolve all writable root directories registered for a resident agent.
   * @param agent - calling resident Agent.
   * @param charter - calling resident's current charter.
   * @returns flattened absolute root directories.
   */
  writeRootsOf(agent: Agent, charter: Charter): readonly string[] {
    return this.scopes.flatMap(({ resolve }) => resolve(agent, charter))
  }

  /** @inheritdoc */
  classify(agent: Agent, toolName: string, input: unknown, charter: Charter, tool?: Readonly<ToolDefinition>): ActionClassification {
    const writeRoots = this.scopes.flatMap(({ resolve }) => resolve(agent, charter))
    return this.classifier.classify({ toolName, input, writeRoots, residentId: charter.residentId, tool })
  }

  /** An attested write keeps its declared class, and never the `read` class that a name alone could suggest. */
  private classifyEffect(
    agent: Agent, toolName: string, input: unknown, charter: Charter, effect: ToolEffect | undefined, tool?: Readonly<ToolDefinition>,
    precomputed?: ActionClassification,
  ): ActionClassification {
    if (effect === 'read') return { kind: 'class', actionClass: 'read' }
    const classified = precomputed ?? this.classify(agent, toolName, input, charter, tool)
    return effect === 'write' && classified.kind === 'class' && classified.actionClass === 'read'
      ? { kind: 'class', actionClass: DEFAULT_ACTION_CLASS, fallback: true }
      : classified
  }

  /**
   * Track live committed turn boundaries for producer authorization.
   * @param session - the Session that appended the event.
   * @param event - its post-commit event.
   */
  observeSessionEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'turn/start') {
      const pending = this.pendingLimits.get(session)
      const inheritedVerified = session.header.parentSession !== undefined && this.hasVerifiedAncestor(session)
      this.sessions.set(session, {
        token: Symbol() as AutonomyTurnToken,
        startSeq: event.seq,
        observedSeq: event.seq,
        verified: inheritedVerified,
        byPrompt: false,
        tainted: false,
        internal: false,
        authority: Symbol(),
        ...(pending === undefined ? {} : { limits: pending }),
      })
      return
    }
    if (event.type === 'turn/end') {
      const queued = this.queuedTurns.get(session) ?? 0
      // A trigger installed during this turn queued its work for the next turn, which keeps the ceilings.
      if (queued > 0) this.queuedTurns.set(session, queued - 1)
      else {
        this.pendingLimits.delete(session)
        this.budgets.delete(session)
      }
      this.sessions.delete(session)
      return
    }
    if (event.type === 'assistant/message') this.chargeBudget(session, event.data)
    const state = this.sessions.get(session)
    if (state === undefined) return
    state.observedSeq = event.seq
    if (event.type !== 'user/message' || event.surfaceOp !== 'append') return
    state.prompter = turnPrompterAfter(state.prompter, event.data)
    this.observeInput(session, state, event.data)
  }

  /** @inheritdoc */
  requestMemoryConfirmation(request: MemoryConfirmationRequest): Promise<InboxItemId> {
    const port = this.inboxProvider?.port
    // Without a handler an approval could not be applied, so no item is posted.
    if (port?.postMemoryConfirmation === undefined || this.confirmationHandler === undefined) {
      return Promise.reject(new AutonomyMemoryConfirmationUnavailable(request.residentId))
    }
    return port.postMemoryConfirmation(request)
  }

  /** @inheritdoc */
  registerMemoryConfirmation(handler: MemoryConfirmationHandler): () => void {
    if (this.confirmationHandler !== undefined) throw new AutonomyMemoryConfirmationConflict()
    const entry = { handle: handler }
    this.confirmationHandler = entry
    return () => {
      if (this.confirmationHandler === entry) this.confirmationHandler = undefined
    }
  }

  /**
   * Apply a human's approval of a memory confirmation item.
   * @param confirmation - the approval read from the decided inbox item.
   * @returns after the registered handler finished.
   * @throws {@link AutonomyMemoryConfirmationUnhandled} when no handler is registered, or the handler's failure;
   * autonomy's caller logs it.
   */
  async applyMemoryConfirmation(confirmation: MemoryConfirmation): Promise<void> {
    const entry = this.confirmationHandler
    if (entry === undefined) throw new AutonomyMemoryConfirmationUnhandled(confirmation.residentId, confirmation.itemId)
    await entry.handle(confirmation)
  }

  /**
   * Derive the turn's input trust from one appended message. An owner prompt lifts the limit only when neither
   * the turn nor the Session log holds other input; Host context leaves it unchanged; every other source taints
   * the turn and withdraws a limit lifted by a prompt. Trust recorded through {@link noteInput} stays the
   * producer's decision.
   */
  private observeInput(session: Session, state: SessionAutonomy, message: UserMessage): void {
    const source: { readonly kind: string; readonly verdict?: unknown } = message.source
    if (this.verifies(session) && source.kind === 'inbox_decision' && source.verdict === 'approved') {
      if (!state.tainted && !state.verified && !this.historyUnverified(session)) {
        this.sessions.set(session, { ...state, verified: true, byPrompt: true, authority: Symbol() })
      }
      return
    }
    const trust = inputTrustOf(message)
    if (trust === 'internal') {
      // Host context messages leave input trust unchanged; admitted internal inputs (heartbeat duties, agent chat) mark `internal`.
      if ((source.kind === 'duty-trigger' || source.kind === 'chat') && !state.internal) {
        this.sessions.set(session, { ...state, internal: true })
      }
      return
    }
    if (trust === 'untrusted') {
      if (state.tainted && !state.byPrompt) return
      this.sessions.set(session, state.byPrompt
        ? { ...state, tainted: true, verified: false, byPrompt: false, authority: Symbol() }
        : { ...state, tainted: true })
      return
    }
    if (this.verifies(session) && !state.tainted && !state.verified && !this.historyUnverified(session)) {
      this.sessions.set(session, { ...state, verified: true, byPrompt: true, authority: Symbol() })
    } else if (source.kind === 'duty-trigger' && !state.internal) {
      this.sessions.set(session, { ...state, internal: true })
    }
  }

  /** Whether any live ancestor along `header.parentSession` currently holds verified turn trust. */
  private hasVerifiedAncestor(session: Session): boolean {
    const visited = new Set<SessionId>([session.id])
    let current: Session = session
    for (;;) {
      const parentId = current.header.parentSession
      if (parentId === undefined || visited.has(parentId)) return false
      visited.add(parentId)
      const parent = this.getSession(parentId)
      if (parent === undefined || !this.isLive(parent)) return false
      const parentState = this.sessions.get(parent)
      if (parentState?.tainted === true) return false
      if (parentState?.verified === true && !(parentState.byPrompt && this.historyUnverified(parent))) {
        return true
      }
      current = parent
    }
  }

  /** Whether the trigger budget of the Session is used up. Exhausted budgets allow no further action. */
  private budgetSpent(session: Session): boolean {
    const budget = this.budgets.get(session)
    return budget !== undefined && budget.spent >= budget.cap
  }

  /** Unavailable authority denies during earlier append observers and immediately on detachment. */
  private current(session: Session): SessionAutonomy | undefined | null {
    if (!this.isLive(session)) return null
    const state = this.sessions.get(session)
    return state === undefined || state.observedSeq === session.seq - 1 ? state : null
  }

  /**
   * Forget the detached Session's live authority.
   * @param session - the detached Session.
   */
  disposeSession(session: Session): void {
    this.queuedTurns.delete(session)
    this.pendingLimits.delete(session)
    this.budgets.delete(session)
    this.sessions.delete(session)
    this.riskPolicy.disposeSession(session.id)
    this.patternGrantors.delete(session.id)
  }

  /** @inheritdoc */
  decideExternal(input: ExternalAutonomyInput): ExternalAutonomyDecision {
    const capped = AUTONOMY_CAPS[input.actionClass]
    const policy: AutonomyLevel = capped === undefined ? 4 : capped
    const declared = input.authorizerLevel === undefined ? policy : input.authorizerLevel
    const allowance: AutonomyLevel = declared < policy ? declared : policy
    if (allowance <= 0) return { outcome: 'deny', detail: 'the authorizer has no allowance for this external action' }
    if (!input.standingApproval && !input.freshApproval) {
      return { outcome: 'approval', detail: 'the action needs the authorizer approval' }
    }
    return { outcome: 'allow' }
  }

  /** @inheritdoc */
  applyTriggerLimits(session: Session, limits: TriggerLimitInput): boolean {
    const dutyAutonomy: AutonomyLevel = limits.dutyAutonomy < limits.autonomyCap ? limits.dutyAutonomy : limits.autonomyCap
    const incoming = { duty: { id: limits.dutyId, autonomy: dutyAutonomy }, taskOverride: limits.autonomyCap }
    const turn: TurnAutonomy = strictest([this.pendingLimits.get(session), this.sessions.get(session)?.limits], incoming)
    this.pendingLimits.set(session, turn)
    const spent = this.budgets.get(session)?.spent ?? 0
    const existing = this.budgets.get(session)
    const cap = spent + limits.budgetCap
    this.budgets.set(session, { cap: existing === undefined || cap < existing.cap ? cap : existing.cap, spent })
    const token = this.turnToken(session)
    if (token === undefined) return true
    this.queuedTurns.set(session, (this.queuedTurns.get(session) ?? 0) + 1)
    return this.bindTurn(session, token, turn)
  }

  /** Add the tokens one assistant message reported to the open trigger budget of the Session. */
  private chargeBudget(session: Session, data: SessionEvent<'assistant/message'>['data']): void {
    const budget = this.budgets.get(session)
    if (budget === undefined) return
    const usage = data.usage ?? lastAssistantStreamChunk(data.stream, 'usage')?.usage
    if (usage === undefined) return
    budget.spent += usage.totalTokens ?? usage.inputTokens + usage.outputTokens
  }

  /** @inheritdoc */
  turnToken(session: Session): AutonomyTurnToken | undefined {
    return this.current(session)?.token
  }

  /** @inheritdoc */
  bindTurn(session: Session, token: AutonomyTurnToken, limits: TurnAutonomy | undefined): boolean {
    const state = this.current(session)
    if (state?.token !== token) return false
    const captured = limits === undefined
      ? undefined
      : { duty: limits.duty === undefined ? undefined : { ...limits.duty }, taskOverride: limits.taskOverride }
    this.sessions.set(session, { ...state, limits: captured, verified: false, byPrompt: false, internal: false, authority: Symbol() })
    return true
  }

  /** @inheritdoc */
  noteInput(session: Session, token: AutonomyTurnToken, trust: InputTrust): boolean {
    const state = this.current(session)
    if (state?.token !== token) return false
    if (trust === 'internal') {
      if (!state.internal) this.sessions.set(session, { ...state, internal: true })
    } else {
      const tainted = state.tainted || trust === 'untrusted'
      this.sessions.set(session, { ...state, tainted, verified: trust === 'verified', byPrompt: false, authority: Symbol() })
    }
    return true
  }

  /**
   * Compute the restrictions on a task owner's admitted tool, whose class the admission fixes. The charter, duty,
   * task, and persistent cap levels, a spent trigger budget, and unavailable turn state apply as for any call.
   * The untrusted-input limit does not: the admission already names the only pages the call can reach.
   * @param agent - calling Agent.
   * @param actionClass - `read` or `write-domain`, from the admitted effect.
   * @param charter - the calling resident's charter.
   * @returns every level that went into the result.
   */
  evaluateAdmitted(agent: Agent, actionClass: 'read' | 'write-domain', charter: Charter): AutonomyEvaluation {
    return this.levels(agent, { kind: 'class', actionClass }, actionClass, charter, false)
  }

  /**
   * The lowest level the charter and the persistent cap allow, before any turn limit.
   * @param actionClass - class of the call.
   * @param charter - the resident's charter.
   * @returns the standing ceiling.
   */
  standingLevel(actionClass: ActionClass, charter: Charter): AutonomyLevel {
    return effectiveLevel(charter.autonomy[actionClass], [this.capOf(charter.residentId)?.level], false)
  }

  /** @inheritdoc */
  evaluate(
    agent: Agent, toolName: string, input: unknown, charter: Charter, effect?: ToolEffect, tool?: Readonly<ToolDefinition>,
    classified?: ActionClassification,
  ): AutonomyEvaluation {
    const classification = this.classifyEffect(agent, toolName, input, charter, effect, tool, classified)
    return this.levels(agent, classification, classification.actionClass, charter, true)
  }

  /** @inheritdoc */
  turnUntrusted(session: Session): boolean {
    return this.untrustedTurn(session, this.current(session))
  }

  /** @inheritdoc */
  turnInputTrust(session: Session): InputTrust {
    const state = this.current(session)
    if (!this.untrustedTurn(session, state)) return 'verified'
    if (state !== null && state !== undefined && !state.tainted && state.internal) return 'internal'
    return 'untrusted'
  }

  /** A turn without verified input, or without readable state, is untrusted. */
  private untrustedTurn(session: Session, state: SessionAutonomy | undefined | null): boolean {
    const ownVerified = state?.verified === true && !(state.byPrompt && this.historyUnverified(session))
    const inheritedVerified = !ownVerified && state !== null && state?.tainted !== true
      && session.header.parentSession !== undefined && this.hasVerifiedAncestor(session)
    return !ownVerified && !inheritedVerified
  }

  private levels(
    agent: Agent, classification: ActionClassification, actionClass: AutonomyActionClass, charter: Charter, limitUntrusted: boolean,
  ): AutonomyEvaluation {
    const state = this.current(agent.session)
    const turn = state?.limits
    const untrusted = this.untrustedTurn(agent.session, state)
    const charterClass = this.actionClassPolicy(actionClass).charterClass
    const charterLevel: AutonomyLevel = charterClass === undefined ? 0 : charter.autonomy[charterClass]
    const capLevel = this.capOf(charter.residentId)?.level
    return {
      available: state !== null,
      authority: state?.authority,
      residentId: charter.residentId,
      dutyId: turn?.duty?.id,
      classification,
      charterLevel,
      dutyLevel: turn?.duty?.autonomy,
      taskLevel: turn?.taskOverride,
      capLevel,
      untrusted,
      effectiveLevel: state === null || this.budgetSpent(agent.session)
        ? 0
        : effectiveLevel(charterLevel, [turn?.duty?.autonomy, turn?.taskOverride, capLevel], limitUntrusted && untrusted),
    }
  }
}
