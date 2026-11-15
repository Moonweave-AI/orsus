/** Trusted association between a Host organization and one explicitly selected Space. */
import type { Context } from '@moonweaveai/cordis'
import type { Circle, OrgService } from '@moonweaveai/dsh-experimental-org'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import z from '@moonweaveai/schemastery'

/** Space selected by the Host operator for these organization pages. */
export interface OrganizationAccessConfig {
  /** Exact Space id. An absent binding disables organization data access. */
  readonly spaceId?: string | null
}

/** Validate the optional deployment scope without deriving it from stored assignments. */
export const organizationAccessConfig = z.object({
  spaceId: z.string().pattern(/^\S+$/),
})

/**
 * Check that the verified identity is a current human member of the bound Space.
 * @param registry - Space registry owning current human memberships.
 * @param config - Host deployment binding.
 * @param member - verified Connection peer identity.
 * @returns whether the requested Space may access the Host organization.
 */
export function isOrganizationMember(
  registry: Context['spaceRegistry'], config: OrganizationAccessConfig, member: VerifiedSpaceMember,
): boolean {
  if (config.spaceId !== member.spaceId) return false
  const principal = registry.getPrincipal(member.principalId)
  return (principal?.kind === 'local-user' || principal?.kind === 'account')
    && registry.listMembers(member.spaceId).some(row => row.principalId === member.principalId && row.status === 'active')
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
