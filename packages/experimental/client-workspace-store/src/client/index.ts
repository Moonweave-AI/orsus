/** Browser entry of the workspace store: mounts the `workspace` Remote and provides `ctx.workspaceStore`. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain/remote'
import workspaceRemote from '@moonweaveai/orsus-experimental-workspace-domain/remote'
import { randomRequestId } from './request-id.ts'
import { createWorkspaceStore, type WorkspaceStore } from './store.ts'

export type { WorkspaceStore } from './store.ts'
export { randomRequestId } from './request-id.ts'
export { isSpaceViewer, viewerSessionGrants } from './viewer.ts'
export { waveNoticeText, type WaveNotice, type WaveWords } from './wave-notice.ts'
export {
  readDocumentPreview, type DocumentPreviewFormat, type DocumentPreviewSheet, type DocumentPreviewSlide, type DocumentPreviewView,
} from './document-preview.ts'
export { readPluginEntity, type PluginEntityView, type PluginGrantLevel } from './plugin-entity.ts'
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

/** `space/changed` reasons that change what the signed-in member may edit or stop. */
const ACCESS_REASONS: ReadonlySet<string> = new Set([
  'access-requested', 'access-decided', 'access-withdrawn', 'grant', 'grant-revoked', 'member', 'member-role',
])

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
    const connection = (scope as { get(name: string): unknown }).get('connection') as
      { reconnect(): void; readonly lossNoticeMs?: number } | undefined
    const store = createWorkspaceStore(scope.remote, randomRequestId, {
      preloadKinds: ['person'],
      reconnect: connection === undefined ? undefined : () => { connection.reconnect() },
      lossNoticeMs: connection?.lossNoticeMs,
    })
    const access = scope.uiSpaceMemberAccess
    let lease: AbortSignal | undefined
    // The Space of the cached entities, and whether they are held without a lease.
    let cached: string | null | undefined
    let held = false
    const follow = (): void => {
      const raw = typeof access.getIdentity === 'function' ? access.getIdentity() : access.getSnapshot().signal
      const live = raw === undefined || raw.aborted ? undefined : raw
      const { presentationRevision, spaceId, unbound } = access.getSnapshot()
      if (held && (spaceId !== cached || unbound === true)) {
        // Another Space was chosen, or the Host no longer knows this member: nothing may stay on screen.
        held = false
        void store.attach(undefined)
      }
      if (live === lease) return
      lease = live
      // A retained presentation means the connection dropped, not that the member left.
      held = live === undefined && presentationRevision !== undefined && spaceId === cached
      if (held) {
        void store.hold()
        return
      }
      cached = spaceId
      void store.attach(live)
    }
    scope.effect(() => {
      const unprovide = scope.provide('workspaceStore', store)
      const unsubscribe = access.subscribe(follow)
      follow()
      // The Host refuses a signed-in member's change stream, so changed access or a changed role reaches this cache only by
      // reading again. Such a change also leaves file revisions as they are, so a change stream does not carry `stoppable`.
      const unlisten = scope.remote.$on('space/changed', ({ reason }) => {
        if (ACCESS_REASONS.has(reason)) void store.reread(['person', 'file_access', 'file'])
      })
      return async () => {
        unlisten()
        unprovide()
        unsubscribe()
        await store.dispose()
      }
    }, 'workspace-store: service')
  })
  return unmount
}
