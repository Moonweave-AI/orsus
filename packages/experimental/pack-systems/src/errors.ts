/**
 * Failures of the systems pack, each carrying a stable machine-readable code.
 * @module @moonweaveai/cantilune-experimental-pack-systems/errors
 */

/** Stable machine-readable codes of {@link PackSystemsError}. */
export type PackSystemsErrorCode =
  | 'PACK_SYSTEMS_CONFIG'
  | 'IAC_PLAN_INVALID'
  | 'IAC_PLAN_TOO_LARGE'
  | 'TRACE_EXPORT_INVALID'
  | 'TRACE_EXPORT_TOO_LARGE'
  | 'SYSTEMS_SKILL_INVALID'
  | 'SYSTEMS_EVAL_INVALID'

/** A failure of the systems pack analyzers, skill loader, evaluator, or plugin configuration. */
export class PackSystemsError extends Error {
  /**
   * @param message - complete diagnostic text without credentials or Host paths.
   * @param code - stable machine-readable error code.
   * @param options - optional underlying error cause.
   */
  constructor(message: string, readonly code: PackSystemsErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PackSystemsError'
  }
}
