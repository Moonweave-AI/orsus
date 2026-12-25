/**
 * Keeps open decisions addressed to the people who can currently decide them: the active owners of the deciding Space.
 * Earlier recipients keep the item.
 * @module @moonweaveai/orsus-experimental-human-inbox/decision-routing
 */

import type { Context } from '@moonweaveai/cordis'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import type { HumanInboxProvider } from './service.ts'
import { isGovernedApproval, type HumanInboxItem, type PrincipalId } from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Space that holds the organization pages; its owners and admins decide approvals. Provided by the organization profile. */
    organizationPagesSpace: string
  }
}

/** `space/changed` reasons after which the owners of a Space may differ. */
const OWNERSHIP_REASONS: ReadonlySet<string> = new Set(['member', 'member-role', 'local-organization-bound'])

/** Prefix of `basis.trigger` on an organization decision that the organization registry escalates. */
const ORG_DECISION_TRIGGER = 'org-decision:'

/**
 * Route open decisions to current Space owners. An Agent's request is decided in the Space that holds its persona page.
 * A human's organization escalation names no Space, so it is decided in the active Spaces of its first addressee, or of
 * its sender when that addressee has no active membership. Other human-authored items keep their recipients.
 * Approvals (`approval` items) may be decided only by approvers: the owners and admins of the organization Space, the owners of
 * the deciding Space, the humans the author's charter names, and the configured fallback approvers. The deciding Space of
 * a human's request, such as one their automation posts, is the Space the item names. A person whom the posting service
 * names as the one who approves an item is its approver too. The organization approvers also receive every approval.
 * Agents never decide.
 * @param ctx - context that provides `spaceRegistry`; the routing is removed with it.
 * @param inbox - provider whose open decisions are routed.
 * @param residents - resident registry that supplies persona pages and charter escalation.
 * @param fallbackApprovers - configured principals that may always decide approvals.
 */
export function registerDecisionRouting(
  ctx: Context, inbox: HumanInboxProvider, residents: Pick<ResidentService, 'get'>,
  fallbackApprovers: readonly PrincipalId[] = [],
): void {
  const owners = (spaceId: string): PrincipalId[] => ctx.spaceRegistry.listMembers(spaceId)
    .filter(member => member.status === 'active' && member.role === 'owner').map(member => member.principalId)
  const spacesOf = (principal: PrincipalId): string[] => ctx.spaceRegistry.listSpaces()
    .filter(space => space.lifecycle === 'active' && !space.archived
      && ctx.spaceRegistry.listMembers(space.id).some(member => member.status === 'active' && member.principalId === principal))
    .map(space => space.id)
  const deciders = (item: HumanInboxItem): PrincipalId[] => {
    const organization = isGovernedApproval(item) ? organizationApprovers(ctx) : []
    if (item.from.kind === 'agent') {
      const spaceId = residents.get(item.from.resident)?.charter.personaPage.spaceId
      return [...spaceId === undefined ? [] : owners(spaceId), ...organization]
    }
    const [addressee] = item.to
    if (item.kind !== 'proposal' || item.basis.trigger?.startsWith(ORG_DECISION_TRIGGER) !== true || addressee === undefined) {
      return organization
    }
    const addressed = spacesOf(addressee)
    return (addressed.length > 0 ? addressed : spacesOf(item.from.principal)).flatMap(owners)
  }
  const approvers = (item: HumanInboxItem): Set<PrincipalId> => {
    if (item.mirrored === true) return new Set<PrincipalId>(item.to)
    const set = new Set<PrincipalId>([...fallbackApprovers, ...organizationApprovers(ctx)])
    if (item.from.kind !== 'agent') {
      if (item.spaceId !== undefined) for (const owner of owners(item.spaceId)) set.add(owner)
      const named = inbox.approvalOwner(item)
      if (named !== undefined) set.add(named)
      return set
    }
    const resident = residents.get(item.from.resident)
    for (const member of resident?.charter.escalation ?? []) if (member.kind === 'human') set.add(member.principal)
    const spaceId = resident?.charter.personaPage.spaceId
    if (spaceId !== undefined) for (const owner of owners(spaceId)) set.add(owner)
    return set
  }
  ctx.effect(function* () {
    yield inbox.registerRecipientRouter(deciders)
    yield inbox.registerApproverPolicy((item, principal) => approvers(item).has(principal))
    yield ctx.on('space/changed', ({ reason }) => {
      if (!OWNERSHIP_REASONS.has(reason)) return
      void inbox.reroute().catch((error: unknown) => {
        ctx.logger.warn(`human-inbox: routing open decisions after an ownership change failed: ${String(error)}`)
      })
    })
  }, 'human-inbox.decision-routing')
}

/**
 * Read the principals that decide any approval of the organization: the active owners and admins of the organization Space.
 * @param ctx - context that may provide `spaceRegistry` and `organizationPagesSpace`.
 * @returns their principal ids; empty when the organization Space or the registry is absent.
 */
export function organizationApprovers(ctx: Context): PrincipalId[] {
  const spaceId = ctx.get('organizationPagesSpace')
  const registry = ctx.get('spaceRegistry')
  if (spaceId === undefined || registry === undefined) return []
  return registry.listMembers(spaceId)
    .filter(member => member.status === 'active' && (member.role === 'owner' || member.role === 'admin'))
    .map(member => member.principalId)
}

/**
 * Read the principal an ordinary Session belongs to, the person at this Host's computer: the signed-in account when it is
 * an owner, admin, or member of the organization Space, and without a sign-in that Space's single active owner.
 * @param ctx - context that may provide `spaceRegistry` and `organizationPagesSpace`.
 * @returns the principal, or undefined when the organization Space is absent, the signed-in account may not act in it,
 *   or, without a sign-in, it has no or several active owners.
 */
export function sessionOwner(ctx: Context): PrincipalId | undefined {
  const spaceId = ctx.get('organizationPagesSpace')
  const registry = ctx.get('spaceRegistry')
  if (spaceId === undefined || registry === undefined) return undefined
  const account = registry.getAccountScope()
  if (account.mode === 'account') {
    const signedIn = registry.listMembers(spaceId)
      .find(member => member.status === 'active' && member.principalId === account.principalId)
    return signedIn === undefined || signedIn.role === 'guest' ? undefined : signedIn.principalId
  }
  const owners = registry.listMembers(spaceId).filter(member => member.status === 'active' && member.role === 'owner')
  const [only, ...rest] = owners
  return only !== undefined && rest.length === 0 ? only.principalId : undefined
}
