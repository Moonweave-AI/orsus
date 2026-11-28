/** The three editable parts of an agent's configuration and the rules for merging and submitting them. */

import type {
  AgentConfigurationView, AgentPluginPermission, AgentPluginView, UpdateAgentRequest,
} from '@moonweaveai/dsh-experimental-resident-profile-controller/types'

/** Model route, system prompt, and plugin permissions of one agent. */
export type AgentValues = AgentConfigurationView

/** Plugin permissions keyed by plugin id; an unlisted plugin is unavailable to the agent. */
export type PluginPermissions = AgentValues['pluginPermissions']

/** A configuration with nothing chosen. */
export const EMPTY_VALUES: AgentValues = { model: '', systemPrompt: '', pluginPermissions: {} }

/** Permission levels from the narrowest to the widest. */
export const PERMISSION_ORDER = ['read', 'ask', 'write'] as const satisfies readonly AgentPluginPermission[]

/** Longest agent name the controller accepts. */
export const MAX_NAME_LENGTH = 200

/** Longest system prompt the controller accepts. */
export const MAX_PROMPT_LENGTH = 100_000

/**
 * Compare two permission maps.
 * @param left - one map.
 * @param right - the other map.
 * @returns whether both select the same plugins at the same levels.
 */
export function samePermissions(left: PluginPermissions, right: PluginPermissions): boolean {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && left[key] === right[key])
}

/**
 * Compare two configurations.
 * @param left - one configuration.
 * @param right - the other configuration.
 * @returns whether all three parts are equal.
 */
export function sameValues(left: AgentValues, right: AgentValues): boolean {
  return left.model === right.model && left.systemPrompt === right.systemPrompt
    && samePermissions(left.pluginPermissions, right.pluginPermissions)
}

/**
 * Move a draft onto a newer stored configuration. A part the editor did not change takes the stored value; an
 * edited part keeps the draft. The permission map is one part, because an update replaces it whole.
 * @param base - configuration the draft started from.
 * @param draft - the edited configuration.
 * @param next - the newer stored configuration.
 * @returns the draft over `next`.
 */
export function rebaseValues(base: AgentValues, draft: AgentValues, next: AgentValues): AgentValues {
  return {
    model: draft.model === base.model ? next.model : draft.model,
    systemPrompt: draft.systemPrompt === base.systemPrompt ? next.systemPrompt : draft.systemPrompt,
    pluginPermissions: samePermissions(draft.pluginPermissions, base.pluginPermissions)
      ? next.pluginPermissions : draft.pluginPermissions,
  }
}

/**
 * List the fields an update sends.
 * @param base - stored configuration, or undefined for an agent stored without one.
 * @param draft - the edited configuration.
 * @returns the changed parts. Without a stored configuration all three are sent together.
 */
export function changedFields(
  base: AgentValues | undefined, draft: AgentValues,
): Pick<UpdateAgentRequest, 'model' | 'systemPrompt' | 'pluginPermissions'> {
  if (base === undefined) return draft
  return {
    ...(draft.model === base.model ? {} : { model: draft.model }),
    ...(draft.systemPrompt === base.systemPrompt ? {} : { systemPrompt: draft.systemPrompt }),
    ...(samePermissions(draft.pluginPermissions, base.pluginPermissions) ? {} : { pluginPermissions: draft.pluginPermissions }),
  }
}

/**
 * List the levels an editor may offer for one plugin: those the Host offers, and every level up to the one the
 * agent already holds.
 * @param plugin - catalog entry, or undefined when the Host no longer offers the plugin.
 * @param held - level stored on the agent, if any.
 * @returns the selectable levels, narrowest first.
 */
export function permissionChoices(
  plugin: AgentPluginView | undefined, held: AgentPluginPermission | undefined,
): readonly AgentPluginPermission[] {
  const limit = held === undefined ? -1 : PERMISSION_ORDER.indexOf(held)
  return PERMISSION_ORDER.filter((level, index) => index <= limit || plugin?.permissions.includes(level) === true)
}

/**
 * Choose the level a newly selected plugin starts with.
 * @param choices - selectable levels of the plugin.
 * @param held - level stored on the agent, if any.
 * @returns the stored level; otherwise `ask` where offered, so a new selection never writes unprompted.
 */
export function initialPermission(
  choices: readonly AgentPluginPermission[], held: AgentPluginPermission | undefined,
): AgentPluginPermission | undefined {
  return held ?? (choices.includes('ask') ? 'ask' : choices[0])
}

/**
 * Add, change, or remove one plugin permission.
 * @param permissions - current map.
 * @param id - plugin id.
 * @param level - new level, or undefined to make the plugin unavailable.
 * @returns the new map.
 */
export function withPermission(
  permissions: PluginPermissions, id: string, level: AgentPluginPermission | undefined,
): PluginPermissions {
  const rest = Object.fromEntries(Object.entries(permissions).filter(([key]) => key !== id))
  return level === undefined ? rest : { ...rest, [id]: level }
}

/** Autonomy presets: the widest level each one grants. */
export const PERMISSION_PRESETS = {
  careful: 'read',
  balanced: 'ask',
  handsOff: 'write',
} as const satisfies Record<string, AgentPluginPermission>

/** One autonomy preset id. */
export type PermissionPreset = keyof typeof PERMISSION_PRESETS

/**
 * Set every selected plugin to a preset's level. A plugin that does not offer that level takes the widest level it
 * offers below it; a plugin with none keeps its current level. A preset never grants a level wider than its own.
 * @param permissions - current map; unselected plugins stay unselected.
 * @param preset - preset to apply.
 * @param choicesOf - selectable levels of a plugin, narrowest first.
 * @returns the new map.
 */
export function applyPreset(
  permissions: PluginPermissions, preset: PermissionPreset,
  choicesOf: (id: string) => readonly AgentPluginPermission[],
): PluginPermissions {
  const limit = PERMISSION_ORDER.indexOf(PERMISSION_PRESETS[preset])
  return Object.fromEntries(Object.entries(permissions).map(([id, current]) => {
    const fitting = choicesOf(id).filter(level => PERMISSION_ORDER.indexOf(level) <= limit)
    return [id, fitting.at(-1) ?? current] as const
  }))
}

/**
 * Find the preset every selected plugin currently matches.
 * @param permissions - current map.
 * @returns the preset, or undefined when nothing is selected or the levels differ.
 */
export function activePreset(permissions: PluginPermissions): PermissionPreset | undefined {
  const levels = new Set(Object.values(permissions))
  if (levels.size !== 1) return undefined
  const [level] = [...levels]
  return (Object.keys(PERMISSION_PRESETS) as PermissionPreset[]).find(preset => PERMISSION_PRESETS[preset] === level)
}
