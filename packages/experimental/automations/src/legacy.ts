/**
 * Read-time adaptation of Space property automations and button triggers into rule views. Space still runs
 * them; the engine never dispatches an adapted rule, so stored records and behavior stay as they were.
 * @module @moonweaveai/cantilune-experimental-automations/legacy
 */

import { AutomationId } from './types.ts'
import type { AutomationRuleView, LegacyTrigger } from './types.ts'

/** Prefix of every adapted rule id. */
export const LEGACY_ID_PREFIX = 'legacy:'

/**
 * Whether an id names an adapted Space trigger.
 * @param id - rule id.
 * @returns true for `legacy:` ids.
 */
export function isLegacyId(id: string): boolean {
  return id.startsWith(LEGACY_ID_PREFIX)
}

/**
 * Present a Space trigger as a rule. The view has no actions: Space mentions its AI member in a comment on the
 * row, which `origin.agentId` records. A trigger whose authorization lapsed is shown disabled.
 * @param trigger - the stored Space trigger.
 * @returns the rule view.
 */
export function adaptLegacyTrigger(trigger: LegacyTrigger): AutomationRuleView {
  return {
    id: AutomationId(`${LEGACY_ID_PREFIX}${trigger.triggerId}`),
    scopePage: trigger.databasePageId,
    authorizer: trigger.authorizedBy ?? '',
    name: trigger.kind === 'space-button' ? 'Button' : 'Property automation',
    trigger: trigger.kind === 'space-button'
      ? { kind: 'record.button', propertyId: trigger.propertyId }
      : { kind: 'record.property.changed', propertyId: trigger.propertyId },
    conditions: { kind: 'all', of: [] },
    actions: [],
    enabled: trigger.authorizedBy !== null,
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    origin: { kind: trigger.kind, triggerId: trigger.triggerId, agentId: trigger.agentId },
  }
}
