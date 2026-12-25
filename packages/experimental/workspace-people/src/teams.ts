/**
 * The `team` and `role` kinds over the organization registry, with the team, role, and assignment actions.
 * @module @moonweaveai/orsus-experimental-workspace-people/teams
 */

import { CircleId, RoleId, type Circle, type MemberRef, type Role } from '@moonweaveai/orsus-experimental-org'
import { scopedTable, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import {
  EntityId, type ApplyOutcome, type EntityPatch, type EntitySummary, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { personEntity } from './people.ts'
import {
  DEFAULT_TEAM_KEY, DEFAULT_TEAM_NAME, isProvisioningTeamName, openHolder, personId, revisionOf, roleEntity, rolePatches, teamEntity,
} from './orgEntities.ts'
import {
  PERSON_KIND, ROLE_KIND, TEAM_KIND, bump, dropPatch, entityHref, humanTitle, invalid, memberRef, orderedPageOf,
  putPatch, putPatches, requireManager, resolveFromEntities, revOf, translate, type PeopleContext, type PeopleDomain, type PeopleEnv,
} from './support.ts'

/** Name and purpose of the role a team's owner holds, minted the first time a team gets an owner. */
const COORDINATOR_NAME = 'Coordinator'
const COORDINATOR_PURPOSE = 'Coordinates the team'

const IN_FLIGHT_DEFAULT_TEAMS = new WeakMap<PeopleDomain, Map<string, Promise<{ readonly circle: Circle; readonly created: boolean }>>>()

function inFlightMapOf(domain: PeopleDomain): Map<string, Promise<{ readonly circle: Circle; readonly created: boolean }>> {
  let map = IN_FLIGHT_DEFAULT_TEAMS.get(domain)
  if (map === undefined) {
    map = new Map()
    IN_FLIGHT_DEFAULT_TEAMS.set(domain, map)
  }
  return map
}

function existingDefaultOrFirstCircle(env: PeopleEnv, spaceId: string): Circle | undefined {
  const recordedId = scopedTable(env.domain.table('default_team'), spaceId).get(DEFAULT_TEAM_KEY)?.teamId
  if (recordedId !== undefined) {
    const recorded = env.ctx.org.circle(CircleId(recordedId), false, spaceId)
    if (inSpace(recorded, spaceId)) return recorded
  }
  const active = env.ctx.org.circles(false, spaceId).filter(circle => inSpace(circle, spaceId))
  return active.find(circle => isProvisioningTeamName(circle.name)) ?? active[0]
}

/**
 * Ensure `spaceId` has a real, renameable default team (`默认`), reusing the recorded or first active team when
 * present and creating one lazily when none exists. Concurrent calls for the same Space coalesce cleanly.
 * @param env - people services and storage domain.
 * @param spaceId - target Space id.
 * @param actorId - optional actor principal id recorded on org creation history.
 * @param options - optional announcement and teardown guard flags.
 * @returns the resolved or newly created default circle and whether it was newly created.
 */
export async function ensureDefaultTeam(
  env: PeopleEnv,
  spaceId: string,
  actorId?: string,
  options?: { readonly announce?: boolean; readonly isClosed?: () => boolean },
): Promise<{ readonly circle: Circle; readonly created: boolean }> {
  const inFlight = inFlightMapOf(env.domain)
  const pending = inFlight.get(spaceId)
  if (pending !== undefined) return await pending

  const work = (async (): Promise<{ readonly circle: Circle; readonly created: boolean }> => {
    const existing = existingDefaultOrFirstCircle(env, spaceId)
    if (existing !== undefined) {
      const recordedId = scopedTable(env.domain.table('default_team'), spaceId).get(DEFAULT_TEAM_KEY)?.teamId
      if (recordedId !== existing.id && options?.isClosed?.() !== true) {
        await env.domain.transaction((tx) => {
          scopedTxTable(tx.table('default_team'), spaceId).put(DEFAULT_TEAM_KEY, { spaceId, teamId: existing.id })
        })
      }
      return { circle: existing, created: false }
    }
    if (options?.isClosed?.() === true) {
      throw invalid('team.not-found', { id: DEFAULT_TEAM_NAME })
    }
    const circle = await translate(() => env.ctx.org.createCircle(
      { name: DEFAULT_TEAM_NAME, purpose: DEFAULT_TEAM_NAME, domains: [], spaceId },
      undefined,
      actorId === undefined ? undefined : { actorId },
    ))
    if (options?.isClosed?.() === true) return { circle, created: true }
    await env.domain.transaction((tx) => {
      scopedTxTable(tx.table('default_team'), spaceId).put(DEFAULT_TEAM_KEY, { spaceId, teamId: circle.id })
    })
    if (options?.announce === true && options.isClosed?.() !== true) {
      await bump(env.domain, spaceId, TEAM_KIND, circle.id)
      env.ctx.workspaceDomain.announce(spaceId, [putPatch(TEAM_KIND, teamEntity(env, spaceId, circle))])
    }
    return { circle, created: true }
  })()

  inFlight.set(spaceId, work)
  try {
    return await work
  } finally {
    if (inFlight.get(spaceId) === work) inFlight.delete(spaceId)
  }
}

function inSpace(circle: Circle | undefined, spaceId: string): circle is Circle {
  if (circle === undefined) return false
  return circle.spaceId === spaceId
}

function activeCircle(ctx: PeopleContext, id: string, spaceId: string): Circle {
  const circle = ctx.org.circle(CircleId(id), false, spaceId)
  if (!inSpace(circle, spaceId)) throw invalid('team.not-found', { id })
  return circle
}

function requireRole(ctx: PeopleContext, id: string, spaceId: string): Role {
  const role = ctx.org.role(RoleId(id))
  const circle = role === undefined ? undefined : ctx.org.circle(role.circleId, false, spaceId)
  if (role === undefined || !inSpace(circle, spaceId) || circle.coordinatorRole === role.id) throw invalid('role.not-found', { id })
  return role
}

function nameTaken(ctx: PeopleContext, candidate: string, spaceId: string, except?: string): boolean {
  const wanted = candidate.trim().toLowerCase()
  return ctx.org.circles(false, spaceId).some(
    circle => inSpace(circle, spaceId) && circle.id !== except && circle.name.trim().toLowerCase() === wanted,
  )
}

/** Make `holder` the one holder of the role: end the open assignment, hand it off, or open a new one. */
async function hold(ctx: PeopleContext, roleId: RoleId, holder: MemberRef | undefined): Promise<void> {
  const current = openHolder(ctx, roleId) === undefined ? undefined : ctx.org.assignments(roleId).find(row => row.until === undefined)
  if (holder === undefined) {
    if (current !== undefined) await ctx.org.endAssignment(roleId)
  } else if (current === undefined) {
    await ctx.org.assign(roleId, holder)
  } else {
    await ctx.org.handoffAssignment(current, holder)
  }
}

/** Mint the coordinator role of a team the first time the team gets an owner. */
async function ensureCoordinator(ctx: PeopleContext, circle: Circle): Promise<void> {
  if (ctx.org.role(circle.coordinatorRole) !== undefined) return
  await ctx.org.createRole({
    id: circle.coordinatorRole, circleId: circle.id, name: COORDINATOR_NAME, purpose: COORDINATOR_PURPOSE, accountabilities: [],
  })
}

/** Patches for people whose held role may have changed. */
async function personPatches(env: PeopleEnv, spaceId: string, ids: readonly (string | undefined)[]): Promise<EntityPatch[]> {
  const entities: (WorkspaceEntity | undefined)[] = []
  for (const id of new Set(ids)) {
    if (id === undefined) continue
    await bump(env.domain, spaceId, PERSON_KIND, id)
    entities.push(personEntity(env.ctx, env.domain, id, spaceId))
  }
  return putPatches(PERSON_KIND, entities)
}

async function teamOutcome(
  env: PeopleEnv, spaceId: string, id: string, extra: readonly EntityPatch[] = [],
): Promise<ApplyOutcome<JsonValue>> {
  await bump(env.domain, spaceId, TEAM_KIND, id)
  // Archived circles stay readable with `includeArchived`, so the circle exists after every team action.
  const circle = env.ctx.org.circle(CircleId(id), true, spaceId) as Circle
  const patch = circle.archivedAt !== undefined
    ? dropPatch(TEAM_KIND, id, revisionOf(circle) + revOf(env.domain, spaceId, TEAM_KIND, id))
    : putPatch(TEAM_KIND, teamEntity(env, spaceId, circle))
  return { value: id, patches: [patch, ...extra] }
}

async function roleOutcome(
  env: PeopleEnv, spaceId: string, id: string, extra: readonly EntityPatch[] = [],
): Promise<ApplyOutcome<JsonValue>> {
  await bump(env.domain, spaceId, ROLE_KIND, id)
  const role = env.ctx.org.role(RoleId(id))
  const patch = role === undefined
    ? dropPatch(ROLE_KIND, id, revOf(env.domain, spaceId, ROLE_KIND, id) + 1)
    : putPatch(ROLE_KIND, roleEntity(env, spaceId, role))
  return { value: id, patches: [patch, ...extra] }
}

function summarizeTeam(entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(entity['name'], String(entity.id), 'Team')
  const purpose = typeof entity['purpose'] === 'string' && entity['purpose'].trim() !== '' && entity['purpose'].trim() !== title
    ? entity['purpose'].trim()
    : undefined
  return {
    title,
    ...(purpose === undefined ? {} : { subtitle: purpose }),
    icon: 'team',
    statusTone: 'neutral',
    href: entityHref(TEAM_KIND, String(entity.id)),
  }
}

function summarizeRole(entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(entity['name'], String(entity.id), 'Role')
  const desc = typeof entity['desc'] === 'string' && entity['desc'].trim() !== '' && entity['desc'].trim() !== title
    ? entity['desc'].trim()
    : undefined
  return {
    title,
    ...(desc === undefined ? {} : { subtitle: desc }),
    icon: 'role',
    statusTone: 'neutral',
    href: entityHref(ROLE_KIND, String(entity.id)),
  }
}

function registerTeamActions(env: PeopleEnv): Array<() => void> {
  const { ctx } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const nameField = sk.string({ trim: true, min: 1, max: 60, aliases: ['title'] })
  const teamIdField = sk.entityRef(TEAM_KIND, { aliases: ['team', 'teamId'] })
  const createTeamInput = sk.object({
    name: nameField,
    owner: sk.optional(sk.entityRef(PERSON_KIND, { aliases: ['ownerId'] })),
  })
  const renameTeamInput = sk.object({ id: teamIdField, name: nameField })
  const deleteTeamInput = sk.object({
    id: teamIdField,
    mergeInto: sk.optional(sk.entityRef(TEAM_KIND)),
  })
  const restoreTeamInput = sk.object({
    id: teamIdField,
    owner: sk.optional(sk.entityRef(PERSON_KIND, { aliases: ['ownerId'] })),
    roles: sk.optional(sk.array(sk.entityRef(ROLE_KIND))),
  })
  const setTeamOwnerInput = sk.object({
    id: teamIdField,
    owner: sk.nullable(sk.entityRef(PERSON_KIND, { aliases: ['ownerId'] })),
  })
  const target = (circle: Circle) => ({ kind: TEAM_KIND, id: EntityId(circle.id), label: circle.name })
  return [
    workspace.registerAction('createTeam', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: TEAM_KIND,
      summary: 'Create an organization team (circle) with an optional owner.',
      input: createTeamInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (nameTaken(ctx, input.name, actor.spaceId)) throw invalid('team.name-taken', { name: input.name })
        const owner = input.owner === undefined ? undefined : memberRef(ctx, actor, input.owner)
        const minted = { id: input.name }
        return {
          // The id is minted by the registry; the activity row is written after apply and reads it here.
          get target() { return { kind: TEAM_KIND, id: EntityId(minted.id), label: input.name } },
          text: { key: 'people.team-created', params: { name: input.name } },
          async apply() {
            const circle = await translate(() => ctx.org.createCircle(
              { name: input.name, purpose: input.name, domains: [], spaceId: actor.spaceId }, undefined, { actorId: actor.id },
            ))
            minted.id = circle.id
            if (owner === undefined) return await teamOutcome(env, actor.spaceId, circle.id)
            await translate(async () => {
              await ensureCoordinator(ctx, circle)
              await hold(ctx, circle.coordinatorRole, owner)
            })
            return await teamOutcome(env, actor.spaceId, circle.id, await personPatches(env, actor.spaceId, [personId(owner)]))
          },
          inverse: () => ({ action: 'deleteTeam', input: { id: minted.id } }),
        }
      },
    }),
    workspace.registerAction('renameTeam', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: TEAM_KIND,
      summary: 'Rename an organization team.',
      input: renameTeamInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = activeCircle(ctx, input.id, actor.spaceId)
        if (nameTaken(ctx, input.name, actor.spaceId, before.id)) throw invalid('team.name-taken', { name: input.name })
        return {
          target: { ...target(before), label: input.name },
          text: { key: 'people.team-renamed', params: { from: before.name, to: input.name } },
          async apply() {
            await translate(() => ctx.org.updateCircle(
              before.id, { name: input.name }, undefined, { actorId: actor.id, expectedRevision: revisionOf(before) },
            ))
            return await teamOutcome(env, actor.spaceId, before.id)
          },
          inverse: () => ({ action: 'renameTeam', input: { id: before.id, name: before.name } }),
        }
      },
    }),
    workspace.registerAction('deleteTeam', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: TEAM_KIND,
      summary: 'Archive a team, optionally merging its roles into another team.',
      input: deleteTeamInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = activeCircle(ctx, input.id, actor.spaceId)
        const roles = ctx.org.roles(before.id).filter(role => role.id !== before.coordinatorRole)
        const into = input.mergeInto === undefined ? undefined : activeCircle(ctx, input.mergeInto, actor.spaceId)
        if (into?.id === before.id) throw invalid('team.merge-self')
        if (into === undefined && roles.length > 0) throw invalid('team.has-roles', { count: roles.length })
        const owner = personId(openHolder(ctx, before.coordinatorRole))
        const moved = roles.map(role => role.id)
        return {
          target: target(before),
          text: { key: 'people.team-deleted', params: { name: before.name } },
          async apply() {
            await translate(async () => {
              if (into !== undefined) for (const id of moved) await ctx.org.moveRole(id, into.id)
              await hold(ctx, before.coordinatorRole, undefined)
              await ctx.org.setCircleArchived(before.id, true, { actorId: actor.id, expectedRevision: revisionOf(before) })
            })
            const extra = [...await personPatches(env, actor.spaceId, [owner]), ...await rolePatches(env, actor.spaceId, moved)]
            return await teamOutcome(env, actor.spaceId, before.id, extra)
          },
          inverse: () => ({ action: 'restoreTeam', input: {
            id: before.id, ...owner === undefined ? {} : { owner }, ...moved.length === 0 ? {} : { roles: moved },
          } }),
        }
      },
    }),
    workspace.registerAction('restoreTeam', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: TEAM_KIND,
      summary: 'Restore an archived team and optionally move its roles and owner back.',
      input: restoreTeamInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ctx.org.circle(CircleId(input.id), true, actor.spaceId)
        if (!inSpace(before, actor.spaceId) || before.archivedAt === undefined) throw invalid('team.not-deleted', { id: input.id })
        const owner = input.owner === undefined ? undefined : memberRef(ctx, actor, input.owner)
        const back = (input.roles ?? []).map(id => requireRole(ctx, id, actor.spaceId).id)
        const mergedInto = back[0] === undefined ? undefined : ctx.org.role(back[0])?.circleId
        return {
          target: target(before),
          text: { key: 'people.team-restored', params: { name: before.name } },
          async apply() {
            await translate(async () => {
              await ctx.org.setCircleArchived(before.id, false, { actorId: actor.id, expectedRevision: revisionOf(before) })
              for (const id of back) await ctx.org.moveRole(id, before.id)
              if (owner !== undefined) await hold(ctx, before.coordinatorRole, owner)
            })
            const extra = [...await personPatches(env, actor.spaceId, [personId(owner)]), ...await rolePatches(env, actor.spaceId, back)]
            return await teamOutcome(env, actor.spaceId, before.id, extra)
          },
          inverse: () => ({ action: 'deleteTeam', input: { id: before.id, ...mergedInto === undefined ? {} : { mergeInto: mergedInto } } }),
        }
      },
    }),
    workspace.registerAction('setTeamOwner', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: TEAM_KIND,
      summary: 'Assign or clear the coordinator owner of a team.',
      input: setTeamOwnerInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = activeCircle(ctx, input.id, actor.spaceId)
        const next = input.owner === null ? undefined : memberRef(ctx, actor, input.owner)
        const prior = personId(openHolder(ctx, before.coordinatorRole))
        return {
          target: target(before),
          text: { key: 'people.team-owner-set', params: { name: before.name } },
          async apply() {
            await translate(async () => {
              await ensureCoordinator(ctx, before)
              await hold(ctx, before.coordinatorRole, next)
            })
            return await teamOutcome(env, actor.spaceId, before.id, await personPatches(env, actor.spaceId, [prior, personId(next)]))
          },
          inverse: () => ({ action: 'setTeamOwner', input: { id: before.id, owner: prior ?? null } }),
        }
      },
    }),
  ]
}

function registerRoleActions(env: PeopleEnv): Array<() => void> {
  const { ctx } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const nameField = sk.string({ trim: true, min: 1, max: 60, aliases: ['title'] })
  const roleIdField = sk.entityRef(ROLE_KIND, { aliases: ['role', 'roleId'] })
  const createRoleInput = sk.object({
    name: nameField,
    team: sk.optional(sk.nullable(sk.entityRef(TEAM_KIND, { aliases: ['teamId'] }))),
    holder: sk.optional(sk.entityRef(PERSON_KIND, { aliases: ['holderId'] })),
    desc: sk.optional(sk.string({ trim: true, max: 400, aliases: ['description'] })),
  })
  const updateRoleInput = sk.patchEnvelope(
    { id: roleIdField },
    {
      name: sk.optional(nameField),
      team: sk.optional(sk.entityRef(TEAM_KIND, { aliases: ['teamId'] })),
      desc: sk.optional(sk.string({ trim: true, max: 400, aliases: ['description'] })),
    },
  )
  const deleteRoleInput = sk.object({ id: roleIdField })
  const roleRefInput = sk.object({
    id: roleIdField,
    holder: sk.optional(sk.entityRef(PERSON_KIND, { aliases: ['holderId'] })),
  })
  const assignRoleInput = sk.object({
    role: sk.entityRef(ROLE_KIND, { aliases: ['roleId', 'id'] }),
    holder: sk.nullable(sk.entityRef(PERSON_KIND, { aliases: ['holderId'] })),
  })
  const target = (role: Role) => ({ kind: ROLE_KIND, id: EntityId(role.id), label: role.name })
  return [
    workspace.registerAction('createRole', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: ROLE_KIND,
      summary: 'Create an organization role inside a team (defaults to the Space default team when team is omitted).',
      input: createRoleInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const explicitTeamId = typeof input.team === 'string' && input.team.trim() !== '' ? input.team.trim() : undefined
        const explicitTeam = explicitTeamId === undefined ? undefined : activeCircle(ctx, explicitTeamId, actor.spaceId)
        const fallbackTeam = explicitTeam ?? existingDefaultOrFirstCircle(env, actor.spaceId)
        const teamLabel = fallbackTeam?.name ?? DEFAULT_TEAM_NAME
        const holder = input.holder === undefined ? undefined : memberRef(ctx, actor, input.holder)
        const minted = { id: input.name }
        return {
          // The id is minted by the registry; the activity row is written after apply and reads it here.
          get target() { return { kind: ROLE_KIND, id: EntityId(minted.id), label: input.name } },
          text: { key: 'people.role-created', params: { name: input.name, team: teamLabel } },
          async apply() {
            const ensured = explicitTeam !== undefined
              ? { circle: explicitTeam, created: false }
              : await ensureDefaultTeam(env, actor.spaceId, actor.id)
            const role = await translate(async () => {
              const made = await ctx.org.createRole({
                circleId: ensured.circle.id,
                name: input.name,
                purpose: input.desc === undefined || input.desc === '' ? input.name : input.desc,
                accountabilities: [],
              })
              if (holder !== undefined) await hold(ctx, made.id, holder)
              return made
            })
            minted.id = role.id
            const extra: EntityPatch[] = [
              ...(ensured.created ? [putPatch(TEAM_KIND, teamEntity(env, actor.spaceId, ensured.circle))] : []),
              ...await personPatches(env, actor.spaceId, [personId(holder)]),
            ]
            return await roleOutcome(env, actor.spaceId, role.id, extra)
          },
          inverse: () => ({ action: 'deleteRole', input: { id: minted.id } }),
        }
      },
    }),
    workspace.registerAction('updateRole', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: ROLE_KIND,
      summary: 'Update a role name, description, or team membership.',
      input: updateRoleInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = requireRole(ctx, input.id, actor.spaceId)
        const wanted = input.patch.team
        const into = wanted === undefined || wanted === before.circleId ? undefined : activeCircle(ctx, wanted, actor.spaceId)
        const next = input.patch.name ?? before.name
        const desc = input.patch.desc === undefined ? before.purpose : input.patch.desc === '' ? next : input.patch.desc
        return {
          target: { ...target(before), label: next },
          text: { key: 'people.role-updated', params: { name: next } },
          async apply() {
            await translate(async () => {
              await ctx.org.updateRole(before.id, { name: next, purpose: desc, accountabilities: before.accountabilities })
              if (into !== undefined) await ctx.org.moveRole(before.id, into.id)
            })
            return await roleOutcome(env, actor.spaceId, before.id)
          },
          inverse: () => ({ action: 'updateRole', input: { id: before.id, patch: {
            name: before.name, desc: before.purpose, ...into === undefined ? {} : { team: before.circleId },
          } } }),
        }
      },
    }),
    workspace.registerAction('deleteRole', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: ROLE_KIND,
      summary: 'Delete an organization role and vacate its assignment.',
      input: deleteRoleInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = requireRole(ctx, input.id, actor.spaceId)
        const holder = personId(openHolder(ctx, before.id))
        return {
          target: target(before),
          text: { key: 'people.role-deleted', params: { name: before.name } },
          async apply() {
            await translate(async () => {
              await hold(ctx, before.id, undefined)
              await ctx.org.deleteRole(before.id)
            })
            return await roleOutcome(env, actor.spaceId, before.id, await personPatches(env, actor.spaceId, [holder]))
          },
          inverse: () => ({ action: 'restoreRole', input: { id: before.id, ...holder === undefined ? {} : { holder } } }),
        }
      },
    }),
    workspace.registerAction('restoreRole', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: ROLE_KIND,
      summary: 'Restore a deleted organization role.',
      input: roleRefInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ctx.org.role(RoleId(input.id), true)
        const circle = before === undefined ? undefined : ctx.org.circle(before.circleId, true, actor.spaceId)
        if (before?.deletedAt === undefined || !inSpace(circle, actor.spaceId)) throw invalid('role.not-deleted', { id: input.id })
        const holder = input.holder === undefined ? undefined : memberRef(ctx, actor, input.holder)
        return {
          target: target(before),
          text: { key: 'people.role-restored', params: { name: before.name } },
          async apply() {
            await translate(async () => {
              await ctx.org.restoreRole(before.id)
              if (holder !== undefined) await hold(ctx, before.id, holder)
            })
            return await roleOutcome(env, actor.spaceId, before.id, await personPatches(env, actor.spaceId, [personId(holder)]))
          },
          inverse: () => ({ action: 'deleteRole', input: { id: before.id } }),
        }
      },
    }),
    workspace.registerAction('assignRole', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: ROLE_KIND,
      summary: 'Assign a person or agent to a role, or vacate it when holder is null.',
      input: assignRoleInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const role = requireRole(ctx, input.role, actor.spaceId)
        const next = input.holder === null ? undefined : memberRef(ctx, actor, input.holder)
        const prior = personId(openHolder(ctx, role.id))
        return {
          target: target(role),
          text: { key: 'people.role-assigned', params: { name: role.name } },
          async apply() {
            await translate(() => hold(ctx, role.id, next))
            return await roleOutcome(env, actor.spaceId, role.id, await personPatches(env, actor.spaceId, [prior, personId(next)]))
          },
          inverse: () => ({ action: 'assignRole', input: { role: role.id, holder: prior ?? null } }),
        }
      },
    }),
  ]
}

/**
 * Register the `team` and `role` kinds and their actions.
 * @param env - services and revision counters.
 * @param isClosed - optional predicate reporting whether the owning plugin has started disposing.
 * @returns one disposer that removes every registration.
 */
export function registerTeams(env: PeopleEnv, isClosed?: () => boolean): () => void {
  const { ctx } = env
  const disposers = [
    ctx.workspaceDomain.registerKind(TEAM_KIND, {
      descriptor: {
        summary: 'Organization team (circle) grouping roles and ownership.',
        searchableFields: ['name', 'purpose'],
        summarize: summarizeTeam,
        resolveRef(query, actor) {
          const entities = ctx.org.circles(false, actor.spaceId)
            .filter(circle => inSpace(circle, actor.spaceId))
            .map(circle => teamEntity(env, actor.spaceId, circle))
          return resolveFromEntities(TEAM_KIND, entities, summarizeTeam, query)
        },
      },
      list: (filter, actor) => {
        const active = ctx.org.circles(false, actor.spaceId).filter(circle => inSpace(circle, actor.spaceId))
        if (active.length === 0 && isClosed?.() !== true) {
          const anyHistorical = ctx.org.circles(true, actor.spaceId).some(circle => inSpace(circle, actor.spaceId))
          const space = ctx.spaceRegistry.getSpace(actor.spaceId)
          if (!anyHistorical && space !== undefined && space.deleted == null) {
            void ensureDefaultTeam(env, actor.spaceId, actor.id, { announce: true, ...(isClosed === undefined ? {} : { isClosed }) })
              .catch(() => undefined)
          }
        }
        return orderedPageOf(active.map(circle => teamEntity(env, actor.spaceId, circle)), filter)
      },
      get: (id, actor) => {
        const circle = ctx.org.circle(CircleId(id), false, actor.spaceId)
        return !inSpace(circle, actor.spaceId) ? undefined : teamEntity(env, actor.spaceId, circle)
      },
    }),
    ctx.workspaceDomain.registerKind(ROLE_KIND, {
      descriptor: {
        summary: 'Organization role within a team.',
        searchableFields: ['name', 'desc'],
        summarize: summarizeRole,
        resolveRef(query, actor) {
          const entities = ctx.org.circles(false, actor.spaceId)
            .filter(circle => inSpace(circle, actor.spaceId))
            .flatMap(circle => ctx.org.roles(circle.id)
              .filter(role => role.id !== circle.coordinatorRole)
              .map(role => roleEntity(env, actor.spaceId, role)))
          return resolveFromEntities(ROLE_KIND, entities, summarizeRole, query)
        },
      },
      list: (filter, actor) => orderedPageOf(
        ctx.org.circles(false, actor.spaceId)
          .filter(circle => inSpace(circle, actor.spaceId))
          .flatMap(circle => ctx.org.roles(circle.id)
            .filter(role => role.id !== circle.coordinatorRole)
            .map(role => roleEntity(env, actor.spaceId, role))),
        filter,
      ),
      get: (id, actor) => {
        const role = ctx.org.role(RoleId(id))
        const circle = role === undefined ? undefined : ctx.org.circle(role.circleId, false, actor.spaceId)
        if (role === undefined || !inSpace(circle, actor.spaceId) || circle.coordinatorRole === role.id) {
          return undefined
        }
        return roleEntity(env, actor.spaceId, role)
      },
    }),
    ...registerTeamActions(env),
    ...registerRoleActions(env),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
