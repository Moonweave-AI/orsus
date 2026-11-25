/** Register the root-scoped Files page and its peer sidebar section. */
import type { Context } from '@moonweaveai/cordis'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { SpaceFiles, SpaceFilesSidebar, type SpaceFilesSelection } from './SpaceFiles.tsx'

const ID = 'space-files' as MainPanelId

/**
 * Register the Files page while the active Space provider and Shell are available.
 * @param ctx - Injected Space file authority and layout services.
 */
export function registerSpaceFiles(ctx: Context): void {
  const t = ctx.locale.bind('sidebarFiles')
  const source = ctx.spaceFiles
  const trail = ctx.navigationTrail
  const selection = createSnapshotStore<SpaceFilesSelection | undefined>(undefined)
  const lifetime = new AbortController()
  let previousScope = source.getSnapshot()
  ctx.effect(() => {
    const stop = source.subscribe(() => {
      const next = source.getSnapshot()
      if (next.kind === 'pending') return
      if (previousScope.kind === 'ready' && (next.kind === 'unavailable'
        || next.spaceId !== previousScope.spaceId || next.actorId !== previousScope.actorId)) {
        selection.set(undefined)
        trail.clear()
      } else if (next.kind === 'ready' && previousScope.kind === 'ready'
        && previousScope.mounts.some(mount => !next.mounts.some(candidate => candidate.id === mount.id))) {
        const current = selection.getSnapshot()
        if (current !== undefined && !next.mounts.some(mount => mount.id === current.mountId)) selection.set(undefined)
        trail.clear()
      }
      previousScope = next
    })
    return () => {
      stop()
      lifetime.abort()
    }
  }, 'ui-sidebar-files: Space authority')

  const show = (target?: SpaceFilesSelection): void => {
    lifetime.signal.throwIfAborted()
    const current = source.getSnapshot()
    if (target !== undefined && (current.kind !== 'ready'
      || target.spaceId !== current.spaceId || target.actorId !== current.actorId
      || !current.mounts.some(mount => mount.id === target.mountId))) {
      throw new Error('Space folder is no longer available')
    }
    ctx.layout.selectPanel(ID)
    selection.set(target)
  }
  const openFiles = (): void => {
    if (ctx.layout.panelInfo.getSnapshot().activePanelId === ID) return
    show()
    trail.clear()
    trail.visit({ id: 'panel:space-files', label: t('type.label'), restore: () => { show() } })
  }
  const openSelection = (target: SpaceFilesSelection, fromSidebar = false): void => {
    const reset = fromSidebar && ctx.layout.panelInfo.getSnapshot().activePanelId !== ID
    show(target)
    if (reset) trail.clear()
    trail.visit({
      id: 'panel:space-files',
      label: t('type.label'),
      restore: () => { show(target) },
    })
  }

  const operations = {
    browse: source.browse.bind(source),
    read: source.read.bind(source),
    openSelection,
    ...(source.openSpace === undefined ? {} : { openSpace: source.openSpace.bind(source) }),
    ...(source.manageMounts === undefined ? {} : { manageMounts: source.manageMounts.bind(source) }),
    ...(source.discuss === undefined ? {} : { discuss: source.discuss.bind(source) }),
  }
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: ID, locale: 'sidebarFiles',
    inject: () => ({ hooks: { scope: source, selection }, ...operations }),
  }, SpaceFiles)), 'ui-sidebar-files: Space Files panel')
  ctx.effect(() => ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: 'space-files', order: 20, locale: 'sidebarFiles',
    inject: () => ({
      hooks: { scope: source, selection }, openFiles,
      openSelection: (target: SpaceFilesSelection) => { openSelection(target, true) },
    }),
  }, SpaceFilesSidebar)), 'ui-sidebar-files: Space Files navigation')
}
