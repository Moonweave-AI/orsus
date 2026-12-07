/**
 * Permission presets over a plugin catalog: one permission per plugin for each named level of caution.
 * @module @moonweaveai/cantilune-experimental-resident-profile-controller/src/permission-presets
 */

import type { AgentPluginPermission, AgentPluginView, PermissionPreset, PermissionPresetId } from './types.ts'

/** Preset ids in the order people see them, from the most careful to the least. */
export const PERMISSION_PRESET_IDS: readonly PermissionPresetId[] = ['careful', 'balanced', 'hands-off']

/** Pick the permission a preset gives one plugin, or undefined when the plugin offers none that fits. */
function pick(preset: PermissionPresetId, offered: readonly AgentPluginPermission[]): AgentPluginPermission | undefined {
  const wanted: Readonly<Record<PermissionPresetId, readonly AgentPluginPermission[]>> = {
    'careful': ['read'],
    'balanced': ['ask', 'read'],
    'hands-off': ['write', 'read'],
  }
  return wanted[preset].find(permission => offered.includes(permission))
}

/**
 * Build the permission presets of a catalog.
 * @param plugins - grantable plugins with the permissions each offers.
 * @returns every preset in {@link PERMISSION_PRESET_IDS} order; a plugin that offers no fitting permission is left out.
 */
export function permissionPresets(plugins: readonly AgentPluginView[]): readonly PermissionPreset[] {
  return PERMISSION_PRESET_IDS.map((id) => {
    const permissions: Record<string, AgentPluginPermission> = {}
    for (const plugin of plugins) {
      const permission = pick(id, plugin.permissions)
      if (permission !== undefined) permissions[plugin.id] = permission
    }
    return { id, permissions }
  })
}
