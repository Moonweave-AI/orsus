/** Local single-file bookmarks and secondary Space mounts. */
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import { ArchiveRestore, ChevronRight, Copy, Ellipsis, FilePlus2, FileSymlink, Folder, FolderInput, FolderOpen, FolderPlus, FolderSearch, FolderSymlink, Link2, Lock, LockOpen, MessageSquarePlus, Plus, TriangleAlert, Unlink, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { kindOf } from './data.ts'
import { ConfirmDialog } from './dialogs.tsx'
import { extractTransferEntries, hasExternalFiles, type ImportEntry } from './Extra.tsx'
import { alreadyOpen, forgetBookmark, rememberBookmark, useOpenOriginal } from './originals.ts'
import { FIcon } from './parts.tsx'
import { folderSessionFailure } from './folder-session.ts'
import { FolderReadError, reasonKey } from './read-failure.ts'
import { setFsState, useFs } from './store.ts'
import { k } from './cx.ts'
import { Button, ContextMenu, IconButton, Menu, SkeletonRows, type MenuEntry } from './kit.ts'
import { runtime, useToasts, type LinkedDirectory, type MountedLocalFolder, type WorkingDirectoryListing } from './runtime.tsx'
import {
  deviceIconOf,
  deviceLabelOf,
  joinFolderPath,
  locationKeyOf,
  normalizeComparablePath,
  offlineStatusText,
  plainDirectoryErrorText,
  useWorkingFolder,
} from './working-folder.tsx'

type Selection = { scope: string; handle: FileSystemFileHandle }
type Bookmark = Selection & { key: number }
type Picker = { showOpenFilePicker?: (options: { multiple: boolean }) => Promise<FileSystemFileHandle[]> }

/**
 * Turn a working-folder listing into the folder listing that the tree renders.
 * @param res - listing of the folder's absolute path.
 * @param path - the folder's path below the listed root, empty for the root.
 * @returns entries with paths relative to the root, and the listing's read facts.
 */
function listingOf(res: WorkingDirectoryListing, path: string) {
  return {
    entries: res.entries.map(entry => ({
      name: entry.name,
      relativePath: path ? `${path}/${entry.name}` : entry.name,
      kind: entry.kind,
      ...(entry.problem === undefined ? {} : { problem: entry.problem }),
    })),
    truncated: res.truncated,
    stale: res.stale,
    fetchedAt: res.fetchedAt,
    offline: res.offline,
  }
}

// The permission prompt requires the bookmark click's transient activation.
async function restoreRead(handle: FileSystemFileHandle & {
  requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState>
}): Promise<PermissionState> {
  try {
    return await handle.requestPermission?.({ mode: 'read' }) ?? 'granted'
  } catch (_permissionUnavailable) {
    return 'denied'
  }
}

async function bookmarks(scope: string, change?: Selection | number) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('orsus-file-links', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('links', { keyPath: 'key', autoIncrement: true }).createIndex('scope', 'scope')
    }
    let blocked = false
    request.onblocked = () => { blocked = true; reject(new Error('File links blocked')) }
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result) }
    request.onerror = () => { reject(new Error('Cannot open file links', { cause: request.error })) }
  })
  try {
    return await new Promise<{ files: Bookmark[]; saved?: number }>((resolve, reject) => {
      const tx = db.transaction('links', change === undefined ? 'readonly' : 'readwrite')
      const links = tx.objectStore('links')
      tx.onabort = () => { reject(new Error('Cannot update file links', { cause: tx.error })) }
      if (typeof change === 'number') links.delete(change)
      const write = typeof change === 'object' ? links.put(change) : undefined
      const request = links.index('scope').getAll(scope)
      tx.oncomplete = () => {
        resolve({ files: request.result as Bookmark[], ...(typeof write?.result === 'number' ? { saved: write.result } : {}) })
      }
    })
  } finally {
    db.close()
  }
}

type Opened = { onOpened?: (() => void) | undefined }

function LinkedFolderHeaderRow({
  buttonRef,
  menuItems,
  name,
  title,
  expanded,
  isMissing,
  readOnly,
  showLinkMark,
  fileOrigin,
  onToggle,
  onDropTransfer,
}: {
  readonly buttonRef?: RefObject<HTMLButtonElement> | undefined
  readonly menuItems: MenuEntry[]
  readonly name: string
  readonly title: string
  readonly expanded: boolean
  readonly isMissing: boolean
  readonly readOnly: boolean
  readonly showLinkMark: boolean
  readonly fileOrigin?: 'managed' | 'original' | undefined
  readonly onToggle?: (() => void) | undefined
  readonly onDropTransfer?: ((dataTransfer: DataTransfer) => void) | undefined
}) {
  const { t } = runtime()
  const { push } = useToasts()
  const [dropOver, setDropOver] = useState(false)
  return (
    <ContextMenu items={menuItems}>
      <button
        type="button"
        ref={buttonRef}
        title={title}
        className={k('tree-row linkRow')}
        data-file-origin={fileOrigin}
        data-missing={isMissing || undefined}
        data-drop={dropOver || undefined}
        aria-expanded={expanded}
        onClick={onToggle}
        onDragOver={(event) => {
          if (!hasExternalFiles(event.dataTransfer)) return
          event.preventDefault()
          event.stopPropagation()
          if (!readOnly && !isMissing && !dropOver) setDropOver(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOver(false)
        }}
        onDrop={(event) => {
          if (!hasExternalFiles(event.dataTransfer)) return
          event.preventDefault()
          event.stopPropagation()
          setDropOver(false)
          if (isMissing) {
            push({ v: 'warning', title: t('folderMissing') })
            return
          }
          if (readOnly) {
            push({ v: 'warning', title: t('dropReadOnlyRefused', { name }) })
            return
          }
          onDropTransfer?.(event.dataTransfer)
        }}
      >
        <ChevronRight size={12} className={k('tree-chev-ic')} data-open={expanded} />
        {expanded ? <FolderOpen size={14} /> : <Folder size={14} />}
        <span className={k('grow trunc')}>{name}</span>
        {isMissing ? <TriangleAlert size={12} className={k('linkWarn')} aria-label={t('folderMissing')} />
          : showLinkMark && <Link2 size={12} className={k('linkMark')} aria-hidden="true" />}
      </button>
    </ContextMenu>
  )
}

function OriginalRow({ name, local, disabled, note, open }: {
  note?: string | undefined
  name: string
  local?: boolean
  disabled?: boolean
  open: (pin: boolean) => void
}) {
  return <button type="button" className={k('tree-row linkRow')} disabled={disabled} title={note ?? name}
    onClick={(event) => { if (event.detail < 2) open(false) }}
    onDoubleClick={() => { open(true) }}
    onKeyDown={(event) => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
      event.preventDefault()
      if (!event.repeat) open(true)
    }}>
    <span className={k('tree-gap')} data-link-row="" aria-hidden="true" />
    <FIcon file={{ name, kind: kindOf(name) }} size={14} />
    <span className={k('grow trunc')}>{name}</span>
    {local && <Link2 size={11} className={k('linkMark')} aria-hidden="true" />}
    {note !== undefined && <TriangleAlert size={12} role="img" aria-label={note} />}
  </button>
}

function useFolderMenu(options: {
  workspace: string | undefined
  mountId?: string | undefined
  managedRoot?: boolean | undefined
  secondary?: boolean | undefined
  missing?: boolean | undefined
  access?: 'read' | 'write' | 'unknown' | undefined
  readOnly: boolean
  startedConversation?: boolean | undefined
  onOpened?: (() => void) | undefined
  onRequestRemove?: (() => void) | undefined
  onRelocate?: (() => void) | undefined
  onToggleAccess?: ((next: 'read' | 'write') => void) | undefined
  onUseAsWorkingFolder?: (() => void) | undefined
  onMakePrimary?: (() => void) | undefined
}): MenuEntry[] {
  const {
    workspace, mountId, managedRoot, secondary, missing, access, readOnly, startedConversation,
    onOpened, onRequestRemove, onRelocate, onToggleAccess, onUseAsWorkingFolder, onMakePrimary,
  } = options
  const {
    t, startFolderSession, openFolderSettings, unmountFolder, relocateFolder, setFolderAccess,
    setPrimaryFolder, selectWorkingFolder,
  } = runtime()
  const { push } = useToasts()
  const pending = useRef(false)
  const items: MenuEntry[] = []
  if (secondary && !managedRoot && !missing && selectWorkingFolder !== undefined && onUseAsWorkingFolder !== undefined) {
    items.push({
      id: 'useWorkingFolder',
      icon: FolderInput,
      label: t(startedConversation === true ? 'useAsWorkingFolderNewSession' : 'useAsWorkingFolder'),
      onSelect: onUseAsWorkingFolder,
    })
  }
  if (workspace && startFolderSession && !readOnly && !missing) {
    items.push({ id: 'session', icon: MessageSquarePlus, label: t('folderSession'), onSelect: () => {
      if (pending.current) return
      pending.current = true
      void startFolderSession(workspace).then(onOpened)
        .catch((error: unknown) => { push({ v: 'warning', title: t(folderSessionFailure(error)) }) })
        .finally(() => { pending.current = false })
    } })
  }
  if (secondary && !managedRoot && mountId && selectWorkingFolder === undefined && setPrimaryFolder && onMakePrimary && !missing) {
    items.push({
      id: 'makeMain',
      icon: FolderInput,
      label: t('makeMainFolder'),
      onSelect: onMakePrimary,
    })
  }
  if (!managedRoot && mountId && setFolderAccess && onToggleAccess && !missing) {
    const nextAccess = access === 'read' ? 'write' : 'read'
    items.push({
      id: 'access',
      icon: nextAccess === 'read' ? Lock : LockOpen,
      label: t(nextAccess === 'read' ? 'accessReadOnly' : 'accessReadWrite'),
      onSelect: () => { onToggleAccess(nextAccess) },
    })
  }
  if (!managedRoot && mountId && relocateFolder && onRelocate && missing) {
    items.push({
      id: 'relocate',
      icon: FolderSearch,
      label: t('findAgain'),
      onSelect: onRelocate,
    })
  }
  if (openFolderSettings) items.push({ id: 'manage', label: t('manageFolders'), icon: Folder, onSelect: openFolderSettings })
  if (!managedRoot && mountId && unmountFolder && onRequestRemove) {
    if (items.length > 0) items.push({ type: 'sep' })
    items.push({
      id: 'removeLink',
      icon: Unlink,
      label: t('removeLink'),
      onSelect: onRequestRemove,
    })
  }
  return items
}

function MissingFolderNotice({ onFindAgain, onRemove }: {
  onFindAgain?: (() => void) | undefined
  onRemove?: (() => void) | undefined
}) {
  const { t } = runtime()
  return (
    <div className={k('fl-missing-box')} role="status">
      <div className={k('row gap1 c2')}>
        <TriangleAlert size={13} />
        <span className={k('trunc')}>{t('folderMissing')}</span>
      </div>
      <div className={k('row gap1 fl-missing-acts')}>
        {onFindAgain && <Button size="xs" variant="secondary" onClick={onFindAgain}>{t('findAgain')}</Button>}
        {onRemove && <Button size="xs" variant="ghost" onClick={onRemove}>{t('removeLinkShort')}</Button>}
      </div>
    </div>
  )
}

/** The order of the space's own files: folders, then files, each by name. */
function foldersFirst<E extends { readonly kind: string; readonly name: string }>(entries: readonly E[]): E[] {
  return [...entries].sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name))
}

function Branch({ dir, scope, path, name, readOnly, selected, onOpened, openOriginal, onChanged }: Opened & {
  openOriginal: ReturnType<typeof useOpenOriginal>
  dir: LinkedDirectory
  scope: string
  path: string
  name: string
  readOnly: boolean
  selected?: MountedLocalFolder | undefined
  onChanged?: (() => void) | undefined
}) {
  const rt = runtime()
  const {
    browseLinked, readLinked, unmountFolder, relocateFolder, setFolderAccess, setPrimaryFolder,
    selectWorkingFolder, listWorkingDirectory, peekWorkingDirectory, importLinkedEntries, t, memberScope,
  } = rt
  const workingFolder = useWorkingFolder()
  const { push } = useToasts()
  const dirLoc = dir.location ?? { kind: 'host' as const }
  const targetAbsPath = dir.path !== undefined ? joinFolderPath(dir.path, path, dirLoc) : undefined
  const initialKept = targetAbsPath !== undefined ? peekWorkingDirectory?.(dirLoc, targetAbsPath) : undefined
  const [open, setOpen] = useState(Boolean(selected) || Boolean(dir.missing && !path))
  const [listing, setListing] = useState<Awaited<ReturnType<NonNullable<typeof browseLinked>>> | undefined>(() => (
    initialKept === undefined
      ? undefined
      : listingOf(initialKept, path)
  ))
  const [refreshing, setRefreshing] = useState(false)
  const [offlineAt, setOfflineAt] = useState<number | undefined>(
    initialKept?.offline === true ? (initialKept.fetchedAt ?? Number.NaN) : undefined,
  )
  const [failure, setFailure] = useState<{ readonly text: string; readonly gone: boolean }>()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [browseTick, setBrowseTick] = useState(0)
  const [localAccess, setLocalAccess] = useState<'read' | 'write' | 'unknown'>(dir.access ?? 'unknown')
  useEffect(() => { setLocalAccess(dir.access ?? 'unknown') }, [dir.access])
  const header = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!selected) return
    setOpen(true)
    header.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const isCatalogOnly = dir.id.startsWith('workspace:')
  const canBrowse = (!isCatalogOnly && browseLinked !== undefined)
    || (listWorkingDirectory !== undefined && targetAbsPath !== undefined)
  useEffect(() => {
    const scopeOk = () => (memberScope?.() ?? 'working-folder') === scope
    if (!open || dir.missing || !canBrowse || !scopeOk()) return
    let active = true
    const readDir = async (fresh?: boolean) => {
      if (!isCatalogOnly && browseLinked !== undefined) {
        return fresh === true ? browseLinked(dir.id, path, { fresh: true }) : browseLinked(dir.id, path)
      }
      if (listWorkingDirectory === undefined || targetAbsPath === undefined) {
        throw new FolderReadError('readNoAnswer', t('cannotReadFolderPlain'))
      }
      const res = await listWorkingDirectory(dirLoc, targetAbsPath, fresh === true ? { fresh: true } : undefined)
      return listingOf(res, path)
    }
    if (initialKept !== undefined) setRefreshing(initialKept.offline !== true)
    // The last listing stays on screen until a new one replaces it.
    void readDir().then((value) => {
      if (!active || !scopeOk()) return
      setFailure(undefined)
      setListing(value)
      const needsFresh = value.stale === true && value.offline !== true
      setRefreshing(needsFresh)
      setOfflineAt(value.offline === true ? (value.fetchedAt ?? Number.NaN) : undefined)
      if (needsFresh) {
        void readDir(true).then((freshValue) => {
          if (!active || !scopeOk()) return
          setListing(freshValue)
          setRefreshing(false)
          setOfflineAt(freshValue.offline === true ? (freshValue.fetchedAt ?? value.fetchedAt ?? Number.NaN) : undefined)
        }, () => {
          if (!active || !scopeOk()) return
          setRefreshing(false)
          setOfflineAt(value.fetchedAt ?? Number.NaN)
        })
      }
    }, (error: unknown) => {
      if (!active || !scopeOk()) return
      setRefreshing(false)
      if (initialKept !== undefined) {
        setOfflineAt(initialKept.fetchedAt ?? Number.NaN)
        return
      }
      setFailure({
        text: plainDirectoryErrorText(error, t),
        gone: error instanceof FolderReadError && error.key === 'readMissing',
      })
    })
    return () => { active = false }
  }, [
    dir.id, dir.missing, scope, path, open, canBrowse, isCatalogOnly,
    browseLinked, listWorkingDirectory, targetAbsPath, memberScope, selected, browseTick,
  ])
  const effectiveReadOnly = readOnly || localAccess === 'read'
  const isMissing = !path && (dir.missing || failure?.gone === true && listing === undefined)
  const access = dir.managedRoot ? t('managedFiles')
    : isMissing ? t('folderMissing')
      : t(effectiveReadOnly ? 'originalRead' : localAccess === 'write' ? 'originalWrite' : 'originalUnknown')
  const handleRelocate = () => {
    if (!relocateFolder) return
    void relocateFolder(dir.id).then((next) => {
      if (next) {
        push({ v: 'success', title: t('folderRelocated', { name: next.title || name }) })
        onChanged?.()
      }
    }).catch(() => { push({ v: 'warning', title: t('folderMountFailed') }) })
  }
  const handleConfirmRemove = () => {
    setConfirmRemove(false)
    if (!unmountFolder) return
    void unmountFolder(dir.id).then((ok) => {
      if (ok) {
        push({ v: 'success', title: t('linkRemoved', { name }) })
        onChanged?.()
      } else {
        push({ v: 'warning', title: t('folderChangeFailed') })
      }
    }, () => { push({ v: 'warning', title: t('folderChangeFailed') }) })
  }
  const handleUseAsWorkingFolder = () => {
    if (!selectWorkingFolder || dir.path === undefined) return
    void selectWorkingFolder({ location: dirLoc, path: dir.path }).then((res) => {
      push(res.openedNewConversation
        ? { v: 'info', title: t('openedNewConversationInFolder', { name }) }
        : { v: 'success', title: t('workingFolderChanged', { name }) })
      onOpened?.()
    }, () => {
      push({ v: 'warning', title: t('folderChangeFailed') })
    })
  }
  const handleMakePrimary = () => {
    if (!setPrimaryFolder) return
    void setPrimaryFolder(dir.id).then((ok) => {
      if (ok) {
        push({ v: 'success', title: t('mainFolderChanged', { name }) })
        onChanged?.()
      } else {
        push({ v: 'warning', title: t('folderChangeFailed') })
      }
    }, () => { push({ v: 'warning', title: t('folderChangeFailed') }) })
  }
  const items = useFolderMenu({
    workspace: dir.workspaceId,
    mountId: isCatalogOnly ? undefined : dir.id,
    managedRoot: dir.managedRoot,
    secondary: !path,
    missing: isMissing,
    access: localAccess,
    readOnly: effectiveReadOnly,
    startedConversation: workingFolder?.started === true,
    onOpened,
    onRequestRemove: !isCatalogOnly && unmountFolder ? () => { setConfirmRemove(true) } : undefined,
    onRelocate: !isCatalogOnly && relocateFolder ? handleRelocate : undefined,
    onUseAsWorkingFolder: selectWorkingFolder && dir.path !== undefined ? handleUseAsWorkingFolder : undefined,
    onMakePrimary: !isCatalogOnly && setPrimaryFolder ? handleMakePrimary : undefined,
    onToggleAccess: !isCatalogOnly && setFolderAccess ? (next) => {
      const prevAccess = localAccess
      setLocalAccess(next)
      void Promise.resolve(setFolderAccess(dir.id, next)).then((ok) => {
        if (ok === false) {
          setLocalAccess(prevAccess)
          push({ v: 'warning', title: t('folderChangeFailed') })
          return
        }
        push(next === 'read'
          ? { v: 'info', title: t('accessReadOnlySaved', { name }), desc: t('accessReadOnlyShellNote') }
          : { v: 'success', title: t('accessReadWriteSaved', { name }) })
        onChanged?.()
      }, () => {
        setLocalAccess(prevAccess)
        push({ v: 'warning', title: t('folderChangeFailed') })
      })
    } : undefined,
  })
  const isLinkedRoot = !path && !dir.managedRoot
  return <>
    <LinkedFolderHeaderRow
      buttonRef={header}
      menuItems={path ? [] : items}
      name={name}
      title={path ? name : name + ' · ' + access}
      expanded={open}
      isMissing={isMissing}
      readOnly={effectiveReadOnly}
      showLinkMark={isLinkedRoot}
      onToggle={() => { setOpen(!open) }}
      onDropTransfer={(dataTransfer) => {
        if (!importLinkedEntries) {
          push({ v: 'warning', title: t('importUnsupported') })
          return
        }
        void extractTransferEntries(dataTransfer).then(async (entries) => {
          if (entries.length === 0) return
          const imported = await importLinkedEntries(dir.id, path, entries)
          setOpen(true)
          setBrowseTick(n => n + 1)
          push({
            v: 'success',
            title: t(imported.hasFolders ? 'uploadedEntries' : 'uploadedFiles', { length: imported.count }),
          })
        }).catch((err: unknown) => {
          if (err instanceof Error && err.message === 'READ_ONLY') {
            setLocalAccess('read')
            push({ v: 'warning', title: t('dropReadOnlyRefused', { name }) })
          } else {
            push({ v: 'warning', title: err instanceof Error && err.message ? err.message : t('uploadReadFailed') })
          }
        })
      }}
    />
    {isMissing && open && (
      <MissingFolderNotice
        onFindAgain={relocateFolder ? handleRelocate : undefined}
        onRemove={unmountFolder ? () => { setConfirmRemove(true) } : undefined}
      />
    )}
    {!isMissing && open && <div className={k('linkBranch')}>
      {!canBrowse && <span role="alert">{t('cannotReadFolderPlain')}</span>}
      {refreshing && <div className={k('fl-wf-status')} data-linked-status="refreshing">{t('status.refreshing')}</div>}
      {!refreshing && offlineAt !== undefined && (
        <div className={k('fl-wf-status')} data-linked-status="offline">
          {offlineStatusText(t, Number.isFinite(offlineAt) ? offlineAt : undefined)}
        </div>
      )}
      {failure && (
        <div className={k('fl-wf-err')} role="alert">
          <span className={k('fl-wf-err-msg')}>{failure.text}</span>
          <Button size="xs" variant="ghost" onClick={() => { setBrowseTick(n => n + 1) }}>{t('retry')}</Button>
        </div>
      )}
      {!listing ? canBrowse && !failure && (
        <div className={k('fl-wf-skel')} aria-busy="true">
          <SkeletonRows rows={2} delayMs={0} label={t('loading')} />
        </div>
      ) : <>
        {foldersFirst(listing.entries).map(entry => entry.kind === 'directory'
          ? <Branch key={entry.relativePath} dir={dir} scope={scope} readOnly={effectiveReadOnly}
            name={entry.name} path={entry.relativePath} onOpened={onOpened} openOriginal={openOriginal} />
          : <OriginalRow name={entry.name} key={entry.relativePath} disabled={(!readLinked && !rt.readWorkingFile) || entry.kind !== 'file' || entry.problem !== undefined}
            note={entry.problem === undefined ? undefined : t('entryUnreadable', { name: entry.name, reason: t(reasonKey(entry.problem)) })} open={(pin) => {
              if ((memberScope?.() ?? 'working-folder') !== scope) return
              if (isCatalogOnly && dir.path !== undefined && rt.readWorkingFile !== undefined) {
                openOriginal({
                  kind: 'working',
                  scope,
                  location: dirLoc,
                  locationKey: locationKeyOf(dirLoc),
                  absolutePath: joinFolderPath(dir.path, entry.relativePath, dirLoc),
                  relativePath: entry.relativePath,
                  name: entry.name,
                  folder: dir.name,
                  readOnly: effectiveReadOnly,
                }, pin)
              } else {
                openOriginal({
                  kind: 'mount', scope, mountId: dir.id, relativePath: entry.relativePath, name: entry.name, folder: dir.name, readOnly: effectiveReadOnly,
                }, pin)
              }
              onOpened?.()
            }} />)}
        {listing.truncated && t('truncated')}
      </>}
    </div>}
    {confirmRemove && (
      <ConfirmDialog
        title={t('removeLinkTitle', { name })}
        confirmLabel={t('removeLinkConfirm')}
        onClose={() => { setConfirmRemove(false) }}
        onConfirm={handleConfirmRemove}
      >
        <p>{t('removeLinkBody')}</p>
      </ConfirmDialog>
    )}
  </>
}

const changes = new Set<(scope: string) => void>()
const visibleBookmarks = new Map<string, Bookmark[]>()

async function findBookmark(files: Bookmark[], handle: FileSystemFileHandle) {
  const candidates = files.filter(file => file.handle.name === handle.name)
  const matches = await Promise.allSettled(candidates.map(async item => item.handle.isSameEntry(handle)))
  return candidates.find((_file, i) => {
    const match = matches[i]
    return match?.status === 'fulfilled' && match.value
  })
}

function useFilePicker(readOnly: boolean, onOpened?: () => void) {
  const rt = runtime()
  const { t } = rt
  const { push } = useToasts()
  const scope = rt.memberScope?.()
  const picker = window as Window & Picker
  const openOriginal = useOpenOriginal()
  const input = useRef<HTMLInputElement>(null)
  const choose = picker.showOpenFilePicker?.bind(picker)
  if (!scope) return undefined
  const pick = async () => {
    if (!choose) { input.current?.click(); return }
    try {
      const [handle] = await choose({ multiple: false })
      if (!handle || rt.memberScope?.() !== scope) return
      const [opened, known] = await Promise.all([
        alreadyOpen(scope, handle), findBookmark(visibleBookmarks.get(scope) ?? [], handle),
      ])
      if (rt.memberScope() !== scope) return
      openOriginal(opened ?? { kind: 'local', handle, scope, readOnly, ...(known ? { bookmark: known.key } : {}) }, true)
      onOpened?.()
      try {
        const same = known ?? await findBookmark((await bookmarks(scope)).files, handle)
        if (rt.memberScope() !== scope) return
        const { saved } = await bookmarks(scope, { ...same, scope, handle })
        if (rt.memberScope() !== scope) return
        if (saved !== undefined) {
          const active = opened?.handle
          rememberBookmark(scope, active && 'kind' in active ? active : handle, saved)
        }
        changes.forEach((update) => { update(scope) })
      } catch (_storageUnavailable) {
        if (rt.memberScope() === scope) push({ v: 'warning', title: t('fileTemporary') })
      }
    } catch (error) {
      if (rt.memberScope?.() !== scope || (error instanceof DOMException && error.name === 'AbortError')) return
      push({ v: 'warning', title: t('linkFileFailed') })
    }
  }
  const fallback = !choose && <input type="file" hidden ref={input} onChange={(event) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (file && !readOnly && rt.memberScope?.() === scope) {
      openOriginal({ kind: 'local', scope, readOnly: true, handle: { name: file.name, getFile: () => Promise.resolve(file) } }, true)
      onOpened?.()
    }
  }} />
  return { label: t(choose ? 'linkFiles' : 'editor.previewFile'), select: () => { void pick() }, fallback }
}

/**
 * Link only the selected handle. The editor owns requests for write access.
 * @param props - workspace access and placement in the workbench.
 * @returns A persistent file picker, or a read-only preview picker without handle support.
 */
export function LinkFile({ readOnly, placement, onOpened }: Opened & { readOnly: boolean; placement: 'tree' | 'start' | 'bar' }) {
  const picker = useFilePicker(readOnly, onOpened)
  if (!picker) return null
  return <>
    <button type="button" disabled={readOnly} onClick={picker.select}
      className={k(placement === 'tree' ? 'tree-row linkRow' : placement === 'bar' ? 'fl-wm-row linkBar' : 'fl-wm-row')}>
      <FileSymlink size={15} /><span className={k('trunc')}>{picker.label}</span>
    </button>
    {picker.fallback}
  </>
}

/**
 * Single "+" menu with the four distinct creation/import/link actions: new file, new folder, import copies, and link folder.
 * @param props - target creation callbacks and viewer restriction state.
 * @returns a single "+" menu button.
 */
export function AddFilesMenu({ readOnly, viewerOnly = false, canLinkFolder, onNewFile, onNewFolder, onImportCopies, onLinkFolder }: {
  readOnly: boolean
  viewerOnly?: boolean
  canLinkFolder: boolean
  onNewFile: () => void
  onNewFolder: () => void
  onImportCopies: () => void
  onLinkFolder: () => void
}) {
  const { t } = runtime()
  const items: MenuEntry[] = [
    { id: 'newFile', label: t('newFile'), icon: FilePlus2, disabled: readOnly, onSelect: onNewFile },
    { id: 'newFolder', label: t('newFolder'), icon: FolderPlus, disabled: readOnly, onSelect: onNewFolder },
    { id: 'importCopies', label: t('uploadFiles'), icon: Upload, disabled: readOnly, onSelect: onImportCopies },
    { id: 'linkFolder', label: t('linkFolder'), icon: FolderSymlink, disabled: viewerOnly || !canLinkFolder, onSelect: onLinkFolder },
  ]
  return (
    <Menu
      align="end"
      label={t('addMenu')}
      items={items}
      trigger={({ ref, onClick, open }) => (
        <IconButton
          ref={ref}
          icon={Plus}
          size="xs"
          label={t('addMenu')}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={viewerOnly}
          onClick={onClick}
        />
      )}
    />
  )
}

/**
 * Keep secondary commands in the file menu and name their target when selected.
 * @param props - access to the target folder and its import dialog.
 * @returns a file actions menu.
 */
export function FileActions({ readOnly, onImport, start, onOpened, sidebar }: Opened & {
  readOnly: boolean
  onImport?: (() => void) | undefined
  start?: boolean
  sidebar?: boolean
}) {
  const { t, openFolderSettings } = runtime()
  const picker = useFilePicker(readOnly, onOpened)
  const items: MenuEntry[] = []
  if (sidebar) {
    if (picker && !readOnly) items.push({ id: 'file', label: picker.label, icon: FileSymlink, onSelect: picker.select })
    items.push(
      { id: 'newFile', label: t('newFile'), icon: FilePlus2, disabled: readOnly,
        onSelect: () => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) } },
      { id: 'newFolder', label: t('newFolder'), icon: FolderPlus, disabled: readOnly,
        onSelect: () => { setFsState({ edit: { kind: 'new', type: 'folder', parent: null } }) } },
      { type: 'sep' },
    )
  }
  if (onImport) items.push({ id: 'copy', label: t('uploadFiles'), icon: Copy, disabled: readOnly, onSelect: onImport })
  if (openFolderSettings) items.push({ id: 'manage', label: t('manageFolders'), icon: Folder, onSelect: openFolderSettings })
  if (sidebar) items.push({ id: 'trash', label: t('recentlyDeleted'), icon: ArchiveRestore,
    onSelect: () => { setFsState({ dlg: { kind: 'trash', id: '' } }) } })
  if (!items.length) return null
  return <>{sidebar && picker?.fallback}<Menu align="end" label={t('fileActions')} items={items} trigger={({ ref, onClick, open }) => start
    ? <button type="button" ref={ref} aria-haspopup="menu" aria-expanded={open} className={k('fl-wm-row')} onClick={onClick}>
      <Ellipsis size={16} />{t('fileActions')}
    </button>
    : <IconButton ref={ref} icon={Ellipsis} size="xs" label={t('fileActions')} aria-haspopup="menu" aria-expanded={open} onClick={onClick} />} /></>
}

/**
 * Name the authorized root and show access reported by the Host, independently of the member role.
 * @param props - the mounted directory, including its workspace ID.
 * @returns original access information and a scoped session action.
 */
export function OriginalFolder({ folder, readOnly, expanded = true, onToggle, onOpened, onDropExternal }: Opened & {
  folder: MountedLocalFolder
  readOnly: boolean
  expanded?: boolean
  onToggle?: () => void
  onDropExternal?: ((entries: readonly ImportEntry[]) => void) | undefined
}) {
  const { t, unmountFolder, relocateFolder, setFolderAccess, getMountedFolder, linkedDirectories } = runtime()
  const { push } = useToasts()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [candidates, setCandidates] = useState<readonly LinkedDirectory[]>([])
  const [chosenMainId, setChosenMainId] = useState<string>('')
  const label = folder.managedRoot ? t('managedFiles') : folder.title
  const isMissing = Boolean(!folder.managedRoot && folder.missing)
  const effectiveReadOnly = readOnly || folder.access === 'read'
  const access = isMissing ? t('folderMissing')
    : effectiveReadOnly ? t('originalRead')
      : folder.access === 'write' ? t('originalWrite') : t('originalUnknown')
  useEffect(() => {
    if (!confirmRemove || !linkedDirectories) {
      setCandidates([])
      setChosenMainId('')
      return
    }
    let active = true
    void linkedDirectories().then((dirs) => {
      if (!active) return
      const selectable = dirs.filter(d => !d.managedRoot && !d.missing)
      setCandidates(selectable)
      setChosenMainId('')
    }, () => {
      if (active) setCandidates([])
    })
    return () => { active = false }
  }, [confirmRemove, linkedDirectories])
  const { mountId } = folder
  const refreshPrimary = () => {
    if (!getMountedFolder) return
    void getMountedFolder().then((next) => {
      setFsState({ mountedFolder: next, noDirectory: next === null })
    }).catch(() => undefined)
  }
  const handleRelocate = () => {
    if (!folder.mountId || !relocateFolder) return
    void relocateFolder(folder.mountId).then((next) => {
      if (next) {
        if (next.secondary) {
          setFsState({ linkedFolder: next })
          refreshPrimary()
        } else setFsState({ mountedFolder: next, noDirectory: false })
        push({ v: 'success', title: t('folderRelocated', { name: next.title || label }) })
      }
    }).catch(() => { push({ v: 'warning', title: t('folderMountFailed') }) })
  }
  const handleConfirmRemove = () => {
    const nextPrimary = chosenMainId === '' ? null : chosenMainId
    setConfirmRemove(false)
    if (!folder.mountId || !unmountFolder) return
    void unmountFolder(folder.mountId, nextPrimary).then((ok) => {
      if (ok) {
        push({ v: 'success', title: t('linkRemoved', { name: label }) })
        refreshPrimary()
      } else {
        push({ v: 'warning', title: t('folderChangeFailed') })
      }
    }, () => { push({ v: 'warning', title: t('folderChangeFailed') }) })
  }
  const items = useFolderMenu({
    workspace: folder.id,
    mountId: folder.mountId,
    managedRoot: folder.managedRoot,
    missing: isMissing,
    access: folder.access,
    readOnly: effectiveReadOnly,
    onOpened,
    onRequestRemove: !folder.managedRoot && folder.mountId && unmountFolder ? () => { setConfirmRemove(true) } : undefined,
    onRelocate: !folder.managedRoot && folder.mountId && relocateFolder ? handleRelocate : undefined,
    onToggleAccess: !folder.managedRoot && mountId && setFolderAccess ? (next) => {
      const prevAccess = folder.access ?? 'write'
      const showAccess = (access: 'read' | 'write'): void => {
        setFsState(state => state.mountedFolder?.mountId === mountId
          ? { mountedFolder: { ...state.mountedFolder, access } }
          : {})
      }
      showAccess(next)
      void Promise.resolve(setFolderAccess(mountId, next)).then((ok) => {
        if (ok === false) {
          showAccess(prevAccess)
          push({ v: 'warning', title: t('folderChangeFailed') })
          return
        }
        push(next === 'read'
          ? { v: 'info', title: t('accessReadOnlySaved', { name: label }), desc: t('accessReadOnlyShellNote') }
          : { v: 'success', title: t('accessReadWriteSaved', { name: label }) })
      }, () => {
        showAccess(prevAccess)
        push({ v: 'warning', title: t('folderChangeFailed') })
      })
    } : undefined,
  })
  return <>
    <LinkedFolderHeaderRow
      menuItems={items}
      name={label}
      title={folder.managedRoot ? label : label + ' · ' + access}
      expanded={expanded}
      isMissing={isMissing}
      readOnly={effectiveReadOnly}
      showLinkMark={!folder.managedRoot}
      fileOrigin={folder.managedRoot ? 'managed' : 'original'}
      onToggle={onToggle}
      onDropTransfer={onDropExternal ? (dataTransfer) => {
        void extractTransferEntries(dataTransfer).then((entries) => {
          if (entries.length > 0) onDropExternal(entries)
        }, () => { push({ v: 'warning', title: t('uploadReadFailed') }) })
      } : undefined}
    />
    {isMissing && (
      <MissingFolderNotice
        onFindAgain={folder.mountId && relocateFolder ? handleRelocate : undefined}
        onRemove={folder.mountId && unmountFolder ? () => { setConfirmRemove(true) } : undefined}
      />
    )}
    {confirmRemove && (
      <ConfirmDialog
        title={t('removeLinkTitle', { name: label })}
        confirmLabel={t('removeLinkConfirm')}
        onClose={() => { setConfirmRemove(false) }}
        onConfirm={handleConfirmRemove}
      >
        <p>{t('removeLinkBody')}</p>
        {candidates.length > 0 && (
          <fieldset style={{ border: 0, margin: '10px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <legend style={{ fontWeight: 500, marginBottom: 4 }}>{t('chooseNextMainFolder')}</legend>
            {candidates.map(cand => (
              <label key={cand.id} className={k('row gap1')} style={{ cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="next-main-folder"
                  value={cand.id}
                  checked={chosenMainId === cand.id}
                  onChange={() => { setChosenMainId(cand.id) }}
                />
                <span className={k('trunc')}>{cand.name}</span>
              </label>
            ))}
            <label className={k('row gap1')} style={{ cursor: 'pointer' }}>
              <input
                type="radio"
                name="next-main-folder"
                value=""
                checked={chosenMainId === ''}
                onChange={() => { setChosenMainId('') }}
              />
              <span>{t('noMainFolderOption')}</span>
            </label>
          </fieldset>
        )}
      </ConfirmDialog>
    )}
  </>
}

function OtherDeviceGroup({
  deviceKey,
  location,
  dirs,
  scope,
  readOnly,
  selectedId,
  selected,
  openOriginal,
  onOpened,
  onChanged,
}: {
  readonly deviceKey: string
  readonly location: WorkspaceLocation
  readonly dirs: readonly LinkedDirectory[]
  readonly scope: string
  readonly readOnly: boolean
  readonly selectedId: string | undefined
  readonly selected: MountedLocalFolder | null | undefined
  readonly openOriginal: ReturnType<typeof useOpenOriginal>
  readonly onOpened?: (() => void) | undefined
  readonly onChanged: () => void
}) {
  const { t } = runtime()
  const hasSelectedInside = selectedId !== undefined && dirs.some(d => d.id === selectedId)
  const [open, setOpen] = useState(hasSelectedInside)
  useEffect(() => {
    if (hasSelectedInside) setOpen(true)
  }, [hasSelectedInside])
  const DeviceIcon = deviceIconOf(location)
  const label = deviceLabelOf(location, t)
  return (
    <div data-other-device-group={deviceKey}>
      <button
        type="button"
        className={k('tree-row linkRow fl-device-group')}
        title={label}
        aria-expanded={open}
        data-device-group-header={deviceKey}
        data-device-kind={location.kind}
        onClick={() => { setOpen(v => !v) }}
      >
        <ChevronRight size={12} className={k('tree-chev-ic')} data-open={open} />
        <DeviceIcon size={14} data-device-icon={location.kind} />
        <span className={k('grow trunc')}>{label}</span>
        <span className={k('fl-device-count tnum')}>{dirs.length}</span>
      </button>
      {open && (
        <div className={k('linkBranch')} data-device-group-body={deviceKey}>
          {dirs.map(dir => (
            <div key={dir.id}>
              <Branch
                openOriginal={openOriginal}
                dir={dir}
                name={dir.name}
                scope={scope}
                path=""
                readOnly={readOnly || dir.access === 'read'}
                onOpened={onOpened}
                onChanged={onChanged}
                selected={selectedId === dir.id ? selected ?? undefined : undefined}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Keep linked originals separate from files managed by workspace actions, showing current-device folders first
 * and grouping folders of other devices into closed per-device groups.
 * @param props - member scope, access and latest link selection.
 * @returns secondary folders partitioned by device and individual bookmarks.
 */
export function LinkedFiles({ scope, readOnly, selected, panelActive, onOpened }: Opened & {
  panelActive: boolean
  scope: string
  readOnly: boolean
  selected: MountedLocalFolder | null | undefined
}) {
  const { t, linkedDirectories } = runtime()
  const workingFolder = useWorkingFolder()
  const s = useFs()
  const [dirs, setDirs] = useState<LinkedDirectory[]>([])
  const [files, setFiles] = useState<Bookmark[]>([])
  const [reloadSeq, setReloadSeq] = useState(0)
  const openOriginal = useOpenOriginal()
  const { push } = useToasts()
  const fail = () => {
    push({ v: 'warning', title: t('refreshFailed') })
  }
  useEffect(() => {
    const visible = files.filter(file => file.scope === scope)
    visibleBookmarks.set(scope, visible)
    return () => { if (visibleBookmarks.get(scope) === visible) visibleBookmarks.delete(scope) }
  }, [scope, files])
  useEffect(() => {
    if (typeof indexedDB === 'undefined') return
    let active = true
    let revision = 0
    const refresh = (target: string) => {
      if (target !== scope) return
      const current = ++revision
      void bookmarks(scope).then(({ files }) => { if (active && current === revision) setFiles(files) }, () => { if (active) fail() })
    }
    changes.add(refresh)
    refresh(scope)
    return () => { active = false; changes.delete(refresh) }
  }, [scope])
  useEffect(() => {
    let active = true
    const checkScope = () => (runtime().memberScope?.() ?? 'working-folder') === scope
    void linkedDirectories?.().then((list) => {
      if (active && checkScope()) setDirs(list)
    }, () => { if (active) fail() })
    return () => { active = false }
  }, [linkedDirectories, selected, panelActive, scope, reloadSeq, workingFolder?.location, workingFolder?.path])

  const activeLocation = workingFolder?.location ?? s.mountedFolder?.location
  const currentDeviceKey = locationKeyOf(activeLocation)

  const { currentDeviceDirs, otherDeviceGroups } = useMemo(() => {
    const filtered = dirs.filter((dir) => {
      if (workingFolder?.path === undefined) return true
      if (locationKeyOf(dir.location) !== currentDeviceKey) return true
      if (workingFolder.workspaceId !== undefined && dir.workspaceId === workingFolder.workspaceId) return false
      if (dir.path !== undefined && normalizeComparablePath(dir.path) === normalizeComparablePath(workingFolder.path)) {
        return false
      }
      return true
    })
    const current: LinkedDirectory[] = []
    const byDevice = new Map<string, {
      readonly deviceKey: string
      readonly location: WorkspaceLocation
      readonly dirs: LinkedDirectory[]
    }>()
    for (const dir of filtered) {
      const loc = dir.location ?? { kind: 'host' as const }
      const devKey = locationKeyOf(loc)
      if (devKey === currentDeviceKey) {
        current.push(dir)
      } else {
        const existing = byDevice.get(devKey)
        if (existing !== undefined) {
          existing.dirs.push(dir)
        } else {
          byDevice.set(devKey, { deviceKey: devKey, location: loc, dirs: [dir] })
        }
      }
    }
    return {
      currentDeviceDirs: current,
      otherDeviceGroups: [...byDevice.values()],
    }
  }, [dirs, workingFolder?.path, workingFolder?.workspaceId, currentDeviceKey])

  const selectedId = selected?.secondary ? selected.mountId ?? dirs.find(dir => dir.workspaceId === selected.id)?.id : undefined
  return <>
    {currentDeviceDirs.map(dir => <div key={dir.id} data-current-device-folder={dir.id}>
      <Branch openOriginal={openOriginal} dir={dir} name={dir.name} scope={scope} path=""
        readOnly={readOnly || dir.access === 'read'} onOpened={onOpened}
        onChanged={() => { setReloadSeq(v => v + 1) }}
        selected={selectedId === dir.id ? selected ?? undefined : undefined} />
    </div>)}
    {otherDeviceGroups.map(group => (
      <OtherDeviceGroup
        key={group.deviceKey}
        deviceKey={group.deviceKey}
        location={group.location}
        dirs={group.dirs}
        scope={scope}
        readOnly={readOnly}
        selectedId={selectedId}
        selected={selected}
        openOriginal={openOriginal}
        onOpened={onOpened}
        onChanged={() => { setReloadSeq(v => v + 1) }}
      />
    ))}
    {files.filter(file => file.scope === scope).map(({ key, handle }) => <ContextMenu key={key}
      items={[{ id: 'unlink', icon: Unlink, label: t('removeLink'), onSelect: () => {
        if (runtime().memberScope?.() !== scope) return
        if (!forgetBookmark(scope, key)) {
          push({ v: 'warning', title: t('unsavedChanges') })
          return
        }
        void bookmarks(scope, key).then(() => { changes.forEach((update) => { update(scope) }) }, fail)
      } }]}>
      <OriginalRow name={handle.name} local open={(pin) => {
        if (runtime().memberScope?.() !== scope) return
        openOriginal({ kind: 'local', handle, scope, bookmark: key, access: restoreRead(handle), readOnly }, pin)
        onOpened?.()
      }} />
    </ContextMenu>)}
  </>
}
