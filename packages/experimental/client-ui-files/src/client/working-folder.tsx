/**
 * Conversation working-folder helpers and views shared by `FilesSidebar`, `LinkedFiles`, and `Files`.
 *
 * Reads `runtime().workingFolder` (`uiWorkspace.currentFolder`) via `useSyncExternalStore` so both
 * the sidebar Files tree and the Files page switch to a new device or directory in the exact frame
 * the selection changes, painting kept directory rows immediately or a calm skeleton while connecting.
 */
import { folderNameOfTrimmed } from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import { ChevronRight, Cpu, Folder, FolderOpen, Monitor, RefreshCw, Server, TriangleAlert } from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { k } from './cx.ts'
import { kindOf } from './data.ts'
import { Button, EmptyState, ErrorState, IconButton, SkeletonRows } from './kit.ts'
import { useOpenOriginal } from './originals.ts'
import { FIcon } from './parts.tsx'
import { FolderReadError, reasonKey } from './read-failure.ts'
import {
  runtime,
  type MountedLocalFolder,
  type Translate,
  type WorkingDirectoryEntry,
  type WorkingDirectoryListing,
  type WorkingFolderSnapshot,
} from './runtime.tsx'

const noopSubscribe = (): (() => void) => () => undefined
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/**
 * Canonical string key identifying one execution device (`host`, `ssh:<profileId>`, or `environment:<id>`).
 * @param location - workspace location; absent means this computer (`host`).
 * @returns stable device key.
 */
export function locationKeyOf(location: WorkspaceLocation | undefined): string {
  if (location === undefined || location.kind === 'host') return 'host'
  if (location.kind === 'ssh') return `ssh:${location.profileId}`
  return `environment:${location.environmentId}`
}

/**
 * Check whether two workspace locations refer to the same execution device.
 * @param a - first location (absent means `host`).
 * @param b - second location (absent means `host`).
 * @returns true when both address the same device.
 */
export function sameWorkspaceDevice(a: WorkspaceLocation | undefined, b: WorkspaceLocation | undefined): boolean {
  return locationKeyOf(a) === locationKeyOf(b)
}

/**
 * Strip Windows `\\?\` extended-length prefixes before path display or comparison.
 * @param dirPath - input path string.
 * @returns normalized path without extended-length prefix.
 */
export function stripWinExtendedPrefix(dirPath: string): string {
  const trimmed = dirPath.trim()
  if (/^\\\\\?\\UNC\\/iu.test(trimmed)) return `\\\\${trimmed.slice(8)}`
  if (/^\\\\\?\\[A-Za-z]:/u.test(trimmed)) return trimmed.slice(4)
  return trimmed
}

/**
 * Extract the readable folder basename across POSIX and Windows roots.
 * @param dirPath - absolute directory path.
 * @returns final folder name, or the root spelling (`/` or `C:\`).
 */
export function folderBaseName(dirPath: string): string {
  return folderNameOfTrimmed(stripWinExtendedPrefix(dirPath))
}

/**
 * Normalize a directory path for equality comparisons across Windows drive/slash forms and POSIX trailing slashes.
 * @param dirPath - path to normalize.
 * @returns comparable path string.
 */
export function normalizeComparablePath(dirPath: string): string {
  const trimmed = stripWinExtendedPrefix(dirPath)
  if (trimmed === '') return ''
  if (/^[A-Za-z]:[/\\]*$/u.test(trimmed)) return `${trimmed.charAt(0).toLowerCase()}:\\`
  const winPath = /^[A-Za-z]:/u.test(trimmed) || trimmed.startsWith('\\\\')
  return winPath
    ? trimmed.replaceAll('/', '\\').replace(/\\+$/u, '').toLowerCase()
    : trimmed.replace(/(?<!^)\/+$/u, '')
}

/**
 * Join a working-folder root and a relative path, always using POSIX `/` for non-host locations.
 * @param rootPath - working-folder root path.
 * @param relativePath - child relative path (`''` for root itself).
 * @param location - execution location owning `rootPath`.
 * @returns joined absolute path on the target device.
 */
export function joinFolderPath(
  rootPath: string,
  relativePath: string,
  location?: WorkspaceLocation,
): string {
  const cleanRel = relativePath.replace(/^[/\\]+/u, '')
  if (cleanRel === '') return rootPath
  const isRemote = location !== undefined && location.kind !== 'host'
  const sep = !isRemote && rootPath.includes('\\') ? '\\' : '/'
  const trimmedRoot = sep === '/' && /^\/+$/u.test(rootPath)
    ? ''
    : rootPath.replace(/[/\\]+$/u, '')
  const normalizedRel = sep === '\\' ? cleanRel.replaceAll('/', '\\') : cleanRel.replaceAll('\\', '/')
  return `${trimmedRoot}${sep}${normalizedRel}`
}

/**
 * Localized human-readable device name for a {@link WorkspaceLocation}.
 * @param location - target device location; absent means this computer.
 * @param t - `files` namespace translator.
 * @returns localized device name.
 */
export function deviceLabelOf(location: WorkspaceLocation | undefined, t: Translate): string {
  if (location === undefined || location.kind === 'host') return t('device.host')
  if (location.kind === 'ssh') {
    const host = location.hostLabel?.trim()
    return host !== undefined && host !== '' ? host : location.profileId
  }
  const label = location.label?.trim()
  return label !== undefined && label !== '' ? label : t('device.environment')
}

/**
 * Icon component representing one {@link WorkspaceLocation} kind.
 * @param location - target device location; absent means this computer.
 * @returns Lucide icon component.
 */
export function deviceIconOf(location: WorkspaceLocation | undefined): typeof Monitor {
  if (location === undefined || location.kind === 'host') return Monitor
  return location.kind === 'ssh' ? Server : Cpu
}

/**
 * Format the single-line working-folder header `<folder> · <device>` and its hover title.
 * @param folderName - short folder name (or `"Choose folder"`).
 * @param deviceName - localized device name.
 * @param fullPath - optional full path appended to the hover title.
 * @returns `label` for the single text element and `title` for hover disclosure.
 */
export function formatWorkingFolderHeader(
  folderName: string,
  deviceName: string,
  fullPath?: string,
): { readonly label: string; readonly title: string } {
  const label = `${folderName} · ${deviceName}`
  const title = fullPath !== undefined && fullPath !== '' && fullPath !== folderName
    ? `${label} — ${fullPath}`
    : label
  return { label, title }
}

/**
 * Format the quiet offline timestamp line (`Offline, last read <time>`).
 * @param t - `files` namespace translator.
 * @param fetchedAt - optional epoch timestamp in milliseconds.
 * @returns localized offline status string.
 */
export function offlineStatusText(t: Translate, fetchedAt?: number): string {
  if (fetchedAt === undefined || !Number.isFinite(fetchedAt)) return t('status.offlineNoTime')
  const date = new Date(fetchedAt)
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  const time = new Intl.DateTimeFormat(undefined, sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
  return t('status.offline', { time })
}

/**
 * Convert any directory-read rejection into one plain localized sentence (never raw error messages).
 * @param error - caught failure value.
 * @param t - `files` namespace translator.
 * @returns localized plain-language sentence.
 */
export function plainDirectoryErrorText(error: unknown, t: Translate): string {
  if (error instanceof FolderReadError) return t(error.key)
  return t('cannotReadFolderPlain')
}

/**
 * Sort directory entries with folders first and natural case-insensitive name order within each group.
 * @param entries - raw directory entries.
 * @returns ordered copy.
 */
export function orderWorkingEntries<E extends { readonly kind: string; readonly name: string }>(entries: readonly E[]): E[] {
  return [...entries].sort((left, right) => {
    const group = Number(right.kind === 'directory') - Number(left.kind === 'directory')
    return group !== 0 ? group : byName.compare(left.name, right.name)
  })
}

/**
 * Synchronously observe `runtime().workingFolder` (`uiWorkspace.currentFolder`) in the same frame it changes.
 * @returns current conversation working-folder snapshot, or `undefined` when unbound.
 */
export function useWorkingFolder(): WorkingFolderSnapshot | undefined {
  const rt = runtime()
  const source = rt.workingFolder
  return useSyncExternalStore(
    useCallback(listener => (source === undefined ? noopSubscribe() : source.subscribe(listener)), [source]),
    () => source?.getSnapshot(),
  )
}

/**
 * Check whether the active conversation folder is already ready on `host` and matches the Space's synced `mountedFolder`.
 * @param folder - conversation working-folder snapshot.
 * @param mountedFolder - Space's currently mounted local folder.
 * @returns true only when the Space entity tree (`s.fs`) represents the exact conversation folder on `host`.
 */
export function isSyncedHostSpaceFolder(
  folder: WorkingFolderSnapshot | undefined,
  mountedFolder: MountedLocalFolder | null,
): boolean {
  if (folder === undefined) return true
  if (folder.phase !== 'ready' || folder.location.kind !== 'host' || folder.path === undefined) return false
  if (mountedFolder === null || (mountedFolder.location !== undefined && mountedFolder.location.kind !== 'host')) {
    return false
  }
  return normalizeComparablePath(folder.path) === normalizeComparablePath(mountedFolder.path)
}

interface LevelLoadState {
  readonly key: string
  readonly listing?: WorkingDirectoryListing | undefined
  readonly loading: boolean
  readonly refreshing: boolean
  readonly offline: boolean
  readonly fetchedAt?: number | undefined
  readonly error?: string | undefined
}

function useWorkingDirectoryLevel(
  location: WorkspaceLocation,
  targetPath: string | undefined,
  phase: WorkingFolderSnapshot['phase'],
  phaseFailure: string | undefined,
  enabled: boolean,
): {
  readonly listing: WorkingDirectoryListing | undefined
  readonly loading: boolean
  readonly refreshing: boolean
  readonly offline: boolean
  readonly fetchedAt: number | undefined
  readonly error: string | undefined
  readonly retry: () => void
} {
  const rt = runtime()
  const { t, peekWorkingDirectory, listWorkingDirectory } = rt
  const locKey = locationKeyOf(location)
  const levelKey = targetPath === undefined ? `${locKey}\0__none__` : `${locKey}\0${targetPath}`
  const kept = enabled && targetPath !== undefined ? peekWorkingDirectory?.(location, targetPath) : undefined
  const [reloadTick, setReloadTick] = useState(0)
  const [state, setState] = useState<LevelLoadState>(() => ({
    key: levelKey,
    listing: kept,
    loading: kept === undefined && enabled && targetPath !== undefined && phase !== 'failed',
    refreshing: kept !== undefined && kept.offline !== true,
    offline: kept?.offline === true,
    fetchedAt: kept?.fetchedAt,
  }))
  const generationRef = useRef(0)

  const retry = useCallback(() => {
    const activeWf = rt.workingFolder?.getSnapshot()
    if (activeWf?.phase === 'failed' && activeWf.path !== undefined && rt.selectWorkingFolder !== undefined) {
      void rt.selectWorkingFolder({ location: activeWf.location, path: activeWf.path })
      return
    }
    setReloadTick(v => v + 1)
  }, [rt])

  useLayoutEffect(() => {
    if (!enabled || targetPath === undefined) return
    if (phase === 'failed' && kept === undefined) {
      setState({
        key: levelKey,
        listing: undefined,
        loading: false,
        refreshing: false,
        offline: false,
        error: phaseFailure && phaseFailure.trim() !== '' ? phaseFailure : t('cannotReadFolderPlain'),
      })
      return
    }
    if (listWorkingDirectory === undefined) {
      setState({
        key: levelKey,
        listing: kept,
        loading: kept === undefined && phase === 'pending',
        refreshing: kept !== undefined && phase === 'pending',
        offline: kept?.offline === true,
        fetchedAt: kept?.fetchedAt,
      })
      return
    }
    const gen = ++generationRef.current
    const controller = new AbortController()
    const seeded = peekWorkingDirectory?.(location, targetPath)
    setState({
      key: levelKey,
      listing: seeded,
      loading: seeded === undefined,
      refreshing: seeded !== undefined && seeded.offline !== true,
      offline: seeded?.offline === true,
      fetchedAt: seeded?.fetchedAt,
      error: undefined,
    })

    void listWorkingDirectory(location, targetPath, { signal: controller.signal }).then((first) => {
      if (controller.signal.aborted || generationRef.current !== gen) return
      const needsFresh = first.stale === true && first.offline !== true
      setState({
        key: levelKey,
        listing: first,
        loading: false,
        refreshing: needsFresh || phase === 'pending',
        offline: first.offline === true,
        fetchedAt: first.fetchedAt,
        error: undefined,
      })
      if (needsFresh) {
        void listWorkingDirectory(location, targetPath, { fresh: true, signal: controller.signal }).then((fresh) => {
          if (controller.signal.aborted || generationRef.current !== gen) return
          setState({
            key: levelKey,
            listing: fresh,
            loading: false,
            refreshing: phase === 'pending',
            offline: fresh.offline === true,
            fetchedAt: fresh.fetchedAt ?? first.fetchedAt,
            error: undefined,
          })
        }, () => {
          if (controller.signal.aborted || generationRef.current !== gen) return
          setState({
            key: levelKey,
            listing: first,
            loading: false,
            refreshing: false,
            offline: true,
            fetchedAt: first.fetchedAt,
            error: undefined,
          })
        })
      }
    }, (err: unknown) => {
      if (controller.signal.aborted || generationRef.current !== gen) return
      if (seeded !== undefined) {
        setState({
          key: levelKey,
          listing: seeded,
          loading: false,
          refreshing: false,
          offline: true,
          fetchedAt: seeded.fetchedAt,
          error: undefined,
        })
        return
      }
      if (phase === 'pending') {
        // Still connecting with no cached listing yet: keep calm skeleton until ready or failed.
        setState({
          key: levelKey,
          listing: undefined,
          loading: true,
          refreshing: false,
          offline: false,
          error: undefined,
        })
        return
      }
      console.warn('client-ui-files: the folder could not be read', err)
      setState({
        key: levelKey,
        listing: undefined,
        loading: false,
        refreshing: false,
        offline: false,
        error: plainDirectoryErrorText(err, t),
      })
    })

    return () => {
      controller.abort()
    }
  }, [enabled, levelKey, targetPath, phase, phaseFailure, reloadTick, listWorkingDirectory, peekWorkingDirectory, t])

  // Re-read once a pending connection transitions to ready on the same (location, path).
  const prevPhaseRef = useRef(phase)
  useEffect(() => {
    const wasPending = prevPhaseRef.current === 'pending'
    prevPhaseRef.current = phase
    if (wasPending && phase === 'ready' && enabled && targetPath !== undefined) {
      setReloadTick(v => v + 1)
    }
  }, [phase, enabled, targetPath])

  // Same-frame synchronous fallback when `levelKey` changed during render before effects run!
  if (state.key !== levelKey) {
    if (phase === 'failed' && kept === undefined) {
      return {
        listing: undefined,
        loading: false,
        refreshing: false,
        offline: false,
        fetchedAt: undefined,
        error: phaseFailure && phaseFailure.trim() !== '' ? phaseFailure : t('cannotReadFolderPlain'),
        retry,
      }
    }
    return {
      listing: kept,
      loading: kept === undefined,
      refreshing: kept !== undefined && (kept.offline !== true || phase === 'pending'),
      offline: kept?.offline === true && phase !== 'pending',
      fetchedAt: kept?.fetchedAt,
      error: undefined,
      retry,
    }
  }

  return {
    listing: state.listing,
    loading: state.loading,
    refreshing: state.refreshing || (state.listing !== undefined && phase === 'pending'),
    offline: !state.refreshing && phase !== 'pending' && state.offline,
    fetchedAt: state.fetchedAt,
    error: state.error,
    retry,
  }
}

function WorkingSubtree({
  location,
  rootPath,
  folderTitle,
  entry,
  readOnly,
  scope,
  onOpened,
}: {
  readonly location: WorkspaceLocation
  readonly rootPath: string
  readonly folderTitle: string
  readonly entry: WorkingDirectoryEntry
  readonly readOnly: boolean
  readonly scope: string
  readonly onOpened?: (() => void) | undefined
}) {
  const rt = runtime()
  const { t } = rt
  const openOriginal = useOpenOriginal()
  const [open, setOpen] = useState(false)
  const childAbsPath = joinFolderPath(rootPath, entry.relativePath, location)
  const level = useWorkingDirectoryLevel(location, childAbsPath, 'ready', undefined, open && entry.kind === 'directory')

  if (entry.kind === 'directory') {
    const entries = level.listing === undefined ? [] : orderWorkingEntries(level.listing.entries)
    return (
      <>
        <button
          type="button"
          className={k('tree-row linkRow')}
          title={childAbsPath}
          aria-expanded={open}
          onClick={() => { setOpen(v => !v) }}
        >
          <ChevronRight size={12} className={k('tree-chev-ic')} data-open={open} />
          {open ? <FolderOpen size={14} /> : <Folder size={14} />}
          <span className={k('grow trunc')}>{entry.name}</span>
        </button>
        {open && (
          <div className={k('linkBranch')}>
            {level.refreshing && (
              <div className={k('fl-wf-status')} data-working-status="refreshing">{t('status.refreshing')}</div>
            )}
            {!level.refreshing && level.offline && (
              <div className={k('fl-wf-status')} data-working-status="offline">{offlineStatusText(t, level.fetchedAt)}</div>
            )}
            {level.error !== undefined && (
              <div className={k('fl-wf-err')} role="alert" data-working-status="error">
                <span className={k('fl-wf-err-msg')}>{level.error}</span>
                <Button size="xs" variant="ghost" onClick={level.retry}>{t('retry')}</Button>
              </div>
            )}
            {level.loading && level.listing === undefined && level.error === undefined && (
              <div className={k('fl-wf-skel')} data-working-status="loading" aria-busy="true">
                <SkeletonRows rows={2} delayMs={0} label={t('loading')} />
              </div>
            )}
            {level.listing !== undefined && entries.length === 0 && (
              <div className={k('fl-wf-status')}>{t('emptyLinked')}</div>
            )}
            {entries.map(child => (
              <WorkingSubtree
                key={child.relativePath}
                location={location}
                rootPath={rootPath}
                folderTitle={folderTitle}
                entry={{
                  ...child,
                  relativePath: entry.relativePath ? `${entry.relativePath.replace(/\/+$/u, '')}/${child.name}` : child.name,
                }}
                readOnly={readOnly}
                scope={scope}
                onOpened={onOpened}
              />
            ))}
            {level.listing?.truncated && <div className={k('fl-wf-status')}>{t('truncated')}</div>}
          </div>
        )}
      </>
    )
  }

  const disabled = rt.readWorkingFile === undefined || entry.kind !== 'file' || entry.problem !== undefined
  const note = entry.problem === undefined
    ? undefined
    : t('entryUnreadable', { name: entry.name, reason: t(reasonKey(entry.problem)) })
  const openFile = (pin: boolean) => {
    if (disabled) return
    openOriginal({
      kind: 'working',
      scope,
      location,
      locationKey: locationKeyOf(location),
      absolutePath: childAbsPath,
      relativePath: entry.relativePath,
      name: entry.name,
      folder: folderTitle,
      readOnly,
    }, pin)
    onOpened?.()
  }

  return (
    <button
      type="button"
      className={k('tree-row linkRow')}
      disabled={disabled}
      title={note ?? childAbsPath}
      onClick={(event) => { if (event.detail < 2) openFile(false) }}
      onDoubleClick={() => { openFile(true) }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (!event.repeat) openFile(true)
      }}
    >
      <span className={k('tree-gap')} data-link-row="" aria-hidden="true" />
      <FIcon file={{ name: entry.name, kind: kindOf(entry.name) }} size={14} />
      <span className={k('grow trunc')}>{entry.name}</span>
      {note !== undefined && <TriangleAlert size={12} role="img" aria-label={note} />}
    </button>
  )
}

/**
 * Sidebar tree view of the active conversation's working folder (used while pending, failed,
 * remote, or distinct from the Space primary mount).
 * @param props - active conversation folder snapshot, viewer read-only flag, folder-picker action, and drawer close callback.
 * @returns immediate kept rows, calm skeleton, or plain-sentence retry notice.
 */
export function WorkingFolderTreeSection({
  folder,
  readOnly,
  onChooseFolder,
  onOpened,
}: {
  readonly folder: WorkingFolderSnapshot
  readonly readOnly: boolean
  readonly onChooseFolder?: (() => void) | undefined
  readonly onOpened?: (() => void) | undefined
}) {
  const rt = runtime()
  const { t } = rt
  const scope = rt.memberScope?.() ?? 'working-folder'
  const level = useWorkingDirectoryLevel(
    folder.location,
    folder.path,
    folder.phase,
    folder.failure,
    folder.path !== undefined,
  )

  if (folder.path === undefined) {
    return (
      <div className={k('fl-missing-box')} data-working-folder-state="choose">
        <span className={k('c2')}>{t('chooseFolderBody')}</span>
        {onChooseFolder && !readOnly && (
          <div className={k('row gap1')}>
            <Button size="xs" variant="secondary" onClick={onChooseFolder}>{t('chooseFolder')}</Button>
          </div>
        )}
      </div>
    )
  }

  const rootPath = folder.path
  const folderTitle = folderBaseName(rootPath)
  const entries = level.listing === undefined ? [] : orderWorkingEntries(level.listing.entries)

  return (
    <div
      data-working-folder-tree={rootPath}
      data-working-folder-device={locationKeyOf(folder.location)}
      data-working-folder-phase={folder.phase}
    >
      {level.refreshing && (
        <div className={k('fl-wf-status')} data-working-status="refreshing">{t('status.refreshing')}</div>
      )}
      {!level.refreshing && level.offline && (
        <div className={k('fl-wf-status')} data-working-status="offline">{offlineStatusText(t, level.fetchedAt)}</div>
      )}
      {level.error !== undefined && (
        <div className={k('fl-wf-err')} role="alert" data-working-status="error">
          <span className={k('fl-wf-err-msg')}>{level.error}</span>
          <Button size="xs" variant="ghost" onClick={level.retry}>{t('retry')}</Button>
        </div>
      )}
      {level.loading && level.listing === undefined && level.error === undefined && (
        <div className={k('fl-wf-skel')} data-working-status="loading" aria-busy="true">
          <SkeletonRows rows={3} delayMs={0} label={t('loading')} />
        </div>
      )}
      {level.listing !== undefined && entries.length === 0 && (
        <div className={k('fl-wf-status')} data-working-status="empty">{t('thisFolderIsEmpty')}</div>
      )}
      {entries.map(entry => (
        <WorkingSubtree
          key={entry.relativePath || entry.name}
          location={folder.location}
          rootPath={rootPath}
          folderTitle={folderTitle}
          entry={{ ...entry, relativePath: entry.relativePath || entry.name }}
          readOnly={readOnly}
          scope={scope}
          onOpened={onOpened}
        />
      ))}
      {level.listing?.truncated && <div className={k('fl-wf-status')}>{t('truncated')}</div>}
    </div>
  )
}

/**
 * Main Files-page directory view of the active conversation's working folder, synchronized in the same frame as `currentFolder`.
 * @param props - active conversation folder snapshot, viewer read-only flag, and folder-picker callback.
 * @returns main workbench view displaying kept rows immediately, a calm skeleton while connecting, or a plain-sentence retry state.
 */
export function WorkingFolderBenchView({
  folder,
  readOnly,
  onChooseFolder,
}: {
  readonly folder: WorkingFolderSnapshot
  readonly readOnly: boolean
  readonly onChooseFolder?: (() => void) | undefined
}) {
  const rt = runtime()
  const { t } = rt
  const openOriginal = useOpenOriginal()
  const scope = rt.memberScope?.() ?? 'working-folder'
  const folderKey = `${locationKeyOf(folder.location)}\0${folder.path ?? ''}`
  const [subState, setSubState] = useState<{ readonly rootKey: string; readonly relPath: string }>({
    rootKey: folderKey,
    relPath: '',
  })
  const activeRelPath = subState.rootKey === folderKey ? subState.relPath : ''
  const targetPath = folder.path === undefined
    ? undefined
    : joinFolderPath(folder.path, activeRelPath, folder.location)

  const level = useWorkingDirectoryLevel(
    folder.location,
    targetPath,
    folder.phase,
    folder.failure,
    targetPath !== undefined,
  )

  const segments = useMemo(
    () => (activeRelPath === '' ? [] : activeRelPath.split('/').filter(Boolean)),
    [activeRelPath],
  )

  if (folder.path === undefined) {
    return (
      <div className={k('fl-center')} data-working-page-state="choose">
        <EmptyState
          illustration="folder"
          title={t('chooseFolder')}
          body={t('chooseFolderBody')}
          action={onChooseFolder && !readOnly
            ? <Button variant="primary" icon={<FolderOpen size={16} />} onClick={onChooseFolder}>{t('chooseFolder')}</Button>
            : undefined}
        />
      </div>
    )
  }

  const rootPath = folder.path
  const rootTitle = folderBaseName(rootPath)
  const entries = level.listing === undefined ? [] : orderWorkingEntries(level.listing.entries)

  return (
    <div
      className={k('fl-wf-bench')}
      data-working-page-root={rootPath}
      data-working-page-device={locationKeyOf(folder.location)}
      data-working-page-phase={folder.phase}
    >
      <div className={k('fl-wf-bench-in')}>
        <div className={k('row gap2')} style={{ justifyContent: 'space-between', minWidth: 0 }}>
          <nav className={k('fl-wf-crumbs')} aria-label={t('breadcrumb')}>
            <Button
              size="xs"
              variant={segments.length === 0 ? 'secondary' : 'ghost'}
              onClick={() => { setSubState({ rootKey: folderKey, relPath: '' }) }}
            >
              {rootTitle}
            </Button>
            {segments.map((seg, idx) => {
              const partial = segments.slice(0, idx + 1).join('/')
              const isLast = idx === segments.length - 1
              return (
                <Fragment key={partial}>
                  <span aria-hidden="true">/</span>
                  <Button
                    size="xs"
                    variant={isLast ? 'secondary' : 'ghost'}
                    onClick={() => { setSubState({ rootKey: folderKey, relPath: partial }) }}
                  >
                    {seg}
                  </Button>
                </Fragment>
              )
            })}
          </nav>
          <div className={k('row gap1')} style={{ flex: 'none' }}>
            {level.refreshing && (
              <span className={k('t-caption c3')} data-working-status="refreshing">{t('status.refreshing')}</span>
            )}
            {!level.refreshing && level.offline && (
              <span className={k('t-caption c3')} data-working-status="offline">{offlineStatusText(t, level.fetchedAt)}</span>
            )}
            <IconButton icon={RefreshCw} size="xs" label={t('refreshFiles')} onClick={level.retry} />
          </div>
        </div>

        {level.error !== undefined && (
          <ErrorState
            compact
            title={t('cannotReadThisFolder')}
            desc={level.error}
            onRetry={level.retry}
            retryLabel={t('retry')}
          />
        )}

        {level.loading && level.listing === undefined && level.error === undefined && (
          <div className={k('fl-list')} aria-busy="true" data-working-status="loading">
            <SkeletonRows rows={6} delayMs={0} label={t('loading')} />
          </div>
        )}

        {level.listing !== undefined && entries.length === 0 && (
          <EmptyState compact illustration="folder" title={t('thisFolderIsEmpty')} />
        )}

        {level.listing !== undefined && entries.length > 0 && (
          <div role="list" className={k('col')}>
            {entries.map((entry) => {
              const nextRel = activeRelPath === '' ? entry.name : `${activeRelPath}/${entry.name}`
              const absPath = joinFolderPath(rootPath, nextRel, folder.location)
              const isDir = entry.kind === 'directory'
              const disabled = !isDir && (rt.readWorkingFile === undefined || entry.kind !== 'file' || entry.problem !== undefined)
              return (
                <button
                  key={nextRel}
                  type="button"
                  role="listitem"
                  disabled={disabled}
                  title={absPath}
                  className={k('fl-row linkRow')}
                  onClick={() => {
                    if (isDir) {
                      setSubState({ rootKey: folderKey, relPath: nextRel })
                      return
                    }
                    if (disabled) return
                    openOriginal({
                      kind: 'working',
                      scope,
                      location: folder.location,
                      locationKey: locationKeyOf(folder.location),
                      absolutePath: absPath,
                      relativePath: nextRel,
                      name: entry.name,
                      folder: rootTitle,
                      readOnly,
                    }, true)
                  }}
                >
                  <span className={k('fl-ic')}>
                    {isDir
                      ? <Folder size={16} />
                      : <FIcon file={{ name: entry.name, kind: kindOf(entry.name) }} size={16} />}
                  </span>
                  <span className={k('grow trunc')}>{entry.name}</span>
                </button>
              )
            })}
            {level.listing.truncated && <div className={k('fl-wf-status')}>{t('truncated')}</div>}
          </div>
        )}
      </div>
    </div>
  )
}
