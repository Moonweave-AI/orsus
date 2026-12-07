/**
 * Typed resident failures. Each class carries a stable `code` for handling and
 * structured fields for the caller; message text is for display only.
 * @module @moonweaveai/cantilune-experimental-resident/src/errors
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type { CharterProposalId } from './charter-proposal.ts'
import type { CommitmentCandidateRef } from './commitments-types.ts'
import type { ResidentId } from './types.ts'

/** Base of every failure the resident registry raises on purpose. */
export abstract class ResidentError extends Error {
  /** Stable discriminant; switch on it instead of parsing `message`. */
  abstract readonly code: string

  /**
   * @param message - display text naming the operation and the safe next step.
   * @param options - standard error options.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = new.target.name
  }
}

/** No resident has the requested id. Nothing was written. */
export class ResidentNotFound extends ResidentError {
  readonly code = 'not-found'

  /** @param residentId - the id that matched no stored resident. */
  constructor(readonly residentId: ResidentId) {
    super(`No resident has id '${residentId}'.`)
  }
}

/** A registered admission precondition refused this resident. Nothing was written. */
export class ResidentAdmissionDenied extends ResidentError {
  readonly code = 'admission-denied'

  /**
   * @param residentId - the resident that was refused.
   * @param reason - the precondition's reason.
   */
  constructor(readonly residentId: ResidentId, readonly reason: string) {
    super(`Resident '${residentId}' was refused admission: ${reason}`)
  }
}

/** The operation needs a resident that is not archived. Nothing was written. */
export class ResidentArchived extends ResidentError {
  readonly code = 'archived'

  /**
   * @param residentId - the archived resident.
   * @param operation - the refused operation, for display.
   */
  constructor(readonly residentId: ResidentId, operation: string) {
    super(`Resident '${residentId}' is archived and cannot ${operation}.`)
  }
}

/**
 * The charter amendment named a revision other than the current one. Nothing
 * was written; read the resident again and resubmit against `current`.
 */
export class CharterRevisionConflict extends ResidentError {
  readonly code = 'revision-conflict'

  /**
   * @param residentId - the resident whose charter was amended.
   * @param expected - the revision the caller based the amendment on.
   * @param current - the stored current revision.
   */
  constructor(readonly residentId: ResidentId, readonly expected: number, readonly current: number) {
    super(
      `Charter of resident '${residentId}' is at revision ${current}, not ${expected}. `
      + 'Read the resident again and resubmit the amendment against the current revision.',
    )
  }
}

/** Provisioning would exceed `maxResidents` non-archived residents. Nothing was written. */
export class ResidentLimitReached extends ResidentError {
  readonly code = 'limit-reached'

  /** @param limit - the configured `maxResidents`. */
  constructor(readonly limit: number) {
    super(`The deployment already has ${limit} non-archived residents. Archive one or raise maxResidents.`)
  }
}

/** One field of a rejected input. */
export interface ResidentInputIssue {
  /** Dotted path to the field, empty for the whole input. */
  readonly path: string
  /** What is wrong with the field. */
  readonly message: string
}

/**
 * The input does not satisfy the stored record schemas, for example an empty
 * name. Nothing was written; correct every listed field and resubmit.
 */
export class ResidentInputInvalid extends ResidentError {
  readonly code = 'input-invalid'

  /** @param issues - every rejected field, in schema order. */
  constructor(readonly issues: readonly ResidentInputIssue[]) {
    super(
      `The resident input is invalid (${issues.length} issue${issues.length === 1 ? '' : 's'}): `
      + issues.map(issue => `${issue.path === '' ? '(input)' : issue.path}: ${issue.message}`).join('; ')
      + '. Nothing was written.',
    )
  }
}

/**
 * A service that thread Agents need is not composed. Nothing was written;
 * load the plugins that provide the listed services and call again.
 */
export class ResidentThreadsUnavailable extends ResidentError {
  readonly code = 'threads-unavailable'

  /** @param missing - every missing service name, such as `agents`, `agentPresets`, or `agentDefaultModel`. */
  constructor(readonly missing: readonly string[]) {
    super(`Resident threads need the services ${missing.map(name => `'${name}'`).join(', ')}, which are not loaded. Nothing was written.`)
  }
}

/** The daily maintenance Session is live under another Agent owner. */
export class ResidentMaintenanceOccupied extends ResidentError {
  readonly code = 'maintenance-occupied'

  /** @param sessionId - maintenance Session whose live Agent has a different owner. */
  constructor(readonly sessionId: SessionId) {
    super(`The resident maintenance Session '${sessionId}' already has a different Agent owner.`)
  }
}

/** Thread requests stop when the resident plugin unloads. */
export class ResidentThreadsClosed extends ResidentError {
  readonly code = 'threads-closed'

  constructor() {
    super('Resident threads are shutting down. Wait for the resident plugin to load before trying again.')
  }
}

/** One inconsistency found in stored resident data. */
export interface ResidentStoreIssue {
  /**
   * `unknown-resident`: a charter revision names a resident that is not stored.
   * `missing-revision`: a resident's revision 1 through current is not all stored.
   * `key-mismatch`: a record's storage key differs from the resident id (and revision) it carries.
   */
  readonly kind: 'unknown-resident' | 'missing-revision' | 'key-mismatch'
  /** Resident id as stored, which can be unknown. */
  readonly residentId: string
  /** Absent for a resident record whose key mismatches. */
  readonly revision?: number
}

/**
 * Stored resident data references something that is not stored, so the
 * registry did not start. The stored data is unchanged; restore it from backup
 * or repair the listed records, then start the plugin again.
 */
export class ResidentStoreInvalid extends ResidentError {
  readonly code = 'store-invalid'

  /** @param issues - every inconsistency found, ordered by resident id and revision. */
  constructor(readonly issues: readonly ResidentStoreIssue[]) {
    super(
      `Stored resident data is inconsistent (${issues.length} issue${issues.length === 1 ? '' : 's'}): `
      + issues.map(issue => `${issue.kind} for resident '${issue.residentId}'${issue.revision === undefined ? '' : ` revision ${issue.revision}`}`).join('; ')
      + '. The registry did not start.',
    )
  }
}

/** The calling Session has no active resident binding. */
export class ResidentSessionUnbound extends ResidentError {
  readonly code = 'session-unbound'

  /** @param session - the Session that cannot act for a resident. */
  constructor(readonly session: SessionId) {
    super('This Session does not belong to a non-archived resident.')
  }
}

/** No charter proposal has the requested identity. */
export class CharterProposalNotFound extends ResidentError {
  readonly code = 'proposal-not-found'

  /** @param proposal - the missing proposal id. */
  constructor(readonly proposal: CharterProposalId) {
    super(`No charter proposal has id '${proposal}'.`)
  }
}

/** The charter service has stopped accepting calls. */
export class ResidentChartersClosed extends ResidentError {
  readonly code = 'charters-closed'

  constructor() {
    super('The resident charter service is shutting down.')
  }
}

/** The selected candidate already produced a different obligation. Nothing was written. */
export class CommitmentPromotionConflict extends ResidentError {
  readonly code = 'commitment-promotion-conflict'

  /** @param candidate - candidate already consumed by a different obligation. */
  constructor(readonly candidate: CommitmentCandidateRef) {
    super(`Candidate ${candidate.ordinal} of extraction '${candidate.extraction}' already produced a different commitment.`)
  }
}

/** Why a commitment candidate stayed inert. */
export type CommitmentPromotionRefusal = 'resident-unavailable' | 'recipient-not-current' | 'evidence-unverified' | 'deadline-invalid'

const REFUSAL_REASONS: Readonly<Record<CommitmentPromotionRefusal, string>> = {
  'resident-unavailable': 'The resident is unknown or archived.',
  'recipient-not-current': 'The recipient is not a current member of the resident\'s Space.',
  'evidence-unverified': 'The extraction receipt, ordinal, or retained Session event could not be verified for this resident.',
  'deadline-invalid': 'The deadline is not a valid future time.',
}

/** A candidate did not meet every promotion condition, so it stays inert. Nothing was written. */
export class CommitmentPromotionRefused extends ResidentError {
  readonly code = 'commitment-promotion-refused'

  /**
   * @param reason - the first failed condition.
   * @param candidate - candidate that remains unpromoted.
   */
  constructor(readonly reason: CommitmentPromotionRefusal, readonly candidate: CommitmentCandidateRef) {
    super(`Candidate ${candidate.ordinal} of extraction '${candidate.extraction}' was not promoted. ${REFUSAL_REASONS[reason]} Nothing was written.`)
  }
}

/** Restoration failed. No identity, charter, memory, or Session association changed. */
export class ResidentReactivationFailed extends ResidentError {
  readonly code = 'reactivation-failed'

  /**
   * @param residentId - identity whose restoration failed.
   * @param cause - approval, charter, capacity, or persistence failure.
   */
  constructor(readonly residentId: ResidentId, cause: unknown) {
    super(`Resident '${residentId}' could not be restored; correct the cause before retrying.`, { cause })
  }
}
