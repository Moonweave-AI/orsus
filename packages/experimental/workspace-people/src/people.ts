/**
 * The `person` kind (members and agents) and the member and agent actions of the people area.
 * @module @moonweaveai/dsh-experimental-workspace-people/people
 */

import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { MemberRef } from '@moonweaveai/dsh-experimental-org'
import { resolvePluginPermissions, ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type {
  AgentPluginPermission, CreateAgentRequest, UpdateAgentRequest,
} from '@moonweaveai/dsh-experimental-resident-profile-controller'
import type { MemberRecord } from '@moonweaveai/dsh-space'
import {
  EntityId, type ActionDefinition, type EntityFilter, type EntityPage, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import {
  memberProfileInputShape, priorProfile, profileFields, profileInputShape, profilePatchOf, writeProfile,
} from './profile.ts'
import { alignCharter, defaultAutonomy, overrideOf } from './charterAutonomy.ts'
import { bindingsOf, consequenceOf, handOver, holdingsOf } from './departure.ts'
import {
  PERSON_KIND, bump, dropPatch, forbidden, invalid, memberRef, pageOf, putPatch, putPatches, requireManager, revOf, translate,
  type PeopleContext, type PeopleDomain, type PeopleSettings,
} from './support.ts'

const HUMAN_PRINCIPALS = new Set(['local-user', 'account'])
/** Lab roles of a member and the Space roles they stand for. */
const SPACE_ROLE = { admin: 'admin', member: 'member', viewer: 'guest' } as const
const LAB_LEVEL = { read: 'read', ask: 'ask', write: 'write' } as const

type LabLevel = 'off' | 'read' | 'ask' | 'write'

const name = z.string().trim().min(1).max(40)
const level = z.enum(['off', 'read', 'ask', 'write'])
const unsupported = z.unknown().optional()

const createAgentInput = z.object({
  name,
  id: z.string().min(1).optional(),
  roleId: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  prompt: z.string().optional(),
  perms: z.record(z.string(), level).optional(),
  ...profileInputShape,
  autonomy: z.enum(['ask', 'full']).optional(),
})
const renameAgentInput = z.object({ id: z.string().min(1), name })
const updateAgentInput = z.object({
  id: z.string().min(1),
  patch: z.object({
    model: z.string().min(1).optional(),
    prompt: z.string().optional(),
    name: name.optional(),
    ...profileInputShape,
    roleId: unsupported, paused: unsupported,
  }),
})
const setAccessInput = z.object({ agent: z.string().min(1), plugin: z.string().min(1), level })
const agentRefInput = z.object({ id: z.string().min(1) })
const departInput = z.object({ id: z.string().min(1), reassignTo: z.string().min(1).nullable().optional() })
const inviteInput = z.object({
  email: z.email(), name: z.string().trim().min(1).max(60).optional(),
  roleId: z.string().min(1).optional(), id: unsupported,
})
const updateMemberInput = z.object({
  id: z.string().min(1),
  patch: z.object({
    name: z.string().trim().min(1).max(60).optional(),
    ...memberProfileInputShape,
    roleId: unsupported,
  }),
})
const acceptInviteInput = z.object({ id: z.string().min(1) })
const setMemberRoleInput = z.object({ id: z.string().min(1), role: z.enum(['admin', 'member', 'viewer']) })

const labRole = (role: MemberRecord['role']): 'admin' | 'member' | 'viewer' => role === 'guest' ? 'viewer' : role === 'member' ? 'member' : 'admin'

/** First organization role the member currently holds. */
function heldRole(ctx: PeopleContext, member: MemberRef): string | undefined {
  for (const circle of ctx.org.circles()) {
    for (const role of ctx.org.roles(circle.id)) {
      if (role.id === circle.coordinatorRole) continue
      const open = ctx.org.assignments(role.id).find(row => row.until === undefined)
      if (open === undefined) continue
      const same = member.kind === 'human'
        ? open.member.kind === 'human' && open.member.principal === member.principal
        : open.member.kind === 'agent' && open.member.resident === member.resident
      if (same) return role.id
    }
  }
  return undefined
}

/** Item kinds that wait for a human answer; acknowledgement-only kinds do not make an agent wait. */
const AWAITED_KINDS: ReadonlySet<string> = new Set(['approval', 'draft', 'requisition', 'proposal', 'question'])

/**
 * Open Inbox items an agent posted that wait for a human.
 * @param ctx - Host services.
 * @param resident - the agent.
 * @returns id, title, and creation time of each item, oldest first.
 */
function waitingOf(ctx: PeopleContext, resident: ResidentView): { id: string; title: string; at: number }[] {
  const seen = new Map<string, { id: string; title: string; at: number }>()
  for (const member of ctx.spaceRegistry.listMembers(resident.charter.personaPage.spaceId)) {
    for (const item of ctx.humanInbox.list(member.principalId, undefined, { limit: 200, states: ['open'] }).items) {
      if (item.from.kind === 'agent' && item.from.resident === resident.id && AWAITED_KINDS.has(item.kind)) seen.set(item.id, { id: item.id, title: item.title, at: item.createdAt })
    }
  }
  return [...seen.values()].sort((a, b) => a.at - b.at)
}

function agentEntity(ctx: PeopleContext, domain: PeopleDomain, resident: ResidentView): WorkspaceEntity {
  const model = resident.charter.capabilities?.model
  const roleId = heldRole(ctx, { kind: 'agent', resident: resident.id })
  const paused = ctx.get('duties')?.isPaused(resident.id)
  const waiting = resident.state === 'archived' ? [] : waitingOf(ctx, resident)
  return {
    id: EntityId(resident.id),
    rev: revOf(domain, PERSON_KIND, resident.id) + resident.charterRevision,
    kind: 'agent',
    ...profileFields(domain, resident.id),
    autonomy: overrideOf(domain, resident.id) ?? null,
    name: resident.name,
    status: resident.state === 'archived' ? 'retired' : 'active',
    frozen: ctx.get('residentControls')?.isResidentFrozen(resident.id) === true,
    perms: resident.charter.capabilities === undefined ? {} : { ...resolvePluginPermissions(resident.charter.capabilities) },
    ...model === undefined ? {} : { model },
    ...paused === undefined ? {} : { paused },
    ...roleId === undefined ? {} : { roleId },
    ...waiting.length === 0 ? {} : { waiting },
  }
}

function humanEntity(ctx: PeopleContext, domain: PeopleDomain, spaceId: string, principalId: string): WorkspaceEntity | undefined {
  const member = ctx.spaceRegistry.listMembers(spaceId).find(row => row.principalId === principalId)
  const principal = ctx.spaceRegistry.getPrincipal(principalId)
  if (member === undefined || principal === undefined || !HUMAN_PRINCIPALS.has(principal.kind)) return undefined
  const roleId = heldRole(ctx, { kind: 'human', principal: principalId })
  const invitation = domain.table('invitation').get(principalId)
  return {
    id: EntityId(principalId),
    rev: revOf(domain, PERSON_KIND, principalId) + 1,
    kind: 'human',
    name: principal.displayName,
    status: invitation?.state === 'invited' ? 'invited' : 'active',
    ...invitation === undefined ? {} : { email: invitation.email },
    ...profileFields(domain, principalId),
    role: labRole(member.role),
    admin: member.role === 'owner' || member.role === 'admin',
    spaceRole: member.role,
    ...roleId === undefined ? {} : { roleId },
  }
}

/**
 * Read one person as the actor's Space holds it.
 * @param ctx - Host services.
 * @param domain - the people storage domain.
 * @param id - resident id or Space principal id.
 * @param spaceId - Space the person must belong to.
 * @returns the entity, or undefined when no such person is in the Space.
 */
export function personEntity(ctx: PeopleContext, domain: PeopleDomain, id: string, spaceId: string): WorkspaceEntity | undefined {
  if (domain.table('purged').get(id) !== undefined) return undefined
  const resident = ctx.residents.get(ResidentId(id))
  if (resident !== undefined) return resident.charter.personaPage.spaceId === spaceId ? agentEntity(ctx, domain, resident) : undefined
  return humanEntity(ctx, domain, spaceId, id)
}

function listPeople(ctx: PeopleContext, domain: PeopleDomain, filter: EntityFilter, actor: WorkspaceActor): EntityPage {
  const kind = filter.where?.['kind']
  const humans = kind === 'agent' ? [] : ctx.spaceRegistry.listMembers(actor.spaceId)
    .map(row => humanEntity(ctx, domain, actor.spaceId, row.principalId))
    .filter((entity): entity is WorkspaceEntity => entity !== undefined)
  const agents = kind === 'human' ? [] : ctx.residents.list()
    .filter(resident => resident.charter.personaPage.spaceId === actor.spaceId && domain.table('purged').get(resident.id) === undefined)
    .map(resident => agentEntity(ctx, domain, resident))
  return pageOf([...humans, ...agents], filter)
}

/**
 * The agent lifecycle calls as the actor makes them: a member through agent management, an agent through its own
 * lifecycle authority.
 * @param ctx - Host services.
 * @param actor - who acts.
 * @returns create, update, archive, and restore calls bound to the actor.
 */
export function lifecycleFor(ctx: PeopleContext, actor: WorkspaceActor) {
  if (actor.kind === 'human') {
    const manager = { principalId: actor.id, spaceId: actor.spaceId }
    return {
      create: (request: CreateAgentRequest) => ctx.agentManagement.create(manager, request),
      update: (request: UpdateAgentRequest) => ctx.agentManagement.update(manager, request),
      archive: (id: string) => ctx.agentManagement.archive(manager, id),
      restore: (id: string) => ctx.agentManagement.restore(manager, id),
    }
  }
  const creator = ResidentId(actor.id)
  return {
    create: ({ roleId: _, ...request }: CreateAgentRequest) => ctx.agentLifecycle.create(creator, request),
    update: (request: UpdateAgentRequest) => ctx.agentLifecycle.configure(creator, request),
    archive: (id: string) => ctx.agentLifecycle.retire(creator, id),
    restore: (id: string) => ctx.agentLifecycle.restore(creator, id),
  }
}

function ownAgent(ctx: PeopleContext, id: string, actor: WorkspaceActor): ResidentView {
  const resident = ctx.residents.get(ResidentId(id))
  if (resident === undefined || resident.charter.personaPage.spaceId !== actor.spaceId) throw invalid('person.not-found', { id })
  return resident
}

function rejectUnsupported(fields: Readonly<Record<string, unknown>>): void {
  const given = Object.entries(fields).filter(([, value]) => value !== undefined).map(([field]) => field)
  if (given.length > 0) throw invalid('person.field-unsupported', { fields: given.join(',') })
}

const ACCESS_RANK: Readonly<Record<LabLevel, number>> = { off: 0, read: 1, ask: 2, write: 3 }

function actorPluginRank(ctx: PeopleContext, actor: WorkspaceActor, plugin: string): number {
  const self = ctx.residents.get(ResidentId(actor.id))
  const held = self?.charter.capabilities === undefined ? {} : resolvePluginPermissions(self.charter.capabilities)
  const level: LabLevel = held[plugin] ?? 'off'
  return ACCESS_RANK[level]
}

function pluginPermissions(perms: Readonly<Record<string, LabLevel>> | undefined): Record<string, AgentPluginPermission> {
  return Object.fromEntries(Object.entries(perms ?? {}).flatMap(([plugin, held]) => held === 'off' || plugin === 'agents' ? [] : [[plugin, LAB_LEVEL[held]] as const]))
}

function sameName(ctx: PeopleContext, actor: WorkspaceActor, candidate: string, except?: string): boolean {
  const wanted = candidate.trim().toLowerCase()
  return ctx.residents.list().some(resident => resident.id !== except && resident.state === 'active'
    && resident.charter.personaPage.spaceId === actor.spaceId && resident.name.trim().toLowerCase() === wanted)
}

async function apply(
  ctx: PeopleContext, domain: PeopleDomain, id: string, actor: WorkspaceActor, run: () => Promise<unknown>,
): Promise<{ readonly value: JsonValue; readonly patches: ReturnType<typeof putPatch>[] }> {
  await translate(run)
  await bump(domain, PERSON_KIND, id)
  const entity = personEntity(ctx, domain, id, actor.spaceId)
  return { value: id, patches: putPatches(PERSON_KIND, [entity]) }
}

/** Resolve the member who takes a departing person's objectives; absent when the caller named none. */
function recipientOf(
  ctx: PeopleContext, actor: WorkspaceActor, reassignTo: string | null | undefined, leaving: string,
): MemberRef | undefined {
  if (reassignTo === undefined || reassignTo === null) return undefined
  if (reassignTo === leaving) throw invalid('person.reassign-self')
  return memberRef(ctx, actor, reassignTo)
}

function registerAgentActions(ctx: PeopleContext, domain: PeopleDomain, settings: PeopleSettings): Array<() => void> {
  const workspace = ctx.workspaceDomain
  const target = (id: string, label: string) => ({ kind: PERSON_KIND, id: EntityId(id), label })
  return [
    workspace.registerAction('createAgent', {
      authority: 'routine', actionClass: 'workforce', input: createAgentInput,
      plan(input, actor) {
        rejectUnsupported({ id: input.id })
        requireManager(ctx, actor)
        // An agent creator may not hand out autonomy it cannot approve or plugin levels above its own.
        if (actor.kind === 'agent' && input.autonomy !== undefined) throw forbidden('access.exceed-creator', { kind: PERSON_KIND, id: EntityId(input.name), label: input.name })
        if (actor.kind === 'agent' && input.perms !== undefined) {
          for (const [plugin, level] of Object.entries(input.perms)) {
            if (plugin !== 'agents' && ACCESS_RANK[level] > actorPluginRank(ctx, actor, plugin)) {
              throw forbidden('access.exceed-creator', { kind: PERSON_KIND, id: EntityId(input.name), label: input.name })
            }
          }
        }
        const profile = { ...profilePatchOf(input), ...input.autonomy === undefined ? {} : { autonomy: input.autonomy } }
        const model = input.model ?? (settings.defaultAgentModel === '' ? undefined : settings.defaultAgentModel)
        if (model === undefined) throw invalid('agent.model-required')
        if (sameName(ctx, actor, input.name)) throw invalid('agent.name-taken', { name: input.name })
        const request: CreateAgentRequest = {
          requestId: randomUUID(), name: input.name, model, systemPrompt: input.prompt ?? '',
          pluginPermissions: pluginPermissions(input.perms), ...input.roleId === undefined ? {} : { roleId: input.roleId },
        }
        const minted = { id: request.requestId }
        return {
          // The id is minted by the lifecycle; the activity row is written after apply and reads it here.
          get target() { return { kind: PERSON_KIND, id: EntityId(minted.id), label: input.name } },
          text: { key: 'people.agent-created', params: { name: input.name } },
          ask: { key: 'people.agent-create-ask', params: { name: input.name } },
          async apply() {
            const result = await translate(() => lifecycleFor(ctx, actor).create(request))
            minted.id = result.residentId
            return await apply(ctx, domain, minted.id, actor, async () => {
              await writeProfile(domain, minted.id, profile)
              if (actor.kind === 'agent') return
              const created = ctx.residents.get(ResidentId(minted.id)) as ResidentView
              await alignCharter(ctx, created, input.autonomy ?? defaultAutonomy(domain, settings.defaultAutonomy), actor)
            })
          },
          inverse: () => ({ action: 'retireAgent', input: { id: minted.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createAgentInput>>),
    workspace.registerAction('renameAgent', {
      authority: 'routine', actionClass: 'workforce', input: renameAgentInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (sameName(ctx, actor, input.name, before.id)) throw invalid('agent.name-taken', { name: input.name })
        return {
          target: target(before.id, input.name),
          text: { key: 'people.agent-renamed', params: { from: before.name, to: input.name } },
          apply: () => apply(ctx, domain, before.id, actor, () => lifecycleFor(ctx, actor).update({
            residentId: before.id, expectedRevision: before.charterRevision, name: input.name,
          })),
          inverse: () => ({ action: 'renameAgent', input: { id: before.id, name: before.name } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof renameAgentInput>>),
    workspace.registerAction('updateAgent', {
      authority: 'routine', actionClass: 'workforce', input: updateAgentInput,
      plan(input, actor) {
        const { model, prompt, name: next, about, avatar, title, duties, ...rest } = input.patch
        rejectUnsupported(rest)
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (next !== undefined && sameName(ctx, actor, next, before.id)) throw invalid('agent.name-taken', { name: next })
        const prior = before.charter.capabilities
        const profile = profilePatchOf({ about, avatar, title, duties })
        const charter = model !== undefined || prompt !== undefined || next !== undefined
        const priorFields = priorProfile(domain, before.id, profile)
        return {
          target: target(before.id, next ?? before.name),
          text: { key: 'people.agent-updated', params: { name: next ?? before.name } },
          apply: () => apply(ctx, domain, before.id, actor, async () => {
            if (charter) {
              await lifecycleFor(ctx, actor).update({
                residentId: before.id, expectedRevision: before.charterRevision,
                ...model === undefined ? {} : { model },
                ...prompt === undefined ? {} : { systemPrompt: prompt },
                ...next === undefined ? {} : { name: next },
              })
            }
            await writeProfile(domain, before.id, profile)
          }),
          inverse: () => ({ action: 'updateAgent', input: { id: before.id, patch: {
            ...model === undefined || prior?.model === undefined ? {} : { model: prior.model },
            ...next === undefined ? {} : { name: before.name },
            ...priorFields,
          } } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateAgentInput>>),
    workspace.registerAction('setAccess', {
      authority: 'sensitive', actionClass: 'workforce', input: setAccessInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (input.plugin === 'agents') throw invalid('person.field-unsupported', { fields: 'agents' })
        const before = ownAgent(ctx, input.agent, actor)
        const held = before.charter.capabilities === undefined ? {} : { ...resolvePluginPermissions(before.charter.capabilities) }
        const next: Record<string, AgentPluginPermission> = Object.fromEntries(
          Object.entries(held).filter(([plugin]) => plugin !== input.plugin || input.level !== 'off'),
        )
        if (input.level !== 'off') next[input.plugin] = LAB_LEVEL[input.level]
        const prior: LabLevel = held[input.plugin] ?? 'off'
        if (actor.kind === 'agent') {
          if (actor.id === before.id && ACCESS_RANK[input.level] > ACCESS_RANK[prior]) {
            throw forbidden('access.raise-self', target(before.id, before.name))
          }
          if (actor.id !== before.id && ACCESS_RANK[input.level] > actorPluginRank(ctx, actor, input.plugin)) {
            throw forbidden('access.exceed-creator', target(before.id, before.name))
          }
        }
        return {
          target: target(before.id, before.name),
          text: { key: 'people.access-set', params: { name: before.name, plugin: input.plugin, level: input.level } },
          ask: { key: 'people.access-set-ask', params: { name: before.name, plugin: input.plugin, level: input.level } },
          apply: () => apply(ctx, domain, before.id, actor, () => lifecycleFor(ctx, actor).update({
            residentId: before.id, expectedRevision: before.charterRevision, pluginPermissions: next,
          })),
          inverse: () => ({ action: 'setAccess', input: { agent: before.id, plugin: input.plugin, level: prior } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setAccessInput>>),
    workspace.registerAction('retireAgent', {
      authority: 'sensitive', actionClass: 'workforce', input: departInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (before.state === 'archived') throw invalid('agent.already-retired', { name: before.name })
        const recipient = recipientOf(ctx, actor, input.reassignTo, before.id)
        const held = holdingsOf(ctx, { kind: 'agent', resident: before.id })
        return {
          target: target(before.id, before.name),
          text: { key: 'people.agent-retired', params: { name: before.name } },
          ask: { key: 'people.agent-retire-ask', params: { name: before.name } },
          consequence: consequenceOf(held),
          bindings: bindingsOf(held, recipient),
          async apply() {
            const handed = await translate(() => handOver({ ctx, domain }, held, recipient))
            const outcome = await apply(ctx, domain, before.id, actor, () => lifecycleFor(ctx, actor).archive(before.id))
            return { ...outcome, patches: [...outcome.patches, ...handed] }
          },
          inverse: () => ({ action: 'restoreAgent', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof departInput>>),
    workspace.registerAction('restoreAgent', {
      authority: 'sensitive', actionClass: 'workforce', input: agentRefInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (before.state !== 'archived') throw invalid('agent.not-retired', { name: before.name })
        return {
          target: target(before.id, before.name),
          text: { key: 'people.agent-restored', params: { name: before.name } },
          ask: { key: 'people.agent-restore-ask', params: { name: before.name } },
          apply: () => apply(ctx, domain, before.id, actor, async () => {
            await lifecycleFor(ctx, actor).restore(before.id)
            await domain.transaction((tx) => { tx.table('purged').delete(before.id) })
          }),
          inverse: () => ({ action: 'retireAgent', input: { id: before.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof agentRefInput>>),
  ]
}

function registerMemberActions(ctx: PeopleContext, domain: PeopleDomain): Array<() => void> {
  const workspace = ctx.workspaceDomain
  const humanOnly = (actor: WorkspaceActor): void => { if (actor.kind === 'agent') throw invalid('people.human-only') }
  const ownMember = (id: string, actor: WorkspaceActor): WorkspaceEntity => {
    const entity = humanEntity(ctx, domain, actor.spaceId, id)
    if (entity === undefined) throw invalid('person.not-found', { id })
    return entity
  }
  const label = (entity: WorkspaceEntity): string => entity['name'] as string
  return [
    workspace.registerAction('inviteMember', {
      authority: 'sensitive', actionClass: 'workforce', input: inviteInput,
      plan(input, actor) {
        rejectUnsupported({ id: input.id })
        humanOnly(actor)
        requireManager(ctx, actor)
        const display = input.name ?? input.email.slice(0, input.email.indexOf('@'))
        // The member signs in with this password once; the invitation requires a replacement before the next sign-in.
        const password = randomBytes(12).toString('base64url')
        const minted = { id: input.email }
        return {
          // The principal id is minted by the Space registry; the activity row is written after apply and reads it here.
          get target() { return { kind: PERSON_KIND, id: EntityId(minted.id), label: display } },
          text: { key: 'people.member-invited', params: { name: display } },
          ask: { key: 'people.member-invite-ask', params: { name: display } },
          async apply() {
            const row = await translate(() => ctx.spaceRegistry.inviteMember(actor.spaceId, actor.id, display, 'member', password, input.email))
            minted.id = row.principalId
            const outcome = await apply(ctx, domain, minted.id, actor, () => domain.transaction((tx) => {
              tx.table('invitation').put(row.principalId, {
                principalId: row.principalId, email: input.email.toLowerCase(), state: 'invited', invitedBy: actor.id, invitedAt: Date.now(),
              })
            }))
            return { ...outcome, value: { id: minted.id, tempPassword: password } }
          },
          inverse: () => ({ action: 'removeMember', input: { id: minted.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof inviteInput>>),
    workspace.registerAction('acceptInvite', {
      authority: 'routine', actionClass: 'workforce', input: acceptInviteInput,
      plan(input, actor) {
        humanOnly(actor)
        if (actor.id !== input.id) requireManager(ctx, actor)
        const before = ownMember(input.id, actor)
        const row = domain.table('invitation').get(input.id)
        if (row?.state !== 'invited') throw invalid('invite.not-pending', { name: label(before) })
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: label(before) },
          text: { key: 'people.invite-accepted', params: { name: label(before) } },
          apply: () => apply(ctx, domain, input.id, actor, () => domain.transaction((tx) => {
            tx.table('invitation').put(input.id, { ...row, state: 'accepted', acceptedAt: Date.now() })
          })),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof acceptInviteInput>>),
    workspace.registerAction('removeMember', {
      authority: 'sensitive', actionClass: 'workforce', input: departInput,
      plan(input, actor) {
        humanOnly(actor)
        requireManager(ctx, actor)
        const before = ownMember(input.id, actor)
        const recipient = recipientOf(ctx, actor, input.reassignTo, input.id)
        const held = holdingsOf(ctx, { kind: 'human', principal: input.id })
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: label(before) },
          text: { key: 'people.member-removed', params: { name: label(before) } },
          ask: { key: 'people.member-remove-ask', params: { name: label(before) } },
          consequence: consequenceOf(held),
          bindings: bindingsOf(held, recipient),
          async apply() {
            await translate(() => ctx.spaceRegistry.removeMember(actor.spaceId, actor.id, input.id))
            await domain.transaction((tx) => { tx.table('invitation').delete(input.id) })
            const handed = await translate(() => handOver({ ctx, domain }, held, recipient ?? { kind: 'human', principal: actor.id }))
            const rev = await bump(domain, PERSON_KIND, input.id)
            return { value: input.id, patches: [dropPatch(PERSON_KIND, input.id, rev + 1), ...handed] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof departInput>>),
    workspace.registerAction('updateMember', {
      authority: 'routine', actionClass: 'workforce', input: updateMemberInput,
      plan(input, actor) {
        const { name: next, about, avatar, title, email, duties, ...rest } = input.patch
        rejectUnsupported(rest)
        requireManager(ctx, actor)
        const before = ownMember(input.id, actor)
        const profile = profilePatchOf({ about, avatar, title, email, duties })
        const priorFields = priorProfile(domain, input.id, profile)
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: next ?? label(before) },
          text: { key: 'people.member-updated', params: { name: next ?? label(before) } },
          apply: () => apply(ctx, domain, input.id, actor, async () => {
            if (next !== undefined) await ctx.spaceRegistry.setDisplayName(actor.spaceId, input.id, next)
            await writeProfile(domain, input.id, profile)
          }),
          inverse: () => ({ action: 'updateMember', input: { id: input.id, patch: { ...next === undefined ? {} : { name: label(before) }, ...priorFields } } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateMemberInput>>),
    workspace.registerAction('setMemberRole', {
      authority: 'routine', actionClass: 'workforce', input: setMemberRoleInput,
      plan(input, actor) {
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: PERSON_KIND, id: EntityId(input.id) })
        requireManager(ctx, actor)
        const before = ownMember(input.id, actor)
        const prior = SPACE_ROLE[before['role'] as 'admin' | 'member' | 'viewer']
        const held = before['spaceRole'] as MemberRecord['role']
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: label(before) },
          text: { key: 'people.member-role-set', params: { name: label(before), role: input.role } },
          apply: () => apply(ctx, domain, input.id, actor,
            () => ctx.spaceRegistry.setRole(actor.spaceId, actor.id, input.id, SPACE_ROLE[input.role])),
          inverse: () => ({ action: 'setMemberRole', input: { id: input.id, role: held === 'owner' ? 'admin' : labRole(prior) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setMemberRoleInput>>),
  ]
}

/**
 * Register the `person` kind and its member and agent actions.
 * @param ctx - Host services.
 * @param domain - the open people storage domain.
 * @param settings - configured default model and default autonomy.
 * @returns one disposer that removes every registration.
 */
export function registerPeople(ctx: PeopleContext, domain: PeopleDomain, settings: PeopleSettings): () => void {
  const disposers = [
    ctx.workspaceDomain.registerKind(PERSON_KIND, {
      list: (filter, actor) => {
        const page = listPeople(ctx, domain, filter, actor)
        return { ...page, items: page.items.map(entity => ({ ...entity, self: entity.id === actor.id })) }
      },
      get: (id, actor) => {
        const entity = personEntity(ctx, domain, id, actor.spaceId)
        return entity === undefined ? undefined : { ...entity, self: entity.id === actor.id }
      },
    }),
    ...registerAgentActions(ctx, domain, settings),
    ...registerMemberActions(ctx, domain),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

export { memberRef }
