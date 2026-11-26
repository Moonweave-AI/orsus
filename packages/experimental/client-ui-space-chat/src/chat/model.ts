/** Pure chat model: short times, mention rendering, delivery summary, and failure messages. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { SpaceChatKey, NS } from './locales.ts'
import type { ChatDeliveryView, ChatMemberView } from './types.ts'

/** Translate in the chat namespace. */
export type SpaceChatTranslate = TranslateNS<typeof NS>

const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DAY_CLOCK: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/**
 * Format an epoch-millisecond instant for a message header.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param dayEpochMs - the page's generated instant; times on that local day omit the date.
 * @returns hour and minute on the same local day, otherwise month, day, hour, and minute.
 */
export function formatTime(epochMs: number, dayEpochMs: number): string {
  const left = new Date(epochMs)
  const right = new Date(dayEpochMs)
  const sameDay = left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate()
  return left.toLocaleString(undefined, sameDay ? CLOCK : DAY_CLOCK)
}

/**
 * Format a later instant, such as the end of quiet hours.
 * @param epochMs - milliseconds since the Unix epoch.
 * @returns month, day, hour, and minute in the viewer's locale and time zone.
 */
export function formatDayTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString(undefined, DAY_CLOCK)
}

/** A translated notice: dictionary key and its placeholders. */
export interface Notice {
  /** Dictionary key. */
  readonly key: SpaceChatKey
  /** Placeholder values. */
  readonly params?: Readonly<Record<string, string>>
}

const REJECT_CODES = [
  'channel-not-found', 'message-not-found', 'not-member', 'actor-not-human', 'not-projection', 'task-store-required',
  'task-owner-seam', 'space-mismatch', 'content-invalid', 'thread-frozen', 'thread-closed', 'freeze-forbidden',
  'not-participant', 'recipient-empty', 'pair-rate', 'budget-frozen', 'loop-frozen', 'escalation-unavailable', 'circle-empty',
  'run-unavailable', 'no-channel-supervisor',
] as const

function rejectKey(code: string): SpaceChatKey | undefined {
  return (REJECT_CODES as readonly string[]).includes(code) ? `reject.${code as (typeof REJECT_CODES)[number]}` : undefined
}

/**
 * Map a failed call to a plain notice. A refusal from the chat service or the bus keeps its own code so the member
 * sees why; an unknown refusal code is shown as the code.
 * @param error - the failure the controller reported.
 * @returns the notice to show in place.
 */
export function failureNotice(error: RemoteFailure): Notice {
  if (error.code === 'space-chat/unauthenticated') return { key: 'error.unauthenticated' }
  if (error.code === 'space-chat/invalid-request') return { key: 'error.invalid' }
  if (error.code === 'space-chat/rejected') {
    const key = rejectKey(error.details.code)
    return key === undefined ? { key: 'error.rejected', params: { code: error.details.code } } : { key }
  }
  return { key: 'error.generic' }
}

const SKIP_REASONS = [
  'invalid-event', 'no-route', 'duplicate', 'cooldown', 'daily-cap', 'token-cap', 'concurrency-limit', 'paused',
  'triage-noop', 'deferred', 'duties-unavailable', 'lifecycle', 'autonomy-cap', 'admission-hook', 'unavailable',
] as const

/**
 * Dictionary key that explains a skipped delivery.
 * @param reason - duty drop reason, `deferred`, or `duties-unavailable`.
 * @returns the matching key, or the generic skipped key for an unknown reason.
 */
export function skipKey(reason: string): SpaceChatKey {
  return (SKIP_REASONS as readonly string[]).includes(reason) ? `skip.${reason as (typeof SKIP_REASONS)[number]}` : 'skip.other'
}

/** Delivery results counted by status. */
export interface DeliveryTally {
  /** Residents whose thread received the message. */
  readonly delivered: number
  /** Residents deliberately not delivered to. */
  readonly skipped: number
  /** Residents whose delivery failed. */
  readonly failed: number
}

/**
 * Count delivery results by status.
 * @param deliveries - one result per target resident.
 * @returns how many were delivered, skipped, and failed.
 */
export function tally(deliveries: readonly ChatDeliveryView[]): DeliveryTally {
  const count = (status: ChatDeliveryView['status']): number => deliveries.filter(delivery => delivery.status === status).length
  return { delivered: count('delivered'), skipped: count('skipped'), failed: count('failed') }
}

/** A run of message text; a mention run is shown as the resident's name. */
export interface MentionRun {
  /** Text to show. */
  readonly text: string
  /** Whether the run is a resolved mention. */
  readonly mention: boolean
}

const MENTION = /@agent:(\S+)/g

/**
 * Split message text into plain runs and mentions, replacing a mention of a known resident with its name.
 * @param content - message text.
 * @param members - channel members, used to resolve resident names.
 * @returns runs in order; a mention run carries the display text.
 */
export function mentionRuns(content: string, members: readonly ChatMemberView[]): readonly MentionRun[] {
  const runs: MentionRun[] = []
  let last = 0
  for (const match of content.matchAll(MENTION)) {
    const resident = members.find(member => member.kind === 'agent' && member.id === match[1])
    if (resident === undefined) continue
    if (match.index > last) runs.push({ text: content.slice(last, match.index), mention: false })
    runs.push({ text: `@${resident.name}`, mention: true })
    last = match.index + match[0].length
  }
  if (last < content.length) runs.push({ text: content.slice(last), mention: false })
  return runs
}

/**
 * Insert a mention token at a caret position, padded with spaces where the neighbors need them.
 * @param text - current draft.
 * @param caret - selection start and end offsets.
 * @param residentId - resident to mention.
 * @returns the new draft and the caret offset after the token.
 */
export function insertMention(
  text: string,
  caret: { readonly start: number; readonly end: number },
  residentId: string,
): { readonly text: string; readonly caret: number } {
  const before = text.slice(0, caret.start)
  const after = text.slice(caret.end)
  const lead = before === '' || /\s$/.test(before) ? '' : ' '
  const token = `${lead}@agent:${residentId} `
  return { text: `${before}${token}${after}`, caret: before.length + token.length }
}
