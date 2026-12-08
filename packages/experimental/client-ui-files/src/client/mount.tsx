/** Browser registration of the Files page: main panel, sidebar tree, toast stack, and the workspace file bridge. */

import type { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain/remote'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { en, NS, zh, type FilesKey } from './locales.ts'
import { registerFilesEntityAdapters } from './entity-adapters.tsx'
import { FilesPage } from './FilesPage.tsx'
import { FilesSidebar } from './FilesSidebar.tsx'
import { FilesToasts } from './FilesToasts.tsx'
import { bindRuntime, type MountedLocalFolder, type Translate } from './runtime.tsx'
import { resetFsState, setFsState } from './store.ts'
import './kinds.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Files page copy. */
    files: FilesKey
  }
}

interface DuckSpaceSnapshot {
  readonly space?: { readonly mountWorkspaceId?: string | null }
  readonly mounts?: readonly { readonly directoryWorkspaceId?: string; readonly status?: string }[]
}

interface DuckSpaceRemote {
  readonly snapshot?: (
    req: { readonly spaceId: string },
  ) => Promise<{ readonly ok: true; readonly value: DuckSpaceSnapshot } | { readonly ok: false }>
}

interface DuckSessionRemote {
  readonly openWorkspacePath?: (
    req: { readonly path: string; readonly action?: 'open' | 'reveal' },
  ) => Promise<{ readonly ok: boolean }>
}

interface DuckWorkspacesService {
  readonly list?: {
    getSnapshot(): { readonly items: readonly { readonly workspaceId: string; readonly title?: string; readonly path?: string }[] }
  }
}

function folderBaseName(dirPath: string): string {
  const cleaned = dirPath.replace(/[/\\]+$/u, '')
  const parts = cleaned.split(/[/\\]/u)
  return parts[parts.length - 1] || cleaned
}

function joinMountedPath(rootPath: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/^[/\\]+/u, '')
  if (cleanRel === '') return rootPath
  const sep = rootPath.includes('\\') ? '\\' : '/'
  const trimmedRoot = rootPath.replace(/[/\\]+$/u, '')
  const normalizedRel = sep === '\\' ? cleanRel.replaceAll('/', '\\') : cleanRel
  return `${trimmedRoot}${sep}${normalizedRel}`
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

  const openFolderSettings = (): void => {
    if (typeof ctx.get !== 'function') return
    const navigateSetup = lab.optionalService(ctx, 'uiSpaceNavigateSetup') as (
      (destination: 'home' | 'members' | 'settings' | 'settings-folders' | 'project' | 'mounts') => void
    ) | undefined
    if (navigateSetup !== undefined) {
      navigateSetup('settings-folders')
      return
    }
    const uiSpace = lab.optionalService(ctx, 'uiSpace') as {
      readonly navigate?: (destination: 'settings-folders' | 'settings') => void
    } | undefined
    uiSpace?.navigate?.('settings-folders')
  }

  const resolveMountedFolder = async (): Promise<MountedLocalFolder | null> => {
    if (typeof ctx.get !== 'function') return null
    const spaceId = ctx.get('uiSpaceMembers')?.getSnapshot().spaceId ?? null
    if (spaceId === null) return null
    const spaceRemote = lab.optionalService(ctx, 'remote.space') as DuckSpaceRemote | undefined
    if (spaceRemote?.snapshot === undefined) return null
    const result = await spaceRemote.snapshot({ spaceId })
    if (!result.ok) return null
    const activeMount = result.value.mounts?.find(item => item.status === 'active' || item.status === undefined)
    const workspaceId = result.value.space?.mountWorkspaceId ?? activeMount?.directoryWorkspaceId
    if (workspaceId === undefined || workspaceId === '') return null
    const workspaces = lab.optionalService(ctx, 'workspaces') as DuckWorkspacesService | undefined
    const match = workspaces?.list?.getSnapshot().items.find(item => item.workspaceId === workspaceId)
    if (match?.path === undefined || match.path.trim() === '') return null
    const title = typeof match.title === 'string' && match.title.trim() !== ''
      ? match.title.trim()
      : folderBaseName(match.path)
    return { id: workspaceId, title, path: match.path }
  }

  const resolveMountedRootPath = async (): Promise<string | undefined> => {
    const folder = await resolveMountedFolder()
    return folder?.path
  }

  const openMountedPath = async (relativePath: string, action: 'open' | 'reveal'): Promise<boolean> => {
    if (typeof ctx.get !== 'function') return false
    const sessionRemote = (
      (ctx.remote as { readonly session?: DuckSessionRemote } | undefined)?.session
      ?? (lab.optionalService(ctx, 'remote.session') as DuckSessionRemote | undefined)
    )
    if (sessionRemote?.openWorkspacePath === undefined) return false
    const rootPath = await resolveMountedRootPath()
    if (rootPath === undefined || rootPath.trim() === '') return false
    const absolutePath = joinMountedPath(rootPath, relativePath)
    try {
      const response = await sessionRemote.openWorkspacePath(
        action === 'reveal' ? { path: absolutePath, action: 'reveal' } : { path: absolutePath },
      )
      return  response.ok
    } catch (_openFailed) {
      return false
    }
  }

  const mountLocalFolder = async (): Promise<MountedLocalFolder | null> => {
    if (typeof ctx.get !== 'function') return null
    const mountDirectory = lab.optionalService(ctx, 'uiSpaceMountDirectory') as (
      () => Promise<MountedLocalFolder | null>
    ) | undefined
    if (mountDirectory === undefined) {
      openFolderSettings()
      return null
    }
    const mounted = await mountDirectory()
    if (mounted !== null) {
      setFsState({ noDirectory: false, mountedFolder: mounted })
      if (typeof ctx.workspaceStore.act === 'function') {
        await ctx.workspaceStore.act('syncFiles', {}).catch(() => undefined)
      }
      if (typeof ctx.workspaceStore.load === 'function') {
        await ctx.workspaceStore.load('file').catch(() => undefined)
      }
    }
    return mounted
  }

  ctx.effect(() => {
    const unbind = bindRuntime({
      ws: ctx.workspaceStore,
      readBody: async (id) => {
        const result = await ctx.remote.workspace.get({ kind: 'file', id: id as EntityId })
        const body = result.ok ? result.value?.body : undefined
        return typeof body === 'string' ? body : undefined
      },
      openFilesPage: () => { ctx.layout.selectPanel(FILES_PANEL_ID) },
      openFolderSettings,
      mountLocalFolder,
      revealInSystem: relativePath => openMountedPath(relativePath, 'reveal'),
      openWithSystemApp: relativePath => openMountedPath(relativePath, 'open'),
      hasMounts: async () => {
        if (typeof ctx.get !== 'function') return undefined
        const spaceId = ctx.get('uiSpaceMembers')?.getSnapshot().spaceId ?? null
        if (spaceId === null) return undefined
        const spaceRemote = lab.optionalService(ctx, 'remote.space') as DuckSpaceRemote | undefined
        if (spaceRemote?.snapshot === undefined) return undefined
        const result = await spaceRemote.snapshot({ spaceId })
        if (!result.ok || !Array.isArray(result.value.mounts)) return undefined
        return result.value.mounts.length > 0
      },
      getMountedFolder: resolveMountedFolder,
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
