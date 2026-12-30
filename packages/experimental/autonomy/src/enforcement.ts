/**
 * Resident tool policy and invocation-time authorization.
 * @module @moonweaveai/orsus-experimental-autonomy/enforcement
 */

import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import {
  ApprovalRequestId,
  computeTargetFingerprint,
  hasOpenTurn,
  type ApprovalOutcome,
  type ApprovalRequest,
  type ApprovalRiskLevel,
  type ApprovalRiskTier,
} from '@moonweaveai/orsus-user-approval'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SessionSeq, type Session } from '@moonweaveai/orsus-session'
import { InboxItemId, argumentsHashOf, sessionOwner } from '@moonweaveai/orsus-experimental-human-inbox'
import type { ApprovalSource } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { AUTONOMY_VECTORS, autonomyVectorOf, isAutoAutonomyMatrix, residentBindingForSession } from '@moonweaveai/orsus-experimental-resident'
import { type Charter, type PluginPermission, type PrincipalId, type ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  RUN_CODE_NAME, type PostToolDecision, type PreToolDecision, type ToolDefinition, type ToolEffect, type ToolEffectLease,
  type ToolExecution,
} from '@moonweaveai/orsus-tools'
import { isStage2ActionClass, stage2ClassOf, type Stage2ActionClass } from './action-classes.ts'
import { matcherOf } from './allowance-scope.ts'
import type { AutonomyAllowanceService } from './allowance-types.ts'
import { AUTONOMY_DENIAL_NAME, type AutonomyDenialCode } from './errors.ts'
import { contextualReviewerOf } from './reviewer.ts'
import type {
  LocalizedRiskReason, OutsideInfluence, PermissionMode, RiskAssessmentInput, RiskPolicyDecision,
} from './risk-policy.ts'
import { decideHarnessAction } from './harness-action.ts'
import type { AutonomyServiceImpl } from './service.ts'
import type { SimilarScope } from './similar.ts'
import { createStandingAnswers } from './standing-answers.ts'
import { triggerPermissionOf, triggerRunOf } from './trigger-permission.ts'
import { workSessionScopeKey, type WorkAllowanceStore } from './smart-policy-storage.ts'
import type {
  ActionClass, ActionClassification, AutonomyActionClass, AutonomyActionRecord, AutonomyActivation, AutonomyApprovalDecision,
  AutonomyContinuationPort, AutonomyEvaluation, AutonomyLevel, SinkAsk,
} from './types.ts'

const UNAVAILABLE = 'The resident’s authority could not be verified.'
const UNSUPPORTED = 'This tool has no verified execution capability for the resident.'
const REPORT_FAILED = 'AUTONOMY_REPORT_FAILED'
const APPROVAL_REQUIRED = 'The resident needs a current approval for this tool invocation.'

/** Sentinel lease identity stamped on receipts for registered tools that carry no explicit effect lease (e.g. MCP/plugin tools). */
const UNATTESTED_LEASE = Symbol('autonomy.unattested')

/**
 * Build the lookup key identifying one live waiting tool approval so async Inbox approvals know whether a waiter already handled it.
 * @param sessionId - Session that owns the waiting tool call.
 * @param callId - Tool call identifier awaiting approval.
 * @returns composite key for the active-waits set.
 */
export function approvalWaitKey(sessionId: string, callId: string): string {
  return `${sessionId}\0${callId}`
}

/** Settings of the resident tool policy. */
export interface AutonomyEnforcementConfig {
  /** Longest argument JSON text a human can be asked to approve. */
  readonly maxApprovalArgumentChars: number
  /** Refused calls in a row after which a run that a trigger started ends. */
  readonly maxRefusalsInRow: number
  /** Stored allowances consulted before a human is asked; without it every approval asks. */
  readonly allowances?: AutonomyAllowanceService | undefined
  /** Durable and session-scoped allowance store for ordinary Work Sessions without a Resident id. */
  readonly workAllowances?: WorkAllowanceStore | undefined
  /** Optional shared set of live waiting approval keys (`approvalWaitKey(sessionId, callId)`). */
  readonly activeWaits?: Set<string> | undefined
}

/** The access the resident's plugin permissions give one attested call. */
interface Access {
  /** `read` for a tool of the resident's own records, which no plugin permission governs. */
  readonly permission: PluginPermission
  readonly effect: ToolEffect
  readonly lease: ToolEffectLease
}

/** What an approval changed in the charter while it was decided; the body check expects the changed values. */
interface Grant {
  revision: number
  permission: PluginPermission
}

interface Refusal {
  readonly code: AutonomyDenialCode
  readonly reason: string
}

type PluginEscalation = 'AUTONOMY_PLUGIN_UNAVAILABLE'

interface ApprovalReceipt {
  readonly revision: number
  readonly mode: PermissionMode
  readonly evaluation: AutonomyEvaluation
  readonly access: Access
  /** Resolved tool definition and body checked at the pre-execute gate. */
  readonly definition: Readonly<ToolDefinition> | undefined
  readonly execute: ToolDefinition['execute'] | undefined
  /** The call and the exact arguments this grant covers. */
  readonly call: string
  /** Whether the invocation is reported to the inbox after the body ran. */
  readonly report: boolean
  /** Whether a human approval (or covering allowance) authorized this exact invocation. */
  readonly approved: boolean
  /** Plugin permission refusal that was escalated to on-demand human approval, if any. */
  readonly pluginEscalation: PluginEscalation | undefined
  /** Whether an L0/L1 autonomy level was escalated to on-demand human approval. */
  readonly levelEscalated: boolean
  /** Whether risk policy required a human decision for this invocation in every permission mode. */
  readonly freshPolicyApproval?: boolean
  consumed: boolean
}

interface ContinuationToolFingerprint {
  readonly definition: Readonly<ToolDefinition> | undefined
  readonly execute: ToolDefinition['execute'] | undefined
  readonly lease: ToolEffectLease['lease'] | undefined
  readonly plugin: string | undefined
  readonly effect: ToolEffect | undefined
}

/** Build a denial whose reason reaches the model and whose code reaches handlers. */
function deny(code: AutonomyDenialCode, reason: string): PreToolDecision {
  return { kind: 'deny', reason, info: { name: AUTONOMY_DENIAL_NAME, code, reason } }
}

/** Names of the shared `mcp-resources` tools; each takes the MCP server it reads from as the `server` argument. */
const MCP_RESOURCE_TOOL_NAMES: ReadonlySet<string> = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])

/** Read the target MCP server from a shared `mcp-resources` tool invocation, when present as a string. */
function mcpResourceServerOf(exec: ToolExecution): string | undefined {
  if (!MCP_RESOURCE_TOOL_NAMES.has(exec.name)) return undefined
  const args = exec.arguments
  return typeof args === 'object' && args !== null && 'server' in args && typeof args.server === 'string'
    ? args.server
    : undefined
}

/** Unattested tools are never inferred to be read-only from names, concurrency hints, or advisory annotations. */
function isReadOnlyUnattestedTool(
  _toolName: string,
  _definition: Readonly<ToolDefinition>,
  _args: unknown,
  _classification: ActionClassification,
): boolean {
  return false
}

/**
 * Check one call against the charter's MCP server allow list before any level, lease or read classification applies.
 * Covers MCP tools (by their registered server) and the `mcp-resources` tools (by their `server` argument), so a
 * read-classified or read-leased call cannot reach a server the charter does not list.
 * @param exec - the call being gated.
 * @param definition - the resolved tool definition, if any.
 * @param charter - the calling resident's charter; a charter without capabilities has no allow list.
 * @returns a refusal naming the server, or undefined when the call is not an MCP call or its server is listed.
 */
function mcpServerRefusal(exec: ToolExecution, definition: Readonly<ToolDefinition> | undefined, charter: Charter): Refusal | undefined {
  const capabilities = charter.capabilities
  if (capabilities === undefined) return undefined
  const isResource = MCP_RESOURCE_TOOL_NAMES.has(exec.name)
  const server = definition?.mcpServer ?? mcpResourceServerOf(exec)
  if (server === undefined) {
    return isResource
      ? {
        code: 'AUTONOMY_PLUGIN_UNAVAILABLE',
        reason: `Not allowed: '${exec.name}' needs a 'server' argument naming an MCP server this agent has.`,
      }
      : undefined
  }
  return capabilities.mcpServers.includes(server)
    ? undefined
    : {
      code: 'AUTONOMY_PLUGIN_UNAVAILABLE',
      reason: `Not allowed: '${exec.name}' uses MCP server '${server}', which this agent does not have.`,
    }
}

/** Synthesize an access record for a registered tool without an explicit effect lease (e.g. MCP or plugin tool). */
function unattestedAccessOf(
  toolName: string,
  definition: Readonly<ToolDefinition>,
  readOnly: boolean,
): Access {
  const effect: ToolEffect = readOnly ? 'read' : 'write'
  const plugin = definition.mcpServer !== undefined ? `mcp:${definition.mcpServer}` : `tool:${toolName}`
  return {
    permission: 'write',
    effect,
    lease: { plugin, effect, lease: UNATTESTED_LEASE, intrinsic: false },
  }
}

/** What a call that needs a person gets where nobody can be asked. */
function readOnlyRefusal(toolName: string): string {
  return `Not run: '${toolName}' needs a person's approval, and this work is read-only, so nobody is asked. `
    + 'Reading and searching still work. Switch the permission to "Approve for me" or "Full access" to allow it.'
}

/** What an agent is told about a call that was not allowed. */
function refusalText(toolName: string, outcome: Exclude<ApprovalOutcome, 'allowed-once'>, readOnly: boolean): string {
  const texts = {
    rejected: readOnly ? readOnlyRefusal(toolName) : `the user rejected tool "${toolName}"`,
    cancelled: `approval for tool "${toolName}" was cancelled`,
    unavailable: `tool "${toolName}" requires approval, but no approval channel is available`,
  }
  return texts[outcome]
}

/** Identity of one call and its parsed arguments. */
function callOf(exec: ToolExecution, argumentsJson: string): string {
  return JSON.stringify([exec.callId, exec.name, createHash('sha256').update(argumentsJson).digest('hex')])
}

function argumentsOf(exec: ToolExecution): string {
  // Arguments are parsed JSON; `undefined` only stands for a call without any.
  return JSON.stringify(exec.arguments ?? null)
}

/** The decision a sensitive Stage 2 class demands: one human decision of this exact call, with no standing grant. */
function classAskOf(toolName: string, actionClass: Stage2ActionClass): SinkAsk {
  const zh = `工具「${toolName}」属于敏感操作类别 ${actionClass}，需要人工逐次批准。`
  return {
    policy: 'approve',
    reason: `The action class '${actionClass}' needs a human decision of its own for '${toolName}'.`,
    displayReason: { en: `'${toolName}' is a sensitive '${actionClass}' action and needs your decision on this exact call.`, zh, 'zh-CN': zh },
  }
}

/** Describe a deferred action for human review. */
function recordOf(exec: ToolExecution, agent: Agent, evaluation: AutonomyEvaluation): AutonomyActionRecord {
  return {
    residentId: evaluation.residentId,
    session: agent.id,
    dutyId: evaluation.dutyId,
    toolName: exec.name,
    actionClass: evaluation.classification.actionClass,
    level: evaluation.effectiveLevel,
    arguments: exec.arguments,
    untrusted: evaluation.untrusted,
  }
}

/**
 * Whether a call whose class is only the default `external-send` keeps that class as a plain level bound instead of
 * asking a human each time. A task owner's admission, a tool whose provider attested an effect lease (its plugin
 * declares `external-send` for a real send), and a read-only unattested tool qualify; an unattested tool that may
 * write, such as an MCP tool without a declared class, may send anywhere and asks.
 */
function keepsDefaultClassLevel(
  _exec: ToolExecution, _definition: Readonly<ToolDefinition> | undefined, admitted: Access | undefined, lease: ToolEffectLease | undefined,
  _classification: ActionClassification,
): boolean {
  return admitted !== undefined || lease !== undefined
}

/** Structural seam for optional `ctx.autoReview` mounted by `@moonweaveai/orsus-experimental-auto-review`. */
/** Format an approval prompt reason that preserves the canonical "approval needed" phrase alongside the risk detail. */
function escalationReasonOf(toolName: string, decision: RiskPolicyDecision, actorName?: string): string {
  const prefix = actorName === undefined ? '' : `${actorName}: `
  return `${prefix}approval needed to run '${toolName}' (${decision.impactScope}) — ${decision.reason}`
}

function requiresFreshHumanApproval(rule: string): boolean {
  return rule.startsWith('mandatory-human:') || rule.startsWith('static-ask:')
}

/** Sinks that only a person decides in "Ask for approval": the call uses a stored secret, or adds a capability to the agent. */
const PERSON_ONLY_SINKS: ReadonlySet<string> = new Set(['capability-install', 'credential-use'])

/**
 * The outside influence on a call that the reviewer or a lasting answer may settle. Undefined when no text from outside
 * is involved, and when only a person may decide: for a call that an MCP app made, and outside "Approve for me" for
 * {@link PERSON_ONLY_SINKS}.
 */
function outsideInfluenceOf(exec: ToolExecution, ask: SinkAsk | undefined, mode: PermissionMode): OutsideInfluence | undefined {
  if (ask?.policy !== 'approve' || ask.sink === undefined || exec.origin === 'mcp-app') return undefined
  if (mode !== 'auto' && PERSON_ONLY_SINKS.has(ask.sink)) return undefined
  return { sink: ask.sink }
}

/**
 * The risk shown on an approval card. A write in a folder outside the workspace is rated high, but it can be allowed from
 * now on, folder by folder, so its card shows a medium risk; the approval service takes high-risk answers one time only.
 */
function shownRisk(decision: Pick<RiskPolicyDecision, 'assessment' | 'riskLevel'>, similar: SimilarScope | undefined): {
  readonly riskTier: ApprovalRiskTier
  readonly riskLevel: ApprovalRiskLevel
} {
  const { tier } = decision.assessment
  return similar === undefined || (tier < 3 && decision.riskLevel !== 'high')
    ? { riskTier: tier, riskLevel: decision.riskLevel }
    : { riskTier: 2, riskLevel: 'medium' }
}

/**
 * Register resident policy and check authority again at the actual tool body. A resident call runs only for a
 * definition that holds a live effect lease from its provider, within the unified 3-mode permission stance.
 * Ordinary sessions with `permissionPresets` mounted enforce the same 3-mode rules before tool dispatch,
 * and mandatory confirmations require per-call approval under every approval policy.
 * @param ctx - Host context with the tool runtime and resident services.
 * @param service - the autonomy service.
 * @param config - policy settings.
 * @returns a disposer that removes the policy registrations.
 */
export function registerAutonomyEnforcement(ctx: Context, service: AutonomyServiceImpl, config: AutonomyEnforcementConfig): () => void {
  const approvals = new WeakMap<ToolExecution, ApprovalReceipt>()
  /** Level and charter revision of the latest admitted body that passed, which a later check may not fall below. */
  const entered = new WeakMap<Agent, Map<Readonly<ToolDefinition>, { level: AutonomyLevel; revision: number }>>()
  const activeWaits = config.activeWaits ?? new Set<string>()
  const continuationFingerprints = new Map<string, ContinuationToolFingerprint>()
  const preApprovedCalls = new Set<string>()
  const releaseBypassByExec = new WeakMap<ToolExecution, () => void>()
  const standingAnswers = createStandingAnswers(ctx, service, config)

  /** Whether tool arguments explicitly request `workspace-write` escalation (so standing mode must not exceed it). */
  function requestsWorkspaceWriteEscalation(args: unknown): boolean {
    return typeof args === 'object' && args !== null
      && (args as { readonly sandbox_permissions?: unknown }).sandbox_permissions === 'workspace-write'
  }

  /**
   * Record that this single approved `ToolExecution` (never the whole session) already passed
   * autonomy approval so the escalation-request listener does not prompt a second time for the
   * same `callId`. A call a person allowed may also write in the workspace while the Session is
   * read-only. Released automatically when the tool finishes or aborts.
   */
  function authorizeSandboxBypass(agent: Agent, exec: ToolExecution, humanApproved: boolean): void {
    const endWrite = humanApproved ? ctx.get('sandboxPolicy')?.allowWorkspaceWrite(agent.session, exec.callId) : undefined
    const waitKey = approvalWaitKey(agent.id, exec.callId)
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      endWrite?.()
      preApprovedCalls.delete(waitKey)
      exec.signal.removeEventListener('abort', release)
    }
    if (!requestsWorkspaceWriteEscalation(exec.arguments)) preApprovedCalls.add(waitKey)
    releaseBypassByExec.set(exec, release)
    if (exec.signal.aborted) {
      release()
    } else {
      exec.signal.addEventListener('abort', release, { once: true })
    }
  }

  const disposeEscalationBypass = ctx.on('approval/request', (req, next) => {
    if (req.callId !== undefined
      && req.reason?.startsWith('escalate sandbox to ') === true
      && preApprovedCalls.has(approvalWaitKey(req.agent.session.id, req.callId))) {
      ctx.get('approval')?.noteDecision(req, { source: 'auto-policy' })
      return Promise.resolve('allowed-once' as const)
    }
    return next()
  }, { prepend: true })

  /**
   * The person to name on a lasting choice made on `req`: the one the answerer reported, else the Session's sole owner
   * when a person's surface answered without naming one. Undefined for a machine answer or without a sole owner.
   */
  function grantorOf(approval: NonNullable<Context['approval']>, req: ApprovalRequest): PrincipalId | undefined {
    const origin = approval.originOf(req)
    if (origin?.by !== undefined) return origin.by
    if (origin !== undefined && origin.source !== 'inline' && origin.source !== 'inbox') return undefined
    return sessionOwner(ctx)
  }

  /** The stored-allowance origin naming `by`, when one is known. */
  function storedOrigin(by: PrincipalId | undefined): { readonly source: 'allowance'; readonly by?: PrincipalId } {
    return { source: 'allowance', ...(by === undefined ? {} : { by }) }
  }

  /**
   * Record an elevated Tier 2 smart auto-approval, or a call a remembered Session choice answered, in the Session audit
   * trail when an open turn exists.
   */
  function recordAutoApproval(agent: Agent, exec: ToolExecution, decision: RiskPolicyDecision): void {
    const approval = ctx.get('approval')
    if (approval === undefined || !hasOpenTurn(agent.session)) return
    const { standing } = decision
    try {
      approval.record(agent, {
        toolName: exec.name,
        callId: exec.callId,
        reason: `[tier ${decision.assessment.tier} / ${decision.rule}] ${decision.reason}`,
        origin: standing !== undefined
          ? storedOrigin(standing.grantedBy ?? service.rememberedGrantor(agent.id, standing.id))
          : { source: decision.source === 'auto-review' ? 'auto-review' : 'auto-policy' },
      })
    } catch (_error: unknown) {
      // Structured in-memory and event audit already captured this auto-approval; log write is best-effort.
    }
  }

  /** Whether a charter's autonomy matrix represents Full access (current or legacy full vector). */
  function isFullAutonomy(autonomy: Charter['autonomy']): boolean {
    return autonomyVectorOf(autonomy) === 'full'
      || (autonomy['write-domain'] >= 4
        && autonomy['message-human'] >= 4
        && autonomy['external-send'] >= 4
        && autonomy['merge-deploy'] >= 4
        && autonomy.workforce >= 3)
  }

  /**
   * Who settles a call of a sensitive class. A person does in "Ask for approval" and where no permission was chosen; the
   * reviewer does in "Approve for me", and in "Full access" after text from outside was read; otherwise it runs.
   */
  function sensitiveRuleOf(session: Session, mode: PermissionMode, chosen: boolean): 'person' | 'review' | 'run' {
    if (!chosen || mode === 'ask') return 'person'
    return mode === 'auto' || readOutsideText(session) ? 'review' : 'run'
  }

  /** Whether text from outside, such as a web page or a stranger's message, reached the Session's work. */
  function readOutsideText(session: Session): boolean {
    const taint = (ctx as { get?: (key: string) => { isTainted?(session: Session): boolean } | undefined }).get?.('taint')
    return taint?.isTainted?.(session) ?? service.turnInputTrust(session) === 'untrusted'
  }

  /** Read the current permission preset from `ctx.permissionPresets`, when mounted. */
  function presetModeOf(session: Session): PermissionMode | undefined {
    const presets = (ctx as {
      get?: (key: string) => { readonly current?: (s: Session) => string } | undefined
    }).get?.('permissionPresets')
    const current = presets?.current?.(session)
    if (current === 'danger-full-access') return 'full'
    if (current === 'read-only') return 'ask'
    if (current === 'workspace-write') return 'auto'
    return undefined
  }

  /** Resolve the latest sandbox mode for a session from `sandboxPolicy` or the session log directly. */
  function sandboxModeOf(session: Session): string | undefined {
    const fromPolicy = ctx.get('sandboxPolicy')?.resolve({ session }).mode
    if (fromPolicy !== undefined) return fromPolicy
    for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event: { readonly type?: string; readonly data?: unknown } | undefined = session.eventAt(SessionSeq(seq))
      if (event === undefined || typeof event.data !== 'object' || event.data === null) continue
      const data = event.data as Readonly<Record<string, unknown>>
      if (event.type === 'sandbox/mode' && typeof data['mode'] === 'string') return data['mode']
      if (event.type === 'permission/preset' && typeof data['preset'] === 'string') return data['preset']
    }
    return undefined
  }

  /** Read the latest explicitly recorded permission preset or sandbox mode event on a session, if any. */
  function explicitSessionModeOf(session: Session): PermissionMode | undefined {
    for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event: { readonly type?: string; readonly data?: unknown } | undefined = session.eventAt(SessionSeq(seq))
      if (event === undefined || typeof event.data !== 'object' || event.data === null) continue
      const data = event.data as Readonly<Record<string, unknown>>
      const raw = event.type === 'permission/preset' && typeof data['preset'] === 'string'
        ? data['preset']
        : event.type === 'sandbox/mode' && typeof data['mode'] === 'string'
          ? data['mode']
          : undefined
      if (raw === 'danger-full-access') return 'full'
      if (raw === 'read-only') return 'ask'
      if (raw === 'workspace-write') return 'auto'
    }
    return undefined
  }

  /**
   * Resolve the effective 3-mode permission stance (`ask` | `auto` | `full`) for one resident call. A run whose trigger,
   * budget, or resident cap sets a ceiling is never `full`, so the matrix and that ceiling decide.
   */
  function permissionModeOf(agent: Agent, charter: Charter): PermissionMode {
    const mode = chosenModeOf(agent, charter)
    return mode === 'full' && service.limitsFullAccess(agent.session, charter.residentId) ? 'auto' : mode
  }

  /** The stance the session or charter states, before any ceiling. */
  function chosenModeOf(agent: Agent, charter: Charter): PermissionMode {
    const charterFull = isFullAutonomy(charter.autonomy)
    const charterVector = autonomyVectorOf(charter.autonomy)
    const charterAsk = charterVector === 'ask'
      || (charter.autonomy['read'] === 4 && charter.autonomy['write-domain'] === 2 && charter.autonomy['external-send'] === 2)
    const charterMode: PermissionMode = charterFull ? 'full' : charterAsk ? 'ask' : 'auto'
    const preset = presetModeOf(agent.session)
    if (preset === 'full') return 'full'
    if (preset === 'ask') return 'ask'
    const explicit = explicitSessionModeOf(agent.session)
    if (explicit === 'full') return 'full'
    if (explicit === 'ask') return 'ask'
    if (charterFull) return 'full'
    if (explicit === 'auto') return 'auto'
    if (preset === 'auto' && !charterAsk) return 'auto'
    const sandboxMode = sandboxModeOf(agent.session)
    if (sandboxMode === 'danger-full-access') return 'full'
    if (sandboxMode === 'read-only') return 'ask'
    return charterMode
  }

  /** The permission mode of an ordinary Session: its preset, else its sandbox mode and approval policy. */
  function workModeOf(agent: Agent): PermissionMode {
    const preset = presetModeOf(agent.session)
    if (preset !== undefined) return preset
    const sandboxMode = sandboxModeOf(agent.session)
    if (sandboxMode === 'danger-full-access') return 'full'
    return sandboxMode !== 'read-only' && ctx.get('approval')?.effectivePolicy(agent.session) === 'auto' ? 'auto' : 'ask'
  }

  /** Whether a session represents an unattended duty activation rather than an interactive Work or `chat:` session. */
  function isUnattendedActivation(session: Session, resident?: ResidentId): boolean {
    if (session.id.startsWith('chat:')) return false
    const activation = service.activationOf(session)
    if (activation === undefined) return false
    if (resident !== undefined && typeof ctx.residents.threads === 'function') {
      const threads = ctx.residents.threads(resident)
      if (threads.some(thread => thread.sessionId === session.id && thread.topicKey.startsWith('chat:'))) {
        return false
      }
    }
    for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event: { readonly type?: string; readonly data?: unknown } | undefined = session.eventAt(SessionSeq(seq))
      if (event?.type !== 'user/message' || typeof event.data !== 'object' || event.data === null) continue
      const source = (event.data as { readonly source?: { readonly kind?: unknown } }).source
      if (source?.kind === 'duty-trigger') return true
      if (source?.kind === 'chat' || source?.kind === 'space-chat' || source?.kind === 'user' || source?.kind === 'work' || source?.kind === 'agent-message' || source === undefined) {
        return false
      }
    }
    return true
  }

  /** A task owner's admission stands in for the effect lease; no plugin permission governs it. */
  function admittedAccess(agent: Agent, definition: Readonly<ToolDefinition>): Access | undefined {
    const admitted = ctx.get('residentToolPolicy')?.admitted(agent, definition)
    return admitted === undefined ? undefined
      : { permission: 'write', effect: admitted.effect, lease: { ...admitted, intrinsic: false } }
  }

  function evaluateAdmitted(agent: Agent, access: Access, charter: Charter): AutonomyEvaluation {
    return service.evaluateAdmitted(agent, access.effect === 'read' ? 'read' : 'write-domain', charter)
  }

  /**
   * The charter of work whose trigger carries a chosen permission: its levels are those of that permission, or of the
   * permission the Session was switched to since.
   */
  function chosenCharterOf(session: Session, charter: Charter): Charter {
    const chosen = triggerPermissionOf(session)
    return chosen === undefined ? charter : { ...charter, autonomy: AUTONOMY_VECTORS[presetModeOf(session) ?? chosen] }
  }

  /** Undefined means ordinary Agent. Null means a recorded binding without confirmed authority. */
  function charterOf(agent: Agent, resident: ResidentId): Charter | null
  function charterOf(agent: Agent): Charter | null | undefined
  function charterOf(agent: Agent, resident?: ResidentId): Charter | null | undefined {
    try {
      const binding = residentBindingForSession(ctx.residentBindings, agent.session, id => ctx.sessions.get(id))
      if (binding === undefined) return resident === undefined ? undefined : null
      if (resident !== undefined && binding.residentId !== resident) return null
      const charter = ctx.residentCharters.charterForSession(binding.sessionId)
      return charter.residentId === binding.residentId ? chosenCharterOf(agent.session, charter) : null
    } catch (error) {
      ctx.logger.warn(`autonomy: resident authority lookup failed for '${agent.id}': ${String(error)}`)
      return null
    }
  }

  /**
   * Cover the call with a stored allowance and log the use on the Session. Resolves to undefined when none covers it,
   * to `covered` when one does, and to a denial when the use cannot be logged.
   */
  async function coverByAllowance(
    exec: ToolExecution, agent: Agent, resident: ResidentId, where: string, oneTimeOnly: boolean,
  ): Promise<PreToolDecision | 'covered' | undefined> {
    const allowances = config.allowances
    // The `never` policy rejects every ask deterministically, so no stored allowance may stand in for it.
    if (allowances === undefined || ctx.get('approval')?.effectivePolicy(agent.session) === 'never') return undefined
    let allowance: Awaited<ReturnType<AutonomyAllowanceService['use']>>
    try {
      allowance = await allowances.use({
        residentId: resident, sessionId: agent.id, toolName: exec.name, arguments: exec.arguments,
        ...oneTimeOnly ? { oneTimeOnly } : {},
      })
    } catch (error) {
      // An unreadable allowance store falls back to asking a human, which stays within the resident's authority.
      ctx.logger.warn(`autonomy: allowance lookup for '${exec.name}' failed: ${String(error)}`)
      return undefined
    }
    if (allowance === undefined) return undefined
    try {
      ctx.get('approval')?.record(agent, {
        toolName: exec.name,
        callId: exec.callId,
        reason: `Allowance ${allowance.id} (${allowance.scope}) covers ${where}.`,
        origin: storedOrigin(allowance.grantedBy),
      })
    } catch (error) {
      ctx.logger.warn(`autonomy: allowance use for '${exec.name}' was not logged: ${String(error)}`)
      return deny('AUTONOMY_ALLOWANCE_UNLOGGED', `Not executed: ${where} was covered by an allowance, but the use could not be logged.`)
    }
    return 'covered'
  }

  /** Whether a stored allowance covering this call came specifically from a human approving an Inbox draft. */
  function hasApprovedDraftAllowance(exec: ToolExecution, agent: Agent, resident: ResidentId): boolean {
    const allowances = config.allowances
    const humanInbox = ctx.get('humanInbox')
    if (allowances === undefined || humanInbox === undefined) return false
    return allowances.list({ residentId: resident }).some((entry) => {
      if (entry.toolName !== exec.name) return false
      if (entry.sessionId !== undefined && entry.sessionId !== agent.id) return false
      const item = humanInbox.get(InboxItemId(entry.approvalRef))
      return item?.kind === 'draft' && item.state === 'approved'
    })
  }

  /** Whether this session can prompt a human in-flight instead of hard-denying or drafting. */
  function canPromptOnDemand(session: Session): boolean {
    return ctx.get('approval') !== undefined && ctx.get('approval')?.effectivePolicy(session) !== 'never'
  }

  /** Allow calls like the approved one for an hour; a failed write only means that the next call asks again. */
  async function grantForAnHour(
    decision: AutonomyApprovalDecision, exec: ToolExecution, resident: ResidentId, actionClass: ActionClass | undefined,
    similar: SimilarScope | undefined,
  ): Promise<void> {
    try {
      await config.allowances?.grant({
        scope: 'hour', residentId: resident, toolName: exec.name,
        matcher: similar === undefined ? matcherOf(exec.arguments) : { kind: 'similar', keys: similar.keys },
        actionClass, grantedBy: decision.by, approvalRef: decision.itemId,
      })
    } catch (error) {
      ctx.logger.warn(`autonomy: the 'hour' scope chosen for '${exec.name}' was not applied: ${String(error)}`)
    }
  }

  /** Raise the plugin permission of the charter to `write` when the person allowed the call from now on. */
  async function widenPluginPermission(
    decision: AutonomyApprovalDecision, exec: ToolExecution, resident: ResidentId, access: Access, grant: Grant,
    pluginEscalation: PluginEscalation | undefined,
  ): Promise<void> {
    try {
      const view = ctx.residents.get(resident)
      const capabilities = view?.charter.capabilities
      if (view === undefined || capabilities === undefined || access.lease.intrinsic || (access.permission !== 'ask' && pluginEscalation === undefined)) {
        return
      }
      const nextPlugins = capabilities.plugins.includes(access.lease.plugin)
        ? capabilities.plugins
        : [...capabilities.plugins, access.lease.plugin]
      const amended = await ctx.residents.amendCharter(
        resident,
        {
          capabilities: {
            ...capabilities,
            plugins: nextPlugins,
            pluginPermissions: { ...capabilities.pluginPermissions, [access.lease.plugin]: 'write' },
          },
        },
        view.charterRevision,
        { kind: 'human', principal: decision.by, at: new Date(decision.at), requestId: decision.itemId },
      )
      grant.revision = amended.charterRevision
      grant.permission = 'write'
    } catch (error) {
      // The call was approved either way; a failed change only means the next call asks again.
      ctx.logger.warn(`autonomy: the plugin permission for '${exec.name}' was not raised: ${String(error)}`)
    }
  }

  function continuationKey(sessionId: string, toolName: string, argumentsHash: string): string {
    return `${sessionId}\0${toolName}\0${argumentsHash}`
  }

  function fingerprintOf(
    definition: Readonly<ToolDefinition> | undefined,
    lease: ToolEffectLease | undefined,
  ): ContinuationToolFingerprint {
    return {
      definition,
      execute: definition?.execute,
      lease: lease?.lease,
      plugin: lease?.plugin,
      effect: lease?.effect,
    }
  }

  function sameFingerprint(expected: ContinuationToolFingerprint, actual: ContinuationToolFingerprint): boolean {
    return expected.definition === actual.definition
      && expected.execute === actual.execute
      && expected.lease === actual.lease
      && expected.plugin === actual.plugin
      && expected.effect === actual.effect
  }

  function canonicalValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalValue)
    if (value !== null && typeof value === 'object') {
      const sorted: Record<string, unknown> = {}
      for (const key of Object.keys(value).sort()) {
        const entry = (value as Readonly<Record<string, unknown>>)[key]
        if (entry !== undefined) sorted[key] = canonicalValue(entry)
      }
      return sorted
    }
    return value
  }

  function toolDigestOf(
    definition: Readonly<ToolDefinition> | undefined,
    lease: ToolEffectLease | undefined,
  ): string {
    const serialized = JSON.stringify(canonicalValue({
      name: definition?.name ?? null,
      description: definition?.description ?? null,
      mcpServer: definition?.mcpServer ?? null,
      parameters: definition?.parameters ?? null,
      plugin: lease?.plugin ?? null,
      effect: lease?.effect ?? null,
    }))
    return createHash('sha256').update(serialized).digest('hex')
  }

  /**
   * Admit a call through an approved continuation: an identical call that a human approved runs once, in the
   * activation or in the turn that woke it, only while the registered tool and effect lease match.
   * @returns the decision that admitted the call, a denial when the use cannot be read or logged, or undefined when none applies.
   */
  async function admitContinuation(
    continuations: AutonomyContinuationPort, exec: ToolExecution, agent: Agent, where: string, argumentsJson: string,
    sinkAsk: SinkAsk | undefined, definition: Readonly<ToolDefinition> | undefined, lease: ToolEffectLease | undefined,
  ): Promise<AutonomyApprovalDecision | PreToolDecision | undefined> {
    const hash = argumentsHashOf(argumentsJson)
    const fpKey = continuationKey(agent.id, exec.name, hash)
    const expectedFp = continuationFingerprints.get(fpKey)
    if (expectedFp !== undefined && !sameFingerprint(expectedFp, fingerprintOf(definition, lease))) {
      // Keep the fingerprint intact so repeated calls against the swapped tool keep failing closed.
      return deny(
        'AUTONOMY_POLICY_DENIED',
        `Not executed: registered tool or effect lease for ${where} changed since approval; request a new approval.`,
      )
    }
    const toolDigest = toolDigestOf(definition, lease)
    let admitted: AutonomyApprovalDecision | undefined
    try {
      admitted = await continuations.consume({ session: agent.id, toolName: exec.name, argumentsHash: hash, toolDigest })
    } catch (error) {
      ctx.logger.warn(`autonomy: continuation lookup for '${exec.name}' failed: ${String(error)}`)
      return deny('AUTONOMY_SUSPEND_FAILED', `Not executed: ${where} needs a human approval, and the approval store could not be read.`)
    }
    if (admitted === undefined) return undefined
    continuationFingerprints.delete(fpKey)
    try {
      ctx.get('approval')?.record(agent, {
        toolName: exec.name,
        callId: exec.callId,
        reason: admitted.reviewedReason ?? 'An inbox approval admitted this call once.',
        origin: { by: admitted.by, source: 'inbox' },
      })
    } catch (error) {
      ctx.logger.warn(`autonomy: continuation use for '${exec.name}' was not logged: ${String(error)}`)
      return deny('AUTONOMY_ALLOWANCE_UNLOGGED', `Not executed: ${where} was approved, but the approval could not be logged.`)
    }
    if (sinkAsk !== undefined) service.noteSinkApproved(exec)
    return admitted
  }

  /** Refuse a call whose arguments are too long for a human to review before any approval is requested or held. */
  function unreviewable(argumentsJson: string, where: string): PreToolDecision | undefined {
    if (argumentsJson.length <= config.maxApprovalArgumentChars) return undefined
    return deny(
      'AUTONOMY_APPROVAL_UNREVIEWABLE',
      `Not executed: ${where} needs a human approval, and its ${argumentsJson.length} characters of arguments exceed the `
      + `${config.maxApprovalArgumentChars} a human can review. Split the action into smaller calls.`,
    )
  }

  /** Hold a call of an unattended activation in the inbox and refuse it, so the activation ends its turn instead of waiting. */
  async function suspendCall(
    continuations: AutonomyContinuationPort, exec: ToolExecution, agent: Agent, activation: AutonomyActivation,
    held: {
      readonly where: string
      readonly reason: string
      readonly argumentsJson: string
      readonly resident: ResidentId
      readonly actionClass: AutonomyActionClass
      /** Whether the turn carried untrusted input; an external send held from such a turn is reported to the watchdog. */
      readonly untrusted?: boolean
      readonly askedBy: ApprovalSource
      readonly definition: Readonly<ToolDefinition> | undefined
      readonly lease: ToolEffectLease | undefined
    },
  ): Promise<PreToolDecision> {
    const refusal = unreviewable(held.argumentsJson, held.where)
    if (refusal !== undefined) return refusal
    try {
      await continuations.suspend({
        residentId: held.resident, activation, toolName: exec.name, callId: exec.callId, arguments: held.argumentsJson,
        actionClass: held.actionClass, reason: held.reason, session: agent.id, untrusted: held.untrusted === true,
        toolDigest: toolDigestOf(held.definition, held.lease), askedBy: held.askedBy,
      })
      continuationFingerprints.set(
        continuationKey(agent.id, exec.name, argumentsHashOf(held.argumentsJson)),
        fingerprintOf(held.definition, held.lease),
      )
      if (held.untrusted === true && held.actionClass === 'external-send') {
        ctx.emit('autonomy/untrusted-send-drafted', held.resident, agent.id, exec.name)
      }
      return deny('AUTONOMY_SUSPENDED', `Not executed: ${held.where} needs a human approval. It was held in the inbox. `
        + 'End this turn now; when a human approves, you are woken and may repeat this exact call once.')
    } catch (error) {
      ctx.logger.warn(`autonomy: holding '${exec.name}' for approval failed: ${String(error)}`)
      return deny('AUTONOMY_SUSPEND_FAILED', `Not executed: ${held.where} needs a human approval, and the inbox could not hold it.`)
    }
  }

  /** Request one approval; with an inbox the request carries the whole call and reports who answered. */
  async function requestApproval(
    exec: ToolExecution, agent: Agent, reason: string, where: string, access: Access, argumentsJson: string,
    resident: ResidentId, grant: Grant, actionClass: AutonomyActionClass, pluginEscalation: PluginEscalation | undefined,
    riskMeta: {
      readonly displayReason: LocalizedRiskReason
      readonly riskLevel: ApprovalRiskLevel
      readonly riskReason: string
      readonly impactScope: string
      readonly riskTier: ApprovalRiskTier
      readonly rule: string
      /** What a lasting answer covers; undefined when the call may only be allowed one time. */
      readonly similar: SimilarScope | undefined
    },
    sinkAsk: SinkAsk | undefined, untrusted: boolean, levelEscalated: boolean,
    definition: Readonly<ToolDefinition> | undefined, askedBy: ApprovalSource,
  ): Promise<PreToolDecision | undefined> {
    const { similar } = riskMeta
    const mustPromptFresh = requiresFreshHumanApproval(riskMeta.rule) || (sinkAsk !== undefined && similar === undefined)
    // A high-risk call is approved one time only; the approval service still applies the `never` policy to it.
    const oneTime = similar === undefined
    const covered = !mustPromptFresh && !(levelEscalated && untrusted)
      ? await coverByAllowance(exec, agent, resident, where, oneTime || sinkAsk !== undefined)
      : undefined
    if (covered === 'covered') return undefined
    if (covered !== undefined) return covered
    const inbox = service.inbox()
    const approval = ctx.get('approval')
    if (sinkAsk !== undefined && inbox === undefined && (approval === undefined || approval.effectivePolicy(agent.session) === 'never')) {
      return deny('AUTONOMY_NO_INBOX', `Not executed: ${where} needs a human approval, and no inbox is available.`)
    }
    if (approval === undefined) return { kind: 'deny', reason }
    const unreviewableCall = inbox === undefined ? undefined : unreviewable(argumentsJson, where)
    if (unreviewableCall !== undefined) return unreviewableCall
    const actorName = ctx.residents.get(resident)?.name ?? resident
    const pluginId = access.lease.intrinsic ? undefined : access.lease.plugin
    // Sensitive sink calls can use an inbox continuation approved for this exact invocation.
    if (!riskMeta.rule.startsWith('static-ask:') && inbox?.continuations !== undefined) {
      const admitted = await admitContinuation(
        inbox.continuations, exec, agent, where, argumentsJson, sinkAsk, definition,
        access.lease.lease === UNATTESTED_LEASE ? undefined : access.lease,
      )
      if (admitted !== undefined) return 'kind' in admitted ? admitted : undefined
      // Only unattended duty activations suspend to the inbox; interactive Work Sessions and `chat:` Resident sessions wait in-flight.
      if (isUnattendedActivation(agent.session, resident)) {
        const activation = service.activationOf(agent.session)
        if (activation !== undefined) {
          return suspendCall(inbox.continuations, exec, agent, activation, {
            where, reason, argumentsJson, resident, actionClass, untrusted, askedBy,
            definition, lease: access.lease.lease === UNATTESTED_LEASE ? undefined : access.lease,
          })
        }
      }
    }
    const claim = inbox?.describeApproval({
      sessionId: agent.id, callId: exec.callId, toolName: exec.name, arguments: argumentsJson, askedBy,
      ...oneTime ? { freshApproval: true } : { pluginId: access.lease.plugin },
    })
    const waitKey = approvalWaitKey(agent.id, exec.callId)
    activeWaits.add(waitKey)
    const requestId = ApprovalRequestId(randomUUID())
    const endWait = standingAnswers.waiting(requestId, agent.id, similar)
    let settledBySimilar = false
    try {
      const approvalReq: ApprovalRequest = {
        agent,
        requestId,
        toolName: exec.name,
        callId: exec.callId,
        reason,
        displayReason: sinkAsk?.displayReason ?? riskMeta.displayReason,
        actorName,
        agentId: resident,
        riskTier: riskMeta.riskTier,
        riskLevel: riskMeta.riskLevel,
        riskReason: riskMeta.riskReason,
        impactScope: riskMeta.impactScope,
        matchedRule: riskMeta.rule,
        targetFingerprint: computeTargetFingerprint(exec.name, exec.arguments),
        // Without a capability and plugin the approval surface offers no standing grant for this call.
        ...(pluginId === undefined || mustPromptFresh ? {} : { pluginId }),
        ...(mustPromptFresh ? { freshApproval: true } : { capability: exec.name }),
        ...(similar === undefined ? {} : { similar: similar.text }),
        signal: exec.signal,
      }
      const outcome = await approval.request(approvalReq)
      settledBySimilar = endWait()
      const replyScope = approval.decisionScopeOf(approvalReq) ?? 'once'
      if (outcome === 'allowed-once') {
        const sandboxNowFull = sandboxModeOf(agent.session) === 'danger-full-access'
          || presetModeOf(agent.session) === 'full'
        const latestCharter = charterOf(agent, resident)
        const charterWidened = latestCharter !== null
          && latestCharter.revision !== grant.revision
          && permissionModeOf(agent, latestCharter) === 'full'
        // A fresh request with an inbox claim requires a human to decide that item.
        // A person's lasting answer to a similar call may have settled this one while it waited.
        const humanDecided = settledBySimilar || (claim === undefined ? true : claim.approved())
        const satisfied = humanDecided || (!oneTime && (sandboxNowFull || charterWidened))
        if (satisfied) {
          const decision = claim !== undefined && claim.approved() ? claim.decision?.() : undefined
          if (sinkAsk !== undefined) service.noteSinkApproved(exec)
          const scope = decision?.scope ?? replyScope
          if (similar !== undefined && (scope === 'session' || scope === 'always')) {
            await standingAnswers.remember({
              owner: { kind: 'resident', residentId: resident }, sessionId: agent.id, toolName: exec.name, similar, scope,
              grantedBy: decision?.by ?? grantorOf(approval, approvalReq), approvalRef: decision?.itemId ?? requestId,
            })
            if (scope === 'always' && decision !== undefined) await widenPluginPermission(decision, exec, resident, access, grant, pluginEscalation)
          } else if (decision?.scope === 'hour' && !oneTime) {
            await grantForAnHour(decision, exec, resident, service.actionClassPolicy(actionClass).charterClass, similar)
          }
          return undefined
        }
        return { kind: 'deny', reason: `tool "${exec.name}" requires a human approval of this call in the inbox` }
      }
      if (outcome === 'cancelled' && exec.signal.aborted) return { kind: 'cancel' }
      const policyRejected = outcome === 'rejected' && approval.effectivePolicy(agent.session) === 'never'
      return { kind: 'deny', reason: refusalText(exec.name, outcome, policyRejected) }
    } finally {
      endWait()
      activeWaits.delete(waitKey)
      claim?.release()
    }
  }

  /**
   * Whether "Ask for approval" runs this call as an edit of the working directory. A call that asks for Full access is
   * not one: the person is asked about that.
   */
  function isAskModeEdit(decision: Pick<RiskPolicyDecision, 'rule' | 'impactScope'>, args: unknown): boolean {
    return decision.rule.startsWith('mode:ask:') && decision.impactScope === 'workspace'
      && !(typeof args === 'object' && args !== null
        && (args as { readonly sandbox_permissions?: unknown }).sandbox_permissions === 'danger-full-access')
  }

  /**
   * Whether an allowed call that needs more than the sandbox may leave it without another question: a person allowed calls
   * like it, the reviewer judged it with full access in mind, or it is a routine call that no text from outside caused.
   */
  function mayLeaveSandbox(decision: RiskPolicyDecision, mode: PermissionMode, outside: OutsideInfluence | undefined): boolean {
    if (decision.standing !== undefined) return true
    return mode === 'auto' && decision.confined !== true && (decision.source === 'auto-review' || outside === undefined)
  }

  /** Enforce the unified 3-mode 4-tier smart policy for ordinary (non-resident) Work Sessions when `permissionPresets` is mounted. */
  async function gateOrdinarySession(
    exec: ToolExecution,
    agent: Agent,
    next: () => Promise<PreToolDecision>,
  ): Promise<PreToolDecision> {
    const presets = (ctx as {
      get?: (key: string) => { readonly current?: (s: Session) => string } | undefined
    }).get?.('permissionPresets')
    if (presets === undefined) return next()

    const approvalService = ctx.get('approval')
    const mode = workModeOf(agent)

    const roots = new Set<string>([ctx.workingDirectory.get(agent.session)])
    if (agent.session.header.cwd !== undefined) roots.add(agent.session.header.cwd)
    const writeRoots = [...roots]
    const scopeKey = workSessionScopeKey(agent.id, writeRoots)
    const definition: Readonly<ToolDefinition> | undefined = ctx.tools.get(exec.name, agent)
    // Without a declared or Stage-2 class, the plugin that owns a tool rules on each call through its registered classifier.
    const stage2 = service.declaredClassOf(exec.name) ?? stage2ClassOf(exec.name, exec.arguments)
      ?? service.registeredClassOf({ toolName: exec.name, input: exec.arguments, writeRoots, tool: definition })
    const stage2Policy = stage2 === undefined ? undefined : service.actionClassPolicy(stage2)
    if (stage2 !== undefined && stage2Policy?.kind === 'never') {
      return deny('AUTONOMY_NEVER_CLASS', `Not allowed: '${exec.name}' (${stage2}) is never done by an agent; the owner completes it.`)
    }
    const lease = definition === undefined ? undefined : ctx.tools.effectLease(definition, exec.arguments)
    const sensitiveRule = stage2 !== undefined && stage2Policy?.kind === 'sensitive'
      ? sensitiveRuleOf(agent.session, mode, true)
      : undefined
    const judgeMode = sensitiveRule === 'review' ? 'auto' : mode
    const isMcp = definition?.mcpServer !== undefined || exec.name.startsWith('mcp__') || exec.name.startsWith('connector_')
    // Advisory MCP annotations, tool names, and unattested heuristics never prove read-only behavior; only an explicit read lease does.
    const readOnlyUnattested = lease?.effect === 'read'

    const assessmentInput: RiskAssessmentInput = {
      toolName: exec.name,
      arguments: exec.arguments,
      writeRoots,
      tool: definition,
      actionClass: stage2,
      // A sensitive call that the permission mode leaves to the reviewer, or lets run, is no question for a person.
      stage2PolicyKind: sensitiveRule === undefined || sensitiveRule === 'person' ? stage2Policy?.kind : undefined,
      effect: lease?.effect,
      isReadOnlyUnattested: readOnlyUnattested,
      unattested: isMcp && lease === undefined,
    }
    const taintAsk = service.sinkAskOf(exec)
    // A sink the taint gate refuses is denied there, and no one is asked.
    if (taintAsk?.policy === 'refuse') return next()
    // The reviewer of a sensitive call in Full access is told that outside text was read.
    const outside = mode === 'full'
      ? sensitiveRule === 'review' && taintAsk === undefined ? { sink: 'external-send' } : undefined
      : outsideInfluenceOf(exec, taintAsk, mode)
    // Only a person decides this call; the taint gate asks once the rest of the waterfall allows it.
    const personDecides = taintAsk !== undefined && outside === undefined
    const owner = { kind: 'work', scopeKey } as const
    const decision = await service.riskPolicy.evaluate({
      sessionId: agent.id,
      callId: exec.callId,
      mode: judgeMode,
      input: assessmentInput,
      agent,
      exec,
      reviewer: judgeMode === 'auto' && !personDecides ? contextualReviewerOf(ctx, service) : undefined,
      outside,
      ...sensitiveRule === 'review' ? { reviewed: stage2 } : {},
      nobodyToAsk: approvalService?.effectivePolicy(agent.session) === 'never',
      standing: async similar => await standingAnswers.find(owner, agent.id, similar)
        // An answer stored by an earlier version covers every call of its tool that is not high-risk.
        ?? (outside !== undefined || approvalService?.effectivePolicy(agent.session) === 'never' ? undefined
          : config.workAllowances?.findCovering({ scopeKey, sessionId: agent.id, toolName: exec.name, arguments: exec.arguments })),
      signal: exec.signal,
    })

    if (decision.action === 'deny') {
      return deny(decision.rule.startsWith('never-class:') ? 'AUTONOMY_NEVER_CLASS' : 'AUTONOMY_POLICY_DENIED', decision.reason)
    }

    if (decision.action === 'allow') {
      if (outside !== undefined) service.noteSinkApproved(exec)
      if (decision.standing !== undefined || decision.source === 'auto-review' || (decision.assessment.tier === 2 && mode === 'auto')) {
        recordAutoApproval(agent, exec, decision)
      }
      // An edit of the working directory that `ask` mode runs may write there although the Session's sandbox is read-only.
      const askModeEdit = isAskModeEdit(decision, exec.arguments)
      if (askModeEdit || mayLeaveSandbox(decision, mode, outside)) {
        authorizeSandboxBypass(agent, exec, askModeEdit || decision.standing !== undefined)
      }
      if (sensitiveRule === undefined || sensitiveRule === 'person' || personDecides) return next()
      // A tool that asks for itself about this class is answered by the same decision.
      const releaseWait = outside === undefined ? undefined : service.markAwaitingSinkApproval(exec)
      try {
        const decided = await next()
        return decided.kind === 'ask' ? { kind: 'allow' } : decided
      } finally {
        releaseWait?.()
      }
    }

    const freshHumanApproval = requiresFreshHumanApproval(decision.rule)
    const similar = freshHumanApproval || personDecides ? undefined : decision.similar
    // This gate asks for the call, so the taint gate only names its reason.
    const releaseWait = outside === undefined ? undefined : service.markAwaitingSinkApproval(exec)
    let downstream: PreToolDecision
    try {
      downstream = await next()
    } finally {
      releaseWait?.()
    }
    const toolAsk = (freshHumanApproval || outside !== undefined) && downstream.kind === 'ask' ? downstream : undefined
    if (downstream.kind !== 'allow' && toolAsk === undefined) return downstream

    const promptReason = toolAsk?.reason ?? escalationReasonOf(exec.name, decision)
    const displayReason = toolAsk?.displayReason ?? decision.displayReason
    if (approvalService !== undefined && hasOpenTurn(agent.session)) {
      const requestId = ApprovalRequestId(randomUUID())
      const approvalReq: ApprovalRequest = {
        agent,
        requestId,
        toolName: exec.name,
        callId: exec.callId,
        reason: promptReason,
        displayReason,
        ...shownRisk(decision, similar),
        riskReason: decision.reason,
        impactScope: decision.impactScope,
        matchedRule: decision.rule,
        ...(similar === undefined ? { freshApproval: true } : { capability: exec.name, similar: similar.text }),
        signal: exec.signal,
      }
      const endWait = standingAnswers.waiting(requestId, agent.id, similar)
      let outcome: ApprovalOutcome
      try {
        outcome = await approvalService.request(approvalReq)
      } finally {
        endWait()
      }
      const scope = approvalService.decisionScopeOf(approvalReq) ?? 'once'
      if (outcome === 'allowed-once') {
        if (similar !== undefined && scope !== 'once') {
          const grantedBy = grantorOf(approvalService, approvalReq)
          await standingAnswers.remember({
            owner, sessionId: agent.id, toolName: exec.name, similar, scope, grantedBy, approvalRef: requestId,
          })
        }
        if (outside !== undefined) service.noteSinkApproved(exec)
        authorizeSandboxBypass(agent, exec, true)
        return { kind: 'allow' }
      }
      if (outcome === 'cancelled' && exec.signal.aborted) return { kind: 'cancel' }
      const policyRejected = outcome === 'rejected' && !approvalReq.freshApproval && approvalService.effectivePolicy(agent.session) === 'never'
      return { kind: 'deny', reason: refusalText(exec.name, outcome, policyRejected) }
    }
    return { kind: 'ask', reason: promptReason, displayReason }
  }

  /** Refused calls in a row of the run each Session serves. */
  const refusals = new WeakMap<Session, { run: number; count: number }>()

  /** End a run that keeps calling tools it is refused, so it does not go on without doing anything. */
  function countRefusal(agent: Agent, decision: PreToolDecision): void {
    const run = triggerRunOf(agent.session)
    const code = decision.kind === 'deny' ? decision.info?.code : undefined
    // A call held for a person is waiting, not refused.
    if (run === undefined || code === 'AUTONOMY_SUSPENDED') return
    if (decision.kind !== 'deny') {
      refusals.delete(agent.session)
      return
    }
    const before = refusals.get(agent.session)
    const count = before?.run === run.seq ? before.count + 1 : 1
    refusals.set(agent.session, { run: run.seq, count })
    if (count < config.maxRefusalsInRow) return
    refusals.delete(agent.session)
    agent.cancel({ kind: 'hook', reason: code === 'AUTONOMY_BUDGET' ? 'automation-token-limit' : 'automation-refusals' }, { keepInbox: true })
  }

  const disposeGate = ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await gate(exec, next)
    if (exec.agent !== undefined) countRefusal(exec.agent, decision)
    return decision
  }, { prepend: true })

  async function gate(exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
    const agent = exec.agent
    if (agent === undefined) return next()
    const charter = charterOf(agent)
    if (charter === undefined) return gateOrdinarySession(exec, agent, next)
    if (charter === null) return deny('AUTONOMY_UNAVAILABLE', UNAVAILABLE)
    if (exec.name === RUN_CODE_NAME) return deny('AUTONOMY_UNSUPPORTED', UNSUPPORTED)
    // A sink the taint gate refuses prompts no one and changes no charter; the gate below denies it.
    const taintAsk = service.sinkAskOf(exec)
    if (taintAsk?.policy === 'refuse') return next()

    const mode = permissionModeOf(agent, charter)
    // A spent token limit ends the run; it says so instead of reading as a permission refusal.
    const spent = service.spentBudgetOf(agent.session)
    if (spent !== undefined) {
      return deny('AUTONOMY_BUDGET', `Not run: this run has used its limit of ${String(spent)} tokens. `
        + 'Finish now with what you have. A person can raise the token limit of the automation.')
    }
    const definition: Readonly<ToolDefinition> | undefined = ctx.tools.get(exec.name, agent)
    // The class limit applies before any level, mode, or allowance: a never class stops here and a sensitive class asks per call.
    const declared = service.classify(agent, exec.name, exec.arguments, charter, definition)
    const declaredClass = declared.kind === 'class' ? declared.actionClass : undefined
    const classKind = declaredClass === undefined ? undefined : service.actionClassPolicy(declaredClass).kind
    if (declaredClass !== undefined && classKind === 'never') {
      return deny('AUTONOMY_NEVER_CLASS', `Not allowed: '${exec.name}' (${declaredClass}) is never done by an agent; the owner completes it.`)
    }
    // A registered tool this agent does not see is refused here; no human decision could make the agent run it.
    const hidden = definition === undefined ? ctx.tools.get(exec.name) : undefined
    const mcpRefusal = mcpServerRefusal(exec, definition ?? hidden, charter)
    if (mcpRefusal !== undefined) return deny(mcpRefusal.code, mcpRefusal.reason)
    if (hidden !== undefined) {
      return deny('AUTONOMY_PLUGIN_UNAVAILABLE', `Not allowed: '${exec.name}' is not among the tools this agent has.`)
    }
    const admitted = definition === undefined ? undefined : admittedAccess(agent, definition)
    const lease = definition === undefined || admitted !== undefined ? undefined : ctx.tools.effectLease(definition, exec.arguments)
    // Per-plugin `ask`/`read`/`off` levels are retired; only `mcpServerRefusal` and the 3 unified modes govern execution.
    const attested: Access | undefined = admitted ?? (lease === undefined ? undefined : { permission: 'write', effect: lease.effect, lease })
    const pluginEscalation: PluginEscalation | undefined = undefined
    // Mandatory human confirmation classes require fresh human approval in every mode, including `full`.
    const sensitiveClass = declaredClass !== undefined && classKind === 'sensitive' && isStage2ActionClass(declaredClass)
      && !(declared.kind === 'class' && declared.fallback === true && keepsDefaultClassLevel(exec, definition, admitted, lease, declared))
      ? declaredClass
      : undefined
    // An agent whose levels are a named permission, or that works under a rule's, has a chosen one.
    const sensitiveRule = sensitiveClass === undefined
      ? undefined
      : sensitiveRuleOf(agent.session, mode, autonomyVectorOf(charter.autonomy) !== undefined)
    const mandatoryAsk = sensitiveClass === undefined || sensitiveRule !== 'person' ? undefined : classAskOf(exec.name, sensitiveClass)
    const judgeMode = sensitiveRule === 'review' ? 'auto' : mode
    const taintSinkAsk = (mode === 'full' && exec.origin !== 'mcp-app') ? undefined : taintAsk
    // The reviewer of a sensitive call in Full access is told that outside text was read.
    const outside = mode === 'full'
      ? sensitiveRule === 'review' && taintSinkAsk === undefined ? { sink: 'external-send' } : undefined
      : outsideInfluenceOf(exec, taintSinkAsk, mode)
    // Only a person decides this call, each time.
    const personDecides = mandatoryAsk !== undefined || (taintSinkAsk !== undefined && outside === undefined)
    let effectiveSinkAsk: SinkAsk | undefined = mandatoryAsk ?? taintSinkAsk
    // A tool that asks for itself (an environment change diff) is answered by this decision: one human decision, with the
    // tool's reason. The rest of the waterfall runs only once autonomy has no refusal of its own left.
    let downstream: PreToolDecision | undefined
    const downstreamOf = async (): Promise<PreToolDecision> => {
      downstream ??= await next()
      return downstream
    }
    const downstreamRefusal = async (): Promise<PreToolDecision | undefined> => {
      const decided = await downstreamOf()
      return decided.kind === 'deny' || decided.kind === 'cancel' ? decided : undefined
    }
    const sinkAskNow = (): SinkAsk | undefined => {
      const toolAsk = downstream?.kind === 'ask' ? downstream : undefined
      return effectiveSinkAsk === undefined || toolAsk === undefined ? effectiveSinkAsk : {
        ...effectiveSinkAsk,
        ...toolAsk.reason === undefined ? {} : { reason: toolAsk.reason },
        ...toolAsk.displayReason === undefined ? {} : { displayReason: toolAsk.displayReason },
      }
    }
    /** Refusals that need no other listener, then the refusal of the waterfall itself; undefined when the call may be asked about. */
    const refusalBeforeAsk = async (argumentsJson: string, where: string): Promise<PreToolDecision | undefined> => {
      if (effectiveSinkAsk === undefined) return undefined
      if (service.inbox() === undefined && !canPromptOnDemand(agent.session)) {
        return deny('AUTONOMY_NO_INBOX', `Not executed: ${where} needs a human approval, and no inbox is available.`)
      }
      const tooLong = unreviewable(argumentsJson, where)
      if (tooLong !== undefined) return tooLong
      const releaseWait = service.markAwaitingSinkApproval(exec)
      try {
        return await downstreamRefusal()
      } finally {
        releaseWait()
      }
    }
    const evaluation = admitted === undefined
      ? service.evaluate(agent, exec.name, exec.arguments, charter, attested?.effect, definition, declared)
      : evaluateAdmitted(agent, admitted, charter)
    if (!evaluation.available) return deny('AUTONOMY_UNAVAILABLE', UNAVAILABLE)
    const { classification, effectiveLevel: level } = evaluation
    const unattended = isUnattendedActivation(agent.session, evaluation.residentId)
    const stage2Workspace = ctx.get('workspaceDomain' as string) !== undefined
    const interactive = canPromptOnDemand(agent.session)
    let scopeApprovalReason: string | undefined
    if (classification.kind === 'scope-violation') {
      if (mode === 'full') {
        // Full mode allows writes beyond the default workspace roots without blocking.
      } else if (interactive) {
        scopeApprovalReason = classification.reason
      } else {
        return deny('AUTONOMY_SCOPE_VIOLATION', classification.reason)
      }
    }
    const where = `'${exec.name}' (${classification.actionClass})`
    let levelEscalated = false
    if (mode !== 'full' && level === 0) {
      if (definition !== undefined && interactive) {
        levelEscalated = true
      } else {
        return deny('AUTONOMY_L0', `Not allowed: ${where}. A limit set on this agent or its task does not let it do this. `
          + 'A person can change the limit.')
      }
    }
    // A stored draft cannot be applied to a task run later, so an admitted call at L1 asks on demand when interactive, else refuses.
    if (mode !== 'full' && level === 1 && admitted !== undefined) {
      if (interactive) {
        levelEscalated = true
      } else {
        return deny('AUTONOMY_TASK_L1', `Not executed: ${where}. Task tools need level 2 or higher and are not saved as drafts.`)
      }
    }
    /** Whether the risk policy rates this resident call at its highest tier. */
    const isHighRiskCall = (): boolean => service.riskPolicy.assess({
      toolName: exec.name,
      arguments: exec.arguments,
      writeRoots: service.writeRootsOf(agent, charter),
      tool: definition,
      actionClass: classification.actionClass,
      actionClassFallback: classification.kind === 'class' && classification.fallback === true,
      effect: attested?.effect,
      unattested: attested === undefined,
    }).tier === 3
    let preCovered = false
    if (mode !== 'full' && level === 1 && admitted === undefined && definition !== undefined && effectiveSinkAsk === undefined
      && (!evaluation.untrusted || hasApprovedDraftAllowance(exec, agent, evaluation.residentId))) {
      const covered = await coverByAllowance(exec, agent, evaluation.residentId, where, isHighRiskCall())
      if (covered === 'covered') {
        preCovered = true
      } else if (covered !== undefined) {
        return covered
      }
    }
    let byApprovedContinuation = false
    const continuations = service.inbox()?.continuations
    if (mode !== 'full' && !preCovered && level === 1 && admitted === undefined && definition !== undefined && continuations !== undefined) {
      const argumentsJson = argumentsOf(exec)
      const refusal = await refusalBeforeAsk(argumentsJson, where)
      if (refusal !== undefined) return refusal
      const sinkAsk = sinkAskNow()
      const byContinuation = await admitContinuation(continuations, exec, agent, where, argumentsJson, sinkAsk, definition, lease)
      if (byContinuation !== undefined) {
        if ('kind' in byContinuation) return byContinuation
        preCovered = true
        byApprovedContinuation = true
      } else if (unattended) {
        const activation = service.activationOf(agent.session)
        if (activation !== undefined) {
          return suspendCall(continuations, exec, agent, activation, {
            where, argumentsJson, resident: evaluation.residentId, actionClass: classification.actionClass,
            untrusted: evaluation.untrusted,
            reason: sinkAsk?.reason ?? `Approval needed to run '${exec.name}'.`,
            askedBy: {
              actionClass: classification.actionClass, level, mode,
              by: mandatoryAsk !== undefined ? 'sensitive-class' : sinkAsk !== undefined ? 'sink' : 'level',
            },
            definition, lease,
          })
        }
      }
    }
    if (mode !== 'full' && !preCovered && level === 1 && admitted === undefined && definition !== undefined && interactive) {
      levelEscalated = true
    } else if (mode !== 'full' && !preCovered && ((level === 1 && !levelEscalated) || (attested === undefined && definition === undefined))) {
      const inbox = service.inbox()
      if (inbox === undefined) {
        return attested === undefined && definition === undefined
          ? deny('AUTONOMY_UNSUPPORTED', UNSUPPORTED)
          : deny('AUTONOMY_NO_INBOX', `Not executed: ${where} needs a human, and no inbox is available.`)
      }
      // Approving a draft stores an allowance, which the `never` policy does not accept.
      if (ctx.get('approval')?.effectivePolicy(agent.session) === 'never') {
        return deny('AUTONOMY_POLICY_DENIED', `Not executed: ${where} needs a human approval, and approval policy "never" asks nobody. `
          + 'The owner can choose another permission mode for this Session or raise the level.')
      }
      const highRisk = isHighRiskCall()
      const tooLong = highRisk ? unreviewable(JSON.stringify(exec.arguments), where) : undefined
      if (tooLong !== undefined) return tooLong
      const record = { ...recordOf(exec, agent, evaluation), ...highRisk ? { highRisk } : {} }
      let draft: Awaited<ReturnType<typeof inbox.postDraft>>
      try {
        draft = await inbox.postDraft(record)
      } catch (error) {
        ctx.logger.warn(`autonomy: inbox draft for '${exec.name}' failed: ${String(error)}`)
        return deny('AUTONOMY_DRAFT_FAILED', `Not executed: ${where}. The inbox draft could not be stored.`)
      }
      if (record.untrusted && record.actionClass === 'external-send') ctx.emit('autonomy/untrusted-send-drafted', record.residentId, record.session, record.toolName)
      return deny('AUTONOMY_DRAFTED', `Not executed: ${where}. It was saved as inbox draft ${draft} for a human to decide.`)
    }
    const unattested = attested === undefined
    const readOnlyUnattested = unattested
      && definition !== undefined
      && isReadOnlyUnattestedTool(exec.name, definition, exec.arguments, classification)
    const access = attested ?? unattestedAccessOf(exec.name, definition as Readonly<ToolDefinition>, readOnlyUnattested)
    const fullBypass = mode === 'full' && exec.origin !== 'mcp-app' && sensitiveRule !== 'review'
    const isFallbackRead = unattested && readOnlyUnattested && classification.kind === 'class' && classification.fallback === true
    const unattestedMutation = unattested && !readOnlyUnattested
    const actorName = ctx.residents.get(evaluation.residentId)?.name ?? evaluation.residentId

    const riskDecision = await service.riskPolicy.evaluate({
      sessionId: agent.id,
      residentId: evaluation.residentId,
      callId: exec.callId,
      mode: judgeMode,
      actorName,
      input: {
        toolName: exec.name,
        arguments: exec.arguments,
        writeRoots: service.writeRootsOf(agent, charter),
        tool: definition,
        actionClass: classification.actionClass,
        actionClassFallback: classification.kind === 'class' && classification.fallback === true,
        stage2PolicyKind: sensitiveRule === 'person' ? 'sensitive' : undefined,
        scopeViolationReason: scopeApprovalReason,
        effect: attested?.effect,
        isReadOnlyUnattested: readOnlyUnattested,
        unattested,
      },
      agent,
      exec,
      reviewer: judgeMode === 'auto' && !personDecides && !levelEscalated ? contextualReviewerOf(ctx, service) : undefined,
      outside,
      ...sensitiveRule === 'review' ? { reviewed: sensitiveClass } : {},
      nobodyToAsk: ctx.get('approval')?.effectivePolicy(agent.session) === 'never',
      standing: similar => standingAnswers.find({ kind: 'resident', residentId: evaluation.residentId }, agent.id, similar),
      signal: exec.signal,
    })
    if (riskDecision.action === 'deny') {
      return deny(riskDecision.rule.startsWith('never-class:') ? 'AUTONOMY_NEVER_CLASS' : 'AUTONOMY_POLICY_DENIED', riskDecision.reason)
    }

    const autoApprovedTier01 = !fullBypass
      && mode === 'auto'
      && riskDecision.action === 'allow'
      && riskDecision.assessment.tier <= 1
      && !unattestedMutation
      && scopeApprovalReason === undefined
      && evaluation.dutyLevel === undefined
      && evaluation.taskLevel === undefined
      && evaluation.capLevel === undefined
      && isAutoAutonomyMatrix(charter.autonomy)

    // A person's lasting answer covers the call at every level that lets a person approve it.
    const coveredByAnswer = riskDecision.action === 'allow' && riskDecision.standing !== undefined

    const autoApprovedByReview = !fullBypass
      && judgeMode === 'auto'
      && riskDecision.action === 'allow'
      && (riskDecision.source === 'auto-review'
        || (riskDecision.assessment.tier === 2 && riskDecision.rule.startsWith('static-allow:'))
        || (riskDecision.confined === true && riskDecision.assessment.tier >= 2 && isAutoAutonomyMatrix(charter.autonomy)))

    const tier0LocalRead = !unattested
      && riskDecision.action === 'allow'
      && riskDecision.assessment.tier === 0
      && !riskDecision.assessment.usesInternet
      && charter.autonomy.read >= 4
      && evaluation.dutyLevel === undefined
      && evaluation.taskLevel === undefined
      && evaluation.capLevel === undefined

    const freshPolicyApproval = riskDecision.action === 'ask' && requiresFreshHumanApproval(riskDecision.rule)
    // When "Ask for approval" was chosen as the permission, rather than read from the charter levels, what the rules let run
    // by itself runs whatever the class level says: reads, searches, and edits of the working directory.
    const askChosen = (presetModeOf(agent.session) ?? triggerPermissionOf(agent.session)) === 'ask'
    const settledByRules = !fullBypass && riskDecision.action === 'allow' && scopeApprovalReason === undefined
      && askChosen && riskDecision.rule.startsWith('mode:ask:')
      && (classification.actionClass === 'read' || classification.actionClass === 'write-domain' || classification.actionClass === 'task')
    const askNeedsRiskPrompt = !tier0LocalRead
      && (riskDecision.assessment.tier > 0 || riskDecision.assessment.usesInternet || (!isFallbackRead && level === 2))
    const askByMode = freshPolicyApproval
      ? true
      : fullBypass
        ? false
        : (autoApprovedTier01 || autoApprovedByReview || settledByRules)
          ? false
          : riskDecision.action === 'ask'
            ? true
            : mode === 'ask'
              ? (scopeApprovalReason !== undefined || askNeedsRiskPrompt)
              : (scopeApprovalReason !== undefined || unattestedMutation || (!isFallbackRead && level === 2))

    // The reviewer, the fixed rules, or a lasting answer settled what text from outside may have caused.
    const outsideSettled = outside !== undefined && riskDecision.action === 'allow'
    if (outsideSettled) {
      service.noteSinkApproved(exec)
      effectiveSinkAsk = mandatoryAsk
    }
    const similar = personDecides || freshPolicyApproval ? undefined : riskDecision.similar

    // Asked in every mode, including full access.
    const staticAsk = freshPolicyApproval
      && (riskDecision.rule.startsWith('static-ask:') || riskDecision.rule.startsWith('mandatory-human:safety-floor:'))
    const approve = staticAsk || (!byApprovedContinuation && (effectiveSinkAsk !== undefined || (preCovered || coveredByAnswer
      ? false
      : fullBypass
        ? false
        : (levelEscalated || askByMode))))
    const report = !preCovered && level === 3 && !fullBypass && (!stage2Workspace || unattended) && (mode !== 'ask' || service.inbox() !== undefined)
    if ((autoApprovedByReview || (!preCovered && coveredByAnswer)) && !approve) {
      recordAutoApproval(agent, exec, riskDecision)
    }
    if (!approve && !report && !unattested && !fullBypass && !preCovered && !coveredByAnswer
      && !autoApprovedTier01 && !autoApprovedByReview && !tier0LocalRead && !settledByRules) {
      if (riskDecision.action === 'allow' && mayLeaveSandbox(riskDecision, mode, outside)) authorizeSandboxBypass(agent, exec, coveredByAnswer)
      return next()
    }
    if (report && service.inbox() === undefined) {
      return deny('AUTONOMY_NO_INBOX', `Not executed: ${where} must be reported to a human, and no inbox is available.`)
    }
    const argumentsJson = argumentsOf(exec)
    const call = callOf(exec, argumentsJson)
    // An approval that amends the charter moves the revision the body check expects.
    const grant: Grant = { revision: charter.revision, permission: access.permission }
    if (approve) {
      const refusal = await refusalBeforeAsk(argumentsJson, where)
      if (refusal !== undefined) return refusal
      const sinkAsk = sinkAskNow()
      const reason = sinkAsk?.reason ?? escalationReasonOf(exec.name, riskDecision, actorName)
      const refused = await requestApproval(
        exec, agent, reason, where, access, argumentsJson, evaluation.residentId, grant, classification.actionClass,
        pluginEscalation,
        {
          displayReason: riskDecision.displayReason,
          ...shownRisk(riskDecision, similar),
          riskReason: riskDecision.reason,
          impactScope: riskDecision.impactScope,
          rule: riskDecision.rule,
          similar,
        },
        sinkAsk, evaluation.untrusted, levelEscalated, definition, {
          actionClass: classification.actionClass, level, mode,
          ...mandatoryAsk !== undefined
            ? { by: 'sensitive-class' as const }
            : effectiveSinkAsk !== undefined
              ? { by: 'sink' as const }
              : riskDecision.action === 'ask'
                ? { by: 'rule' as const, rule: riskDecision.rule }
                : { by: levelEscalated || mode !== 'ask' ? 'level' as const : 'mode' as const },
        })
      if (refused !== undefined) return refused
    }
    const receiptAccess = { ...access, permission: grant.permission }
    approvals.set(exec, {
      revision: grant.revision,
      mode,
      evaluation,
      access: receiptAccess,
      definition,
      execute: definition?.execute,
      call,
      report,
      approved: approve || preCovered || coveredByAnswer || autoApprovedTier01 || autoApprovedByReview || tier0LocalRead || settledByRules,
      pluginEscalation,
      levelEscalated: levelEscalated || preCovered || coveredByAnswer,
      ...(freshPolicyApproval ? { freshPolicyApproval: true } : {}),
      consumed: false,
    })
    const askModeEdit = settledByRules && isAskModeEdit(riskDecision, exec.arguments)
    if (approve || askModeEdit || (riskDecision.action === 'allow' && mayLeaveSandbox(riskDecision, mode, outside))) {
      authorizeSandboxBypass(agent, exec, approve || coveredByAnswer || askModeEdit)
    }
    if (effectiveSinkAsk === undefined && !freshPolicyApproval) return next()
    const decided = await downstreamOf()
    return decided.kind === 'ask' ? { kind: 'allow' } : decided
  }

  /** Post the report of an entered L3 body; resolves to a failure description, or undefined when posted. */
  async function report(exec: ToolExecution, agent: Agent, receipt: ApprovalReceipt): Promise<string | undefined> {
    try {
      const inbox = service.inbox()
      if (inbox === undefined) throw new Error('no inbox is registered')
      await inbox.postReport(recordOf(exec, agent, receipt.evaluation))
      return undefined
    } catch (error) {
      return String(error)
    }
  }

  const disposeReport = ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const receipt = approvals.get(exec)
    const agent = exec.agent
    if (receipt === undefined || !receipt.report || !receipt.consumed || agent === undefined) return next()
    approvals.delete(exec)
    const failure = await report(exec, agent, receipt)
    if (failure === undefined) return next()
    ctx.logger.warn(`autonomy: inbox report for '${exec.name}' failed: ${failure}`)
    return { kind: 'accept', content: [...result.content, { type: 'text', text: `The action ran, but its inbox report could not be stored (${REPORT_FAILED}).` }] }
  })

  // A wrapper that throws after the body skips post-execute; the final result still reaches this observer.
  const disposeResult = ctx.on('tools/result', (exec) => {
    releaseBypassByExec.get(exec)?.()
    releaseBypassByExec.delete(exec)
    const receipt = approvals.get(exec)
    const agent = exec.agent
    if (receipt === undefined || !receipt.report || !receipt.consumed || agent === undefined) return undefined
    approvals.delete(exec)
    void report(exec, agent, receipt).then((failure) => {
      if (failure !== undefined) ctx.logger.error(`autonomy: ${REPORT_FAILED}: the body of '${exec.name}' ran, but its inbox report was not stored: ${failure}`)
    })
    return undefined
  })

  // `ctx.get` reads the seat without declaring it in `inject`, so hosts without the seat fail at start with AutonomyPolicySeatMissing.
  // oxlint-disable-next-line typescript/no-non-null-assertion -- start() verified the seat before mounting
  const disposeGuard = ctx.get('residentToolPolicy')!.register((exec, definition, resident, agent) => {
    const charter = charterOf(agent, resident)
    if (charter === null) return UNAVAILABLE
    if (exec.name === RUN_CODE_NAME) return UNSUPPORTED
    const mcpRefusal = mcpServerRefusal(exec, definition, charter)
    if (mcpRefusal !== undefined) return mcpRefusal.reason

    // The body check repeats the permission decision, so a skipped or overridden gate cannot widen access.
    const admitted = admittedAccess(agent, definition)
    const lease = admitted?.lease ?? ctx.tools.effectLease(definition, exec.arguments)
    const receipt = approvals.get(exec)
    const latestMode = permissionModeOf(agent, charter)
    if (lease === undefined) {
      if (receipt === undefined
        || receipt.access.lease.lease !== UNATTESTED_LEASE
        || receipt.definition !== definition
        || receipt.execute !== definition.execute) return UNSUPPORTED
      const evalUnattested = service.evaluate(agent, exec.name, exec.arguments, charter, undefined, definition)
      if (!evalUnattested.available) return UNAVAILABLE
      const readOnly = isReadOnlyUnattestedTool(exec.name, definition, exec.arguments, evalUnattested.classification)
      const access = unattestedAccessOf(exec.name, definition, readOnly)
      const revisionChanged = receipt.revision !== charter.revision
      const latestPermits = receipt.freshPolicyApproval === true
        ? (receipt.approved
          && evalUnattested.effectiveLevel > 0
          && evalUnattested.effectiveLevel >= receipt.evaluation.effectiveLevel
          && (receipt.mode !== 'full' || latestMode === 'full'))
        : (latestMode === 'full'
          || (evalUnattested.effectiveLevel >= 2 && (receipt.approved || (readOnly && latestMode !== 'ask')))
          || (receipt.approved && evalUnattested.effectiveLevel >= receipt.evaluation.effectiveLevel))
      if (receipt.consumed
        || receipt.access.effect !== access.effect
        || receipt.call !== callOf(exec, argumentsOf(exec))
        || receipt.evaluation.residentId !== evalUnattested.residentId
        || receipt.evaluation.authority !== evalUnattested.authority
        || (!revisionChanged && receipt.evaluation.effectiveLevel !== evalUnattested.effectiveLevel)
        || (revisionChanged && !latestPermits)) return APPROVAL_REQUIRED
      receipt.consumed = true
      return undefined
    }
    // Per-plugin `ask`/`read`/`off` restrictions are retired; only `mcpServerRefusal` and the 3 unified modes govern access.
    const access: Access = admitted ?? { permission: 'write', effect: lease.effect, lease }
    const evaluation = admitted === undefined
      ? service.evaluate(agent, exec.name, exec.arguments, charter, access.effect, definition)
      : evaluateAdmitted(agent, admitted, charter)
    if (!evaluation.available) return UNAVAILABLE
    const enter = (): void => {
      if (admitted === undefined) return
      const levels = entered.get(agent) ?? new Map<Readonly<ToolDefinition>, { level: AutonomyLevel; revision: number }>()
      entered.set(agent, levels.set(definition, { level: evaluation.effectiveLevel, revision: charter.revision }))
    }
    const latestFullBypass = latestMode === 'full' && exec.origin !== 'mcp-app'
    if (receipt === undefined) {
      if (!latestFullBypass && evaluation.effectiveLevel !== 4 && !(latestMode === 'ask' && evaluation.effectiveLevel === 3)) {
        return APPROVAL_REQUIRED
      }
      enter()
      return undefined
    }
    const revisionChanged = receipt.revision !== charter.revision
    const latestPermits = receipt.freshPolicyApproval === true
      ? (receipt.approved
        && evaluation.effectiveLevel > 0
        && evaluation.effectiveLevel >= receipt.evaluation.effectiveLevel
        && (receipt.mode !== 'full' || latestMode === 'full'))
      : (latestFullBypass
        || (evaluation.effectiveLevel >= 2 && receipt.approved)
        || evaluation.effectiveLevel >= 3
        || (receipt.approved && evaluation.effectiveLevel >= receipt.evaluation.effectiveLevel))
    if (receipt.consumed
      || receipt.access.lease.lease !== lease.lease
      || receipt.access.effect !== access.effect
      || receipt.call !== callOf(exec, argumentsOf(exec))
      || receipt.evaluation.residentId !== evaluation.residentId
      || receipt.evaluation.authority !== evaluation.authority
      || (!revisionChanged
        && (receipt.access.permission !== access.permission || receipt.evaluation.effectiveLevel !== evaluation.effectiveLevel))
      || (revisionChanged && !latestPermits)) return APPROVAL_REQUIRED

    receipt.consumed = true
    enter()
    return undefined
  }, {
    recheck: (agent, definition, resident) => {
      const charter = charterOf(agent, resident)
      const access = admittedAccess(agent, definition)
      if (charter === null || access === undefined) return UNAVAILABLE
      const evaluation = evaluateAdmitted(agent, access, charter)
      const entry = entered.get(agent)?.get(definition)
      return evaluation.available && entry !== undefined && entry.revision === charter.revision
        && evaluation.effectiveLevel >= entry.level
        ? undefined
        : 'The resident’s authority for this call was reduced while it ran, so its change was not stored.'
    },
    // Reading needs L2 as well as writing: lower levels refuse an admitted call.
    permits: (resident, effect) => {
      const charter = ctx.residents.get(resident)?.charter
      return charter !== undefined && service.standingLevel(effect === 'read' ? 'read' : 'write-domain', charter) >= 2
    },
  })

  const disposeHarnessDecider = service.registerHarnessDecider(request => decideHarnessAction(request, {
    ctx, service, standingAnswers, shownRisk,
    modeOf(agent) {
      const charter = charterOf(agent)
      return charter === undefined ? workModeOf(agent) : charter === null ? 'ask' : permissionModeOf(agent, charter)
    },
    ownerOf(agent, writeRoots) {
      const charter = charterOf(agent)
      return charter === undefined || charter === null
        ? { kind: 'work', scopeKey: workSessionScopeKey(agent.id, writeRoots) }
        : { kind: 'resident', residentId: charter.residentId }
    },
  }))

  return () => {
    disposeHarnessDecider()
    disposeEscalationBypass()
    preApprovedCalls.clear()
    continuationFingerprints.clear()
    disposeGate()
    disposeReport()
    disposeResult()
    disposeGuard()
  }
}
