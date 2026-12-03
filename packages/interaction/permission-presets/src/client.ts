/**
 * Browser-safe permission catalog types and shared preset label formatting.
 * This entry has no host runtime dependencies.
 *
 * @module @moonweaveai/dsh-permission-presets/client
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

const PRESET_LABEL_KEYS = new Map<string, PermissionPresetLabelKey>([
  ['read-only', 'preset.readOnly'],
  ['workspace-write', 'preset.workspaceWrite'],
  [FULL_ACCESS_PRESET, 'preset.fullAccess'],
])

/** Default English labels, also used to recognize previously formatted catalog names. */
export const permissionPresetDefaultLabels: Readonly<Record<PermissionPresetLabelKey, string>> = {
  'preset.readOnly': 'Ask every time',
  'preset.workspaceWrite': 'Auto',
  'preset.fullAccess': 'Full access',
}

/** Earlier English labels still accepted when mapping built-in presets to localized product labels. */
const LEGACY_PRESET_LABELS: Readonly<Record<PermissionPresetLabelKey, readonly string[]>> = {
  'preset.readOnly': ['Ask first', 'Ask every time'],
  'preset.workspaceWrite': ['Auto-accept edits', 'Auto'],
  'preset.fullAccess': ['Full access'],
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
