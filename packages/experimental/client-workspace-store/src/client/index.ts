/** Browser entry of the workspace store: mounts the `workspace` Remote and provides `ctx.workspaceStore`. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain/remote'
import workspaceRemote from '@moonweaveai/orsus-experimental-workspace-domain/remote'
import { randomRequestId } from './request-id.ts'
import { createWorkspaceStore, type WorkspaceStore } from './store.ts'

export type { WorkspaceStore } from './store.ts'
export type {
  ActOptions, EntityBase, EntityOf, KindName, KindView, LabelEntity, LinkStatus, LoadStatus, OptimisticEdit, ReadResult, Source,
  StoreFailure, StoreResult, StoreUndo, Unavailable, WorkspaceKinds, WorkspaceState,
} from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Entity cache, change stream, actions, and undo of the signed-in member's workspace. */
    workspaceStore: WorkspaceStore
  }
}

/** Service required to mount the Remote contribution; the store itself waits for `remote.workspace` and the member lease. */
export const inject = ['remote']

/**
 * Mount the `workspace` Remote, then provide the store once the namespace and the verified member lease exist.
 * @param ctx - client context carrying the Remote face.
 * @returns the disposer of the Remote contribution; the store is released with its own scope.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(workspaceRemote)
  ctx.inject(['remote.workspace', 'uiSpaceMemberAccess'], (scope) => {
    const store = createWorkspaceStore(scope.remote, randomRequestId, { preloadKinds: ['person'] })
    const access = scope.uiSpaceMemberAccess
    let lease: AbortSignal | undefined
    const follow = (): void => {
      const raw = typeof access.getIdentity === 'function' ? access.getIdentity() : access.getSnapshot().signal
      const live = raw === undefined || raw.aborted ? undefined : raw
      if (live === lease) return
      lease = live
      void store.attach(live)
    }
    scope.effect(() => {
      const unprovide = scope.provide('workspaceStore', store)
      const unsubscribe = access.subscribe(follow)
      follow()
      return async () => {
        unprovide()
        unsubscribe()
        await store.dispose()
      }
    }, 'workspace-store: service')
  })
  return unmount
}
