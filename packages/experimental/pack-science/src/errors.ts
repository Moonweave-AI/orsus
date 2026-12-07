/**
 * Structured failures of the science pack, each carrying a stable machine-readable code.
 * @module @moonweaveai/cantilune-experimental-pack-science/errors
 */

/** Stable machine-readable error codes emitted by {@link PackScienceError}. */
export type PackScienceErrorCode =
  | 'PACK_SCIENCE_CONFIG'
  | 'PACK_SCIENCE_CONNECTOR_DISABLED'
  | 'PACK_SCIENCE_INVALID_INPUT'
  | 'PACK_SCIENCE_UNSUPPORTED_METHOD'
  | 'PACK_SCIENCE_RATE_LIMITED'
  | 'PACK_SCIENCE_NETWORK'
  | 'PACK_SCIENCE_HTTP'
  | 'PACK_SCIENCE_NOT_FOUND'
  | 'PACK_SCIENCE_RESPONSE_TOO_LARGE'
  | 'PACK_SCIENCE_PARSE'
  | 'PACK_SCIENCE_DISPOSED'

/** Error raised by the science pack connectors, config validator, skill loader, or verifiers. */
export class PackScienceError extends Error {
  /**
   * @param message - actionable diagnostic text free of credentials and Host paths.
   * @param code - stable machine-readable error code.
   * @param options - optional cause chain.
   */
  constructor(message: string, readonly code: PackScienceErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PackScienceError'
  }
}
