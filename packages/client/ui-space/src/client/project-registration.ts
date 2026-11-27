/**
 * Registrations that expose linked-project files to the Client: the Files panel, its sidebar
 * tree and path, and the frame-wide file-action notice.
 * @module @moonweaveai/dsh-client-ui-space/client/project-registration
 */

import type { Context } from '@moonweaveai/cordis'
import type { HostObservable } from '@moonweaveai/dsh-client-ui-slots'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type { WorkspaceId } from '@moonweaveai/dsh-api-workspace-controller/types'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { SpaceInjected } from './index.ts'
import { ProjectFileOpenNotice } from './ProjectFileOpenNotice.tsx'
import { SpaceFilesPage } from './SpaceFilesPage.tsx'
import { SpaceFilesSidebar } from './SpaceFilesSidebar.tsx'
import { filesBreadcrumbs } from './files-breadcrumbs.ts'
import { createFilesTreeStore } from './tree-state.ts'
import type { SpaceScreen, SpaceScreenStore } from './store.ts'

/** Main panel that shows the Files workbench. */
export const FILES_PANEL_ID = 'space-files' as MainPanelId

/** The Space values and commands that project surfaces render from. */
export interface ProjectSurfaceFace extends Pick<SpaceInjected, 't' | 'actions' | 'openContentReference' | 'loadContentReferences'> {
  readonly hooks: { readonly space: HostObservable<SpaceScreen> }
}

/**
 * Mount the Files panel, its sidebar tree and path, and the frame-wide file-action notice.
 * @param ctx - browser context of this Space instance.
 * @param store - screen that owns mount authority and project state.
 * @param face - Space values and commands shared with the other Space slot entries.
 * @param spacePanelId - panel that holds Space settings.
 */
export function registerProjectFiles(ctx: Context, store: SpaceScreenStore, face: ProjectSurfaceFace,
  spacePanelId: MainPanelId): void {
  const openFiles = (): void => {
    store.cancelReferenceNavigation()
    ctx.layout.selectPanel(FILES_PANEL_ID)
  }
  const manageFolders = (): void => {
    store.navigate('settings-folders')
    ctx.layout.selectPanel(spacePanelId)
  }
  // A new work session never replaces the draft of a reused blank, and file drafts stay in this Space screen.
  const openInSession = (mountId: string | null, relativePath: string): void => {
    const { snapshot } = store.getSnapshot()
    const mount = snapshot?.mounts.find(item => item.status === 'active' && (item.id === mountId
      || (mountId === null && item.directoryWorkspaceId === snapshot.space.mountWorkspaceId)))
    if (mount === undefined) return
    ctx.uiWorkspace.startSession(mount.directoryWorkspaceId as WorkspaceId,
      { prompt: face.t('files.discuss', { path: relativePath }), fresh: true })
  }
  const shared = { t: face.t, actions: face.actions, hooks: face.hooks }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: FILES_PANEL_ID, locale: 'space', inject: () => ({
      ...shared, openContentReference: face.openContentReference, loadContentReferences: face.loadContentReferences,
      manageFolders, openInSession,
    }),
  }, SpaceFilesPage))
  const tree = createFilesTreeStore()
  const filesTreeOpen: HostObservable<boolean> = {
    getSnapshot: () => tree.source.getSnapshot().open,
    subscribe: listener => tree.source.subscribe(listener),
  }
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: FILES_PANEL_ID, order: 20, locale: 'space', inject: () => ({
      ...shared, hooks: { ...face.hooks, filesTreeOpen }, setFilesTreeOpen: tree.setOpen, openFiles, manageFolders,
    }),
  }, SpaceFilesSidebar))
  ctx.effect(() => {
    const crumbs = filesBreadcrumbs({
      screen: face.hooks.space, t: key => face.t(key),
      subscribeLocale: listener => ctx.locale.subscribe(listener), open: openFiles,
    })
    const unregister = ctx.breadcrumbs.register(FILES_PANEL_ID, crumbs.source)
    return () => { unregister(); crumbs.dispose() }
  }, 'ui-space: files breadcrumbs')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'space.project-file-notice', locale: 'space', inject: () => face,
  }, ProjectFileOpenNotice))
}
