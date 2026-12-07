/**
 * Typed failures of the connectors package.
 * @module @moonweaveai/cantilune-experimental-connectors/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable failure taxonomy of the connectors package.
 *
 * - `CONNECTOR_CONFIG_INVALID`: a setting is out of range or missing; raised at load, before anything registers.
 * - `CONNECTOR_UNKNOWN_ACCOUNT`: no registered account has the requested instance name.
 * - `CONNECTOR_DUPLICATE_ACCOUNT`: an account with the same instance name is already registered.
 * - `CONNECTOR_PUSH_UNAUTHENTICATED`: a push failed the provider's authentication check and was refused.
 * - `CONNECTOR_PROVIDER_FAILED`: the provider answered with an error status or an unreadable body.
 * - `CONNECTOR_CREDENTIAL_MISSING`: a configured credential has no value.
 * - `CONNECTOR_RESYNC_INCOMPLETE`: a bounded full resync ended before the provider handed out a new cursor.
 * - `CONNECTOR_INVALID_INPUT`: tool or backend input failed validation.
 * - `CONNECTOR_PROPOSAL_UNKNOWN`: the event proposal id is unknown or expired.
 * - `CONNECTOR_CLOSED`: the service has disposed.
 */
export type ConnectorErrorCode =
  | 'CONNECTOR_CONFIG_INVALID'
  | 'CONNECTOR_UNKNOWN_ACCOUNT'
  | 'CONNECTOR_DUPLICATE_ACCOUNT'
  | 'CONNECTOR_PUSH_UNAUTHENTICATED'
  | 'CONNECTOR_PROVIDER_FAILED'
  | 'CONNECTOR_CREDENTIAL_MISSING'
  | 'CONNECTOR_RESYNC_INCOMPLETE'
  | 'CONNECTOR_INVALID_INPUT'
  | 'CONNECTOR_PROPOSAL_UNKNOWN'
  | 'CONNECTOR_CLOSED'

/** Typed failure raised across connector operations. Messages never contain credential values, provider bodies, or Host paths. */
export class ConnectorError extends HarnessError {
  declare readonly code: ConnectorErrorCode

  /**
   * @param message - what failed, without credential values or provider content.
   * @param code - stable taxonomy code.
   * @param options - optional causal error.
   */
  // eslint-disable-next-line no-useless-constructor -- narrows `code` to the connector taxonomy
  constructor(message: string, code: ConnectorErrorCode, options?: ErrorOptions) {
    super(message, code, options)
  }
}

/**
 * Normalize a caught value for reporting.
 * @param error - a thrown or rejected value.
 * @returns the value when it is an `Error`, otherwise an `Error` carrying its string form.
 */
export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
