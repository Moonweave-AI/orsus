/**
 * Typed failures of task loading, grading, and probation execution.
 * @module @moonweaveai/dsh-experimental-workforce/probation-errors
 */

/** Failure that leaves probation unchanged unless `completeProbation` itself has an unknown outcome. */
export class ProbationError extends Error {
  /**
   * Describe an evaluation failure with a stable machine-readable reason.
   * @param code - handling category.
   * @param message - affected operation and safe correction.
   * @param options - optional underlying cause; absent for policy refusals.
   */
  constructor(
    readonly code: 'invalid-task' | 'invalid-run' | 'unavailable' | 'busy' | 'closed' | 'state' | 'commit-unknown',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'ProbationError'
  }
}
