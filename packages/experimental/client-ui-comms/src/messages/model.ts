/** Pure helpers of the Messages page: people lookup, conversation naming, grouping of messages and reactions. */

import type { CliMentionRow } from '@moonweaveai/orsus-client-ui-conversation/client'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { GroupEntity, GroupSection, MessageEntity, PersonEntity } from './entities.ts'
import type { MessagesT } from './types.ts'

/** Largest number of members a group can hold. */
export const MAX_MEMBERS = 6

/** Rail sections in display order. */
export const SECTIONS: readonly GroupSection[] = ['needs', 'pinned', 'groups', 'direct', 'hidden']

/**
 * Conversations of one rail section, newest activity first.
 * @param groups - conversations to pick from.
 * @param section - rail section.
 * @param lastByConv - latest message of each conversation.
 * @returns the section's conversations in the order the rail lists them.
 */
export function inSection(
  groups: readonly GroupEntity[], section: GroupSection, lastByConv: ReadonlyMap<string, MessageEntity>,
): GroupEntity[] {
  return groups.filter(group => group.sec === section)
    .toSorted((a, b) => (lastByConv.get(b.id)?.at ?? 0) - (lastByConv.get(a.id)?.at ?? 0))
}

/** Emoji offered by the reaction picker. */
export const EMOJI: readonly string[] = [
  '\u{1F44D}', '\u2705', '\u{1F440}', '\u{1F389}', '\u2764\uFE0F', '\u{1F64F}', '\u2753', '\u{1F680}',
]

/** Person lookup over the cached `person` entities. */
export interface Directory {
  /** @returns the person with this id, if cached. */
  readonly person: (id: string) => PersonEntity | undefined
  /** @returns the display name, or the id itself for an unknown person. */
  readonly name: (id: string) => string
  /** @returns true for a human member. */
  readonly human: (id: string) => boolean
  /** All cached people. */
  readonly all: readonly PersonEntity[]
  /** CLI agents a message can name with `@`; they are programs, not members. */
  readonly cli: readonly CliMentionRow[]
}

/**
 * Build a person lookup.
 * @param people - cached `person` entities.
 * @param cli - CLI agents a message can name.
 * @returns the lookup.
 */
export function createDirectory(people: readonly PersonEntity[], cli: readonly CliMentionRow[] = []): Directory {
  kit.syncAgentLooks(people as readonly (PersonEntity & { readonly avatar?: string })[])
  const byId = new Map<string, PersonEntity>(people.map(person => [person.id, person]))
  return {
    person: id => byId.get(id),
    name: id => byId.get(id)?.name ?? id,
    human: id => byId.get(id)?.kind === 'human',
    all: people,
    cli,
  }
}

/**
 * Find the other side of a direct message.
 * @param group - the conversation.
 * @param self - person id of the viewer.
 * @returns the peer id, or undefined for a group.
 */
export function dmPeer(group: GroupEntity, self: string): string | undefined {
  return group.kind === 'dm' ? group.members.find(id => id !== self) ?? group.members[0] : undefined
}

/**
 * Find the agent that answers a group message that names no one.
 * @param group - the conversation.
 * @returns the lead agent id, or the first member.
 */
export function leadOf(group: GroupEntity): string {
  return group.lead ?? group.members[0] ?? ''
}

/**
 * Top-level messages of one conversation, oldest first.
 * @param all - every cached message.
 * @param conv - conversation id.
 * @returns messages that are not thread replies.
 */
export function topLevel(all: readonly MessageEntity[], conv: string): MessageEntity[] {
  return all.filter(message => message.conv === conv && message.replyTo === undefined).sort((a, b) => a.at - b.at)
}

/**
 * Replies of one message, oldest first.
 * @param all - every cached message.
 * @param id - the parent message id.
 * @returns the thread replies.
 */
export function repliesOf(all: readonly MessageEntity[], id: string): MessageEntity[] {
  return all.filter(message => message.replyTo === id).sort((a, b) => a.at - b.at)
}

/**
 * Format an epoch time as 24-hour hours and minutes.
 * @param at - epoch milliseconds.
 * @returns the clock text.
 */
export function hhmm(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * Local calendar day identifier (`YYYY-MM-DD`) of an epoch time.
 * @param at - epoch milliseconds.
 * @returns the local calendar day key.
 */
export function dayKey(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * Date divider text for one message timestamp: Today, Yesterday, or the calendar date.
 * @param t - Messages translator.
 * @param at - epoch milliseconds of the message.
 * @param now - reference epoch milliseconds.
 * @returns the localized divider text.
 */
export function dayLabel(t: MessagesT, at: number, now = Date.now()): string {
  const target = new Date(at)
  const today = new Date(now)
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const targetStart = new Date(target.getFullYear(), target.getMonth(), target.getDate())
  const diffDays = Math.round((todayStart.getTime() - targetStart.getTime()) / 86_400_000)
  if (diffDays === 0) return t('today')
  if (diffDays === 1) return t('yesterday')
  return target.toLocaleDateString(undefined, target.getFullYear() === today.getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' })
}

/**
 * List the reactions of a message in emoji order.
 * @param message - the message.
 * @returns each emoji with the person ids that used it; emoji nobody uses are omitted.
 */
export function reactionsOf(message: MessageEntity): [string, readonly string[]][] {
  return Object.entries(message.rx).filter(([, ids]) => ids.length > 0)
}

/**
 * Read a text field the people provider adds to a person entity.
 * @param person - the cached person, if any.
 * @param field - `title` (role), `model`, or `computer` (state of the agent's own computer).
 * @returns the trimmed text, or an empty string when the provider gave none.
 */
export function personText(person: PersonEntity | undefined, field: 'title' | 'model' | 'computer'): string {
  const value: unknown = person === undefined ? undefined : Reflect.get(person, field)
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Choose the conversation `#/messages` opens without a chosen one: the most recently active unpinned group that needs no
 * answer, otherwise the first conversation in rail order. A hidden conversation is never chosen.
 * @param groups - the member's conversations, hidden ones included.
 * @param lastByConv - newest top-level message of each conversation.
 * @returns the conversation, or undefined when there is none.
 */
export function defaultConversation(
  groups: readonly GroupEntity[], lastByConv: ReadonlyMap<string, MessageEntity>,
): GroupEntity | undefined {
  const at = (group: GroupEntity): number => lastByConv.get(group.id)?.at ?? 0
  let recent: GroupEntity | undefined
  for (const group of groups) {
    if (group.sec === 'groups' && (recent === undefined || at(group) > at(recent))) recent = group
  }
  return recent ?? SECTIONS.filter(section => section !== 'hidden').flatMap(section => groups.filter(group => group.sec === section))[0]
}

/**
 * Whether the viewer left this group, which leaves only the past messages to read.
 * @param group - one conversation.
 * @param self - viewer person id.
 * @returns true once the viewer is among those who left and no longer a member.
 */
export function hasLeft(group: GroupEntity, self: string): boolean {
  return !group.members.includes(self) && group.left.includes(self)
}

/**
 * Whether agents are still exchanging in a handoff, so it is listed and can be stopped.
 * @param handoff - one handoff of a group.
 * @returns true while it is asking, waiting on a member or working.
 */
export function isOpenHandoff(handoff: { readonly state: string }): boolean {
  return handoff.state === 'asking' || handoff.state === 'needs-you' || handoff.state === 'working'
}

/**
 * Format a count of members or agents, using the singular dictionary text for exactly one.
 * @param t - Messages translator.
 * @param phrase - dictionary key of the plural text.
 * @param count - number of members or agents.
 * @returns the localized text.
 */
export function countText(t: MessagesT, phrase: 'count.agents' | 'count.members', count: number): string {
  return t(count === 1 ? `${phrase}.one` : phrase, { count })
}

/**
 * Filter cleared messages in both the rail and conversation, retaining newer replies as standalone messages.
 * @param items - cached messages.
 * @param groups - conversations with the current member's preferences.
 * @returns messages visible after the last clear.
 */
export function visibleMessages(items: readonly MessageEntity[], groups: readonly GroupEntity[]): readonly MessageEntity[] {
  const cuts = new Map(groups.flatMap(group => group.clearedThrough === undefined
    ? []
    : [[String(group.id), group.clearedThrough] as const]))
  const removed = new Set(groups.flatMap(group => group.removed ?? []))
  if (cuts.size === 0 && removed.size === 0) return items
  const visible = items.filter((message) => {
    if (removed.has(message.id)) return false
    const cut = cuts.get(message.conv)
    return cut === undefined || message.at > cut.at || (message.at === cut.at && message.id.localeCompare(cut.id) > 0)
  })
  const ids = new Set<string>(visible.map(message => message.id))
  return visible.map((message) => {
    if (!cuts.has(message.conv) || message.replyTo === undefined || ids.has(message.replyTo)) return message
    const { replyTo: _replyTo, ...standalone } = message
    return standalone
  })
}
