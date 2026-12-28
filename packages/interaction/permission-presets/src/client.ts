/**
 * Browser-safe permission catalog types and shared preset label formatting.
 * This entry has no host runtime dependencies.
 *
 * @module @moonweaveai/orsus-permission-presets/client
 */

export type * from './types.ts'

/** Machine value of the preset that requires an explicit GUI risk gate. */
export const FULL_ACCESS_PRESET = 'danger-full-access'

/** Machine value of the experimental current-session review preset. */
export const AUTO_REVIEW_PRESET = 'auto'

/** Locale dictionary key for a built-in permission preset label. */
export type PermissionPresetLabelKey =
  | 'preset.readOnly'
  | 'preset.workspaceWrite'
  | 'preset.fullAccess'

/** Locale dictionary key for a built-in permission preset description. */
export type PermissionPresetDescriptionKey =
  | 'preset.readOnly.description'
  | 'preset.workspaceWrite.description'
  | 'preset.fullAccess.description'

const PRESET_LABEL_KEYS = new Map<string, PermissionPresetLabelKey>([
  ['read-only', 'preset.readOnly'],
  ['workspace-write', 'preset.workspaceWrite'],
  [FULL_ACCESS_PRESET, 'preset.fullAccess'],
])

const PRESET_DESCRIPTION_KEYS = new Map<string, PermissionPresetDescriptionKey>([
  ['read-only', 'preset.readOnly.description'],
  ['workspace-write', 'preset.workspaceWrite.description'],
  [FULL_ACCESS_PRESET, 'preset.fullAccess.description'],
])

/** Default English labels, also used to recognize previously formatted catalog names. */
export const permissionPresetDefaultLabels: Readonly<Record<PermissionPresetLabelKey, string>> = {
  'preset.readOnly': 'Ask for approval',
  'preset.workspaceWrite': 'Approve for me',
  'preset.fullAccess': 'Full access',
}

/** Default English descriptions for the three unified permission modes. */
export const permissionPresetDefaultDescriptions: Readonly<Record<PermissionPresetDescriptionKey, string>> = {
  'preset.readOnly.description': 'Reading, searching, and work in the workspace run; you are asked about the rest',
  'preset.workspaceWrite.description': 'Agent judges and approves on its own, asking only when risky actions are detected',
  'preset.fullAccess.description': 'Unrestricted access to the internet and any file on your computer',
}

/** Earlier English labels still accepted when mapping built-in presets to localized product labels. */
const LEGACY_PRESET_LABELS: Readonly<Record<PermissionPresetLabelKey, readonly string[]>> = {
  'preset.readOnly': ['Ask first', 'Ask every time', 'Ask for approval'],
  'preset.workspaceWrite': ['Auto-accept edits', 'Auto', 'Approve for me'],
  'preset.fullAccess': ['Full access'],
}

/**
 * Resolve a built-in permission preset's user-facing description.
 * @param value - preset machine value.
 * @param description - host-supplied preset description, if any.
 * @param t - optional locale dictionary lookup for built-in descriptions.
 * @returns the localized built-in description, or the host-supplied description for custom presets.
 */
export function displayPermissionPresetDescription(
  value: string,
  description: string | undefined,
  t?: (key: PermissionPresetDescriptionKey) => string,
): string | undefined {
  const key = PRESET_DESCRIPTION_KEYS.get(value)
  if (key !== undefined) {
    return t?.(key) ?? permissionPresetDefaultDescriptions[key]
  }
  return description
}

/**
 * Convert conventional kebab-case preset names into user-facing title case.
 * @param name - host-supplied preset label or key.
 * @returns the title-cased conventional key, or a non-kebab label unchanged.
 */
export function displayPresetName(name: string): string {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name
  return name.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

/**
 * Render a permission preset under its product label.
 * @param value - preset machine value.
 * @param name - host-supplied preset name.
 * @param t - optional locale dictionary lookup for built-in product labels.
 * @returns the built-in product label or the conventional display name.
 */
export function displayPermissionPreset(
  value: string,
  name: string,
  t?: (key: PermissionPresetLabelKey) => string,
): string {
  const key = PRESET_LABEL_KEYS.get(value)
  if (key !== undefined && (name === value || LEGACY_PRESET_LABELS[key].includes(name))) {
    return t?.(key) ?? permissionPresetDefaultLabels[key]
  }
  return displayPresetName(name)
}
