/**
 * Resident tool policy and invocation-time authorization.
 * @module @moonweaveai/dsh-experimental-autonomy/enforcement
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { residentBindingForSession } from '@moonweaveai/dsh-experimental-resident'
import type { Charter, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { RUN_CODE_NAME, type PostToolDecision, type PreToolDecision, type ToolExecution } from '@moonweaveai/dsh-tools'
import { AUTONOMY_DENIAL_NAME, type AutonomyDenialCode } from './errors.ts'
import type { AutonomyActionRecord, AutonomyEvaluation, AutonomyService } from './types.ts'

const UNAVAILABLE = 'The resident’s authority could not be verified.'
const UNSUPPORTED = 'This tool has no verified execution capability for the resident.'
const REPORT_FAILED = 'AUTONOMY_REPORT_FAILED'
const APPROVAL_REQUIRED = 'The resident needs a current approval for this tool invocation.'

interface ApprovalReceipt {
  readonly revision: number
  readonly evaluation: AutonomyEvaluation
  readonly lease: symbol
  /** Whether the invocation is reported to the inbox after the body ran. */
  readonly report: boolean
  consumed: boolean
}

/** Build a denial whose reason reaches the model and whose code reaches handlers. */
function deny(code: AutonomyDenialCode, reason: string): PreToolDecision {
  return { kind: 'deny', reason, info: { name: AUTONOMY_DENIAL_NAME, code, reason } }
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
 * Register resident policy and check authority again at the actual tool body.
 * @param ctx - Host context with the tool runtime and resident services.
 * @param service - the autonomy service.
 * @returns a disposer that removes the policy registrations.
 */
export function registerAutonomyEnforcement(ctx: Context, service: AutonomyService): () => void {
  const approvals = new WeakMap<ToolExecution, ApprovalReceipt>()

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

  const disposeGate = ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const agent = exec.agent
    if (agent === undefined) return next()
    const charter = charterOf(agent)
    if (charter === undefined) return next()
    if (charter === null) return deny('AUTONOMY_UNAVAILABLE', UNAVAILABLE)
    if (exec.name === RUN_CODE_NAME) return deny('AUTONOMY_UNSUPPORTED', UNSUPPORTED)

    const definition = ctx.tools.get(exec.name, agent)
    const lease = definition === undefined ? undefined : service.readToolLease(definition)
    const evaluation = service.evaluate(agent, exec.name, exec.arguments, charter, lease !== undefined, definition)
    if (!evaluation.available) return deny('AUTONOMY_UNAVAILABLE', UNAVAILABLE)
    const { classification, effectiveLevel: level } = evaluation
    if (classification.kind === 'scope-violation') return deny('AUTONOMY_SCOPE_VIOLATION', classification.reason)
    const where = `'${exec.name}' (${classification.actionClass}) at autonomy level ${level}`
    if (level === 0) return deny('AUTONOMY_L0', `Not allowed: ${where}.`)
    if (level === 1 || lease === undefined) {
      const inbox = service.inbox()
      if (inbox === undefined) {
        return lease === undefined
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
    if (level === 4) return next()
    if (level === 3) {
      if (service.inbox() === undefined) return deny('AUTONOMY_NO_INBOX', `Not executed: ${where} must be reported to a human, and no inbox is available.`)
      approvals.set(exec, { revision: charter.revision, evaluation, lease, report: true, consumed: false })
      return next()
    }

    const approval = ctx.get('approval')
    const reason = `Autonomy requires approval for ${where}.`
    if (approval === undefined) return { kind: 'deny', reason }
    const outcome = await approval.request({
      agent,
      toolName: exec.name,
      callId: exec.callId,
      reason,
      displayReason: { en: `A resident needs approval for ${where}.` },
      signal: exec.signal,
    })
    if (outcome === 'allowed-once') {
      approvals.set(exec, { revision: charter.revision, evaluation, lease, report: false, consumed: false })
      return next()
    }
    if (outcome === 'cancelled' && exec.signal.aborted) return { kind: 'cancel' }
    const refusal = {
      rejected: `the user rejected tool "${exec.name}"`,
      cancelled: `approval for tool "${exec.name}" was cancelled`,
      unavailable: `tool "${exec.name}" requires approval, but no approval channel is available`,
    }
    return { kind: 'deny', reason: refusal[outcome] }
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

    const lease = service.readToolLease(definition)
    if (lease === undefined) return UNSUPPORTED
    const evaluation = service.evaluate(agent, exec.name, exec.arguments, charter, true)
    if (!evaluation.available) return UNAVAILABLE
    const receipt = approvals.get(exec)
    if (receipt === undefined) return evaluation.effectiveLevel === 4 ? undefined : APPROVAL_REQUIRED
    if (receipt.consumed
      || receipt.lease !== lease
      || receipt.revision !== charter.revision
      || receipt.evaluation.residentId !== evaluation.residentId
      || receipt.evaluation.authority !== evaluation.authority
      || receipt.evaluation.effectiveLevel !== evaluation.effectiveLevel) return APPROVAL_REQUIRED

    receipt.consumed = true
    return undefined
  })

  return () => {
    disposeGate()
    disposeReport()
    disposeResult()
    disposeGuard()
  }
}
