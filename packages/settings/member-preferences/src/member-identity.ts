/**
 * Shared member identity resolution helpers for member-preferences consumers.
 *
 * @module @moonweaveai/cantilune-member-preferences/src/member-identity.ts
 */

import type { Context } from '@moonweaveai/cordis'

/** Minimal contract read from an optional `cantiluneAccount` service on the Host context. */
export interface ActiveAccountReader {
  /** Read the currently signed-in account identity, if any. */
  getActiveIdentity(): Promise<unknown>
}

/**
 * Read the optional `cantiluneAccount` service from a Host context when present.
 * @param ctx - Host context to inspect.
 * @returns The account reader when mounted, or `undefined`.
 */
export function activeAccountReader(ctx: Context): ActiveAccountReader | undefined {
  const account = ctx.get('cantiluneAccount' as string) as Partial<ActiveAccountReader> | undefined
  return typeof account?.getActiveIdentity === 'function' ? (account as ActiveAccountReader) : undefined
}

/**
 * Extract a non-empty `userId` string from an account identity payload.
 * @param identity - Identity value returned by `cantiluneAccount`.
 * @returns The active user id, or `null` when absent or invalid.
 */
export function extractActiveUserId(identity: unknown): string | null {
  if (typeof identity === 'object' && identity !== null && 'userId' in identity && typeof identity.userId === 'string' && identity.userId !== '') {
    return identity.userId
  }
  return null
}

/**
 * Track the active account user id on a Host context across identity changes and late account mounts.
 * @param ctx - Host context to observe.
 * @param onUserId - Callback invoked whenever the active user id is resolved or changes.
 */
export function observeActiveAccountUserId(ctx: Context, onUserId: (userId: string | null) => void): void {
  const syncIdentity = (identity: unknown): void => {
    onUserId(extractActiveUserId(identity))
  }
  ctx.on('cantilune-account/identity-changed' as never, syncIdentity as never)
  const refreshFromAccount = (): void => {
    const account = activeAccountReader(ctx)
    if (account === undefined) return
    void account.getActiveIdentity().then(syncIdentity, () => undefined)
  }
  refreshFromAccount()
  ctx.inject(['cantiluneAccount'] as never, () => {
    refreshFromAccount()
  })
}

/**
 * Look up a verified space member principal id for an invocation peer when the optional resolver is mounted.
 * @param ctx - Host context carrying the optional `verifiedSpaceMember` lookup.
 * @param peer - Invocation peer to verify.
 * @returns The verified principal id, or `undefined` when unavailable.
 */
export function resolveVerifiedSpaceMemberId(ctx: Context, peer: unknown): string | undefined {
  const lookup: unknown = ctx.get('verifiedSpaceMember' as string)
  if (typeof lookup !== 'function') return undefined
  const verified: unknown = (lookup as (peer: unknown) => unknown)(peer)
  if (typeof verified === 'object' && verified !== null && 'principalId' in verified && typeof verified.principalId === 'string') {
    return verified.principalId
  }
  return undefined
}
