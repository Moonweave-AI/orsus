/** Shared fixtures for the Inbox and Planner client specs. */
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/cantilune-typert-protocol'

export const GENERATED_AT = 1_700_000_000_000

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const unauthenticated = (): RemoteResult<never> => fail(new RemoteError('home/unauthenticated', 'sign in', { reason: 'no peer' }))
export const internal = (): RemoteResult<never> => fail(new RemoteError('gateway/internal', 'boom', {}))
