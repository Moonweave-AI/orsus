/** Host-backed choices for the resident charter editor. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type { AgentCapabilityEditor } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { ComponentProps } from 'react'
import type { ResidentProfilePort } from './port.ts'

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
export type LoadCapabilityOptions = (signal: AbortSignal, presetId: string) => Promise<CapabilityOptions>

/** Model, skill, server, and plugin options for a capability editor. */
export type CapabilityOptions = ComponentProps<typeof AgentCapabilityEditor>['options'] & {
  /** A mounted catalog failed or a required catalog is unavailable. */
  readonly incomplete?: true
}

/** Empty lists used until the Host catalogs load. */
export const emptyCapabilityOptions: CapabilityOptions = { models: [], skills: [], mcpServers: [], plugins: [] }

/**
 * Load the model and plugin catalogs and the resident controller's Host registry inventory.
 * @param ctx - current browser connection.
 * @param signal - cancellation when the owning editor closes.
 * @param presetId - the resident’s declared Agent preset.
 * @returns available choices indexed by the identifiers the Host accepts.
 */
export async function loadCapabilityOptions(ctx: Context, signal: AbortSignal, presetId: string): Promise<CapabilityOptions> {
  signal.throwIfAborted()
  const session = ctx.get('remote.session') as { modelCatalog(): Promise<RemoteResult<ModelDirectory>> } | undefined
  const pluginInventory = ctx.get('remote.pluginInventory') as { list(): Promise<RemoteResult<PluginDirectory>> } | undefined
  const resident = ctx.get('remote.residentProfile') as Pick<ResidentProfilePort, 'capabilityInventory'> | undefined
  const results = await Promise.allSettled([
    Promise.resolve().then(() => session?.modelCatalog()),
    Promise.resolve().then(() => resident?.capabilityInventory?.(signal)),
    Promise.resolve().then(() => pluginInventory?.list()),
  ])
  signal.throwIfAborted()
  const [models, inventory, plugins] = results
  const incomplete = models.status !== 'fulfilled' || models.value?.ok !== true
    || plugins.status !== 'fulfilled' || plugins.value?.ok !== true
    || inventory.status !== 'fulfilled' || inventory.value?.ok !== true
  const modelGroups = models.status === 'fulfilled' && models.value?.ok ? models.value.value.groups : []
  const capabilities = inventory.status === 'fulfilled' && inventory.value?.ok ? inventory.value.value : undefined
  const presets = plugins.status === 'fulfilled' && plugins.value?.ok ? plugins.value.value.agentPresets ?? [] : []
  const rows = presets.find(group => group.id === presetId)?.rows ?? []
  const pluginNames = new Set(rows.filter(plugin => plugin.enabled !== false).map(plugin => plugin.moduleName))
  return {
    ...(incomplete ? { incomplete: true } : {}),
    models: modelGroups.flatMap(group => group.models.map(model => ({
      id: `${group.id}/${model.id}`,
      label: `${group.name} · ${model.name}`,
    }))),
    skills: capabilities?.skills ?? [],
    mcpServers: capabilities?.mcpServers ?? [],
    plugins: [...pluginNames].map(id => ({ id, label: id })),
  }
}
