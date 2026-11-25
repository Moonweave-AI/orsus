/** The current Space owns mount identity and authorizes file reads for the Files panel. */
import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { SpaceFilesScope, SpaceFilesSource } from '@moonweaveai/dsh-client-ui-sidebar-files/client'
import type { WorkspaceId } from '@moonweaveai/dsh-api-workspace-controller/types'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { SpaceScreenStore } from './store.ts'

/** Provide authorized native file browsing and workspace-bound conversations for this Space instance.
 * @param ctx - active client with the Space Remote and Workspace controller.
 * @param store - current member and mount projection.
 * @returns disposer for the service and its subscriptions.
 */
export function provideSpaceFiles(ctx: Context, store: SpaceScreenStore): () => void {
  const scope = createSnapshotStore<SpaceFilesScope>({ kind: 'pending' })
  const t = ctx.locale.bind('space')
  let previousKey: string | undefined
  const publish = (value: SpaceFilesScope): void => {
    const key = JSON.stringify([value, store.getSnapshot().referenceAccessVersion])
    if (key === previousKey) return
    previousKey = key
    scope.set(value)
  }
  const sync = (): void => {
    const { snapshot, spaceId, actorId, status, referenceAccessVersion } = store.getSnapshot()
    if (snapshot === null || snapshot.space.id !== spaceId || status !== 'ready' || snapshot.space.archived) {
      publish({ kind: status === 'loading' ? 'pending' : 'unavailable' }); return
    }
    const directories = ctx.workspaces.list.getSnapshot()
    const paths = new Map<string, string>(directories.phase === 'ready' ? directories.items.map(item => [item.workspaceId, item.path]) : [])
    publish({ kind: 'ready', spaceId, spaceName: snapshot.space.title, actorId: actorId ?? 'owner', accessVersion: referenceAccessVersion ?? 0,
      mounts: snapshot.mounts.filter(mount => mount.status === 'active').map((mount) => {
        const path = paths.get(mount.directoryWorkspaceId)
        return { id: mount.id, label: mount.label ?? mount.directoryWorkspaceId, ...(path === undefined ? {} : { path }) }
      }) })
  }
  const authorize = (spaceId: string, mountId: string): string => {
    const current = scope.getSnapshot()
    if (current.kind !== 'ready' || current.spaceId !== spaceId || !current.mounts.some(mount => mount.id === mountId)) {
      throw new Error(t('workbench.unavailableFocus'))
    }
    return current.actorId
  }
  const stop = store.subscribe(sync)
  const stopDirectories = ctx.workspaces.list.subscribe(sync)
  sync()
  const source: SpaceFilesSource = {
    getSnapshot: scope.getSnapshot, subscribe: scope.subscribe,
    async browse(spaceId, mountId, relativePath, signal) {
      signal.throwIfAborted()
      const actorId = authorize(spaceId, mountId)
      const authority = previousKey
      const result = await ctx.remote.space.browseProject({ spaceId, mountId, relativePath, actorId })
      signal.throwIfAborted()
      if (authorize(spaceId, mountId) !== actorId || authority !== previousKey) throw new Error(t('workbench.unavailableFocus'))
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    async read(spaceId, mountId, relativePath, signal) {
      signal.throwIfAborted()
      const actorId = authorize(spaceId, mountId)
      const authority = previousKey
      const result = await ctx.remote.space.readProject({ spaceId, mountId, relativePath, actorId }, signal)
      signal.throwIfAborted()
      if (authorize(spaceId, mountId) !== actorId || authority !== previousKey) throw new Error(t('workbench.unavailableFocus'))
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    },
    openSpace(spaceId) {
      const restore = (): void => {
        if (store.getSnapshot().spaceId !== spaceId) throw new Error(t('workbench.unavailableFocus'))
        store.navigate('home')
        ctx.layout.selectPanel('spaces' as MainPanelId)
      }
      restore()
      ctx.navigationTrail.visit({ id: `space-home:${spaceId}`, label: t('space.label'), restore })
    },
    manageMounts(spaceId) {
      if (store.getSnapshot().spaceId !== spaceId) return
      const restore = (): void => {
        if (store.getSnapshot().spaceId !== spaceId) throw new Error(t('workbench.unavailableFocus'))
        store.navigate('settings-folders')
        ctx.layout.selectPanel('spaces' as MainPanelId)
      }
      restore()
      ctx.navigationTrail.visit({ id: `space-mounts:${spaceId}`, label: t('mount.add'), restore })
    },
    discuss(spaceId, mountId, path) {
      authorize(spaceId, mountId)
      const mount = store.getSnapshot().snapshot?.mounts.find(item => item.id === mountId)
      if (mount) ctx.uiWorkspace.startSession(mount.directoryWorkspaceId as WorkspaceId, { prompt: t('files.discuss', { path }), clearPreviousDraft: true })
    },
  }
  const dispose = ctx.provide('spaceFiles', source)
  return () => { stop(); stopDirectories(); dispose() }
}
