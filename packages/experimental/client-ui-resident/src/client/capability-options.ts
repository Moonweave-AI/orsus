/** Host-backed choices for the resident charter editor. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type { AgentCapabilityEditor } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { ComponentProps } from 'react'
import type { ResidentProfilePort } from './port.ts'

interface ModelDirectory {
  readonly default: { readonly provider: string; readonly model: string }
  readonly groups: readonly {
    readonly id: string
    readonly name: string
    readonly models: readonly { readonly id: string; readonly name: string }[]
  }[]
}

function modelDirectory(ctx: Context) {
  return ctx.get('remote.session') as { modelCatalog(): Promise<RemoteResult<ModelDirectory>> } | undefined
}

/**
 * Read the live default model used when a charter does not select one.
 * @param ctx - current browser connection.
 * @returns the default provider and model label, or null when the directory is unavailable.
 */
export async function loadHostModel(ctx: Context): Promise<string | null> {
  const result = await modelDirectory(ctx)?.modelCatalog()
  if (result?.ok !== true) return null
  const { provider, model } = result.value.default
  const group = result.value.groups.find(item => item.id === provider)
  const entry = group?.models.find(item => item.id === model)
  return group === undefined || entry === undefined ? `${provider}/${model}` : `${group.name} · ${entry.name}`
}

interface PluginDirectory {
  readonly agentPresets?: readonly { readonly id: string; readonly rows: readonly { readonly enabled: boolean | 'conditional'; readonly moduleName: string }[] }[]
}

interface AvailablePreset {
  readonly id: string
  readonly name?: string
  readonly broken?: string
}

/** Fetch the capability choices through the mounted Host remotes. */
export type LoadCapabilityOptions = (signal: AbortSignal, presetId: string) => Promise<CapabilityOptions>

/** Model, skill, server, and plugin options for a capability editor. */
export type CapabilityOptions = ComponentProps<typeof AgentCapabilityEditor>['options'] & {
  /** Available presets with the plugins that can be carried to each one. */
  readonly presets?: readonly { readonly id: string; readonly label: string; readonly plugins: readonly string[] }[]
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
  const session = modelDirectory(ctx)
  const pluginInventory = ctx.get('remote.pluginInventory') as { list(): Promise<RemoteResult<PluginDirectory>> } | undefined
  const resident = ctx.get('remote.residentProfile') as Pick<ResidentProfilePort, 'capabilityInventory'> | undefined
  const agentPresets = ctx.get('remote.agentPresets') as { list(): Promise<RemoteResult<{ readonly presets: readonly AvailablePreset[] }>> } | undefined
  const results = await Promise.allSettled([
    Promise.resolve().then(() => session?.modelCatalog()),
    Promise.resolve().then(() => resident?.capabilityInventory?.(signal)),
    Promise.resolve().then(() => pluginInventory?.list()),
    Promise.resolve().then(() => agentPresets?.list()),
  ])
  signal.throwIfAborted()
  const [models, inventory, plugins, roster] = results
  const incomplete = models.status !== 'fulfilled' || models.value?.ok !== true
    || plugins.status !== 'fulfilled' || plugins.value?.ok !== true
    || inventory.status !== 'fulfilled' || inventory.value?.ok !== true
    || (agentPresets !== undefined && (roster.status !== 'fulfilled' || roster.value?.ok !== true))
  const modelGroups = models.status === 'fulfilled' && models.value?.ok ? models.value.value.groups : []
  const capabilities = inventory.status === 'fulfilled' && inventory.value?.ok ? inventory.value.value : undefined
  const presets = plugins.status === 'fulfilled' && plugins.value?.ok ? plugins.value.value.agentPresets ?? [] : []
  const rows = (id: string) => presets.find(group => group.id === id)?.rows
  const names = (entries: NonNullable<ReturnType<typeof rows>>) =>
    [...new Set(entries.filter(plugin => plugin.enabled !== false).map(plugin => plugin.moduleName))]
  const visible = roster.status === 'fulfilled' && roster.value?.ok ? roster.value.value.presets : []
  return {
    ...(incomplete ? { incomplete: true } : {}),
    models: modelGroups.flatMap(group => group.models.map(model => ({
      id: `${group.id}/${model.id}`,
      label: `${group.name} · ${model.name}`,
    }))),
    skills: capabilities?.skills ?? [],
    mcpServers: capabilities?.mcpServers ?? [],
    plugins: names(rows(presetId) ?? []).map(id => ({ id, label: id })),
    presets: visible.flatMap((preset) => {
      const registered = rows(preset.id)
      return preset.broken !== undefined || registered === undefined
        ? [] : [{ id: preset.id, label: preset.name ?? preset.id, plugins: names(registered) }]
    }),
  }
}
