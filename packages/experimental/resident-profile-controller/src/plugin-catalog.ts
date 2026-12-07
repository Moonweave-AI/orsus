/**
 * The plugins a human can grant to an agent, read from the Host's live tool registry. A plugin id is the one its
 * tool provider attests, which is the id resident tool policy compares with `pluginPermissions`.
 * @module @moonweaveai/cantilune-experimental-resident-profile-controller/src/plugin-catalog
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cordis-plugin-loader'
import type {} from '@moonweaveai/cantilune-agent-preset-registry'
import type {} from '@moonweaveai/cantilune-app-boot'
import { MCP_PLUGIN_PREFIX, type PluginPermission } from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-tools'
import { agentUnavailable } from './errors.ts'
import { permissionPresets } from './permission-presets.ts'
import type { LocalizedText } from '@moonweaveai/cantilune-package-manifest'
import type { AgentPluginPermission, AgentPluginView, PluginCatalog, UngrantablePlugin } from './types.ts'

const MCP_CLIENT_MODULE = '@moonweaveai/cantilune-mcp-client'

/** Built-in and attested tool plugin ids recognized as grantable agent capability packages. */
export const KNOWN_AGENT_CAPABILITY_PLUGINS: ReadonlySet<string> = new Set([
  '@moonweaveai/cantilune-tool-fs',
  '@moonweaveai/cantilune-tool-fs-search',
  '@moonweaveai/cantilune-tool-str-replace-editor',
  '@moonweaveai/cantilune-tool-working-directory',
  '@moonweaveai/cantilune-tool-bash',
  '@moonweaveai/cantilune-tool-bash-persistent',
  '@moonweaveai/cantilune-tool-pwsh',
  '@moonweaveai/cantilune-tool-pwsh-persistent',
  '@moonweaveai/cantilune-tool-terminal',
  '@moonweaveai/cantilune-tool-ralph',
  '@moonweaveai/cantilune-tool-session-query',
  '@moonweaveai/cantilune-tool-web',
  '@moonweaveai/cantilune-tool-todo',
  '@moonweaveai/cantilune-tool-skill',
  '@moonweaveai/cantilune-tool-workflow',
  '@moonweaveai/cantilune-tool-lsp',
  '@moonweaveai/cantilune-tool-schedule',
  '@moonweaveai/cantilune-tool-subagent',
  '@moonweaveai/cantilune-tool-subagent-control',
  '@moonweaveai/cantilune-tool-jobs',
  '@moonweaveai/cantilune-tool-goal',
  '@moonweaveai/cantilune-tool-present',
  '@moonweaveai/cantilune-feed-collector',
  '@moonweaveai/cantilune-mcp-resources',
  '@moonweaveai/cantilune-experimental-workspace-domain',
  '@moonweaveai/cantilune-experimental-tool-memory',
  '@moonweaveai/cantilune-experimental-tool-agent-bus',
  '@moonweaveai/cantilune-experimental-tool-agent-team',
  '@moonweaveai/cantilune-experimental-tool-worktree',
  '@moonweaveai/cantilune-experimental-tool-environment',
  '@moonweaveai/cantilune-experimental-workspace-knowledge',
  '@moonweaveai/cantilune-api-space-controller',
  '@moonweaveai/cantilune-cua',
  '@moonweaveai/cantilune-browser-use',
  '@moonweaveai/cantilune-experimental-computer-use-env',
  '@moonweaveai/cantilune-experimental-computer-use-cua-driver-native',
  '@moonweaveai/cantilune-experimental-browser-use-playwright-mcp',
  '@moonweaveai/cantilune-experimental-browser-use-chrome-devtools-mcp',
  '@moonweaveai/cantilune-experimental-browser-use-stagehand-native',
  '@moonweaveai/cantilune-experimental-browser-use-env',
  '@moonweaveai/cantilune-experimental-render',
  '@moonweaveai/cantilune-experimental-evidence',
  '@moonweaveai/cantilune-experimental-verify',
  '@moonweaveai/cantilune-experimental-scholar',
  '@moonweaveai/cantilune-experimental-deep-research',
  '@moonweaveai/cantilune-experimental-research-loop',
  '@moonweaveai/cantilune-experimental-evolve',
  '@moonweaveai/cantilune-experimental-capability-catalog',
  '@moonweaveai/cantilune-experimental-intervention',
  '@moonweaveai/cantilune-experimental-pack-ai-research',
  '@moonweaveai/cantilune-experimental-pack-science',
  '@moonweaveai/cantilune-experimental-pack-algorithms',
  '@moonweaveai/cantilune-experimental-pack-build',
  '@moonweaveai/cantilune-experimental-pack-hardware',
  '@moonweaveai/cantilune-experimental-pack-finance',
  '@moonweaveai/cantilune-experimental-pack-design',
  '@moonweaveai/cantilune-experimental-pack-life',
  '@moonweaveai/cantilune-experimental-pack-systems',
])

const SHELL_PLUGINS: readonly string[] = [
  '@moonweaveai/cantilune-tool-bash',
  '@moonweaveai/cantilune-tool-bash-persistent',
  '@moonweaveai/cantilune-tool-pwsh',
  '@moonweaveai/cantilune-tool-pwsh-persistent',
  '@moonweaveai/cantilune-tool-jobs',
]

const BROWSER_PLUGINS: readonly string[] = [
  '@moonweaveai/cantilune-cua',
  '@moonweaveai/cantilune-experimental-computer-use-env',
  '@moonweaveai/cantilune-experimental-computer-use-cua-driver-native',
  '@moonweaveai/cantilune-experimental-browser-use-env',
  '@moonweaveai/cantilune-experimental-browser-use-playwright-mcp',
  '@moonweaveai/cantilune-experimental-browser-use-chrome-devtools-mcp',
  '@moonweaveai/cantilune-experimental-browser-use-stagehand-native',
  '@moonweaveai/cantilune-browser-use',
]

const SPACES_WORK_PLUGINS: readonly string[] = [
  '@moonweaveai/cantilune-experimental-workspace-domain',
  '@moonweaveai/cantilune-tool-todo',
  '@moonweaveai/cantilune-tool-goal',
]

/** Canonical mapping from UI workspace capability aliases to their underlying tool plugin ids. */
export const CAPABILITY_PLUGIN_MAP: Readonly<Record<string, readonly string[]>> = {
  files: [
    '@moonweaveai/cantilune-tool-fs',
    '@moonweaveai/cantilune-tool-fs-search',
    '@moonweaveai/cantilune-tool-str-replace-editor',
    '@moonweaveai/cantilune-tool-working-directory',
  ],
  content: [
    '@moonweaveai/cantilune-experimental-workspace-domain',
    '@moonweaveai/cantilune-api-space-controller',
    '@moonweaveai/cantilune-experimental-workspace-knowledge',
  ],
  shell: SHELL_PLUGINS,
  terminal: SHELL_PLUGINS,
  feeds: [
    '@moonweaveai/cantilune-feed-collector',
  ],
  web: [
    '@moonweaveai/cantilune-tool-web',
    '@moonweaveai/cantilune-feed-collector',
  ],
  subagents: [
    '@moonweaveai/cantilune-tool-subagent',
    '@moonweaveai/cantilune-tool-subagent-control',
    '@moonweaveai/cantilune-experimental-tool-agent-team',
    '@moonweaveai/cantilune-experimental-tool-agent-bus',
  ],
  spaces: SPACES_WORK_PLUGINS,
  work: SPACES_WORK_PLUGINS,
  skills: [
    '@moonweaveai/cantilune-tool-skill',
  ],
  mcp: [
    '@moonweaveai/cantilune-mcp-resources',
  ],
  browser: BROWSER_PLUGINS,
  'cua-browser': BROWSER_PLUGINS,
  environments: [
    '@moonweaveai/cantilune-experimental-tool-environment',
  ],
  'deep-research': [
    '@moonweaveai/cantilune-experimental-deep-research',
    '@moonweaveai/cantilune-experimental-scholar',
  ],
  'research-loop': [
    '@moonweaveai/cantilune-experimental-research-loop',
    '@moonweaveai/cantilune-experimental-evolve',
  ],
  'verify-render': [
    '@moonweaveai/cantilune-experimental-verify',
    '@moonweaveai/cantilune-experimental-render',
    '@moonweaveai/cantilune-experimental-evidence',
  ],
  'capability-catalog': [
    '@moonweaveai/cantilune-experimental-capability-catalog',
    '@moonweaveai/cantilune-experimental-intervention',
  ],
  calendar: [
    '@moonweaveai/cantilune-tool-schedule',
  ],
  github: [
    'mcp:github',
  ],
}

const PLUGIN_TO_CAPABILITY: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const [capability, plugins] of Object.entries(CAPABILITY_PLUGIN_MAP)) {
    for (const plugin of plugins) {
      if (!map.has(plugin)) map.set(plugin, capability)
    }
  }
  return map
})()

const PERMISSION_ORDER: readonly AgentPluginPermission[] = ['read', 'ask', 'write']

/**
 * Resolve the UI workspace capability alias that owns a tool plugin id, if any.
 * @param pluginId - raw plugin id (such as `@moonweaveai/cantilune-tool-fs`).
 * @returns capability alias (such as `files`), or `undefined` when unmapped.
 */
export function capabilityOfPlugin(pluginId: string): string | undefined {
  return PLUGIN_TO_CAPABILITY.get(pluginId)
}

/**
 * Expand UI capability aliases (`files`, `shell`, `web`, etc.) into live catalog plugin ids while preserving
 * explicit plugin ids verbatim.
 * @param requested - permission map keyed by plugin id or capability alias.
 * @param catalog - live Host plugin catalog.
 * @returns resolved permission map keyed by plugin ids offered on this Host.
 */
export function expandCapabilityPermissions(
  requested: Readonly<Record<string, AgentPluginPermission>>,
  catalog: PluginCatalog,
): Record<string, AgentPluginPermission> {
  const offered = new Map(catalog.plugins.map(plugin => [plugin.id, plugin.permissions]))
  const resolved: Record<string, AgentPluginPermission> = {}
  const rankOf = (permission: AgentPluginPermission): number => PERMISSION_ORDER.indexOf(permission)
  const assign = (pluginId: string, permission: AgentPluginPermission): void => {
    const existing = resolved[pluginId]
    if (existing === undefined || rankOf(permission) > rankOf(existing)) {
      resolved[pluginId] = permission
    }
  }
  for (const [key, permission] of Object.entries(requested)) {
    if (offered.has(key)) {
      assign(key, permission)
      continue
    }
    const mapped = Object.hasOwn(CAPABILITY_PLUGIN_MAP, key) ? CAPABILITY_PLUGIN_MAP[key] : undefined
    if (mapped === undefined) {
      assign(key, permission)
      continue
    }
    const liveTargets = mapped.filter(pluginId => offered.has(pluginId))
    if (liveTargets.length === 0) {
      assign(key, permission)
      continue
    }
    const maxRank = rankOf(permission)
    let matchedAny = false
    for (const pluginId of liveTargets) {
      const available = offered.get(pluginId) ?? []
      const fitting = available.filter(level => rankOf(level) <= maxRank)
      const chosen = fitting.sort((left, right) => rankOf(right) - rankOf(left))[0]
      if (chosen !== undefined) {
        assign(pluginId, chosen)
        matchedAny = true
      }
    }
    if (!matchedAny) assign(key, permission)
  }
  return resolved
}

/** Mutable tool lists of one plugin while the registry is read. */
interface PluginTools {
  readonly readTools: Set<string>
  readonly writeTools: Set<string>
}

/**
 * Read the grantable plugins as an agent of `presetId` would see them: the preset's tools together with the
 * Host's global tools. Intrinsic tools need no selection and are left out.
 * @param ctx - Host context with `agentPresets` and `tools`.
 * @param presetId - preset every directly created agent uses.
 * @param supportModules - preset modules every selection mounts; they are not offered.
 * @returns grantable plugins and the plugins that cannot be granted, each ordered by id. A plugin module whose
 * package declares a display title carries it, from the same local metadata the plugin pages read.
 * @throws RemoteError `resident-profile/agent-unavailable` without the preset or the tool registry.
 */
export async function readPluginCatalog(
  ctx: Context, presetId: string, supportModules: readonly string[],
): Promise<PluginCatalog> {
  const presets = ctx.get('agentPresets')
  const tools = ctx.get('tools')
  if (presets === undefined || tools === undefined) throw agentUnavailable('plugins')
  const preset = (await presets.compositionInventory()).find(entry => entry.id === presetId)
  if (preset === undefined || preset.broken !== undefined) throw agentUnavailable('plugins')

  const attested = new Map<string, PluginTools>()
  const unavailable = new Map<string, UngrantablePlugin>()
  const intrinsic = new Set<string>()
  const recordTool = (name: string, scopeKey?: Parameters<typeof tools.get>[1]): void => {
    const definition = tools.get(name, scopeKey)
    if (definition === undefined) return
    const attestation = tools.attestedEffect(definition)
    if (attestation === undefined) {
      unavailable.set(name, { id: name, kind: 'tool', reason: 'unattested-tool' })
      return
    }
    if (attestation.intrinsic) {
      intrinsic.add(attestation.plugin)
      return
    }
    const entry = attested.get(attestation.plugin) ?? { readTools: new Set<string>(), writeTools: new Set<string>() }
    if (attestation.effect !== 'write') entry.readTools.add(name)
    if (attestation.effect !== 'read') entry.writeTools.add(name)
    attested.set(attestation.plugin, entry)
  }
  {
    await using scope = await presets.acquireScope(presetId)
    const seenNames = new Set<string>()
    for (const { name } of tools.schemas(scope.key)) {
      seenNames.add(name)
      recordTool(name, scope.key)
    }
    for (const { name } of tools.schemas()) {
      if (seenNames.has(name)) continue
      seenNames.add(name)
      recordTool(name)
    }
  }
  const rawPluginManager: unknown = ctx.get('pluginManager' as string)
  if (typeof rawPluginManager === 'object' && rawPluginManager !== null
    && 'listPluginTools' in rawPluginManager && typeof rawPluginManager.listPluginTools === 'function') {
    const pmTools = await Promise.resolve(
      Reflect.apply(rawPluginManager.listPluginTools, rawPluginManager, []) as readonly {
        readonly name?: unknown
        readonly plugin?: unknown
        readonly effect?: unknown
      }[],
    )
    for (const info of pmTools) {
      if (typeof info.name !== 'string' || typeof info.plugin !== 'string' || info.plugin === '') continue
      if (info.effect === 'unattested') continue
      if (intrinsic.has(info.plugin)) continue
      const entry = attested.get(info.plugin) ?? { readTools: new Set<string>(), writeTools: new Set<string>() }
      if (info.effect !== 'write') entry.readTools.add(info.name)
      if (info.effect !== 'read') entry.writeTools.add(info.name)
      attested.set(info.plugin, entry)
    }
  }

  const packages = ctx.get('pluginPackages')
  const titled = (module: string): { readonly title?: LocalizedText } => {
    const title = ctx.baseUrl === undefined ? undefined : packages?.metaOf(module, ctx.baseUrl)?.title
    return title === undefined ? {} : { title }
  }
  const described = (module: string): { readonly blurb?: LocalizedText } => {
    const blurb = ctx.baseUrl === undefined ? undefined : packages?.metaOf(module, ctx.baseUrl)?.description
    return blurb === undefined ? {} : { blurb }
  }

  const modules = new Set(preset.rows.filter(row => row.enabled !== false).map(row => row.moduleName))
  for (const module of modules) {
    if (attested.has(module) || intrinsic.has(module) || supportModules.includes(module)) continue
    unavailable.set(module, { id: module, kind: 'preset', reason: 'no-attested-tools', ...titled(module) })
  }
  for (const server of configuredMcpServers(ctx)) {
    const id = `${MCP_PLUGIN_PREFIX}${server}`
    if (!attested.has(id)) unavailable.set(id, { id, kind: 'mcp', reason: 'mcp-not-connected' })
  }

  const plugins = [...attested].map(([id, entry]): AgentPluginView => {
    const mcp = id.startsWith(MCP_PLUGIN_PREFIX)
    const permissions: PluginPermission[] = [
      ...entry.readTools.size > 0 ? ['read' as const] : [],
      ...entry.writeTools.size > 0 ? ['ask' as const, 'write' as const] : [],
    ]
    return {
      id,
      kind: mcp ? 'mcp' : modules.has(id) ? 'preset' : 'host',
      label: mcp ? id.slice(MCP_PLUGIN_PREFIX.length) : id,
      ...mcp ? {} : { ...titled(id), ...described(id) },
      readTools: [...entry.readTools].sort(),
      writeTools: [...entry.writeTools].sort(),
      permissions,
      risky: entry.writeTools.size > 0,
      dataDestinations: mcp ? [{ en: `MCP server ${id.slice(MCP_PLUGIN_PREFIX.length)}`, zh: `MCP 服务器 ${id.slice(MCP_PLUGIN_PREFIX.length)}` }] : [],
    }
  })
  plugins.sort(byId)
  return {
    presetId,
    plugins,
    unavailable: [...unavailable.values()].sort(byId),
    presets: permissionPresets(plugins),
  }
}

function byId(left: { readonly id: string }, right: { readonly id: string }): number {
  return left.id.localeCompare(right.id)
}

/**
 * Server names of the enabled MCP client rows across loader, config editor, live MCP resources,
 * and workspace connector configuration.
 * @param ctx - Host context with optional loader, config editor, MCP resource registry, or connector lookup.
 * @returns configured server names (without the `mcp:` prefix).
 */
export function configuredMcpServers(ctx: Context): ReadonlySet<string> {
  const servers = new Set<string>()
  const collectMcpEntry = (
    disabled: unknown,
    name: unknown,
    id: unknown,
    config: unknown,
  ): void => {
    if (disabled === true || name !== MCP_CLIENT_MODULE) return
    if (typeof config === 'object' && config !== null && 'serverName' in config
      && typeof config.serverName === 'string' && config.serverName !== '') {
      servers.add(config.serverName)
      return
    }
    if (typeof id === 'string' && id.startsWith('mcp-') && id.length > 4) {
      servers.add(id.slice(4))
    }
  }
  for (const entry of ctx.get('loader')?.entries() ?? []) {
    collectMcpEntry(entry.disabled, entry.options.name, entry.options.id, entry.options.config)
  }
  const rawResources: unknown = ctx.get('mcpResources' as string)
  if (typeof rawResources === 'object' && rawResources !== null
    && 'list' in rawResources && typeof rawResources.list === 'function') {
    const listed = Reflect.apply(rawResources.list, rawResources, []) as readonly { readonly name?: unknown }[]
    for (const server of listed) {
      if (typeof server.name === 'string' && server.name !== '') servers.add(server.name)
    }
  }
  for (const serviceKey of ['profileConfigEditor', 'configEditor'] as const) {
    const rawEditor: unknown = ctx.get(serviceKey as string)
    if (typeof rawEditor !== 'object' || rawEditor === null
      || !('entries' in rawEditor) || typeof rawEditor.entries !== 'function') continue
    const entries = Reflect.apply(rawEditor.entries, rawEditor, []) as Iterable<{
      readonly options?: { readonly id?: unknown; readonly name?: unknown; readonly disabled?: unknown; readonly config?: unknown }
    }>
    for (const entry of entries) {
      collectMcpEntry(entry.options?.disabled, entry.options?.name, entry.options?.id, entry.options?.config)
    }
  }
  const connectorLookup: unknown = ctx.get('workspacePeopleConnectors' as string)
  if (typeof connectorLookup === 'function') {
    const names = Reflect.apply(connectorLookup, undefined, []) as Iterable<unknown>
    for (const name of names) {
      if (typeof name === 'string' && name !== '') servers.add(name)
    }
  }
  return servers
}
