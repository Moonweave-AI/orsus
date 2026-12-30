/**
 * Service Definition for the approval capability seam, covering requests, cancellation, audit, and per-session policy. Missing
 * answerers fail closed; grants apply only to the requested action.
 * @module @moonweaveai/orsus-user-approval
 */

import { createHash, randomUUID } from 'node:crypto'
import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createUserMessage, type ToolCallId } from '@moonweaveai/orsus-llm'
import type { ContextFormed } from '@moonweaveai/orsus-llm'
declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    'user-approval': { kind: 'user-approval' } & ContextFormed
  }
}

import { scopeTarget } from '@moonweaveai/orsus-scope'
import { endsSessionGrants, type Session, type SessionId } from '@moonweaveai/orsus-session'
import { SessionSeq } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-system-prompt'
import { hasAncestor } from '@moonweaveai/orsus-util-values'

declare module '@moonweaveai/cordis' {
  interface Context {
    approval: ApprovalService
  }
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * The session's approval policy was switched — log-only, durable,
     * replayable, never in the model transcript (the model learns the policy
     * from the runtime-context snapshot and live switch notices). The LAST
     * such event is the session's override.
     * `source: 'delegation'` marks an override seeded into a child; an absent
     * source is a runtime switch.
     */
    'approval/policy': {
      policy: ApprovalPolicy
      /** Marks an override seeded into a child at delegation. */
      source?: 'delegation'
    }
  }
}

import { APPROVAL_DECISION_SCOPES, ApprovalRequestId, isHighRiskApproval } from './types.ts'
import type {
  ApprovalDecisionOrigin, ApprovalDecisionReply, ApprovalDecisionScope, ApprovalOutcome, ApprovalRequestEvent,
  ApprovalSettledSignalReason, PendingApprovalSnapshot,
} from './types.ts'

export { ApprovalRequestId, APPROVAL_DECISION_SCOPES, APPROVAL_DECISION_SOURCES, settledApprovalOutcomeOf } from './types.ts'
export type {
  ApprovalDetails, ApprovalDecisionOrigin, ApprovalDecisionReply, ApprovalDecisionScope, ApprovalDecisionSource, ApprovalOutcome,
  ApprovalRiskLevel, ApprovalRiskTier, ApprovalSettledSignalReason, ComputerActApprovalPayload, PendingApprovalSnapshot,
} from './types.ts'

/** Every {@link ApprovalOutcome}, for runtime normalization of answerer returns. */
const OUTCOMES: readonly ApprovalOutcome[] = ['allowed-once', 'rejected', 'cancelled', 'unavailable']

/** Normalize an untrusted scope string to a valid {@link ApprovalDecisionScope}, or `undefined`. */
function normalizeScope(value: unknown): ApprovalDecisionScope | undefined {
  return typeof value === 'string' && (APPROVAL_DECISION_SCOPES as readonly string[]).includes(value)
    ? value as ApprovalDecisionScope
    : undefined
}

/** Normalize an answerer return value (string outcome or structured reply) into a closed outcome and optional scope. */
function normalizeAnswererResult(value: unknown): { readonly outcome: ApprovalOutcome; readonly scope?: ApprovalDecisionScope } {
  if (typeof value === 'string') {
    return { outcome: OUTCOMES.includes(value as ApprovalOutcome) ? value as ApprovalOutcome : 'unavailable' }
  }
  if (typeof value === 'object' && value !== null && 'outcome' in value) {
    const rawOutcome = (value as { readonly outcome?: unknown }).outcome
    const outcome: ApprovalOutcome = rawOutcome === 'allowed-once' || rawOutcome === 'rejected'
      ? rawOutcome
      : 'unavailable'
    const scope = outcome === 'unavailable' ? undefined : (normalizeScope((value as { readonly scope?: unknown }).scope) ?? 'once')
    return { outcome, ...(scope === undefined ? {} : { scope }) }
  }
  return { outcome: 'unavailable' }
}

/**
 * A session's approval policy — what happens to an {@link ApprovalService}
 * ask BEFORE any interactive answerer sees it:
 *
 * - `'ask'` (the default) — delegate to the composed answerers; with none
 *   composed the chain falls through to the fail-closed `'unavailable'`.
 * - `'auto'` — smart auto-approval mode: low-risk actions may be approved by
 *   policy gates before reaching this service, while escalated requests still
 *   delegate to the composed answerers (fail-closed without one).
 * - `'never'` — never prompt anyone: every ask resolves `'rejected'`
 *   deterministically. The strict headless stance (CI, unattended runs) and
 *   the policy whose outcome is knowable without asking.
 */
export type ApprovalPolicy = 'ask' | 'auto' | 'never'

/** Every {@link ApprovalPolicy}, for option advertisement and runtime validation of untrusted policy strings. */
export const APPROVAL_POLICIES: readonly ApprovalPolicy[] = ['ask', 'auto', 'never']

/** Model-facing statement for the deterministic `'never'` policy. */
const NEVER_SENTENCE = 'Approval prompts are disabled in this session: actions that require approval are rejected automatically — do not request sandbox escalation (do not set `sandbox_permissions`).'
/** Model-facing statement for an interactive policy that may still fail closed. */
const ASK_SENTENCE = 'Approval policy: ask. Operations that require approval may ask through the configured answerers; without an available answerer, the request fails closed.'
/** Model-facing statement for the smart auto-approval policy. */
const AUTO_SENTENCE = 'Approval policy: auto. Routine low-risk workspace operations are approved automatically; risky, destructive, out-of-workspace, or ambiguous operations ask through the configured answerers and fail closed without an available answerer.'

/** The optional `by` and `source` fields of an `approval/decided` payload for one origin. */
function originFields(origin: ApprovalDecisionOrigin | undefined): { by?: string; source?: ApprovalDecisionOrigin['source'] } {
  if (origin === undefined) return {}
  return { source: origin.source, ...origin.by === undefined ? {} : { by: origin.by } }
}

/** Whether a reported grant scope would cover later calls. */
function isStanding(scope: ApprovalDecisionScope | undefined): boolean {
  return scope !== undefined && scope !== 'once'
}

/**
 * Whether the log currently sits inside an open turn (a `turn/start` not yet
 * closed by a `turn/end`) — the {@link ApprovalService.request} precondition.
 * The audit pair must be turn-enclosed: the turn is the durable log's
 * commit/replay boundary, so a bare event appended between turns is
 * indistinguishable from a crash tail and silently dropped on reload.
 */
function canonicalizeForDigest(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForDigest)
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const prop: unknown = Reflect.get(value, key)
      if (prop !== undefined) out[key] = canonicalizeForDigest(prop)
    }
    return out
  }
  return value
}

/**
 * Compute a deterministic SHA-256 fingerprint binding an approval to the exact tool name and payload.
 * Changing any recipient, attachment, amount, target, account, or file argument yields a different digest.
 * @param toolName - exact tool or action identifier.
 * @param payload - structured arguments or target payload bound to the approval.
 * @returns hex SHA-256 digest of the canonicalized JSON representation.
 */
export function computeTargetFingerprint(toolName: string, payload: unknown): string {
  const encoded = JSON.stringify({ toolName, payload: canonicalizeForDigest(payload) })
  return createHash('sha256').update(encoded).digest('hex')
}

/** Copy the optional presentation fields of a request, omitting absent keys. */
function presentedFields(
  req: ApprovalRequest,
): Pick<
  ApprovalRequest,
  'callId' | 'reason' | 'displayReason' | 'actorName' | 'pluginId' | 'capability' | 'freshApproval'
  | 'riskTier' | 'riskLevel' | 'riskReason' | 'impactScope' | 'matchedRule' | 'agentId' | 'computerAct'
  | 'targetFingerprint' | 'policyRevision' | 'jobScoped' | 'similar'
> {
  return {
    ...(req.callId === undefined ? {} : { callId: req.callId }),
    ...(req.reason === undefined ? {} : { reason: req.reason }),
    ...(req.displayReason === undefined ? {} : { displayReason: req.displayReason }),
    ...(req.actorName === undefined ? {} : { actorName: req.actorName }),
    ...(req.pluginId === undefined ? {} : { pluginId: req.pluginId }),
    ...(req.capability === undefined ? {} : { capability: req.capability }),
    ...(req.freshApproval === undefined ? {} : { freshApproval: req.freshApproval }),
    ...(req.riskTier === undefined ? {} : { riskTier: req.riskTier }),
    ...(req.riskLevel === undefined ? {} : { riskLevel: req.riskLevel }),
    ...(req.riskReason === undefined ? {} : { riskReason: req.riskReason }),
    ...(req.impactScope === undefined ? {} : { impactScope: req.impactScope }),
    ...(req.matchedRule === undefined ? {} : { matchedRule: req.matchedRule }),
    ...(req.agentId === undefined ? {} : { agentId: req.agentId }),
    ...(req.computerAct === undefined ? {} : { computerAct: req.computerAct }),
    ...(req.targetFingerprint === undefined ? {} : { targetFingerprint: req.targetFingerprint }),
    ...(req.policyRevision === undefined ? {} : { policyRevision: req.policyRevision }),
    ...(req.jobScoped === undefined ? {} : { jobScoped: req.jobScoped }),
    ...(req.similar === undefined ? {} : { similar: req.similar }),
  }
}

function freshCallKey(sessionId: SessionId, callId: ToolCallId): string {
  return `${sessionId}\0${callId}`
}

/** Whether another job ever started in the Session, so its allowances "for this session" end with their job. */
function startsJobs(session: Session): boolean {
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const event = session.eventAt(SessionSeq(seq))
    if (event !== undefined && endsSessionGrants(event)) return true
  }
  return false
}

/**
 * Whether the Session log ends inside an open turn, which a follow-up cannot start a turn over.
 * @param session - the Session whose newest turn boundary event is read.
 * @returns `true` when the newest `turn/start` has no later `turn/end`.
 */
export function hasOpenTurn(session: Session): boolean {
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const type = session.eventAt(SessionSeq(seq))?.type
    if (type === 'turn/start') return true
    if (type === 'turn/end') return false
  }
  return false
}

/**
 * Append the sole durable representation of a session policy override. Invalid
 * values throw before the log changes; consumers fold the new value on each read.
 * @param session - the session the override belongs to.
 * @param policy - the policy in effect until the next switch.
 */
export function setApprovalPolicy(session: Session, policy: ApprovalPolicy): void {
  if (!APPROVAL_POLICIES.includes(policy)) {
    throw new TypeError('approval policy must be one of "ask", "auto", or "never"')
  }
  session.append('approval/policy', { policy })
}

/**
 * Readonly same-process permission question. `callId` links to an already
 * presented tool call, so arguments are not duplicated here.
 */
export interface ApprovalRequest extends ApprovalRequestEvent {
  /**
   * The agent on whose behalf the question is asked. Routes the question (a
   * UI answerer only answers for agents it owns) and receives the audit
   * events on its session log.
   */
  readonly agent: Agent
  /** The tool the question is about (presentation and audit). */
  readonly toolName: string
  /**
   * The exact tool call being decided, when the asker has one — lets a UI
   * attach the prompt to the tool call it already streamed.
   */
  readonly callId?: ToolCallId
  /** The asker's human-readable explanation of WHY it is asking. */
  readonly reason?: string
  /**
   * Aborting withdraws the question: the request settles `'cancelled'`
   * immediately and a late answer from a still-pending answerer is discarded.
   */
  readonly signal?: AbortSignal
}

/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * The deployment's default {@link ApprovalPolicy} for sessions without an
   * `approval/policy` override — `'ask'` delegates to the composed answerers
   * (fail-closed with none); `'never'` auto-rejects every ask without
   * prompting (the deterministic CI/unattended stance).
   */
  readonly policy?: ApprovalPolicy
}

interface InFlightApproval {
  readonly requestId: ApprovalRequestId
  readonly sessionId: SessionId
  readonly rootSessionId: SessionId
  readonly req: ApprovalRequest
  readonly originReq: ApprovalRequest
  readonly freshApproval: boolean
  readonly targetAgent: Agent
  readonly resolve: (outcome: ApprovalOutcome, origin?: ApprovalDecisionOrigin, scope?: ApprovalDecisionScope) => void
  readonly replayAborts: Set<AbortController>
}

/**
 * Approval service that applies session policy before answerers and logs every
 * ask/outcome pair to the requesting session. It exposes deterministic policy
 * changes to the model through the runtime-context snapshot and switch notices.
 */
export class ApprovalService extends Service {
  /** Origins that answerers reported for pending requests, read once when the request settles. */
  private readonly origins = new WeakMap<ApprovalRequestEvent, ApprovalDecisionOrigin>()
  /** Grant scopes reported alongside interactive approval decisions, read once when the request settles. */
  private readonly decisionScopes = new WeakMap<ApprovalRequestEvent, ApprovalDecisionScope>()
  /** Maps a routed dispatch payload back to the caller's original request for origin attribution. */
  private readonly dispatchParents = new WeakMap<ApprovalRequestEvent, ApprovalRequestEvent>()
  /** Active in-flight approval requests, keyed by service-issued request id. */
  private readonly pending = new Map<ApprovalRequestId, InFlightApproval>()
  /** Tool calls marked as requiring a fresh human decision, tracked by active disposer tokens. */
  private readonly freshCalls = new Map<string, Set<symbol>>()
  /** Requests that are approved one time only: high-risk, or demanding a fresh decision. */
  private readonly oneTimeRequests = new WeakSet<ApprovalRequestEvent>()

  static Config: z<Config> = z.object({
    policy: z.union(['ask', 'auto', 'never'] as const).default('ask'),
  })

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'approval')

    const effective = (agent: Agent): ApprovalPolicy => this.effectivePolicy(agent.session)

    // The complete current value travels after retained history, so switching
    // policy does not rewrite the stable system-prompt cache prefix.
    ctx.inject(['systemPrompt'], (scope: Context) => {
      scope.systemPrompt.context({
        name: 'approval:policy',
        order: scope.systemPrompt.getContextOrder('APPROVAL_POLICY'),
        text: (context) => {
          const agent = context.agent
          // A bare assemble() (tests, diagnostics) has no session to state.
          if (agent === undefined) return ''
          const policy = effective(agent)
          return policy === 'never' ? NEVER_SENTENCE : policy === 'auto' ? AUTO_SENTENCE : ASK_SENTENCE
        },
      })
    })
  }

  /**
   * Switch one live agent's policy and queue the transition for its next model
   * step. Mode switches apply to the next new action only and never batch-approve
   * pending requests. Session initialization uses {@link setApprovalPolicy}
   * directly because there is no previously visible policy to change.
   * @param agent - the live agent whose policy is changing.
   * @param policy - the new effective policy.
   */
  setPolicy(agent: Agent, policy: ApprovalPolicy): void {
    const previous = this.effectivePolicy(agent.session)
    if (previous === policy) return
    setApprovalPolicy(agent.session, policy)
    agent.inject(createUserMessage({
      content: [{
        type: 'text',
        text: `The approval policy changed from "${previous}" to "${policy}" (changed by the user).`,
      }],
      source: { kind: 'user-approval' },
    }))
  }

  /**
   * Mark one pending tool call as requiring a fresh human decision of that call alone, even when the approval
   * request is routed through the tool runtime without passing `freshApproval` directly.
   * @param sessionId - Session owning the tool call.
   * @param callId - exact tool call id.
   * @returns idempotent disposer that clears this mark.
   */
  requireFreshApproval(sessionId: SessionId, callId: ToolCallId): () => void {
    const key = freshCallKey(sessionId, callId)
    const token = Symbol('freshApproval')
    const active = this.freshCalls.get(key) ?? new Set<symbol>()
    active.add(token)
    this.freshCalls.set(key, active)
    return () => {
      active.delete(token)
      if (active.size === 0) this.freshCalls.delete(key)
    }
  }

  /**
   * List active in-flight approval requests, optionally filtered to one Session or its descendants.
   * @param sessionId - when supplied, returns requests belonging to this Session or rooted at it.
   * @returns detached snapshots of matching pending requests.
   */
  listPending(sessionId?: SessionId): PendingApprovalSnapshot[] {
    const out: PendingApprovalSnapshot[] = []
    for (const entry of this.pending.values()) {
      if (sessionId !== undefined
        && entry.sessionId !== sessionId
        && entry.rootSessionId !== sessionId
        && !hasAncestor(entry.sessionId, sessionId, id => this.parentSessionOf(id))) {
        continue
      }
      out.push({
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        rootSessionId: entry.rootSessionId,
        toolName: entry.req.toolName,
        ...presentedFields(entry.req),
      })
    }
    return out
  }

  /**
   * Settle one in-flight approval request by id with single-consumption semantics.
   * When `expected` supplies `targetFingerprint` or `policyRevision` and the pending request no longer matches,
   * the request is invalidated (`'cancelled'` with source `'policy'`) and `false` is returned.
   * @param requestId - identifier of the pending request.
   * @param decision - decision outcome or structured reply with optional grant scope (`'once' | 'session' | 'always'`).
   * @param origin - optional decision origin recorded on `approval/decided`.
   * @param scope - optional grant scope overriding the default `'once'` when `decision` is a plain outcome string.
   * @param expected - optional payload fingerprint and policy revision guard preventing stale approvals.
   * @returns true when a matching in-flight request was settled; false when absent, already settled, or invalidated.
   */
  resolvePending(
    requestId: ApprovalRequestId,
    decision: ApprovalOutcome | ApprovalDecisionReply,
    origin?: ApprovalDecisionOrigin,
    scope?: ApprovalDecisionScope,
    expected?: { readonly targetFingerprint?: string; readonly policyRevision?: number },
  ): boolean {
    const entry = this.pending.get(requestId)
    if (entry === undefined) return false
    if (expected?.targetFingerprint !== undefined && entry.req.targetFingerprint !== expected.targetFingerprint) {
      entry.resolve('cancelled', { source: 'policy' })
      return false
    }
    if (expected?.policyRevision !== undefined && entry.req.policyRevision !== expected.policyRevision) {
      entry.resolve('cancelled', { source: 'policy' })
      return false
    }
    const normalized = normalizeAnswererResult(decision)
    const effectiveScope = normalizeScope(scope) ?? normalized.scope ?? normalizeScope(origin?.scope)
    // A standing answer to a high-risk request is refused and the request keeps waiting.
    if (isHighRiskApproval(entry.req) && isStanding(effectiveScope)) return false
    entry.resolve(normalized.outcome, origin, effectiveScope)
    return true
  }

  /**
   * Re-dispatch every in-flight approval for a Session (or its child Sessions) across the `approval/request`
   * waterfall with `replayed: true` so a re-attached Client UI immediately renders the live approval card.
   * @param sessionId - Session (or root Session) whose pending approvals should replay.
   * @returns number of in-flight approvals re-dispatched.
   */
  replayPending(sessionId: SessionId): number {
    let count = 0
    for (const entry of [...this.pending.values()]) {
      if (entry.sessionId !== sessionId
        && entry.rootSessionId !== sessionId
        && !hasAncestor(entry.sessionId, sessionId, id => this.parentSessionOf(id))) {
        continue
      }
      count += 1
      const abort = new AbortController()
      entry.replayAborts.add(abort)
      const replayedReq: ApprovalRequestEvent = {
        agent: entry.targetAgent,
        requestId: entry.requestId,
        sourceSessionId: entry.sessionId,
        replayed: true,
        toolName: entry.req.toolName,
        ...presentedFields(entry.req),
        signal: abort.signal,
      }
      this.dispatchParents.set(replayedReq, entry.originReq)
      if (entry.req.freshApproval === true) this.oneTimeRequests.add(replayedReq)
      void Promise.resolve().then(
        () => this.ctx.waterfall(
          scopeTarget(entry.targetAgent, entry.targetAgent), 'approval/request', replayedReq,
          () => Promise.resolve<ApprovalOutcome>('unavailable'),
        ),
      ).then(
        (rawOutcome) => {
          entry.replayAborts.delete(abort)
          const normalized = normalizeAnswererResult(rawOutcome)
          if (normalized.outcome === 'allowed-once' || normalized.outcome === 'rejected') {
            entry.resolve(normalized.outcome, this.origins.get(replayedReq), normalized.scope)
          }
        },
        () => {
          entry.replayAborts.delete(abort)
        },
      )
    }
    return count
  }

  /**
   * Ask the composed answerers to decide one readonly same-process request.
   * The service borrows the request, agent, session, and live signal directly.
   * The request requires an open turn because the audit pair must be enclosed
   * by the durable log's commit/replay boundary; an idle ask rejects before
   * appending anything. The answerer phase always produces an outcome: an
   * aborted signal yields `'cancelled'`, a missing or throwing answerer yields
   * `'unavailable'` (fail closed), and a rogue non-vocabulary return value is
   * normalized to `'unavailable'`. A failure that prevents either audit append
   * from committing still rejects because returning an unlogged decision would
   * violate the pair. Session contains post-commit observer failures, so an
   * authoritative append cannot reject the request or suppress its matching
   * audit event.
   * @param req - the pending decision (agent, tool identity, reason, signal).
   * @returns the closed outcome; `'allowed-once'` is the only grant.
   * @throws when no turn is open or either audit event fails before the session
   *   append commit point.
   */
  async request(req: ApprovalRequest): Promise<ApprovalOutcome> {
    const session = req.agent.session
    if (!hasOpenTurn(session)) {
      throw new Error(
        'approval.request() outside an open turn: the approval/asked + approval/decided audit pair '
        + 'must be turn-enclosed (a bare event between turns is crash-tail garbage on reload). '
        + 'Ask from inside the turn that needs the decision.',
      )
    }
    const id = req.requestId !== undefined && !this.pending.has(req.requestId)
      ? req.requestId
      : ApprovalRequestId(randomUUID())
    session.append('approval/asked', {
      id,
      toolName: req.toolName,
      ...req.callId !== undefined ? { callId: req.callId } : {},
      ...req.reason !== undefined ? { reason: req.reason } : {},
    })
    const outcome = await this.decide(id, req, session)
    const origin = this.origins.get(req) ?? (this.effectivePolicy(session) === 'never' ? { source: 'policy' as const } : undefined)
    const scope = this.decisionScopeOf(req)
    session.append('approval/decided', {
      id,
      outcome,
      ...originFields(origin),
      ...(scope === undefined ? {} : { scope }),
    })
    return outcome
  }

  /**
   * Ask the composed answerers to decide one request and return both the closed outcome and any
   * interactive grant scope (`'once' | 'session' | 'always'`, defaulting to `'once'`).
   * @param req - the pending decision request.
   * @returns the closed outcome paired with the resolved grant scope.
   */
  async requestWithDecision(
    req: ApprovalRequest,
  ): Promise<{ readonly outcome: ApprovalOutcome; readonly scope: ApprovalDecisionScope }> {
    const outcome = await this.request(req)
    return { outcome, scope: this.decisionScopeOf(req) ?? 'once' }
  }

  /**
   * Read the interactive grant scope recorded when `req` settled, if any.
   * @param req - the request object passed to {@link request} or received by an answerer.
   * @returns `'once'`, `'session'`, or `'always'`, or `undefined` when no scope was reported.
   */
  decisionScopeOf(req: ApprovalRequestEvent): ApprovalDecisionScope | undefined {
    const scope = this.decisionScopes.get(req) ?? normalizeScope(this.origins.get(req)?.scope)
    return this.oneTimeRequests.has(req) && isStanding(scope) ? undefined : scope
  }

  /**
   * Read who or what an answerer reported as deciding `req`, for a caller that stores a lasting choice made on it.
   * @param req - the request object passed to {@link request} or received by an answerer.
   * @returns the reported origin, or `undefined` when no answerer reported one.
   */
  originOf(req: ApprovalRequestEvent): ApprovalDecisionOrigin | undefined {
    const parent = this.dispatchParents.get(req)
    return this.origins.get(req) ?? (parent === undefined ? undefined : this.origins.get(parent))
  }

  /**
   * Report which person answers a pending request in the conversation. The Host calls this when it admits the answer,
   * because only the connection knows who is calling; the answer itself settles the request afterwards.
   * @param requestId - identifier of the pending request.
   * @param by - principal id of the answering person.
   * @returns false when no such request is pending.
   */
  noteAnsweringPerson(requestId: ApprovalRequestId, by: string): boolean {
    const entry = this.pending.get(requestId)
    if (entry === undefined) return false
    this.noteDecision(entry.originReq, { by, source: 'inline' })
    return true
  }

  /**
   * Report who or what decided a pending request. An answerer calls this with the request it received, before it
   * returns the outcome; `request` then logs the origin on `approval/decided`. A request that no answerer annotated
   * logs no origin, except that the `never` policy logs `source: 'policy'`.
   * @param req - the request object the answerer received.
   * @param origin - the deciding principal, when known, and the source of the decision.
   */
  noteDecision(req: ApprovalRequestEvent, origin: ApprovalDecisionOrigin): void {
    this.origins.set(req, origin)
    const scope = normalizeScope(origin.scope)
    if (scope !== undefined) this.decisionScopes.set(req, scope)
    const parent = this.dispatchParents.get(req)
    if (parent !== undefined) {
      this.origins.set(parent, origin)
      if (scope !== undefined) this.decisionScopes.set(parent, scope)
    }
  }

  /**
   * Log an approval that a trusted caller resolved without asking an answerer, such as a stored allowance.
   * Appends the `approval/asked` and `approval/decided` pair with outcome `allowed-once`. The caller itself
   * applies the grant to the action.
   * @param agent - the agent whose session logs the pair.
   * @param decision - the tool, optional call id and reason, and the origin of the decision.
   * @throws when no turn is open or either audit event fails before the session append commit point.
   */
  record(
    agent: Agent,
    decision: {
      readonly toolName: string
      readonly callId?: ToolCallId | undefined
      readonly reason?: string | undefined
      readonly origin: ApprovalDecisionOrigin
    },
  ): void {
    const session = agent.session
    if (!hasOpenTurn(session)) {
      throw new Error('approval.record() outside an open turn: the approval/asked + approval/decided audit pair must be turn-enclosed.')
    }
    const id = ApprovalRequestId(randomUUID())
    session.append('approval/asked', {
      id,
      toolName: decision.toolName,
      ...decision.callId !== undefined ? { callId: decision.callId } : {},
      ...decision.reason !== undefined ? { reason: decision.reason } : {},
    })
    session.append('approval/decided', { id, outcome: 'allowed-once', ...originFields(decision.origin) })
  }

  /**
   * The session's effective policy: its own `approval/policy` fold, else the
   * configured default (the schema already defaulted an omitted policy to
   * `'ask'`; the `??` only narrows the optional-input TYPE).
   * @param session - the exact accepted session whose policy applies.
   * @returns the policy every ask for this session resolves under right now.
   */
  effectivePolicy(session: Session): ApprovalPolicy {
    return this.overrideOf(session) ?? this.config.policy ?? 'ask'
  }

  /**
   * Read the session override without applying the configured default.
   * @param session - session whose log supplies the override.
   * @returns the last logged policy, or `undefined` without one.
   */
  overrideOf(session: Session): ApprovalPolicy | undefined {
    for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event = session.eventAt(SessionSeq(seq))
      if (event?.type === 'approval/policy') return event.data.policy
    }
    return undefined
  }

  /** Resolve the root Session id by walking `header.parentSession` with cycle protection. */
  private resolveRootSessionId(session: Session): SessionId {
    const sessions = this.ctx.get('sessions')
    const visited = new Set<SessionId>([session.id])
    let current: Session = session
    for (;;) {
      const parentId: SessionId | undefined = current.header.parentSession
      if (parentId === undefined || visited.has(parentId)) return current.id
      visited.add(parentId)
      const parent: Session | undefined = sessions?.get(parentId)
      if (parent === undefined) return parentId
      current = parent
    }
  }

  /** Resolve the live root Agent along `header.parentSession` so child approvals render in the root conversation. */
  private resolveRootAgent(agent: Agent): Agent {
    const parentId0 = agent.session.header.parentSession
    if (parentId0 === undefined) return agent
    const agents = this.ctx.get('agents')
    if (agents === undefined) return agent
    const sessions = this.ctx.get('sessions')
    const visited = new Set<SessionId>([agent.session.id])
    let currentSession: Session | undefined = agent.session
    let resolved: Agent = agent
    while (currentSession !== undefined) {
      const parentId: SessionId | undefined = currentSession.header.parentSession
      if (parentId === undefined || visited.has(parentId)) break
      visited.add(parentId)
      const parentAgent = agents.get(parentId)
      if (parentAgent !== undefined) {
        resolved = parentAgent
        if (agents.roots().includes(parentAgent)) return parentAgent
        currentSession = parentAgent.session
        continue
      }
      currentSession = sessions?.get(parentId)
    }
    return resolved
  }

  /** The Session that `id` was started from, read from the live Session or its Agent. */
  private parentSessionOf(id: SessionId): SessionId | undefined {
    const session = this.ctx.get('sessions')?.get(id) ?? this.ctx.get('agents')?.get(id)?.session
    return session?.header.parentSession
  }

  /**
   * Dispatch the waterfall, contained and raced against the request signal and live unblocking.
   * @param id - service-issued request id.
   * @param req - the borrowed public request.
   * @param session - the request agent's session used for policy lookup.
   * @returns the normalized closed outcome.
   */
  private async decide(id: ApprovalRequestId, req: ApprovalRequest, session: Session): Promise<ApprovalOutcome> {
    const signal = req.signal
    if (signal?.aborted) return 'cancelled'
    const freshApproval = req.freshApproval === true
      || (req.callId !== undefined && this.freshCalls.has(freshCallKey(session.id, req.callId)))
    // The 'never' policy is decided HERE, before any dispatch: a listener
    // registered with `prepend: true` after this service mounts would sit
    // ahead of any gate LISTENER, so a listener-shaped gate cannot keep the
    // documented promise that 'never' rejects deterministically regardless
    // of registration order — only the service's own request path can.
    // Mandatory `freshApproval` confirmations (e.g. external-send, publish,
    // deploy, sensitive CUA) still prompt the human even under `never`.
    if (!freshApproval && this.effectivePolicy(session) === 'never') return 'rejected'
    // A high-risk request still honors `never` above; past it, it is approved one time only.
    const oneTime = freshApproval || isHighRiskApproval(req)
    const marked: ApprovalRequest = oneTime && req.freshApproval !== true
      ? { ...req, freshApproval: true }
      : req
    const effectiveReq: ApprovalRequest = !oneTime && startsJobs(session) ? { ...marked, jobScoped: true } : marked
    if (oneTime) this.oneTimeRequests.add(req)
    const rootSessionId = this.resolveRootSessionId(session)
    const targetAgent = this.resolveRootAgent(req.agent)
    const dispatchAbort = new AbortController()
    const onCallerAbortForDispatch = (): void => { dispatchAbort.abort(signal?.reason) }
    if (signal !== undefined) {
      signal.addEventListener('abort', onCallerAbortForDispatch, { once: true })
    }
    const dispatchReq: ApprovalRequestEvent = {
      ...effectiveReq,
      requestId: id,
      signal: dispatchAbort.signal,
      ...(targetAgent === req.agent ? {} : { agent: targetAgent, sourceSessionId: session.id }),
    }
    this.dispatchParents.set(dispatchReq, req)
    if (oneTime) this.oneTimeRequests.add(dispatchReq)

    const replayAborts = new Set<AbortController>()
    let settled = false
    let finish!: (outcome: ApprovalOutcome, origin?: ApprovalDecisionOrigin, scope?: ApprovalDecisionScope) => void
    const decision = new Promise<ApprovalOutcome>((resolve) => {
      finish = (outcome, origin, scope) => {
        if (settled) return
        settled = true
        this.pending.delete(id)
        const effectiveScope = normalizeScope(scope) ?? normalizeScope(origin?.scope)
        // An answerer that replies with a standing grant to a high-risk request has not approved this call.
        const rejectedStandingOnHighRisk = isHighRiskApproval(req) && outcome === 'allowed-once' && isStanding(effectiveScope)
        const finalOutcome: ApprovalOutcome = rejectedStandingOnHighRisk ? 'unavailable' : outcome
        if (!rejectedStandingOnHighRisk) {
          if (origin !== undefined && !this.origins.has(req)) this.origins.set(req, origin)
          if (effectiveScope !== undefined && !this.decisionScopes.has(req)) {
            this.decisionScopes.set(req, effectiveScope)
          }
        }
        const settledReason: ApprovalSettledSignalReason = {
          kind: 'approval-settled',
          requestId: id,
          outcome: finalOutcome,
        }
        if (!dispatchAbort.signal.aborted) dispatchAbort.abort(settledReason)
        for (const abort of replayAborts) {
          if (!abort.signal.aborted) abort.abort(settledReason)
        }
        resolve(finalOutcome)
      }
    })

    const entry: InFlightApproval = {
      requestId: id,
      sessionId: session.id,
      rootSessionId,
      req: effectiveReq,
      originReq: req,
      freshApproval: oneTime,
      targetAgent,
      resolve: finish,
      replayAborts,
    }
    this.pending.set(id, entry)

    const onAbort = (): void => { finish('cancelled') }
    signal?.addEventListener('abort', onAbort, { once: true })

    // Enter the promise chain BEFORE dispatching: a listener that throws
    // SYNCHRONOUSLY (before its first await) must land in the same rejection
    // path as an async one — `Promise.resolve(call())` would let it escape
    // the containment into the caller.
    void Promise.resolve().then(
      () => this.ctx.waterfall(
        scopeTarget(targetAgent, targetAgent), 'approval/request', dispatchReq,
        () => Promise.resolve<ApprovalOutcome>('unavailable'),
      ),
    ).then<
      { readonly outcome: ApprovalOutcome; readonly scope?: ApprovalDecisionScope },
      { readonly outcome: ApprovalOutcome; readonly scope?: ApprovalDecisionScope }
    >(
      // Normalize a rogue (non-vocabulary) answerer return to the fail-closed
      // outcome instead of leaking it into callers' closed-union switches.
      rawOutcome => normalizeAnswererResult(rawOutcome),
      // A throwing answerer must fail the QUESTION closed, not the caller's
      // tool call open — the seam contains its callbacks.
      () => ({ outcome: 'unavailable' }),
    ).then(({ outcome, scope }) => {
      finish(outcome, undefined, scope)
    })

    try {
      return await decision
    } finally {
      this.pending.delete(id)
      signal?.removeEventListener('abort', onAbort)
      signal?.removeEventListener('abort', onCallerAbortForDispatch)
      if (!dispatchAbort.signal.aborted) dispatchAbort.abort()
      for (const abort of replayAborts) {
        if (!abort.signal.aborted) abort.abort()
      }
      replayAborts.clear()
    }
  }
}

export default ApprovalService
