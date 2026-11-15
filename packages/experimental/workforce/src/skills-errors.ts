/**
 * Typed failures of skill submission, evaluation, and shared-template changes.
 * A failure leaves the last stored line in place unless the message says a settlement must be repeated.
 * @module @moonweaveai/dsh-experimental-workforce/skills-errors
 */

/** Failure of the skill promotion service. Switch on `code`. */
export class SkillPromotionError extends Error {
  /**
   * @param code - handling category.
   * @param message - affected operation and the safe next action.
   * @param options - underlying cause when a dependency failed.
   */
  constructor(
    readonly code:
      | 'invalid-draft'
      | 'invalid-config'
      | 'not-found'
      | 'closed'
      | 'limit'
      | 'corpus'
      | 'not-promotable'
      | 'approval'
      | 'state'
      | 'template'
      | 'evaluation'
      | 'commit-unknown',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'SkillPromotionError'
  }
}
