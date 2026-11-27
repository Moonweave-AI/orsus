/** Failure notices of the organization page. */

import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { OrgKey } from './locales.ts'

/**
 * Map a failed organization chart call to a plain notice.
 * @param error - the failure the controller reported.
 * @returns the dictionary key of the notice.
 */
export function failureKey(error: RemoteFailure): OrgKey {
  if (error.code === 'org-chart/unauthenticated') return 'error.unauthenticated'
  if (error.code === 'org-chart/forbidden') return 'error.forbidden'
  if (error.code === 'org-chart/invalid-circle') return 'team.invalid'
  if (error.code === 'org-chart/circle-change-refused') return `team.refused.${error.details.reason}`
  if (error.code === 'org-chart/invalid-role') return 'role.invalid'
  if (error.code === 'org-chart/invalid-assignment') return 'role.assignmentInvalid'
  console.error(`[client-ui-org] organization: unmapped Remote failure ${error.code}`, error)
  return 'error.generic'
}
