/** Inbox view model: tabs, risk, scope choices, snooze presets, and relative-time labels derived from `inbox` entities. */

import type { TranslateNS } from '@moonweaveai/cantilune-client-ui-slots'
import type { InboxEntity } from '../kinds.ts'
import type { CommsInboxKey, NS } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Inbox page copy. */
    'comms-inbox': CommsInboxKey
  }
}

/** Translate in the Inbox namespace. */
export type InboxTranslate = TranslateNS<typeof NS>

/** Kind of an Inbox item. */
export type InboxItemKind = InboxEntity['kind']

/** The four workspace domains surfaced in Inbox: Tasks, Projects, Calendar, and Goals. */
export type InboxCategory = 'task' | 'project' | 'calendar' | 'goal'

/** Ordered Inbox domain categories shown as filter pills. */
export const INBOX_CATEGORIES: readonly InboxCategory[] = ['task', 'project', 'calendar', 'goal']

/** The three status lists of the Inbox: active items, Snoozed (Later), and Done. */
export type InboxTab = 'needs' | 'updates' | 'later' | 'done'

/** Reach of an allow decision. `always` changes the agent's charter. */
export type AllowScope = 'once' | 'session' | 'hour' | 'always'

/** Order of the list outside Later and Done. */
export type InboxSort = 'newest' | 'oldest' | 'risk'

/** Sandbox risk shown on an approval. */
export type InboxRisk = 'low' | 'medium' | 'high'

/** Loading state of the `inbox` kind as the page shows it. */
export type InboxLoadState = 'loading' | 'ready' | 'error'

/** Result of one member action: applied, or the localized reason it was not. */
export type InboxOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/** The member's answer to a question, decision, or review item. */
export interface InboxAnswer {
  /** Free-text reply. */
  readonly text?: string | undefined
  /** Chosen option label, or `approved` / `rejected` for a decision or review. */
  readonly choice?: string | undefined
}

/** Item kinds in the order the filter row lists them. */
export const INBOX_KINDS: readonly InboxItemKind[] = ['approval', 'decision', 'review', 'question', 'failure', 'mention', 'info']

/**
 * Whether an Inbox entity represents a runtime tool/permission approval or tool-call draft.
 * Runtime permission prompts belong strictly in the active conversation window rather than Inbox.
 * @param item - Inbox entity to classify.
 * @returns true when the item is a runtime tool or permission request.
 */
export function isRuntimePermissionItem(item: InboxEntity): boolean {
  return item.kind === 'approval'
    || item.toolCall !== undefined
    || (item.kind === 'decision' && item.title.startsWith('Draft: '))
    || item.basis?.startsWith('session-approval:') === true
    || item.basis?.startsWith('autonomy:') === true
    || item.basis?.startsWith('workspace-action:') === true
}

/**
 * Resolve which of the four Inbox workspace domains (`task` | `project` | `calendar` | `goal`) an entity belongs to.
 * Runtime permission approvals, tool drafts, runtime questions, and chat mentions return `undefined`.
 * @param item - Inbox entity to classify.
 * @returns the domain category, or `undefined` when the item does not belong in Inbox.
 */
export function inboxCategoryOf(item: InboxEntity): InboxCategory | undefined {
  if (isRuntimePermissionItem(item)) return undefined
  if (item.kind === 'mention' || item.kind === 'question') return undefined
  if (item.category !== undefined) return item.category
  if (item.task !== undefined) return 'task'
  if (item.project !== undefined) return 'project'
  if (item.calendar !== undefined) return 'calendar'
  if (item.goal !== undefined) return 'goal'
  const basis = item.basis
  if (basis !== undefined) {
    if (basis.startsWith('task:')) return 'task'
    if (basis.startsWith('project:') || basis.startsWith('milestone:')) return 'project'
    if (basis.startsWith('calendar:') || basis.startsWith('block:') || basis.startsWith('schedule:')) return 'calendar'
    if (basis.startsWith('goal:') || basis.startsWith('kr:')) return 'goal'
  }
  return undefined
}

/**
 * Whether an Inbox entity belongs in the domain-focused Inbox page, badge, and notifications
 * (strictly Tasks, Projects, Calendar, and Goals; never permission approvals or chat mentions).
 * @param item - Inbox entity to test.
 * @returns true when the item belongs in Inbox.
 */
export function isWorkspaceInboxItem(item: InboxEntity): boolean {
  return inboxCategoryOf(item) !== undefined
}

/**
 * Localized label of one Inbox domain category.
 * @param category - domain category.
 * @param t - Inbox translate.
 * @returns localized category name.
 */
export function categoryLabel(category: InboxCategory, t: InboxTranslate): string {
  switch (category) {
    case 'task': return t('categoryTask')
    case 'project': return t('categoryProject')
    case 'calendar': return t('categoryCalendar')
    case 'goal': return t('categoryGoal')
    default: return assertNever(category)
  }
}

/**
 * Whether a bulk Deny may act on an item kind.
 * @param kind - item kind.
 * @returns true for approvals, the only kind that can be denied without an answer.
 */
export function isBulkDeny(kind: InboxItemKind): boolean {
  return kind === 'approval'
}

/**
 * Whether an item kind only needs acknowledging.
 * @param kind - item kind.
 * @returns true for updates and mentions, which are marked done instead of decided.
 */
export function isAck(kind: InboxItemKind): boolean {
  return kind === 'info' || kind === 'mention'
}

/**
 * Risk shown for an item. An approval without a sandbox verdict is medium when repeatable and high otherwise.
 * @param item - Inbox item.
 * @returns the risk of an approval, or undefined for other kinds.
 */
export function riskOf(item: InboxEntity): InboxRisk | undefined {
  if (item.kind !== 'approval') return undefined
  return item.risk?.level ?? (item.repeatable ? 'medium' : 'high')
}

/**
 * Whether the viewer put an item in Later and its wake time has not passed.
 * @param item - Inbox item.
 * @param now - epoch milliseconds.
 * @returns true while the item waits in Later.
 */
export function isSnoozed(item: InboxEntity, now: number): boolean {
  return item.later || (item.snoozedUntil ?? 0) > now
}

/**
 * Whether an Inbox item has already been handled (resolved, allowed, denied, withdrawn, or dismissed).
 * Handles both personal acknowledgements and multi-recipient settled items uniformly.
 * @param item - Inbox item.
 * @returns true when the item belongs in the Done list.
 */
export function isInboxItemDone(item: InboxEntity): boolean {
  return item.status !== 'open' || item.dismissed
}

/**
 * The list an item belongs to now. Decided, answered, resolved, withdrawn, and dismissed items are Done; snoozed items
 * return to their list when the wake time passes.
 * @param item - Inbox item.
 * @param now - epoch milliseconds.
 * @returns the tab.
 */
export function tabOf(item: InboxEntity, now: number): InboxTab {
  if (isInboxItemDone(item)) return 'done'
  if (isSnoozed(item, now)) return 'later'
  return isAck(item.kind) ? 'updates' : 'needs'
}

/**
 * Allow scopes an approval offers. Repeatable tool approvals offer once, session, one hour, and always;
 * fresh-approval sink calls offer only once; other one-off approvals offer once and always.
 * @param item - approval item.
 * @returns the scopes in display order.
 */
export function scopesOf(item: InboxEntity): readonly AllowScope[] {
  if (item.toolCall?.freshApproval === true) return ['once']
  return item.repeatable ? ['once', 'session', 'hour', 'always'] : ['once', 'always']
}

/**
 * Label of how long an item's decision reaches.
 * @param scope - decision scope.
 * @param t - Inbox translate.
 * @returns the localized label.
 */
export function scopeLabel(scope: AllowScope, t: InboxTranslate): string {
  switch (scope) {
    case 'once': return t('thisTime')
    case 'session': return t('thisSession')
    case 'hour': return t('hour')
    case 'always': return t('alwaysCharterChange')
    default: return assertNever(scope)
  }
}

/**
 * Label of an item kind.
 * @param kind - item kind.
 * @param t - Inbox translate.
 * @returns the localized label.
 */
export function kindLabel(kind: InboxItemKind, t: InboxTranslate): string {
  switch (kind) {
    case 'approval': return t('approval')
    case 'decision': return t('decision')
    case 'review': return t('taskReview')
    case 'question': return t('agentQuestion')
    case 'failure': return t('runFailed')
    case 'info': return t('update')
    case 'mention': return t('mention')
    default: return assertNever(kind)
  }
}

/**
 * Label of a risk level.
 * @param risk - risk level.
 * @param t - Inbox translate.
 * @returns the localized label.
 */
export function riskLabel(risk: InboxRisk, t: InboxTranslate): string {
  switch (risk) {
    case 'low': return t('lowRisk')
    case 'medium': return t('mediumRisk')
    case 'high': return t('highRisk')
    default: return assertNever(risk)
  }
}

/** Badge tone of a risk level. */
export const RISK_TONE: Readonly<Record<InboxRisk, 'success' | 'warning' | 'danger'>> = { low: 'success', medium: 'warning', high: 'danger' }

/**
 * Age of a timestamp.
 * @param at - epoch milliseconds of the event.
 * @param now - epoch milliseconds.
 * @param t - Inbox translate.
 * @returns "just now", "3 min ago", "2 h ago", or "4 d ago".
 */
export function agoLabel(at: number, now: number, t: InboxTranslate): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return t('justNow')
  if (minutes < 60) return t('minAgo', { minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('hAgo', { hours })
  const days = Math.floor(hours / 24)
  return t('dAgo', { days })
}

/** One snooze choice: a label and the epoch milliseconds the item returns. */
export interface SnoozePreset {
  readonly id: string
  readonly label: string
  readonly until: number
}

/**
 * Snooze choices counted from `now` in local time: one hour, later today, tomorrow morning, and next Monday morning.
 * Later today is offered only while 16:00 is more than 30 minutes away.
 * @param now - epoch milliseconds.
 * @param t - Inbox translate.
 * @returns the presets in time order.
 */
export function snoozePresets(now: number, t: InboxTranslate): readonly SnoozePreset[] {
  const at = (days: number, hour: number): number => {
    const date = new Date(now)
    date.setDate(date.getDate() + days)
    date.setHours(hour, 0, 0, 0)
    return date.getTime()
  }
  const toMonday = ((8 - new Date(now).getDay()) % 7) || 7
  const presets: SnoozePreset[] = [{ id: 'hour', label: t('inHour'), until: now + 3_600_000 }]
  if (at(0, 16) - now > 1_800_000) presets.push({ id: 'today', label: t('today'), until: at(0, 16) })
  presets.push({ id: 'tomorrow', label: t('tomorrow'), until: at(1, 9) })
  presets.push({ id: 'monday', label: t('nextMonday'), until: at(toMonday, 9) })
  return presets
}

function assertNever(value: never): never {
  throw new Error(`unhandled Inbox value: ${String(value)}`)
}
