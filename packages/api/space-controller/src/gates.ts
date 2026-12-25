/** Permission-preset intersection for space sessions. @module orsus-api-space-controller/gates */

import type { PermissionPresetService, PresetSpec } from '@moonweaveai/orsus-permission-presets'

/**
 * Choose a configured preset no broader than either requested bundle.
 * @param presets - deployment-owned preset catalog.
 * @param requested - task or conversation selection.
 * @param member - member's maximum selection.
 * @returns a configured identity satisfying both selections.
 * @throws when either selection is unknown or their intersection has no configured identity.
 */
export function intersectPreset(presets: PermissionPresetService, requested: string, member: string): string {
  const left = presets.resolve(requested)
  const right = presets.resolve(member)
  const sandbox = left.sandbox === 'read-only' || right.sandbox === 'read-only' ? 'read-only'
    : left.sandbox === 'workspace-write' || right.sandbox === 'workspace-write' ? 'workspace-write' : 'danger-full-access'
  const approval = left.approval === 'ask' || right.approval === 'ask'
    ? 'ask'
    : left.approval === 'auto' || right.approval === 'auto'
      ? 'auto'
      : 'never'
  const matches = (value: PresetSpec): boolean => value.sandbox === sandbox && value.approval === approval
  if (matches(left)) return requested
  if (matches(right)) return member
  const found = presets.names.find(name => matches(presets.resolve(name)))
  if (found === undefined) throw new Error('the member and task permissions have no configured intersection')
  return found
}
