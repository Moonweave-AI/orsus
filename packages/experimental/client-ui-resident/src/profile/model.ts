/** Failure messages of the agent pages. */

import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type {} from '@moonweaveai/dsh-experimental-autonomy/types'
import type { NS, ResidentProfileKey } from '../client/locales.ts'

/** Translate in the resident profile namespace. */
export type ProfileTranslate = TranslateNS<typeof NS>

/**
 * Format an epoch-millisecond instant for the member's locale.
 * @param epochMs - milliseconds since the Unix epoch.
 * @returns the date and time in the browser's locale and time zone.
 */
export function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString()
}

/** A failure rendered as a dictionary key with its parameters. */
export interface FailureMessage {
  /** Dictionary key of the message. */
  readonly key: Extract<ResidentProfileKey, `error.${string}`>
  /** Values for the key's placeholders. */
  readonly params?: Readonly<Record<string, string | number>>
}

/** The message for a call that returned no result, so its effect is unknown. */
export const TRANSPORT_FAILURE: FailureMessage = { key: 'error.transport' }

/**
 * Map a Remote failure to the message the page shows.
 * @param error - the failure of a Remote call.
 * @returns the message key and its parameters.
 */
export function failureMessage(error: RemoteFailure): FailureMessage {
  switch (error.code) {
    case 'gateway/bad-request': return { key: 'error.badRequest', params: { message: error.message } }
    case 'autonomy-allowance/unauthenticated':
    case 'resident-profile/unauthenticated': return { key: 'error.unauthenticated' }
    case 'autonomy-allowance/forbidden':
    case 'resident-profile/forbidden': return { key: 'error.forbidden' }
    case 'resident-profile/not-found': return { key: 'error.notFound' }
    case 'autonomy-allowance/not-found': return { key: 'error.allowanceNotFound' }
    case 'resident-profile/agent-unavailable': return { key: `error.unavailable.${error.details.capability}` }
    case 'resident-profile/invalid-agent': return {
      key: `error.invalid.${error.details.field}`,
      params: { plugin: error.details.pluginId ?? '', message: error.message },
    }
    case 'resident-profile/request-conflict': return { key: 'error.requestConflict' }
    case 'resident-profile/role-unavailable': return {
      key: error.details.residentId === undefined
        ? `error.role.${error.details.reason}` : `error.role.${error.details.reason}.stored`,
    }
    case 'resident-profile/lifecycle-conflict': return { key: `error.lifecycle.${error.details.reason}` }
    case 'resident-profile/agent-limit': return { key: 'error.agentLimit', params: { limit: error.details.limit } }
    case 'resident-profile/revision-conflict':
      return { key: 'error.conflict', params: { revision: error.details.currentRevision } }
    default:
      if (error.code.startsWith('org-chart/')) return { key: 'error.roleChange' }
      console.error(`[client-ui-resident] unmapped Remote failure ${error.code}`, error)
      return { key: 'error.unmapped', params: { code: error.code } }
  }
}
