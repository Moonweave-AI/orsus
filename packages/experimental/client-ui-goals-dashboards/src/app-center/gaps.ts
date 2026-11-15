/**
 * Integrations this card can show but cannot edit. Each code names a missing read API, not a stored secret.
 */

/** Read-only integrations. */
export const APP_CENTER_GAPS = [
  { id: 'webhooks', code: 'webhook-unlisted' },
  { id: 'a2a', code: 'a2a-unlisted' },
  { id: 'sources', code: 'sources-unlisted' },
  { id: 'connectors', code: 'connectors-unlisted' },
] as const

/** Which read-only integration a gap describes. */
export type AppCenterGapId = (typeof APP_CENTER_GAPS)[number]['id']

/** Why that integration is not editable here. */
export type AppCenterGapCode = (typeof APP_CENTER_GAPS)[number]['code']

/** One read-only integration notice. */
export interface AppCenterGap {
  /** Stable section id. */
  readonly id: AppCenterGapId
  /** Stable reason code. */
  readonly code: AppCenterGapCode
}

/**
 * Copy the gap list so a caller cannot change the module constant.
 * @returns the four read-only integrations, in display order.
 */
export function appCenterGaps(): readonly AppCenterGap[] {
  return APP_CENTER_GAPS.map(gap => ({ id: gap.id, code: gap.code }))
}
