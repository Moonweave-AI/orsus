/**
 * Reads and writes of the autonomy choice that `createAgent` and the autonomy actions share: the workspace default, an
 * agent's override, and the charter matrix a choice stands for.
 * @module @moonweaveai/cantilune-experimental-workspace-people/charterAutonomy
 */

import {
  ACTION_CLASSES, AUTONOMY_VECTORS, MCP_PLUGIN_PREFIX, normalizeAutonomyMode, resolvePluginPermissions,
  type AgentCapabilityConfig, type AutonomyMode, type PluginPermission, type ResidentView,
} from '@moonweaveai/cantilune-experimental-resident'
import {
  agentApprovalTrigger, AGENT_APPROVAL_SECTION, CAPABILITY_PLUGIN_MAP, type AgentPluginPermission,
} from '@moonweaveai/cantilune-experimental-resident-profile-controller'
import type { WorkspaceActor } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { scopedTable } from '@moonweaveai/cantilune-storage-domain'
import type { PeopleContext, PeopleDomain } from './support.ts'

/** Monotonic version of the startup Resident plugin-permission backfill pass. */
export const RESIDENT_PERMISSION_BACKFILL_VERSION = 2

/** Default built-in plugin permissions granted to newly created agents and backfilled on startup. */
export const DEFAULT_AGENT_PLUGIN_PERMS: Readonly<Record<string, AgentPluginPermission>> = {
  files: 'write',
  web: 'write',
  shell: 'write',
  '@moonweaveai/cantilune-api-space-controller': 'write',
  '@moonweaveai/cantilune-feed-collector': 'write',
  '@moonweaveai/cantilune-tool-todo': 'write',
  '@moonweaveai/cantilune-tool-goal': 'write',
  '@moonweaveai/cantilune-tool-subagent': 'write',
  '@moonweaveai/cantilune-tool-skill': 'write',
  '@moonweaveai/cantilune-tool-present': 'write',
  '@moonweaveai/cantilune-tool-schedule': 'write',
  '@moonweaveai/cantilune-mcp-resources': 'write',
  '@moonweaveai/cantilune-experimental-tool-memory': 'write',
  '@moonweaveai/cantilune-experimental-tool-agent-bus': 'write',
  '@moonweaveai/cantilune-experimental-tool-agent-team': 'write',
  '@moonweaveai/cantilune-experimental-workspace-domain': 'write',
  '@moonweaveai/cantilune-experimental-scholar': 'write',
  '@moonweaveai/cantilune-experimental-deep-research': 'write',
  '@moonweaveai/cantilune-experimental-research-loop': 'write',
  '@moonweaveai/cantilune-experimental-evidence': 'write',
  '@moonweaveai/cantilune-experimental-render': 'write',
  '@moonweaveai/cantilune-experimental-verify': 'write',
  '@moonweaveai/cantilune-experimental-capability-catalog': 'write',
  '@moonweaveai/cantilune-experimental-browser-use-env': 'write',
}

/** Baseline built-in plugin permissions backfilled on startup for active legacy Residents. */
export const BASELINE_BUILTIN_PLUGIN_PERMS: Readonly<Record<string, PluginPermission>> = {
  '@moonweaveai/cantilune-experimental-workspace-domain': 'write',
  '@moonweaveai/cantilune-experimental-tool-agent-bus': 'write',
  '@moonweaveai/cantilune-experimental-tool-agent-team': 'write',
  '@moonweaveai/cantilune-experimental-tool-memory': 'write',
  '@moonweaveai/cantilune-experimental-scholar': 'write',
  '@moonweaveai/cantilune-experimental-deep-research': 'write',
  '@moonweaveai/cantilune-experimental-research-loop': 'write',
  '@moonweaveai/cantilune-experimental-evidence': 'write',
  '@moonweaveai/cantilune-experimental-render': 'write',
  '@moonweaveai/cantilune-experimental-verify': 'write',
  '@moonweaveai/cantilune-experimental-capability-catalog': 'write',
  '@moonweaveai/cantilune-experimental-browser-use-env': 'write',
  '@moonweaveai/cantilune-feed-collector': 'write',
  '@moonweaveai/cantilune-api-space-controller': 'write',
  '@moonweaveai/cantilune-experimental-workspace-knowledge': 'write',
  '@moonweaveai/cantilune-tool-fs': 'write',
  '@moonweaveai/cantilune-tool-fs-search': 'write',
  '@moonweaveai/cantilune-tool-str-replace-editor': 'write',
  '@moonweaveai/cantilune-tool-working-directory': 'write',
  '@moonweaveai/cantilune-tool-web': 'write',
  '@moonweaveai/cantilune-tool-skill': 'write',
  '@moonweaveai/cantilune-tool-present': 'write',
  '@moonweaveai/cantilune-tool-schedule': 'write',
  '@moonweaveai/cantilune-mcp-resources': 'write',
  '@moonweaveai/cantilune-tool-subagent': 'write',
  '@moonweaveai/cantilune-tool-subagent-control': 'write',
  '@moonweaveai/cantilune-tool-todo': 'write',
  '@moonweaveai/cantilune-tool-goal': 'write',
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
  await amendWithApproval(ctx, agent, actor.id, {
    autonomy: { ...matrix },
    ...(capabilitiesUnchanged ? {} : { capabilities: nextCapabilities }),
  })
}

/**
 * Amend an agent's charter on a member's behalf.
 * The charter resolver accepts a human approval only as a decided Inbox draft that names this update's revision.
 * @param ctx - Host services.
 * @param agent - the agent as read now.
 * @param approverId - the member whose approval authorizes the protected charter fields.
 * @param amendment - the charter fields to change.
 * @returns after the charter is amended.
 * @throws a charter error of the resident package when the amendment is refused.
 */
async function amendWithApproval(
  ctx: PeopleContext,
  agent: ResidentView,
  approverId: string,
  amendment: Parameters<PeopleContext['residents']['amendCharter']>[1],
): Promise<void> {
  const human = { kind: 'human' as const, principal: approverId }
  const trigger = agentApprovalTrigger('update', agent.id, agent.charterRevision)
  const item = await ctx.humanInbox.post({
    kind: 'draft', from: human, to: [approverId], title: agent.name, body: trigger, section: AGENT_APPROVAL_SECTION, basis: { trigger },
  })
  await ctx.humanInbox.decide(item.id, 'approved', human)
  const decided = Math.max(...ctx.humanInbox.audit(item.id).filter(entry => entry.action === 'approved').map(entry => entry.at))
  await ctx.residents.amendCharter(agent.id, amendment, agent.charterRevision, { ...human, at: new Date(decided), requestId: item.id })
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
    const managerId = spaceBackfillManager(ctx, agent.charter.personaPage.spaceId)
    if (managerId === undefined) continue
    try {
      await amendWithApproval(ctx, agent, managerId, { capabilities: nextCapabilities })
      amended += 1
    } catch (error: unknown) {
      ctx.logger.warn('Failed to backfill legacy resident permissions', { residentId: agent.id, error })
    }
  }
  return amended
}
