/**
 * Structured errors raised by `ctx.deepResearch` and its citation verification helpers.
 * @module @moonweaveai/cantilune-experimental-deep-research/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable machine-routable failure codes of `@moonweaveai/cantilune-experimental-deep-research`.
 *
 * - `DEEP_RESEARCH_CONFIG_INVALID`: plugin configuration is invalid or contains an unknown key.
 * - `DEEP_RESEARCH_INPUT_INVALID`: a research request or run option failed validation.
 * - `DEEP_RESEARCH_SERVICE_UNAVAILABLE`: a required search or reading backend is absent.
 * - `DEEP_RESEARCH_TIMEOUT`: the research run exceeded its cooperative time budget.
 * - `DEEP_RESEARCH_ABORTED`: the caller's signal aborted the research run.
 * - `DEEP_RESEARCH_CLOSED`: the service was disposed and refuses further calls.
 * - `DEEP_RESEARCH_CITATION_FAILED`: strict citation verification rejected the generated report.
 * - `DEEP_RESEARCH_BUDGET_EXCEEDED`: a per-run budget override exceeded deployment ceilings.
 */
export type DeepResearchErrorCode =
  | 'DEEP_RESEARCH_CONFIG_INVALID'
  | 'DEEP_RESEARCH_INPUT_INVALID'
  | 'DEEP_RESEARCH_SERVICE_UNAVAILABLE'
  | 'DEEP_RESEARCH_TIMEOUT'
  | 'DEEP_RESEARCH_ABORTED'
  | 'DEEP_RESEARCH_CLOSED'
  | 'DEEP_RESEARCH_CITATION_FAILED'
  | 'DEEP_RESEARCH_BUDGET_EXCEEDED'

/** Structured failure raised by `ctx.deepResearch`. */
export class DeepResearchError extends HarnessError {
  declare readonly code: DeepResearchErrorCode

  /**
   * @param message - actionable description free of credentials or host paths.
   * @param code - stable failure code.
   * @param options - optional cause chain.
   */
  constructor(message: string, code: DeepResearchErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'DeepResearchError'
  }
}
