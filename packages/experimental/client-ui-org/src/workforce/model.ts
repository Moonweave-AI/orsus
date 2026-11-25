/** Pure Workforce model: failure messages, short dates, and the text-to-field parsers of the requisition form. */

import type { TagTone } from '@moonweaveai/dsh-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { NS, WorkforceKey } from './locales.ts'
import type { WorkforceRequisitionState, WorkforceResidentState, WorkforceScopeView } from './types.ts'

/** Translate in the Workforce namespace. */
export type WorkforceTranslate = TranslateNS<typeof NS>

/** Resident states from which the service accepts an offboarding proposal. */
export const OFFBOARDABLE: readonly WorkforceResidentState[] = ['active', 'improvement', 'dormant']

/** Tag tone of every requisition and resident state. */
export const STATE_TONE: Readonly<Record<WorkforceRequisitionState | WorkforceResidentState, TagTone>> = {
  requisition: 'warning',
  rejected: 'danger',
  assembly: 'info',
  probation: 'info',
  active: 'success',
  improvement: 'warning',
  dormant: 'neutral',
  offboarding: 'warning',
  archived: 'neutral',
}

const REFUSAL_KEYS: Readonly<Record<string, WorkforceKey>> = {
  'stale-approval': 'error.stale',
  'self-approval': 'error.selfApproval',
  'not-authorized': 'error.notAuthorized',
  'hire-limit-reached': 'error.hireLimit',
  'requisition-invalid': 'error.invalidRequisition',
  'authority-widened': 'error.authorityWidened',
  'offboarding-incomplete': 'error.offboardingIncomplete',
  'reviewer-protected': 'error.reviewerProtected',
  'offboarding-not-due': 'error.notDue',
  'template-not-found': 'error.assemblyTemplate',
  'assembler-unavailable': 'error.assemblyUnavailable',
  'assembly-step-failed': 'error.assemblyFailed',
  'provisioning-approval-pending': 'error.assemblyPending',
  'provisioning-approval-invalid': 'error.assemblyApproval',
  'requisition-not-approved': 'error.assemblyApproval',
}

/**
 * Map a failed call to a dictionary key.
 * @param error - the failure the controller reported.
 * @returns the key of a plain notice; an unlisted refusal reason falls back to the generic refusal, and an unmapped code
 *   is logged with its Remote code.
 */
export function failureKey(error: RemoteFailure): WorkforceKey {
  switch (error.code) {
    case 'workforce/unauthenticated': return 'error.unauthenticated'
    case 'workforce/forbidden': return 'error.forbidden'
    case 'gateway/bad-request': return 'error.invalid'
    case 'workforce/refused': return REFUSAL_KEYS[error.details.reason] ?? 'error.refused'
    default:
      console.error(`[client-ui-org] workforce: unmapped Remote failure ${error.code}`, error)
      return 'error.generic'
  }
}

/**
 * Report a call that failed before it produced a Remote result, such as a transport refusal.
 * @param error - the rejection of the call.
 * @returns the key of a notice that says the local service could not be reached; the rejection is logged.
 */
export function transportFailureKey(error: unknown): WorkforceKey {
  console.error('[client-ui-org] workforce: request failed before a Remote result', error)
  return 'error.transport'
}

/**
 * Format an epoch-millisecond instant as a local date.
 * @param epochMs - milliseconds since the Unix epoch.
 * @returns the date in the browser's locale.
 */
export function formatDate(epochMs: number): string {
  return new Date(epochMs).toLocaleDateString()
}

/**
 * Split a comma- or line-separated entry into trimmed, non-empty items.
 * @param value - the field text.
 * @returns the items in order.
 */
export function splitList(value: string): string[] {
  return value.split(/[,\n]/).map(item => item.trim()).filter(item => item.length > 0)
}

/**
 * Parse scope grants written one per line as `kind:id:access`.
 * @param value - the field text; `kind` is `space-page` or `project-object`, `access` is `read` or `write`.
 * @returns the grants, or `undefined` when any line has another form.
 */
export function parseScopes(value: string): WorkforceScopeView[] | undefined {
  const scopes: WorkforceScopeView[] = []
  for (const line of value.split('\n').map(row => row.trim()).filter(row => row.length > 0)) {
    const first = line.indexOf(':')
    const last = line.lastIndexOf(':')
    const kind = line.slice(0, first)
    const access = line.slice(last + 1)
    const id = line.slice(first + 1, last)
    if (first < 0 || last <= first || id.length === 0) return undefined
    if ((kind !== 'space-page' && kind !== 'project-object') || (access !== 'read' && access !== 'write')) return undefined
    scopes.push({ kind, id, access })
  }
  return scopes
}
