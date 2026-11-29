/** Pure Inbox page model: failure messages and the avatar letter. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { InboxKey, NS } from './locales.ts'
import type { InboxDecisionAuthority, InboxDecisionReport, InboxItemStateName, InboxRow } from './types.ts'
import type { InboxTab } from './sections.ts'

/** Translate in the Inbox namespace. */
export type InboxTranslate = TranslateNS<typeof NS>

/** Inbox presentation order. Unknown types follow the named groups. */
export const INBOX_KIND_KEYS = [
  'kind.approval', 'kind.question', 'kind.requisition', 'kind.proposal', 'kind.draft', 'kind.alert', 'kind.automationFailure', 'kind.mention',
  'kind.assignment', 'kind.reminder', 'kind.brief', 'kind.unknown',
] as const satisfies readonly InboxKey[]

type InboxKindKey = typeof INBOX_KIND_KEYS[number]

/**
 * Dictionary key that explains why the viewer cannot send one or both decisions.
 * @param authority - the item's projected authority.
 * @returns the key, or undefined when nothing is refused.
 */
export function authorityKey(
  authority: InboxDecisionAuthority | undefined,
): 'authority.owner' | 'authority.authorizer' | 'authority.authorizerReject' | undefined {
  if (authority?.limit === undefined) return undefined
  if (authority.limit === 'owner') return 'authority.owner'
  return authority.canReject ? 'authority.authorizerReject' : 'authority.authorizer'
}

/**
 * Dictionary key for a decision batch with refusals; lost authority is named because a retry cannot succeed.
 * @param report - the Host's answer with at least one refusal.
 * @returns the dictionary key for the notice.
 */
export function refusalKey(report: InboxDecisionReport): InboxKey {
  if (report.failed.some(failure => failure.code === 'role-required')) return 'error.roleRequired'
  if (report.failed.some(failure => failure.code === 'question-closed')) return 'error.questionClosed'
  return report.failed.some(failure => failure.code === 'action-failed') ? 'error.action' : 'error.decide'
}

/** A translated failure notice. */
export interface FailureMessage {
  /** Dictionary key. */
  readonly key: InboxKey
  /** Count interpolated into `error.decide`. */
  readonly count?: number
}

/**
 * Map a failed call to a plain notice.
 * @param error - the failure the controller reported.
 * @returns the dictionary key for the notice.
 */
export function failureMessage(error: RemoteFailure): FailureMessage {
  if (error.code === 'inbox/unauthenticated') return { key: 'error.unauthenticated' }
  if (error.code === 'inbox/invalid-request') return { key: 'error.invalid' }
  return { key: 'error.generic' }
}

/**
 * Dictionary key for an item kind.
 * @param kind - stored kind.
 * @returns a `kind.*` key, or `kind.unknown` when the page has no label for it.
 */
export function kindKey(kind: string): InboxKindKey {
  return INBOX_KIND_KEYS.find(key => key === `kind.${kind}`) ?? 'kind.unknown'
}

/**
 * Dictionary key for a row's type label and group: a failed automation run is named apart from other alerts.
 * @param item - listed row.
 * @returns a `kind.*` key.
 */
export function rowKindKey(item: Pick<InboxRow, 'kind' | 'alertSource'>): InboxKindKey {
  return item.alertSource === 'automations' ? 'kind.automationFailure' : kindKey(item.kind)
}

/**
 * Dictionary key for a settled state. Open items do not repeat their state.
 * @param state - lifecycle state.
 * @returns a `state.*` key, or undefined while the item is open.
 */
export function settledLabel(state: InboxItemStateName): InboxKey | undefined {
  switch (state) {
    case 'open': return undefined
    case 'approved': return 'state.approved'
    case 'rejected': return 'state.rejected'
    case 'done': return 'state.done'
    case 'expired': return 'state.expired'
  }
}

/**
 * First grapheme of a display name, for the avatar.
 * @param name - the poster's display name.
 * @returns the first grapheme, or an empty string when the name is blank.
 */
export function avatarLetter(name: string): string {
  return Array.from(name.trim())[0] ?? ''
}

/** How the queue orders the rows inside each group. */
export const INBOX_SORTS = ['newest', 'oldest', 'risk'] as const

/** One queue order. */
export type InboxSort = (typeof INBOX_SORTS)[number]

const RISK_RANK = { high: 0, medium: 1, low: 2 } as const

/**
 * Order one group's rows in place.
 * @param rows - rows of one group, newest first as the Host lists them.
 * @param sort - `newest` keeps the Host order, `oldest` reverses it by post time, `risk` puts high risk first and
 * keeps the newest first within one risk class. A row with no risk class sorts as low.
 * @returns the same array.
 */
export function sortRows<A extends Pick<InboxRow, 'createdAt' | 'risk'>[]>(rows: A, sort: InboxSort): A {
  if (sort === 'oldest') return rows.sort((a, b) => a.createdAt - b.createdAt)
  if (sort === 'risk') return rows.sort((a, b) => RISK_RANK[a.risk ?? 'low'] - RISK_RANK[b.risk ?? 'low'] || b.createdAt - a.createdAt)
  return rows
}

/**
 * Order one group's rows for the tab that shows them. Snoozed rows follow their wake time with deferred rows after
 * them; Done rows follow the time of the decision. Other tabs follow `sort`.
 * @param rows - rows of one group, newest first as the Host lists them.
 * @param tab - the tab being shown.
 * @param sort - the member's chosen order.
 * @returns the same array.
 */
export function sortTabRows<A extends InboxRow[]>(rows: A, tab: InboxTab, sort: InboxSort): A {
  if (tab === 'later') {
    return rows.sort((a, b) => (a.snoozedUntil ?? Number.POSITIVE_INFINITY) - (b.snoozedUntil ?? Number.POSITIVE_INFINITY)
      || b.createdAt - a.createdAt)
  }
  if (tab === 'cleared') return rows.sort((a, b) => (b.decision?.at ?? b.createdAt) - (a.decision?.at ?? a.createdAt))
  return sortRows(rows, sort)
}

/** Whether an open item passed the time its poster gave it. The Host settles it as expired on its next sweep. */
export function isLapsed(item: Pick<InboxRow, 'state' | 'expiresAt'>, now: number): boolean {
  return item.state === 'open' && item.expiresAt !== undefined && item.expiresAt <= now
}

const CSV_COLUMNS = ['id', 'type', 'title', 'from', 'state', 'created', 'expires', 'decided_by', 'decided_at'] as const

/** Quote a cell, and neutralize a leading character that a spreadsheet would read as a formula. */
function csvCell(raw: string): string {
  const value = /^[=+\-@\t\r]/u.test(raw) ? `'${raw}` : raw
  return /[",\n\r]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

/**
 * Write rows as CSV, one line per item, for the member's own record of what was asked and decided.
 * @param rows - the rows to export.
 * @returns CSV text with a header line; times are ISO-8601 instants and empty cells mean the field is absent.
 */
export function inboxCsv(rows: readonly InboxRow[]): string {
  const iso = (epochMs: number | undefined): string => epochMs === undefined ? '' : new Date(epochMs).toISOString()
  const lines = rows.map(row => [
    row.id, row.kind, row.title, row.from, row.state, iso(row.createdAt), iso(row.expiresAt), row.decision?.by ?? '', iso(row.decision?.at),
  ].map(csvCell).join(','))
  return [CSV_COLUMNS.join(','), ...lines].join('\n')
}
