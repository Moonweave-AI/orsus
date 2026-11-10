/**
 * Resident tool policy, executor checks, and L3 reports.
 * @module @moonweaveai/dsh-experimental-autonomy/enforcement
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { ResidentSessionUnbound } from '@moonweaveai/dsh-experimental-resident'
import type { Charter } from '@moonweaveai/dsh-experimental-resident/types'
import { assertNever } from '@moonweaveai/dsh-util-values'
import {
  RUN_CODE_NAME, type PreToolDecision, type ToolExecution,
} from '@moonweaveai/dsh-tools'
import { AUTONOMY_DENIAL_NAME, type AutonomyDenialCode } from './errors.ts'
import type { AutonomyActionRecord, AutonomyEvaluation, AutonomyService } from './types.ts'

/** Build a denial whose reason reaches the model and whose code reaches handlers. */
function deny(code: AutonomyDenialCode, reason: string): PreToolDecision {
  return { kind: 'deny', reason, info: { name: AUTONOMY_DENIAL_NAME, code, reason } }
}

/**
 * Describe the attempted action for the inbox.
 * @param exec - the pending call.
 * @param agent - the calling Agent.
 * @param evaluation - its evaluation.
 * @returns the record handed to the inbox port.
 */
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
 * Register the autonomy policy, executor guard, and L3 reporter.
 * @param ctx - host context with `tools` and `residentCharters`.
 * @param service - the autonomy service.
 * @returns a disposer that removes the registrations.
 */
export function registerAutonomyEnforcement(ctx: Context, service: AutonomyService): () => void {
  const checkedResidents = new WeakSet<ToolExecution>()
  const approvals = new WeakMap<ToolExecution, { revision: number; evaluation: AutonomyEvaluation }>()
  const reports = new WeakMap<ToolExecution, AutonomyActionRecord>()
  const dispatched = new WeakSet<ToolExecution>()

  /** The charter of the calling resident, or undefined for any other Agent. */
  const charterOf = (agent: Agent): Charter | undefined => {
    try {
      return ctx.residentCharters.charterForSession(agent.id)
    } catch (error) {
      // ResidentSessionUnbound: the Session is not a live resident, so the matrix does not apply.
      if (error instanceof ResidentSessionUnbound) return undefined
      throw error
    }
  }

  const disposeGate = ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    // The run_code transport only carries calls that pass through this gate individually.
    if (exec.parent === undefined && exec.name === RUN_CODE_NAME) return next()
    const agent = exec.agent
    if (agent === undefined) return next()
    const charter = charterOf(agent)
    if (charter === undefined) return next()
    checkedResidents.add(exec)
    const evaluation = service.evaluate(agent, exec.name, exec.arguments, charter)
    const { classification, effectiveLevel: level } = evaluation
    if (classification.kind === 'scope-violation') return deny('AUTONOMY_SCOPE_VIOLATION', classification.reason)
    const where = `'${exec.name}' (${classification.actionClass}) at autonomy level ${level}`
    switch (level) {
      case 0:
        return deny('AUTONOMY_L0', `Not allowed: ${where}. This resident may only observe this kind of action.`)
      case 1: {
        const inbox = service.inbox()
        if (inbox === undefined) return deny('AUTONOMY_NO_INBOX', `Not executed: ${where} needs a human, and no inbox is available.`)
        try {
          const draft = await inbox.postDraft(recordOf(exec, agent, evaluation))
          return deny('AUTONOMY_DRAFTED', `Not executed: ${where}. It was saved as inbox draft ${draft} for a human to decide.`)
        } catch (error) {
          ctx.logger.warn(`autonomy: inbox draft for '${exec.name}' failed: ${String(error)}`)
          return deny('AUTONOMY_DRAFT_FAILED', `Not executed: ${where}. The inbox draft could not be stored.`)
        }
      }
      case 2:
      case 3: {
        if (level === 3 && service.inbox() !== undefined) return next()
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
          approvals.set(exec, { revision: charter.revision, evaluation })
          return next()
        }
        if (outcome === 'cancelled' && exec.signal.aborted) return { kind: 'cancel' }
        const refusal = {
          rejected: `the user rejected tool "${exec.name}"`,
          cancelled: `approval for tool "${exec.name}" was cancelled`,
          unavailable: `tool "${exec.name}" requires approval, but no approval channel is available`,
        }
        return { kind: 'deny', reason: refusal[outcome] }
      }
      case 4:
        return next()
      /* v8 ignore next 2 -- AutonomyLevel is a closed union; the arm only fails the build when a level is added. */
      default:
        return assertNever(level, 'autonomy level')
    }
  }, { prepend: true })

  const disposeGuard = ctx.tools.guard((exec) => {
    if (exec.parent === undefined && exec.name === RUN_CODE_NAME) return undefined
    const agent = exec.agent
    if (agent === undefined) return undefined
    const charter = charterOf(agent)
    if (charter === undefined) {
      return checkedResidents.has(exec) ? `The resident binding for '${exec.name}' was removed before dispatch.` : undefined
    }
    const evaluation = service.evaluate(agent, exec.name, exec.arguments, charter)
    const { classification, effectiveLevel: level } = evaluation
    if (classification.kind === 'scope-violation') return classification.reason
    if (level < 2) return `Not allowed: '${exec.name}' (${classification.actionClass}) at autonomy level ${level}.`
    if (level === 3 && service.inbox() !== undefined) {
      reports.set(exec, recordOf(exec, agent, evaluation))
      return undefined
    }
    if (level === 4) return undefined

    const receipt = approvals.get(exec)
    if (receipt?.revision === charter.revision
      && receipt.evaluation.residentId === evaluation.residentId
      && receipt.evaluation.dutyId === evaluation.dutyId
      && receipt.evaluation.classification.actionClass === classification.actionClass
      && receipt.evaluation.effectiveLevel === level) return undefined
    return `Autonomy requires approval for '${exec.name}' (${classification.actionClass}) at autonomy level ${level}.`
  })

  const disposeDispatch = ctx.on('tools/execute', (exec, next) => {
    dispatched.add(exec)
    return next()
  })

  const disposeReport = ctx.on('tools/result', (exec, result) => {
    const record = reports.get(exec)
    if (record === undefined || !dispatched.has(exec)) return undefined
    reports.delete(exec)
    const inbox = service.inbox()
    if (inbox === undefined) return undefined
    inbox.postReport({ ...record, isError: result.isError }).catch((error: unknown) => {
      ctx.logger.warn(`autonomy: report for '${record.toolName}' failed after the call ran: ${String(error)}`)
    })
    return undefined
  })

  return () => {
    disposeGate()
    disposeGuard()
    disposeDispatch()
    disposeReport()
  }
}
