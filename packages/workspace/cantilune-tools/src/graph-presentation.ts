/** Pure summaries over persisted graph and command results. */
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** Summarize navigation without copying node titles or evidence into the tool card.
 * @param value - Recorded operation output.
 * @returns Compact status and coverage for the generic presenter.
 */
export function graphResultSummary(value: JsonValue): string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'Project operation'
  if (typeof value['operation'] === 'string') return `Project command · ${value['operation']}`
  if (value['unchanged'] === true) return 'Project graph · unchanged'
  if (Array.isArray(value['nodes']) && Array.isArray(value['edges'])) {
    return `Project graph · ${value['nodes'].length} nodes · ${value['edges'].length} relations${value['truncated'] === true ? ' · more available' : ''}${value['requiresRefresh'] === true ? ' · refresh required' : ''}`
  }
  return 'Project operation recorded'
}
