/**
 * Keeps open decisions addressed to the people who can currently decide them: the active owners of the deciding Space.
 * Earlier recipients keep the item.
 * @module @moonweaveai/dsh-experimental-human-inbox/decision-routing
 */

import type { Context } from '@moonweaveai/cordis'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-space'
import type { HumanInboxProvider } from './service.ts'
import type { HumanInboxItem, PrincipalId } from './types.ts'

/** `space/changed` reasons after which the owners of a Space may differ. */
const OWNERSHIP_REASONS: ReadonlySet<string> = new Set(['member', 'member-role', 'local-organization-bound'])

/** Prefix of `basis.trigger` on an organization decision that the organization registry escalates. */
const ORG_DECISION_TRIGGER = 'org-decision:'

/**
 * Route open decisions to current Space owners. An Agent's request is decided in the Space that holds its persona page.
 * A human's organization escalation names no Space, so it is decided in the active Spaces of its first addressee, or of
 * its sender when that addressee has no active membership. Other human-authored items keep their recipients.
 * @param ctx - context that provides `spaceRegistry`; the routing is removed with it.
 * @param inbox - provider whose open decisions are routed.
 * @param residents - resident registry that supplies persona pages.
 */
export function registerDecisionRouting(
  ctx: Context, inbox: HumanInboxProvider, residents: Pick<ResidentService, 'get'>,
): void {
  const owners = (spaceId: string): PrincipalId[] => ctx.spaceRegistry.listMembers(spaceId)
    .filter(member => member.status === 'active' && member.role === 'owner').map(member => member.principalId)
  const spacesOf = (principal: PrincipalId): string[] => ctx.spaceRegistry.listSpaces()
    .filter(space => space.lifecycle === 'active' && !space.archived
      && ctx.spaceRegistry.listMembers(space.id).some(member => member.status === 'active' && member.principalId === principal))
    .map(space => space.id)
  const deciders = (item: HumanInboxItem): PrincipalId[] => {
    if (item.from.kind === 'agent') {
      const spaceId = residents.get(item.from.resident)?.charter.personaPage.spaceId
      return spaceId === undefined ? [] : owners(spaceId)
    }
    const [addressee] = item.to
    if (item.kind !== 'proposal' || item.basis.trigger?.startsWith(ORG_DECISION_TRIGGER) !== true || addressee === undefined) return []
    const addressed = spacesOf(addressee)
    return (addressed.length > 0 ? addressed : spacesOf(item.from.principal)).flatMap(owners)
  }
  ctx.effect(function* () {
    yield inbox.registerRecipientRouter(deciders)
    yield ctx.on('space/changed', ({ reason }) => {
      if (!OWNERSHIP_REASONS.has(reason)) return
      void inbox.reroute().catch((error: unknown) => {
        ctx.logger.warn(`human-inbox: routing open decisions after an ownership change failed: ${String(error)}`)
      })
    })
  }, 'human-inbox.decision-routing')
}
