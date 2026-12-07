/**
 * Pure charter rules that need no resolver: which fields an amendment
 * changes, and the autonomy caps.
 * @module @moonweaveai/cantilune-experimental-resident/src/charter-policy
 */

import { deepEqualJson } from '@moonweaveai/cantilune-util-values'
import { AUTONOMY_CAPS, CHARTER_FIELDS, PROTECTED_FIELDS } from './charter-types.ts'
import type { CharterField, CharterIssue, ProtectedField } from './charter-types.ts'
import { ACTION_CLASSES } from './types.ts'
import type { CharterDraft } from './types.ts'

/**
 * Find the fields whose value differs between two charters.
 * @param base - the current charter.
 * @param next - the charter the amendment would produce.
 * @returns changed field names in declaration order.
 */
export function changedFields(base: CharterDraft, next: CharterDraft): CharterField[] {
  return CHARTER_FIELDS.filter(field => !deepEqualJson(base[field], next[field]))
}

/**
 * Narrow changed fields to the protected ones.
 * @param fields - changed field names.
 * @returns the protected fields among them.
 */
export function protectedAmong(fields: readonly CharterField[]): ProtectedField[] {
  return PROTECTED_FIELDS.filter(field => fields.includes(field))
}

/**
 * Check the autonomy rules of a whole charter: no level above its cap, and no
 * duty above the highest level the charter grants.
 * @param charter - the charter to check.
 * @returns every violation, with the autonomy matrix before the duties.
 */
export function autonomyIssues(charter: Pick<CharterDraft, 'autonomy' | 'duties'>): CharterIssue[] {
  const issues: CharterIssue[] = []
  for (const action of ACTION_CLASSES) {
    const cap = AUTONOMY_CAPS[action]
    const level = charter.autonomy[action]
    if (cap !== undefined && level > cap) {
      issues.push({
        kind: 'autonomy-cap',
        path: `autonomy.${action}`,
        message: `level ${level} exceeds the cap L${cap} for '${action}'; lower it to L${cap} or below`,
      })
    }
  }
  const ceiling = Math.max(...ACTION_CLASSES.map(action => charter.autonomy[action]))
  charter.duties.forEach((duty, index) => {
    if (duty.autonomy > ceiling) {
      issues.push({
        kind: 'duty-autonomy',
        path: `duties.${index}.autonomy`,
        message: `duty '${duty.id}' has level ${duty.autonomy}, above the highest level ${ceiling} the charter grants`,
      })
    }
  })
  return issues
}
