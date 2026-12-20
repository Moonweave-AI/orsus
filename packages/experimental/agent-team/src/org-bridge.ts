/** Optional duck-typed bridge to mounted Org (`residents`, `residentBindings`, `org`) services. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { OrgMemberIdentity } from './types.ts'

/** Least-to-most plugin access level matching `@moonweaveai/orsus-experimental-resident`. */
export type OrgPluginPermission = 'read' | 'ask' | 'write'

/** Minimal duck-typed resident record read from `ctx.residents` when mounted. */
interface DuckResidentView {
  readonly id: string
  readonly name: string
  readonly state?: string
  readonly tags?: readonly string[]
  readonly charter?: {
    readonly role?: { readonly title?: string; readonly roleId?: string }
    readonly purpose?: string
    readonly personaPage?: { readonly spaceId?: string; readonly pageId?: string }
    readonly escalation?: readonly DuckMemberRef[]
    readonly capabilities?: {
      readonly model?: string
      readonly systemPrompt?: string
      readonly skills?: readonly string[]
      readonly mcpServers?: readonly string[]
      readonly plugins?: readonly string[]
      readonly pluginPermissions?: Readonly<Record<string, OrgPluginPermission>>
    }
  }
}

/** Input passed to an optional direct `residents.create` helper when mounted. */
export interface CreateSpecialistResidentInput {
  readonly name: string
  readonly roleTitle?: string
  readonly spaceId?: string
  readonly createdBy?: string
  readonly tags: readonly string[]
  readonly charter: {
    readonly role?: { readonly title: string }
    readonly purpose: string
    readonly capabilities: {
      readonly model?: string
      readonly systemPrompt: string
      readonly skills: readonly string[]
      readonly mcpServers: readonly string[]
      readonly plugins: readonly string[]
      readonly pluginPermissions: Readonly<Record<string, OrgPluginPermission>>
    }
  }
}

/** Minimal duck-typed resident registry service. */
interface DuckResidentService {
  get?(id: string): DuckResidentView | undefined
  list?(): readonly DuckResidentView[]
  create?(request: CreateSpecialistResidentInput): Promise<DuckResidentView> | DuckResidentView
}

/** Minimal duck-typed session-to-resident binding service. */
interface DuckResidentBindingService {
  boundResidentId?(session: SessionId): string | undefined
  registerSessionBinding?(session: SessionId, resident: string): () => void
}

/** Minimal duck-typed swarm history service for durable full-lifecycle telemetry indexing. */
interface DuckSwarmHistoryService {
  recordTeamEvent?(input: {
    readonly spaceId: string
    readonly sessionId: string
    readonly type: 'team/wave' | 'team/span' | 'team/handoff' | 'team/state' | 'team/task'
    readonly data: unknown
    readonly timestamp?: number
  }): void
}

/** Minimal duck-typed space registry service for enumerating workspace Space ids and managers. */
interface DuckSpaceRegistryService {
  listSpaces?(): readonly { readonly id: string; readonly deleted?: boolean }[]
  listMembers?(spaceId: string): readonly {
    readonly principalId: string
    readonly role: string
    readonly status?: string
  }[]
}

/** Minimal duck-typed workspace domain service exposing the `session` entity kind and `createAgent` action. */
interface DuckWorkspaceDomainService {
  query?(
    kind: string,
    filter?: Readonly<Record<string, unknown>>,
    viewer?: { readonly kind: 'human' | 'agent'; readonly id: string; readonly spaceId: string },
  ): { readonly items: readonly Readonly<Record<string, unknown>>[] }
  act?(
    action: string,
    input: unknown,
    actor: { readonly kind: 'human' | 'agent'; readonly id: string; readonly spaceId: string },
  ): Promise<{ readonly ok: boolean; readonly value?: unknown }>
}

/** Minimal duck-typed agent management lifecycle service. */
interface DuckAgentManagementService {
  create?(
    manager: { readonly principalId: string; readonly spaceId: string },
    request: {
      readonly requestId: string
      readonly name: string
      readonly model: string
      readonly systemPrompt: string
      readonly pluginPermissions: Readonly<Record<string, OrgPluginPermission>>
    },
  ): Promise<{ readonly residentId: string }>
}

/** Minimal duck-typed agent-origin lifecycle service. */
interface DuckAgentLifecycleService {
  create?(
    creator: string,
    request: {
      readonly requestId: string
      readonly name: string
      readonly model: string
      readonly systemPrompt: string
      readonly pluginPermissions: Readonly<Record<string, OrgPluginPermission>>
    },
  ): Promise<{ readonly residentId: string }>
}

/** Minimal duck-typed org member reference. */
interface DuckMemberRef {
  readonly kind: 'human' | 'agent'
  readonly principal?: string
  readonly resident?: string
}

/** Minimal duck-typed org circle (team) record. */
interface DuckCircle {
  readonly id: string
  readonly name: string
  readonly coordinatorRole?: string
}

/** Minimal duck-typed org role record. */
interface DuckRole {
  readonly id: string
  readonly circleId: string
  readonly name: string
}

/** Minimal duck-typed org role assignment record. */
interface DuckAssignment {
  readonly roleId: string
  readonly member: DuckMemberRef
  readonly until?: number
}

/** Minimal duck-typed org service. */
interface DuckOrgService {
  circles?(includeArchived?: boolean): readonly DuckCircle[]
  roles?(circleId: string, includeDeleted?: boolean): readonly DuckRole[]
  assignments?(roleId: string): readonly DuckAssignment[]
}

/** Resolved canonical Org Resident metadata for Swarm binding and policy injection. */
export interface ResolvedOrgResident {
  readonly residentId: string
  readonly displayName: string
  readonly slug: string
  readonly roleTitle?: string
  readonly teamId?: string
  readonly teamName?: string
  readonly ownerId?: string
  readonly avatarSeed: string
  readonly model?: string
  readonly personaPrompt?: string
  readonly state: string
}

/** Lookup criteria for matching an Org Resident agent. */
export interface OrgResidentQuery {
  readonly residentId?: string
  readonly name?: string
  readonly displayName?: string
  readonly role?: string
}

/** Read an optional named service from a Cordis Context without hard static injection. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the structural face of the optional service.
function optionalService<T>(ctx: Context, name: string): T | undefined {
  const getter = (ctx as { get?: (key: string) => T | undefined }).get
  if (typeof getter !== 'function') return undefined
  try {
    return getter.call(ctx, name)
  } catch {
    // Optional Org services may be absent or disposed in standalone agent-team runtimes.
    return undefined
  }
}

/**
 * Normalize a resident id or display name into a valid lower-kebab-case teammate slug.
 * @param raw - raw Org resident id or display name.
 * @returns normalized lower-kebab-case slug (empty when no ASCII alphanumeric characters exist).
 */
export function residentSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 56)
    .replace(/-+$/gu, '')
}

interface RolePlacement {
  readonly roleTitle: string
  readonly teamId: string
  readonly teamName: string
  readonly ownerId?: string
}

/** Build a lookup from resident id to its open Org circle/role placement. */
function buildResidentPlacements(org: DuckOrgService | undefined): Map<string, RolePlacement> {
  const byResident = new Map<string, RolePlacement>()
  if (org?.circles === undefined || org.roles === undefined || org.assignments === undefined) {
    return byResident
  }
  let circles: readonly DuckCircle[]
  try {
    circles = org.circles(false)
  } catch {
    // Org registry may be closed during shutdown; degrade gracefully to resident charter metadata.
    return byResident
  }

  for (const circle of circles) {
    let ownerId: string | undefined
    if (circle.coordinatorRole !== undefined) {
      try {
        const openCoord = org.assignments(circle.coordinatorRole).find(row => row.until === undefined)
        if (openCoord?.member.kind === 'human' && openCoord.member.principal !== undefined) {
          ownerId = openCoord.member.principal
        } else if (openCoord?.member.kind === 'agent' && openCoord.member.resident !== undefined) {
          ownerId = openCoord.member.resident
        }
      } catch {
        // Coordinator role may not have a row yet.
      }
    }
    let roles: readonly DuckRole[]
    try {
      roles = org.roles(circle.id, false)
    } catch {
      // Skip circles whose roles cannot be read.
      continue
    }
    for (const role of roles) {
      let assignments: readonly DuckAssignment[]
      try {
        assignments = org.assignments(role.id)
      } catch {
        // Skip roles whose assignments cannot be read.
        continue
      }
      for (const assignment of assignments) {
        if (assignment.until !== undefined) continue
        if (assignment.member.kind !== 'agent' || assignment.member.resident === undefined) continue
        if (!byResident.has(assignment.member.resident)) {
          byResident.set(assignment.member.resident, {
            roleTitle: role.name,
            teamId: circle.id,
            teamName: circle.name,
            ...ownerId === undefined ? {} : { ownerId },
          })
        }
      }
    }
  }
  return byResident
}

const OPAQUE_UUID_ID = /^(?:[a-z]+[_-])?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

function hydrateResident(
  resident: DuckResidentView,
  placements: ReadonlyMap<string, RolePlacement>,
): ResolvedOrgResident {
  const placement = placements.get(resident.id)
  const roleTitle = placement?.roleTitle ?? resident.charter?.role?.title
  const model = resident.charter?.capabilities?.model?.trim()
  const systemPrompt = resident.charter?.capabilities?.systemPrompt?.trim()
  const purpose = resident.charter?.purpose?.trim()
  const personaParts = [
    purpose !== undefined && purpose.length > 0 ? `Charter purpose: ${purpose}` : '',
    systemPrompt !== undefined && systemPrompt.length > 0 ? systemPrompt : '',
  ].filter(part => part.length > 0)
  const personaPrompt = personaParts.length > 0 ? personaParts.join('\n') : undefined
  const nameSlug = residentSlug(resident.name)
  const roleSlug = roleTitle === undefined ? '' : residentSlug(roleTitle)
  const idSlug = residentSlug(resident.id)
  const slug = OPAQUE_UUID_ID.test(resident.id.trim())
    ? (nameSlug || roleSlug || 'agent')
    : (idSlug || nameSlug || roleSlug || 'agent')

  return {
    residentId: resident.id,
    displayName: resident.name,
    slug,
    ...roleTitle === undefined || roleTitle.trim().length === 0 ? {} : { roleTitle: roleTitle.trim() },
    ...placement === undefined ? {} : { teamId: placement.teamId, teamName: placement.teamName },
    ...placement?.ownerId === undefined ? {} : { ownerId: placement.ownerId },
    avatarSeed: resident.id,
    ...model === undefined || model.length === 0 ? {} : { model },
    ...personaPrompt === undefined ? {} : { personaPrompt },
    state: resident.state ?? 'active',
  }
}

/**
 * List all active (non-archived) Org Resident agents currently registered on the Host context.
 * @param ctx - Cordis context that may optionally carry `residents` and `org`.
 * @returns resolved active Org residents, or an empty array when Org services are absent.
 */
export function listActiveOrgResidents(ctx: Context): ResolvedOrgResident[] {
  const residents = optionalService<DuckResidentService>(ctx, 'residents')
  if (residents?.list === undefined) return []
  let rows: readonly DuckResidentView[]
  try {
    rows = residents.list()
  } catch {
    // Resident service may be closed during teardown.
    return []
  }
  const org = optionalService<DuckOrgService>(ctx, 'org')
  const placements = buildResidentPlacements(org)
  return rows
    .filter(row => row.state !== 'archived')
    .map(row => hydrateResident(row, placements))
}

/** Look up a bound Org Resident id from `workspaceDomain`'s `session` kind when mounted. */
/** Resolved Swarm Mode preferences attached to one Lead Session in `workspaceDomain`. */
export interface ResolvedSessionSwarmMode {
  readonly enabled: boolean
  readonly selectedAgentIds: readonly string[]
  readonly teamId?: string
}

function listSpaceIdsSafely(ctx: Context): string[] {
  const spaces = optionalService<DuckSpaceRegistryService>(ctx, 'spaceRegistry')
  if (spaces?.listSpaces === undefined) return []
  try {
    return spaces.listSpaces().map(space => space.id)
  } catch {
    // Space registry may be closed during shutdown.
    return []
  }
}

function isOpenRowForSession(row: Readonly<Record<string, unknown>>, sessionId: SessionId): boolean {
  if (row['status'] === 'closed') return false
  const rowSessionId = typeof row['sessionId'] === 'string' ? row['sessionId'] : undefined
  const rowId = typeof row['id'] === 'string' ? row['id'] : undefined
  return rowSessionId === sessionId || rowId === sessionId
}

/**
 * Resolve optional Swarm Mode orchestration preferences persisted on a Lead Session row in `workspaceDomain`.
 * @param ctx - Cordis context that may optionally carry `workspaceDomain` and `spaceRegistry`.
 * @param sessionId - Lead Session identity.
 * @returns resolved Swarm Mode preferences when present, otherwise undefined.
 */
export function resolveSessionSwarmModeFromWorkspace(
  ctx: Context,
  sessionId: SessionId,
): ResolvedSessionSwarmMode | undefined {
  const workspaceDomain = optionalService<DuckWorkspaceDomainService>(ctx, 'workspaceDomain')
  if (workspaceDomain?.query === undefined) return undefined
  const spaceIds = listSpaceIdsSafely(ctx)
  const parseSwarmMode = (items: readonly Readonly<Record<string, unknown>>[]): ResolvedSessionSwarmMode | undefined => {
    for (const row of items) {
      if (!isOpenRowForSession(row, sessionId)) continue
      const raw = row['swarmMode']
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
      const record = raw as { readonly enabled?: unknown; readonly selectedAgentIds?: unknown; readonly teamId?: unknown }
      if (typeof record.enabled !== 'boolean') return undefined
      const selectedAgentIds = Array.isArray(record.selectedAgentIds)
        ? record.selectedAgentIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : []
      const teamId = typeof record.teamId === 'string' && record.teamId.trim().length > 0 ? record.teamId.trim() : undefined
      return {
        enabled: record.enabled,
        selectedAgentIds,
        ...teamId === undefined ? {} : { teamId },
      }
    }
    return undefined
  }
  if (spaceIds.length > 0) {
    for (const spaceId of spaceIds) {
      try {
        const page = workspaceDomain.query('session', {}, { kind: 'human', id: 'agent-team', spaceId })
        const found = parseSwarmMode(page.items)
        if (found !== undefined) return found
      } catch (_error: unknown) {
        // Skip Spaces whose session table cannot be queried.
      }
    }
    return undefined
  }
  try {
    const page = workspaceDomain.query('session', {})
    return parseSwarmMode(page.items)
  } catch (_error: unknown) {
    // Workspace domain without a mounted Space cannot answer un-scoped queries.
    return undefined
  }
}

function resolveResidentFromWorkspaceDomain(ctx: Context, sessionId: SessionId): string | undefined {
  const workspaceDomain = optionalService<DuckWorkspaceDomainService>(ctx, 'workspaceDomain')
  if (workspaceDomain?.query === undefined) return undefined
  const spaceIds = listSpaceIdsSafely(ctx)
  const matchItems = (items: readonly Readonly<Record<string, unknown>>[]): string | undefined => {
    for (const row of items) {
      if (!isOpenRowForSession(row, sessionId)) continue
      const agent = typeof row['agent'] === 'string'
        ? row['agent'].trim()
        : typeof row['agentId'] === 'string'
          ? row['agentId'].trim()
          : ''
      if (agent.length > 0) return agent
    }
    return undefined
  }
  if (spaceIds.length > 0) {
    for (const spaceId of spaceIds) {
      try {
        const page = workspaceDomain.query('session', {}, { kind: 'human', id: 'agent-team', spaceId })
        const found = matchItems(page.items)
        if (found !== undefined) return found
      } catch {
        // Skip Spaces whose session table cannot be queried.
      }
    }
    return undefined
  }
  try {
    const page = workspaceDomain.query('session', {})
    return matchItems(page.items)
  } catch {
    // Workspace domain without a mounted Space cannot answer un-scoped queries.
    return undefined
  }
}

/**
 * Resolve the Org Resident bound to one exact Session identity, if any.
 * @param ctx - Cordis context that may optionally carry `residentBindings`, `comms`, `workspaceDomain`, `residents`, and `org`.
 * @param sessionId - Session identity (typically the Team Lead Session).
 * @returns resolved Org resident metadata, or undefined for unbound Sessions or standalone runtimes.
 */
export function resolveSessionOrgResident(
  ctx: Context,
  sessionId: SessionId,
): ResolvedOrgResident | undefined {
  const residents = optionalService<DuckResidentService>(ctx, 'residents')
  if (residents === undefined || (residents.get === undefined && residents.list === undefined)) return undefined

  let residentId: string | undefined
  const bindings = optionalService<DuckResidentBindingService>(ctx, 'residentBindings')
  if (bindings?.boundResidentId !== undefined) {
    try {
      residentId = bindings.boundResidentId(sessionId)
    } catch {
      // Binding lookup failure must not disrupt ordinary Team operations.
    }
  }
  if (residentId === undefined || residentId.length === 0) {
    const comms = optionalService<DuckResidentBindingService>(ctx, 'comms')
    if (comms?.boundResidentId !== undefined) {
      try {
        residentId = comms.boundResidentId(sessionId)
      } catch {
        // Optional comms binding lookup failure degrades cleanly.
      }
    }
  }
  if (residentId === undefined || residentId.length === 0) {
    residentId = resolveResidentFromWorkspaceDomain(ctx, sessionId)
  }
  let resident: DuckResidentView | undefined
  if (residentId !== undefined && residentId.length > 0 && residents.get !== undefined) {
    try {
      resident = residents.get(residentId)
    } catch {
      // Resident registry lookup failure degrades to active-resident fallback.
    }
  }
  if (resident === undefined && residents.list !== undefined) {
    try {
      resident = residents.list().find(row => row.state !== 'archived')
    } catch {
      // Resident registry list failure degrades to unbound identity.
      return undefined
    }
  }
  if (resident === undefined) return undefined
  const org = optionalService<DuckOrgService>(ctx, 'org')
  return hydrateResident(resident, buildResidentPlacements(org))
}

/**
 * Match a candidate teammate specification against a resident list by id, slug,
 * display name, or role title.
 * @param residents - resident records to search.
 * @param query - candidate resident id, teammate name, display name, or role string.
 * @returns the matched resident, or undefined when none matches.
 */
export function matchOrgResidentIn(
  residents: readonly ResolvedOrgResident[],
  query: OrgResidentQuery,
): ResolvedOrgResident | undefined {
  if (residents.length === 0) return undefined

  const norm = (value: string | undefined): string => value?.trim().toLowerCase() ?? ''
  const targetId = norm(query.residentId)
  if (targetId.length > 0) {
    const byId = residents.find(row => row.residentId.toLowerCase() === targetId || row.slug === targetId)
    if (byId !== undefined) return byId
  }

  const candidates = [norm(query.name), norm(query.displayName), norm(query.role)].filter(item => item.length > 0)
  for (const candidate of candidates) {
    const candidateSlug = residentSlug(candidate)
    const exact = residents.find(row =>
      row.residentId.toLowerCase() === candidate
      || row.slug === candidate
      || (candidateSlug.length > 0 && row.slug === candidateSlug)
      || row.displayName.toLowerCase() === candidate
      || (row.roleTitle !== undefined && row.roleTitle.toLowerCase() === candidate))
    if (exact !== undefined) return exact
  }
  return undefined
}

/**
 * Match a candidate teammate specification against active Org Resident agents by id, slug,
 * display name, or role title.
 * @param ctx - Cordis context that may optionally carry `residents` and `org`.
 * @param query - candidate resident id, teammate name, display name, or role string.
 * @returns the matched Org resident, or undefined when no active resident matches.
 */
export function matchOrgResident(
  ctx: Context,
  query: OrgResidentQuery,
): ResolvedOrgResident | undefined {
  return matchOrgResidentIn(listActiveOrgResidents(ctx), query)
}

/**
 * Pick present optional Org identity fields without retaining undefined keys.
 * @param source - record carrying Org identity fields.
 * @returns a new object with only the defined identity fields.
 */
export function pickOrgFields(source: OrgMemberIdentity): OrgMemberIdentity {
  return {
    ...source.residentId === undefined ? {} : { residentId: source.residentId },
    ...source.displayName === undefined ? {} : { displayName: source.displayName },
    ...source.roleTitle === undefined ? {} : { roleTitle: source.roleTitle },
    ...source.teamId === undefined ? {} : { teamId: source.teamId },
    ...source.teamName === undefined ? {} : { teamName: source.teamName },
    ...source.ownerId === undefined ? {} : { ownerId: source.ownerId },
    ...source.avatarSeed === undefined ? {} : { avatarSeed: source.avatarSeed },
  }
}

/**
 * Extract the serializable Org identity fields from one resolved Org Resident.
 * @param resident - resolved Org resident record.
 * @returns plain optional identity fields safe for durable persistence and wire projection.
 */
export function toOrgMemberIdentity(resident: ResolvedOrgResident): OrgMemberIdentity {
  return {
    residentId: resident.residentId,
    displayName: resident.displayName,
    ...resident.roleTitle === undefined ? {} : { roleTitle: resident.roleTitle },
    ...resident.teamId === undefined ? {} : { teamId: resident.teamId },
    ...resident.teamName === undefined ? {} : { teamName: resident.teamName },
    ...resident.ownerId === undefined ? {} : { ownerId: resident.ownerId },
    avatarSeed: resident.avatarSeed,
  }
}

/**
 * Merge explicit caller-supplied Org identity overrides over a matched Org Resident.
 * @param explicit - optional Org fields supplied directly on a request.
 * @param matched - optional Org resident matched from the Host registry.
 * @returns merged identity omitting undefined keys.
 */
export function mergeOrgIdentity(
  explicit: OrgMemberIdentity | undefined,
  matched: ResolvedOrgResident | undefined,
): OrgMemberIdentity {
  const base = matched === undefined ? {} : toOrgMemberIdentity(matched)
  const residentId = explicit?.residentId ?? base.residentId
  const displayName = explicit?.displayName ?? base.displayName
  const roleTitle = explicit?.roleTitle ?? base.roleTitle
  const teamId = explicit?.teamId ?? base.teamId
  const teamName = explicit?.teamName ?? base.teamName
  const ownerId = explicit?.ownerId ?? base.ownerId
  const avatarSeed = explicit?.avatarSeed ?? base.avatarSeed ?? residentId
  return {
    ...residentId === undefined ? {} : { residentId },
    ...displayName === undefined ? {} : { displayName },
    ...roleTitle === undefined ? {} : { roleTitle },
    ...teamId === undefined ? {} : { teamId },
    ...teamName === undefined ? {} : { teamName },
    ...ownerId === undefined ? {} : { ownerId },
    ...avatarSeed === undefined ? {} : { avatarSeed },
  }
}

/**
 * Format a concise persona/charter prompt prefix when spawning a teammate backed by an Org Resident.
 * @param resident - resolved Org resident record.
 * @returns formatted system/persona preamble, or undefined when the resident has no charter text.
 */
export function buildOrgPersonaPrefix(resident: ResolvedOrgResident): string | undefined {
  if (resident.personaPrompt === undefined || resident.personaPrompt.length === 0) return undefined
  const headerParts = [
    `Org Agent: ${resident.displayName}`,
    resident.roleTitle !== undefined ? `Role: ${resident.roleTitle}` : '',
    resident.teamName !== undefined ? `Team: ${resident.teamName}` : '',
  ].filter(part => part.length > 0)
  return `[${headerParts.join(' · ')}]\n${resident.personaPrompt}`
}

/** Tag applied to Team-spawned specialist Org Residents for identification and CRUD governance. */
export const TEAM_SPECIALIST_TAG = 'team-specialist'

const PERM_RANK: Readonly<Record<OrgPluginPermission, number>> = {
  read: 1,
  ask: 2,
  write: 3,
}

const EXECUTION_PLUGIN_PATTERN = /(?:^|[-/:])(shell|subprocess|terminal|computer-use|browser-use)(?:$|-)/iu
const COORDINATION_PLUGIN_PATTERN = /(?:^|[-/:])(agent-team|agent-bus|memory|todo|goal|workspace-domain)(?:$|-)/iu

function isOrgPluginPermission(value: unknown): value is OrgPluginPermission {
  return value === 'read' || value === 'ask' || value === 'write'
}

function minOrgPermission(left: OrgPluginPermission, right: OrgPluginPermission): OrgPluginPermission {
  return PERM_RANK[left] <= PERM_RANK[right] ? left : right
}

function readLeadPluginPermissions(
  lead: DuckResidentView | undefined,
): Readonly<Record<string, OrgPluginPermission>> | undefined {
  const caps = lead?.charter?.capabilities
  if (caps === undefined) return undefined
  if (caps.pluginPermissions !== undefined) {
    const out: Record<string, OrgPluginPermission> = {}
    for (const [pluginId, level] of Object.entries(caps.pluginPermissions)) {
      if (isOrgPluginPermission(level)) out[pluginId] = level
    }
    return out
  }
  const fallbackIds = [
    ...(caps.plugins ?? []),
    ...(caps.mcpServers ?? []).map(server => `mcp:${server}`),
  ]
  if (fallbackIds.length === 0) return undefined
  return Object.fromEntries(fallbackIds.map(id => [id, 'read' as const]))
}

/**
 * Derive least-privilege `pluginPermissions` for a Team-spawned specialist agent, strictly
 * capped so no plugin permission ever exceeds the Team Lead's granted permissions.
 * @param leadPermissions - plugin permissions held by the Lead resident, or undefined when the Lead declares none.
 * @param requestedPermissions - optional narrower permission preferences for the specialist.
 * @returns least-privilege plugin permission map bounded by the Lead's grants.
 */
export function deriveSpecialistPluginPermissions(
  leadPermissions: Readonly<Record<string, OrgPluginPermission>> | undefined,
  requestedPermissions?: Readonly<Record<string, OrgPluginPermission>>,
): Record<string, OrgPluginPermission> {
  if (leadPermissions === undefined) {
    const baseline: Record<string, OrgPluginPermission> = { files: 'read', web: 'read' }
    if (requestedPermissions === undefined) return baseline
    const narrowed: Record<string, OrgPluginPermission> = {}
    for (const [pluginId, baseLevel] of Object.entries(baseline)) {
      const req = requestedPermissions[pluginId]
      if (req !== undefined) narrowed[pluginId] = minOrgPermission(baseLevel, req)
    }
    return narrowed
  }

  const derived: Record<string, OrgPluginPermission> = {}
  for (const [pluginId, leadLevel] of Object.entries(leadPermissions)) {
    if (pluginId === 'agents') continue
    const ceiling: OrgPluginPermission = EXECUTION_PLUGIN_PATTERN.test(pluginId)
      ? 'ask'
      : COORDINATION_PLUGIN_PATTERN.test(pluginId)
        ? 'write'
        : 'read'
    let effective = minOrgPermission(leadLevel, ceiling)
    if (requestedPermissions !== undefined) {
      if (!Object.hasOwn(requestedPermissions, pluginId)) continue
      const requested = requestedPermissions[pluginId]
      if (requested === undefined) continue
      effective = minOrgPermission(effective, requested)
    }
    derived[pluginId] = effective
  }
  return derived
}

/** Input for auto-provisioning a durable Org Resident for an unmatched Team specialist worker. */
export interface ProvisionSpecialistOrgResidentRequest {
  readonly name: string
  readonly roleTitle?: string
  readonly description: string
  readonly brief?: string
  readonly model?: string
  readonly leadResidentId?: string
  readonly leadOwnerId?: string
  readonly requestedPermissions?: Readonly<Record<string, OrgPluginPermission>>
}

function uniqueSpecialistName(
  rawName: string,
  existingResidents: readonly DuckResidentView[],
): string {
  const cleaned = rawName.trim().slice(0, 40).trimEnd() || 'Specialist'
  const taken = new Set(
    existingResidents
      .filter(row => row.state !== 'archived')
      .map(row => row.name.trim().toLowerCase()),
  )
  if (!taken.has(cleaned.toLowerCase())) return cleaned
  for (let idx = 2; idx < 1_000; idx += 1) {
    const suffix = ` ${idx}`
    const candidate = `${cleaned.slice(0, Math.max(1, 40 - suffix.length)).trimEnd()}${suffix}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return `${cleaned.slice(0, 32)}-${randomUUID().slice(0, 6)}`
}

function resolveSpaceAndManager(
  ctx: Context,
  leadView: DuckResidentView | undefined,
  leadOwnerId: string | undefined,
): { readonly spaceId?: string; readonly principalId?: string } {
  const spaces = optionalService<DuckSpaceRegistryService>(ctx, 'spaceRegistry')
  let spaceId = leadView?.charter?.personaPage?.spaceId
  if ((spaceId === undefined || spaceId.length === 0) && spaces?.listSpaces !== undefined) {
    try {
      spaceId = spaces.listSpaces()[0]?.id
    } catch {
      // Optional space registry may be unavailable during shutdown.
    }
  }
  let principalId = leadView?.charter?.escalation?.find(
    member => member.kind === 'human' && member.principal !== undefined,
  )?.principal ?? leadOwnerId
  if (
    (principalId === undefined || principalId.length === 0)
    && spaceId !== undefined
    && spaces?.listMembers !== undefined
  ) {
    try {
      const manager = spaces.listMembers(spaceId).find(
        row => (row.status === undefined || row.status === 'active') && (row.role === 'owner' || row.role === 'admin'),
      )
      principalId = manager?.principalId
    } catch {
      // Optional space membership read failed; continue with remaining provisioning paths.
    }
  }
  return {
    ...spaceId === undefined ? {} : { spaceId },
    ...principalId === undefined ? {} : { principalId },
  }
}

function buildSpecialistPrompt(description: string, brief: string | undefined): string {
  const parts = [
    `[${TEAM_SPECIALIST_TAG}] ${description.trim()}`,
    brief !== undefined && brief.trim().length > 0 ? brief.trim() : '',
  ].filter(part => part.length > 0)
  return parts.join('\n\n').slice(0, 2_000)
}

function fallbackHydratedSpecialist(
  residentId: string,
  name: string,
  roleTitle: string | undefined,
  model: string | undefined,
  personaPrompt: string,
  ownerId: string | undefined,
): ResolvedOrgResident {
  const slug = residentSlug(name) || residentSlug(roleTitle ?? '') || 'specialist'
  return {
    residentId,
    displayName: name,
    slug,
    ...roleTitle === undefined || roleTitle.trim().length === 0 ? {} : { roleTitle: roleTitle.trim() },
    ...ownerId === undefined ? {} : { ownerId },
    avatarSeed: residentId,
    ...model === undefined || model.trim().length === 0 ? {} : { model: model.trim() },
    personaPrompt,
    state: 'active',
  }
}

interface SpecialistProvisioningContext {
  readonly residents: DuckResidentService
  readonly org: DuckOrgService | undefined
  readonly safeName: string
  readonly roleTitle: string
  readonly model: string | undefined
  readonly systemPrompt: string
  readonly pluginPermissions: Readonly<Record<string, OrgPluginPermission>>
  readonly spaceId: string | undefined
  readonly principalId: string | undefined
  readonly workspaceDomain: DuckWorkspaceDomainService | undefined
  readonly agentManagement: DuckAgentManagementService | undefined
  readonly agentLifecycle: DuckAgentLifecycleService | undefined
  readonly hasProvisioningHook: boolean
}

function resolveSpecialistProvisioningContext(
  ctx: Context,
  request: ProvisionSpecialistOrgResidentRequest,
  extraExistingResidents: readonly DuckResidentView[] = [],
): SpecialistProvisioningContext | undefined {
  const residents = optionalService<DuckResidentService>(ctx, 'residents')
  if (residents === undefined) return undefined

  let existingRows: readonly DuckResidentView[] = []
  if (residents.list !== undefined) {
    try {
      existingRows = residents.list()
    } catch {
      existingRows = []
    }
  }
  const allExistingRows = extraExistingResidents.length === 0
    ? existingRows
    : [...existingRows, ...extraExistingResidents]

  let leadView: DuckResidentView | undefined
  if (request.leadResidentId !== undefined && residents.get !== undefined) {
    try {
      leadView = residents.get(request.leadResidentId)
    } catch {
      leadView = undefined
    }
  }

  const safeName = uniqueSpecialistName(request.name, allExistingRows)
  const roleTitle = request.roleTitle?.trim() || safeName
  const model = request.model?.trim() || leadView?.charter?.capabilities?.model?.trim() || undefined
  const systemPrompt = buildSpecialistPrompt(request.description, request.brief)
  const leadPerms = readLeadPluginPermissions(leadView)
  const pluginPermissions = deriveSpecialistPluginPermissions(leadPerms, request.requestedPermissions)
  const { spaceId, principalId } = resolveSpaceAndManager(ctx, leadView, request.leadOwnerId)
  const org = optionalService<DuckOrgService>(ctx, 'org')
  const workspaceDomain = optionalService<DuckWorkspaceDomainService>(ctx, 'workspaceDomain')
  const agentManagement = optionalService<DuckAgentManagementService>(ctx, 'agentManagement')
  const agentLifecycle = optionalService<DuckAgentLifecycleService>(ctx, 'agentLifecycle')
  const hasProvisioningHook = typeof residents.create === 'function'
    || (typeof workspaceDomain?.act === 'function' && spaceId !== undefined && principalId !== undefined)
    || (typeof agentManagement?.create === 'function' && spaceId !== undefined && principalId !== undefined && model !== undefined)
    || (typeof agentLifecycle?.create === 'function' && request.leadResidentId !== undefined && model !== undefined)

  return {
    residents,
    org,
    safeName,
    roleTitle,
    model,
    systemPrompt,
    pluginPermissions,
    spaceId,
    principalId,
    workspaceDomain,
    agentManagement,
    agentLifecycle,
    hasProvisioningHook,
  }
}

/**
 * Pure, side-effect-free preview of the Org Resident that {@link provisionSpecialistOrgResident}
 * would create during spawn execution, used by wave preflight to simulate residentId and
 * displayName claims for later tasks in the same wave.
 * @param ctx - Cordis context that may optionally carry Org provisioning services.
 * @param request - specialist name, role, description, model, and Lead identity context.
 * @param previewId - synthetic non-colliding resident id assigned to the simulated record.
 * @param extraResidents - specialists already simulated for earlier tasks in the same wave.
 * @returns the simulated {@link ResolvedOrgResident}, or undefined when no provisioning hook is available.
 */
export function previewSpecialistOrgResident(
  ctx: Context,
  request: ProvisionSpecialistOrgResidentRequest,
  previewId: string,
  extraResidents: readonly ResolvedOrgResident[] = [],
): ResolvedOrgResident | undefined {
  const extraViews: DuckResidentView[] = extraResidents.map(row => ({
    id: row.residentId,
    name: row.displayName,
    state: 'active',
  }))
  const resolved = resolveSpecialistProvisioningContext(ctx, request, extraViews)
  if (resolved === undefined || !resolved.hasProvisioningHook) return undefined
  return fallbackHydratedSpecialist(
    previewId,
    resolved.safeName,
    resolved.roleTitle,
    resolved.model,
    resolved.systemPrompt,
    resolved.principalId,
  )
}

/**
 * Auto-provision a durable Org Resident in the Lead's Space when a Team spawns a specialist
 * worker without an existing unclaimed Org Resident. Permissions are strictly capped by the
 * Lead's own `pluginPermissions`. Degrades cleanly to `undefined` when no Org provisioning
 * service is mounted (such as standalone headless tests).
 * @param ctx - Cordis context that may optionally carry `residents`, `workspaceDomain`, `agentManagement`, or `agentLifecycle`.
 * @param request - specialist name, role, mission brief, model, and Lead identity context.
 * @returns the provisioned {@link ResolvedOrgResident}, or undefined when Org provisioning is unavailable.
 */
export async function provisionSpecialistOrgResident(
  ctx: Context,
  request: ProvisionSpecialistOrgResidentRequest,
): Promise<ResolvedOrgResident | undefined> {
  const resolved = resolveSpecialistProvisioningContext(ctx, request)
  if (resolved === undefined) return undefined
  const {
    residents,
    org,
    safeName,
    roleTitle,
    model,
    systemPrompt,
    pluginPermissions,
    spaceId,
    principalId,
    workspaceDomain,
    agentManagement,
    agentLifecycle,
  } = resolved

  const hydrateById = (createdId: string): ResolvedOrgResident => {
    if (residents.get !== undefined) {
      try {
        const stored = residents.get(createdId)
        if (stored !== undefined) return hydrateResident(stored, buildResidentPlacements(org))
      } catch {
        // Fall through to synthesized resident view when immediate read fails.
      }
    }
    return fallbackHydratedSpecialist(createdId, safeName, roleTitle, model, systemPrompt, principalId)
  }

  // 1. Direct `residents.create` helper when exposed by the resident service.
  if (typeof residents.create === 'function') {
    try {
      const plugins = Object.keys(pluginPermissions).filter(id => !id.startsWith('mcp:'))
      const mcpServers = Object.keys(pluginPermissions)
        .filter(id => id.startsWith('mcp:'))
        .map(id => id.slice(4))
      const created = await residents.create({
        name: safeName,
        roleTitle,
        ...spaceId === undefined ? {} : { spaceId },
        ...request.leadResidentId === undefined ? {} : { createdBy: request.leadResidentId },
        tags: [TEAM_SPECIALIST_TAG],
        charter: {
          role: { title: roleTitle },
          purpose: request.description.trim(),
          capabilities: {
            ...model === undefined ? {} : { model },
            systemPrompt,
            skills: [],
            mcpServers,
            plugins,
            pluginPermissions,
          },
        },
      })
      return hydrateResident(created, buildResidentPlacements(org))
    } catch {
      // Fall through to workspace/lifecycle provisioning if direct creation is rejected.
    }
  }

  // 2. Canonical `workspaceDomain` `createAgent` action (syncs Org UI + profile + charter).
  if (typeof workspaceDomain?.act === 'function' && spaceId !== undefined && principalId !== undefined) {
    try {
      const result = await workspaceDomain.act(
        'createAgent',
        {
          name: safeName,
          role: roleTitle,
          title: roleTitle,
          about: `[${TEAM_SPECIALIST_TAG}] ${request.description.trim()}`.slice(0, 2_000),
          ...model === undefined ? {} : { model },
          prompt: systemPrompt,
          perms: pluginPermissions,
        },
        { kind: 'human', id: principalId, spaceId },
      )
      if (result.ok && typeof result.value === 'string' && result.value.length > 0) {
        return hydrateById(result.value)
      }
    } catch {
      // Fall through to direct lifecycle services if workspace action is unavailable.
    }
  }

  // 3. `agentManagement.create` when ResidentProfileController is mounted without workspace-people.
  if (
    typeof agentManagement?.create === 'function'
    && spaceId !== undefined
    && principalId !== undefined
    && model !== undefined
  ) {
    try {
      const created = await agentManagement.create(
        { principalId, spaceId },
        {
          requestId: randomUUID(),
          name: safeName,
          model,
          systemPrompt,
          pluginPermissions,
        },
      )
      return hydrateById(created.residentId)
    } catch {
      // Fall through to agentLifecycle if management creation is unavailable.
    }
  }

  // 4. `agentLifecycle.create` on behalf of the Lead resident.
  if (
    typeof agentLifecycle?.create === 'function'
    && request.leadResidentId !== undefined
    && model !== undefined
  ) {
    try {
      const created = await agentLifecycle.create(
        request.leadResidentId,
        {
          requestId: randomUUID(),
          name: safeName,
          model,
          systemPrompt,
          pluginPermissions,
        },
      )
      return hydrateById(created.residentId)
    } catch {
      // Degrade gracefully when the Lead lacks workforce autonomy or limit is reached.
    }
  }

  return undefined
}

/**
 * Register a live Session-to-Resident binding on `ctx.residentBindings` so autonomy permission
 * checks enforce the specialist's charter immediately, auto-cleaning on Session disposal.
 * @param ctx - Cordis context that may optionally carry `residentBindings`.
 * @param sessionId - spawned teammate Session identity.
 * @param residentId - canonical Org Resident identity to bind.
 * @returns disposer that removes the binding early (for example when spawn activation fails).
 */
export function bindSessionOrgResident(
  ctx: Context,
  sessionId: SessionId,
  residentId: string,
): () => void {
  const bindings = optionalService<DuckResidentBindingService>(ctx, 'residentBindings')
  if (typeof bindings?.registerSessionBinding !== 'function') return () => undefined
  let unregisterBinding: (() => void) | undefined
  try {
    unregisterBinding = bindings.registerSessionBinding(sessionId, residentId)
  } catch {
    return () => undefined
  }
  let disposed = false
  let stopDisposed: (() => void) | undefined
  const release = (): void => {
    if (disposed) return
    disposed = true
    stopDisposed?.()
    stopDisposed = undefined
    unregisterBinding?.()
    unregisterBinding = undefined
  }
  try {
    stopDisposed = ctx.on('session/disposed', (session) => {
      if ((session as { readonly id?: SessionId }).id === sessionId) release()
    })
  } catch {
    // Context without session/disposed events still allows explicit release.
  }
  return release
}

/** Team event discriminants mirrored into the durable `swarmHistory` index when mounted. */
export type SwarmHistoryTeamEventType = 'team/wave' | 'team/span' | 'team/handoff' | 'team/state' | 'team/task'

/**
 * Resolve the owning Space id for a Team Lead Session without cross-Space guessing.
 * @param ctx - Cordis context carrying optional Org/Workspace services.
 * @param sessionId - Lead Session identity.
 * @param headerSpaceId - optional Space id recorded on the Session header.
 * @returns owning Space id when determinable, otherwise undefined.
 */
export function resolveTeamSpaceId(
  ctx: Context,
  sessionId: SessionId,
  headerSpaceId?: string,
): string | undefined {
  const residents = optionalService<DuckResidentService>(ctx, 'residents')
  const bindings = optionalService<DuckResidentBindingService>(ctx, 'residentBindings')
  const boundId = bindings?.boundResidentId?.(sessionId)
  if (boundId !== undefined && residents?.get !== undefined) {
    const boundSpace = residents.get(boundId)?.charter?.personaPage?.spaceId
    if (boundSpace !== undefined && boundSpace.trim().length > 0) return boundSpace
  }
  const workspaceDomain = optionalService<DuckWorkspaceDomainService>(ctx, 'workspaceDomain')
  const spaces = optionalService<DuckSpaceRegistryService>(ctx, 'spaceRegistry')
  let activeSpaceIds: string[] = []
  if (spaces?.listSpaces !== undefined) {
    try {
      activeSpaceIds = spaces.listSpaces()
        .filter(space => space.deleted !== true)
        .map(space => space.id)
    } catch {
      // Space registry may be unavailable during teardown.
      activeSpaceIds = []
    }
  }
  if (workspaceDomain?.query !== undefined) {
    for (const spaceId of activeSpaceIds) {
      try {
        const page = workspaceDomain.query('session', {}, { kind: 'human', id: 'agent-team', spaceId })
        if (page.items.some(row => isOpenRowForSession(row, sessionId))) return spaceId
      } catch {
        // Ignore unavailable workspace domain during startup or shutdown.
      }
    }
  }
  if (headerSpaceId !== undefined && headerSpaceId.trim().length > 0) return headerSpaceId.trim()
  return activeSpaceIds.length === 1 ? activeSpaceIds[0] : undefined
}

/**
 * Forward one committed Team telemetry event into the optional durable `ctx.swarmHistory` index.
 * @param ctx - Cordis context that may optionally carry `swarmHistory`.
 * @param sessionId - Lead Session identity.
 * @param type - Team telemetry event discriminant.
 * @param data - event payload.
 * @param headerSpaceId - optional Space id from the Session header.
 */
export function publishSwarmHistoryEvent(
  ctx: Context,
  sessionId: SessionId,
  type: SwarmHistoryTeamEventType,
  data: unknown,
  headerSpaceId?: string,
): void {
  const history = optionalService<DuckSwarmHistoryService>(ctx, 'swarmHistory')
  if (typeof history?.recordTeamEvent !== 'function') return
  const spaceId = resolveTeamSpaceId(ctx, sessionId, headerSpaceId)
  if (spaceId === undefined) return
  try {
    history.recordTeamEvent({
      spaceId,
      sessionId,
      type,
      data,
      timestamp: Date.now(),
    })
  } catch {
    // Telemetry indexing must never fail a committed Team transaction.
  }
}
