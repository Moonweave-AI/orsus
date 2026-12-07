/**
 * Pre-execute guard that refuses `never` catalog operations of an Agent's Cantilune tools.
 * @module dsh-cantilune-tools/never-guard
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import type { PreToolDecision, ToolExecution } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { auditedByWrapper, NeverOperationError, selectOperation, type CantiluneOperationAudit, type OperationAuditEntry } from './catalog.ts'

/**
 * Refuse a `never` catalog operation of this Agent's tools before the autonomy gate, and write
 * its audit row. The row records the refusal with the issuing tool call; a failed row write is reported and the
 * refusal stands. Other Agents' calls and operations that are not `never` pass to `next`.
 * @param agent - Agent that owns the registered tools.
 * @param names - tool names registered for that Agent.
 * @param audit - ledger that records the refusal; omitted, the refusal is not recorded.
 * @param exec - the call about to execute.
 * @param next - continues the pre-execute waterfall.
 * @returns a denial for a `never` operation, otherwise the decision of `next`.
 */
export async function refuseNever(agent: Agent, names: readonly string[], audit: CantiluneOperationAudit | undefined,
  exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> {
  if (exec.agent !== agent || !names.includes(exec.name) || !auditedByWrapper(exec.name)) return next()
  const args = typeof exec.arguments === 'object' && exec.arguments !== null && !Array.isArray(exec.arguments)
    ? exec.arguments as Readonly<Record<string, JsonValue>> : {}
  const operation = selectOperation(exec.name, args)
  if (operation?.kind !== 'never') return next()
  const error = new NeverOperationError(operation.operation)
  if (audit !== undefined) {
    const entry: OperationAuditEntry = { ...operation, tool: exec.name, args, outcome: 'refused', error,
      origin: { kind: 'session-tool-call', sessionId: String(agent.session.id), toolCallId: String(exec.callId) } }
    try {
      await audit.record(entry)
    } catch (auditError) {
      audit.failed(auditError, entry)
    }
  }
  return { kind: 'deny', reason: error.message, info: { name: error.name, code: 'NEVER_OPERATION', reason: error.message } }
}

