/** Browser registration of the Files page: main panel, sidebar tree, toast stack, and the workspace file bridge. */

import { useSyncExternalStore } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import { createDerivedStore, createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { Crumb, PeekId, PeekKind } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import { FILES_PANEL_ID } from '@moonweaveai/orsus-client-ui-slots'
import { readDocumentPreview } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type {} from '@moonweaveai/orsus-experimental-workspace-domain/remote'
import type { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { en, NS, zh, type FilesKey } from './locales.ts'
import { registerFilesEntityAdapters } from './entity-adapters.tsx'
import { FilePeek } from './FilePeek.tsx'
import { FolderSessionError, folderSessionFailure } from './folder-session.ts'
import { FilesPage } from './FilesPage.tsx'
import { FilesSidebar } from './FilesSidebar.tsx'
import { FilesToasts } from './FilesToasts.tsx'
import { FolderReadError, folderReadFailure } from './read-failure.ts'
import { reportSync } from './sync.ts'
import {
  bindRuntime,
  type FileBinaryPayload,
  type FileOfficePreview,
  type MountedLocalFolder,
  type LinkedSave,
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
  readonly requestPageAccess?: (request: {
    readonly spaceId: string
    readonly kind: 'file'
    readonly pageId: string
    readonly actorId: string
    readonly level: 'write'
  }) => Promise<{ readonly ok: boolean }>
  readonly snapshot?: (
    req: { readonly spaceId: string },
  ) => Promise<{ readonly ok: true; readonly value: DuckSpaceSnapshot } | { readonly ok: false }>
}

interface DuckSessionRemote {
  readonly openWorkspacePath?: (
    req: { readonly path: string; readonly action?: 'open' | 'reveal' },
  ) => Promise<{ readonly ok: boolean }>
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

const FILE_PEEK_KIND = 'file' as PeekKind

function stripWinExtendedPrefix(dirPath: string): string {
  const trimmed = dirPath.trim()
  if (/^\\\\\?\\UNC\\/iu.test(trimmed)) return `\\\\${trimmed.slice(8)}`
  if (/^\\\\\?\\[A-Za-z]:/u.test(trimmed)) return trimmed.slice(4)
  return trimmed
}

function folderBaseName(dirPath: string): string {
  const trimmed = stripWinExtendedPrefix(dirPath)
  if (/^[A-Za-z]:[/\\]*$/u.test(trimmed)) return `${trimmed.charAt(0).toUpperCase()}:\\`
  if (/^\\\\[^\\]+\\[^\\]+\\*$/u.test(trimmed)) return trimmed.replace(/\\+$/u, '')
  const cleaned = trimmed.replace(/[/\\]+$/u, '')
  const parts = cleaned.split(/[/\\]/u)
  return parts[parts.length - 1] || cleaned
}

function normalizeComparablePath(dirPath: string): string {
  const trimmed = stripWinExtendedPrefix(dirPath)
  if (trimmed === '') return ''
  if (/^[A-Za-z]:[/\\]*$/u.test(trimmed)) return `${trimmed.charAt(0).toLowerCase()}:\\`
  const winPath = /^[A-Za-z]:/u.test(trimmed) || trimmed.startsWith('\\\\')
  return winPath
    ? trimmed.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
    : trimmed.replace(/(?<!^)\/+$/u, '')
}

function sameWorkspaceDevice(a: WorkspaceLocation | undefined, b: WorkspaceLocation | undefined): boolean {
  const kindA = a?.kind ?? 'host'
  const kindB = b?.kind ?? 'host'
  if (kindA !== kindB) return false
  if (kindA === 'ssh' && a?.kind === 'ssh' && b?.kind === 'ssh') return a.profileId === b.profileId
  if (kindA === 'environment' && a?.kind === 'environment' && b?.kind === 'environment') {
    return a.environmentId === b.environmentId
  }
  return true
}

function joinMountedPath(rootPath: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/^[/\\]+/u, '')
  if (cleanRel === '') return rootPath
  const sep = rootPath.includes('\\') ? '\\' : '/'
  const trimmedRoot = rootPath.replace(/[/\\]+$/u, '')
  const normalizedRel = sep === '\\' ? cleanRel.replaceAll('/', '\\') : cleanRel
  return `${trimmedRoot}${sep}${normalizedRel}`
}

/** Browser services the page requires. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'remote', 'remote.workspace', 'uiSpaceMemberAccess']

/**
 * Register the dictionaries, the Files panel, its sidebar section, and the toast stack, and bind the runtime they read.
 * @param ctx - Client Context carrying the {@link inject} services.
 */
export function registerFiles(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-files: dictionaries')
  const t = ctx.locale.bind(NS) as Translate

  const openFolderSettings = (): void => {
    if (typeof ctx.get !== 'function') return
    const navigateSetup = kit.optionalService(ctx, 'uiSpaceNavigateSetup') as (
      (destination: 'home' | 'members' | 'settings' | 'settings-folders' | 'project' | 'mounts') => void
    ) | undefined
    if (navigateSetup !== undefined) {
      navigateSetup('settings-folders')
      return
    }
    const uiSpace = kit.optionalService(ctx, 'uiSpace') as {
      readonly navigate?: (destination: 'settings-folders' | 'settings') => void
    } | undefined
    uiSpace?.navigate?.('settings-folders')
  }

  const member = () => {
    const directory = ctx.get('uiSpaceMembers')?.getSnapshot()
    const actorId = directory?.members.find(entry => entry.self)?.principalId
    return directory?.spaceId && actorId ? { spaceId: directory.spaceId, actorId } : undefined
  }
  const project = () => {
    const identity = member()
    const api = ctx.get('remote.space') as typeof ctx.remote.space | undefined
    if (!identity || !api) throw new Error(t('signInFirst'))
    return { identity, api }
  }

  const manager = () => {
    const directory = ctx.get('uiSpaceMembers')?.getSnapshot()
    const self = directory?.members.find(entry => entry.self)
    return self?.role === 'owner' || self?.role === 'admin'
  }
  const live = (identity: { spaceId: string; actorId: string }) => {
    const current = member()
    return identity.spaceId === current?.spaceId && identity.actorId === current.actorId && manager()
  }
  const managedRoot = (path: string, spaceId: string): boolean => {
    const parts = path.split(/[/\\]/u).filter(Boolean)
    return parts.at(-2) === 'workspaces' && (parts.at(-1) === spaceId || parts.at(-1) === 'default')
  }

  const accessOf = (mount: { readonly access?: 'read' | 'write' | undefined }, isManaged: boolean): 'read' | 'write' =>
    isManaged ? 'write' : mount.access ?? 'write'

  const isMountMissing = async (
    api: typeof ctx.remote.space,
    identity: { spaceId: string; actorId: string },
    mountId: string,
  ): Promise<boolean> => {
    if (typeof api.browseProject !== 'function') return false
    try {
      const check = await api.browseProject({ ...identity, mountId, relativePath: '' })
      if (check.ok) return false
      const code = (check as { readonly error?: { readonly code?: string } }).error?.code
      return code === 'space-project/invalid-path' || code === 'space-project/not-found'
    } catch (_probeErr) {
      return false
    }
  }

  const folderFor = async (workspaceId?: string, probeMissing = false): Promise<MountedLocalFolder | null> => {
    if (!member() || !manager()) return null
    const { api, identity } = project()
    const result = await api.snapshot(identity)
    if (!result.ok) {
      if (workspaceId !== undefined) throw new FolderSessionError(folderSessionFailure(result.error), result.error)
      return null
    }
    if (!live(identity) || result.value.space.id !== identity.spaceId) return null
    const primary = result.value.space.mountWorkspaceId
    const mount = result.value.mounts.find(item => item.status === 'active' && item.directoryWorkspaceId === (workspaceId ?? primary)) as (
      (typeof result.value.mounts)[number] & { readonly access?: 'read' | 'write' }
    ) | undefined
    if (!mount) return null
    const workspace = ctx.get('workspaces')?.list.getSnapshot().items.find(item => item.workspaceId === mount.directoryWorkspaceId)
    if (!workspace?.path.trim()) return null
    const isManaged = managedRoot(workspace.path, identity.spaceId)
    const storedAccess = accessOf(mount, isManaged)
    const missing = !isManaged && probeMissing ? await isMountMissing(api, identity, mount.id) : false
    return {
      id: workspace.workspaceId, mountId: mount.id, secondary: workspace.workspaceId !== primary,
      title: mount.label?.trim() || workspace.title.trim() || folderBaseName(workspace.path),
      path: workspace.path, managedRoot: isManaged, access: storedAccess,
      ...(workspace.location === undefined ? {} : { location: workspace.location }),
      ...(missing ? { missing: true } : {}),
    }
  }

  const startFolderSession = async (workspaceId: string): Promise<void> => {
    if (!member()) throw new FolderSessionError('signInFirst')
    const { api, identity } = project()
    const access = ctx.uiSpaceMemberAccess
    const lease = access.getIdentity?.() ?? access.getSnapshot().signal
    const check = () => {
      const current = access.getSnapshot().signal
      if (!lease || lease.aborted || !current || current.aborted || !live(identity)) throw new FolderSessionError('folderAccessDenied')
    }
    check()
    const folder = await folderFor(workspaceId)
    check()
    if (!folder?.mountId) throw new FolderSessionError('folderSessionMissing')
    const verified = await api.browseProject({ ...identity, mountId: folder.mountId, relativePath: '' })
    check()
    if (!verified.ok) throw new FolderSessionError(folderSessionFailure(verified.error), verified.error)
    const workspace = ctx.get('workspaces')?.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
    const sessions = ctx.get('sessions')
    const navigation = ctx.get('uiWorkspace')
    if (!workspace || normalizeComparablePath(workspace.path) !== normalizeComparablePath(folder.path)) {
      throw new FolderSessionError('folderSessionMissing')
    }
    if (!sessions || !navigation) throw new FolderSessionError('folderSessionUnavailable')
    const sessionId = await sessions.create({
      workspaceId: workspace.workspaceId, mountedProject: { spaceId: identity.spaceId, mountId: folder.mountId },
    })
    try {
      check()
      const current = await folderFor(workspaceId)
      check()
      if (current?.mountId !== folder.mountId || normalizeComparablePath(current.path) !== normalizeComparablePath(folder.path)) {
        throw new FolderSessionError('folderSessionNotOpened')
      }
      navigation.openSession(sessionId)
    } catch (cause) {
      throw new FolderSessionError('folderSessionNotOpened', cause)
    }
  }

  const openMountedPath = async (relativePath: string, action: 'open' | 'reveal'): Promise<boolean> => {
    if (!member() || !manager()) return false
    const { api, identity } = project()
    const folder = await folderFor()
    if (!folder?.mountId || !live(identity)) return false
    const request = { ...identity, mountId: folder.mountId, relativePath }
    const file = await api.readProject(request)
    if (!live(identity)) return false
    if (file.ok) {
      if (!file.value.desktopAvailable) return false
      return (await api.openProjectPath({ ...request, action, expectedDigest: file.value.digest })).ok
    }
    if (action !== 'reveal') return false
    const directory = await api.browseProject(request)
    if (!directory.ok || !live(identity)) return false
    const remote = kit.optionalService(ctx, 'remote.session') as DuckSessionRemote | undefined
    return (await remote?.openWorkspacePath?.({ path: joinMountedPath(folder.path, relativePath), action }))?.ok === true
  }

  const mountLocalFolder = async (): Promise<MountedLocalFolder | null> => {
    if (typeof ctx.get !== 'function') return null
    const mountDirectory = kit.optionalService(ctx, 'uiSpaceMountDirectory') as (
      () => Promise<MountedLocalFolder | null>
    ) | undefined
    if (mountDirectory === undefined) {
      openFolderSettings()
      return null
    }
    const scope = member()
    if (!scope || !manager()) throw new Error(t('folderAccessDenied'))
    const active = () => live(scope)
    const beforeWorkspaceIds = new Set<string>()
    const beforePaths = new Map<string, string>()
    try {
      const { api, identity } = project()
      const before = await api.snapshot(identity)
      if (before.ok) {
        const wsItems = ctx.get('workspaces')?.list.getSnapshot().items ?? []
        for (const m of before.value.mounts) {
          if (m.status !== 'active') continue
          beforeWorkspaceIds.add(m.directoryWorkspaceId)
          const ws = wsItems.find(item => item.workspaceId === m.directoryWorkspaceId)
          if (ws?.path) beforePaths.set(normalizeComparablePath(ws.path), m.directoryWorkspaceId)
        }
      }
    } catch (_beforeErr) {
      // Snapshot check is advisory for duplicate-link feedback.
    }
    // A refusal (for example a folder linked to another Space) reaches the caller; re-linking here succeeds on the Host.
    const selected = await mountDirectory()
    if (!selected || !active()) return null
    const wasAlreadyLinked = beforeWorkspaceIds.has(selected.id)
      || (selected.path !== '' && beforePaths.has(normalizeComparablePath(selected.path)))
    let mounted = selected
    try {
      const directory = await folderFor(selected.id)
      if (!active()) return null
      if (!directory || normalizeComparablePath(directory.path) !== normalizeComparablePath(selected.path)) {
        return { ...selected, refreshFailed: true, ...(wasAlreadyLinked ? { alreadyLinked: true } : {}) }
      }
      if (directory.secondary) {
        return wasAlreadyLinked ? { ...directory, alreadyLinked: true } : directory
      }
      mounted = directory
      const result = await ctx.workspaceStore.act('syncFiles', {})
      if (!active()) return null
      if (!result.ok) return { ...mounted, refreshFailed: true, ...(wasAlreadyLinked ? { alreadyLinked: true } : {}) }
      reportSync(result.value, true)
      if (typeof ctx.workspaceStore.refetch === 'function') await ctx.workspaceStore.refetch('file')
      else await ctx.workspaceStore.load('file')
    } catch (error) {
      void error
      return active() ? { ...mounted, refreshFailed: true, ...(wasAlreadyLinked ? { alreadyLinked: true } : {}) } : null
    }
    return active() ? (wasAlreadyLinked ? { ...mounted, alreadyLinked: true } : mounted) : null
  }

  const syncStoreFiles = async (): Promise<void> => {
    try {
      const result = await ctx.workspaceStore.act('syncFiles', {})
      if (result.ok) reportSync(result.value, false)
      if (typeof ctx.workspaceStore.refetch === 'function') await ctx.workspaceStore.refetch('file')
      else await ctx.workspaceStore.load('file')
    } catch (syncErr) {
      void syncErr
    }
  }

  const unmountFolder = async (mountId: string, nextPrimaryMountId?: string | null): Promise<boolean> => {
    if (!member() || !manager()) return false
    const { api, identity } = project()
    if (typeof api.detachMount !== 'function') return false
    const detach = api.detachMount as
      (req: { readonly mountId: string; readonly nextPrimaryMountId?: string | null }) => Promise<{ readonly ok: boolean }>
    const detached = await detach(
      nextPrimaryMountId === undefined ? { mountId } : { mountId, nextPrimaryMountId },
    )
    if (!detached.ok || !live(identity)) return false
    await syncStoreFiles()
    return true
  }

  const setPrimaryFolder = async (mountId: string): Promise<boolean> => {
    if (!member() || !manager()) return false
    const { api, identity } = project()
    const setPrimary = (api as {
      readonly setPrimaryMount?:
      (req: { readonly spaceId: string; readonly mountId: string; readonly actorId: string }) => Promise<{ readonly ok: boolean }>
    }).setPrimaryMount
    if (typeof setPrimary === 'function') {
      const res = await setPrimary({ ...identity, mountId })
      if (!res.ok || !live(identity)) return false
    } else if (typeof api.snapshot === 'function' && typeof api.setMount === 'function') {
      const snap = await api.snapshot(identity)
      const target = snap.ok ? snap.value.mounts.find(m => m.id === mountId && m.status === 'active') : undefined
      if (!target) return false
      const res = await api.setMount({ spaceId: identity.spaceId, mountWorkspaceId: target.directoryWorkspaceId })
      if (!res.ok || !live(identity)) return false
    } else {
      return false
    }
    await syncStoreFiles()
    const nextPrimary = await folderFor(undefined, true).catch(() => null)
    setFsState({ mountedFolder: nextPrimary, noDirectory: nextPrimary === null })
    return true
  }

  const setFolderAccess = async (mountId: string, access: 'read' | 'write'): Promise<boolean> => {
    const scope = member()
    if (!scope || !manager()) return false
    const { api, identity } = project()
    try {
      return (await api.setMountAccess({ ...identity, mountId, access })).ok
    } catch (_connectionError) {
      return false
    }
  }

  const relocateFolder = async (oldMountId: string): Promise<MountedLocalFolder | null> => {
    const scope = member()
    if (!scope || !manager()) return null
    const { api, identity } = project()
    const before = await api.snapshot(identity)
    const oldMount = before.ok
      ? (before.value.mounts.find(item => item.id === oldMountId) as ((typeof before.value.mounts)[number] & { readonly access?: 'read' | 'write' }) | undefined)
      : undefined
    const oldWorkspaceId = oldMount?.directoryWorkspaceId
    const wasPrimary = before.ok && oldWorkspaceId !== undefined && before.value.space.mountWorkspaceId === oldWorkspaceId
    const oldAccess = oldMount?.access
    const next = await mountLocalFolder()
    if (!next || !live(scope)) return null
    if (oldAccess !== undefined && next.mountId !== undefined && next.mountId !== oldMountId) {
      await setFolderAccess(next.mountId, oldAccess)
    }
    // Picking the same folder again (a reconnected drive) must not detach the link that was just restored.
    if (next.mountId === oldMountId || next.id === oldWorkspaceId) {
      if (wasPrimary && next.mountId !== undefined) await setPrimaryFolder(next.mountId)
      const refreshed = await folderFor(next.id)
      const kept = refreshed ?? next
      return oldAccess !== undefined ? { ...kept, access: oldAccess } : kept
    }
    const removed = await unmountFolder(oldMountId, wasPrimary ? (next.mountId ?? null) : undefined).catch(() => false)
    if (removed && wasPrimary && next.mountId !== undefined) {
      const afterSnap = await api.snapshot(identity)
      if (afterSnap.ok && afterSnap.value.space.mountWorkspaceId !== next.id) {
        await setPrimaryFolder(next.mountId)
      } else {
        await syncStoreFiles()
      }
    }
    const current = removed ? await folderFor(next.id) : null
    const moved = current ?? (wasPrimary ? { ...next, secondary: false } : next)
    return oldAccess !== undefined ? { ...moved, access: oldAccess } : moved
  }

  const importLinkedEntries = async (
    mountId: string,
    baseDir: string,
    entries: readonly { readonly path: string; readonly file: File | null }[],
  ): Promise<{ readonly count: number; readonly hasFolders: boolean }> => {
    const { api, identity } = project()
    if (!manager() || !live(identity)) throw new Error(t('folderAccessDenied'))
    const prefix = baseDir.replaceAll('\\', '/').replace(/^\/+|\/+$/gu, '')
    const dirSet = new Set<string>()
    for (const entry of entries) {
      const rel = entry.path.replaceAll('\\', '/').replace(/^\/+|\/+$/gu, '')
      if (rel === '') continue
      const fullRel = prefix === '' ? rel : `${prefix}/${rel}`
      const segs = fullRel.split('/').filter(Boolean)
      const dirDepth = entry.file === null ? segs.length : segs.length - 1
      for (let d = 1; d <= dirDepth; d += 1) {
        dirSet.add(segs.slice(0, d).join('/'))
      }
    }
    const createDir = (api as {
      readonly createProjectDirectory?: (req: {
        readonly spaceId: string
        readonly mountId: string | null
        readonly actorId: string
        readonly relativePath: string
      }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: { readonly code?: string } }>
    }).createProjectDirectory
    const sortedDirs = [...dirSet].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    if (typeof createDir === 'function') {
      for (const dirPath of sortedDirs) {
        const created = await createDir({ ...identity, mountId, relativePath: dirPath })
        if (!created.ok) {
          if (created.error.code === 'space-project/exists') continue
          if (created.error.code === 'space-project/forbidden') throw new Error('READ_ONLY')
          throw new Error(t('importFailed', { name: dirPath }))
        }
      }
    }
    for (const entry of entries) {
      if (entry.file === null) continue
      const rel = entry.path.replaceAll('\\', '/').replace(/^\/+|\/+$/gu, '')
      const fullRel = prefix === '' ? rel : `${prefix}/${rel}`
      const data = bytesToBase64(new Uint8Array(await entry.file.arrayBuffer()))
      if (!live(identity)) throw new Error(t('folderAccessDenied'))
      const uploaded = await api.uploadProjectFile({ ...identity, mountId, relativePath: fullRel, data })
      if (!uploaded.ok) {
        if (uploaded.error.code === 'space-project/forbidden') throw new Error('READ_ONLY')
        throw new Error(t('importFailed', { name: entry.file.name }))
      }
    }
    return { count: entries.length, hasFolders: entries.some(e => e.file === null) }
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
      // The project reader authorizes a direct binary read independently.
    }

    const identity = member()
    if (identity && manager()) {
      const result = await project().api.readProject({ ...identity, mountId: null, relativePath })
      if (!live(identity) || !result.ok || result.value.body.kind === 'unavailable') return undefined
      const body = result.value.body
      const base64 = body.kind === 'bytes' ? body.data : bytesToBase64(new TextEncoder().encode(body.text))
      return { url: `data:${mime};base64,${base64}`, mime, base64 }
    }
    return undefined
  }

  const previewOffice = async (name: string, mime: string, dataBase64: string): Promise<FileOfficePreview | null> => {
    if (typeof ctx.workspaceStore.act !== 'function') return null
    try {
      const res = await ctx.workspaceStore.act('previewDocAsset', { name, mediaType: mime, dataBase64 })
      return res.ok ? readDocumentPreview(res.value) ?? null : null
    } catch (_previewErr: unknown) {
      return null
    }
  }

  const requestEditAccess = async (fileId: string): Promise<boolean> => {
    const directory = ctx.get('uiSpaceMembers')?.getSnapshot()
    const actorId = directory?.members.find(member => member.self)?.principalId
    const space = kit.optionalService(ctx, 'remote.space') as DuckSpaceRemote | undefined
    if (directory === undefined || directory.spaceId === null || actorId === undefined) return false
    if (space?.requestPageAccess === undefined) return false
    const result = await space.requestPageAccess({ spaceId: directory.spaceId, kind: 'file', pageId: fileId, actorId, level: 'write' })
    return result.ok
  }

  ctx.effect(() => {
    const unbind = bindRuntime({
      ws: ctx.workspaceStore,
      readBody: async (id) => {
        const result = await ctx.remote.workspace.get({ kind: 'file', id: id as EntityId })
        if (!result.ok) {
          const message = (result as { readonly error?: { readonly message?: string } }).error?.message
          throw new Error(typeof message === 'string' && message.trim() !== '' ? message : t('theFileServiceDidNot2'))
        }
        if (result.value === null) throw new Error(t('file.not-found'))
        const body = result.value.body
        return typeof body === 'string' ? body : undefined
      },
      readBinary,
      previewOffice,
      openFilesPage: () => { ctx.layout.selectPanel(FILES_PANEL_ID) },
      openFolderSettings,
      requestEditAccess,
      mountLocalFolder,
      unmountFolder,
      relocateFolder,
      setFolderAccess,
      setPrimaryFolder,
      importLinkedEntries,
      startFolderSession,
      revealInSystem: relativePath => openMountedPath(relativePath, 'reveal'),
      openWithSystemApp: relativePath => openMountedPath(relativePath, 'open'),
      hasMounts: async () => {
        if (typeof ctx.get !== 'function') return undefined
        const spaceId = ctx.get('uiSpaceMembers')?.getSnapshot().spaceId ?? null
        if (spaceId === null) return undefined
        const spaceRemote = kit.optionalService(ctx, 'remote.space') as DuckSpaceRemote | undefined
        if (spaceRemote?.snapshot === undefined) return undefined
        const result = await spaceRemote.snapshot(member() ?? { spaceId })
        if (!result.ok || !Array.isArray(result.value.mounts)) return undefined
        return result.value.mounts.length > 0
      },
      memberScope: () => {
        const identity = member()
        return identity && JSON.stringify(identity)
      },
      linkedDirectories: async () => {
        if (!member() || !manager()) return []
        const { api, identity } = project()
        const result = await api.snapshot(identity)
        if (!result.ok) throw new Error(t('refreshFailed'))
        if (!live(identity) || result.value.space.id !== identity.spaceId) return []
        const workspaceItems = ctx.get('workspaces')?.list.getSnapshot().items ?? []
        const primaryWorkspace = workspaceItems.find(item => item.workspaceId === result.value.space.mountWorkspaceId)
        const activeSecondary = result.value.mounts.filter(
          (mount: { status: string; directoryWorkspaceId: string }) => {
            if (mount.status !== 'active' || mount.directoryWorkspaceId === result.value.space.mountWorkspaceId) return false
            if (primaryWorkspace === undefined) return true
            const ws = workspaceItems.find(item => item.workspaceId === mount.directoryWorkspaceId)
            return sameWorkspaceDevice(ws?.location, primaryWorkspace.location)
          },
        )
        return Promise.all(activeSecondary.map(async (mount: { status: string; directoryWorkspaceId: string; label: string | null; id: string; access?: 'read' | 'write' | undefined }) => {
          const workspace = workspaceItems.find(item => item.workspaceId === mount.directoryWorkspaceId)
          const rawName = mount.label || workspace?.title || (workspace?.path ? folderBaseName(workspace.path) : '') || t('linked')
          const isManaged = managedRoot(workspace?.path ?? '', identity.spaceId)
          const missing = !isManaged ? await isMountMissing(api, identity, mount.id) : false
          return {
            id: mount.id,
            workspaceId: mount.directoryWorkspaceId,
            access: accessOf(mount, isManaged),
            managedRoot: isManaged,
            ...(workspace?.path ? { path: workspace.path } : {}),
            ...(missing ? { missing: true } : {}),
            name: /^[a-f0-9-]{36}$/iu.test(rawName) ? result.value.space.title : rawName,
          }
        }))
      },
      browseLinked: async (mountId, relativePath) => {
        const { api, identity } = project()
        if (!manager()) throw new Error(t('folderAccessDenied'))
        const result = await api.browseProject({ ...identity, mountId, relativePath })
        if (!result.ok) {
          const key = folderReadFailure(result.error)
          throw new FolderReadError(key, t(key))
        }
        if (!live(identity)) throw new Error(t('refreshFailed'))
        return result.value
      },
      readLinked: async (mountId, relativePath) => {
        const { api, identity } = project()
        if (!manager()) throw new Error(t('folderAccessDenied'))
        const read = await api.readProject({ ...identity, mountId, relativePath })
        if (!live(identity) || !read.ok) throw new Error(t('editor.readError'))
        return read.value
      },
      saveLinked: async (mountId, relativePath, expectedDigest, text): Promise<LinkedSave> => {
        const { api, identity } = project()
        if (!manager()) return { ok: false, reason: 'editor.permission' }
        const result = await api.saveProject({ ...identity, mountId, relativePath, expectedDigest, text })
        if (!live(identity)) return { ok: false, reason: 'editor.unknown' }
        if (result.ok) return { ok: true, digest: result.value.digest }
        switch (result.error.code) {
          case 'space-project/conflict': return { ok: false, reason: 'editor.conflict' }
          case 'space-project/forbidden': return { ok: false, reason: 'editor.permission' }
          case 'space-project/too-large': return { ok: false, reason: 'linkedSize' }
          case 'space-project/not-text':
          case 'space-project/invalid-path': return { ok: false, reason: 'editor.writeError' }
          default: return { ok: false, reason: 'editor.unknown' }
        }
      },
      openLinked: async (mountId, relativePath, expectedDigest) => {
        const { api, identity } = project()
        if (!manager()) throw new Error(t('folderAccessDenied'))
        const result = await api.openProjectPath({ ...identity, mountId, relativePath, expectedDigest, action: 'open' })
        if (!result.ok) throw new Error(t('linkedOpenFailed'))
      },
      importBytes: async (relativePath, file) => {
        const { api, identity } = project()
        const data = bytesToBase64(new Uint8Array(await file.arrayBuffer()))
        if (!live(identity)) throw new Error(t('folderAccessDenied'))
        const result = await api.uploadProjectFile({ ...identity, mountId: null, relativePath, data })
        if (!result.ok) throw new Error(t('importFailed', { name: file.name }))
      },
      getMountedFolder: () => folderFor(undefined, true),
      spaceId: () => (typeof ctx.get === 'function' ? ctx.get('uiSpaceMembers')?.getSnapshot().spaceId ?? null : null),
      locale: () => (ctx.locale.getLocale().active.startsWith('zh') ? 'zh' : 'en'),
      t,
    })
    if (typeof ctx.workspaceStore.load === 'function') void ctx.workspaceStore.load('tab')
    const remoteEvents = (ctx.remote as {
      readonly events?: {
        readonly on?: (event: 'space/changed', listener: (payload: { readonly spaceId: string; readonly reason: string }) => void) => () => void
      }
    }).events
    const offSpaceChanged = remoteEvents?.on?.('space/changed', ({ spaceId, reason }) => {
      const current = member()
      if (!current || current.spaceId !== spaceId) return
      if (reason === 'mount-changed' || reason === 'mount-attached' || reason === 'mount-detached') {
        void folderFor(undefined, true).then((folder) => {
          setFsState({ mountedFolder: folder, noDirectory: folder === null })
        }).catch(() => undefined)
      }
    })
    return () => { offSpaceChanged?.(); unbind(); resetFsState() }
  }, 'client-ui-files: runtime')
  const crumbs = createSnapshotStore([{ id: FILES_PANEL_ID, label: t('files') }])
  ctx.effect(() => ctx.locale.subscribe(() => { crumbs.set([{ id: FILES_PANEL_ID, label: t('files') }]) }), 'client-ui-files: heading')
  ctx.effect(() => ctx.breadcrumbs.register(FILES_PANEL_ID, crumbs), 'client-ui-files: crumbs')
  // Without a Space member identity the Host refuses every read, so the page asks for the sign-in instead of listing nothing.
  const openSignIn = kit.signInOpener(name => kit.optionalService(ctx, name))
  const access = ctx.uiSpaceMemberAccess
  const Authorized = kit.memberPage(access, FilesPage, () => t('signInFirst'), { onSignIn: openSignIn })
  const signedIn = () => kit.mayPresent(access)
  const MemberSidebar = (props: Parameters<typeof FilesSidebar>[0]) => {
    const members = ctx.get('uiSpaceMembers')
    const scope = useSyncExternalStore(listener => members?.subscribe(listener) ?? (() => {}), () => {
      const snapshot = members?.getSnapshot()
      return snapshot && JSON.stringify([snapshot.identity, snapshot.status])
    })
    return <FilesSidebar key={scope} {...props} signedIn={useSyncExternalStore(listener => access.subscribe(listener), signedIn)} />
  }
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: FILES_PANEL_ID, locale: NS, inject: () => ({}) }, Authorized))
  ctx.slots.inject('sidebar.navigation', () => ctx.slots.register({
    name: 'sidebar.navigation', id: FILES_PANEL_ID, order: 20, locale: NS, inject: () => ({}),
  }, MemberSidebar))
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
