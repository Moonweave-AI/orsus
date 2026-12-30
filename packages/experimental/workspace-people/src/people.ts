/**
 * The `person` kind (members and agents) and the member and agent actions of the people area.
 * @module @moonweaveai/orsus-experimental-workspace-people/people
 */

import { randomUUID } from 'node:crypto'
import type { HumanInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import { AGENT_APPROVAL_SECTION } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { RoleId, type MemberRef } from '@moonweaveai/orsus-experimental-org'
import {
  prioritizeProviders, resolvePluginPermissions, resolveResidentModel, resolveResidentModelAsync,
  ResidentId, type ResidentView,
} from '@moonweaveai/orsus-experimental-resident'
import {
  CAPABILITY_PLUGIN_MAP, capabilityOfPlugin, expandCapabilityPermissions,
  type AgentPluginPermission, type CreateAgentRequest, type PluginCatalog, type UpdateAgentRequest,
} from '@moonweaveai/orsus-experimental-resident-profile-controller'
import type { MemberRecord } from '@moonweaveai/orsus-space'
import {
  EntityId, type EntityFilter, type EntityPage, type EntityPatch, type EntitySummary, type SchemaKit,
  type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedKey, scopedTable, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { priorProfile, profileFields, profilePatchOf, writeProfile } from './profile.ts'
import {
  agentEnvironmentField, alignCharter, amendCharterEnvironment, charterEnvironmentToJson, DEFAULT_AGENT_PLUGIN_PERMS,
  defaultAutonomy, overrideOf,
} from './charterAutonomy.ts'
import { bindingsOf, consequenceOf, handOver, holdingsOf, transferHoldings } from './departure.ts'
import { rolePatches } from './orgEntities.ts'
import type { Catalog } from './plugins.ts'
import { syncSkillToResidentCharter } from './skills.ts'
import {
  PERSON_KIND, ROLE_KIND, SKILL_KIND, TEAM_KIND, autonomyField, bump, emailField, entityHref, extractHarnessDirective,
  forbidden, harnessIdField, humanTitle, invalid, memberRef, orderedPageOf, putPatch, putPatches, requireManager,
  resolveFromEntities, revOf, translate, withInFlightPerson,
  configuredResidentPresetId, storeProfileRow, type PeopleContext, type PeopleDomain, type PeopleSettings,
} from './support.ts'

const HUMAN_PRINCIPALS = new Set(['local-user', 'account'])
/** Lab roles of a member and the Space roles they stand for. */
const SPACE_ROLE = { admin: 'admin', member: 'member', viewer: 'guest', guest: 'guest' } as const
const LAB_LEVEL = { read: 'read', ask: 'ask', write: 'write' } as const

type LabLevel = 'off' | 'read' | 'ask' | 'write'

function profileSchemaFields(sk: SchemaKit) {
  return {
    about: sk.optional(sk.string({ max: 2000 })),
    avatar: sk.optional(sk.string({ max: 65536 })),
    title: sk.optional(sk.string({ max: 80 })),
    reportsTo: sk.optional(sk.nullable(sk.string({ max: 120 }))),
  }
}

function summarizePerson(entity: WorkspaceEntity): EntitySummary {
  const isAgent = entity['kind'] === 'agent'
  const title = humanTitle(entity['name'], String(entity.id), isAgent ? 'Agent' : 'Person')
  const jobTitle = typeof entity['title'] === 'string' && entity['title'].trim() !== '' ? entity['title'].trim() : undefined
  const email = typeof entity['email'] === 'string' && entity['email'].trim() !== '' ? entity['email'].trim() : undefined
  const role = typeof entity['role'] === 'string' && entity['role'].trim() !== '' ? entity['role'].trim() : undefined
  const subtitle = jobTitle ?? email ?? (isAgent ? undefined : role)
  const status = typeof entity['status'] === 'string' ? entity['status'] : undefined
  const statusTone = status === 'active'
    ? 'success'
    : status === 'invited'
      ? 'info'
      : status === 'paused' || status === 'waiting'
        ? 'warning'
        : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    badge: isAgent ? 'Agent' : (role ?? 'Member'),
    icon: isAgent ? 'agent' : 'person',
    statusTone,
    href: entityHref(PERSON_KIND, String(entity.id)),
  }
}

const labRole = (role: MemberRecord['role']): 'admin' | 'member' | 'viewer' => role === 'guest' ? 'viewer' : role === 'member' ? 'member' : 'admin'

/** First organization role the member currently holds within `spaceId`. */
function heldRole(ctx: PeopleContext, member: MemberRef, spaceId: string): string | undefined {
  for (const circle of ctx.org.circles(false, spaceId)) {
    if (circle.spaceId !== spaceId) continue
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

function validInboxSpaceId(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed !== undefined && trimmed !== '' && trimmed !== '$local' ? trimmed : undefined
}

function inboxItemAgentId(item: HumanInboxItem): string | undefined {
  if (item.from.kind === 'agent') return item.from.resident
  if ('agentId' in item && typeof item.agentId === 'string' && item.agentId.trim() !== '') {
    return item.agentId.trim()
  }
  return undefined
}

function inboxItemSpaceId(ctx: PeopleContext, item: HumanInboxItem): string | undefined {
  const direct = validInboxSpaceId(item.spaceId)
  if (direct !== undefined) return direct
  const reviewSpace = validInboxSpaceId(item.review?.spaceId)
  if (reviewSpace !== undefined) return reviewSpace
  const agentId = inboxItemAgentId(item)
  if (agentId !== undefined) {
    const residentSpace = validInboxSpaceId(ctx.residents.get(ResidentId(agentId))?.charter.personaPage.spaceId)
    if (residentSpace !== undefined) return residentSpace
  }
  return undefined
}

/** The organization page's waiting items are open approvals. A recorded agent-management decision is not one. */
function waitsForPerson(item: HumanInboxItem): boolean {
  return item.kind === 'approval' && item.section !== AGENT_APPROVAL_SECTION
}

/**
 * Open approvals an agent asked for in its own Space, including those a person set aside for later.
 * @param ctx - Host services.
 * @param resident - the agent.
 * @returns id, title, and creation time of each item, oldest first.
 */
function waitingOf(ctx: PeopleContext, resident: ResidentView): { id: string; title: string; at: number }[] {
  const spaceId = resident.charter.personaPage.spaceId
  const seen = new Map<string, { id: string; title: string; at: number }>()
  for (const member of ctx.spaceRegistry.listMembers(spaceId)) {
    for (const item of ctx.humanInbox.list(member.principalId, undefined, { limit: 200, states: ['open'] }).items) {
      const itemAgentId = inboxItemAgentId(item)
      if (itemAgentId !== resident.id) continue
      if (!waitsForPerson(item)) continue
      if (inboxItemSpaceId(ctx, item) !== spaceId) continue
      seen.set(item.id, { id: item.id, title: item.title, at: item.createdAt })
    }
  }
  return [...seen.values()].sort((a, b) => a.at - b.at)
}

/** Whether the agent has a computer of its own and whether it runs; undefined when it has none or none can be read. */
function computerOf(ctx: PeopleContext, resident: ResidentView): 'running' | 'stopped' | undefined {
  const host = ctx as { get(key: 'environments'): {
    list(): readonly { readonly owner: { readonly kind: string; readonly id: string }; readonly state: string }[]
  } | undefined }
  const own = host.get('environments')?.list()
    .filter(entry => entry.owner.kind === 'resident' && entry.owner.id === resident.id && entry.state !== 'destroyed') ?? []
  if (own.length === 0) return undefined
  return own.some(entry => entry.state === 'running') ? 'running' : 'stopped'
}

function agentEntity(ctx: PeopleContext, domain: PeopleDomain, resident: ResidentView, catalog?: Catalog): WorkspaceEntity {
  const spaceId = resident.charter.personaPage.spaceId
  const model = resident.charter.capabilities?.model
  const prompt = resident.charter.capabilities?.systemPrompt
  const skills = resident.charter.capabilities?.skills
  const environment = resident.charter.environment
  const roleId = heldRole(ctx, { kind: 'agent', resident: resident.id }, spaceId)
  const storedProfile = scopedTable(domain.table('profile'), spaceId).get(resident.id)
  const paused = ctx.get('duties')?.isPaused(resident.id) ?? storedProfile?.paused
  const computer = resident.state === 'archived' ? undefined : computerOf(ctx, resident)
  const waiting = resident.state === 'archived' ? [] : waitingOf(ctx, resident)
  const escalation = (resident.charter.escalation as readonly MemberRef[] | undefined)?.[0]
  const owner = escalation === undefined ? undefined : (escalation.kind === 'human' ? escalation.principal : escalation.resident)
  const createdBy = storedProfile?.createdBy ?? owner
  const retiredBy = resident.archivedBy?.principal
  const retiredAt = resident.archivedAt
  const rawPerms: Record<string, LabLevel> = resident.charter.capabilities === undefined
    ? {}
    : { ...resolvePluginPermissions(resident.charter.capabilities) }
  const basePerms: Record<string, string> = normalizeCapabilities(rawPerms, catalog, spaceId)
  if (storedProfile?.agentsPerm !== undefined) basePerms['agents'] = storedProfile.agentsPerm
  const projectedHarnessId = storedProfile?.harnessId ?? extractHarnessDirective(prompt)
  return {
    id: EntityId(resident.id),
    rev: revOf(domain, spaceId, PERSON_KIND, resident.id) + resident.charterRevision,
    kind: 'agent',
    ...profileFields(domain, spaceId, resident.id),
    ...projectedHarnessId === undefined ? {} : { harnessId: projectedHarnessId },
    autonomy: overrideOf(domain, spaceId, resident.id) ?? null,
    name: resident.name,
    status: resident.state === 'archived' ? 'retired' : 'active',
    frozen: ctx.get('residentControls')?.isResidentFrozen(resident.id) === true,
    perms: basePerms,
    ...model === undefined ? {} : { model },
    ...prompt === undefined ? {} : { prompt },
    ...skills === undefined || skills.length === 0 ? {} : { skills: [...skills] },
    ...environment === undefined ? {} : { environment: charterEnvironmentToJson(environment) },
    ...owner === undefined ? {} : { owner },
    ...createdBy === undefined ? {} : { createdBy, by: createdBy },
    ...retiredBy === undefined ? {} : { retiredBy },
    ...retiredAt === undefined ? {} : { retiredAt },
    ...paused === undefined ? {} : { paused },
    ...computer === undefined ? {} : { computer },
    ...roleId === undefined ? {} : { roleId },
    ...waiting.length === 0 ? {} : { waiting },
  }
}

/**
 * Finish an action that changed one person: advance its revision and serve the new row.
 * @param ctx - Host services.
 * @param domain - people storage domain.
 * @param spaceId - Space of the person.
 * @param id - person id.
 * @param catalog - live plugin catalog used to project the row.
 * @returns the action result with the person patch.
 */
export async function bumpedPersonResult(ctx: PeopleContext, domain: PeopleDomain, spaceId: string, id: string, catalog?: Catalog) {
  await bump(domain, spaceId, PERSON_KIND, id)
  return { value: id, patches: putPatches(PERSON_KIND, [personEntity(ctx, domain, id, spaceId, catalog)]) }
}

function removedHumanEntity(domain: PeopleDomain, spaceId: string, principalId: string): WorkspaceEntity | undefined {
  const removed = scopedTable(domain.table('removed'), spaceId).get(principalId)
  if (removed === undefined) return undefined
  return {
    id: EntityId(removed.principalId),
    rev: revOf(domain, spaceId, PERSON_KIND, removed.principalId) + 1,
    kind: 'human',
    name: removed.name,
    status: 'removed',
    ...removed.email === undefined ? {} : { email: removed.email },
    ...profileFields(domain, spaceId, removed.principalId),
    role: labRole(removed.role),
    admin: removed.role === 'owner' || removed.role === 'admin',
    spaceRole: removed.role,
    removedBy: removed.removedBy,
    removedAt: removed.removedAt,
  }
}

function hasActiveAccountOwner(ctx: PeopleContext, spaceId: string): boolean {
  return ctx.spaceRegistry.listMembers(spaceId).some(row =>
    row.role === 'owner' && ctx.spaceRegistry.getPrincipal(row.principalId)?.kind === 'account',
  )
}

function humanEntity(ctx: PeopleContext, domain: PeopleDomain, spaceId: string, principalId: string): WorkspaceEntity | undefined {
  const member = ctx.spaceRegistry.listMembers(spaceId).find(row => row.principalId === principalId)
  const principal = ctx.spaceRegistry.getPrincipal(principalId)
  if (member === undefined || principal === undefined || !HUMAN_PRINCIPALS.has(principal.kind)) {
    return removedHumanEntity(domain, spaceId, principalId)
  }
  if (principal.kind === 'local-user' && principalId.startsWith('local-owner-') && hasActiveAccountOwner(ctx, spaceId)) {
    return undefined
  }
  const roleId = heldRole(ctx, { kind: 'human', principal: principalId }, spaceId)
  const pendingInvite = ctx.spaceRegistry.getPendingInvitation(spaceId, principalId)
  const legacyInvitation = scopedTable(domain.table('invitation'), spaceId).get(principalId)
  const isPendingInvite = pendingInvite !== undefined || legacyInvitation?.state === 'invited'
  const storedProfile = scopedTable(domain.table('profile'), spaceId).get(principalId)
  const projectedProfile = profileFields(domain, spaceId, principalId)
  const email = principal.email
    ?? pendingInvite?.email
    ?? ctx.spaceRegistry.getInvitationEmail(spaceId, principalId)
    ?? (legacyInvitation?.email || undefined)
    ?? storedProfile?.email
  const inviteToken = pendingInvite?.inviteToken ?? (legacyInvitation?.state === 'invited' ? legacyInvitation.inviteToken : undefined)
  const handle = principal.handle ?? storedProfile?.handle
  const avatar = storedProfile?.avatar ?? principal.avatarUrl
  const providers = principal.providers !== undefined && principal.providers.length > 0
    ? [...principal.providers]
    : storedProfile?.providers !== undefined && storedProfile.providers.length > 0
      ? [...storedProfile.providers]
      : undefined
  return {
    id: EntityId(principalId),
    rev: revOf(domain, spaceId, PERSON_KIND, principalId) + 1,
    kind: 'human',
    name: principal.displayName,
    status: isPendingInvite ? 'invited' : 'active',
    ...projectedProfile,
    ...email === undefined ? {} : { email },
    ...handle === undefined ? {} : { handle },
    ...avatar === undefined ? {} : { avatar },
    ...providers === undefined ? {} : { providers },
    ...isPendingInvite && inviteToken !== undefined ? { inviteToken } : {},
    role: labRole(member.role),
    admin: member.role === 'owner' || member.role === 'admin',
    spaceRole: member.role,
    ...roleId === undefined ? {} : { roleId },
  }
}

/** Stamp `self`, and give a signed-in viewer the Sessions an approved edit request lets them act in. */
function withSelf(ctx: PeopleContext, entity: WorkspaceEntity, actor: WorkspaceActor): WorkspaceEntity {
  const isSelf = entity.id === actor.id
    && (actor.kind === 'human' ? entity['kind'] === 'human' && entity['status'] !== 'removed' : entity['kind'] === 'agent')
  if (!isSelf || entity['spaceRole'] !== 'guest') return { ...entity, self: isSelf }
  const grantedSessions = ctx.spaceRegistry.accessRequests(actor.spaceId)
    .filter(row => row.kind === 'session' && row.requesterId === actor.id
      && ctx.spaceRegistry.hasAccessGrant(actor.spaceId, 'session', row.pageId, actor.id))
    .map(row => row.pageId)
    .sort()
  return { ...entity, self: isSelf, grantedSessions }
}

/**
 * Read one person as the actor's Space holds it.
 * @param ctx - Host services.
 * @param domain - the people storage domain.
 * @param id - resident id or Space principal id.
 * @param spaceId - Space the person must belong to.
 * @param catalog - optional live plugin catalog used to project bundle/capability grant levels.
 * @param viewer - optional acting viewer used to stamp authoritative `self: true | false`.
 * @returns the entity, or undefined when no such person is in the Space.
 */
export function personEntity(
  ctx: PeopleContext, domain: PeopleDomain, id: string, spaceId: string, catalog?: Catalog, viewer?: WorkspaceActor,
): WorkspaceEntity | undefined {
  if (scopedTable(domain.table('purged'), spaceId).get(id) !== undefined) return undefined
  const resident = ctx.residents.get(ResidentId(id))
  const projected = resident !== undefined
    ? (resident.charter.personaPage.spaceId === spaceId ? agentEntity(ctx, domain, resident, catalog) : undefined)
    : humanEntity(ctx, domain, spaceId, id)
  if (projected === undefined) return undefined
  return viewer === undefined ? projected : withSelf(ctx, projected, viewer)
}

function listPeople(ctx: PeopleContext, domain: PeopleDomain, filter: EntityFilter, actor: WorkspaceActor, catalog?: Catalog): EntityPage {
  const kind = filter.where?.['kind']
  const purged = scopedTable(domain.table('purged'), actor.spaceId)
  const activeHumans = kind === 'agent' ? [] : ctx.spaceRegistry.listMembers(actor.spaceId)
    .filter(row => purged.get(row.principalId) === undefined)
    .map(row => humanEntity(ctx, domain, actor.spaceId, row.principalId))
    .filter((entity): entity is WorkspaceEntity => entity !== undefined)
  const activeIds = new Set(activeHumans.map(entity => entity.id))
  const removedHumans = kind === 'agent' ? [] : [...scopedTable(domain.table('removed'), actor.spaceId).entries()]
    .filter(([id]) => !activeIds.has(EntityId(id)) && purged.get(id) === undefined)
    .map(([id]) => removedHumanEntity(domain, actor.spaceId, id))
    .filter((entity): entity is WorkspaceEntity => entity !== undefined)
  const agents = kind === 'human' ? [] : ctx.residents.list()
    .filter(resident => resident.charter.personaPage.spaceId === actor.spaceId && purged.get(resident.id) === undefined)
    .map(resident => agentEntity(ctx, domain, resident, catalog))
  return orderedPageOf([...activeHumans, ...removedHumans, ...agents], filter)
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

const ACCESS_RANK: Readonly<Record<LabLevel, number>> = { off: 0, read: 1, ask: 2, write: 3 }

const CANONICAL_CAPABILITY_ALIASES: readonly string[] = [
  'files', 'content', 'terminal', 'shell', 'web', 'feeds', 'subagents', 'browser', 'cua-browser',
  'environments', 'deep-research', 'research-loop', 'verify-render', 'capability-catalog', 'calendar', 'skills', 'mcp',
  'integrations', 'workflow',
]

function normalizeCapabilities(raw: Readonly<Record<string, LabLevel>>, catalog?: Catalog, spaceId?: string): Record<string, LabLevel> {
  const out: Record<string, LabLevel> = {}
  const setMax = (key: string, lvl: LabLevel): void => {
    const prev = out[key]
    if (prev === undefined || ACCESS_RANK[lvl] > ACCESS_RANK[prev]) out[key] = lvl
  }
  for (const [plugin, lvl] of Object.entries(raw)) {
    setMax(plugin, lvl)
    const primary = capabilityOfPlugin(plugin)
    if (primary !== undefined) setMax(primary, lvl)
    for (const alias of CANONICAL_CAPABILITY_ALIASES) {
      const targets = CAPABILITY_PLUGIN_MAP[alias]
      if (targets !== undefined && targets.includes(plugin)) {
        setMax(alias, lvl)
      }
    }
    if (plugin === 'shell') setMax('terminal', lvl)
    if (plugin === 'terminal') setMax('shell', lvl)
  }
  for (const entry of catalog?.grantableEntries(spaceId) ?? []) {
    for (const target of entry.targets) {
      const lvl = raw[target]
      if (lvl !== undefined) setMax(entry.id, lvl)
    }
  }
  return out
}

function actorPluginRank(ctx: PeopleContext, domain: PeopleDomain, actor: WorkspaceActor, plugin: string, catalog?: Catalog): number {
  if (plugin === 'agents') {
    const held: LabLevel = scopedTable(domain.table('profile'), actor.spaceId).get(actor.id)?.agentsPerm ?? 'off'
    return ACCESS_RANK[held]
  }
  const self = ctx.residents.get(ResidentId(actor.id))
  const raw = self?.charter.capabilities === undefined ? {} : resolvePluginPermissions(self.charter.capabilities)
  const normalized = normalizeCapabilities(raw, catalog, actor.spaceId)
  const level: LabLevel = raw[plugin] ?? normalized[plugin] ?? normalized[capabilityOfPlugin(plugin) ?? ''] ?? 'off'
  return ACCESS_RANK[level]
}

interface HostAgentPresetsFace {
  compositionInventory?: () => Promise<readonly { readonly id?: unknown; readonly broken?: unknown }[]>
  acquireScope?: (id?: string) => Promise<{ readonly key: unknown } & AsyncDisposable>
}

interface HostToolsFace {
  schemas?: (scopeKey?: unknown) => readonly { readonly name?: unknown }[]
  get?: (name: string, scopeKey?: unknown) => unknown
  attestedEffect?: (definition: unknown) => unknown
}

/**
 * Clamp requested plugin permissions against the Host's live grantable plugin catalog when `agentPresets`
 * and `tools` are mounted. MCP server grants (`mcp:*`) are preserved verbatim; for host plugins, each level
 * is clamped to the highest offered permission not exceeding the request so read-only plugins never reject
 * higher access toggles.
 */
async function clampPluginPermissionsToHost(
  ctx: PeopleContext,
  requested: Readonly<Record<string, AgentPluginPermission>>,
  held: Readonly<Record<string, AgentPluginPermission>> = {},
): Promise<Record<string, AgentPluginPermission>> {
  const rawPresets: unknown = ctx.get('agentPresets' as string)
  const rawTools: unknown = ctx.get('tools' as string)
  if (typeof rawPresets !== 'object' || rawPresets === null || typeof rawTools !== 'object' || rawTools === null) {
    return { ...requested }
  }
  const presets = rawPresets as HostAgentPresetsFace
  const tools = rawTools as HostToolsFace
  if (
    typeof presets.compositionInventory !== 'function'
    || typeof presets.acquireScope !== 'function'
    || typeof tools.schemas !== 'function'
    || typeof tools.get !== 'function'
    || typeof tools.attestedEffect !== 'function'
  ) {
    return { ...requested }
  }

  const presetId = configuredResidentPresetId(ctx)
  const preset = (await presets.compositionInventory()).find(entry => entry.id === presetId)
  if (preset === undefined || preset.broken !== undefined) {
    return { ...requested }
  }

  const attested = new Map<string, { hasRead: boolean; hasWrite: boolean }>()
  const recordAttestedTool = (name: string, scopeKey?: unknown): void => {
    const definition = tools.get?.(name, scopeKey)
    if (definition === undefined) return
    const attestation = tools.attestedEffect?.(definition)
    if (typeof attestation !== 'object' || attestation === null) return
    if ('intrinsic' in attestation && attestation.intrinsic === true) return
    const plugin = 'plugin' in attestation && typeof attestation.plugin === 'string' ? attestation.plugin : undefined
    if (plugin === undefined || plugin === '') return
    const effect = 'effect' in attestation && typeof attestation.effect === 'string' ? attestation.effect : undefined
    const flags = attested.get(plugin) ?? { hasRead: false, hasWrite: false }
    if (effect !== 'write') flags.hasRead = true
    if (effect !== 'read') flags.hasWrite = true
    attested.set(plugin, flags)
  }
  {
    await using scope = await presets.acquireScope(presetId)
    const seenNames = new Set<string>()
    for (const schema of tools.schemas(scope.key)) {
      if (typeof schema.name !== 'string' || schema.name === '') continue
      seenNames.add(schema.name)
      recordAttestedTool(schema.name, scope.key)
    }
    for (const schema of tools.schemas()) {
      if (typeof schema.name !== 'string' || schema.name === '' || seenNames.has(schema.name)) continue
      seenNames.add(schema.name)
      recordAttestedTool(schema.name)
    }
  }
  const pm = ctx.get('pluginManager')
  const nonToolBundles = new Set<string>()
  if (pm !== undefined && typeof pm.listPluginTools === 'function') {
    for (const info of await Promise.resolve(pm.listPluginTools())) {
      if (info.plugin === undefined || info.plugin === '' || info.effect === 'unattested') continue
      const flags = attested.get(info.plugin) ?? { hasRead: false, hasWrite: false }
      if (info.effect !== 'write') flags.hasRead = true
      if (info.effect !== 'read') flags.hasWrite = true
      attested.set(info.plugin, flags)
    }
  }
  if (pm !== undefined && typeof pm.listBundles === 'function') {
    for (const bundle of await Promise.resolve(pm.listBundles())) {
      if (!bundle.installed && !bundle.enabled) continue
      const uiOnly = /client-ui|ui-only/i.test(bundle.name)
        || (bundle.rows.length > 0 && bundle.rows.every(row => /client-ui|ui-only/i.test(row.moduleName)))
      if (uiOnly) continue
      const isSkillOrPromptBundle = /(?:^|[-/])(?:skill|skills|prompt|prompts|pack|instructions)(?:$|[-/])/i.test(bundle.name)
        || bundle.rows.some(row => /(?:^|[-/])(?:skill|skills|prompt|prompts|pack|instructions)(?:$|[-/])/i.test(row.moduleName))
      if (isSkillOrPromptBundle) nonToolBundles.add(bundle.name)
    }
  }

  const offered = new Map<string, readonly AgentPluginPermission[]>()
  const plugins: PluginCatalog['plugins'][number][] = []
  for (const [id, flags] of attested) {
    const permissions: AgentPluginPermission[] = [
      ...flags.hasRead ? ['read' as const] : [],
      ...flags.hasWrite ? ['ask' as const, 'write' as const] : [],
    ]
    if (permissions.length === 0) continue
    offered.set(id, permissions)
    plugins.push({
      id,
      kind: 'host',
      label: id,
      readTools: [],
      writeTools: [],
      permissions,
      risky: flags.hasWrite,
      dataDestinations: [],
    })
  }

  const catalog: PluginCatalog = { presetId, plugins, unavailable: [], presets: [] }
  const expanded = expandCapabilityPermissions(requested, catalog)
  const resolved: Record<string, AgentPluginPermission> = {}
  for (const [pluginId, requestedPerm] of Object.entries(expanded)) {
    if (pluginId.startsWith('mcp:')) {
      resolved[pluginId] = requestedPerm
      continue
    }
    const available = offered.get(pluginId)
    if (available === undefined) {
      if (nonToolBundles.has(pluginId)) {
        resolved[pluginId] = requestedPerm
        continue
      }
      const kept = held[pluginId]
      if (kept !== undefined) {
        resolved[pluginId] = ACCESS_RANK[requestedPerm] <= ACCESS_RANK[kept] ? requestedPerm : kept
      }
      continue
    }
    const maxRank = ACCESS_RANK[requestedPerm]
    let chosen: AgentPluginPermission | undefined
    for (const candidate of available) {
      if (ACCESS_RANK[candidate] <= maxRank && (chosen === undefined || ACCESS_RANK[candidate] > ACCESS_RANK[chosen])) {
        chosen = candidate
      }
    }
    resolved[pluginId] = chosen ?? requestedPerm
  }
  return resolved
}

/**
 * Resolve {@link DEFAULT_AGENT_PLUGIN_PERMS} against the Host's live grantable plugin catalog when `agentPresets`
 * and `tools` are mounted. Unmounted/unoffered plugins are omitted and each granted level is clamped to the highest
 * permission the Host offers for that plugin without exceeding the default request.
 */
async function resolveDefaultPluginPermissions(ctx: PeopleContext): Promise<Record<string, AgentPluginPermission>> {
  return await clampPluginPermissionsToHost(ctx, DEFAULT_AGENT_PLUGIN_PERMS)
}

function pluginPermissions(
  perms: Readonly<Record<string, LabLevel>> | undefined,
  actorKind: WorkspaceActor['kind'] = 'human',
): Record<string, AgentPluginPermission> {
  if (perms === undefined || Object.keys(perms).length === 0) {
    return actorKind === 'human' ? { ...DEFAULT_AGENT_PLUGIN_PERMS } : {}
  }
  return Object.fromEntries(Object.entries(perms).flatMap(([plugin, held]) => held === 'off' || plugin === 'agents' ? [] : [[plugin, LAB_LEVEL[held]] as const]))
}

function spaceManagerId(ctx: PeopleContext, actor: WorkspaceActor): string {
  if (actor.kind === 'human') return actor.id
  const active = ctx.spaceRegistry.listMembers(actor.spaceId).filter(row => row.status === 'active')
  const rawBinding: unknown = (ctx as { get?(key: string): unknown }).get?.('localOrganizationSpace')
  if (typeof rawBinding === 'object' && rawBinding !== null && 'readOwner' in rawBinding && typeof rawBinding.readOwner === 'function') {
    const bound = (rawBinding as { readOwner(): { readonly spaceId?: string; readonly principalId?: string } | undefined }).readOwner()
    if (bound?.spaceId === actor.spaceId && typeof bound.principalId === 'string'
      && active.some(row => row.principalId === bound.principalId)) {
      return bound.principalId
    }
  }
  const owners = active.filter(row => row.role === 'owner')
  const accountOwner = owners.find(row => ctx.spaceRegistry.getPrincipal(row.principalId)?.kind === 'account')
  if (accountOwner !== undefined) return accountOwner.principalId
  const manager = owners[0] ?? active.find(row => row.role === 'admin')
  if (manager === undefined) throw invalid('people.manager-only')
  return manager.principalId
}

function requireAssignableRole(ctx: PeopleContext, roleId: string, spaceId: string): void {
  const role = ctx.org.role(RoleId(roleId))
  const circle = role === undefined ? undefined : ctx.org.circle(role.circleId, false, spaceId)
  if (role === undefined || circle === undefined || circle.spaceId !== spaceId || circle.coordinatorRole === role.id) {
    throw invalid('role.not-found', { id: roleId })
  }
}

async function setHeldRole(
  ctx: PeopleContext, domain: PeopleDomain, spaceId: string, member: MemberRef, priorRoleId: string | undefined, nextRoleId: string | null,
): Promise<EntityPatch[]> {
  const touched: RoleId[] = []
  if (priorRoleId !== undefined && priorRoleId !== nextRoleId) {
    await ctx.org.endAssignment(RoleId(priorRoleId))
    touched.push(RoleId(priorRoleId))
  }
  if (nextRoleId !== null && nextRoleId !== priorRoleId) {
    const current = ctx.org.assignments(RoleId(nextRoleId)).find(row => row.until === undefined)
    if (current !== undefined) await ctx.org.handoffAssignment(current, member)
    else await ctx.org.assign(RoleId(nextRoleId), member)
    touched.push(RoleId(nextRoleId))
  }
  return touched.length === 0 ? [] : await rolePatches({ ctx, domain }, spaceId, touched)
}

function sameName(ctx: PeopleContext, actor: WorkspaceActor, candidate: string, except?: string): boolean {
  const wanted = candidate.trim().toLowerCase()
  return ctx.residents.list().some(resident => resident.id !== except && resident.state === 'active'
    && resident.charter.personaPage.spaceId === actor.spaceId && resident.name.trim().toLowerCase() === wanted)
}

async function apply(
  ctx: PeopleContext, domain: PeopleDomain, id: string, actor: WorkspaceActor, run: () => Promise<unknown>,
  catalog?: Catalog, inFlightPersons?: Set<string>,
): Promise<{ readonly value: JsonValue; readonly patches: ReturnType<typeof putPatch>[] }> {
  return await withInFlightPerson(inFlightPersons, actor.spaceId, id, async () => {
    await translate(run)
    await bump(domain, actor.spaceId, PERSON_KIND, id)
    const entity = personEntity(ctx, domain, id, actor.spaceId, catalog)
    return { value: id, patches: putPatches(PERSON_KIND, [entity]) }
  })
}

/** Resolve the member who takes a departing person's objectives; absent when the caller named none. */
function recipientOf(
  ctx: PeopleContext, actor: WorkspaceActor, reassignTo: string | null | undefined, leaving: string,
): MemberRef | undefined {
  if (reassignTo === undefined || reassignTo === null) return undefined
  if (reassignTo === leaving) throw invalid('person.reassign-self')
  return memberRef(ctx, actor, reassignTo)
}

interface HostLlmFace {
  listProviders?: () => readonly {
    readonly id?: unknown
    readonly defaultModel?: unknown
    readonly models?: readonly { readonly id?: unknown }[]
  }[]
  listModels?: (provider: string) => Promise<readonly { readonly id?: unknown }[]>
}

function llmFromHost(ctx: PeopleContext): HostLlmFace | undefined {
  const raw: unknown = ctx.get('llm' as string)
  return typeof raw === 'object' && raw !== null ? raw : undefined
}

function defaultModelFromHost(ctx: PeopleContext): string | undefined {
  const llm = llmFromHost(ctx)
  if (llm !== undefined) {
    const resolved = resolveResidentModel(ctx)
    if (resolved !== undefined) return `${resolved.provider}/${resolved.model}`
    if (typeof llm.listProviders === 'function') {
      const providers = llm.listProviders().filter(
        (entry): entry is {
          readonly id: string
          readonly defaultModel?: unknown
          readonly models?: readonly { readonly id?: unknown }[]
        } => (
          typeof entry.id === 'string' && entry.id.trim() !== ''
        ),
      )
      const ordered = prioritizeProviders(providers.map(entry => ({ id: entry.id.trim(), name: entry.id.trim() })))
      const byId = new Map(providers.map(entry => [entry.id.trim(), entry] as const))
      for (const providerInfo of ordered) {
        const provider = byId.get(providerInfo.id)
        if (provider === undefined) continue
        if (typeof provider.defaultModel === 'string' && provider.defaultModel.trim() !== '') {
          return `${providerInfo.id}/${provider.defaultModel.trim()}`
        }
        const firstModel = provider.models?.find(entry => typeof entry.id === 'string' && entry.id.trim() !== '')
        if (firstModel !== undefined && typeof firstModel.id === 'string') {
          return `${providerInfo.id}/${firstModel.id.trim()}`
        }
      }
    }
    return undefined
  }
  const raw: unknown = ctx.get('agentDefaultModel' as string)
  if (typeof raw === 'object' && raw !== null && 'currentSelection' in raw && typeof raw.currentSelection === 'function') {
    const selection: unknown = (raw as { currentSelection(): unknown }).currentSelection()
    if (typeof selection === 'object' && selection !== null) {
      const provider = 'provider' in selection && typeof selection.provider === 'string' ? selection.provider.trim() : ''
      const model = 'model' in selection && typeof selection.model === 'string' ? selection.model.trim() : ''
      if (provider !== '' && model !== '') return `${provider}/${model}`
    }
  }
  return undefined
}

function hasConfiguredLlmProvider(ctx: PeopleContext): boolean {
  const llm = llmFromHost(ctx)
  return llm !== undefined && typeof llm.listProviders === 'function' && llm.listProviders().length > 0
}

async function firstAvailableLlmModel(ctx: PeopleContext): Promise<string | undefined> {
  const llm = llmFromHost(ctx)
  if (llm !== undefined && typeof llm.listModels === 'function') {
    try {
      const resolved = await resolveResidentModelAsync(ctx)
      return `${resolved.provider}/${resolved.model}`
    } catch (_error: unknown) {
      // Fall through to synchronous provider inspection when live discovery cannot resolve a model.
    }
  }
  const syncModel = defaultModelFromHost(ctx)
  if (syncModel !== undefined) return syncModel
  if (llm === undefined || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return undefined
  const providers = llm.listProviders().filter(
    (entry): entry is { readonly id: string } => typeof entry.id === 'string' && entry.id.trim() !== '',
  )
  for (const provider of prioritizeProviders(providers.map(entry => ({ id: entry.id.trim(), name: entry.id.trim() })))) {
    try {
      const models = await llm.listModels(provider.id)
      const first = models.find(entry => typeof entry.id === 'string' && entry.id.trim() !== '')
      if (first !== undefined && typeof first.id === 'string') return `${provider.id}/${first.id.trim()}`
    } catch (_error: unknown) {
      // Try the next configured provider when one provider's model listing fails.
    }
  }
  return undefined
}

function registerAgentActions(
  ctx: PeopleContext, domain: PeopleDomain, settings: PeopleSettings, catalog?: Catalog, inFlightPersons?: Set<string>,
): Array<() => void> {
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const agentNameField = sk.string({ trim: true, min: 1, max: 40 })
  const levelField = sk.enum(['off', 'read', 'ask', 'write'] as const)
  const agentIdField = sk.entityRef(PERSON_KIND, { aliases: ['agent', 'agentId', 'personId'] })
  const profileFieldsInput = profileSchemaFields(sk)
  const createAgentInput = sk.object({
    name: agentNameField,
    id: sk.optional(sk.string({ min: 1 })),
    roleId: sk.optional(sk.entityRef(ROLE_KIND)),
    role: sk.optional(sk.string({ max: 80 })),
    model: sk.optional(sk.string()),
    prompt: sk.optional(sk.string()),
    harnessId: sk.optional(sk.nullable(harnessIdField({ allowEmpty: true, aliases: ['harness'] }))),
    perms: sk.optional(sk.record(levelField)),
    ...profileFieldsInput,
    autonomy: sk.optional(autonomyField()),
  })
  const renameAgentInput = sk.object({ id: agentIdField, name: agentNameField })
  const copyAgentInput = sk.object({
    sourceId: sk.entityRef(PERSON_KIND, { aliases: ['from', 'id', 'agentId'] }),
    name: agentNameField,
    id: sk.optional(sk.string({ min: 1 })),
  })
  const updateAgentInput = sk.patchEnvelope(
    { id: agentIdField },
    {
      model: sk.optional(sk.string({ min: 1 })),
      prompt: sk.optional(sk.string()),
      harnessId: sk.optional(sk.nullable(harnessIdField({ allowEmpty: true, aliases: ['harness'] }))),
      name: sk.optional(agentNameField),
      ...profileFieldsInput,
      roleId: sk.optional(sk.nullable(sk.entityRef(ROLE_KIND))),
      paused: sk.optional(sk.boolean()),
    },
  )
  const saveAgentProfileInput = sk.object({
    id: agentIdField,
    name: sk.optional(agentNameField),
    model: sk.optional(sk.string({ min: 1 })),
    prompt: sk.optional(sk.string()),
    harnessId: sk.optional(sk.nullable(harnessIdField({ allowEmpty: true, aliases: ['harness'] }))),
    role: sk.optional(sk.string({ max: 80 })),
    roleId: sk.optional(sk.nullable(sk.entityRef(ROLE_KIND))),
    skills: sk.optional(sk.array(sk.string({ trim: true, min: 1, max: 120 }), { max: 100 })),
    autonomy: sk.optional(sk.nullable(autonomyField({ aliases: ['mode', 'level'] }))),
    environment: sk.optional(agentEnvironmentField()),
    paused: sk.optional(sk.boolean()),
    ...profileFieldsInput,
  })
  const setAgentHarnessInput = sk.object({
    agent: sk.entityRef(PERSON_KIND, { aliases: ['agentId', 'id'] }),
    harnessId: sk.nullable(harnessIdField({ allowEmpty: true, aliases: ['harness'] })),
  })
  const setAccessInput = sk.object({
    agent: sk.entityRef(PERSON_KIND, { aliases: ['agentId', 'id'] }),
    plugin: sk.entityRef('plugin', { aliases: ['pluginId', 'capability'] }),
    level: levelField,
  })
  const agentRefInput = sk.object({ id: agentIdField })
  const departInput = sk.object({
    id: agentIdField,
    reassignTo: sk.optional(sk.nullable(sk.entityRef(PERSON_KIND))),
  })
  const handoffInput = sk.object({
    from: sk.entityRef(PERSON_KIND, { aliases: ['fromId'] }),
    to: sk.entityRef(PERSON_KIND, { aliases: ['toId'] }),
    roles: sk.optional(sk.array(sk.entityRef(ROLE_KIND))),
    teams: sk.optional(sk.array(sk.entityRef(TEAM_KIND))),
    objectives: sk.optional(sk.array(sk.entityRef('goal'))),
  })
  const target = (id: string, label: string) => ({ kind: PERSON_KIND, id: EntityId(id), label })
  const planResidentCreate = (
    actor: WorkspaceActor,
    baseRequest: { readonly requestId: string; readonly name: string; readonly systemPrompt: string; readonly pluginPermissions: CreateAgentRequest['pluginPermissions'] },
    buildRequest: () => Promise<CreateAgentRequest>,
    finalizeProfile: (createdId: string) => Promise<{ readonly value: JsonValue; readonly patches: EntityPatch[] }>,
  ) => {
    const minted = { id: baseRequest.requestId }
    return {
      // The id is minted by the lifecycle; the activity row is written after apply and reads it here.
      get target() { return { kind: PERSON_KIND, id: EntityId(minted.id), label: baseRequest.name } },
      text: { key: 'people.agent-created', params: { name: baseRequest.name } },
      ask: { key: 'people.agent-create-ask', params: { name: baseRequest.name } },
      async apply() {
        const request = await buildRequest()
        const createKey = scopedKey(actor.spaceId, `__creating__:${baseRequest.requestId}`)
        inFlightPersons?.add(createKey)
        let personKey: string | undefined
        try {
          const result = await translate(() => lifecycleFor(ctx, actor).create(request))
          minted.id = result.residentId
          personKey = scopedKey(actor.spaceId, minted.id)
          inFlightPersons?.add(personKey)
        } finally {
          inFlightPersons?.delete(createKey)
        }
        try {
          return await finalizeProfile(minted.id)
        } finally {
          inFlightPersons?.delete(personKey)
        }
      },
      inverse: () => ({ action: 'retireAgent', input: { id: minted.id } }),
    }
  }
  return [
    workspace.registerAction('createAgent', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Create a resident AI agent in the Space with model, prompt, permissions, and optional role.',
      input: createAgentInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        // An agent creator may not hand out autonomy it cannot approve or plugin levels above its own.
        if (actor.kind === 'agent' && input.autonomy !== undefined) throw forbidden('access.exceed-creator', { kind: PERSON_KIND, id: EntityId(input.name), label: input.name })
        if (actor.kind === 'agent' && input.perms !== undefined) {
          for (const [plugin, level] of Object.entries(input.perms)) {
            if (ACCESS_RANK[level] > actorPluginRank(ctx, domain, actor, plugin, catalog)) {
              throw forbidden('access.exceed-creator', { kind: PERSON_KIND, id: EntityId(input.name), label: input.name })
            }
          }
        }
        const agentsPerm = input.perms?.['agents']
        const resolvedTitle = input.title ?? input.role
        const resolvedHarnessId = input.harnessId !== undefined
          ? (input.harnessId === null || input.harnessId === '' ? undefined : input.harnessId)
          : extractHarnessDirective(input.prompt)
        const profile = {
          ...profilePatchOf({
            about: input.about,
            avatar: input.avatar,
            ...(resolvedTitle === undefined ? {} : { title: resolvedTitle }),
            ...(input.reportsTo === undefined ? {} : { reportsTo: input.reportsTo ?? undefined }),
            ...(resolvedHarnessId === undefined ? {} : { harnessId: resolvedHarnessId }),
          }),
          createdBy: actor.id,
          ...input.autonomy === undefined ? {} : { autonomy: input.autonomy },
          ...agentsPerm === undefined || agentsPerm === 'off' ? {} : { agentsPerm: LAB_LEVEL[agentsPerm] },
        }
        const explicitModel = input.model?.trim()
        const configuredModel = settings.defaultAgentModel.trim()
        const model = (explicitModel !== undefined && explicitModel !== '' ? explicitModel : undefined)
          ?? (configuredModel !== '' ? configuredModel : undefined)
          ?? defaultModelFromHost(ctx)
        if (model === undefined && !hasConfiguredLlmProvider(ctx)) throw invalid('agent.model-required')
        if (sameName(ctx, actor, input.name)) throw invalid('agent.name-taken', { name: input.name })
        const assignRoleId = actor.kind === 'human' ? input.roleId : undefined
        if (assignRoleId !== undefined) requireAssignableRole(ctx, assignRoleId, actor.spaceId)
        const hasExplicitPerms = input.perms !== undefined && Object.keys(input.perms).length > 0
        const baseRequest = {
          requestId: input.id ?? randomUUID(), name: input.name, systemPrompt: input.prompt ?? '',
          pluginPermissions: pluginPermissions(input.perms, actor.kind),
        }
        return planResidentCreate(
          actor, baseRequest,
          async () => {
            const resolvedModel = model ?? await firstAvailableLlmModel(ctx)
            if (resolvedModel === undefined) throw invalid('agent.model-required')
            const resolvedPermissions = actor.kind === 'human' && !hasExplicitPerms
              ? await resolveDefaultPluginPermissions(ctx)
              : baseRequest.pluginPermissions
            return { ...baseRequest, model: resolvedModel, pluginPermissions: resolvedPermissions }
          },
          async (createdId) => {
            let rolePatchList: EntityPatch[] = []
            const outcome = await apply(ctx, domain, createdId, actor, async () => {
              await writeProfile(domain, actor.spaceId, createdId, profile)
              if (assignRoleId !== undefined) {
                rolePatchList = await setHeldRole(ctx, domain, actor.spaceId, { kind: 'agent', resident: ResidentId(createdId) }, undefined, assignRoleId)
              }
              const created = ctx.residents.get(ResidentId(createdId)) as ResidentView
              await alignCharter(ctx, created, input.autonomy ?? defaultAutonomy(domain, actor.spaceId, settings.defaultAutonomy), actor)
            }, catalog, inFlightPersons)
            return { ...outcome, patches: [...outcome.patches, ...rolePatchList] }
          },
        )
      },
    }),
    workspace.registerAction('renameAgent', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Rename an active resident AI agent.',
      input: renameAgentInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (sameName(ctx, actor, input.name, before.id)) throw invalid('agent.name-taken', { name: input.name })
        return {
          target: target(before.id, input.name),
          text: { key: 'people.agent-renamed', params: { from: before.name, to: input.name } },
          apply: () => apply(ctx, domain, before.id, actor, () => {
            const current = ownAgent(ctx, before.id, actor)
            return lifecycleFor(ctx, actor).update({
              residentId: current.id, expectedRevision: current.charterRevision, name: input.name,
            })
          }, catalog, inFlightPersons),
          inverse: () => ({ action: 'renameAgent', input: { id: before.id, name: before.name } }),
        }
      },
    }),
    workspace.registerAction('updateAgent', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Update an agent profile, model, system prompt, role, or paused status.',
      input: updateAgentInput,
      plan(input, actor) {
        const { model, prompt, harnessId, name: next, about, avatar, title, reportsTo, roleId, paused } = input.patch
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (next !== undefined && sameName(ctx, actor, next, before.id)) throw invalid('agent.name-taken', { name: next })
        if (paused !== undefined && before.state === 'archived') throw invalid('agent.already-retired', { name: before.name })
        if (roleId !== undefined && roleId !== null) requireAssignableRole(ctx, roleId, actor.spaceId)
        const prior = before.charter.capabilities
        const priorRoleId = heldRole(ctx, { kind: 'agent', resident: before.id }, actor.spaceId)
        const priorProfileRow = scopedTable(domain.table('profile'), actor.spaceId).get(before.id)
        const priorPaused = ctx.get('duties')?.isPaused(before.id) ?? priorProfileRow?.paused ?? false
        const resolvedHarnessPatch = harnessId !== undefined
          ? (harnessId === null ? '' : harnessId)
          : extractHarnessDirective(prompt)
        const profile = profilePatchOf({
          about, avatar, title,
          ...(reportsTo === undefined ? {} : { reportsTo: reportsTo ?? undefined }),
          ...(resolvedHarnessPatch === undefined ? {} : { harnessId: resolvedHarnessPatch }),
        })
        const charter = model !== undefined || prompt !== undefined || next !== undefined
        const priorFields = priorProfile(domain, actor.spaceId, before.id, profile)
        return {
          ...prompt === undefined ? {} : { authority: 'sensitive' as const, ask: { key: 'persona.edit', params: { name: before.name } } },
          target: target(before.id, next ?? before.name),
          text: { key: 'people.agent-updated', params: { name: next ?? before.name } },
          async apply() {
            let rolePatchList: EntityPatch[] = []
            const outcome = await apply(ctx, domain, before.id, actor, async () => {
              if (charter) {
                const current = ownAgent(ctx, before.id, actor)
                await lifecycleFor(ctx, actor).update({
                  residentId: current.id, expectedRevision: current.charterRevision,
                  ...model === undefined ? {} : { model },
                  ...prompt === undefined ? {} : { systemPrompt: prompt },
                  ...next === undefined ? {} : { name: next },
                })
              }
              if (roleId !== undefined) {
                rolePatchList = await setHeldRole(ctx, domain, actor.spaceId, { kind: 'agent', resident: before.id }, priorRoleId, roleId)
              }
              if (paused !== undefined) {
                const dutiesService = ctx.get('duties')
                if (dutiesService !== undefined) {
                  const approver = { kind: 'human' as const, principal: spaceManagerId(ctx, actor) }
                  if (paused) await dutiesService.pause(before.id, 'Paused via workspace', approver)
                  else await dutiesService.resume(before.id, approver)
                }
              }
              await writeProfile(domain, actor.spaceId, before.id, { ...profile, ...paused === undefined ? {} : { paused } })
            }, catalog, inFlightPersons)
            return { ...outcome, patches: [...outcome.patches, ...rolePatchList] }
          },
          inverse: () => ({
            action: 'updateAgent',
            input: {
              id: before.id,
              patch: {
                ...model === undefined || prior?.model === undefined ? {} : { model: prior.model },
                ...prompt === undefined || prior?.systemPrompt === undefined ? {} : { prompt: prior.systemPrompt },
                ...next === undefined ? {} : { name: before.name },
                ...roleId === undefined ? {} : { roleId: priorRoleId ?? null },
                ...paused === undefined ? {} : { paused: priorPaused },
                ...priorFields,
              },
            },
          }),
        }
      },
    }),
    workspace.registerAction('saveAgentProfile', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Atomically save an agent profile including name, avatar, role, reportsTo, skills, prompt, autonomy, and environment.',
      input: saveAgentProfileInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (input.name !== undefined && sameName(ctx, actor, input.name, before.id)) {
          throw invalid('agent.name-taken', { name: input.name })
        }
        if (input.paused !== undefined && before.state === 'archived') {
          throw invalid('agent.already-retired', { name: before.name })
        }
        if (input.roleId !== undefined && input.roleId !== null) {
          requireAssignableRole(ctx, input.roleId, actor.spaceId)
        }
        if (actor.kind === 'agent' && (input.autonomy !== undefined || input.environment !== undefined)) {
          throw forbidden('settings.agent-change', target(before.id, before.name))
        }
        const priorCaps = before.charter.capabilities
        const priorRoleId = heldRole(ctx, { kind: 'agent', resident: before.id }, actor.spaceId)
        const priorAutonomy = overrideOf(domain, actor.spaceId, before.id) ?? null
        const priorEnvironment = before.charter.environment ?? null
        const priorProfileRow = scopedTable(domain.table('profile'), actor.spaceId).get(before.id)
        const priorHarnessId = priorProfileRow?.harnessId ?? null
        const priorPaused = ctx.get('duties')?.isPaused(before.id) ?? priorProfileRow?.paused ?? false
        const effectiveTitle = input.title ?? input.role
        const promptDirectiveHarness = input.harnessId === undefined ? extractHarnessDirective(input.prompt) : undefined
        const effectiveHarnessId = input.harnessId !== undefined
          ? (input.harnessId === null || input.harnessId === '' ? null : input.harnessId)
          : promptDirectiveHarness
        const profile = profilePatchOf({
          about: input.about,
          avatar: input.avatar,
          title: effectiveTitle,
          ...(input.reportsTo === undefined ? {} : { reportsTo: input.reportsTo ?? undefined }),
        })
        const priorFields = priorProfile(domain, actor.spaceId, before.id, profile)
        const currentEffectiveAutonomy = priorAutonomy ?? defaultAutonomy(domain, actor.spaceId, settings.defaultAutonomy)
        const nextEffectiveAutonomy = input.autonomy === undefined
          ? currentEffectiveAutonomy
          : (input.autonomy ?? defaultAutonomy(domain, actor.spaceId, settings.defaultAutonomy))
        const raisingAutonomy = input.autonomy !== undefined && nextEffectiveAutonomy === 'full' && currentEffectiveAutonomy !== 'full'
        const charterUpdate = input.model !== undefined || input.prompt !== undefined || input.name !== undefined
        const priorSkills = priorCaps?.skills ? [...priorCaps.skills] : []
        return {
          ...(input.prompt !== undefined
            ? { authority: 'sensitive' as const, ask: { key: 'persona.edit', params: { name: before.name } } }
            : raisingAutonomy
              ? { authority: 'sensitive' as const }
              : {}),
          target: target(before.id, input.name ?? before.name),
          text: { key: 'people.agent-updated', params: { name: input.name ?? before.name } },
          async apply() {
            return await withInFlightPerson(inFlightPersons, actor.spaceId, before.id, async () => {
              let rolePatchList: EntityPatch[] = []
              const skillPatchList: EntityPatch[] = []
              await translate(async () => {
                if (charterUpdate) {
                  const current = ownAgent(ctx, before.id, actor)
                  await lifecycleFor(ctx, actor).update({
                    residentId: current.id,
                    expectedRevision: current.charterRevision,
                    ...(input.model === undefined ? {} : { model: input.model }),
                    ...(input.prompt === undefined ? {} : { systemPrompt: input.prompt }),
                    ...(input.name === undefined ? {} : { name: input.name }),
                  })
                }
                if (input.roleId !== undefined) {
                  rolePatchList = await setHeldRole(
                    ctx, domain, actor.spaceId, { kind: 'agent', resident: before.id }, priorRoleId, input.roleId,
                  )
                }
                if (input.paused !== undefined) {
                  const dutiesService = ctx.get('duties')
                  if (dutiesService !== undefined) {
                    const approver = { kind: 'human' as const, principal: spaceManagerId(ctx, actor) }
                    if (input.paused) await dutiesService.pause(before.id, 'Paused via workspace', approver)
                    else await dutiesService.resume(before.id, approver)
                  }
                }
                if (input.skills !== undefined) {
                  const wantedSkills = new Set(input.skills)
                  const touchedSkillIds: string[] = []
                  const activeSpaceResidents = ctx.residents.list()
                    .filter(r => r.state === 'active' && r.charter.personaPage.spaceId === actor.spaceId)
                    .map(r => r.id)
                  const skillsTable = scopedTable(domain.table('skill'), actor.spaceId)
                  for (const [skillId, row] of skillsTable.entries()) {
                    if (row.trashed === true) continue
                    const excluded = row.excludedAgents ?? []
                    const effective = row.on && !excluded.includes(before.id)
                      && (row.agents.length === 0 || row.agents.includes(before.id))
                    const want = wantedSkills.has(skillId)
                    if (effective !== want) touchedSkillIds.push(skillId)
                  }
                  if (touchedSkillIds.length > 0) {
                    await domain.transaction((tx) => {
                      const txSkills = scopedTxTable(tx.table('skill'), actor.spaceId)
                      for (const skillId of touchedSkillIds) {
                        const row = txSkills.get(skillId)
                        if (row === undefined) continue
                        const want = wantedSkills.has(skillId)
                        const priorExcluded = row.excludedAgents ?? []
                        let nextAgents: string[]
                        let nextExcluded: string[]
                        if (want) {
                          nextExcluded = priorExcluded.filter(agentId => agentId !== before.id)
                          nextAgents = row.agents.length > 0 ? [...new Set([...row.agents, before.id])] : []
                        } else {
                          nextAgents = row.agents.filter(agentId => agentId !== before.id)
                          if (row.agents.length > 0 && nextAgents.length === 0) {
                            const others = activeSpaceResidents.filter(id => !row.agents.includes(id))
                            nextExcluded = [...new Set([...priorExcluded, before.id, ...others])]
                          } else {
                            nextExcluded = [...new Set([...priorExcluded, before.id])]
                          }
                        }
                        const updatedRow = { ...row, agents: nextAgents, updatedAt: Date.now(), by: actor.id }
                        if (nextExcluded.length > 0) updatedRow.excludedAgents = nextExcluded
                        else delete updatedRow.excludedAgents
                        txSkills.put(skillId, updatedRow)
                      }
                    })
                    for (const skillId of touchedSkillIds) {
                      await bump(domain, actor.spaceId, SKILL_KIND, skillId)
                      const updatedSkill = ctx.workspaceDomain.get(SKILL_KIND, EntityId(skillId), actor)
                      if (updatedSkill !== undefined) skillPatchList.push(putPatch(SKILL_KIND, updatedSkill))
                    }
                  }
                  const currentSkills = new Set(ownAgent(ctx, before.id, actor).charter.capabilities?.skills ?? [])
                  const env = { ctx, domain, inFlightPersons }
                  for (const skillId of wantedSkills) {
                    if (!currentSkills.has(skillId)) {
                      await syncSkillToResidentCharter(env, actor, before.id, skillId, true)
                    }
                  }
                  for (const existing of currentSkills) {
                    if (!wantedSkills.has(existing)) {
                      await syncSkillToResidentCharter(env, actor, before.id, existing, false)
                    }
                  }
                }
                if (input.autonomy !== undefined) {
                  const current = ownAgent(ctx, before.id, actor)
                  await alignCharter(ctx, current, nextEffectiveAutonomy, actor)
                }
                if (input.environment !== undefined) {
                  const current = ownAgent(ctx, before.id, actor)
                  await amendCharterEnvironment(ctx, current, input.environment, actor)
                }
                await domain.transaction((tx) => {
                  const profiles = scopedTxTable(tx.table('profile'), actor.spaceId)
                  const base = { ...profiles.get(before.id), spaceId: actor.spaceId }
                  const patchEntries = Object.entries({
                    ...profile,
                    ...(input.paused === undefined ? {} : { paused: input.paused }),
                  })
                  const removedKeys = new Set(patchEntries.filter(([, value]) => value === undefined).map(([key]) => key))
                  const row = Object.fromEntries([
                    ...Object.entries(base).filter(([key]) => !removedKeys.has(key)),
                    ...patchEntries.filter(([, value]) => value !== undefined),
                  ]) as typeof base
                  if (input.autonomy !== undefined) {
                    if (input.autonomy === null) delete row.autonomy
                    else row.autonomy = input.autonomy
                  }
                  if (effectiveHarnessId !== undefined) {
                    if (effectiveHarnessId === null) delete row.harnessId
                    else row.harnessId = effectiveHarnessId
                  }
                  storeProfileRow(profiles, before.id, row)
                })
              })
              await bump(domain, actor.spaceId, PERSON_KIND, before.id)
              const entity = personEntity(ctx, domain, before.id, actor.spaceId, catalog)
              return {
                value: before.id,
                patches: [...putPatches(PERSON_KIND, [entity]), ...rolePatchList, ...skillPatchList],
              }
            })
          },
          inverse: () => ({
            action: 'saveAgentProfile',
            input: {
              id: before.id,
              ...(input.name === undefined ? {} : { name: before.name }),
              ...(input.model === undefined || priorCaps?.model === undefined ? {} : { model: priorCaps.model }),
              ...(input.prompt === undefined || priorCaps?.systemPrompt === undefined ? {} : { prompt: priorCaps.systemPrompt }),
              ...(effectiveHarnessId === undefined ? {} : { harnessId: priorHarnessId }),
              ...(input.roleId === undefined ? {} : { roleId: priorRoleId ?? null }),
              ...(input.skills === undefined ? {} : { skills: priorSkills }),
              ...(input.autonomy === undefined ? {} : { autonomy: priorAutonomy }),
              ...(input.environment === undefined
                ? {}
                : { environment: priorEnvironment === null ? null : charterEnvironmentToJson(priorEnvironment) }),
              ...(input.paused === undefined ? {} : { paused: priorPaused }),
              ...priorFields,
            },
          }),
        }
      },
    }),
    workspace.registerAction('setAgentHarness', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Set or clear an agent execution harness identifier (orsus, codex, claude-code, antigravity, gemini-cli, opencode).',
      input: setAgentHarnessInput,
      plan(input, actor) {
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: PERSON_KIND, id: EntityId(input.agent) })
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.agent, actor)
        if (before.state === 'archived') throw invalid('agent.is-retired', { name: before.name })
        const priorHarnessId = scopedTable(domain.table('profile'), actor.spaceId).get(before.id)?.harnessId ?? null
        const nextHarnessId = input.harnessId === null || input.harnessId === '' ? null : input.harnessId
        return {
          target: target(before.id, before.name),
          text: { key: 'people.agent-updated', params: { name: before.name } },
          async apply() {
            return await withInFlightPerson(inFlightPersons, actor.spaceId, before.id, async () => {
              await domain.transaction((tx) => {
                const profiles = scopedTxTable(tx.table('profile'), actor.spaceId)
                const row = { ...profiles.get(before.id), spaceId: actor.spaceId }
                if (nextHarnessId === null) delete row.harnessId
                else row.harnessId = nextHarnessId
                storeProfileRow(profiles, before.id, row)
              })
              return await bumpedPersonResult(ctx, domain, actor.spaceId, before.id, catalog)
            })
          },
          inverse: () => ({
            action: 'setAgentHarness',
            input: { agent: before.id, harnessId: priorHarnessId },
          }),
        }
      },
    }),
    workspace.registerAction('setAccess', {
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Set an agent permission level (off, read, ask, or write) for a plugin or capability.',
      input: setAccessInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.agent, actor)
        const rawHeld: Record<string, LabLevel> = before.charter.capabilities === undefined
          ? {}
          : { ...resolvePluginPermissions(before.charter.capabilities) }
        const normalizedHeld = normalizeCapabilities(rawHeld, catalog, actor.spaceId)
        const storedAgentsPerm = scopedTable(domain.table('profile'), actor.spaceId).get(before.id)?.agentsPerm
        if (storedAgentsPerm !== undefined) normalizedHeld['agents'] = storedAgentsPerm
        const prior: LabLevel = rawHeld[input.plugin] ?? normalizedHeld[input.plugin] ?? 'off'
        if (actor.kind === 'agent') {
          if (actor.id === before.id && ACCESS_RANK[input.level] > ACCESS_RANK[prior]) {
            throw forbidden('access.raise-self', target(before.id, before.name))
          }
          if (actor.id !== before.id && ACCESS_RANK[input.level] > actorPluginRank(ctx, domain, actor, input.plugin, catalog)) {
            throw forbidden('access.exceed-creator', target(before.id, before.name))
          }
        }
        if (input.plugin === 'agents') {
          return {
            target: target(before.id, before.name),
            text: { key: 'people.access-set', params: { name: before.name, plugin: input.plugin, level: input.level } },
            ask: { key: 'people.access-set-ask', params: { name: before.name, plugin: input.plugin, level: input.level } },
            apply: () => apply(ctx, domain, before.id, actor, () => writeProfile(domain, actor.spaceId, before.id, {
              agentsPerm: input.level === 'off' ? undefined : LAB_LEVEL[input.level],
            }), catalog, inFlightPersons),
            inverse: () => ({ action: 'setAccess', input: { agent: before.id, plugin: input.plugin, level: prior } }),
          }
        }
        const catalogTargets = catalog?.grantTargetsOf(input.plugin) ?? []
        const mappedTargets = Object.hasOwn(CAPABILITY_PLUGIN_MAP, input.plugin)
          ? (CAPABILITY_PLUGIN_MAP[input.plugin] ?? [])
          : []
        const aliasTargets = new Set<string>([
          ...catalogTargets,
          ...mappedTargets,
        ])
        const siblingAliases = input.plugin === 'terminal'
          ? ['shell']
          : input.plugin === 'shell'
            ? ['terminal']
            : []
        const next: Record<string, AgentPluginPermission> = Object.fromEntries(
          Object.entries(before.charter.capabilities === undefined ? {} : resolvePluginPermissions(before.charter.capabilities))
            .filter(([plugin]) => plugin !== input.plugin && !siblingAliases.includes(plugin) && !aliasTargets.has(plugin)),
        )
        if (input.level !== 'off') {
          const requestedLevel = LAB_LEVEL[input.level]
          if (catalogTargets.length > 0) {
            for (const targetId of catalogTargets) next[targetId] = requestedLevel
          } else {
            next[input.plugin] = requestedLevel
          }
        }
        return {
          target: target(before.id, before.name),
          text: { key: 'people.access-set', params: { name: before.name, plugin: input.plugin, level: input.level } },
          ask: { key: 'people.access-set-ask', params: { name: before.name, plugin: input.plugin, level: input.level } },
          apply: () => apply(ctx, domain, before.id, actor, async () => {
            const current = ownAgent(ctx, before.id, actor)
            const currentHeld = current.charter.capabilities === undefined
              ? {}
              : resolvePluginPermissions(current.charter.capabilities)
            const resolvedNext = await clampPluginPermissionsToHost(ctx, next, currentHeld)
            if (input.level !== 'off') {
              const expectedKeys = [input.plugin, ...aliasTargets]
              if (!expectedKeys.some(key => key in resolvedNext)) {
                throw invalid('agent.access-ungrantable', { plugin: input.plugin })
              }
            }
            return lifecycleFor(ctx, actor).update({
              residentId: current.id, expectedRevision: current.charterRevision, pluginPermissions: resolvedNext,
            })
          }, catalog, inFlightPersons),
          inverse: () => ({ action: 'setAccess', input: { agent: before.id, plugin: input.plugin, level: prior } }),
        }
      },
    }),
    workspace.registerAction('copyAgent', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Clone an active agent configuration into a new identity without copying credentials, scopes, private memory, sessions, allowances, or role seats.',
      input: copyAgentInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const source = ownAgent(ctx, input.sourceId, actor)
        if (scopedTable(domain.table('purged'), actor.spaceId).get(source.id) !== undefined) {
          throw invalid('person.not-found', { id: input.sourceId })
        }
        if (source.state === 'archived') throw invalid('agent.already-retired', { name: source.name })
        if (sameName(ctx, actor, input.name)) throw invalid('agent.name-taken', { name: input.name })
        const sourcePerms: Record<string, LabLevel> = source.charter.capabilities === undefined
          ? {}
          : { ...resolvePluginPermissions(source.charter.capabilities) }
        const sourceProfile = scopedTable(domain.table('profile'), actor.spaceId).get(source.id)
        if (actor.kind === 'agent') {
          for (const [plugin, level] of Object.entries(sourcePerms)) {
            if (ACCESS_RANK[level] > actorPluginRank(ctx, domain, actor, plugin, catalog)) {
              throw forbidden('access.exceed-creator', target(input.name, input.name))
            }
          }
          if (sourceProfile?.agentsPerm !== undefined
            && ACCESS_RANK[sourceProfile.agentsPerm] > actorPluginRank(ctx, domain, actor, 'agents', catalog)) {
            throw forbidden('access.exceed-creator', target(input.name, input.name))
          }
        }
        const copiedProfile = {
          ...profilePatchOf({
            about: sourceProfile?.about,
            avatar: sourceProfile?.avatar,
            title: sourceProfile?.title,
            reportsTo: sourceProfile?.reportsTo,
            harnessId: sourceProfile?.harnessId,
          }),
          createdBy: actor.id,
          ...(actor.kind === 'human' && sourceProfile?.autonomy !== undefined ? { autonomy: sourceProfile.autonomy } : {}),
          ...(sourceProfile?.agentsPerm === undefined ? {} : { agentsPerm: sourceProfile.agentsPerm }),
        }
        const copiedModel = source.charter.capabilities?.model.trim() || settings.defaultAgentModel.trim() || defaultModelFromHost(ctx)
        if (copiedModel === undefined && !hasConfiguredLlmProvider(ctx)) throw invalid('agent.model-required')
        const copiedPerms = pluginPermissions(sourcePerms, actor.kind)
        const baseRequest = {
          requestId: input.id ?? randomUUID(),
          name: input.name,
          systemPrompt: source.charter.capabilities?.systemPrompt ?? '',
          pluginPermissions: copiedPerms,
        }
        return planResidentCreate(
          actor, baseRequest,
          async () => {
            const resolvedModel = copiedModel ?? await firstAvailableLlmModel(ctx)
            if (resolvedModel === undefined) throw invalid('agent.model-required')
            const resolvedPermissions = await clampPluginPermissionsToHost(ctx, baseRequest.pluginPermissions)
            return { ...baseRequest, model: resolvedModel, pluginPermissions: resolvedPermissions }
          },
          async createdId => apply(ctx, domain, createdId, actor, async () => {
            // Never clone credentials, charter scopes, private memory, sessions, allowances, role seats, or paused state.
            await writeProfile(domain, actor.spaceId, createdId, copiedProfile)
            const created = ctx.residents.get(ResidentId(createdId)) as ResidentView
            const targetAutonomy = actor.kind === 'human' && sourceProfile?.autonomy !== undefined
              ? sourceProfile.autonomy
              : defaultAutonomy(domain, actor.spaceId, settings.defaultAutonomy)
            await alignCharter(ctx, created, targetAutonomy, actor)
          }, catalog, inFlightPersons),
        )
      },
    }),
    workspace.registerAction('retireAgent', {
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Retire an active resident agent and optionally reassign its holdings.',
      input: departInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const before = ownAgent(ctx, input.id, actor)
        if (before.state === 'archived') throw invalid('agent.already-retired', { name: before.name })
        const recipient = recipientOf(ctx, actor, input.reassignTo, before.id)
        const held = holdingsOf(ctx, { kind: 'agent', resident: before.id }, actor.spaceId)
        return {
          target: target(before.id, before.name),
          text: { key: 'people.agent-retired', params: { name: before.name } },
          ask: { key: 'people.agent-retire-ask', params: { name: before.name } },
          consequence: consequenceOf(held),
          bindings: bindingsOf(held, recipient),
          async apply() {
            const handed = await translate(() => handOver({ ctx, domain }, actor.spaceId, held, recipient))
            const outcome = await apply(
              ctx, domain, before.id, actor, () => lifecycleFor(ctx, actor).archive(before.id), catalog, inFlightPersons,
            )
            return { ...outcome, patches: [...outcome.patches, ...handed] }
          },
          inverse: () => ({ action: 'restoreAgent', input: { id: before.id } }),
        }
      },
    }),
    workspace.registerAction('restoreAgent', {
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Restore a retired resident agent back to active status.',
      input: agentRefInput,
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
            await domain.transaction((tx) => { scopedTxTable(tx.table('purged'), actor.spaceId).delete(before.id) })
          }, catalog, inFlightPersons),
          inverse: () => ({ action: 'retireAgent', input: { id: before.id } }),
        }
      },
    }),
    workspace.registerAction('handoff', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Transfer roles, team ownership, and objectives from one person to another.',
      input: handoffInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (input.from === input.to) throw invalid('person.reassign-self')
        const fromRef = memberRef(ctx, actor, input.from)
        const toRef = memberRef(ctx, actor, input.to)
        const held = holdingsOf(ctx, fromRef, actor.spaceId)
        const { roles: roleIds, teams: teamIds, objectives: objectiveIds } = input
        const roles = roleIds === undefined ? held.roles : held.roles.filter(role => roleIds.includes(role.id))
        const teams = teamIds === undefined ? held.teams : held.teams.filter(circle => teamIds.includes(circle.id))
        const objectives = objectiveIds === undefined
          ? held.objectives
          : held.objectives.filter(id => objectiveIds.includes(id))
        return {
          target: target(input.from, input.from),
          text: { key: 'people.handoff', params: { from: input.from, to: input.to } },
          async apply() {
            const transferred = await translate(() => transferHoldings({ ctx, domain }, actor.spaceId, { roles, teams, objectives }, toRef))
            await bump(domain, actor.spaceId, PERSON_KIND, input.from)
            await bump(domain, actor.spaceId, PERSON_KIND, input.to)
            const people = putPatches(PERSON_KIND, [
              personEntity(ctx, domain, input.from, actor.spaceId, catalog),
              personEntity(ctx, domain, input.to, actor.spaceId, catalog),
            ])
            return { value: input.to, patches: [...people, ...transferred] }
          },
          inverse: () => ({
            action: 'handoff',
            input: {
              from: input.to,
              to: input.from,
              roles: roles.map(role => role.id),
              teams: teams.map(circle => circle.id),
              objectives: [...objectives],
            },
          }),
        }
      },
    }),
  ]
}

function registerMemberActions(ctx: PeopleContext, domain: PeopleDomain): Array<() => void> {
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const memberRoleField = sk.enum(['admin', 'member', 'viewer', 'guest'] as const)
  const memberIdField = sk.entityRef(PERSON_KIND, { aliases: ['memberId', 'personId'] })
  const memberProfileFieldsInput = {
    ...profileSchemaFields(sk),
    email: sk.optional(emailField({ allowEmpty: true })),
  }
  const inviteInput = sk.object({
    email: sk.optional(emailField({ allowEmpty: true })),
    name: sk.optional(sk.string({ trim: true, min: 1, max: 60 })),
    role: sk.optional(memberRoleField),
    roleId: sk.optional(sk.entityRef(ROLE_KIND)),
    id: sk.optional(sk.string({ min: 1 })),
  })
  const updateMemberInput = sk.patchEnvelope(
    { id: memberIdField },
    {
      name: sk.optional(sk.string({ trim: true, min: 1, max: 60 })),
      ...memberProfileFieldsInput,
      role: sk.optional(memberRoleField),
      roleId: sk.optional(sk.nullable(sk.entityRef(ROLE_KIND))),
    },
  )
  const acceptInviteInput = sk.object({ id: memberIdField })
  const departMemberInput = sk.object({
    id: memberIdField,
    reassignTo: sk.optional(sk.nullable(sk.entityRef(PERSON_KIND))),
  })
  const setMemberRoleInput = sk.object({
    id: memberIdField,
    role: memberRoleField,
  })
  const humanOnly = (actor: WorkspaceActor): void => { if (actor.kind === 'agent') throw invalid('people.human-only') }
  const ownActiveMember = (id: string, actor: WorkspaceActor): WorkspaceEntity => {
    const member = ctx.spaceRegistry.listMembers(actor.spaceId).find(row => row.principalId === id)
    const entity = member === undefined ? undefined : humanEntity(ctx, domain, actor.spaceId, id)
    if (entity === undefined) throw invalid('person.not-found', { id })
    return entity
  }
  const label = (entity: WorkspaceEntity): string => entity['name'] as string
  const invitationOf = (id: string, actor: WorkspaceActor, state: 'invited' | 'accepted', refusal: string) => {
    humanOnly(actor)
    if (actor.id !== id) requireManager(ctx, actor)
    const before = ownActiveMember(id, actor)
    const pending = ctx.spaceRegistry.getPendingInvitation(actor.spaceId, id)
    const accepted = ctx.spaceRegistry.hasAcceptedInvitation(actor.spaceId, id)
    const legacy = scopedTable(domain.table('invitation'), actor.spaceId).get(id)
    const isPending = pending !== undefined || legacy?.state === 'invited'
    const isAccepted = !isPending && (accepted || legacy?.state === 'accepted')
    if (state === 'invited' && !isPending) throw invalid(refusal, { name: label(before) })
    if (state === 'accepted' && !isAccepted) throw invalid(refusal, { name: label(before) })
    return { before, row: legacy }
  }
  return [
    workspace.registerAction('inviteMember', {
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Invite a human member by optional email or open single-use invite link to join the Space.',
      input: inviteInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (input.roleId !== undefined) requireAssignableRole(ctx, input.roleId, actor.spaceId)
        const trimmedEmail = input.email?.trim()
        const normalizedEmail = trimmedEmail === undefined || trimmedEmail === '' ? undefined : trimmedEmail.toLowerCase()
        const display = input.name ?? (normalizedEmail !== undefined ? normalizedEmail.slice(0, normalizedEmail.indexOf('@')) : 'Invited Member')
        const spaceRole = SPACE_ROLE[input.role ?? 'member']
        const minted = { id: input.id ?? normalizedEmail ?? randomUUID() }
        return {
          // The principal id is minted by the Space registry; the activity row is written after apply and reads it here.
          get target() { return { kind: PERSON_KIND, id: EntityId(minted.id), label: display } },
          text: { key: 'people.member-invited', params: { name: display } },
          ask: { key: 'people.member-invite-ask', params: { name: display } },
          async apply() {
            const managerId = spaceManagerId(ctx, actor)
            const row = await translate(() => (
              ctx.spaceRegistry.inviteMember(actor.spaceId, managerId, display, spaceRole, '', normalizedEmail)
            ))
            minted.id = row.principalId
            let rolePatchList: EntityPatch[] = []
            const outcome = await apply(ctx, domain, minted.id, actor, async () => {
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('invitation'), actor.spaceId).put(row.principalId, {
                  spaceId: actor.spaceId,
                  principalId: row.principalId,
                  email: normalizedEmail ?? '',
                  state: 'invited',
                  invitedBy: actor.id,
                  invitedAt: Date.now(),
                  ...(row.inviteToken === undefined ? {} : { inviteToken: row.inviteToken }),
                })
                scopedTxTable(tx.table('removed'), actor.spaceId).delete(row.principalId)
                scopedTxTable(tx.table('purged'), actor.spaceId).delete(row.principalId)
              })
              if (input.roleId !== undefined) {
                rolePatchList = await setHeldRole(ctx, domain, actor.spaceId, { kind: 'human', principal: row.principalId }, undefined, input.roleId)
              }
            })
            return {
              value: {
                id: minted.id,
                ...(row.inviteToken === undefined ? {} : { inviteToken: row.inviteToken }),
              },
              patches: [...outcome.patches, ...rolePatchList],
            }
          },
          inverse: () => ({ action: 'removeMember', input: { id: minted.id } }),
        }
      },
    }),
    workspace.registerAction('acceptInvite', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Mark a pending Space invitation as accepted.',
      input: acceptInviteInput,
      plan(input, actor) {
        const { before, row } = invitationOf(input.id, actor, 'invited', 'invite.not-pending')
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: label(before) },
          text: { key: 'people.invite-accepted', params: { name: label(before) } },
          // A guest joins like everyone else: their own invitation, after they replaced the temporary password.
          viewerGrant: actor.id === input.id && ctx.spaceRegistry.hasAcceptedInvitation(actor.spaceId, actor.id),
          apply: () => apply(ctx, domain, input.id, actor, async () => {
            if (row !== undefined) {
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('invitation'), actor.spaceId).put(input.id, {
                  ...row,
                  spaceId: actor.spaceId,
                  state: 'accepted',
                  acceptedAt: Date.now(),
                })
              })
            }
            await ctx.spaceRegistry.setInvitationAccepted(actor.spaceId, input.id, true)
          }),
          inverse: () => ({ action: 'revertInvite', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('revertInvite', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Revert an accepted invitation back to pending invited status.',
      input: acceptInviteInput,
      plan(input, actor) {
        const { before, row } = invitationOf(input.id, actor, 'accepted', 'invite.not-accepted')
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: label(before) },
          text: { key: 'people.invite-reverted', params: { name: label(before) } },
          apply: () => apply(ctx, domain, input.id, actor, async () => {
            if (row !== undefined) {
              await domain.transaction((tx) => {
                const { acceptedAt: _acceptedAt, ...reverted } = row
                scopedTxTable(tx.table('invitation'), actor.spaceId).put(input.id, {
                  ...reverted,
                  spaceId: actor.spaceId,
                  state: 'invited',
                })
              })
            }
            await ctx.spaceRegistry.setInvitationAccepted(actor.spaceId, input.id, false)
          }),
          inverse: () => ({ action: 'acceptInvite', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('removeMember', {
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Remove a human member from the Space and optionally reassign their holdings.',
      input: departMemberInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        if (input.id === actor.id) throw invalid('person.cannot-remove-self', { id: input.id })
        const before = ownActiveMember(input.id, actor)
        const recipient = recipientOf(ctx, actor, input.reassignTo, input.id)
        const held = holdingsOf(ctx, { kind: 'human', principal: input.id }, actor.spaceId)
        const email = before['email'] as string | undefined
        const spaceRole = before['spaceRole'] as MemberRecord['role']
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: label(before) },
          text: { key: 'people.member-removed', params: { name: label(before) } },
          ask: { key: 'people.member-remove-ask', params: { name: label(before) } },
          consequence: consequenceOf(held),
          bindings: bindingsOf(held, recipient),
          async apply() {
            const managerId = spaceManagerId(ctx, actor)
            await translate(() => ctx.spaceRegistry.removeMember(actor.spaceId, managerId, input.id))
            await domain.transaction((tx) => {
              scopedTxTable(tx.table('invitation'), actor.spaceId).delete(input.id)
              scopedTxTable(tx.table('removed'), actor.spaceId).put(input.id, {
                spaceId: actor.spaceId,
                principalId: input.id,
                name: label(before),
                ...email === undefined ? {} : { email },
                role: spaceRole,
                removedBy: actor.id,
                removedAt: Date.now(),
              })
            })
            const handed = await translate(() => handOver({ ctx, domain }, actor.spaceId, held, recipient ?? { kind: 'human', principal: managerId }))
            await bump(domain, actor.spaceId, PERSON_KIND, input.id)
            const entity = personEntity(ctx, domain, input.id, actor.spaceId)
            return { value: input.id, patches: [...putPatches(PERSON_KIND, [entity]), ...handed] }
          },
          inverse: () => ({ action: 'restoreMember', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('restoreMember', {
      managerDecides: true,
      authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Restore a previously removed human member back to the Space.',
      input: acceptInviteInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const removed = scopedTable(domain.table('removed'), actor.spaceId).get(input.id)
        if (removed === undefined) throw invalid('person.not-found', { id: input.id })
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: removed.name },
          text: { key: 'people.member-restored', params: { name: removed.name } },
          ask: { key: 'people.member-restore-ask', params: { name: removed.name } },
          apply: () => apply(ctx, domain, input.id, actor, async () => {
            await ctx.spaceRegistry.setMember(actor.spaceId, input.id, removed.role)
            await domain.transaction((tx) => {
              scopedTxTable(tx.table('removed'), actor.spaceId).delete(input.id)
              scopedTxTable(tx.table('purged'), actor.spaceId).delete(input.id)
            })
          }),
          inverse: () => ({ action: 'removeMember', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('updateMember', {
      managerDecides: true,
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Update a human member profile, display name, Space role, or organization role.',
      input: updateMemberInput,
      plan(input, actor) {
        const { name: next, about, avatar, title, email, role, roleId } = input.patch
        if (actor.kind === 'agent' && role !== undefined) {
          throw forbidden('settings.agent-change', { kind: PERSON_KIND, id: EntityId(input.id) })
        }
        requireManager(ctx, actor)
        const before = ownActiveMember(input.id, actor)
        if (roleId !== undefined && roleId !== null) requireAssignableRole(ctx, roleId, actor.spaceId)
        const priorRoleId = heldRole(ctx, { kind: 'human', principal: input.id }, actor.spaceId)
        const priorSpaceRole = before['spaceRole'] as MemberRecord['role']
        const profile = profilePatchOf({ about, avatar, title, email })
        const priorFields = priorProfile(domain, actor.spaceId, input.id, profile)
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: next ?? label(before) },
          text: { key: 'people.member-updated', params: { name: next ?? label(before) } },
          async apply() {
            let rolePatchList: EntityPatch[] = []
            const outcome = await apply(ctx, domain, input.id, actor, async () => {
              if (next !== undefined) await ctx.spaceRegistry.setDisplayName(actor.spaceId, input.id, next)
              if (role !== undefined) {
                await ctx.spaceRegistry.setRole(actor.spaceId, spaceManagerId(ctx, actor), input.id, SPACE_ROLE[role])
              }
              if (roleId !== undefined) {
                rolePatchList = await setHeldRole(ctx, domain, actor.spaceId, { kind: 'human', principal: input.id }, priorRoleId, roleId)
              }
              await writeProfile(domain, actor.spaceId, input.id, profile)
            })
            return { ...outcome, patches: [...outcome.patches, ...rolePatchList] }
          },
          inverse: () => ({
            action: 'updateMember',
            input: {
              id: input.id,
              patch: {
                ...next === undefined ? {} : { name: label(before) },
                ...role === undefined ? {} : { role: priorSpaceRole === 'owner' ? 'admin' : labRole(priorSpaceRole) },
                ...roleId === undefined ? {} : { roleId: priorRoleId ?? null },
                ...priorFields,
              },
            },
          }),
        }
      },
    }),
    workspace.registerAction('setMemberRole', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Change a human member Space role (admin, member, viewer, or guest).',
      input: setMemberRoleInput,
      plan(input, actor) {
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: PERSON_KIND, id: EntityId(input.id) })
        requireManager(ctx, actor)
        const before = ownActiveMember(input.id, actor)
        const prior = SPACE_ROLE[before['role'] as 'admin' | 'member' | 'viewer']
        const held = before['spaceRole'] as MemberRecord['role']
        if (input.id === actor.id || (held === 'owner' && ctx.spaceRegistry.listMembers(actor.spaceId).filter(row => row.role === 'owner').length <= 1)) {
          throw invalid('error.space.forbidden')
        }
        return {
          target: { kind: PERSON_KIND, id: EntityId(input.id), label: label(before) },
          text: { key: 'people.member-role-set', params: { name: label(before), role: input.role } },
          apply: () => apply(ctx, domain, input.id, actor,
            () => ctx.spaceRegistry.setRole(actor.spaceId, actor.id, input.id, SPACE_ROLE[input.role])),
          inverse: () => ({ action: 'setMemberRole', input: { id: input.id, role: held === 'owner' ? 'admin' : labRole(prior) } }),
        }
      },
    }),
  ]
}

/**
 * Register the `person` kind and its member and agent actions.
 * @param ctx - Host services.
 * @param domain - the open people storage domain.
 * @param settings - configured default model and default autonomy.
 * @param catalog - optional live plugin catalog used for bidirectional bundle and capability grant resolution.
 * @param inFlightPersons - optional shared set suppressing racing resident onChange revision bumps.
 * @returns one disposer that removes every registration.
 */
export function registerPeople(
  ctx: PeopleContext, domain: PeopleDomain, settings: PeopleSettings, catalog?: Catalog, inFlightPersons?: Set<string>,
): () => void {
  const disposers = [
    ctx.workspaceDomain.registerKind(PERSON_KIND, {
      descriptor: {
        summary: 'Human workspace member or resident AI agent.',
        searchableFields: ['name', 'title', 'email', 'kind', 'status'],
        summarize: summarizePerson,
        resolveRef(query, actor) {
          const entities = listPeople(ctx, domain, {}, actor, catalog).items
          return resolveFromEntities(PERSON_KIND, entities, summarizePerson, query, {
            altKinds: ['agent'],
            stripAt: true,
            extraKeys: (entity) => {
              const keys: string[] = []
              if (typeof entity['email'] === 'string' && entity['email'] !== '') keys.push(entity['email'])
              if (typeof entity['title'] === 'string' && entity['title'] !== '') keys.push(entity['title'])
              return keys
            },
          })
        },
      },
      list: (filter, actor) => {
        const page = listPeople(ctx, domain, filter, actor, catalog)
        return { ...page, items: page.items.map(entity => withSelf(ctx, entity, actor)) }
      },
      get: (id, actor) => personEntity(ctx, domain, id, actor.spaceId, catalog, actor),
    }),
    ...registerAgentActions(ctx, domain, settings, catalog, inFlightPersons),
    ...registerMemberActions(ctx, domain),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

export { memberRef }
