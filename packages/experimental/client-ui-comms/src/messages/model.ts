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

const EVERYONE = /(?:^|(?<=[\s(（【「『,，.。!！?？:：;；]))@(?:everyone|all|所有人|全员|全体成员)(?=$|[\s)）】」』,，.。!！?？:：;；])/iu

/** A member a draft can address. */
export interface Addressable {
  readonly id: string
  readonly name: string
}

/** Whom a draft of a group message will reach. */
export type DraftRecipients = { readonly kind: 'all' } | { readonly kind: 'agents'; readonly ids: readonly string[] }

/**
 * Whole-word matches of member names in a text, in order of appearance; a longer name claims its span first. As on
 * the Host, a second agent of a named family ("Test A" and B) is also found by its last word alone.
 * @param text - text to search.
 * @param people - members to look for.
 * @param prefix - text each name follows, `@` for mentions.
 * @returns the member ids.
 */
function namesIn(text: string, people: readonly Addressable[], prefix: '' | '@'): string[] {
  let rest = text
  const hits: { id: string; index: number }[] = []
  const take = (id: string, word: string, flags: string): void => {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const bounded = /^[@A-Za-z0-9._\-\s]+$/u.test(word) ? `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])` : escaped
    const match = new RegExp(bounded, flags).exec(rest)
    if (match === null) return
    hits.push({ id, index: match.index })
    rest = rest.slice(0, match.index) + ' '.repeat(match[0].length) + rest.slice(match.index + match[0].length)
  }
  const named = people.filter(person => person.name.trim() !== '')
  for (const person of [...named].sort((a, b) => b.name.length - a.name.length)) {
    take(person.id, `${prefix}${person.name.trim()}`, 'iu')
  }
  if (prefix === '' && hits.length > 0) {
    const family = (name: string) => {
      const words = name.trim().split(/\s+/u)
      return words.length < 2 ? undefined : { head: words.slice(0, -1).join(' ').toLowerCase(), last: words.at(-1) as string }
    }
    const heads = new Set(hits.flatMap(hit => family(named.find(person => person.id === hit.id)?.name ?? '')?.head ?? []))
    const related = named.flatMap((person) => {
      const parts = family(person.name)
      return parts !== undefined && heads.has(parts.head) ? [{ id: person.id, last: parts.last }] : []
    })
    for (const { id, last } of related) {
      const unique = related.filter(other => other.last.toLowerCase() === last.toLowerCase()).length === 1
      if (unique && !hits.some(hit => hit.id === id)) take(id, last, 'u')
    }
  }
  return hits.sort((a, b) => a.index - b.index).map(hit => hit.id)
}

/**
 * Whom a group message will reach, by the Host's routing: mentions and the chosen agent first, then the whole room,
 * then an agent named in the text, then the Host's next recipients.
 * @param draft - message text, members picked from the mention list, the chosen agent, active agents and other
 * members, and the Host's next recipients.
 * @returns the recipients; an empty list when the message reaches no agent.
 */
export function draftRecipients(draft: {
  readonly text: string
  readonly picked: readonly string[]
  readonly chosen?: string | undefined
  readonly agents: readonly Addressable[]
  readonly humans: readonly Addressable[]
  readonly next: readonly string[]
}): DraftRecipients {
  const plain = draft.text.replace(/```[\s\S]*?```|`[^`\r\n]+`|^[ \t]*>.*$/gmu, ' ')
  const pickedAgents = draft.picked.filter(id => draft.agents.some(agent => agent.id === id))
  const route = pickedAgents.length > 0 ? pickedAgents : draft.chosen === undefined ? [] : [draft.chosen]
  const combined = [...new Set([...namesIn(plain, draft.agents, '@'), ...route])]
  const person = draft.picked.some(id => draft.humans.some(human => human.id === id))
    || namesIn(plain, draft.humans, '@').length > 0
  // A person mentioned beside agents asks exactly those agents, whatever else the text says.
  if (person && combined.length > 0) return { kind: 'agents', ids: combined }
  if (EVERYONE.test(plain)) return { kind: 'all' }
  if (combined.length > 0) return { kind: 'agents', ids: combined }
  if (person) return { kind: 'agents', ids: [] }
  const named = namesIn(draft.text, draft.agents, '')[0]
  if (named !== undefined) return { kind: 'agents', ids: [named] }
  return draft.next.length > 1 ? { kind: 'all' } : { kind: 'agents', ids: draft.next }
}
