/**
 * The plugins a human can grant to an agent, read from the Host's live tool registry. A plugin id is the one its
 * tool provider attests, which is the id resident tool policy compares with `pluginPermissions`.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/src/plugin-catalog
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cordis-plugin-loader'
import type {} from '@moonweaveai/dsh-agent-preset-registry'
import type {} from '@moonweaveai/dsh-app-boot'
import { MCP_PLUGIN_PREFIX, type PluginPermission } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-tools'
import { agentUnavailable } from './errors.ts'
import { permissionPresets } from './permission-presets.ts'
import type { LocalizedText } from '@moonweaveai/dsh-package-manifest'
import type { AgentPluginView, PluginCatalog, UngrantablePlugin } from './types.ts'

const MCP_CLIENT_MODULE = '@moonweaveai/dsh-mcp-client'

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
  {
    await using scope = await presets.acquireScope(presetId)
    for (const { name } of tools.schemas(scope.key)) {
      const definition = tools.get(name, scope.key)
      if (definition === undefined) continue
      const attestation = tools.attestedEffect(definition)
      if (attestation === undefined) {
        unavailable.set(name, { id: name, kind: 'tool', reason: 'unattested-tool' })
        continue
      }
      if (attestation.intrinsic) {
        intrinsic.add(attestation.plugin)
        continue
      }
      const entry = attested.get(attestation.plugin) ?? { readTools: new Set<string>(), writeTools: new Set<string>() }
      if (attestation.effect !== 'write') entry.readTools.add(name)
      if (attestation.effect !== 'read') entry.writeTools.add(name)
      attested.set(attestation.plugin, entry)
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
 * Server names of the enabled MCP client rows.
 * @param ctx - Host context with an optional loader.
 * @returns configured names, without connector configuration.
 */
export function configuredMcpServers(ctx: Context): ReadonlySet<string> {
  const servers = new Set<string>()
  for (const entry of ctx.get('loader')?.entries() ?? []) {
    if (entry.disabled || entry.options.name !== MCP_CLIENT_MODULE) continue
    const config: unknown = entry.options.config
    if (typeof config === 'object' && config !== null && 'serverName' in config
      && typeof config.serverName === 'string' && config.serverName !== '') servers.add(config.serverName)
  }
  return servers
}
