/** Host-backed choices for requisition editors. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type { AgentCapabilityEditor } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { ComponentProps } from 'react'
import type { ResidentProfilePort } from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import type { WorkforcePort } from './port.ts'

interface ModelDirectory {
  readonly groups: readonly {
    readonly id: string
    readonly name: string
    readonly models: readonly { readonly id: string; readonly name: string }[]
  }[]
}

interface PluginDirectory {
  readonly agentPresets?: readonly { readonly id: string; readonly rows: readonly { readonly enabled: boolean | 'conditional'; readonly moduleName: string }[] }[]
}

/** Fetch the capability choices through the mounted Host remotes. */
export type LoadCapabilityOptions = (signal: AbortSignal) => Promise<HiringCapabilityOptions>

/** Model, skill, server, and plugin options for a capability editor. */
type CapabilityOptions = ComponentProps<typeof AgentCapabilityEditor>['options']

/** Hiring capabilities and a lookup restricted to the role template's preset. */
export interface HiringCapabilityOptions extends Omit<CapabilityOptions, 'plugins'> {
  /** A mounted catalog failed or a required catalog is unavailable. */
  readonly incomplete?: true
  /** Current role templates when the Host returned the hiring catalog. */
  readonly roleTitles?: readonly string[]
  /** Resolved Agent preset for the entered role title. */
  readonly presetForRole: (role: string) => string | undefined
  /** Plugins declared by the configured template for the entered role title. */
  readonly pluginsForRole: (role: string) => CapabilityOptions['plugins']
}

/** Empty lists used until the Host catalogs load. */
export const emptyCapabilityOptions: HiringCapabilityOptions = {
  models: [], skills: [], mcpServers: [], presetForRole: () => undefined, pluginsForRole: () => [],
}

/**
 * Load the model and plugin catalogs and the resident controller's Host registry inventory.
 * @param ctx - current browser connection.
 * @param signal - cancellation when the owning editor closes.
 * @returns available choices indexed by the identifiers the Host accepts.
 */
export async function loadCapabilityOptions(ctx: Context, signal: AbortSignal): Promise<HiringCapabilityOptions> {
  signal.throwIfAborted()
  const session = ctx.get('remote.session') as { modelCatalog(): Promise<RemoteResult<ModelDirectory>> } | undefined
  const pluginInventory = ctx.get('remote.pluginInventory') as { list(): Promise<RemoteResult<PluginDirectory>> } | undefined
  const resident = ctx.get('remote.residentProfile') as Pick<ResidentProfilePort, 'capabilityInventory'> | undefined
  const workforce = ctx.get('remote.workforcePage') as Pick<WorkforcePort, 'listRolePresets'> | undefined
  const results = await Promise.allSettled([
    Promise.resolve().then(() => session?.modelCatalog()),
    Promise.resolve().then(() => resident?.capabilityInventory?.(signal)),
    Promise.resolve().then(() => pluginInventory?.list()),
    Promise.resolve().then(() => workforce?.listRolePresets?.(signal)),
  ])
  signal.throwIfAborted()
  const [models, inventory, plugins, roles] = results
  const incomplete = models.status !== 'fulfilled' || models.value?.ok !== true
    || plugins.status !== 'fulfilled' || plugins.value?.ok !== true
    || inventory.status !== 'fulfilled' || inventory.value?.ok !== true
    || roles.status !== 'fulfilled' || roles.value?.ok !== true
  const modelGroups = models.status === 'fulfilled' && models.value?.ok ? models.value.value.groups : []
  const capabilities = inventory.status === 'fulfilled' && inventory.value?.ok ? inventory.value.value : undefined
  const presets = plugins.status === 'fulfilled' && plugins.value?.ok ? plugins.value.value.agentPresets ?? [] : []
  const normalizeRole = (role: string): string => role.trim().replace(/\s+/g, ' ').toLowerCase()
  const rolePresets = roles.status === 'fulfilled' && roles.value?.ok ? roles.value.value : []
  const byRole = new Map(rolePresets.map(row => [normalizeRole(row.role), row.presetId]))
  const presetForRole = (role: string): string | undefined => byRole.get(normalizeRole(role))
  const byPreset = new Map<string, CapabilityOptions['plugins']>(presets.map(group => [
    group.id,
    [...new Set(group.rows.filter(row => row.enabled !== false).map(row => row.moduleName))]
      .map(id => ({ id, label: id })),
  ]))
  return {
    ...(incomplete ? { incomplete: true } : {}),
    ...(roles.status === 'fulfilled' && roles.value?.ok ? { roleTitles: rolePresets.map(row => row.role) } : {}),
    models: modelGroups.flatMap(group => group.models.map(model => ({
      id: `${group.id}/${model.id}`,
      label: `${group.name} · ${model.name}`,
    }))),
    skills: capabilities?.skills ?? [],
    mcpServers: capabilities?.mcpServers ?? [],
    presetForRole,
    pluginsForRole: (role) => {
      const preset = presetForRole(role)
      return preset === undefined ? [] : byPreset.get(preset) ?? []
    },
  }
}
