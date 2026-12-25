/**
 * Fixed model-facing frame for a delivered bus envelope.
 * @module @moonweaveai/orsus-experimental-agent-bus/frame
 */

import type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import type { BusEnvelope } from './types.ts'

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /**
     * An envelope delivered into a resident work thread.
     * The service writes every field; historical readers keep unknown kinds.
     */
    bus_envelope: {
      readonly kind: 'bus_envelope'
      readonly envelopeId: string
      readonly threadId: string
      readonly act: string
      readonly sender: string
      /** The sender's taint when it was sent; an absent stamp reads as `untrusted`. */
      readonly trust?: 'internal' | 'untrusted'
    }
  }
}

/** Source stored on the delivered `user/message`. */
export interface BusEnvelopeSource {
  readonly kind: 'bus_envelope'
  readonly envelopeId: string
  readonly threadId: string
  readonly act: string
  readonly sender: string
  readonly trust?: 'internal' | 'untrusted'
}

/**
 * Stable key for a member, used for pair limits and the message source.
 * @param member - resident or human.
 * @returns `agent:<id>` or `human:<principal>`.
 */
export function memberKey(member: MemberRef): string {
  return member.kind === 'human' ? `human:${member.principal}` : `agent:${member.resident}`
}

/**
 * Drop duplicate members, keeping the first.
 * @param members - residents and humans in caller order.
 * @returns the members with later repeats of a {@link memberKey} removed.
 */
export function dedupeMembers(members: readonly MemberRef[]): MemberRef[] {
  const seen = new Set<string>()
  const out: MemberRef[] = []
  for (const member of members) {
    const key = memberKey(member)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(member)
  }
  return out
}

/**
 * JSON object form of a member, safe to place in a frame.
 * @param member - resident or human.
 * @returns only the member's public identity fields.
 */
export function publicMember(member: MemberRef): { kind: 'human'; principal: string } | { kind: 'agent'; resident: string } {
  return member.kind === 'human'
    ? { kind: 'human', principal: member.principal }
    : { kind: 'agent', resident: member.resident }
}

/**
 * JSON string escapes for every UTF-16 unit of one matched character.
 * @param character - one matched code point.
 * @returns one `\uXXXX` escape per code unit.
 */
export function unicodeEscape(character: string): string {
  return character.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')
}

/**
 * Keep one JSON value on a single frame line, including line and direction controls.
 * @param value - JSON-serializable value.
 * @returns single-line JSON that `JSON.parse` restores to the same value.
 */
export function frameJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\p{Cf}]/gu, unicodeEscape)
}

/**
 * Render the fixed frame. The labels name the sender, act, thread, and references.
 * @param envelope - envelope being delivered.
 * @returns the model-facing text block.
 */
export function frameEnvelope(envelope: Pick<BusEnvelope, 'from' | 'act' | 'threadId' | 'refs' | 'deadline' | 'priority' | 'content' | 'hop'>): string {
  return [
    '[BUS ENVELOPE]',
    `sender_json: ${frameJson(publicMember(envelope.from))}`,
    `act: ${envelope.act}`,
    `thread: ${envelope.threadId}`,
    `references_json: ${frameJson(envelope.refs)}`,
    `deadline_json: ${frameJson(envelope.deadline ?? null)}`,
    `priority_json: ${frameJson(envelope.priority ?? null)}`,
    `hop: ${envelope.hop}`,
    `content_json: ${frameJson(envelope.content)}`,
  ].join('\n')
}

/** Longest Inbox title taken from a message, in characters. */
const INBOX_TITLE_MAX = 120

/**
 * Words of an envelope for a person's Inbox. The frame of {@link frameEnvelope} is for agents only.
 * @param envelope - envelope being delivered.
 * @returns the first line as the title; the body holds what the title leaves out, the deadline and the references.
 */
export function inboxWords(envelope: Pick<BusEnvelope, 'content' | 'deadline' | 'refs'>): { title: string; body: string } {
  // Direction overrides could make a title read as something its sender did not write.
  const text = envelope.content.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  const first = Array.from(text.replace(/\n.*$/s, ''))
  const title = first.length > INBOX_TITLE_MAX ? `${first.slice(0, INBOX_TITLE_MAX - 1).join('')}…` : first.join('')
  return {
    title,
    body: [
      ...title === text ? [] : [text],
      ...envelope.deadline === undefined ? [] : [`Due: ${envelope.deadline}`],
      ...envelope.refs.length === 0 ? [] : [`Refers to: ${envelope.refs.map(ref => `${ref.kind} ${ref.id}`).join(', ')}`],
    ].join('\n\n'),
  }
}

/**
 * Source fields for a delivered envelope. `sender` is {@link memberKey}.
 * @param envelope - envelope being delivered.
 * @returns the `bus_envelope` source.
 */
export function envelopeSource(envelope: Pick<BusEnvelope, 'id' | 'threadId' | 'act' | 'from' | 'trust'>): BusEnvelopeSource {
  return {
    kind: 'bus_envelope',
    envelopeId: envelope.id,
    threadId: envelope.threadId,
    act: envelope.act,
    sender: memberKey(envelope.from),
    ...envelope.trust === undefined ? {} : { trust: envelope.trust },
  }
}
