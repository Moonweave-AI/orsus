/**
 * Failures of the daily-life pack, each with a stable machine-readable code.
 * @module @moonweaveai/cantilune-experimental-pack-life/errors
 */

/** Stable codes of {@link PackLifeError}. */
export type PackLifeErrorCode =
  | 'PACK_LIFE_CONFIG'
  | 'PACK_LIFE_INVALID_TEMPLATE'
  | 'PACK_LIFE_INVALID_MARKET'
  | 'LEDGER_INVALID_INPUT'
  | 'LEDGER_UNSUPPORTED_FORMAT'
  | 'LEDGER_NO_DOCUMENT_PARSER'
  | 'LEDGER_STORE_FAILED'
  | 'COMMERCE_PURCHASE_CONFIRM'
  | 'COMMERCE_STOP_AT_CART'
  | 'COMMERCE_PROBE_FAILED'
  | 'COMMERCE_INVALID_CHECKOUT'
  | 'COMMERCE_PAYMENT_POLICY'

/** A failure of the ledger, the commerce guard, life templates, or the pack configuration. */
export class PackLifeError extends Error {
  /**
   * @param message - complete text; it never contains credentials or Host paths.
   * @param code - stable machine-readable code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, readonly code: PackLifeErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PackLifeError'
  }
}
