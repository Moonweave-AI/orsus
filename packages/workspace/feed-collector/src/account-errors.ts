/** Failures shared by the owner-facing Feed account operations. */

import type { FeedAccountFailureCode } from './types.ts'

/** An account request failure safe to propagate without leaking provider responses or credentials. */
export class FeedAccountError extends Error {
  constructor(readonly code: FeedAccountFailureCode, message: string = code) {
    super(message)
  }
}

/** Convert transport status into a Feed account error code.
 * @param status - Provider or broker HTTP status.
 * @returns Failure code without provider response data.
 */
export function accountHttpError(status: number): FeedAccountFailureCode {
  if (status === 400 || status === 409) return 'invalid-input'
  if (status === 401 || status === 410) return 'reconnect-required'
  if (status === 403) return 'denied'
  if (status === 429) return 'rate-limited'
  return status >= 500 ? 'unavailable' : 'protocol'
}
