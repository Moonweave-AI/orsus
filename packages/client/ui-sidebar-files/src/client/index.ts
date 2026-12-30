/**
 * Browser half: register `files` as a right-Sidebar tab type.
 *
 * The public two-stage path, unmodified: the type into `ctx.sidebarRightTabs`,
 * the body into the keyed `sidebar.right.pane.tab` seat and the chip title into
 * the keyed `sidebar.right.pane.tab.title` seat, both under the type's `id`.
 *
 * The file split is this package's layering: what the type IS
 * (`definition.tsx`), what it keeps (`store.ts`), how it lists (`face.ts`), what
 * it draws (`FilesBody.tsx`, `FilesTitle.tsx`), what it says (`locales.ts`),
 * and this module, which only wires them together.
 */
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { DirectoryListing, WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import { FILES_ID, filesDefinition } from './definition.tsx'
import {
  createList, createPendingLocationList, createWatch, filesFace,
  type SidebarSessionFolder,
} from './face.ts'
import { FilesBody } from './FilesBody.tsx'
import { FilesTitle } from './FilesTitle.tsx'
import { en, zh } from './locales.ts'
import { createFilesStore } from './store.ts'

export type { SidebarFilesKey } from './locales.ts'
export type { DirLevel, FilesState, FilesTabState, LevelState } from './store.ts'
export type { FilesInjected, ListWorkspaceDirectory, SidebarSessionFolder, WorkspaceFilesListRemote } from './face.ts'
export type { FilesBodyProps } from './FilesBody.tsx'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface SlotMap {
    /** Workspace directory actions after the file tree's reload control. */
    'sidebar.right.tab.files.actions': {
      kind: 'list'
      scope: 'session'
      owner: {
        /** Absolute directory path displayed by the file tree. */
        readonly absolutePath: string
      }
    }
  }
}

/** This package's copy namespace. */
const NS = 'sidebarFiles'

/**
 * Required browser services: the tab registry, the keyed seat, the Remote
 * carrier and its namespace, and copy.
 */
export const inject = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'remote', 'remote.workspaceFiles']

/**
 * Client plugin body: register the type, its dictionaries, its body, and its chip title.
 * @param ctx - client root context carrying the registry, the slots, and the Remote face.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.inject(['shortcuts'], (ctx) => {
    ctx.effect(() => ctx.shortcuts.register({
      id: 'workspace.files' as ShortcutCommandId, label: () => t('guide.title'), aliases: ['workspace files', 'files'],
      defaults: {
        'desktop:macos': { code: 'KeyP', modifiers: ['primary'] },
        'desktop:windows': { code: 'KeyP', modifiers: ['primary'] },
        'desktop:linux': { code: 'KeyP', modifiers: ['primary'] },
        'web:macos': { code: 'KeyP', modifiers: ['primary', 'alt'] },
        'web:windows': { code: 'KeyP', modifiers: ['primary', 'alt'] },
      },
      // Each tab plugin owns its command's availability, localized refusal, and tab kind.
      regions: ['page', 'editable', 'terminal'], modals: [],
      resolve: ({ target: element }) => ctx.sidebarRight.resolveTabShortcut('files', element, () => t('shortcut.noSession')),
    }), 'ui-sidebar-files: shortcut')
  })
  ctx.effect(() => ctx.sidebarRightTabs.register(filesDefinition(t)), 'ui-sidebar-files: files type')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-sidebar-files: dictionaries')

  const store = createFilesStore()
  interface OptionalUiWorkspace {
    readonly currentFolder?: HostObservable<SidebarSessionFolder | undefined>
    readonly mainConversation?: HostObservable<{ readonly sessionId?: SessionId }>
    readonly locationOf?: (sessionId: SessionId) => HostObservable<SidebarSessionFolder | undefined>
    readonly listDirectory?: (
      path?: string,
      signal?: AbortSignal,
      location?: WorkspaceLocation,
      options?: { readonly fresh?: boolean },
    ) => Promise<DirectoryListing>
  }
  const getUiWorkspace = (): OptionalUiWorkspace | undefined =>
    (ctx as { get?: (name: string) => unknown }).get?.('uiWorkspace') as OptionalUiWorkspace | undefined

  const folderSources = new Map<SessionId, HostObservable<SidebarSessionFolder | undefined>>()
  const observeSessionFolder = (sessionId: SessionId): HostObservable<SidebarSessionFolder | undefined> => {
    const existing = folderSources.get(sessionId)
    if (existing !== undefined) return existing
    const source: HostObservable<SidebarSessionFolder | undefined> = {
      getSnapshot: () => {
        const uiWs = getUiWorkspace()
        if (uiWs === undefined) return undefined
        const own = uiWs.locationOf?.(sessionId).getSnapshot()
        const current = uiWs.currentFolder?.getSnapshot()
        const mainId = uiWs.mainConversation?.getSnapshot().sessionId
        const isMain = mainId === undefined || mainId === sessionId
        if (isMain && current?.phase === 'pending') return current
        return own ?? (isMain ? current : undefined)
      },
      subscribe: (listener) => {
        const uiWs = getUiWorkspace()
        if (uiWs === undefined) return () => undefined
        const disposers: (() => void)[] = []
        const own = uiWs.locationOf?.(sessionId)
        if (own !== undefined) disposers.push(own.subscribe(listener))
        if (uiWs.currentFolder !== undefined) disposers.push(uiWs.currentFolder.subscribe(listener))
        if (uiWs.mainConversation !== undefined) disposers.push(uiWs.mainConversation.subscribe(listener))
        return () => { for (const dispose of disposers) dispose() }
      },
    }
    folderSources.set(sessionId, source)
    return source
  }

  const resolveLocation = (sessionId: string, root: string): WorkspaceLocation | undefined => {
    const workspaces = (ctx as { get?: (name: string) => unknown }).get?.('workspaces') as {
      readonly list?: {
        readonly getSnapshot: () => {
          readonly items: readonly {
            readonly path: string
            readonly sessionIds: readonly string[]
            readonly location?: WorkspaceLocation
          }[]
        }
      }
    } | undefined
    const items = workspaces?.list?.getSnapshot().items
    if (items === undefined) return undefined
    const match = items.find(item => item.sessionIds.includes(sessionId)) ?? items.find(item => item.path === root)
    return match?.location
  }

  const pendingList = createPendingLocationList(async (path, signal, location, options) => {
    const uiWs = getUiWorkspace()
    if (uiWs?.listDirectory === undefined) throw new Error('directory listing unavailable')
    return await uiWs.listDirectory(path, signal, location, options)
  })

  const inject = filesFace(
    createList(ctx.remote),
    createWatch(ctx.remote),
    resolveLocation,
    observeSessionFolder,
    pendingList,
  )
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    {
      name: 'sidebar.right.pane.tab', key: FILES_ID, locale: NS, store, inject,
      children: { 'sidebar.right.tab.files.actions': { kind: 'list', scope: 'session' } },
    },
    FilesBody,
  )), 'ui-sidebar-files: files tab body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: FILES_ID },
    FilesTitle,
  )), 'ui-sidebar-files: files tab title')
}
