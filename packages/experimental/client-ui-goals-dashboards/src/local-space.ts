/** Host authorization of the organization pages associated with a local Space. */

import type { Context } from '@moonweaveai/cordis'
import { isLoopbackOnlyHost } from '@moonweaveai/cantilune-experimental-space-peer-auth'

const SCOPE_EVENTS = new Set(['local-organization-bound', 'member', 'member-role', 'space-restored'])

/**
 * Mount pages when the organization profile has attested its first Space.
 * @param ctx - Host context of the page plugin.
 * @param mount - mounts the page controllers for the durable Space.
 * @returns once the current binding has been checked and any ready pages have mounted.
 */
export async function bindLocalSpace(ctx: Context, mount: (ctx: Context, spaceId: string) => Promise<void>): Promise<void> {
  await ctx.inject(['connection'], async (local) => {
    if (!isLoopbackOnlyHost(local)) throw new Error('Local organization pages require a loopback-only Host.')
    await local.inject(['localOrganizationSpace'], async (scope) => {
      let pending: Promise<void> | undefined
      const refresh = (): Promise<void> | undefined => {
        const owner = scope.localOrganizationSpace.readOwner()
        if (owner === undefined) return
        pending ??= mount(scope, owner.spaceId).then(() => {
          scope.emit('space/changed', { spaceId: owner.spaceId, reason: 'org-pages-bound' })
        }).catch((error: unknown) => {
          pending = undefined
          throw error
        })
        return pending
      }
      scope.on('space/changed', ({ reason }) => {
        if (SCOPE_EVENTS.has(reason)) void refresh()?.catch((error: unknown) => { scope.logger.error(error) })
      })
      await refresh()
    }).await()
  }).await()
}

export { LOCAL_SPACE } from '@moonweaveai/cantilune-experimental-space-peer-auth'

/** Host-only policy applied to the controllers mounted by an automatic Space binding. */
export interface LocalPageScope {
  /** When true, the controller serves only the automatically bound local Space. */
  readonly localSpaceOnly?: true
}

/**
 * Recheck whether a locally bound Space can be served. Explicitly configured pages use their existing member policy.
 * @param ctx - current Host topology and owner resolver.
 * @param config - resolved Space and local-only policy.
 * @returns whether this Host can serve the resolved Space.
 */
export function canServeLocalSpace(ctx: Context, config: LocalPageScope & { readonly spaceId?: string }): boolean {
  if (config.localSpaceOnly !== true) return true
  const id = config.spaceId
  return id !== undefined && ctx.get('localOrganizationSpace')?.readOwner()?.spaceId === id
}
