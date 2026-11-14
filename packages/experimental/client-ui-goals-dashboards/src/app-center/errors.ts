/** Load-time failure of the app center document. */

import type { PolicyIssue } from './policy.ts'

/**
 * The plugin config names an app center document the policy check rejects.
 * The plugin does not start, and the previous document stays in effect.
 */
export class AppCenterConfigError extends Error {
  /** Stable code. Switch on {@link reason} for the violated rule. */
  readonly code = 'invalid'

  /**
   * @param reason - the policy rule the document failed.
   */
  constructor(readonly reason: PolicyIssue) {
    super(`App center configuration is invalid: ${reason}.`)
    this.name = 'AppCenterConfigError'
  }
}
