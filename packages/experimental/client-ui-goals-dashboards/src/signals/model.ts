/** Pure signal radar model: failure keys, relevance formatting, and the filter choices. */

import type { TagTone } from '@moonweaveai/dsh-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { NS, SignalsKey } from './locales.ts'
import type { SignalsProposalState } from './types.ts'

/** Translate in the signal radar namespace. */
export type SignalsTranslate = TranslateNS<typeof NS>

/** Relevance floors the page offers, as sent to the Host. `undefined` shows every story. */
export const FILTERS = [
  { id: 'all', min: undefined, key: 'filter.all' },
  { id: '25', min: 0.25, key: 'filter.25' },
  { id: '50', min: 0.5, key: 'filter.50' },
  { id: '75', min: 0.75, key: 'filter.75' },
] as const satisfies readonly { readonly id: string; readonly min: number | undefined; readonly key: SignalsKey }[]

/** Dictionary key and tag tone of every proposal state. */
export const PROPOSAL_DISPLAY: Readonly<Record<SignalsProposalState, { readonly key: SignalsKey; readonly tone: TagTone }>> = {
  none: { key: 'proposal.none', tone: 'neutral' },
  pending: { key: 'proposal.pending', tone: 'warning' },
  accepted: { key: 'proposal.accepted', tone: 'success' },
  declined: { key: 'proposal.declined', tone: 'danger' },
  expired: { key: 'proposal.expired', tone: 'neutral' },
}

/**
 * Map a failed call to a dictionary key.
 * @param error - the failure the controller reported.
 * @returns the key of a plain notice; any other failure shows the generic notice.
 */
export function failureKey(error: RemoteFailure): SignalsKey {
  switch (error.code) {
    case 'signalsPage/unauthenticated': return 'error.unauthenticated'
    case 'signalsPage/forbidden': return 'error.forbidden'
    case 'gateway/bad-request': return 'error.invalid'
    default: return 'error.generic'
  }
}

/**
 * Round a fraction to a whole percent for display.
 * @param value - a number in `[0, 1]`.
 * @returns the percent as an integer.
 */
export function percent(value: number): number {
  return Math.round(value * 100)
}

/**
 * Format an epoch-millisecond instant as a local date and time.
 * @param epochMs - milliseconds since the Unix epoch.
 * @returns the instant in the browser's locale.
 */
export function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString()
}

/** Map the stored relevance to the radar's severity bands.
 * @param relevance - stored relevance in [0, 1].
 * @returns the severity tag tone and label.
 */
export function severity(relevance: number): { readonly key: SignalsKey; readonly tone: TagTone } {
  if (relevance >= 0.75) return { key: 'severity.urgent', tone: 'danger' }
  if (relevance >= 0.5) return { key: 'severity.watch', tone: 'warning' }
  return { key: 'severity.info', tone: 'info' }
}
