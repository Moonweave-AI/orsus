/**
 * Standard task properties: the Estimate (`number`) and Start (`date`) columns every task carries, with fixed
 * property ids so the planner and the task views read them without per-Space configuration.
 * @module @moonweaveai/cantilune-space/src/standard-task-properties
 */

import type { DatabaseRecord } from './spec.ts'

type PropertyDefinition = DatabaseRecord['properties'][number]

/** Fixed property ids of the standard task properties; the planner `blockStartPropertyId` is {@link STANDARD_TASK_PROPERTY_IDS.start}. */
export const STANDARD_TASK_PROPERTY_IDS = { estimate: 'std:task-estimate', start: 'std:task-start' } as const

/** Definitions added to every task container: the Estimate in points and the Start date. */
export const STANDARD_TASK_PROPERTIES: readonly PropertyDefinition[] = [
  { id: STANDARD_TASK_PROPERTY_IDS.estimate, name: 'Estimate', type: 'number' },
  { id: STANDARD_TASK_PROPERTY_IDS.start, name: 'Start', type: 'date' },
]

/**
 * Add the standard definitions a container lacks. A definition with a standard id keeps its stored name, type, and
 * options, so a member's rename survives and the call is idempotent.
 * @param properties - current definitions of a task database or a task page.
 * @returns the definitions to store, or null when every standard definition is present.
 */
export function withStandardTaskProperties(properties: readonly PropertyDefinition[]): PropertyDefinition[] | null {
  const missing = STANDARD_TASK_PROPERTIES.filter(standard => !properties.some(property => property.id === standard.id))
  return missing.length === 0 ? null : [...properties, ...missing]
}
