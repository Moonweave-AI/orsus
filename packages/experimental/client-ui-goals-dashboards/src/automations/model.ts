/** Failure keys, labels, and list selection for the automation editor. */

import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import { blankDraft } from './edit.ts'
import { zh, type NS, type AutomationsKey } from './locales.ts'
import type { AutomationCard, AutomationList, EditorDraft } from './types.ts'

/** Translate in the automation editor namespace. */
export type AutomationsTranslate = TranslateNS<typeof NS>

const OUTCOMES: Readonly<Record<string, AutomationsKey>> = {
  running: 'outcome.running',
  succeeded: 'outcome.succeeded',
  partial: 'outcome.partial',
  failed: 'outcome.failed',
  skipped: 'outcome.skipped',
  cancelled: 'outcome.cancelled',
  denied: 'outcome.denied',
  'pending-approval': 'outcome.pending-approval',
}

const STATUSES: Readonly<Record<string, AutomationsKey>> = {
  done: 'status.done',
  failed: 'status.failed',
  skipped: 'status.skipped',
  denied: 'status.denied',
  'pending-approval': 'status.pending-approval',
  delivered: 'status.delivered',
  deferred: 'status.deferred',
  dropped: 'status.dropped',
}

/**
 * Map a failed call to a dictionary key.
 * @param error - the failure the controller reported.
 * @returns the key of a plain notice.
 */
export function failureKey(error: RemoteFailure): AutomationsKey {
  switch (error.code) {
    case 'automationsPage/unauthenticated': return 'error.unauthenticated'
    case 'automationsPage/forbidden': return 'error.forbidden'
    case 'automationsPage/not-found': return 'error.notFound'
    case 'automationsPage/conflict': return 'error.conflict'
    case 'automationsPage/invalid': return 'error.invalid'
    case 'automationsPage/refused': return 'error.refused'
    case 'gateway/bad-request': return 'error.invalid'
    default: return 'error.generic'
  }
}

/**
 * Dictionary key for a run outcome.
 * @param outcome - stored outcome.
 * @returns a known key, or the unknown-outcome key.
 */
export function outcomeKey(outcome: string): AutomationsKey {
  return OUTCOMES[outcome] ?? 'outcome.unknown'
}

/**
 * Dictionary key for a receipt status.
 * @param status - stored status.
 * @returns a known key, or the unknown-status key.
 */
export function statusKey(status: string): AutomationsKey {
  return STATUSES[status] ?? 'status.unknown'
}

/**
 * Format an epoch millisecond instant in the browser locale.
 * @param epochMs - milliseconds since the Unix epoch.
 * @returns the local instant, or an empty string when the instant is not a time.
 */
export function formatTime(epochMs: number): string {
  const date = new Date(epochMs)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

/**
 * Choose the form after a list loads. An in-progress draft is kept.
 * @param view - the loaded list.
 * @param selected - the current selection, or `new`.
 * @param draft - the current form, when one is open.
 * @returns the selection and form to show.
 */
export function selectionAfterLoad(
  view: AutomationList, selected: string, draft: EditorDraft | undefined,
): { readonly selected: string; readonly draft: EditorDraft } {
  if (selected !== 'new') {
    const card = view.rules.find(rule => rule.id === selected)
    if (card !== undefined) return { selected, draft: draft ?? card.draft }
  }
  if (selected === 'new') return { selected: 'new', draft: draft ?? blankDraft(writablePage(view)) }
  const fallback = view.rules[0]
  return fallback === undefined
    ? { selected: 'new', draft: blankDraft(writablePage(view)) }
    : { selected: fallback.id, draft: fallback.draft }
}

/**
 * Insert or replace one rule in a list.
 * @param view - current list.
 * @param card - the stored rule.
 * @returns the next list.
 */
export function replaceRule(view: AutomationList, card: AutomationCard): AutomationList {
  const present = view.rules.some(rule => rule.id === card.id)
  const rules = present ? view.rules.map(rule => rule.id === card.id ? card : rule) : [card, ...view.rules]
  return { ...view, rules }
}

/**
 * Remove one rule from a list.
 * @param view - current list.
 * @param id - rule id.
 * @returns the next list.
 */
export function dropRule(view: AutomationList, id: string): AutomationList {
  return { ...view, rules: view.rules.filter(rule => rule.id !== id) }
}

function writablePage(view: AutomationList): string {
  return view.pages.find(page => page.canWrite)?.id ?? ''
}

/**
 * Localized label of a trigger, condition, or action kind.
 * @param t - translator of the editor namespace.
 * @param group - vocabulary group of the kind.
 * @param kind - stored kind id.
 * @returns the dictionary label, or the id itself for a kind this editor has no copy for.
 */
export function kindLabel(t: AutomationsTranslate, group: 'trigger' | 'action' | 'condition', kind: string): string {
  const key = `${group}.${kind}`
  return Object.hasOwn(zh, key) ? t(key as AutomationsKey) : kind
}
