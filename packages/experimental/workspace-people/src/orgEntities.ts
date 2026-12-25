/**
 * Entity projections of organization circles and roles, shared by the team actions and the departure cascade.
 * @module @moonweaveai/orsus-experimental-workspace-people/orgEntities
 */

import { RoleId, type Circle, type CircleId, type MemberRef, type Role } from '@moonweaveai/orsus-experimental-org'
import { scopedTable } from '@moonweaveai/orsus-storage-domain'
import { EntityId, type EntityPatch, type WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ROLE_KIND, TEAM_KIND, bump, putPatch, revOf, type PeopleContext, type PeopleDomain, type PeopleEnv } from './support.ts'

/** Canonical storage key inside the Space-scoped `default_team` table. */
export const DEFAULT_TEAM_KEY = 'default'

/** Stored name assigned when provisioning a Space's initial team. */
export const DEFAULT_TEAM_NAME = '默认'

const DEFAULT_TEAM_NAMES = new Set([DEFAULT_TEAM_NAME, 'default'])

/**
 * Match the current and legacy provisioning names.
 * @param name - stored circle name.
 * @returns whether it matches a default provisioning name.
 */
export function isProvisioningTeamName(name: string): boolean {
  return DEFAULT_TEAM_NAMES.has(name.trim().toLowerCase())
}

/**
 * Whether `teamId` is recorded as the default team of `spaceId`.
 * @param domain - people storage domain.
 * @param spaceId - Space owning the team.
 * @param teamId - organization circle id.
 * @returns true when `teamId` is the Space's default team.
 */
export function isDefaultTeam(domain: PeopleDomain, spaceId: string, teamId: string): boolean {
  return scopedTable(domain.table('default_team'), spaceId).get(DEFAULT_TEAM_KEY)?.teamId === teamId
}

/**
 * The open holder of a role.
 * @param ctx - Host services.
 * @param roleId - role to read.
 * @returns the member, or undefined when the role is vacant or was never minted (a coordinator role).
 */
export function openHolder(ctx: PeopleContext, roleId: RoleId): MemberRef | undefined {
  if (ctx.org.role(roleId) === undefined) return undefined
  return ctx.org.assignments(roleId).find(row => row.until === undefined)?.member
}

/**
 * The person id of an organization member.
 * @param member - organization member reference.
 * @returns the principal id of a human or the resident id of an agent; undefined for no member.
 */
export const personId = (member: MemberRef | undefined): string | undefined =>
  member === undefined ? undefined : member.kind === 'human' ? member.principal : member.resident

/**
 * The circle revision, 1 for a legacy record.
 * @param circle - stored circle.
 * @returns the revision.
 */
export const revisionOf = ({ revision = 1 }: Circle): number => revision

/**
 * The `team` entity of a circle.
 * @param env - services and revision counters.
 * @param spaceId - Space owning the circle.
 * @param circle - stored circle.
 * @returns the entity with its stored name and, for a recorded default with a provisioning name, its display key.
 */
export function teamEntity({ ctx, domain }: PeopleEnv, spaceId: string, circle: Circle): WorkspaceEntity {
  const owner = personId(openHolder(ctx, circle.coordinatorRole))
  const isDefault = isDefaultTeam(domain, spaceId, circle.id)
  return {
    id: EntityId(circle.id),
    rev: (revisionOf(circle)) + revOf(domain, spaceId, TEAM_KIND, circle.id),
    name: circle.name,
    purpose: circle.purpose,
    domains: [...circle.domains],
    coordinatorRole: circle.coordinatorRole,
    isDefault,
    ...(isDefault && isProvisioningTeamName(circle.name) ? { nameKey: 'team.default' } : {}),
    ...circle.parent === undefined ? {} : { parent: circle.parent },
    ...owner === undefined ? {} : { owner },
  }
}

/**
 * The `role` entity of a stored role.
 * @param env - services and revision counters.
 * @param spaceId - Space owning the role.
 * @param role - stored role.
 * @returns the entity.
 */
export function roleEntity({ ctx, domain }: PeopleEnv, spaceId: string, role: Role): WorkspaceEntity {
  const holder = personId(openHolder(ctx, role.id))
  return {
    id: EntityId(role.id),
    rev: revOf(domain, spaceId, ROLE_KIND, role.id) + 1,
    name: role.name,
    team: role.circleId,
    desc: role.purpose,
    accountabilities: [...role.accountabilities],
    ...holder === undefined ? {} : { holder },
  }
}

/**
 * Patches for live roles whose team or holder changed.
 * @param env - services and revision counters.
 * @param spaceId - Space owning the roles.
 * @param ids - changed roles; each must still exist.
 * @returns a put patch per role.
 */
export async function rolePatches(env: PeopleEnv, spaceId: string, ids: readonly string[]): Promise<EntityPatch[]> {
  const patches: EntityPatch[] = []
  for (const id of ids) {
    await bump(env.domain, spaceId, ROLE_KIND, id)
    patches.push(putPatch(ROLE_KIND, roleEntity(env, spaceId, env.ctx.org.role(RoleId(id)) as Role)))
  }
  return patches
}

/**
 * Patch for a team whose owner changed.
 * @param env - services and revision counters.
 * @param spaceId - Space owning the team.
 * @param id - circle id.
 * @returns the put patch of the active circle.
 */
export async function teamPatch(env: PeopleEnv, spaceId: string, id: CircleId): Promise<EntityPatch> {
  await bump(env.domain, spaceId, TEAM_KIND, id)
  return putPatch(TEAM_KIND, teamEntity(env, spaceId, env.ctx.org.circle(id, false, spaceId) as Circle))
}
