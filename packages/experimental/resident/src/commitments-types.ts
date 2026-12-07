/** Authoritative resident commitments and their evidence references. */

import type { Branded } from '@moonweaveai/cantilune-brand'
import type { ExtractionId } from '@moonweaveai/cantilune-experimental-memory'
import type { SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import type { MemberRef, ResidentId } from './types.ts'

/** Identifies one authoritative commitment. */
export type CommitmentId = Branded<'CommitmentId'>

/**
 * Brand a stored commitment id.
 * @param value - persisted commitment identifier.
 * @returns the branded identifier.
 */
export function CommitmentId(value: string): CommitmentId {
  return value as CommitmentId
}

/** Stored commitment states. */
export const COMMITMENT_STATES = ['open', 'done', 'missed', 'transferred'] as const

/** State of an authoritative commitment. */
export type CommitmentState = (typeof COMMITMENT_STATES)[number]

/** One obligation and the Session event that provides its evidence. */
export interface CommitmentSpec {
  readonly residentId: ResidentId
  readonly to: MemberRef
  readonly what: string
  /** Deadline in epoch milliseconds. */
  readonly due: number
  readonly sourceSession: SessionId
  readonly sourceSeq: SessionSeq
}

/** Durable authoritative commitment in the `commitment` domain. */
export interface CommitmentRecord extends CommitmentSpec {
  readonly id: CommitmentId
  /** Current responsible member; absent on original rows means the originating resident. */
  readonly owner?: MemberRef | undefined
  readonly state: CommitmentState
}

/** One candidate's position in a durably committed extraction. */
export interface CommitmentCandidateRef {
  readonly extraction: ExtractionId
  /** Zero-based position in the stored episode's commitment array. */
  readonly ordinal: number
}
