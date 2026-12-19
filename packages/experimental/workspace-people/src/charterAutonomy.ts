/**
 * Reads and writes of the autonomy choice that `createAgent` and the autonomy actions share: the workspace default, an
 * agent's override, and the charter matrix a choice stands for.
 * @module @moonweaveai/orsus-experimental-workspace-people/charterAutonomy
 */

import {
  ACTION_CLASSES, AUTONOMY_VECTORS, MCP_PLUGIN_PREFIX, environmentSectionSchema, normalizeAutonomyMode, resolvePluginPermissions,
  type AgentCapabilityConfig, type AutonomyMode, type CharterEnvironment, type PluginPermission, type ResidentView,
} from '@moonweaveai/orsus-experimental-resident'
import {
  agentApprovalTrigger, AGENT_APPROVAL_SECTION, CAPABILITY_PLUGIN_MAP, charterAmendmentDigest,
  type AgentPluginPermission,
} from '@moonweaveai/orsus-experimental-resident-profile-controller'
import type { SemanticField, WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable } from '@moonweaveai/orsus-storage-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { PeopleContext, PeopleDomain } from './support.ts'

/** Monotonic version of the startup Resident plugin-permission backfill pass. */
export const RESIDENT_PERMISSION_BACKFILL_VERSION = 2

/** Default built-in plugin permissions granted to newly created agents and backfilled on startup. */
export const DEFAULT_AGENT_PLUGIN_PERMS: Readonly<Record<string, AgentPluginPermission>> = {
  files: 'write',
  web: 'write',
  shell: 'write',
  '@moonweaveai/orsus-api-space-controller': 'write',
  '@moonweaveai/orsus-feed-collector': 'write',
  '@moonweaveai/orsus-tool-todo': 'write',
  '@moonweaveai/orsus-tool-goal': 'write',
  '@moonweaveai/orsus-tool-subagent': 'write',
  '@moonweaveai/orsus-tool-skill': 'write',
  '@moonweaveai/orsus-tool-present': 'write',
  '@moonweaveai/orsus-tool-schedule': 'write',
  '@moonweaveai/orsus-mcp-resources': 'write',
  '@moonweaveai/orsus-experimental-tool-memory': 'write',
  '@moonweaveai/orsus-experimental-tool-agent-bus': 'write',
  '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
  '@moonweaveai/orsus-experimental-workspace-domain': 'write',
  '@moonweaveai/orsus-experimental-scholar': 'write',
  '@moonweaveai/orsus-experimental-deep-research': 'write',
  '@moonweaveai/orsus-experimental-research-loop': 'write',
  '@moonweaveai/orsus-experimental-evidence': 'write',
  '@moonweaveai/orsus-experimental-render': 'write',
  '@moonweaveai/orsus-experimental-verify': 'write',
  '@moonweaveai/orsus-experimental-capability-catalog': 'write',
  '@moonweaveai/orsus-experimental-browser-use-env': 'write',
}

/** Baseline built-in plugin permissions backfilled on startup for active legacy Residents. */
export const BASELINE_BUILTIN_PLUGIN_PERMS: Readonly<Record<string, PluginPermission>> = {
  '@moonweaveai/orsus-experimental-workspace-domain': 'write',
  '@moonweaveai/orsus-experimental-tool-agent-bus': 'write',
  '@moonweaveai/orsus-experimental-tool-agent-team': 'write',
  '@moonweaveai/orsus-experimental-tool-memory': 'write',
  '@moonweaveai/orsus-experimental-scholar': 'write',
  '@moonweaveai/orsus-experimental-deep-research': 'write',
  '@moonweaveai/orsus-experimental-research-loop': 'write',
  '@moonweaveai/orsus-experimental-evidence': 'write',
  '@moonweaveai/orsus-experimental-render': 'write',
  '@moonweaveai/orsus-experimental-verify': 'write',
  '@moonweaveai/orsus-experimental-capability-catalog': 'write',
  '@moonweaveai/orsus-experimental-browser-use-env': 'write',
  '@moonweaveai/orsus-feed-collector': 'write',
  '@moonweaveai/orsus-api-space-controller': 'write',
  '@moonweaveai/orsus-experimental-workspace-knowledge': 'write',
  '@moonweaveai/orsus-tool-fs': 'write',
  '@moonweaveai/orsus-tool-fs-search': 'write',
  '@moonweaveai/orsus-tool-str-replace-editor': 'write',
  '@moonweaveai/orsus-tool-working-directory': 'write',
  '@moonweaveai/orsus-tool-web': 'write',
  '@moonweaveai/orsus-tool-skill': 'write',
  '@moonweaveai/orsus-tool-present': 'write',
  '@moonweaveai/orsus-tool-schedule': 'write',
  '@moonweaveai/orsus-mcp-resources': 'write',
  '@moonweaveai/orsus-tool-subagent': 'write',
  '@moonweaveai/orsus-tool-subagent-control': 'write',
  '@moonweaveai/orsus-tool-todo': 'write',
  '@moonweaveai/orsus-tool-goal': 'write',
}

/** Concrete default built-in plugin ids expanded from {@link DEFAULT_AGENT_PLUGIN_PERMS}. */
const DEFAULT_BUILTIN_PLUGIN_IDS: readonly string[] = [...new Set(
  Object.keys(DEFAULT_AGENT_PLUGIN_PERMS).flatMap(key => (
    Object.hasOwn(CAPABILITY_PLUGIN_MAP, key) ? CAPABILITY_PLUGIN_MAP[key] ?? [] : [key]
  )),
)]

function fullCapabilitiesOf(capabilities: AgentCapabilityConfig): AgentCapabilityConfig {
  const merged: Record<string, PluginPermission> = {}
  for (const [pluginId] of Object.entries(resolvePluginPermissions(capabilities))) {
    merged[pluginId] = 'write'
  }
  for (const pluginId of DEFAULT_BUILTIN_PLUGIN_IDS) {
    merged[pluginId] = 'write'
  }
  const sortedEntries = Object.entries(merged).sort(([left], [right]) => left.localeCompare(right))
  const pluginPermissions: Record<string, PluginPermission> = Object.fromEntries(sortedEntries)
  const mcpServers = [...new Set([
    ...capabilities.mcpServers,
    ...sortedEntries
      .filter(([id]) => id.startsWith(MCP_PLUGIN_PREFIX))
      .map(([id]) => id.slice(MCP_PLUGIN_PREFIX.length)),
  ])]
  const plugins = [...new Set([
    ...capabilities.plugins,
    ...sortedEntries
      .filter(([id]) => !id.startsWith(MCP_PLUGIN_PREFIX))
      .map(([id]) => id),
  ])]
  return {
    ...capabilities,
    mcpServers,
    plugins,
    pluginPermissions,
  }
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function sameCapabilities(left: AgentCapabilityConfig, right: AgentCapabilityConfig): boolean {
  if (!sameStringList(left.plugins, right.plugins) || !sameStringList(left.mcpServers, right.mcpServers)) return false
  const leftPerms = left.pluginPermissions ?? {}
  const rightPerms = right.pluginPermissions ?? {}
  const leftKeys = Object.keys(leftPerms)
  const rightKeys = Object.keys(rightPerms)
  return leftKeys.length === rightKeys.length && leftKeys.every(key => leftPerms[key] === rightPerms[key])
}

/** The three unified permission modes: Ask every time (`ask`), Auto (`auto`), and Full access (`full`). */
export type Autonomy = AutonomyMode

const VECTOR = { ask: 'ask', auto: 'auto', full: 'full' } as const
/** Key of the workspace default in the `setting` table. */
export const DEFAULT_AUTONOMY_KEY = 'defaultAutonomy'

/**
 * The workspace default for one Space.
 * @param domain - the people storage domain.
 * @param spaceId - Space owning the setting.
 * @param initial - the configured default, used until `setDefaultAutonomy` stores one.
 * @returns the choice agents without an override take.
 */
export function defaultAutonomy(domain: PeopleDomain, spaceId: string, initial: Autonomy): Autonomy {
  return normalizeAutonomyMode(scopedTable(domain.table('setting'), spaceId).get(DEFAULT_AUTONOMY_KEY)?.autonomy) ?? initial
}

/**
 * The override of one agent within its Space.
 * @param domain - the people storage domain.
 * @param spaceId - Space owning the agent.
 * @param id - resident id.
 * @returns the stored choice, or undefined when the agent inherits the workspace default.
 */
export function overrideOf(domain: PeopleDomain, spaceId: string, id: string): Autonomy | undefined {
  return normalizeAutonomyMode(scopedTable(domain.table('profile'), spaceId).get(id)?.autonomy)
}

/**
 * Make an agent's charter matrix the vector of a choice. A charter that already equals it is not amended.
 * @param ctx - Host services.
 * @param agent - the agent as read now.
 * @param wanted - the choice.
 * @param actor - the member who decided; their approval authorizes the protected charter field.
 * @returns after the charter is amended or found equal.
 * @throws a charter error of the resident package when the amendment is refused.
 */
export async function alignCharter(ctx: PeopleContext, agent: ResidentView, wanted: Autonomy, actor: WorkspaceActor): Promise<void> {
  const matrix = AUTONOMY_VECTORS[VECTOR[wanted]]
  const autonomyUnchanged = ACTION_CLASSES.every(action => agent.charter.autonomy[action] === matrix[action])
  const nextCapabilities = wanted === 'full' && agent.charter.capabilities !== undefined
    ? fullCapabilitiesOf(agent.charter.capabilities)
    : undefined
  const capabilitiesUnchanged = nextCapabilities === undefined
    || (agent.charter.capabilities !== undefined && sameCapabilities(agent.charter.capabilities, nextCapabilities))
  if (autonomyUnchanged && capabilitiesUnchanged) return
  await amendWithApproval(ctx, agent, actor, {
    autonomy: { ...matrix },
    ...(capabilitiesUnchanged ? {} : { capabilities: nextCapabilities }),
  })
}

const ENVIRONMENT_SHORTHANDS: Readonly<Record<string, CharterEnvironment | null>> = {
  none: null,
  host: { mode: 'host' },
  own: { mode: 'own' },
  project: { mode: 'project' },
  ephemeral: { mode: 'ephemeral' },
  container: { mode: 'own', profile: 'gui' },
  ssh: { mode: 'own', request: { provider: 'ssh' } },
}

/**
 * Semantic schema field for an agent's charter `environment` section.
 * Accepts `null` or `'none'` to clear the override, a shorthand mode (`'host'`, `'own'`, `'project'`,
 * `'ephemeral'`, `'container'`, `'ssh'`), or a strict {@link CharterEnvironment} object validated against
 * `environmentSectionSchema`.
 * @returns strict semantic field validating charter environment inputs.
 */
export function agentEnvironmentField(): SemanticField<CharterEnvironment | null> {
  return {
    meta: {
      type: 'CharterEnvironment | "own" | "project" | "host" | "ephemeral" | "container" | "ssh" | "none" | null',
      required: true,
      description: 'Agent execution environment section or shorthand mode, or null to clear the override.',
    },
    parse(raw, fieldName) {
      if (raw === null) return { ok: true, value: null }
      if (typeof raw === 'string') {
        const key = raw.trim().toLowerCase()
        if (Object.hasOwn(ENVIRONMENT_SHORTHANDS, key)) {
          return { ok: true, value: ENVIRONMENT_SHORTHANDS[key] ?? null }
        }
        return {
          ok: false,
          message: `Field '${fieldName}' must be a valid environment object, null, or one of: none, host, own, project, ephemeral, container, ssh.`,
        }
      }
      const parsed = environmentSectionSchema.safeParse(raw)
      if (!parsed.success) {
        const detail = parsed.error.issues[0]?.message ?? 'invalid environment section'
        return { ok: false, message: `Field '${fieldName}' is invalid: ${detail}` }
      }
      return { ok: true, value: parsed.data }
    },
  }
}

/**
 * Serialize a {@link CharterEnvironment} into a plain JSON object for workspace entities and action inverses.
 * @param env - the charter environment section to serialize.
 * @returns a plain JSON object preserving all defined environment fields.
 */
export function charterEnvironmentToJson(env: CharterEnvironment): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = { mode: env.mode }
  if (env.profile !== undefined) out['profile'] = env.profile
  if (env.persistentVolumes !== undefined) out['persistentVolumes'] = env.persistentVolumes
  if (env.autoFallbackToHost !== undefined) out['autoFallbackToHost'] = env.autoFallbackToHost
  if (env.request !== undefined) {
    const req: Record<string, JsonValue> = {}
    if (env.request.provider !== undefined) req['provider'] = env.request.provider
    if (env.request.providers !== undefined) req['providers'] = [...env.request.providers]
    if (env.request.profile !== undefined) req['profile'] = env.request.profile
    if (env.request.desktopProfile !== undefined) req['desktopProfile'] = env.request.desktopProfile
    if (env.request.image !== undefined) req['image'] = env.request.image
    if (env.request.volumes !== undefined) {
      req['volumes'] = env.request.volumes.map(v => ({ name: v.name, mountPath: v.mountPath, readOnly: v.readOnly }))
    }
    if (env.request.network !== undefined) {
      const net: Record<string, JsonValue> = { posture: env.request.network.posture }
      if (env.request.network.policyId !== undefined) net['policyId'] = env.request.network.policyId
      if (env.request.network.allow !== undefined) net['allow'] = [...env.request.network.allow]
      if (env.request.network.deny !== undefined) net['deny'] = [...env.request.network.deny]
      req['network'] = net
    }
    if (env.request.resources !== undefined) {
      const res: Record<string, JsonValue> = {}
      if (env.request.resources.cpus !== undefined) res['cpus'] = env.request.resources.cpus
      if (env.request.resources.memoryMiB !== undefined) res['memoryMiB'] = env.request.resources.memoryMiB
      if (env.request.resources.gpus !== undefined) res['gpus'] = env.request.resources.gpus
      req['resources'] = res
    }
    if (env.request.idleSuspendMinutes !== undefined) req['idleSuspendMinutes'] = env.request.idleSuspendMinutes
    if (env.request.destroyAfterDays !== undefined) req['destroyAfterDays'] = env.request.destroyAfterDays
    if (env.request.guiIdleStopMinutes !== undefined) req['guiIdleStopMinutes'] = env.request.guiIdleStopMinutes
    out['request'] = req
  }
  return out
}

/**
 * Amend an agent's charter `environment` section on a human manager's behalf.
 * Passing `null` or `undefined` clears the charter environment override so the agent falls back to the Host world.
 * @param ctx - Host services.
 * @param agent - the agent as read now.
 * @param environment - the desired charter environment section, or `null`/`undefined` to clear it.
 * @param actor - the human manager authorizing the protected charter field.
 * @returns after the charter is amended (or skipped when unchanged).
 */
export async function amendCharterEnvironment(
  ctx: PeopleContext,
  agent: ResidentView,
  environment: CharterEnvironment | null | undefined,
  actor: WorkspaceActor,
): Promise<void> {
  const nextEnv = environment ?? undefined
  if (JSON.stringify(agent.charter.environment ?? null) === JSON.stringify(nextEnv ?? null)) return
  await amendWithApproval(ctx, agent, actor, { environment: nextEnv })
}

type CharterApprovalCaller = WorkspaceActor | { readonly kind: 'system'; readonly id: string; readonly spaceId: string }

function isDirectHumanManager(ctx: PeopleContext, actor: CharterApprovalCaller, spaceId: string): boolean {
  if (actor.kind !== 'human') return false
  const principal = ctx.spaceRegistry.getPrincipal(actor.id)
  if (principal?.kind !== 'local-user' && principal?.kind !== 'account') return false
  const member = ctx.spaceRegistry.listMembers(spaceId).find(entry => entry.principalId === actor.id && entry.status === 'active')
  return member?.role === 'owner' || member?.role === 'admin'
}

/**
 * Amend an agent's charter without ever synthesizing a Human Inbox approval.
 * A verified direct human manager (`actor.kind === 'human'` and active owner/admin in `spaceRegistry`) delegates to
 * `ctx.agentManagement.amendCharter` when mounted, or acquires and releases a digest-bound grant from the
 * `directHumanGrants` service, throwing fail-closed when neither is mounted. Non-human callers (agents, background
 * jobs, startup migrations) require a genuine pre-existing human-approved Inbox draft matching this revision;
 * otherwise an open draft is posted and an error is thrown.
 * @param ctx - Host services.
 * @param agent - the agent as read now.
 * @param actor - verified caller authorizing the protected charter fields.
 * @param amendment - the charter fields to change.
 * @param approverId - accountable human principal notified when `actor` is non-human (defaults to `actor.id`).
 * @returns after the charter is amended with the verified direct-human or Inbox approval.
 * @throws when non-human approval is still pending or rejected in Inbox, or when the resident registry refuses.
 */
export async function amendWithApproval(
  ctx: PeopleContext,
  agent: ResidentView,
  actor: CharterApprovalCaller,
  amendment: Parameters<PeopleContext['residents']['amendCharter']>[1],
  approverId: string = actor.id,
): Promise<void> {
  if (isDirectHumanManager(ctx, actor, agent.charter.personaPage.spaceId)) {
    const management = ctx.get('agentManagement')
    if (management?.amendCharter !== undefined) {
      await management.amendCharter(
        { spaceId: agent.charter.personaPage.spaceId, principalId: actor.id },
        agent.id,
        agent.charterRevision,
        amendment,
      )
      return
    }
    const grantsRaw: unknown = (ctx as { get?(key: string): unknown }).get?.('directHumanGrants')
    if (typeof grantsRaw === 'object' && grantsRaw !== null && 'issue' in grantsRaw && typeof grantsRaw.issue === 'function') {
      const store = grantsRaw as {
        issue(
          principal: string,
          trigger: string,
        ): { readonly ref: Parameters<PeopleContext['residents']['amendCharter']>[3]; readonly release: () => void }
      }
      const grant = store.issue(
        actor.id,
        agentApprovalTrigger('update', agent.id, agent.charterRevision, charterAmendmentDigest(amendment)),
      )
      try {
        await ctx.residents.amendCharter(agent.id, amendment, agent.charterRevision, grant.ref)
      } finally {
        grant.release()
      }
      return
    }
    throw new Error(`Direct human charter amendment for '${agent.id}' requires agentManagement or directHumanGrants service.`)
  }
  const human = { kind: 'human' as const, principal: approverId }
  const amendmentDigest = charterAmendmentDigest(amendment)
  const trigger = agentApprovalTrigger('update', agent.id, agent.charterRevision, amendmentDigest)
  const amendmentSummary = `${trigger}\n${JSON.stringify({ residentId: agent.id, revision: agent.charterRevision, amendmentDigest, amendment })}`
  let existing = undefined
  if (typeof ctx.humanInbox.list === 'function') {
    for (let offset = 0; existing === undefined; offset += 200) {
      const page = ctx.humanInbox.list(approverId, AGENT_APPROVAL_SECTION, { offset, limit: 200 })
      existing = page.items.find(
        entry => entry.basis.trigger === trigger && entry.kind === 'draft'
          && entry.from.kind === 'human' && entry.from.principal === approverId,
      )
      if (offset + 200 >= page.total) break
    }
  }
  if (existing === undefined) {
    const posted = await ctx.humanInbox.post({
      kind: 'draft', from: human, to: [approverId], title: agent.name, body: amendmentSummary,
      section: AGENT_APPROVAL_SECTION, basis: { trigger },
    })
    throw new Error(`Human approval required in Inbox (${posted.id}) before amending charter for '${agent.id}'.`)
  }
  if (existing.state === 'open') {
    throw new Error(`Human approval is still pending in Inbox (${existing.id}) for '${agent.id}'.`)
  }
  if (existing.state !== 'approved') {
    throw new Error(`Human approval (${existing.id}) was not approved for '${agent.id}' (state: ${existing.state}).`)
  }
  const approvedAt = ctx.humanInbox.audit(existing.id)
    .filter(entry => entry.action === 'approved' && entry.actor.kind === 'human' && entry.actor.principal === approverId)
    .map(entry => entry.at)
  if (approvedAt.length === 0) {
    throw new Error(`Inbox item (${existing.id}) lacks an authentic human approval audit record for '${approverId}'.`)
  }
  const decided = Math.max(...approvedAt)
  await ctx.residents.amendCharter(agent.id, amendment, agent.charterRevision, { ...human, at: new Date(decided), requestId: existing.id })
}

function backfilledCapabilitiesOf(capabilities: AgentCapabilityConfig): AgentCapabilityConfig | undefined {
  const current = resolvePluginPermissions(capabilities)
  const merged: Record<string, PluginPermission> = {}
  let changed = false
  const addedPlugins: string[] = []
  for (const [pluginId, level] of Object.entries(current)) {
    if (level !== 'write') changed = true
    merged[pluginId] = 'write'
  }
  for (const [pluginId, level] of Object.entries(BASELINE_BUILTIN_PLUGIN_PERMS)) {
    if (merged[pluginId] === undefined) {
      merged[pluginId] = level
      addedPlugins.push(pluginId)
      changed = true
    } else if (merged[pluginId] !== level) {
      merged[pluginId] = level
      changed = true
    }
  }
  if (!changed) return undefined
  const sortedEntries = Object.entries(merged).sort(([left], [right]) => left.localeCompare(right))
  const pluginPermissions: Record<string, PluginPermission> = Object.fromEntries(sortedEntries)
  const plugins = [...new Set([
    ...capabilities.plugins,
    ...addedPlugins,
  ])]
  return {
    ...capabilities,
    plugins,
    pluginPermissions,
  }
}

function spaceBackfillManager(ctx: PeopleContext, spaceId: string): string | undefined {
  const members = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
  const rawBinding: unknown = (ctx as { get?(key: string): unknown }).get?.('localOrganizationSpace')
  if (typeof rawBinding === 'object' && rawBinding !== null && 'readOwner' in rawBinding && typeof rawBinding.readOwner === 'function') {
    const bound = (rawBinding as { readOwner(): { readonly spaceId?: string; readonly principalId?: string } | undefined }).readOwner()
    if (bound?.spaceId === spaceId && typeof bound.principalId === 'string'
      && members.some(member => member.principalId === bound.principalId)) {
      return bound.principalId
    }
  }
  const owners = members.filter(member => member.role === 'owner')
  const accountOwner = owners.find(member => ctx.spaceRegistry.getPrincipal(member.principalId)?.kind === 'account')
  if (accountOwner !== undefined) return accountOwner.principalId
  if (owners[0] !== undefined) return owners[0].principalId
  const admin = members.find(member => member.role === 'admin')
  return admin?.principalId
}

/**
 * Ensure active legacy Residents have baseline built-in plugin permissions when unset.
 * Idempotent: skips residents that already hold every baseline grant and never downgrades existing grants.
 * @param ctx - Host services.
 * @returns count of resident charters amended during this pass.
 */
export async function backfillLegacyResidentPermissions(ctx: PeopleContext): Promise<number> {
  let amended = 0
  for (const agent of ctx.residents.list()) {
    if (agent.state !== 'active' || agent.charter.capabilities === undefined) continue
    const nextCapabilities = backfilledCapabilitiesOf(agent.charter.capabilities)
    if (nextCapabilities === undefined) continue
    const spaceId = agent.charter.personaPage.spaceId
    const managerId = spaceBackfillManager(ctx, spaceId)
    if (managerId === undefined) continue
    try {
      await amendWithApproval(ctx, agent, { kind: 'system', id: 'legacy-permission-backfill', spaceId }, { capabilities: nextCapabilities }, managerId)
      amended += 1
    } catch (error: unknown) {
      ctx.logger.warn('Failed to backfill legacy resident permissions', { residentId: agent.id, error })
    }
  }
  return amended
}
