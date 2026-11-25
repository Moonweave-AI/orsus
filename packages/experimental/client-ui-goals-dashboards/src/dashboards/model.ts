/** Failure keys and chart geometry for dashboard cards. */
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { DashboardKey, NS } from './locales.ts'
import type { DashboardPoint } from './types.ts'

/** Translator supplied by the dashboard registration. */
export type DashboardTranslate = TranslateNS<typeof NS>

const TASK_STATUSES = [
  'draft', 'queued', 'running', 'waiting', 'paused', 'failed', 'rework', 'review', 'done', 'cancelled',
] as const

const WORKFORCE_STATES = [
  'assembly', 'probation', 'active', 'improvement', 'dormant', 'offboarding', 'archived',
] as const

const WITHDRAWN = new Set<DashboardKey>(['error.unauthenticated', 'error.forbidden'])

/**
 * Map a remote failure onto localized copy. Internal error text is not used.
 * @param error - failed Remote query.
 * @returns localized notice key.
 */
export function failureKey(error: RemoteFailure): DashboardKey {
  switch (error.code) {
    case 'dashboard/unauthenticated': return 'error.unauthenticated'
    case 'dashboard/forbidden': return 'error.forbidden'
    case 'dashboard/not-found': return 'error.notFound'
    case 'dashboard/invalid-document': return 'error.invalidDocument'
    case 'dashboard/conflict': return 'error.conflict'
    case 'dashboard/refused': return error.details.reason === 'summary-source' ? 'summary.noSources' : 'error.refused'
    case 'gateway/bad-request': return 'error.badRequest'
    default: return 'error.transport'
  }
}

/**
 * Authentication and authorization failures withdraw the previous page.
 * @param failure - localized notice key.
 * @returns whether the previous dashboard must be removed.
 */
export function withdrawsPage(failure: DashboardKey): boolean {
  return WITHDRAWN.has(failure)
}

/**
 * Localized task status, or the stored status when it is not one of the known tokens.
 * @param status - task status token.
 * @param t - dashboard translator.
 * @returns the label to show.
 */
export function taskStatusLabel(status: string, t: DashboardTranslate): string {
  for (const known of TASK_STATUSES) if (known === status) return t(`status.${known}`)
  return status
}

/**
 * Localized workforce state, or the stored state when it is not one of the known tokens.
 * @param state - workforce state token.
 * @param t - dashboard translator.
 * @returns the label to show.
 */
export function workforceStateLabel(state: string, t: DashboardTranslate): string {
  for (const known of WORKFORCE_STATES) if (known === state) return t(`workforce.${known}`)
  return state
}

/**
 * Width of one bar relative to the largest value in its card; non-finite inputs yield zero.
 * @param value - bar value.
 * @param max - largest value in the card. Zero yields a zero width.
 * @returns a CSS percentage.
 */
export function barWidth(value: number, max: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return '0%'
  return `${String(Math.max(0, Math.min(100, value / max * 100)))}%`
}

/**
 * Share of one pie slice, clamped to 0–100%; non-finite inputs yield zero.
 * @param value - slice value.
 * @param total - sum of the slices. Zero yields zero.
 * @returns a percentage rounded to the nearest integer.
 */
export function pieShare(value: number, total: number): string {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return '0%'
  return `${String(Math.round(Math.max(0, Math.min(1, value / total)) * 100))}%`
}

/**
 * Lay finite samples in a 100 by 40 view box. One sample stays visible at the center.
 * @param points - series values in stored order.
 * @returns a polyline `points` attribute, or an empty string when no finite samples remain.
 */
export function linePoints(points: readonly DashboardPoint[]): string {
  points = points.filter(point => Number.isFinite(point.value))
  if (points.length === 0) return ''
  const max = Math.max(...points.map(point => point.value))
  return points.map((point, index) => {
    const x = points.length === 1 ? 50 : index / (points.length - 1) * 100
    const y = max === 0 ? 20 : 36 - point.value / max * 32
    return `${String(x)},${String(y)}`
  }).join(' ')
}
