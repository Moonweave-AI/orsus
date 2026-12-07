/**
 * Typed error codes and error class for `@moonweaveai/cantilune-experimental-pack-finance`.
 * @module @moonweaveai/cantilune-experimental-pack-finance/errors
 */

/** Machine-readable failure codes thrown by the finance pack. */
export type PackFinanceErrorCode =
  | 'PACK_FINANCE_CONFIG'
  | 'FINANCE_TRADING_KEY_REFUSED'
  | 'FINANCE_NEVER_ACTION_REFUSED'
  | 'CUTOFF_VIOLATION'
  | 'FINANCE_AS_OF_UNSUPPORTED'
  | 'FINANCE_ADAPTER_DISABLED'
  | 'FINANCE_CREDENTIAL_GATEWAY_REQUIRED'
  | 'FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED'
  | 'FINANCE_UNSUPPORTED_METHOD'
  | 'FINANCE_NOT_FOUND'
  | 'FINANCE_RATE_LIMITED'
  | 'FINANCE_RESPONSE_TOO_LARGE'
  | 'FINANCE_NETWORK'
  | 'FINANCE_HTTP'
  | 'FINANCE_INPUT_INVALID'
  | 'FINANCE_DISPOSED'

/** Error raised by the finance pack for safety, cutoff, config, adapter, or validation failures. */
export class PackFinanceError extends Error {
  /** Machine-readable error code. */
  readonly code: PackFinanceErrorCode

  /**
   * @param message - human-readable explanation, never containing raw secret or key values.
   * @param code - machine-readable failure code.
   * @param options - optional standard error options carrying an underlying cause.
   */
  constructor(message: string, code: PackFinanceErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PackFinanceError'
    this.code = code
  }
}
