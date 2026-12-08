/** Browser registration of the Files page: main panel, sidebar tree, toast stack, and the workspace file bridge. */

import type { Context } from '@moonweaveai/cordis'
import { createDerivedStore, createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { Crumb, MainPanelId, PeekId, PeekKind } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type {} from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain/remote'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { en, NS, zh, type FilesKey } from './locales.ts'
import { registerFilesEntityAdapters } from './entity-adapters.tsx'
import { FilePeek } from './FilePeek.tsx'
import { FilesPage } from './FilesPage.tsx'
import { FilesSidebar } from './FilesSidebar.tsx'
import { FilesToasts } from './FilesToasts.tsx'
import {
  bindRuntime,
  type FileBinaryPayload,
  type FileOfficePreview,
  type MountedLocalFolder,
  type Translate,
} from './runtime.tsx'
import { requestOpenEntity, resetFsState, setFsState } from './store.ts'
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

interface DuckSessionsService {
  getSnapshot?(): { readonly ids?: readonly string[] }
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  m4v: 'video/mp4',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

function guessMimeFromName(name: string): string {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    chunks.push(String.fromCharCode(...slice))
  }
  return btoa(chunks.join(''))
}

function parseOfficePreview(raw: unknown): FileOfficePreview | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const format = rec['format']
  const valid = new Set(['docx', 'xlsx', 'pptx', 'csv', 'markdown', 'json', 'text', 'unsupported'])
  if (typeof format !== 'string' || !valid.has(format)) return null
  const sheets = Array.isArray(rec['sheets'])
    ? rec['sheets'].flatMap((entry) => {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return []
      const s = entry as Record<string, unknown>
      if (typeof s['name'] !== 'string' || !Array.isArray(s['rows'])) return []
      const rows = s['rows']
        .filter((row): row is unknown[] => Array.isArray(row))
        .map(row => row.map((cell) => {
          if (typeof cell === 'string') return cell
          if (typeof cell === 'number' || typeof cell === 'boolean') return String(cell)
          if (cell == null) return ''
          return JSON.stringify(cell)
        }))
      return [{ name: s['name'], rows }]
    })
    : undefined
  const slides = Array.isArray(rec['slides'])
    ? rec['slides'].flatMap((entry) => {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return []
      const s = entry as Record<string, unknown>
      if (typeof s['index'] !== 'number' || !Array.isArray(s['lines'])) return []
      return [{ index: s['index'], lines: s['lines'].filter((line): line is string => typeof line === 'string') }]
    })
    : undefined
  return {
    format: format as FileOfficePreview['format'],
    ...(typeof rec['text'] === 'string' ? { text: rec['text'] } : {}),
    ...(typeof rec['html'] === 'string' ? { html: rec['html'] } : {}),
    ...(sheets !== undefined && sheets.length > 0 ? { sheets } : {}),
    ...(slides !== undefined && slides.length > 0 ? { slides } : {}),
    ...(rec['truncated'] === true ? { truncated: true } : {}),
  }
}

const FILE_PEEK_KIND = 'file' as PeekKind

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

  const readBinary = async (id: string, relativePath: string, name: string): Promise<FileBinaryPayload | undefined> => {
    const mime = guessMimeFromName(name)
    try {
      const entity = await ctx.remote.workspace.get({ kind: 'file', id: id as EntityId })
      if (entity.ok && entity.value !== null) {
        const record = entity.value as Record<string, unknown>
        const dataUrl = typeof record['dataUrl'] === 'string' ? record['dataUrl'] : undefined
        const dataBase64 = typeof record['dataBase64'] === 'string' ? record['dataBase64'] : undefined
        const body = typeof record['body'] === 'string' ? record['body'] : undefined
        if (dataUrl !== undefined && dataUrl !== '') {
          return { url: dataUrl, mime, ...(dataBase64 === undefined ? {} : { base64: dataBase64 }) }
        }
        if (dataBase64 !== undefined && dataBase64 !== '') {
          return { url: `data:${mime};base64,${dataBase64}`, mime, base64: dataBase64 }
        }
        if (body !== undefined && body.trim() !== '') {
          const trimmed = body.trim()
          if (/^(?:data:|https?:\/\/|blob:)/iu.test(trimmed)) return { url: trimmed, mime }
          if (name.toLowerCase().endsWith('.svg') && trimmed.includes('<svg')) {
            return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`, mime: 'image/svg+xml' }
          }
        }
      }
    } catch (_getErr: unknown) {
      // Fall through to workspaceFiles.readBytes below.
    }

    const wfRemote = 'workspaceFiles' in ctx.remote ? ctx.remote.workspaceFiles : undefined
    if (typeof wfRemote === 'object' && 'readBytes' in wfRemote && typeof wfRemote.readBytes === 'function') {
      const sessions = typeof ctx.get === 'function' ? (lab.optionalService(ctx, 'sessions') as DuckSessionsService | undefined) : undefined
      const sessionId = sessions?.getSnapshot?.().ids?.[0]
      const rootPath = await resolveMountedRootPath()
      const targetPath = rootPath !== undefined && rootPath.trim() !== '' ? joinMountedPath(rootPath, relativePath) : relativePath
      if (sessionId !== undefined && sessionId !== '') {
        try {
          const readBytes = wfRemote.readBytes as (
            scope: never,
            path: string,
            options: Readonly<Record<string, never>>,
          ) => Promise<{ readonly ok: true; readonly value: { readonly bytes: Uint8Array } } | { readonly ok: false }>
          const res = await readBytes(sessionId as never, targetPath, {})
          if (res.ok && res.value.bytes instanceof Uint8Array) {
            const copy = new Uint8Array(res.value.bytes)
            const base64 = bytesToBase64(copy)
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
              const blob = new Blob([copy], { type: mime })
              const url = URL.createObjectURL(blob)
              return {
                url,
                mime,
                base64,
                revoke: () => {
                  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
                },
              }
            }
            return { url: `data:${mime};base64,${base64}`, mime, base64 }
          }
        } catch (_bytesErr: unknown) {
          // Binary read unavailable in this host.
        }
      }
    }
    return undefined
  }

  const previewOffice = async (name: string, mime: string, dataBase64: string): Promise<FileOfficePreview | null> => {
    if (typeof ctx.workspaceStore.act !== 'function') return null
    try {
      const res = await ctx.workspaceStore.act('previewDocAsset', { name, mediaType: mime, dataBase64 })
      return res.ok ? parseOfficePreview(res.value) : null
    } catch (_previewErr: unknown) {
      return null
    }
  }

  ctx.effect(() => {
    const unbind = bindRuntime({
      ws: ctx.workspaceStore,
      readBody: async (id) => {
        const result = await ctx.remote.workspace.get({ kind: 'file', id: id as EntityId })
        const body = result.ok ? result.value?.body : undefined
        return typeof body === 'string' ? body : undefined
      },
      readBinary,
      previewOffice,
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

  const openFullFile = (fileId: string): void => {
    requestOpenEntity('file', fileId)
    ctx.layout.selectPanel(FILES_PANEL_ID)
  }

  let sidePeekAvailable = false
  ctx.inject(['sidePeek'], (peekScope) => {
    peekScope.slots.inject('shell.peek', () => peekScope.slots.register({
      name: 'shell.peek',
      key: FILE_PEEK_KIND,
      locale: NS,
      inject: () => ({
        ws: ctx.workspaceStore,
        t,
        openInFiles: openFullFile,
      }),
    }, FilePeek))
    peekScope.effect(() => {
      sidePeekAvailable = true
      const disposePeek = peekScope.sidePeek.register(FILE_PEEK_KIND, {
        crumbs: (peekId) => {
          const derived = createDerivedStore<readonly Crumb[]>(() => {
            const view = ctx.workspaceStore.view('file') as { readonly items?: readonly { readonly id: string; readonly name: string }[] } | undefined
            const found = view?.items?.find(item => item.id === String(peekId))
            return [{ id: `file:${peekId}`, label: found?.name ?? t('files') }]
          }, items => items.map(item => `${item.id}:${item.label}`).join('\0'), [
            listener => (typeof ctx.workspaceStore.subscribe === 'function' ? ctx.workspaceStore.subscribe(listener) : () => undefined),
            listener => ctx.locale.subscribe(listener),
          ])
          return derived.source
        },
        expand: (peekId) => {
          openFullFile(peekId)
        },
      })
      return () => {
        sidePeekAvailable = false
        disposePeek()
      }
    }, 'client-ui-files: side peek')
  })

  const openFile = (id: string, mode: 'peek' | 'main'): void => {
    if (mode === 'peek' && sidePeekAvailable && typeof ctx.get === 'function') {
      const sidePeek = ctx.get('sidePeek')
      if (sidePeek !== undefined) {
        try {
          if (sidePeek.open({ kind: FILE_PEEK_KIND, id: id as PeekId })) return
        } catch (_peekErr: unknown) {
          // Fall back to main Files workbench when shell.peek slot is unavailable.
        }
      }
    }
    openFullFile(id)
  }

  ctx.inject(['entityRegistry'], (entityScope) => {
    entityScope.effect(() => registerFilesEntityAdapters({
      entityRegistry: entityScope.entityRegistry,
      ws: ctx.workspaceStore,
      t,
      openFilesPage: () => { ctx.layout.selectPanel(FILES_PANEL_ID) },
      openFile,
    }), 'client-ui-files: entity adapters')
  })
}
