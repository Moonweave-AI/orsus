/**
 * Failures of the design pack, each carrying a stable machine-readable code.
 * @module @moonweaveai/cantilune-experimental-pack-design/errors
 */

/** Stable codes of {@link PackDesignError}. */
export type PackDesignErrorCode =
  | 'PACK_DESIGN_CONFIG'
  | 'DESIGN_TOKENS_INVALID'
  | 'DESIGN_TOKENS_CYCLE'
  | 'DESIGN_TOKENS_UNRESOLVED_ALIAS'
  | 'DESIGN_CONTRAST_INVALID_COLOR'
  | 'DESIGN_SVG_INVALID'
  | 'DESIGN_EVAL_INVALID'

/** A failure of design token validation, contrast checking, SVG inspection, evaluation, or configuration. */
export class PackDesignError extends Error {
  /**
   * @param message - actionable description; never contains credentials or Host paths.
   * @param code - stable machine-readable code.
   * @param options - optional underlying cause.
   */
  constructor(message: string, readonly code: PackDesignErrorCode, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PackDesignError'
  }
}
