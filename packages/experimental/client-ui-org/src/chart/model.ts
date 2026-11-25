/** Pure organization-chart model: short times, heartbeat rank, and failure messages. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartKey, NS } from './locales.ts'

/** Translate in the organization-chart namespace. */
export type OrgChartTranslate = TranslateNS<typeof NS>

const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DAY_CLOCK: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/**
 * Whether two instants fall on the same calendar day in the browser's time zone.
 * @param epochMs - the instant to place.
 * @param dayEpochMs - the page's generated instant.
 * @returns true when year, month, and day match locally.
 */
function sameLocalDay(epochMs: number, dayEpochMs: number): boolean {
  const left = new Date(epochMs)
  const right = new Date(dayEpochMs)
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate()
}

/**
 * Format an epoch-millisecond instant for a member row.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param dayEpochMs - the page's generated instant; times on that local day omit the date.
 * @returns hour and minute when it is the same local day, otherwise month, day, hour, and minute.
 */
export function formatTime(epochMs: number, dayEpochMs: number): string {
  return new Date(epochMs).toLocaleString(undefined, sameLocalDay(epochMs, dayEpochMs) ? CLOCK : DAY_CLOCK)
}

/** A translated failure notice: dictionary key. */
export interface FailureMessage {
  /** Dictionary key. */
  readonly key: OrgChartKey
}

/**
 * Map a failed call to a plain notice.
 * @param error - the failure the controller reported.
 * @returns the dictionary key for the notice.
 */
export function failureMessage(error: RemoteFailure): FailureMessage {
  if (error.code === 'org-chart/unauthenticated') return { key: 'error.unauthenticated' }
  if (error.code === 'org-chart/invalid-circle') return { key: 'circle.invalid' }
  if (error.code === 'org-chart/circle-change-refused') {
    const key = `circle.failure.${error.details.reason}` as const
    return { key }
  }
  if (error.code === 'org-chart/invalid-role') return { key: 'role.invalid' }
  if (error.code === 'org-chart/invalid-assignment') return { key: 'role.assignmentInvalid' }
  if (error.code === 'org-chart/forbidden') return { key: 'error.forbidden' }
  console.error(`[client-ui-org] organization chart: unmapped Remote failure ${error.code}`, error)
  return { key: 'error.generic' }
}

/**
 * Report a call that failed before it produced a Remote result, such as a transport refusal.
 * @param error - the rejection of the call.
 * @returns the notice that says the local service could not be reached; the rejection is logged.
 */
export function transportFailureMessage(error: unknown): FailureMessage {
  console.error('[client-ui-org] organization chart: request failed before a Remote result', error)
  return { key: 'error.transport' }
}
