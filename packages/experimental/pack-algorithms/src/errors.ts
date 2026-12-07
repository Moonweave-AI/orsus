/**
 * Typed error definitions for the algorithms domain pack.
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/errors
 */

/** Machine-readable failure codes raised by `@moonweaveai/cantilune-experimental-pack-algorithms`. */
export type AlgorithmsPackErrorCode =
  | 'ALGORITHMS_CONFIG_INVALID'
  | 'ALGORITHMS_SPEC_INVALID'
  | 'ALGORITHMS_SOLVER_INVALID'
  | 'ALGORITHMS_TEMPLATE_INVALID'
  | 'ALGORITHMS_SKILL_INVALID'
  | 'ALGORITHMS_EVAL_INVALID'

/** Structured error carrying a stable {@link AlgorithmsPackErrorCode}. */
export class AlgorithmsPackError extends Error {
  /** Stable failure classification. */
  readonly code: AlgorithmsPackErrorCode

  /**
   * @param message - human-readable diagnostic without Host paths or credentials.
   * @param code - stable failure code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, code: AlgorithmsPackErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AlgorithmsPackError'
    this.code = code
  }
}
