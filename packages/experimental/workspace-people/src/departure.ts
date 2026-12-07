/**
 * What a person who leaves (a retired agent or a removed member) still holds in the services this package reads, and
 * the hand-over of it. Work that other areas own, such as tasks and projects, is not read here.
 * @module @moonweaveai/cantilune-experimental-workspace-people/departure
 */

import type {} from '@moonweaveai/cantilune-experimental-automations'
import type { ObjectiveId } from '@moonweaveai/cantilune-experimental-objectives'
import { type Circle, type MemberRef, type Role } from '@moonweaveai/cantilune-experimental-org'
import { EntityId, type Binding, type EntityPatch, type I18nText } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { openHolder, personId, rolePatches, teamPatch } from './orgEntities.ts'
import type { PeopleContext, PeopleEnv } from './support.ts'

/** The records of other services that name the departing person. */
export interface Holdings {
  readonly member: MemberRef
  /** Roles the person fills; the organization registry ends each assignment. */
  readonly roles: readonly Role[]
  /** Teams the person owns, that is, whose coordinator role the person fills. */
  readonly teams: readonly Circle[]
  /** Ids of the objectives the person owns. */
  readonly objectives: readonly ObjectiveId[]
  /** Ids of the allowances that still cover the agent's calls. */
  readonly allowances: readonly string[]
  /** Ids of the enabled automation rules the agent authorizes. */
  readonly automations: readonly string[]
}

const sameMember = (a: MemberRef | undefined, b: MemberRef): boolean => personId(a) === personId(b)

/**
 * Read what a person holds within one Space.
 * @param ctx - Host services; the objectives, automations, and allowance services are optional.
 * @param member - the departing person.
 * @param spaceId - Space bounding the holdings lookup.
 * @returns the holdings strictly within `spaceId`.
 */
export function holdingsOf(ctx: PeopleContext, member: MemberRef, spaceId: string): Holdings {
  const circles = ctx.org.circles(false, spaceId).filter(circle => circle.spaceId === spaceId)
  const held = circles.flatMap(circle => ctx.org.roles(circle.id)).filter(role => sameMember(openHolder(ctx, role.id), member))
  const teams = circles.filter(circle => held.some(role => role.id === circle.coordinatorRole))
  const roles = held.filter(role => !teams.some(circle => circle.coordinatorRole === role.id))
  const objectives = (ctx.get('objectives')?.objectives() ?? [])
    .filter(objective => objective.archived !== true && objective.spaceId === spaceId && objective.owner !== null
      && sameMember(objective.owner.kind === 'circle' ? undefined : objective.owner, member))
    .map(objective => objective.id)
  const store = ctx.get('autonomyAllowances')
  const residentInSpace = member.kind === 'agent'
    && ctx.residents.get(member.resident)?.charter.personaPage.spaceId === spaceId
  const allowances = residentInSpace && store !== undefined
    ? store.list().filter(record => record.residentId === member.resident && store.statusOf(record) === 'active').map(record => record.id)
    : []
  const automations = member.kind === 'agent'
    ? (ctx.get('automations')?.list(spaceId) ?? []).filter(rule => rule.enabled && rule.authorizer === personId(member)).map(rule => rule.id)
    : []
  return { member, roles, teams, objectives, allowances, automations }
}

/**
 * What a departure disturbs, as the bindings that stop the action until the caller forces it.
 * @param held - the holdings.
 * @param recipient - who takes the objectives, when the caller named one.
 * @returns one binding per held record; objectives are listed only when no recipient takes them.
 */
export function bindingsOf(held: Holdings, recipient: MemberRef | undefined): Binding[] {
  const of = (kind: string, why: string, ids: readonly string[]): Binding[] => ids.map(id => ({ kind, id: EntityId(id), why }))
  return [
    ...held.roles.map(role => ({ kind: 'role', id: EntityId(role.id), label: role.name, why: 'role' })),
    ...held.teams.map(circle => ({ kind: 'team', id: EntityId(circle.id), label: circle.name, why: 'team' })),
    ...of('objective', 'objective', recipient === undefined ? held.objectives : []),
    ...of('allowance', 'allowance', held.allowances),
    ...of('automation', 'automation', held.automations),
  ]
}

/**
 * The approval consequence line.
 * @param held - the holdings.
 * @returns the line, with the number of each kind of record.
 */
export function consequenceOf(held: Holdings): I18nText {
  return {
    key: 'people.depart-consequence',
    params: {
      roles: held.roles.length, teams: held.teams.length, objectives: held.objectives.length,
      allowances: held.allowances.length, automations: held.automations.length,
    },
  }
}

/**
 * Hand over what the person holds: end each role assignment and give the objectives to `recipient`. Allowances and
 * automations of a retired agent are ended by the archive, not here.
 * @param env - services and revision counters.
 * @param spaceId - Space owning the departing person's holdings.
 * @param held - the holdings read at plan time.
 * @param recipient - the member who takes the objectives; absent leaves them with the owner.
 * @returns patches of the roles and teams whose holder changed.
 * @throws WorkspaceActionInvalid for a refusal of the organization registry or the objectives service.
 */
export async function handOver(env: PeopleEnv, spaceId: string, held: Holdings, recipient: MemberRef | undefined): Promise<EntityPatch[]> {
  const { ctx } = env
  const objectives = ctx.get('objectives')
  if (recipient !== undefined && objectives !== undefined) {
    for (const id of held.objectives) await objectives.updateObjective(id, { owner: recipient })
  }
  for (const role of held.roles) await ctx.org.endAssignment(role.id)
  for (const circle of held.teams) await ctx.org.endAssignment(circle.coordinatorRole)
  const roles = await rolePatches(env, spaceId, held.roles.map(role => role.id))
  const owned = await Promise.all(held.teams.map(circle => teamPatch(env, spaceId, circle.id)))
  return [...roles, ...owned]
}

/**
 * Transfer a specific subset of roles, team coordinator roles, and objectives to `recipient`.
 * @param env - services and revision counters.
 * @param spaceId - Space owning the transferred holdings.
 * @param items - exact roles, teams, and objectives to transfer.
 * @param recipient - member receiving the transferred work.
 * @returns patches of the roles and teams whose holder changed.
 */
export async function transferHoldings(
  env: PeopleEnv,
  spaceId: string,
  items: Pick<Holdings, 'roles' | 'teams' | 'objectives'>,
  recipient: MemberRef,
): Promise<EntityPatch[]> {
  const { ctx } = env
  const objectives = ctx.get('objectives')
  if (objectives !== undefined) {
    for (const id of items.objectives) await objectives.updateObjective(id, { owner: recipient })
  }
  for (const role of items.roles) {
    const current = ctx.org.assignments(role.id).find(row => row.until === undefined)
    if (current !== undefined) await ctx.org.handoffAssignment(current, recipient)
    else await ctx.org.assign(role.id, recipient)
  }
  for (const circle of items.teams) {
    const current = ctx.org.assignments(circle.coordinatorRole).find(row => row.until === undefined)
    if (current !== undefined) await ctx.org.handoffAssignment(current, recipient)
    else await ctx.org.assign(circle.coordinatorRole, recipient)
  }
  const roles = await rolePatches(env, spaceId, items.roles.map(role => role.id))
  const owned = await Promise.all(items.teams.map(circle => teamPatch(env, spaceId, circle.id)))
  return [...roles, ...owned]
}
