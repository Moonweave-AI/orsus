/**
 * Typed structured errors raised by `ctx.verifiers`.
 * @module @moonweaveai/cantilune-experimental-verify/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable machine-routable failure codes of the verifier registry.
 *
 * - `VERIFY_KIND_UNKNOWN`: no verifier is registered under the requested kind.
 * - `VERIFY_KIND_REGISTERED`: a verifier is already registered under the kind, or the kind name is malformed.
 * - `VERIFY_ARTIFACT_INVALID`: the artifact does not match the verifier's schema.
 * - `VERIFY_OPTIONS_INVALID`: the call options are malformed.
 * - `VERIFY_TOOL_UNAVAILABLE`: a required external program is missing from the Session's environment.
 * - `VERIFY_TOOL_OUTPUT`: an external program produced output the verifier cannot interpret.
 * - `VERIFY_MODEL_NOT_CONFIGURED`: a model verifier has no configured model route.
 * - `VERIFY_SAME_MODEL`: the cross-model route equals the model that produced the artifact.
 * - `VERIFY_JUDGE_FAILED`: the judge subagent did not complete.
 * - `VERIFY_JUDGE_INVALID`: the judge returned an answer that violates the requested structure.
 * - `VERIFY_FILE_UNREADABLE`: a named file could not be read from the Session's environment.
 * - `VERIFY_SERVICE_UNAVAILABLE`: a Cordis service the verifier needs is not mounted.
 * - `VERIFY_CLAIM_RETRACTED`: the claim is retracted and is not verified again.
 * - `VERIFY_ABORTED`: the caller's signal or service disposal stopped the verification.
 * - `VERIFY_CLOSED`: the service was disposed.
 */
export type VerifyErrorCode =
  | 'VERIFY_KIND_UNKNOWN'
  | 'VERIFY_KIND_REGISTERED'
  | 'VERIFY_ARTIFACT_INVALID'
  | 'VERIFY_OPTIONS_INVALID'
  | 'VERIFY_TOOL_UNAVAILABLE'
  | 'VERIFY_TOOL_OUTPUT'
  | 'VERIFY_MODEL_NOT_CONFIGURED'
  | 'VERIFY_SAME_MODEL'
  | 'VERIFY_JUDGE_FAILED'
  | 'VERIFY_JUDGE_INVALID'
  | 'VERIFY_FILE_UNREADABLE'
  | 'VERIFY_SERVICE_UNAVAILABLE'
  | 'VERIFY_CLAIM_RETRACTED'
  | 'VERIFY_ABORTED'
  | 'VERIFY_CLOSED'

/** Structured failure raised by `ctx.verifiers`. Messages name kinds, fields, and relative labels, never Host paths or credentials. */
export class VerifyError extends HarnessError {
  declare readonly code: VerifyErrorCode

  /**
   * @param message - actionable description that contains no Host paths or credential values.
   * @param code - stable failure code.
   * @param options - causal error.
   */
  constructor(message: string, code: VerifyErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'VerifyError'
  }
}
