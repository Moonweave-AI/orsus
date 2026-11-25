/** Trusted association between a Host organization and one explicitly selected Space. */
import type { Context } from '@moonweaveai/cordis'
import type { Circle, OrgService } from '@moonweaveai/dsh-experimental-org'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import z from '@moonweaveai/schemastery'

/** Space selected by the Host operator for these organization pages. */
export interface OrganizationAccessConfig {
  /** Exact Space id. A local profile may supply the binding when this is absent. */
  readonly spaceId?: string | null
}

/** Validate the optional deployment scope without deriving it from stored assignments. */
export const organizationAccessConfig = z.object({
  spaceId: z.string().pattern(/^\S+$/),
})

/**
 * Check that the verified identity is a current human member of its Space.
 * @param registry - Space registry owning current human memberships.
 * @param member - verified Connection peer identity.
 * @returns whether the verified identity is still an active human member.
 */
export function isActiveHumanSpaceMember(
  registry: Context['spaceRegistry'], member: VerifiedSpaceMember,
): boolean {
  const principal = registry.getPrincipal(member.principalId)
  return (principal?.kind === 'local-user' || principal?.kind === 'account')
    && registry.listMembers(member.spaceId).some(row => row.principalId === member.principalId && row.status === 'active')
}

/**
 * Check the configured organization Space and the local profile binding.
 * @param ctx - Host context where a profile may publish a local binding.
 * @param config - optional explicit organization Space.
 * @param member - authenticated active human Space member.
 * @returns whether the member matches each configured binding. An enabled local binding must resolve.
 */
export function matchesOrganizationSpace(ctx: Context, config: OrganizationAccessConfig, member: VerifiedSpaceMember): boolean {
  const binding = ctx.get('localOrganizationSpace')
  if (binding === undefined) return config.spaceId === member.spaceId
  return (config.spaceId == null || config.spaceId === member.spaceId) && binding.readOwner()?.spaceId === member.spaceId
}

/**
 * Check current circle visibility for a human member of the explicitly bound Space.
 * @param org - organization registry.
 * @param member - authenticated current human member of the bound Space.
 * @param circle - circle to check.
 * @returns whether the configured owner or a current human assignee may read the circle.
 */
export function canReadCircle(org: OrgService, member: VerifiedSpaceMember, circle: Circle): boolean {
  return org.isOwner(member.principalId) || org.roles(circle.id).some(role => org.assignments(role.id).some(
    ({ member: assignee, until }) => until === undefined && assignee.kind === 'human' && assignee.principal === member.principalId,
  ))
}
