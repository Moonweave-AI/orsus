/** Display names of the models and plugins an agent configuration refers to by id. */

import type { PluginCatalog } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { LocalizedText } from '@moonweaveai/dsh-package-manifest'
import type { ModelChoices } from '../client/port.ts'

/** Resolve package display text in the current language. */
export type ResolveText = (text: LocalizedText) => string

const MCP_PREFIX = 'mcp:'

/**
 * Name a plugin as the plugin pages do: its package display title, else a compact technical name.
 * @param id - plugin id, tool name, or `mcp:<server>`.
 * @param catalog - Host catalog, absent while it loads or when it cannot be read.
 * @param resolveText - current-language package text resolver.
 * @returns the display title; an MCP server's name; or the id without the package scope and harness prefix.
 */
export function pluginName(id: string, catalog: PluginCatalog | undefined, resolveText: ResolveText): string {
  const title = (catalog?.plugins.find(entry => entry.id === id)
    ?? catalog?.unavailable.find(entry => entry.id === id))?.title
  if (typeof title === 'object') return resolveText(title)
  if (id.startsWith(MCP_PREFIX)) return id.slice(MCP_PREFIX.length)
  const name = title ?? id
  return (name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name).replace(/^dsh-(?:host-|client-)?/, '')
}

/**
 * Name a model route as the model list does.
 * @param route - `provider/model` id.
 * @param models - Host model catalog, absent while it loads or when it cannot be read.
 * @returns the catalog's provider and model names, or the route when the catalog does not list it.
 */
export function modelName(route: string, models: ModelChoices | undefined): string {
  return models?.options.find(option => option.id === route)?.label ?? route
}
