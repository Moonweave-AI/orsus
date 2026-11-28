/** Remote result helper shared by the organization client specs. */
import type { RemoteFailure, RemoteResult } from '@moonweaveai/dsh-typert-protocol'

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

/**
 * Build a refused Remote result.
 * @param error - the typed failure the controller reported.
 */
export function refuse(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}
