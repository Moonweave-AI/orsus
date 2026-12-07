/** Decode saved activity filters before opening the authorized activity feed. */

import type { ActivityViewConfig, ViewConfig } from '@moonweaveai/cantilune-space/types'

function nonemptyStrings(value: ViewConfig[string] | undefined): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.length > 0)
}

/**
 * Read the saved actions and actor selection.
 * @param config - stored configuration for the activity view.
 * @returns the filters, or null when the saved configuration cannot be applied.
 */
export function activitySettings(config: ViewConfig | null): ActivityViewConfig | null {
  if (config === null) return null
  const { actions, actors } = config
  if (!nonemptyStrings(actions) || actors === undefined || actors === null || typeof actors !== 'object'
    || Array.isArray(actors)) return null
  switch (actors.kind) {
    case 'all':
    case 'humans':
    case 'agents':
      return { actions, actors: { kind: actors.kind } }
    case 'selected':
      return nonemptyStrings(actors.memberIds) ? { actions, actors: { kind: 'selected', memberIds: actors.memberIds } } : null
    default:
      return null
  }
}
