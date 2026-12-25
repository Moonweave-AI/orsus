/**
 * Typed failures of the integrations package.
 * @module @moonweaveai/orsus-experimental-integrations/errors
 */

import { HarnessError } from '@moonweaveai/orsus-llm'
import { localText, type IntegrationLocaleKey } from './locales.ts'
import type { IntegrationProblem, LocalText } from './types.ts'

/**
 * Stable failure codes.
 *
 * - `INTEGRATION_APP_INVALID`: an app definition contradicts the contract; raised at registration.
 * - `INTEGRATION_UNKNOWN`: no app, connection, or operation has that name, or the actor may not see it.
 * - `INTEGRATION_NOT_ALLOWED`: a rule blocks the call, or a needed approval is missing or for another call.
 * - `INTEGRATION_INVALID_INPUT`: the input, the address, or a sign-in value fails validation.
 * - `INTEGRATION_PAID_REFUSED`: the free-only setting refuses an app whose calls can produce a bill.
 * - `INTEGRATION_FAILED`: the server refused or could not be reached; `problem` says which.
 * - `INTEGRATION_BAD_ANSWER`: the server answered with something the app definition does not understand.
 * - `INTEGRATION_CANCELLED`: the caller cancelled.
 * - `INTEGRATION_CLOSED`: the service has disposed.
 */
export type IntegrationErrorCode =
  | 'INTEGRATION_APP_INVALID'
  | 'INTEGRATION_UNKNOWN'
  | 'INTEGRATION_NOT_ALLOWED'
  | 'INTEGRATION_INVALID_INPUT'
  | 'INTEGRATION_PAID_REFUSED'
  | 'INTEGRATION_FAILED'
  | 'INTEGRATION_BAD_ANSWER'
  | 'INTEGRATION_CANCELLED'
  | 'INTEGRATION_CLOSED'

/** Facts beside the message. */
export interface IntegrationErrorOptions extends ErrorOptions {
  /** Why the server call failed. */
  readonly problem?: IntegrationProblem
  /** Status the server answered with. */
  readonly status?: number
  /** Milliseconds the server asks to wait. */
  readonly retryAfterMs?: number
  /** True when the request left and no answer arrived, so its effect is unknown. */
  readonly uncertain?: boolean
  /** Bilingual text for human-facing error displays. */
  readonly local?: LocalText
}

/** Typed failure of the integrations capability. Messages never hold a credential or an answer of the server. */
export class IntegrationError extends HarnessError {
  declare readonly code: IntegrationErrorCode
  /** Why the server call failed. */
  readonly problem: IntegrationProblem | undefined
  /** Status the server answered with. */
  readonly status: number | undefined
  /** Milliseconds the server asks to wait. */
  readonly retryAfterMs: number | undefined
  /** True when the request left and no answer arrived. */
  readonly uncertain: boolean
  /** Bilingual text when constructed from a localized message key. */
  readonly local: LocalText | undefined

  /**
   * @param message - what failed, without credentials or server content.
   * @param code - stable code.
   * @param options - facts and bilingual text.
   */
  constructor(message: string, code: IntegrationErrorCode, options: IntegrationErrorOptions = {}) {
    super(message, code, options)
    this.problem = options.problem
    this.status = options.status
    this.retryAfterMs = options.retryAfterMs
    this.uncertain = options.uncertain ?? false
    this.local = options.local
  }
}

/**
 * Create an {@link IntegrationError} carrying both English and Simplified Chinese text from the package locales.
 * @param key - message key in `locales.ts`.
 * @param code - stable error code.
 * @param options - error options without `cause`.
 * @param params - placeholder values for message interpolation.
 * @returns the typed error.
 */
export function localizedIntegrationError(
  key: IntegrationLocaleKey,
  code: IntegrationErrorCode,
  options: Omit<IntegrationErrorOptions, 'local'> = {},
  params?: Readonly<Record<string, string>>,
): IntegrationError {
  const local = localText(key, params)
  return new IntegrationError(local.en, code, { ...options, local })
}
