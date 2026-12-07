/** Client entry that mounts generated Space search before exposing member authorization. */
import type { Context } from '@moonweaveai/cordis'
import remote from '@moonweaveai/cantilune-experimental-space-peer-auth/remote'
import { mountSpacePeerAuth } from './mount.ts'

export { bindSpacePeer, inject, SpacePeerBindError } from './mount.ts'

/**
 * Mount the optional member authorization provider.
 * @param ctx - Client plugin context.
 * @returns disposer withdrawing the provider and Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountSpacePeerAuth(ctx, remote)
}
