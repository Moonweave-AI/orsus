/**
 * Typed error class and error codes for `@moonweaveai/cantilune-experimental-pack-ai-research`.
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/errors
 */

/** Structured error codes thrown by the AI research pack. */
export type PackAiResearchErrorCode =
  | 'PACK_AI_RESEARCH_CONFIG'
  | 'ABLATION_PLAN_INVALID'
  | 'ABLATION_BUDGET_EXCEEDED'
  | 'REPORT_VALIDATION_FAILED'
  | 'MANUSCRIPT_VERIFICATION_FAILED'

/** Error raised by `@moonweaveai/cantilune-experimental-pack-ai-research` with a stable machine-readable code. */
export class PackAiResearchError extends Error {
  /** Machine-readable failure code. */
  readonly code: PackAiResearchErrorCode

  /**
   * Create a typed AI research pack error.
   * @param message - actionable description of what failed.
   * @param code - stable machine-readable error code.
   * @param options - optional error cause.
   */
  constructor(message: string, code: PackAiResearchErrorCode, options?: { readonly cause?: unknown }) {
    super(message, options)
    this.name = 'PackAiResearchError'
    this.code = code
  }
}
