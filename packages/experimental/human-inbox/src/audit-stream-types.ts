/**
 * Browser-safe vocabulary of the append-only audit stream owned by the human inbox.
 * @module @moonweaveai/cantilune-experimental-human-inbox/audit-stream-types
 */

import type { InboxAuditActor } from './types.ts'

/** Every kind of record the audit stream holds. */
export const AUDIT_STREAM_KINDS = [
  'approval', 'egress-decision', 'capability-install', 'environment-lifecycle', 'environment-takeover', 'environment-control',
] as const

/** What a stream record is about. */
export type AuditStreamKind = (typeof AUDIT_STREAM_KINDS)[number]

/** One scalar fact of a stream record. */
export type AuditDetailValue = string | number | boolean | null

/** Phases of an `environment-takeover` record; `detail.phase` holds one of them. */
export const AUDIT_TAKEOVER_PHASES = ['started', 'ended'] as const

/** One phase of a human takeover of an environment. */
export type AuditTakeoverPhase = (typeof AUDIT_TAKEOVER_PHASES)[number]

/** One stored, immutable record of the stream. */
export interface AuditStreamRecord {
  /** Position in the stream, starting at 1 and never reused. It orders records across Host restarts. */
  readonly seq: number
  /** Epoch milliseconds when the inbox stored the record. */
  readonly at: number
  readonly kind: AuditStreamKind
  /** Who acted or asked: a member, or a system source such as `watchdog`. */
  readonly actor: InboxAuditActor
  /** Id of what the record is about: an inbox item, an environment, or a capability. */
  readonly subject: string
  /** One-line, human-readable statement of what happened. */
  readonly summary: string
  /**
   * Scalar facts. An `environment-takeover` record carries `phase` (`started` or `ended`) and `takeoverId`. An
   * `environment-control` record carries `operation`, `requestedBy`, and `reason`.
   */
  readonly detail: Readonly<Record<string, AuditDetailValue>>
}

/** Fields a producer supplies; the inbox assigns `seq` and `at`. */
export interface NewAuditStreamRecord {
  readonly kind: AuditStreamKind
  readonly actor: InboxAuditActor
  readonly subject: string
  readonly summary: string
  readonly detail?: Readonly<Record<string, AuditDetailValue>> | undefined
}

/** Selection of stream records to read, oldest first. */
export interface AuditStreamQuery {
  /** Only records of this kind. */
  readonly kind?: AuditStreamKind | undefined
  /** Only records about this subject. */
  readonly subject?: string | undefined
  /** Only records after this sequence number; a reader resumes from the last `seq` it saw. */
  readonly afterSeq?: number | undefined
  /** At most this many records; the inbox applies its configured page size when absent. */
  readonly limit?: number | undefined
}

/** How {@link AuditStreamService.append} treats a field that holds a credential value or a Host path. */
export interface AuditAppendOptions {
  /**
   * When `true`, the inbox replaces such values with placeholders, cuts over-long text, and stores the record. Records
   * the Host derives from untrusted input (egress targets, error text) use it so that a hostile value cannot suppress
   * the decision record. Absent or `false` refuses the record.
   */
  readonly redact?: boolean | undefined
}

/**
 * Append-only audit stream. It offers no update or delete operation; a stored record never changes.
 * Records never carry credential values or Host paths: `append` refuses them, or redacts them under `redact`.
 */
export interface AuditStreamService {
  /**
   * Store one record after every earlier record.
   * @param record - what happened, to what, and by whom; the inbox stamps `seq` and `at`.
   * @param options - redaction of credential values and Host paths instead of refusal.
   * @returns the stored record.
   * @throws AuditStreamInvalid when a field breaks the record rules, or carries a credential or Host path without
   *   `redact`; nothing is stored.
   * @throws AuditStreamRewriteRefused when the next sequence slot already holds a record; nothing is stored.
   * @throws InboxClosed when the inbox is shutting down.
   */
  append(record: NewAuditStreamRecord, options?: AuditAppendOptions): Promise<AuditStreamRecord>

  /**
   * Read records oldest first.
   * @param query - optional kind, subject, resume point, and page size.
   * @returns detached copies in sequence order; the order is the same after a Host restart.
   */
  read(query?: AuditStreamQuery): readonly AuditStreamRecord[]
}
