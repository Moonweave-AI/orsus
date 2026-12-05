/**
 * Typed structured errors raised by `ctx.evidence`.
 * @module @moonweaveai/dsh-experimental-evidence/errors
 */

import { HarnessError } from '@moonweaveai/dsh-llm'
import type { ClaimId, RunId, RunTupleField, SourceId } from './ids.ts'

/**
 * Stable machine-routable failure codes of the evidence ledger.
 *
 * - `EVIDENCE_INPUT_INVALID`: a field is malformed or out of range.
 * - `EVIDENCE_CLAIM_NOT_FOUND`: the claim id names no stored claim.
 * - `EVIDENCE_SOURCE_NOT_FOUND`: the source id names no stored source.
 * - `EVIDENCE_RUN_NOT_FOUND`: the run id names no stored run.
 * - `EVIDENCE_RUN_SOURCE_REQUIRED`: a `result` claim cites no supporting `experiment-run` source.
 * - `EVIDENCE_RUN_TUPLE_INCOMPLETE`: a supporting run of a `result` claim lacks required tuple fields; `missingFields` lists them.
 * - `EVIDENCE_RUN_FIELD_SET`: the update would replace a run field that already holds a different value.
 * - `EVIDENCE_CLOSED`: the service was disposed.
 */
export type EvidenceErrorCode =
  | 'EVIDENCE_INPUT_INVALID'
  | 'EVIDENCE_CLAIM_NOT_FOUND'
  | 'EVIDENCE_SOURCE_NOT_FOUND'
  | 'EVIDENCE_RUN_NOT_FOUND'
  | 'EVIDENCE_RUN_SOURCE_REQUIRED'
  | 'EVIDENCE_RUN_TUPLE_INCOMPLETE'
  | 'EVIDENCE_RUN_FIELD_SET'
  | 'EVIDENCE_CLOSED'

/** Structured diagnostic fields attached to an {@link EvidenceError}. */
export interface EvidenceErrorOptions extends ErrorOptions {
  /** Claim the failure concerns. */
  readonly claimId?: ClaimId | undefined
  /** Source the failure concerns. */
  readonly sourceId?: SourceId | undefined
  /** Run the failure concerns. */
  readonly runId?: RunId | undefined
  /** Tuple fields the run lacks, on `EVIDENCE_RUN_TUPLE_INCOMPLETE`. */
  readonly missingFields?: readonly RunTupleField[] | undefined
  /** Run field that already holds a value, on `EVIDENCE_RUN_FIELD_SET`. */
  readonly field?: string | undefined
}

/**
 * Structured failure raised by `ctx.evidence`. Messages carry field names and codes, never ids, Host paths,
 * or locators; the structured fields hold the ids.
 */
export class EvidenceError extends HarnessError {
  declare readonly code: EvidenceErrorCode
  /** Claim the failure concerns, or `undefined`. */
  readonly claimId: ClaimId | undefined
  /** Source the failure concerns, or `undefined`. */
  readonly sourceId: SourceId | undefined
  /** Run the failure concerns, or `undefined`. */
  readonly runId: RunId | undefined
  /** Tuple fields the run lacks, or `undefined` for other failures. */
  readonly missingFields: readonly RunTupleField[] | undefined
  /** Run field that blocked an update, or `undefined` for other failures. */
  readonly field: string | undefined

  /**
   * @param message - actionable description that contains no Host paths.
   * @param code - stable failure code.
   * @param options - structured diagnostic fields and causal error.
   */
  constructor(message: string, code: EvidenceErrorCode, options?: EvidenceErrorOptions) {
    super(message, code, options)
    this.name = 'EvidenceError'
    this.claimId = options?.claimId
    this.sourceId = options?.sourceId
    this.runId = options?.runId
    this.missingFields = options?.missingFields
    this.field = options?.field
  }
}
