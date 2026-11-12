/**
 * Fixed model-facing frame for a delivered bus envelope.
 * @module @moonweaveai/dsh-experimental-agent-bus/frame
 */

import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import type { BusEnvelope } from './types.ts'

declare module '@moonweaveai/dsh-llm' {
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
}

/**
 * Stable key for a member, used for pair limits and the message source.
 * @param member - resident or human.
 * @returns `agent:<id>` or `human:<principal>`.
 */
export function memberKey(member: MemberRef): string {
  return member.kind === 'human' ? `human:${member.principal}` : `agent:${member.resident}`
}

/** JSON object form of a member, safe to place in the frame. */
function publicMember(member: MemberRef): { kind: 'human'; principal: string } | { kind: 'agent'; resident: string } {
  return member.kind === 'human'
    ? { kind: 'human', principal: member.principal }
    : { kind: 'agent', resident: member.resident }
}

/** Keep one JSON value on a single frame line, including line and direction controls. */
function frameJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\p{Cf}]/gu, character =>
    character.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''))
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

/**
 * Source fields for a delivered envelope. `sender` is {@link memberKey}.
 * @param envelope - envelope being delivered.
 * @returns the `bus_envelope` source.
 */
export function envelopeSource(envelope: Pick<BusEnvelope, 'id' | 'threadId' | 'act' | 'from'>): BusEnvelopeSource {
  return {
    kind: 'bus_envelope',
    envelopeId: envelope.id,
    threadId: envelope.threadId,
    act: envelope.act,
    sender: memberKey(envelope.from),
  }
}
