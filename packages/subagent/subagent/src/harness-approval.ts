/**
 * Unified approval forwarding seam for external harness adapters (ACP, Claude Code,
 * Codex, and custom CLIs). Routes incoming harness permission requests through
 * Orsus's canonical `ctx.approval` service and active permission preset
 * (`ask` / `auto` / `full` / `never`), falling back fail-closed when unattended.
 *
 * @module @moonweaveai/orsus-subagent/harness-approval
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import {
  hasOpenTurn,
  type ApprovalDecisionOrigin,
  type ApprovalDetails,
  type ApprovalOutcome,
  type ApprovalPolicy,
  type ApprovalRequest,
  type ApprovalRiskLevel,
  type ApprovalRiskTier,
  type ApprovalService,
} from '@moonweaveai/orsus-user-approval'
import { isHighRiskApproval } from '@moonweaveai/orsus-user-approval/types'
import { describeHarnessAction } from './harness-action-text.ts'
import type { HarnessAction, HarnessLocalizedText, HarnessPendingApproval, HarnessPermissionMode } from './harness-types.ts'

/** External harness permission question forwarded to Orsus approval policies. */
export interface HarnessApprovalForwardRequest {
  /** Harness identifier originating the request (e.g. `acp`, `claude-code`, `codex`). */
  readonly harnessId: string
  /** Optional Fleet scheduler run id when dispatched interactively without a parent Agent. */
  readonly runId?: string | undefined
  /** Tool or action name requested by the child harness. */
  readonly toolName: string
  /** Normalized action kind (`read`, `search`, `edit`, `execute`, `delete`, `fetch`, etc.). */
  readonly kind?: string | undefined
  /** Optional concise description of why the harness is asking; the description of `action` replaces it. */
  readonly reason?: string | undefined
  /** What the harness wants to do. The question names it, and Orsus rules decide on it. */
  readonly action?: HarnessAction | undefined
  /** Folder the harness works in. */
  readonly cwd?: string | undefined
  /** Optional delegating parent Agent whose session owns the policy and audit log. */
  readonly parent?: Agent | undefined
  /** Explicit Fleet permission mode (`ask`, `auto`, `full`) applied when `parent` is absent. */
  readonly permissionMode?: HarnessPermissionMode | undefined
  /** Cancellation signal bound to the child run. */
  readonly signal?: AbortSignal | undefined
  /** Static unattended fallback when `ctx.approval` or an open parent turn is unavailable. */
  readonly unattendedFallback?: 'allow' | 'reject' | undefined
}

/** Normalized decision returned to the calling harness adapter. */
export interface HarnessApprovalForwardResult {
  /** Final permission outcome enforced on the child harness. */
  readonly decision: 'allowed' | 'denied' | 'cancelled'
  /** Effective Orsus mode that produced this decision. */
  readonly mode: 'full' | 'auto' | 'ask' | 'never' | 'unattended-allow' | 'unattended-reject'
  /** Safe concise explanation suitable for audit diagnostics. */
  readonly reason: string
}

const LOW_RISK_KINDS: ReadonlySet<string> = new Set([
  'read',
  'search',
  'think',
  'glob',
  'grep',
  'list',
  'inspect',
])

const HIGH_RISK_KINDS: ReadonlySet<string> = new Set([
  'delete',
  'execute',
  'shell',
  'bash',
  'command',
  'permission',
  'permissions',
])

const DESTRUCTIVE_TOOL_PATTERN = /(?:^|[:/._-])(rm|delete|remove|drop|exec|bash|shell|sudo|push|deploy|kill)(?:$|[:/._-])/iu

/**
 * Classify an external harness action by kind and name when autonomy is absent.
 * @param kind - normalized action category from the harness protocol.
 * @param toolName - tool identifier requested by the harness.
 * @returns deterministic risk level used by auto-approval and UI cards.
 */
export function classifyHarnessApprovalRisk(kind: string | undefined, toolName: string): ApprovalRiskLevel {
  const normalizedKind = kind?.trim().toLowerCase() ?? ''
  if (HIGH_RISK_KINDS.has(normalizedKind) || DESTRUCTIVE_TOOL_PATTERN.test(toolName)) {
    return 'high'
  }
  if (LOW_RISK_KINDS.has(normalizedKind)) {
    return 'low'
  }
  if (normalizedKind === 'edit' || normalizedKind === 'move' || normalizedKind === 'write' || normalizedKind === 'fetch') {
    return 'medium'
  }
  return 'medium'
}

interface DuckPermissionPresetsService {
  current?(session: Agent['session']): string | undefined
}

type AskDetails = Pick<ApprovalDetails,
  | 'displayReason' | 'riskTier' | 'riskLevel' | 'riskReason' | 'impactScope' | 'matchedRule' | 'similar' | 'capability'
  | 'freshApproval'>

type StandingScope = 'session' | 'always'

/** What the autonomy rules answer for one harness action. */
type HarnessDecision =
  | { readonly action: 'allow'; readonly reason: string; readonly origin: ApprovalDecisionOrigin }
  | { readonly action: 'deny'; readonly reason: string }
  | {
    readonly action: 'ask'
    readonly details: AskDetails
    remember(scope: StandingScope, grantedBy?: string): Promise<void>
  }

type HarnessAsk = Extract<HarnessDecision, { readonly action: 'ask' }>

/** One action as the autonomy rules take it, without whom it is asked for. */
interface AskedAction {
  readonly harnessId: string
  readonly toolName: string
  readonly action: HarnessAction
  readonly cwd?: string
  readonly reason: string
  readonly signal?: AbortSignal
}

/** A worker that no Session started, as the autonomy rules take it. */
interface WorkerRun {
  readonly id: string
  readonly permissionMode: HarnessPermissionMode
  readonly folder: string
  /** What a person wrote to the worker. */
  readonly task: readonly string[]
}

// Release packages cannot depend on the experimental autonomy package.
interface HarnessAutonomy {
  readonly riskPolicy: {
    assess(input: {
      readonly toolName: string
      readonly arguments: undefined
      readonly writeRoots: readonly string[]
    }): { readonly tier: ApprovalRiskTier; readonly riskLevel: ApprovalRiskLevel }
  }
  decideHarnessAction?(request: AskedAction & (
    | { readonly agent: Agent; readonly pendingInput?: readonly UserMessage[] }
    | { readonly run: WorkerRun }
  )): Promise<HarnessDecision>
}

type QueueVerdict = 'allow' | 'allow-session' | 'allow-always' | 'deny' | 'cancelled'

interface DuckFleetApprovalQueue {
  getRun?(runId: string): unknown
  runInstructions?(runId: string): {
    readonly folder: string
    readonly task: readonly string[]
    readonly pendingInput?: readonly UserMessage[] | undefined
  } | undefined
  requestFleetApproval?(request: Omit<HarnessPendingApproval, 'approvalId' | 'createdAt' | 'riskLevel'> & {
    readonly riskLevel: ApprovalRiskLevel
    readonly signal?: AbortSignal | undefined
  }): Promise<QueueVerdict>
}

/** The parts of one question that every answerer receives. */
interface Question {
  readonly request: HarnessApprovalForwardRequest
  readonly toolLabel: string
  readonly reason: string
  readonly displayReason: ReturnType<typeof describeHarnessAction> | undefined
  readonly fallback: 'allow' | 'reject'
}

/** Read the live signal: it can change across every awaited answer. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function cancelledBeforeDecision(): HarnessApprovalForwardResult {
  return { decision: 'cancelled', mode: 'ask', reason: 'Harness run was cancelled before permission decision' }
}

function deniedByNever(): HarnessApprovalForwardResult {
  return { decision: 'denied', mode: 'never', reason: 'Denied deterministically under approval policy "never"' }
}

/** Record an approval that needed no question; a turn that closed meanwhile has no place for the record. */
function recordAllowed(
  approval: ApprovalService | undefined,
  parent: Agent | undefined,
  question: Pick<Question, 'toolLabel' | 'reason'>,
  origin: ApprovalDecisionOrigin,
): void {
  if (approval === undefined || parent === undefined || !hasOpenTurn(parent.session)) return
  try {
    approval.record(parent, { toolName: question.toolLabel, reason: question.reason, origin })
  } catch (_error: unknown) {
    // The turn closed concurrently; the action is allowed whether or not the audit pair was appended.
  }
}

/** Store the standing answer a person gave; a failure leaves this call allowed and is logged. */
async function keepAnswer(
  ctx: Context,
  harnessId: string,
  asked: HarnessAsk,
  scope: StandingScope,
  grantedBy: string | undefined,
): Promise<void> {
  try {
    await asked.remember(scope, grantedBy)
  } catch (error: unknown) {
    ctx.logger.warn(`subagent: the standing approval for harness "${harnessId}" was not stored: %o`, error)
  }
}

function fromQueue(verdict: QueueVerdict, mode: HarnessPermissionMode): HarnessApprovalForwardResult {
  if (verdict === 'cancelled') {
    return { decision: 'cancelled', mode, reason: `Cancelled while awaiting Fleet Console approval under mode "${mode}"` }
  }
  return verdict === 'deny'
    ? { decision: 'denied', mode, reason: `Denied via Fleet Console interactive queue under mode "${mode}"` }
    : { decision: 'allowed', mode, reason: `Approved via Fleet Console interactive queue under mode "${mode}"` }
}

function fromOutcome(outcome: ApprovalOutcome, policy: ApprovalPolicy): HarnessApprovalForwardResult {
  switch (outcome) {
    case 'allowed-once':
      return { decision: 'allowed', mode: policy, reason: `Approved via ctx.approval under policy "${policy}"` }
    case 'cancelled':
      return { decision: 'cancelled', mode: policy, reason: `Cancelled while awaiting approval under policy "${policy}"` }
    case 'rejected':
      return { decision: 'denied', mode: policy, reason: `Rejected via ctx.approval under policy "${policy}"` }
    case 'unavailable':
      return {
        decision: 'denied',
        mode: policy,
        reason: `Denied fail-closed: no approval answerer available under policy "${policy}"`,
      }
  }
}

function withoutAnyoneToAsk(fallback: 'allow' | 'reject'): HarnessApprovalForwardResult {
  return fallback === 'allow'
    ? { decision: 'allowed', mode: 'unattended-allow', reason: 'Allowed by unattended harness permission policy' }
    : { decision: 'denied', mode: 'unattended-reject', reason: 'Denied fail-closed: no live approval context available' }
}

function outsideTurn(fallback: 'allow' | 'reject'): HarnessApprovalForwardResult {
  return fallback === 'allow'
    ? { decision: 'allowed', mode: 'unattended-allow', reason: 'Allowed by unattended fallback outside an open parent turn' }
    : { decision: 'denied', mode: 'unattended-reject', reason: 'Denied fail-closed outside an open parent turn' }
}

/** The description of the action, followed by why the rules ask. */
function explained(
  said: Question['displayReason'],
  why: HarnessLocalizedText | undefined,
): HarnessLocalizedText | undefined {
  if (said === undefined || why === undefined) return said ?? why
  return { en: `${said.en}\n${why.en}`, zh: `${said.zh}\n${why.zh ?? why.en}` }
}

/** Who answers a question of the rules: the worker's tab, else the parent conversation. */
type Answerer =
  | { readonly parent: Agent; readonly queue: DuckFleetApprovalQueue | undefined }
  | { readonly parent?: undefined; readonly queue: DuckFleetApprovalQueue }

/** Put the autonomy rules' decision into effect, asking in the worker's tab or the parent conversation. */
async function decideByRules(
  ctx: Context,
  decide: (asked: AskedAction) => Promise<HarnessDecision>,
  question: Question,
  { parent, queue }: Answerer,
  declaredRisk: ApprovalRiskLevel,
): Promise<HarnessApprovalForwardResult> {
  const { request, reason, toolLabel, fallback } = question
  const approval = ctx.get('approval')
  const policy: ApprovalPolicy = (parent === undefined ? undefined : approval?.effectivePolicy(parent.session)) ?? 'ask'
  const mode = (parent === undefined ? request.permissionMode : policy) === 'auto' ? 'auto' : 'ask'
  const decision = await decide({
    harnessId: request.harnessId,
    toolName: request.toolName,
    action: request.action ?? { kind: 'other' },
    ...request.cwd === undefined ? {} : { cwd: request.cwd },
    reason,
    ...request.signal === undefined ? {} : { signal: request.signal },
  })
  if (isAborted(request.signal)) return cancelledBeforeDecision()
  if (decision.action === 'allow') {
    recordAllowed(approval, parent, question, decision.origin)
    return { decision: 'allowed', mode, reason: decision.reason }
  }
  if (decision.action === 'deny') return { decision: 'denied', mode, reason: decision.reason }

  const { displayReason: why, ...details } = decision.details
  const displayReason = explained(question.displayReason, why)
  const signal = request.signal === undefined ? {} : { signal: request.signal }

  if (queue?.requestFleetApproval !== undefined) {
    const { riskLevel, similar, ...rest } = details
    // A high-risk or fresh decision is answered one time only, as `ctx.approval` does.
    const oneTime = details.freshApproval === true || isHighRiskApproval(details)
    const verdict = await queue.requestFleetApproval({
      ...rest,
      runId: request.runId as string,
      harnessId: request.harnessId,
      toolName: request.toolName,
      kind: request.kind,
      riskLevel: riskLevel ?? (details.riskTier === 3 ? 'high' : declaredRisk),
      reason,
      ...displayReason === undefined ? {} : { displayReason },
      ...similar === undefined || oneTime ? {} : { similar },
      workerAllowance: false,
      ...signal,
    })
    if (verdict === 'allow-session' || verdict === 'allow-always') {
      await keepAnswer(ctx, request.harnessId, decision, verdict === 'allow-session' ? 'session' : 'always', undefined)
    }
    return fromQueue(verdict, mode)
  }

  if (approval === undefined || parent === undefined) return withoutAnyoneToAsk(fallback)
  if (!hasOpenTurn(parent.session)) return outsideTurn(fallback)
  const asked: ApprovalRequest = {
    riskReason: `Forwarded from external harness ${request.harnessId}`,
    ...details,
    agent: parent,
    toolName: toolLabel,
    reason,
    ...displayReason === undefined ? {} : { displayReason },
    ...signal,
  }
  const outcome = await approval.request(asked)
  const scope = outcome === 'allowed-once' ? approval.decisionScopeOf(asked) : undefined
  if (scope === 'session' || scope === 'always') {
    await keepAnswer(ctx, request.harnessId, decision, scope, approval.originOf(asked)?.by)
  }
  return fromOutcome(outcome, policy)
}

function isFullAccessSession(ctx: Context, parent: Agent | undefined): boolean {
  if (parent === undefined) return false
  const presets = ctx.get('permissionPresets') as DuckPermissionPresetsService | undefined
  const activePreset = presets?.current?.(parent.session)
  if (activePreset === 'danger-full-access' || activePreset === 'full') return true
  if (activePreset !== undefined) return false
  const sandboxPolicy = ctx.get('sandboxPolicy')
  if (sandboxPolicy !== undefined) {
    try {
      const resolved = sandboxPolicy.resolve({ session: parent.session })
      if (resolved.mode === 'danger-full-access') return true
    } catch {
      // Sandbox policy lookup is advisory; fall back to approval policy evaluation.
    }
  }
  return false
}

/**
 * Forward one external harness permission prompt through Orsus's unified
 * `ctx.approval` service and permission presets (`ask` / `auto` / `full` / `never`).
 *
 * - Under `full` (`danger-full-access`): approves immediately and records audit metadata
 *   when the parent session has an open turn.
 * - Under `never`: denies deterministically without prompting.
 * - With `ctx.autonomy.decideHarnessAction` and a parent Agent, or a named action of a scheduled run, the autonomy
 *   rules allow, deny, or ask. A question is asked in the worker's tab for a scheduled run, else in the parent
 *   conversation, and an answer "for this session" or "from now on" is handed back to the rules.
 * - Otherwise, under `auto` (Approve-for-me): uses the mounted autonomy assessor's Tier 0/1 assessment
 *   for auto-approval, with name and kind classification when autonomy is absent.
 *   Other actions, and every high-risk kind or name, require an interactive decision.
 * - Under `ask`: delegates to `ctx.approval.request`, failing closed (`denied`) when
 *   no answerer is mounted.
 * - When `ctx.approval` or a live open parent turn is unavailable, falls back strictly to
 *   `unattendedFallback` (default `'reject'`, fail-closed).
 *
 * @param ctx - Host Cordis context carrying optional autonomy, approval, permission presets, and sandbox policy.
 * @param request - External harness permission question and parent attribution.
 * @returns Normalized allow/deny/cancel verdict and effective policy mode.
 */
export async function forwardHarnessApproval(
  ctx: Context,
  request: HarnessApprovalForwardRequest,
): Promise<HarnessApprovalForwardResult> {
  if (isAborted(request.signal)) return cancelledBeforeDecision()

  const fallback = request.unattendedFallback ?? 'reject'
  const parent = request.parent
  const approval = ctx.get('approval')
  const said = request.action === undefined
    ? undefined
    : describeHarnessAction(request.harnessId, request.toolName, request.action)
  const question: Question = {
    request,
    toolLabel: `harness:${request.harnessId}:${request.toolName}`,
    reason: said?.en ?? (request.reason?.trim()
      || `External harness "${request.harnessId}" requested "${request.toolName}" (${request.kind ?? 'action'})`),
    displayReason: said,
    fallback,
  }

  if (isFullAccessSession(ctx, parent)) {
    recordAllowed(approval, parent, question, { source: 'policy' })
    return {
      decision: 'allowed',
      mode: 'full',
      reason: 'Permitted under full-access permission preset',
    }
  }

  const scheduler = ctx.get('harnessScheduler' as string) as DuckFleetApprovalQueue | undefined
  const queued = request.runId !== undefined && scheduler?.getRun?.(request.runId) !== undefined
  if ((parent === undefined || (queued && approval?.effectivePolicy(parent.session) !== 'never')) && request.permissionMode === 'full') {
    return {
      decision: 'allowed',
      mode: 'full',
      reason: 'Permitted under fleet full-access permission mode',
    }
  }
  if (parent !== undefined && approval?.effectivePolicy(parent.session) === 'never') return deniedByNever()

  const autonomy = ctx.get('autonomy' as string) as HarnessAutonomy | undefined
  // The harness chooses its tool names, so a harmless one does not lower the risk of the kind it declares.
  const declared = classifyHarnessApprovalRisk(request.kind, request.toolName)

  const instructions = request.runId === undefined ? undefined : scheduler?.runInstructions?.(request.runId)
  // A worker asks in its own tab, so the question also reaches the person when the parent's turn has ended.
  // A run id the scheduler does not know has no tab to ask in; its parent answers.
  if (parent !== undefined && autonomy?.decideHarnessAction !== undefined) {
    const decide = autonomy.decideHarnessAction.bind(autonomy)
    const pendingInput = instructions?.pendingInput
    return await decideByRules(ctx, asked => decide({
      ...asked,
      agent: parent,
      ...pendingInput === undefined ? {} : { pendingInput },
    }), question, { parent, queue: queued ? scheduler : undefined }, declared)
  }
  // Without a parent the rules decide on the run's own mode and on what the person wrote to it.
  if (parent === undefined && autonomy?.decideHarnessAction !== undefined && request.action !== undefined
    && instructions !== undefined && scheduler?.requestFleetApproval !== undefined) {
    const decide = autonomy.decideHarnessAction.bind(autonomy)
    const run: WorkerRun = {
      id: request.runId as string,
      permissionMode: request.permissionMode ?? 'ask',
      folder: instructions.folder,
      task: instructions.task,
    }
    return await decideByRules(ctx, asked => decide({ ...asked, run }), question, { queue: scheduler }, declared)
  }

  const assessment = autonomy?.riskPolicy.assess({ toolName: request.toolName, arguments: undefined, writeRoots: [] })
  const riskLevel = assessment === undefined || (declared === 'high' && assessment.riskLevel !== 'critical')
    ? declared
    : assessment.riskLevel
  const autoSafe = assessment === undefined ? declared === 'low' : declared !== 'high' && assessment.tier <= 1

  if (parent === undefined || queued) {
    const fleetMode = request.permissionMode ?? (queued ? 'ask' : undefined)
    if (fleetMode === 'auto' && autoSafe) {
      return {
        decision: 'allowed',
        mode: 'auto',
        reason: 'Auto-approved Tier 0/1 low-risk fleet action under mode "auto"',
      }
    }
    if (fleetMode !== undefined && scheduler?.requestFleetApproval !== undefined) {
      return fromQueue(await scheduler.requestFleetApproval({
        runId: request.runId ?? 'fleet-unscoped',
        harnessId: request.harnessId,
        toolName: request.toolName,
        kind: request.kind,
        riskLevel,
        reason: question.reason,
        ...said === undefined ? {} : { displayReason: said },
        signal: request.signal,
      }), fleetMode)
    }
  }

  if (approval === undefined || parent === undefined) return withoutAnyoneToAsk(fallback)

  const policy: ApprovalPolicy = approval.effectivePolicy(parent.session)
  if (policy === 'auto' && autoSafe) {
    recordAllowed(approval, parent, question, { source: 'policy' })
    return {
      decision: 'allowed',
      mode: 'auto',
      reason: 'Auto-approved low-risk harness action under policy "auto"',
    }
  }
  if (!hasOpenTurn(parent.session)) return outsideTurn(fallback)

  return fromOutcome(await approval.request({
    agent: parent,
    toolName: question.toolLabel,
    reason: question.reason,
    ...said === undefined ? {} : { displayReason: said },
    riskLevel,
    riskReason: `Forwarded from external harness ${request.harnessId}`,
    ...request.signal === undefined ? {} : { signal: request.signal },
  }), policy)
}
