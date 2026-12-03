/** Browser entry of the workspace store: mounts the `workspace` Remote and provides `ctx.workspaceStore`. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-workspace-domain/remote'
import workspaceRemote from '@moonweaveai/dsh-experimental-workspace-domain/remote'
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
    const store = createWorkspaceStore(scope.remote, randomRequestId)
    const access = scope.uiSpaceMemberAccess
    let lease: AbortSignal | undefined
    let revision = -1
    const follow = (): void => {
      const snapshot = access.getSnapshot()
      const live = snapshot.signal === undefined || snapshot.signal.aborted ? undefined : snapshot.signal
      if (live === lease && snapshot.revision === revision) return
      lease = live
      revision = snapshot.revision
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
