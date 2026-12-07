/** Pure helpers of the Messages page: people lookup, conversation naming, grouping of messages and reactions. */

import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { GroupEntity, GroupSection, MessageEntity, PersonEntity } from './entities.ts'

/** Largest number of members a group can hold. */
export const MAX_MEMBERS = 6

/** Rail sections in display order. */
export const SECTIONS: readonly GroupSection[] = ['needs', 'pinned', 'groups', 'direct', 'hidden']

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
}

/**
 * Build a person lookup.
 * @param people - cached `person` entities.
 * @returns the lookup.
 */
export function createDirectory(people: readonly PersonEntity[]): Directory {
  lab.syncAgentLooks(people as readonly (PersonEntity & { readonly avatar?: string })[])
  const byId = new Map<string, PersonEntity>(people.map(person => [person.id, person]))
  return {
    person: id => byId.get(id),
    name: id => byId.get(id)?.name ?? id,
    human: id => byId.get(id)?.kind === 'human',
    all: people,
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
 * List the reactions of a message in emoji order.
 * @param message - the message.
 * @returns each emoji with the person ids that used it; emoji nobody uses are omitted.
 */
export function reactionsOf(message: MessageEntity): [string, readonly string[]][] {
  return Object.entries(message.rx).filter(([, ids]) => ids.length > 0)
}
