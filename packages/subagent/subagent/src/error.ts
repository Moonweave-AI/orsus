/**
 * Typed failures shared by subagent service and provider operations.
 *
 * @module @moonweaveai/dsh-subagent
 */

import { HarnessError } from '@moonweaveai/dsh-llm'

/** Typed failure for the subagent seam. */
export class SubagentError extends HarnessError {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SubagentError'
  }
}
