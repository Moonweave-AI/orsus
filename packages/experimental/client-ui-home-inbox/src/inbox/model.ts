/** Inbox view model: tabs, risk, scope choices, snooze presets, and relative-time labels derived from `inbox` entities. */

import { toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import {
  isRuntimePermissionItem, scopesOf, type AllowScope,
} from '@moonweaveai/orsus-client-ui-approval/client'
import type { InboxActivity } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { InboxEntity } from './kinds.ts'
import type { CommsInboxKey, NS } from './locales.ts'
import { isAck, isInboxItemDone, isSnoozed, requestOf, tabOf, type InboxTab } from './priority.ts'
import { requestWords, withSandboxWords, wordedText } from './request.ts'

export { isRuntimePermissionItem, scopesOf, type AllowScope }
export { isAck, isInboxItemDone, isSnoozed, tabOf, type InboxTab }

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Inbox page copy. */
    'comms-inbox': CommsInboxKey
  }
}

/** Translate in the Inbox namespace. */
export type InboxTranslate = TranslateNS<typeof NS>

/** Kind of an Inbox item. */
export type InboxItemKind = InboxEntity['kind']

/** The four workspace domains surfaced in Inbox: Tasks, Projects, Goals, and Calendar. */
export type InboxCategory = 'task' | 'project' | 'goal' | 'calendar'

/** Ordered Inbox domain categories shown as filter pills. */
export const INBOX_CATEGORIES: readonly InboxCategory[] = ['task', 'project', 'goal', 'calendar']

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
  /** One answer per question; required when the item asks several questions. */
  readonly answers?: readonly InboxQuestionAnswer[] | undefined
}

/** The member's answer to one question of an item. */
export interface InboxQuestionAnswer {
  readonly id: string
  /** Labels of the chosen options. */
  readonly selected: readonly string[]
  /** Free-text reply. */
  readonly text?: string | undefined
}

/**
 * An answer as input of the `answerInbox` action, without absent fields.
 * @param answer - the member's answer.
 * @returns JSON fields next to the item id.
 */
export function answerFields(answer: InboxAnswer): {
  text?: string
  choice?: string
  answers?: { id: string; selected: string[]; text?: string }[]
} {
  const { text, choice, answers } = answer
  return {
    ...(text === undefined ? {} : { text }),
    ...(choice === undefined ? {} : { choice }),
    ...(answers === undefined ? {} : {
      answers: answers.map(entry => ({
        id: entry.id, selected: [...entry.selected], ...(entry.text === undefined ? {} : { text: entry.text }),
      })),
    }),
  }
}

/**
 * Whether a question item needs an answer form: one text or one option cannot answer it.
 * @param questions - questions of the item.
 * @returns true for several questions, or a question that allows several options.
 */
export function needsAnswerForm(questions: readonly { readonly multiSelect?: boolean }[] | undefined): boolean {
  return questions !== undefined && (questions.length > 1 || questions[0]?.multiSelect === true)
}

/** Item kinds in the order the filter row lists them. */
export const INBOX_KINDS: readonly InboxItemKind[] = ['approval', 'decision', 'review', 'question', 'failure', 'mention', 'info']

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
 * Localized label of one Inbox domain category.
 * @param category - domain category.
 * @param t - Inbox translate.
 * @returns localized category name.
 */
export function categoryLabel(category: InboxCategory, t: InboxTranslate): string {
  switch (category) {
    case 'task': return t('categoryTask')
    case 'project': return t('categoryProject')
    case 'goal': return t('categoryGoal')
    case 'calendar': return t('categoryCalendar')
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
 * Risk shown for an item. An approval without a sandbox verdict is medium when repeatable and high otherwise.
 * @param item - Inbox item.
 * @returns the risk of an approval, or undefined for other kinds.
 */
export function riskOf(item: InboxEntity): InboxRisk | undefined {
  return item.kind === 'approval' ? approvalRisk(item) : undefined
}

/**
 * Risk of an approval request. Without a sandbox verdict it is medium when repeatable and high otherwise.
 * @param item - Inbox item that waits for a decision.
 * @returns the risk.
 */
export function approvalRisk(item: InboxEntity): InboxRisk {
  return item.risk?.level ?? (item.repeatable ? 'medium' : 'high')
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

/** Epoch milliseconds of `hour`:00 on the local day `days` after `now`. */
function localHour(now: number, days: number, hour: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + days)
  date.setHours(hour, 0, 0, 0)
  return date.getTime()
}

/**
 * The first upcoming daytime reminder, which the H shortcut uses: today at 16:00 while it is more than 30 minutes away,
 * otherwise tomorrow at 09:00.
 * @param now - epoch milliseconds.
 * @returns epoch milliseconds of the reminder.
 */
export function nextReminder(now: number): number {
  const today = localHour(now, 0, 16)
  return today - now > 1_800_000 ? today : localHour(now, 1, 9)
}

/**
 * The next day's morning reminder.
 * @param now - epoch milliseconds.
 * @returns 09:00 local time on the day after `now`.
 */
export function tomorrowMorning(now: number): number {
  return localHour(now, 1, 9)
}

/**
 * Snooze choices counted from `now` in local time: one hour, later today, tomorrow morning, and next Monday morning.
 * Later today is offered only while 16:00 is more than 30 minutes away.
 * @param now - epoch milliseconds.
 * @param t - Inbox translate.
 * @returns the presets in time order.
 */
export function snoozePresets(now: number, t: InboxTranslate): readonly SnoozePreset[] {
  const toMonday = ((8 - new Date(now).getDay()) % 7) || 7
  const presets: SnoozePreset[] = [{ id: 'hour', label: t('inHour'), until: now + 3_600_000 }]
  if (localHour(now, 0, 16) - now > 1_800_000) presets.push({ id: 'today', label: t('today'), until: localHour(now, 0, 16) })
  presets.push({ id: 'tomorrow', label: t('tomorrow'), until: tomorrowMorning(now) })
  presets.push({ id: 'monday', label: t('nextMonday'), until: localHour(now, toMonday, 9) })
  return presets
}

/**
 * Date and time of a reminder, as the list and the confirmation show it.
 * @param at - epoch milliseconds.
 * @param locale - active UI locale when available.
 * @returns month, day, hour, and minute on a 24-hour clock.
 */
export function reminderLabel(at: number, locale: string | undefined): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
}

function assertNever(value: never): never {
  throw new Error(`unhandled Inbox value: ${String(value)}`)
}

type ActivityStatus = 'backlog' | 'todo' | 'progress' | 'review' | 'done' | 'canceled' | 'active' | 'archived' | 'planned' | 'running' | 'blocked'
const ACTIVITY_STATUS: ReadonlySet<string> = new Set<ActivityStatus>([
  'backlog', 'todo', 'progress', 'review', 'done', 'canceled', 'active', 'archived', 'planned', 'running', 'blocked',
])
const isActivityStatus = (value: string): value is ActivityStatus => ACTIVITY_STATUS.has(value)

/**
 * Title of a host notice in the reader's language.
 * @param activity - structured content of the notice.
 * @param t - Inbox translate.
 * @returns the localized title.
 */
export function activityTitle(activity: InboxActivity, t: InboxTranslate): string {
  const { verb, actor } = activity
  if (verb === 'waveGate') return t('wave.gateTitle', { name: actor })
  if (verb === 'waveReview' || verb === 'waveRequest') return t('wave.confirmTitle', { name: actor })
  return t('activityTitle', { verb: t(`activity.${activity.verb}`), title: recordTitle(activity, t) })
}

/** Title of the changed record; only a Session is stored without one. */
function recordTitle(activity: InboxActivity, t: InboxTranslate): string {
  return activity.title === '' ? t('untitledSession') : activity.title
}

/** Localized body of a host notice: who did what, then the stored values it repeats. */
function activityBody(activity: InboxActivity, t: InboxTranslate): string {
  const { verb, actor, title, meta } = activity
  if (verb === 'waveGate' || verb === 'waveReview' || verb === 'waveRequest') {
    const prompt = verb === 'waveGate'
      ? t('wave.gatePrompt', { request: title })
      : verb === 'waveReview' ? t('wave.reviewPrompt', { names: title }) : title
    const lines = (activity.slices ?? []).map(({ who, summary, state }) => state === undefined
      ? `- ${who}: ${summary}`
      : `- ${who} (${t(`wave.${state}`)}): ${summary || t(`wave.${state}`)}`)
    const done = lines.length === 0 ? '' : `\n\n${t('wave.completed')}\n${lines.join('\n')}`
    return `@${actor} ${prompt}${done}`
  }
  const health = meta?.health
  const status = meta?.status
  const facts = [
    health === undefined ? undefined : t('activityHealth', {
      value: health === 'on' || health === 'risk' || health === 'off' ? t(`activityHealth.${health}`) : health,
    }),
    status === undefined ? undefined : t('activityStatus', { value: isActivityStatus(status) ? t(`activityStatus.${status}`) : status }),
    meta?.priority === undefined ? undefined : t('activityPriority', { value: meta.priority }),
    meta?.summary,
  ].filter(part => part !== undefined)
  const line = t('activityLine', { actor, verb: t(`activity.${verb}`), title: recordTitle(activity, t) })
  return facts.length > 0 ? `${line}\n${facts.join(' · ')}` : line
}

/**
 * An item with host-written title and body in the reader's language: notices with an activity and tool approvals.
 * Workspace requests are worded from their keys, the sandbox note from its mode. Other items keep their stored text.
 * @param stored - Inbox item.
 * @param t - Inbox translate.
 * @param nameOf - name of a person or agent id, when the page can resolve it.
 * @returns the item to show.
 */
export function localizedItem(
  stored: InboxEntity, t: InboxTranslate, nameOf?: (id: string) => string | undefined,
): InboxEntity {
  const item = withSandboxWords(stored, t)
  const { activity, toolCall } = item
  if (activity !== undefined) return { ...item, title: activityTitle(activity, t), body: activityBody(activity, t) }
  const request = requestOf(item.title, item.request)
  if (request !== undefined) {
    const { title, detail } = requestWords(request, t, nameOf)
    // The stored consequence and capability of a request are keys and tool names, so neither is shown.
    const { consequence: _note, capability: _tool, ...rest } = item
    return { ...rest, request, title, body: detail ?? '', ...detail === undefined ? {} : { consequence: detail } }
  }
  const worded = wordedText(item.wording?.title, t)
  if (worded !== undefined) return { ...item, title: worded, body: wordedText(item.wording?.body, t) ?? item.body }
  if (toolCall === undefined || item.title !== `Approve ${toolCall.toolName}`) return item
  const wire = toolCall.toolName
  const tool = toolDisplayName(wire)
  return {
    ...item,
    title: t('approveTool', { tool }),
    body: item.body === `Tool '${wire}' needs approval.` ? t('toolNeedsApproval', { tool }) : item.body,
  }
}
