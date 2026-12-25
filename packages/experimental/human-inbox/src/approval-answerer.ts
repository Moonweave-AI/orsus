/**
 * Terminal `approval/request` answerer that puts resident Agents' approval questions to humans through the inbox.
 * @module @moonweaveai/orsus-experimental-human-inbox/approval-answerer
 */

import type { Context } from '@moonweaveai/cordis'
import { residentBindingForSession, type ResidentBindingService, type ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { PrincipalId, ResidentId, ResidentView } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-space'
import type { ApprovalDecisionScope, ApprovalOutcome, ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { organizationApprovers, sessionOwner } from './decision-routing.ts'
import { InboxUrgencyRejected } from './errors.ts'
import type { HumanInboxProvider } from './service.ts'
import type { InboxDecisionScope } from './types.ts'

/** Process-shared marker set by `@moonweaveai/orsus-acp` when an ACP client answers an approval request. */
const ACP_APPROVAL_ORIGIN = Symbol.for('@moonweaveai/orsus-acp/approval-origin')

function toApprovalDecisionScope(scope: InboxDecisionScope | undefined): ApprovalDecisionScope | undefined {
  // ApprovalDecisionScope omits `'hour'`; omit it rather than widening an expiring 1-hour inbox grant to `'session'`.
  if (scope === undefined || scope === 'hour') return undefined
  return scope
}

function isAcpApprovalOrigin(req: ApprovalRequestEvent): boolean {
  return Reflect.get(req, ACP_APPROVAL_ORIGIN) === 'acp'
}

/** Options of {@link registerApprovalAnswerer}. */
export interface ApprovalAnswererOptions {
  readonly clock: Clock
  /** Minutes after which an unanswered approval expires and is rejected. */
  readonly approvalTtlMinutes: number
  /** Recipients used when a resident's charter escalation names no human. */
  readonly fallbackApprovers: readonly PrincipalId[]
}

/** Resolve active owner/admin members of the persona Space and the organization Space as fallback approvers. */
function spaceApprovers(ctx: Context, spaceId: string): PrincipalId[] {
  const registry = ctx.get('spaceRegistry')
  const active = registry === undefined
    ? []
    : registry.listMembers(spaceId).filter(member => member.status === 'active')
  const spaceOwners = active.filter(member => member.role === 'owner').map(member => member.principalId)
  const spaceAdmins = active.filter(member => member.role === 'admin').map(member => member.principalId)
  return [...new Set([...spaceOwners, ...spaceAdmins, ...organizationApprovers(ctx)])]
}

/** Resolve a resident's owning Space id, normalizing the legacy `$local` sentinel to the first active Space when available. */
function resolveResidentSpaceId(ctx: Context, rawSpaceId: string | undefined): string | undefined {
  const trimmed = rawSpaceId?.trim()
  if (trimmed !== undefined && trimmed !== '' && trimmed !== '$local') return trimmed
  const spaces = ctx.get('spaceRegistry')?.listSpaces()
  if (spaces === undefined || spaces.length === 0) return undefined
  const active = spaces.find(space => !space.deleted && space.lifecycle === 'active' && !space.archived)
    ?? spaces.find(space => !space.deleted)
    ?? spaces[0]
  return active?.id
}

/**
 * Answer `approval/request` for resident Agents and their descendant Sessions by posting an `approval` item to the humans in the resident's
 * charter escalation (or the configured fallback, or active owners/admins of the persona Space and organization Space) AND racing the
 * inline Conversation UI (`next()`) against the inbox decision, expiry, or cancellation. Whichever surface resolves first settles the other
 * cleanly.
 * Recipient routing also adds the persona Space's current owners, who hold the authority to decide.
 * This answerer runs before ordinary approval listeners. It delegates unbound Agents and replayed requests with `next()`.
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
    if (req.replayed === true) return next()
    const session = (req.sourceSessionId === undefined ? undefined : getSession(req.sourceSessionId)) ?? req.agent.session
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
    const configured = humans.length > 0 ? humans : [...options.fallbackApprovers]
    const to = configured.length > 0 ? configured : spaceApprovers(ctx, owner.charter.personaPage.spaceId)
    if (to.length === 0) {
      ctx.logger.warn(`human-inbox: resident '${resident}' has no human to approve '${req.toolName}'; answering unavailable.`)
      return 'unavailable'
    }
    const reason = req.reason ?? `Tool '${req.toolName}' needs approval.`
    const spaceId = resolveResidentSpaceId(ctx, owner.charter.personaPage.spaceId)
    try {
      const item = await inbox.postToolApproval({
        kind: 'approval',
        to,
        from: { kind: 'agent', resident },
        title: `Approve ${req.toolName}`,
        body: reason,
        basis: req.callId === undefined ? {} : { trigger: `tool call ${req.callId}` },
        section: 'approvals',
        ...spaceId === undefined ? {} : { spaceId },
        ...(req.computerAct === undefined ? {} : { computerAct: req.computerAct }),
        expiresAt: options.clock.now().getTime() + options.approvalTtlMinutes * 60_000,
      }, {
        sessionId: session.id,
        toolName: req.toolName,
        callId: req.callId,
        ...(req.freshApproval === true ? { freshApproval: true } : {}),
        ...(req.computerAct === undefined ? {} : { computerAct: req.computerAct }),
        ...(req.riskTier === undefined ? {} : { riskTier: req.riskTier }),
      })

      if (req.signal?.aborted) {
        return await inbox.awaitOutcome(item.id, req.signal)
      }

      /** Report the person who decided the item as the one who decided this request. */
      const noteInboxDecision = (): void => {
        const decided = inbox.get(item.id)?.decision
        if (decided === undefined || decided.by.kind !== 'human') return
        const approvalScope = toApprovalDecisionScope(decided.scope)
        ctx.get('approval')?.noteDecision(req, {
          by: decided.by.principal,
          source: decided.storedAllowance === true ? 'allowance' : 'inbox',
          ...(approvalScope === undefined ? {} : { scope: approvalScope }),
        })
      }

      const inboxPromise = inbox.awaitOutcome(item.id, req.signal).then(
        outcome => ({ winner: 'inbox' as const, outcome }),
      )
      let rawUi: Promise<ApprovalOutcome>
      try {
        rawUi = Promise.resolve(next())
      } catch (error) {
        rawUi = Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
      const uiPromise = rawUi.then(
        outcome => ({ winner: 'ui' as const, outcome }),
        (error: unknown) => ({ winner: 'ui-error' as const, error }),
      )

      const first = await Promise.race([uiPromise, inboxPromise])
      if (first.winner === 'inbox') {
        void uiPromise.catch(() => undefined)
        noteInboxDecision()
        if (first.outcome === 'allowed-once' && (owningSession() !== resident || currentOwner() === undefined)) {
          return 'unavailable'
        }
        return first.outcome
      }

      if (first.winner === 'ui-error') {
        ctx.logger.warn(`human-inbox: inline approval UI for '${req.toolName}' failed: ${String(first.error)}`)
        const fallback = await inboxPromise
        if (fallback.outcome === 'allowed-once' && (owningSession() !== resident || currentOwner() === undefined)) {
          return 'unavailable'
        }
        return fallback.outcome
      }

      if (first.outcome === 'unavailable') {
        // No inline Conversation UI answered: stay parked on the Inbox decision (or abort cleanup).
        const fallback = await inboxPromise
        noteInboxDecision()
        if (fallback.outcome === 'allowed-once' && (owningSession() !== resident || currentOwner() === undefined)) {
          return 'unavailable'
        }
        return fallback.outcome
      }

      if (first.outcome === 'allowed-once' && (owningSession() !== resident || currentOwner() === undefined)) {
        await inbox.settleToolApproval(item.id, 'cancelled', undefined, 'resident no longer active')
        return 'unavailable'
      }

      if (isAcpApprovalOrigin(req)) {
        await inbox.settleToolApproval(item.id, first.outcome, undefined, `the ACP client answered ${first.outcome}`)
        if (first.outcome === 'allowed-once' || first.outcome === 'rejected') {
          ctx.get('approval')?.noteDecision(req, { source: 'policy' })
        }
        return first.outcome
      }

      // The Host names the person whose connection answered; without that, the Session belongs to the person at this computer.
      const inlineOwner = ctx.get('approval')?.originOf(req)?.by ?? sessionOwner(ctx)
      const settleBy = inlineOwner ?? to[0]
      await inbox.settleToolApproval(item.id, first.outcome, settleBy)
      if (first.outcome === 'allowed-once' || first.outcome === 'rejected') {
        ctx.get('approval')?.noteDecision(req, {
          ...(inlineOwner === undefined ? {} : { by: inlineOwner }),
          source: 'inline',
        })
      }
      return first.outcome
    } catch (error) {
      ctx.logger.warn(`human-inbox: approval for '${req.toolName}' by '${resident}' failed: ${String(error)}`)
      return error instanceof InboxUrgencyRejected ? 'rejected' : 'unavailable'
    }
  }, { prepend: true })
}
