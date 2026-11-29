/** Pure chat model: short times, mention rendering, skip reasons, and failure messages. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { SpaceChatKey, NS } from './locales.ts'
import type { ChatAttachmentView, ChatMemberView, ChatMessageView } from './types.ts'

/** Translate in the chat namespace. */
export type SpaceChatTranslate = TranslateNS<typeof NS>

const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DAY_CLOCK: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/**
 * Format an epoch-millisecond instant for a message header.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param dayEpochMs - the page's generated instant; times on that local day omit the date.
 * @param tag - the app locale's BCP 47 tag, from the `locale.tag` dictionary entry.
 * @returns hour and minute on the same local day, otherwise month, day, hour, and minute.
 */
export function formatTime(epochMs: number, dayEpochMs: number, tag: string): string {
  const left = new Date(epochMs)
  const right = new Date(dayEpochMs)
  const sameDay = left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate()
  return left.toLocaleString(tag, sameDay ? CLOCK : DAY_CLOCK)
}

/**
 * Format a later instant, such as the end of quiet hours.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param tag - the app locale's BCP 47 tag.
 * @returns month, day, hour, and minute in the app locale and the viewer's time zone.
 */
export function formatDayTime(epochMs: number, tag: string): string {
  return new Date(epochMs).toLocaleString(tag, DAY_CLOCK)
}

/**
 * Format a count in the app locale.
 * @param value - non-negative integer.
 * @param tag - the app locale's BCP 47 tag.
 * @returns the grouped digits.
 */
export function formatCount(value: number, tag: string): string {
  return new Intl.NumberFormat(tag).format(value)
}

/**
 * Format a short list time: clock time today, otherwise month and day.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param nowMs - the page's generated instant.
 * @param tag - the app locale's BCP 47 tag.
 * @returns the label for a conversation row.
 */
export function formatRowTime(epochMs: number, nowMs: number, tag: string): string {
  const left = new Date(epochMs)
  const right = new Date(nowMs)
  const sameDay = left.toDateString() === right.toDateString()
  return left.toLocaleString(tag, sameDay ? CLOCK : { month: 'short', day: 'numeric' })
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
  'run-unavailable', 'no-channel-supervisor', 'group-invalid', 'not-group', 'members-invalid',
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

/**
 * Messages of a timeline that reply to one message, oldest first.
 * @param messages - the loaded timeline.
 * @param messageId - the replied-to message.
 * @returns the replies; a deleted reply is kept so the thread keeps its place.
 */
export function repliesTo(messages: readonly ChatMessageView[], messageId: string): readonly ChatMessageView[] {
  return messages.filter(message => message.refs.some(ref => ref.kind === 'message' && ref.id === messageId))
}

/** One file attached to a message of the loaded timeline. */
export interface RecentFile {
  /** Message that carries the file. */
  readonly message: ChatMessageView
  /** The file. */
  readonly file: ChatAttachmentView
}

/**
 * The newest files attached in a conversation.
 * @param messages - the loaded timeline, oldest first.
 * @param limit - most files to return.
 * @returns files newest first; a deleted message contributes none.
 */
export function recentFiles(messages: readonly ChatMessageView[], limit: number): readonly RecentFile[] {
  const files: RecentFile[] = []
  for (const message of messages.toReversed()) {
    if (message.deleted !== undefined) continue
    for (const file of (message.attachments ?? []).toReversed()) files.push({ message, file })
    if (files.length >= limit) break
  }
  return files.slice(0, limit)
}

/**
 * The message a working agent is answering: the newest message that delivered a run to it.
 * @param messages - the loaded timeline, oldest first.
 * @param residentId - the working agent.
 * @returns that message, when one is loaded.
 */
export function workingOn(messages: readonly ChatMessageView[], residentId: string): ChatMessageView | undefined {
  return messages.findLast(message => message.runs?.some(run => run.resident.id === residentId) === true)
}
