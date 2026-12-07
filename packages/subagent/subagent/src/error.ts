/**
 * Typed failures shared by subagent service and provider operations.
 *
 * @module @moonweaveai/cantilune-subagent
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/** Typed failure for the subagent seam. */
export class SubagentError extends HarnessError {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SubagentError'
  }
}
