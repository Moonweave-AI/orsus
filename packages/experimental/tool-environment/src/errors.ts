/**
 * Failures of the `environment` tool. Every message that reaches the model is fixed text; provider, egress, and
 * placement error text is private to the Host. Takeover diagnostics may include credentials and are omitted.
 * @module @moonweaveai/cantilune-experimental-tool-environment/errors
 */

import type { Context } from '@moonweaveai/cordis'
import { EnvironmentError, type EnvironmentErrorCode } from '@moonweaveai/cantilune-experimental-environment'

/** A failure whose message is written by this package and is safe to show the model. */
export class EnvironmentToolError extends Error {
  override readonly name = 'EnvironmentToolError'
}

/** Model-visible text of each environment service failure code. */
const SERVICE_FAILURES: Readonly<Record<EnvironmentErrorCode, string>> = {
  ENVIRONMENT_PROVIDER_UNAVAILABLE: 'The environment provider is not available right now; retry later.',
  ENVIRONMENT_CAPACITY: 'The Host has no capacity to start the environment right now; retry later.',
  ENVIRONMENT_NOT_FOUND: 'The environment no longer exists.',
  ENVIRONMENT_LEASE_EXPIRED: 'The environment lease ended before the request finished; check status and retry.',
  IMAGE_NOT_PINNED: 'The image reference is not digest-pinned.',
  ENVIRONMENT_CONFLICT: 'The environment changed while the request ran; check status and retry.',
  ENVIRONMENT_INVALID_STATE: 'The environment is in a state that does not allow this request, for example another lease is active; check status and retry.',
  ENVIRONMENT_PROVIDER_EXISTS: 'The environment provider is already registered.',
  ENVIRONMENT_SNAPSHOT_NOT_FOUND: 'The snapshot does not exist or belongs to another environment.',
  ENVIRONMENT_UNSUPPORTED_OPERATION: 'The environment provider does not support this operation.',
  ENVIRONMENT_INPUT_INVALID: 'The environment service rejected the request.',
  ENVIRONMENT_CLOSED: 'The environment service is shutting down.',
  ENVIRONMENT_RESTORE_NOT_APPROVED: 'The restore was not approved.',
  ENVIRONMENT_GUI_UNAVAILABLE: 'The environment has no graphical display service.',
  ENVIRONMENT_GUI_FAILED: 'The environment display service failed to start.',
  ENVIRONMENT_INPUT_LEASED: 'A human currently holds exclusive input control of the environment; wait until control is returned.',
  ENVIRONMENT_INPUT_DRAIN_TIMEOUT: 'In-flight operations in the environment did not finish before the exclusive input drain timeout expired.',
}

/** Text for a failure outside the environment service, such as a provider, egress, or placement error. */
const UNKNOWN_FAILURE = 'The provider could not complete the request; the Host log has the details.'

/** Text for a failure outside the environment service when the Host log omits the diagnostic. */
const REDACTED_UNKNOWN_FAILURE = 'The provider could not complete the request.'

/**
 * Turn an operation failure into an error safe to show the model.
 * @param ctx - context whose logger receives the detail.
 * @param error - the failure; an {@link EnvironmentToolError} passes through unchanged.
 * @param what - short description of the operation, used in the log line and as the message prefix.
 * @param redactDiagnostic - true for takeover requests, whose original diagnostics can contain credentials or paths.
 * @returns the error to throw or record.
 */
export function reportFailure(ctx: Context, error: unknown, what: string, redactDiagnostic = false): EnvironmentToolError {
  if (error instanceof EnvironmentToolError) return error
  if (redactDiagnostic) ctx.logger.warn(`environment tool: ${what} failed.`)
  else ctx.logger.warn(`environment tool: ${what} failed.`, error)
  const detail = error instanceof EnvironmentError ? SERVICE_FAILURES[error.code]
    : redactDiagnostic ? REDACTED_UNKNOWN_FAILURE : UNKNOWN_FAILURE
  return new EnvironmentToolError(`${what} failed: ${detail}`)
}
