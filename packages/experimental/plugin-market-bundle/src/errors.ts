/**
 * Typed failures raised by the Stage 2 plugin market catalog and pack installation helpers.
 * @module @moonweaveai/cantilune-experimental-plugin-market-bundle/errors
 */

/**
 * Machine-routable error codes emitted by Stage 2 market catalog validation and pack installation.
 *
 * - `MARKET_CATALOG_INVALID`: catalog file is unreadable, malformed JSON, or violates entry invariants.
 * - `MARKET_ENTRY_NOT_FOUND`: requested pack or image id/name is not listed in the catalog.
 * - `MARKET_DIGEST_INVALID`: digest is missing, floating (such as `latest`), placeholder all-zeros, or not `sha256:<64 hex>`.
 * - `MARKET_DIGEST_MISMATCH`: caller-expected digest does not match the catalog entry's pinned digest.
 * - `MARKET_TARGET_AGENT_REQUIRED`: pack installation did not name a target agent.
 * - `MARKET_APPROVAL_REQUIRED`: `capability_request` was denied, unapproved, or lacked a human approval decision.
 * - `MARKET_INSTALL_FAILED`: underlying `capability_request` execution failed after validation.
 */
export type MarketBundleErrorCode =
  | 'MARKET_CATALOG_INVALID'
  | 'MARKET_ENTRY_NOT_FOUND'
  | 'MARKET_DIGEST_INVALID'
  | 'MARKET_DIGEST_MISMATCH'
  | 'MARKET_TARGET_AGENT_REQUIRED'
  | 'MARKET_APPROVAL_REQUIRED'
  | 'MARKET_INSTALL_FAILED'

/** Structured failure raised by Stage 2 market listing lookup, validation, and pack installation. */
export class MarketBundleError extends Error {
  /** Machine-routable failure code. */
  readonly code: MarketBundleErrorCode
  /** Structured non-secret diagnostic fields naming the offending entry or field. */
  readonly detail: Readonly<Record<string, string>> | undefined

  /**
   * @param message - actionable description without secrets or arbitrary host paths.
   * @param code - stable failure code.
   * @param options - optional causal error and diagnostic detail.
   */
  constructor(
    message: string,
    code: MarketBundleErrorCode,
    options?: { readonly cause?: unknown; readonly detail?: Readonly<Record<string, string>> },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'MarketBundleError'
    this.code = code
    this.detail = options?.detail
  }
}
