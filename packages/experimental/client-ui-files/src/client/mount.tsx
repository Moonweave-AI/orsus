/** Browser registration of the Files page: main panel, sidebar tree, toast stack, and the workspace file bridge. */

import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-entity-surface/client'
import type { MainPanelId } from '@moonweaveai/cantilune-client-ui-layout/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type {} from '@moonweaveai/cantilune-client-ui-sidebar/client'
import type {} from '@moonweaveai/cantilune-experimental-client-workspace-store/client'
import type {} from '@moonweaveai/cantilune-experimental-workspace-domain/remote'
import type { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain/types'
import { en, NS, zh, type FilesKey } from './locales.ts'
import { registerFilesEntityAdapters } from './entity-adapters.tsx'
import { FilesPage } from './FilesPage.tsx'
import { FilesSidebar } from './FilesSidebar.tsx'
import { FilesToasts } from './FilesToasts.tsx'
import { bindRuntime, type Translate } from './runtime.tsx'
import { resetFsState } from './store.ts'
import './kinds.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Files page copy. */
    files: FilesKey
  }
}

/** Main panel id of the Files page; kept from the page it replaces so remembered places still resolve. */
export const FILES_PANEL_ID = 'space-files' as MainPanelId

/** Browser services the page requires. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'remote', 'remote.workspace']

/**
 * Register the dictionaries, the Files panel, its sidebar section, and the toast stack, and bind the runtime they read.
 * @param ctx - Client Context carrying the {@link inject} services.
 */
export function registerFiles(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-files: dictionaries')
  const t = ctx.locale.bind(NS) as Translate
  ctx.effect(() => {
    const unbind = bindRuntime({
      ws: ctx.workspaceStore,
      readBody: async (id) => {
        const result = await ctx.remote.workspace.get({ kind: 'file', id: id as EntityId })
        const body = result.ok ? result.value?.body : undefined
        return typeof body === 'string' ? body : undefined
      },
      openFilesPage: () => { ctx.layout.selectPanel(FILES_PANEL_ID) },
      openFolderSettings: () => {
        if (typeof ctx.get !== 'function') return
        const uiSpace = lab.optionalService(ctx, 'uiSpace') as { readonly navigate?: (destination: 'mounts' | 'settings') => void } | undefined
        if (uiSpace?.navigate !== undefined) {
          uiSpace.navigate('mounts')
          return
        }
        const navigateSetup = lab.optionalService(ctx, 'uiSpaceNavigateSetup') as ((destination: 'home' | 'members' | 'settings' | 'project' | 'mounts') => void) | undefined
        navigateSetup?.('settings')
      },
      hasMounts: async () => {
        if (typeof ctx.get !== 'function') return undefined
        const spaceId = ctx.get('uiSpaceMembers')?.getSnapshot().spaceId ?? null
        if (spaceId === null) return undefined
        const spaceRemote = lab.optionalService(ctx, 'remote.space') as {
          readonly snapshot?: (
            req: { readonly spaceId: string },
          ) => Promise<
            | { readonly ok: true; readonly value: { readonly mounts?: readonly unknown[] } }
            | { readonly ok: false }
          >
        } | undefined
        if (spaceRemote?.snapshot === undefined) return undefined
        const result = await spaceRemote.snapshot({ spaceId })
        if (!result.ok || !Array.isArray(result.value.mounts)) return undefined
        return result.value.mounts.length > 0
      },
      spaceId: () => (typeof ctx.get === 'function' ? ctx.get('uiSpaceMembers')?.getSnapshot().spaceId ?? null : null),
      locale: () => (ctx.locale.getLocale().active.startsWith('zh') ? 'zh' : 'en'),
      t,
    })
    if (typeof ctx.workspaceStore.load === 'function') void ctx.workspaceStore.load('tab')
    return () => { unbind(); resetFsState() }
  }, 'client-ui-files: runtime')
  const crumbs = createSnapshotStore([{ id: FILES_PANEL_ID, label: t('files') }])
  ctx.effect(() => ctx.locale.subscribe(() => { crumbs.set([{ id: FILES_PANEL_ID, label: t('files') }]) }), 'client-ui-files: heading')
  ctx.effect(() => ctx.breadcrumbs.register(FILES_PANEL_ID, crumbs), 'client-ui-files: crumbs')
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: FILES_PANEL_ID, locale: NS, inject: () => ({}) }, FilesPage))
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: FILES_PANEL_ID, order: 20, locale: NS, inject: () => ({}),
  }, FilesSidebar))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'files.toasts', locale: NS, inject: () => ({}) }, FilesToasts))
  ctx.inject(['entityRegistry'], (entityScope) => {
    entityScope.effect(() => registerFilesEntityAdapters({
      entityRegistry: entityScope.entityRegistry,
      ws: ctx.workspaceStore,
      t,
      openFilesPage: () => { ctx.layout.selectPanel(FILES_PANEL_ID) },
    }), 'client-ui-files: entity adapters')
  })
}
