/**
 * Resident tool policy and invocation-time authorization.
 * @module @moonweaveai/dsh-experimental-autonomy/enforcement
 */

import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-user-approval'
import type { Agent } from '@moonweaveai/dsh-agent'
import { residentBindingForSession } from '@moonweaveai/dsh-experimental-resident'
import { pluginPermission, type Charter, type PluginPermission, type ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  RUN_CODE_NAME, type PostToolDecision, type PreToolDecision, type ToolDefinition, type ToolEffect, type ToolEffectLease,
  type ToolExecution,
} from '@moonweaveai/dsh-tools'
import { matcherOf } from './allowance-scope.ts'
import type { AutonomyAllowanceService } from './allowance-types.ts'
import { AUTONOMY_DENIAL_NAME, type AutonomyDenialCode } from './errors.ts'
import type { AutonomyServiceImpl } from './service.ts'
import type { ActionClass, AutonomyActionRecord, AutonomyApprovalDecision, AutonomyEvaluation, AutonomyLevel } from './types.ts'

const UNAVAILABLE = 'The resident’s authority could not be verified.'
const UNSUPPORTED = 'This tool has no verified execution capability for the resident.'
const REPORT_FAILED = 'AUTONOMY_REPORT_FAILED'
const APPROVAL_REQUIRED = 'The resident needs a current approval for this tool invocation.'

/** Settings of the resident tool policy. */
export interface AutonomyEnforcementConfig {
  /** Longest argument JSON text a human can be asked to approve. */
  readonly maxApprovalArgumentChars: number
  /** Stored allowances consulted before a human is asked; without it every approval asks. */
  readonly allowances?: AutonomyAllowanceService | undefined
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

interface ApprovalReceipt {
  readonly revision: number
  readonly evaluation: AutonomyEvaluation
  readonly access: Access
  /** The call and the exact arguments this grant covers. */
  readonly call: string
  /** Whether the invocation is reported to the inbox after the body ran. */
  readonly report: boolean
  consumed: boolean
}

/** Build a denial whose reason reaches the model and whose code reaches handlers. */
function deny(code: AutonomyDenialCode, reason: string): PreToolDecision {
  return { kind: 'deny', reason, info: { name: AUTONOMY_DENIAL_NAME, code, reason } }
}

/** Apply the resident's plugin permissions to one attested call. */
function accessOf(toolName: string, charter: Charter, lease: ToolEffectLease): Access | Refusal {
  const permission = lease.intrinsic ? 'read' : pluginPermission(charter.capabilities, lease.plugin)
  if (permission === undefined) {
    return {
      code: 'AUTONOMY_PLUGIN_UNAVAILABLE',
      reason: `Not allowed: '${toolName}' belongs to plugin '${lease.plugin}', which this agent does not have.`,
    }
  }
  if (permission === 'read' && lease.effect === 'write') {
    return {
      code: 'AUTONOMY_PLUGIN_READ_ONLY',
      reason: `Not allowed: this call of '${toolName}' writes, and this agent's access to plugin '${lease.plugin}' is read-only.`,
    }
  }
  return { permission, effect: lease.effect, lease }
}

function needsHumanApproval(access: Access): boolean {
  return access.permission === 'ask' && access.effect === 'write'
}

/** Identity of one call and its parsed arguments. */
function callOf(exec: ToolExecution, argumentsJson: string): string {
  return JSON.stringify([exec.callId, exec.name, createHash('sha256').update(argumentsJson).digest('hex')])
}

function argumentsOf(exec: ToolExecution): string {
  // Arguments are parsed JSON; `undefined` only stands for a call without any.
  return JSON.stringify(exec.arguments ?? null)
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
 * Register resident policy and check authority again at the actual tool body. A resident call runs only for a
 * definition that holds a live effect lease from its provider, within the resident's plugin permission and
 * autonomy level. Sessions without a resident binding are not affected.
 * @param ctx - Host context with the tool runtime and resident services.
 * @param service - the autonomy service.
 * @param config - policy settings.
 * @returns a disposer that removes the policy registrations.
 */
export function registerAutonomyEnforcement(ctx: Context, service: AutonomyServiceImpl, config: AutonomyEnforcementConfig): () => void {
  const approvals = new WeakMap<ToolExecution, ApprovalReceipt>()
  /** Level and charter revision of the latest admitted body that passed, which a later check may not fall below. */
  const entered = new WeakMap<Agent, Map<Readonly<ToolDefinition>, { level: AutonomyLevel; revision: number }>>()

  /** A task owner's admission stands in for the effect lease; no plugin permission governs it. */
  function admittedAccess(agent: Agent, definition: Readonly<ToolDefinition>): Access | undefined {
    const admitted = ctx.get('residentToolPolicy')?.admitted(agent, definition)
    return admitted === undefined ? undefined
      : { permission: 'write', effect: admitted.effect, lease: { ...admitted, intrinsic: false } }
  }

  function evaluateAdmitted(agent: Agent, access: Access, charter: Charter): AutonomyEvaluation {
    return service.evaluateAdmitted(agent, access.effect === 'read' ? 'read' : 'write-domain', charter)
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
      return charter.residentId === binding.residentId ? charter : null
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
    exec: ToolExecution, agent: Agent, resident: ResidentId, where: string,
  ): Promise<PreToolDecision | 'covered' | undefined> {
    const allowances = config.allowances
    // The `never` policy rejects every ask deterministically, so no stored allowance may stand in for it.
    if (allowances === undefined || ctx.get('approval')?.effectivePolicy(agent.session) === 'never') return undefined
    let allowance: Awaited<ReturnType<AutonomyAllowanceService['use']>>
    try {
      allowance = await allowances.use({ residentId: resident, sessionId: agent.id, toolName: exec.name, arguments: exec.arguments })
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
        origin: { by: allowance.grantedBy, source: 'allowance' },
      })
    } catch (error) {
      ctx.logger.warn(`autonomy: allowance use for '${exec.name}' was not logged: ${String(error)}`)
      return deny('AUTONOMY_ALLOWANCE_UNLOGGED', `Not executed: ${where} was covered by an allowance, but the use could not be logged.`)
    }
    return 'covered'
  }

  /** Store what the human's decision scope asks for, after the call itself was approved. */
  async function applyDecisionScope(
    decision: AutonomyApprovalDecision, exec: ToolExecution, agent: Agent, resident: ResidentId, access: Access, grant: Grant,
    actionClass: ActionClass,
  ): Promise<void> {
    const { scope } = decision
    if (scope === undefined || scope === 'once') return
    try {
      if (scope !== 'always') {
        await config.allowances?.grant({
          scope, residentId: resident, ...scope === 'session' ? { sessionId: agent.id } : {},
          toolName: exec.name, matcher: matcherOf(exec.arguments), actionClass, grantedBy: decision.by, approvalRef: decision.itemId,
        })
        return
      }
      const view = ctx.residents.get(resident)
      const capabilities = view?.charter.capabilities
      if (view === undefined || capabilities === undefined || access.lease.intrinsic || access.permission !== 'ask') {
        ctx.logger.warn(`autonomy: 'always' for '${exec.name}' applies only to a plugin the agent may use with ask; no change was made.`)
        return
      }
      const amended = await ctx.residents.amendCharter(
        resident,
        { capabilities: { ...capabilities, pluginPermissions: { ...capabilities.pluginPermissions, [access.lease.plugin]: 'write' } } },
        view.charterRevision,
        { kind: 'human', principal: decision.by, at: new Date(decision.at), requestId: decision.itemId },
      )
      grant.revision = amended.charterRevision
      grant.permission = 'write'
    } catch (error) {
      // The call was approved either way; a failed grant only means the next call asks again.
      ctx.logger.warn(`autonomy: the '${scope}' scope chosen for '${exec.name}' was not applied: ${String(error)}`)
    }
  }

  /** Request one approval; with an inbox the request carries the whole call and reports who answered. */
  async function requestApproval(
    exec: ToolExecution, agent: Agent, reason: string, where: string, access: Access, argumentsJson: string,
    resident: ResidentId, grant: Grant, actionClass: ActionClass,
  ): Promise<PreToolDecision | undefined> {
    const covered = await coverByAllowance(exec, agent, resident, where)
    if (covered === 'covered') return undefined
    if (covered !== undefined) return covered
    const required = needsHumanApproval(access)
    const inbox = service.inbox()
    if (required && inbox === undefined) {
      return deny('AUTONOMY_NO_INBOX', `Not executed: ${where} needs a human approval, and no inbox is available.`)
    }
    const approval = ctx.get('approval')
    if (approval === undefined) return { kind: 'deny', reason }
    if (inbox !== undefined && argumentsJson.length > config.maxApprovalArgumentChars) {
      return deny(
        'AUTONOMY_APPROVAL_UNREVIEWABLE',
        `Not executed: ${where} needs a human approval, and its ${argumentsJson.length} characters of arguments exceed the `
        + `${config.maxApprovalArgumentChars} a human can review. Split the action into smaller calls.`,
      )
    }
    const claim = inbox?.describeApproval({
      sessionId: agent.id, callId: exec.callId, toolName: exec.name, pluginId: access.lease.plugin, arguments: argumentsJson,
    })
    try {
      const outcome = await approval.request({
        agent,
        toolName: exec.name,
        callId: exec.callId,
        reason,
        displayReason: { en: `A resident needs approval for ${where}.` },
        signal: exec.signal,
      })
      if (outcome === 'allowed-once') {
        // `ask` means a human decided this call's inbox item; another answerer's grant does not count.
        if (!required || claim?.approved() === true) {
          const decision = claim?.approved() === true ? claim.decision?.() : undefined
          if (decision !== undefined) await applyDecisionScope(decision, exec, agent, resident, access, grant, actionClass)
          return undefined
        }
        return { kind: 'deny', reason: `tool "${exec.name}" requires a human approval of this call in the inbox` }
      }
      if (outcome === 'cancelled' && exec.signal.aborted) return { kind: 'cancel' }
      const refusal = {
        rejected: `the user rejected tool "${exec.name}"`,
        cancelled: `approval for tool "${exec.name}" was cancelled`,
        unavailable: `tool "${exec.name}" requires approval, but no approval channel is available`,
      }
      return { kind: 'deny', reason: refusal[outcome] }
    } finally {
      claim?.release()
    }
  }

  const disposeGate = ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const agent = exec.agent
    if (agent === undefined) return next()
    const charter = charterOf(agent)
    if (charter === undefined) return next()
    if (charter === null) return deny('AUTONOMY_UNAVAILABLE', UNAVAILABLE)
    if (exec.name === RUN_CODE_NAME) return deny('AUTONOMY_UNSUPPORTED', UNSUPPORTED)

    const definition: Readonly<ToolDefinition> | undefined = ctx.tools.get(exec.name, agent)
    const admitted = definition === undefined ? undefined : admittedAccess(agent, definition)
    const lease = definition === undefined || admitted !== undefined ? undefined : ctx.tools.effectLease(definition, exec.arguments)
    const access = admitted ?? (lease === undefined ? undefined : accessOf(exec.name, charter, lease))
    if (access !== undefined && 'code' in access) return deny(access.code, access.reason)
    const evaluation = admitted === undefined
      ? service.evaluate(agent, exec.name, exec.arguments, charter, access?.effect, definition)
      : evaluateAdmitted(agent, admitted, charter)
    if (!evaluation.available) return deny('AUTONOMY_UNAVAILABLE', UNAVAILABLE)
    const { classification, effectiveLevel: level } = evaluation
    if (classification.kind === 'scope-violation') return deny('AUTONOMY_SCOPE_VIOLATION', classification.reason)
    const where = `'${exec.name}' (${classification.actionClass}) at autonomy level ${level}`
    if (level === 0) return deny('AUTONOMY_L0', `Not allowed: ${where}.`)
    // A stored draft cannot be applied to a task run later, so an admitted call at L1 is refused.
    if (level === 1 && admitted !== undefined) {
      return deny('AUTONOMY_TASK_L1', `Not executed: ${where}. Task tools need level 2 or higher and are not saved as drafts.`)
    }
    if (level === 1 || access === undefined) {
      const inbox = service.inbox()
      if (inbox === undefined) {
        return access === undefined
          ? deny('AUTONOMY_UNSUPPORTED', UNSUPPORTED)
          : deny('AUTONOMY_NO_INBOX', `Not executed: ${where} needs a human, and no inbox is available.`)
      }
      const record = recordOf(exec, agent, evaluation)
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
    const approve = level === 2 || needsHumanApproval(access)
    const report = level === 3
    if (!approve && !report) return next()
    if (report && service.inbox() === undefined) {
      return deny('AUTONOMY_NO_INBOX', `Not executed: ${where} must be reported to a human, and no inbox is available.`)
    }
    const argumentsJson = argumentsOf(exec)
    const call = callOf(exec, argumentsJson)
    // An approval that amends the charter moves the revision the body check expects.
    const grant: Grant = { revision: charter.revision, permission: access.permission }
    if (approve) {
      const reason = needsHumanApproval(access)
        ? `Plugin '${access.lease.plugin}' requires approval before ${where} writes.`
        : `Autonomy requires approval for ${where}.`
      const refused = await requestApproval(
        exec, agent, reason, where, access, argumentsJson, evaluation.residentId, grant, classification.actionClass)
      if (refused !== undefined) return refused
    }
    const receiptAccess = { ...access, permission: grant.permission }
    approvals.set(exec, { revision: grant.revision, evaluation, access: receiptAccess, call, report, consumed: false })
    return next()
  }, { prepend: true })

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

    // The body check repeats the permission decision, so a skipped or overridden gate cannot widen access.
    const admitted = admittedAccess(agent, definition)
    const lease = admitted?.lease ?? ctx.tools.effectLease(definition, exec.arguments)
    if (lease === undefined) return UNSUPPORTED
    const access = admitted ?? accessOf(exec.name, charter, lease)
    if ('code' in access) return access.reason
    const evaluation = admitted === undefined
      ? service.evaluate(agent, exec.name, exec.arguments, charter, access.effect, definition)
      : evaluateAdmitted(agent, admitted, charter)
    if (!evaluation.available) return UNAVAILABLE
    const enter = (): void => {
      if (admitted === undefined) return
      const levels = entered.get(agent) ?? new Map<Readonly<ToolDefinition>, { level: AutonomyLevel; revision: number }>()
      entered.set(agent, levels.set(definition, { level: evaluation.effectiveLevel, revision: charter.revision }))
    }
    const receipt = approvals.get(exec)
    if (receipt === undefined) {
      if (evaluation.effectiveLevel !== 4 || needsHumanApproval(access)) return APPROVAL_REQUIRED
      enter()
      return undefined
    }
    if (receipt.consumed
      || receipt.access.lease.lease !== lease.lease
      || receipt.access.effect !== access.effect
      || receipt.access.permission !== access.permission
      || receipt.call !== callOf(exec, argumentsOf(exec))
      || receipt.revision !== charter.revision
      || receipt.evaluation.residentId !== evaluation.residentId
      || receipt.evaluation.authority !== evaluation.authority
      || receipt.evaluation.effectiveLevel !== evaluation.effectiveLevel) return APPROVAL_REQUIRED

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

  return () => {
    disposeGate()
    disposeReport()
    disposeResult()
    disposeGuard()
  }
}
