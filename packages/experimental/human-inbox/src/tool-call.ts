/**
 * The tool call an approval item stands for, read from the approval request.
 * @module @moonweaveai/orsus-experimental-human-inbox/tool-call
 */
import type { SessionId } from '@moonweaveai/orsus-session'
import type { ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import type { HumanInboxProvider } from './service.ts'

/**
 * Describe the call a person decides about.
 * @param req - the approval request.
 * @param sessionId - Session whose Agent asked.
 * @param fresh - whether the call needs a decision of its own instead of a standing allowance.
 * @returns the call for {@link HumanInboxProvider.postToolApproval}.
 */
export function toolCallOf(
  req: ApprovalRequestEvent, sessionId: SessionId, fresh: boolean,
): Parameters<HumanInboxProvider['postToolApproval']>[1] {
  return {
    sessionId,
    toolName: req.toolName,
    callId: req.callId,
    ...(fresh ? { freshApproval: true } : {}),
    ...(req.jobScoped === true ? { jobScoped: true } : {}),
    ...(req.similar === undefined ? {} : { similar: req.similar }),
    ...(req.computerAct === undefined ? {} : { computerAct: req.computerAct }),
    ...(req.riskTier === undefined ? {} : { riskTier: req.riskTier }),
  }
}
