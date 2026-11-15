/** Map engine and membership failures onto the automation editor's Remote errors. */

import { RemoteError } from '@moonweaveai/dsh-typert-protocol'

/**
 * The caller has no verified Space member.
 * @param reason - stable detail.
 * @returns the Remote error.
 */
export function unauthenticated(reason: string): RemoteError<'automationsPage/unauthenticated'> {
  return new RemoteError('automationsPage/unauthenticated', 'Sign in as a Space member.', { reason })
}

/**
 * The member cannot perform the operation, or the authorizer's access lapsed.
 * @param reason - stable detail.
 * @returns the Remote error.
 */
export function forbidden(reason: string): RemoteError<'automationsPage/forbidden'> {
  return new RemoteError('automationsPage/forbidden', 'Automation access was denied.', { reason })
}

/**
 * The rule or page is absent, outside this Space, or not readable by the caller.
 * @param reason - stable detail.
 * @returns the Remote error.
 */
export function notFound(reason: string): RemoteError<'automationsPage/not-found'> {
  return new RemoteError('automationsPage/not-found', 'The automation rule is unavailable.', { reason })
}

/**
 * The stored revision is not the revision the editor last read.
 * @param reason - stable detail.
 * @returns the Remote error.
 */
export function conflict(reason: string): RemoteError<'automationsPage/conflict'> {
  return new RemoteError('automationsPage/conflict', 'The automation rule changed.', { reason })
}

/**
 * The draft or the sample is not acceptable.
 * @param reason - stable detail.
 * @returns the Remote error.
 */
export function invalid(reason: string): RemoteError<'automationsPage/invalid'> {
  return new RemoteError('automationsPage/invalid', 'The automation draft is not valid.', { reason })
}

/**
 * The engine refused the operation.
 * @param reason - stable detail.
 * @returns the Remote error.
 */
export function refused(reason: string): RemoteError<'automationsPage/refused'> {
  return new RemoteError('automationsPage/refused', 'The automation service refused the operation.', { reason })
}

/**
 * Whether a failure is a cancelled request.
 * @param error - a caught failure.
 * @returns true when the request was aborted.
 */
export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/**
 * Map an engine failure by its name and code. Other failures propagate, including errors this package already threw.
 * @param error - a caught failure.
 * @returns nothing; every path throws.
 */
export function mapEngine(error: unknown): never {
  if (isAbort(error)) throw error
  const code = automationCode(error)
  switch (code) {
    case undefined:
      throw error
    case 'not-found':
      throw notFound(code)
    case 'forbidden':
      throw forbidden(code)
    case 'invalid':
      throw invalid(code)
    case 'closed':
    case 'limit-exceeded':
    case 'no-executor':
    case 'external-failed':
      throw refused(code)
    default:
      throw error
  }
}

function automationCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('name' in error) || !('code' in error)) return undefined
  if (typeof error.name !== 'string' || !error.name.startsWith('Automation')) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}
