/** Failures from authorized project-graph reads and task-owner writes. */

/** A graph read or task-owner write failed before completing. */
export class ProjectGraphError extends Error {
  /**
   * @param code - Stable failure code for API and tool adapters.
   * @param message - Actionable failure detail.
   */
  constructor(
    readonly code: 'INVALID_ARGUMENT' | 'REVISION_CONFLICT' | 'NOT_FOUND' | 'UNAVAILABLE' | 'REVIEWER_CONFLICT',
    message: string,
  ) {
    super(message)
    this.name = 'ProjectGraphError'
  }
}
