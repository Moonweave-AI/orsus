/**
 * The `team` and `role` kinds over the organization registry, with the team, role, and assignment actions.
 * @module @moonweaveai/dsh-experimental-workspace-people/teams
 */

import { z } from 'zod'
import { CircleId, RoleId, type Circle, type MemberRef, type Role } from '@moonweaveai/dsh-experimental-org'
import {
  EntityId, type ActionDefinition, type ApplyOutcome, type EntityFilter, type EntityPage, type EntityPatch, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { personEntity } from './people.ts'
import {
  PERSON_KIND, ROLE_KIND, TEAM_KIND, bump, dropPatch, invalid, memberRef, putPatch, requireManager, revOf, translate,
  type PeopleContext, type PeopleEnv,
} from './support.ts'

/** Name and purpose of the role a team's owner holds, minted the first time a team gets an owner. */
const COORDINATOR_NAME = 'Coordinator'
const COORDINATOR_PURPOSE = 'Coordinates the team'

const name = z.string().trim().min(1).max(60)
const createTeamInput = z.object({ name, owner: z.string().min(1).optional() })
const renameTeamInput = z.object({ id: z.string().min(1), name })
const teamRefInput = z.object({ id: z.string().min(1) })
const deleteTeamInput = z.object({ id: z.string().min(1), mergeInto: z.string().min(1).optional() })
const setTeamOwnerInput = z.object({ id: z.string().min(1), owner: z.string().min(1).nullable() })
const createRoleInput = z.object({
  name, team: z.string().min(1), holder: z.string().min(1).optional(), desc: z.string().trim().max(400).optional(),
})
const updateRoleInput = z.object({
  id: z.string().min(1),
  patch: z.object({ name: name.optional(), team: z.string().min(1).optional(), desc: z.string().trim().max(400).optional() }),
})
const assignRoleInput = z.object({ role: z.string().min(1), holder: z.string().min(1).nullable() })

/** The open holder of a role; a coordinator role that was never minted has none. */
function openHolder(ctx: PeopleContext, roleId: RoleId): MemberRef | undefined {
  if (ctx.org.role(roleId) === undefined) return undefined
  return ctx.org.assignments(roleId).find(row => row.until === undefined)?.member
}

const personId = (member: MemberRef | undefined): string | undefined =>
  member === undefined ? undefined : member.kind === 'human' ? member.principal : member.resident

function teamEntity({ ctx, domain }: PeopleEnv, circle: Circle): WorkspaceEntity {
  const owner = personId(openHolder(ctx, circle.coordinatorRole))
  return {
    id: EntityId(circle.id),
    rev: (circle.revision ?? 1) + revOf(domain, TEAM_KIND, circle.id),
    name: circle.name,
    purpose: circle.purpose,
    domains: [...circle.domains],
    coordinatorRole: circle.coordinatorRole,
    ...circle.parent === undefined ? {} : { parent: circle.parent },
    ...owner === undefined ? {} : { owner },
  }
}

function roleEntity({ ctx, domain }: PeopleEnv, role: Role): WorkspaceEntity {
  const holder = personId(openHolder(ctx, role.id))
  return {
    id: EntityId(role.id),
    rev: revOf(domain, ROLE_KIND, role.id) + 1,
    name: role.name,
    team: role.circleId,
    desc: role.purpose,
    accountabilities: [...role.accountabilities],
    ...holder === undefined ? {} : { holder },
  }
}

function page(rows: readonly WorkspaceEntity[], filter: EntityFilter): EntityPage {
  const sorted = rows.toSorted((a, b) => a.id.localeCompare(b.id))
  const after = filter.cursor
  const rest = after === undefined ? sorted : sorted.filter(row => row.id > after)
  const items = rest.slice(0, filter.limit ?? rest.length)
  const last = items.at(-1)
  return { items, nextCursor: last !== undefined && items.length < rest.length ? last.id : null }
}

function activeCircle(ctx: PeopleContext, id: string): Circle {
  const circle = ctx.org.circle(CircleId(id))
  if (circle === undefined) throw invalid('team.not-found', { id })
  return circle
}

function requireRole(ctx: PeopleContext, id: string): Role {
  const role = ctx.org.role(RoleId(id))
  const circle = role === undefined ? undefined : ctx.org.circle(role.circleId)
  if (role === undefined || circle === undefined || circle.coordinatorRole === role.id) throw invalid('role.not-found', { id })
  return role
}

function nameTaken(ctx: PeopleContext, candidate: string, except?: string): boolean {
  const wanted = candidate.trim().toLowerCase()
  return ctx.org.circles().some(circle => circle.id !== except && circle.name.trim().toLowerCase() === wanted)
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
  const patches: EntityPatch[] = []
  for (const id of new Set(ids)) {
    if (id === undefined) continue
    await bump(env.domain, PERSON_KIND, id)
    const entity = personEntity(env.ctx, env.domain, id, spaceId)
    if (entity !== undefined) patches.push(putPatch(PERSON_KIND, entity))
  }
  return patches
}

async function teamOutcome(env: PeopleEnv, id: string, extra: readonly EntityPatch[] = []): Promise<ApplyOutcome<JsonValue>> {
  await bump(env.domain, TEAM_KIND, id)
  const circle = env.ctx.org.circle(CircleId(id), true)
  const patch = circle === undefined || circle.archivedAt !== undefined
    ? dropPatch(TEAM_KIND, id, (circle?.revision ?? 1) + revOf(env.domain, TEAM_KIND, id))
    : putPatch(TEAM_KIND, teamEntity(env, circle))
  return { value: id, patches: [patch, ...extra] }
}

async function roleOutcome(env: PeopleEnv, id: string, extra: readonly EntityPatch[] = []): Promise<ApplyOutcome<JsonValue>> {
  await bump(env.domain, ROLE_KIND, id)
  const role = env.ctx.org.role(RoleId(id))
  const patch = role === undefined
    ? dropPatch(ROLE_KIND, id, revOf(env.domain, ROLE_KIND, id) + 1)
    : putPatch(ROLE_KIND, roleEntity(env, role))
  return { value: id, patches: [patch, ...extra] }
}

function registerTeamActions(env: PeopleEnv): Array<() => void> {
  const { ctx } = env
  const workspace = ctx.workspaceDomain
  const target = (circle: Circle) => ({ kind: TEAM_KIND, id: EntityId(circle.id), label: circle.name })
  return [
    workspace.registerAction('createTeam', {
      authority: 'routine', actionClass: 'workforce', input: createTeamInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (nameTaken(ctx, input.name)) throw invalid('team.name-taken', { name: input.name })
        const owner = input.owner === undefined ? undefined : memberRef(ctx, actor, input.owner)
        let created = ''
        return {
          // The id is minted by the registry; the activity row is written after apply and reads it here.
          get target() { return { kind: TEAM_KIND, id: EntityId(created === '' ? input.name : created), label: input.name } },
          text: { key: 'people.team-created', params: { name: input.name } },
          async apply() {
            const circle = await translate(() => ctx.org.createCircle(
              { name: input.name, purpose: input.name, domains: [] }, undefined, { actorId: actor.id },
            ))
            created = circle.id
            if (owner === undefined) return await teamOutcome(env, circle.id)
            await translate(async () => {
              await ensureCoordinator(ctx, circle)
              await hold(ctx, circle.coordinatorRole, owner)
            })
            return await teamOutcome(env, circle.id, await personPatches(env, actor.spaceId, [personId(owner)]))
          },
          inverse: () => ({ action: 'deleteTeam', input: { id: created } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createTeamInput>>),
    workspace.registerAction('renameTeam', {
      authority: 'routine', actionClass: 'workforce', input: renameTeamInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = activeCircle(ctx, input.id)
        if (nameTaken(ctx, input.name, before.id)) throw invalid('team.name-taken', { name: input.name })
        return {
          target: { ...target(before), label: input.name },
          text: { key: 'people.team-renamed', params: { from: before.name, to: input.name } },
          async apply() {
            await translate(() => ctx.org.updateCircle(
              before.id, { name: input.name }, undefined, { actorId: actor.id, expectedRevision: before.revision ?? 1 },
            ))
            return await teamOutcome(env, before.id)
          },
          inverse: () => ({ action: 'renameTeam', input: { id: before.id, name: before.name } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof renameTeamInput>>),
    workspace.registerAction('deleteTeam', {
      authority: 'routine', actionClass: 'workforce', input: deleteTeamInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = activeCircle(ctx, input.id)
        const roles = ctx.org.roles(before.id).filter(role => role.id !== before.coordinatorRole)
        if (input.mergeInto !== undefined) throw invalid('team.merge-unsupported')
        if (roles.length > 0) throw invalid('team.has-roles', { count: roles.length })
        const owner = personId(openHolder(ctx, before.coordinatorRole))
        return {
          target: target(before),
          text: { key: 'people.team-deleted', params: { name: before.name } },
          async apply() {
            await translate(async () => {
              await hold(ctx, before.coordinatorRole, undefined)
              await ctx.org.setCircleArchived(before.id, true, { actorId: actor.id, expectedRevision: before.revision ?? 1 })
            })
            return await teamOutcome(env, before.id, await personPatches(env, actor.spaceId, [owner]))
          },
          inverse: () => ({ action: 'restoreTeam', input: { id: before.id, ...owner === undefined ? {} : { owner } } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof deleteTeamInput>>),
    workspace.registerAction('restoreTeam', {
      authority: 'routine', actionClass: 'workforce', input: teamRefInput.extend({ owner: z.string().min(1).optional() }),
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ctx.org.circle(CircleId(input.id), true)
        if (before?.archivedAt === undefined) throw invalid('team.not-deleted', { id: input.id })
        const owner = input.owner === undefined ? undefined : memberRef(ctx, actor, input.owner)
        return {
          target: target(before),
          text: { key: 'people.team-restored', params: { name: before.name } },
          async apply() {
            await translate(async () => {
              await ctx.org.setCircleArchived(before.id, false, { actorId: actor.id, expectedRevision: before.revision ?? 1 })
              if (owner !== undefined) await hold(ctx, before.coordinatorRole, owner)
            })
            return await teamOutcome(env, before.id, await personPatches(env, actor.spaceId, [personId(owner)]))
          },
          inverse: () => ({ action: 'deleteTeam', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<{ id: string; owner?: string | undefined }>),
    workspace.registerAction('setTeamOwner', {
      authority: 'routine', actionClass: 'workforce', input: setTeamOwnerInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = activeCircle(ctx, input.id)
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
            return await teamOutcome(env, before.id, await personPatches(env, actor.spaceId, [prior, personId(next)]))
          },
          inverse: () => ({ action: 'setTeamOwner', input: { id: before.id, owner: prior ?? null } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setTeamOwnerInput>>),
  ]
}

function registerRoleActions(env: PeopleEnv): Array<() => void> {
  const { ctx } = env
  const workspace = ctx.workspaceDomain
  const target = (role: Role) => ({ kind: ROLE_KIND, id: EntityId(role.id), label: role.name })
  return [
    workspace.registerAction('createRole', {
      authority: 'routine', actionClass: 'workforce', input: createRoleInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const team = activeCircle(ctx, input.team)
        const holder = input.holder === undefined ? undefined : memberRef(ctx, actor, input.holder)
        let created = ''
        return {
          // The id is minted by the registry; the activity row is written after apply and reads it here.
          get target() { return { kind: ROLE_KIND, id: EntityId(created === '' ? input.name : created), label: input.name } },
          text: { key: 'people.role-created', params: { name: input.name, team: team.name } },
          async apply() {
            const role = await translate(async () => {
              const made = await ctx.org.createRole({ circleId: team.id, name: input.name, purpose: input.desc === undefined || input.desc === '' ? input.name : input.desc, accountabilities: [] })
              if (holder !== undefined) await hold(ctx, made.id, holder)
              return made
            })
            created = role.id
            return await roleOutcome(env, role.id, await personPatches(env, actor.spaceId, [personId(holder)]))
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createRoleInput>>),
    workspace.registerAction('updateRole', {
      authority: 'routine', actionClass: 'workforce', input: updateRoleInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = requireRole(ctx, input.id)
        if (input.patch.team !== undefined && input.patch.team !== before.circleId) throw invalid('role.move-unsupported')
        const next = input.patch.name ?? before.name
        const desc = input.patch.desc === undefined ? before.purpose : input.patch.desc === '' ? next : input.patch.desc
        return {
          target: { ...target(before), label: next },
          text: { key: 'people.role-updated', params: { name: next } },
          async apply() {
            await translate(() => ctx.org.updateRole(before.id, { name: next, purpose: desc, accountabilities: before.accountabilities }))
            return await roleOutcome(env, before.id)
          },
          inverse: () => ({ action: 'updateRole', input: { id: before.id, patch: { name: before.name, desc: before.purpose } } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateRoleInput>>),
    workspace.registerAction('assignRole', {
      authority: 'routine', actionClass: 'workforce', input: assignRoleInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const role = requireRole(ctx, input.role)
        const next = input.holder === null ? undefined : memberRef(ctx, actor, input.holder)
        const prior = personId(openHolder(ctx, role.id))
        return {
          target: target(role),
          text: { key: 'people.role-assigned', params: { name: role.name } },
          async apply() {
            await translate(() => hold(ctx, role.id, next))
            return await roleOutcome(env, role.id, await personPatches(env, actor.spaceId, [prior, personId(next)]))
          },
          inverse: () => ({ action: 'assignRole', input: { role: role.id, holder: prior ?? null } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof assignRoleInput>>),
  ]
}

/**
 * Register the `team` and `role` kinds and their actions.
 * @param env - services and revision counters.
 * @returns one disposer that removes every registration.
 */
export function registerTeams(env: PeopleEnv): () => void {
  const { ctx } = env
  const disposers = [
    ctx.workspaceDomain.registerKind(TEAM_KIND, {
      list: filter => page(ctx.org.circles().map(circle => teamEntity(env, circle)), filter),
      get: (id) => {
        const circle = ctx.org.circle(CircleId(id))
        return circle === undefined ? undefined : teamEntity(env, circle)
      },
    }),
    ctx.workspaceDomain.registerKind(ROLE_KIND, {
      list: filter => page(ctx.org.circles().flatMap(circle => ctx.org.roles(circle.id)
        .filter(role => role.id !== circle.coordinatorRole).map(role => roleEntity(env, role))), filter),
      get: (id) => {
        const role = ctx.org.role(RoleId(id))
        const circle = role === undefined ? undefined : ctx.org.circle(role.circleId)
        return role === undefined || circle === undefined || circle.coordinatorRole === role.id ? undefined : roleEntity(env, role)
      },
    }),
    ...registerTeamActions(env),
    ...registerRoleActions(env),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
