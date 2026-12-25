/**
 * Reader of one cached `plugin` entity, a Customize plugin or connector, as permission matrices list it.
 * @module @moonweaveai/orsus-experimental-client-workspace-store/client/plugin-entity
 */

import type { EntityBase } from './types.ts'

/** A permission level a plugin or connector can be granted at. */
export type PluginGrantLevel = 'read' | 'ask' | 'write'

/** Fields of a `plugin` entity; an optional one is absent when the Host sent no value of its type. */
export interface PluginEntityView {
  readonly id: string
  /** The entity's name, or its id when it has none. */
  readonly name: string
  readonly titleLocalized?: { readonly en?: string; readonly zh?: string }
  readonly kind?: 'plugin' | 'connector'
  readonly installed?: boolean
  readonly on?: boolean
  readonly grantable?: boolean
  readonly grantLevels?: readonly PluginGrantLevel[]
}

/**
 * Read one cached `plugin` entity, dropping values of an unexpected type.
 * @param raw - entity from the store's `plugin` kind.
 * @returns the typed fields.
 */
export function readPluginEntity(raw: EntityBase): PluginEntityView {
  const rec = raw as EntityBase & {
    readonly name?: unknown
    readonly titleLocalized?: unknown
    readonly kind?: unknown
    readonly installed?: unknown
    readonly on?: unknown
    readonly grantable?: unknown
    readonly grantLevels?: unknown
  }
  const name = typeof rec.name === 'string' && rec.name.trim() !== '' ? rec.name : String(rec.id)
  const rawTitle = rec.titleLocalized
  const titleLocalized = typeof rawTitle === 'object' && rawTitle !== null
    ? {
      ...('en' in rawTitle && typeof rawTitle.en === 'string' ? { en: rawTitle.en } : {}),
      ...('zh' in rawTitle && typeof rawTitle.zh === 'string' ? { zh: rawTitle.zh } : {}),
    }
    : undefined
  const grantLevels = Array.isArray(rec.grantLevels)
    ? rec.grantLevels.filter((lvl): lvl is PluginGrantLevel => lvl === 'read' || lvl === 'ask' || lvl === 'write')
    : undefined
  return {
    id: String(rec.id),
    name,
    ...(titleLocalized !== undefined && (titleLocalized.en !== undefined || titleLocalized.zh !== undefined) ? { titleLocalized } : {}),
    ...(rec.kind === 'plugin' || rec.kind === 'connector' ? { kind: rec.kind } : {}),
    ...(typeof rec.installed === 'boolean' ? { installed: rec.installed } : {}),
    ...(typeof rec.on === 'boolean' ? { on: rec.on } : {}),
    ...(typeof rec.grantable === 'boolean' ? { grantable: rec.grantable } : {}),
    ...(grantLevels !== undefined && grantLevels.length > 0 ? { grantLevels } : {}),
  }
}
