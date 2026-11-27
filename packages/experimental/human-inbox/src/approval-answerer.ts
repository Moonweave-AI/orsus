/**
 * Terminal `approval/request` answerer that puts resident Agents' approval questions to humans through the inbox.
 * @module @moonweaveai/dsh-experimental-human-inbox/approval-answerer
 */

import type { Context } from '@moonweaveai/cordis'
import { residentBindingForSession, type ResidentBindingService, type ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { PrincipalId, ResidentId, ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import type { SessionId } from '@moonweaveai/dsh-session'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { InboxUrgencyRejected } from './errors.ts'
import type { HumanInboxProvider } from './service.ts'

/** Options of {@link registerApprovalAnswerer}. */
export interface ApprovalAnswererOptions {
  readonly clock: Clock
  /** Minutes after which an unanswered approval expires and is rejected. */
  readonly approvalTtlMinutes: number
  /** Recipients used when a resident's charter escalation names no human. */
  readonly fallbackApprovers: readonly PrincipalId[]
}

/**
 * Answer `approval/request` for resident Agents and their descendant Sessions by posting an `approval` item to the humans in the resident's
 * charter escalation (or the configured fallback) and waiting for a human decision, expiry, or cancellation.
 * Recipient routing also adds the persona Space's current owners, who hold the authority to decide.
 * This answerer runs before ordinary approval listeners. It delegates unbound Agents with `next()`.
 * A missing or archived resident, missing human recipient, or storage failure returns `unavailable`.
 * A human approval grants access only if the same Session still resolves to the same current, non-archived resident.
 * An urgency-pressured request returns `rejected`. A resident request already cancelled at admission creates no item.
 * @param ctx - context owning the listener; it is removed with the context.
 * @param inbox - inbox the items are posted to.
 * @param residents - resident registry that supplies charter escalation.
 * @param bindings - exact durable Session ownership.
 * @param options - clock, expiry, and fallback recipients.
 * @returns disposer of the listener.
 */
export function registerApprovalAnswerer(
  ctx: Context,
  inbox: HumanInboxProvider,
  residents: Pick<ResidentService, 'get'>,
  bindings: ResidentBindingService,
  options: ApprovalAnswererOptions,
): () => void {
  const getSession = (id: SessionId) => ctx.get('sessions')?.get(id)
  return ctx.on('approval/request', async (req, next) => {
    const session = req.agent.session
    const owningSession = (): ResidentId | undefined => residentBindingForSession(bindings, session, getSession)?.residentId
    let resident: ResidentId | undefined
    try {
      resident = owningSession()
    } catch (error) {
      ctx.logger.warn(`human-inbox: resident lookup for Session '${session.id}' failed: ${String(error)}`)
      return next()
    }
    if (resident === undefined) return next()
    if (req.signal?.aborted) return 'cancelled'
    const currentOwner = (): ResidentView | undefined => {
      const owner = residents.get(resident)
      return owner?.state === 'archived' ? undefined : owner
    }
    const owner = currentOwner()
    if (owner === undefined) return 'unavailable'
    const humans = owner.charter.escalation.flatMap(member => member.kind === 'human' ? [member.principal] : [])
    const to = humans.length > 0 ? humans : [...options.fallbackApprovers]
    if (to.length === 0) {
      ctx.logger.warn(`human-inbox: resident '${resident}' has no human to approve '${req.toolName}'; answering unavailable.`)
      return 'unavailable'
    }
    const reason = req.reason ?? `Tool '${req.toolName}' needs approval.`
    try {
      const item = await inbox.postToolApproval({
        kind: 'approval',
        to,
        from: { kind: 'agent', resident },
        title: `Approve ${req.toolName}`,
        body: reason,
        basis: req.callId === undefined ? {} : { trigger: `tool call ${req.callId}` },
        section: 'approvals',
        expiresAt: options.clock.now().getTime() + options.approvalTtlMinutes * 60_000,
      }, { sessionId: session.id, toolName: req.toolName, callId: req.callId })
      const outcome = await inbox.awaitOutcome(item.id, req.signal)
      if (outcome === 'allowed-once' && (owningSession() !== resident || currentOwner() === undefined)) {
        return 'unavailable'
      }
      return outcome
    } catch (error) {
      ctx.logger.warn(`human-inbox: approval for '${req.toolName}' by '${resident}' failed: ${String(error)}`)
      return error instanceof InboxUrgencyRejected ? 'rejected' : 'unavailable'
    }
  }, { prepend: true })
}
