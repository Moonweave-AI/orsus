/**
 * The file tree's body: the session's workspace root, listed one level at a time.
 *
 * Everything the tree keeps lives in its store, keyed by tab; everything it asks
 * for goes through its injected face. The component itself only decides what to
 * draw for each absolute path and what a click means: a directory toggles, a
 * file opens through the owner's `tabActions` for a `file:` viewer to claim, and
 * anything else is shown but refuses to open. The header uses the shared
 * PathLabel for the root, followed by reload and workspace directory actions.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { RemoteFailure, WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import type {
  InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore, TranslateNS,
} from '@moonweaveai/orsus-client-ui-slots'
import {
  EmptyState, ErrorState, IconFolderCloseRegular, IconRefreshOutlineRegular, Tooltip, IconPauseOutlineRegular, IconPlayOutlineRegular,
  TreeRow, useTreeKeys, Button, SkeletonRows,
  folderNameOfTrimmed, formatReadTime,
} from '@moonweaveai/orsus-client-ui-primitives'
import { fileAddressFor, relativizeToCwd } from '@moonweaveai/orsus-util-workspace-path'
import type { WorkspaceDirectoryEntry } from '@moonweaveai/orsus-api-workspace-files/types'
import { FileTile, displaySize } from './FileTile.tsx'
import { childPath, locationKeyOf } from './face.ts'
import type { FilesInjected } from './face.ts'
import type {} from './locales.ts'
import type { FilesTabState, createFilesStore } from './store.ts'
import css from './FilesBody.module.css'

/** The body's composed props: the tab it draws, its store, its face, and its copy. */
export type FilesBodyProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'sidebar.right.tab.files.actions'>
  & PropsStore<ReturnType<typeof createFilesStore>>
  & InjectFace<FilesInjected>
  & PropsLocale<'sidebarFiles'>

/** Natural, case-insensitive name order, so `file2` precedes `file10`. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/**
 * Extract the readable folder label from an absolute path across POSIX and Windows.
 * @param dirPath - absolute directory path.
 * @returns final folder name, or the root spelling (`/` or `C:\`).
 */
export function folderNameOf(dirPath: string): string {
  return folderNameOfTrimmed(dirPath.trim())
}

/**
 * Localized device name for one {@link WorkspaceLocation}.
 * @param location - target device location; absent means local Host.
 * @param t - namespace translator.
 * @returns human-readable device name.
 */
export function deviceNameOf(location: WorkspaceLocation | undefined, t: TranslateNS<'sidebarFiles'>): string {
  if (location === undefined || location.kind === 'host') return t('location.host')
  if (location.kind === 'ssh') {
    const host = location.hostLabel?.trim()
    return host !== undefined && host !== '' ? host : location.profileId
  }
  const label = location.label?.trim()
  return label !== undefined && label !== '' ? label : t('location.environment')
}

function offlineLine(t: TranslateNS<'sidebarFiles'>, fetchedAt?: number): string {
  if (fetchedAt === undefined || !Number.isFinite(fetchedAt)) return t('status.offlineNoTime')
  return t('status.offline', { time: formatReadTime(fetchedAt) })
}

/**
 * Order one level's entries for display: directories first, then everything
 * else, each group by name. The endpoint's order is a listing fact; this is the
 * reader's.
 * @param entries - the listing as the endpoint returned it.
 * @returns a new array, directories first, then by name within each group.
 */
export function orderEntries<T extends Pick<WorkspaceDirectoryEntry, 'type' | 'name'>>(entries: readonly T[]): T[] {
  return [...entries].sort((left, right) => {
    const group = Number(right.type === 'directory') - Number(left.type === 'directory')
    return group !== 0 ? group : byName.compare(left.name, right.name)
  })
}

interface FileRowProps {
  readonly name: string
  readonly kind: 'file' | 'directory'
  readonly expanded?: boolean
  readonly active?: boolean
  readonly size?: number | undefined
  readonly depth?: number | undefined
  readonly path?: string | undefined
  readonly onOpen: () => void
  /** Chevron activation of a directory row; the row itself opens the folder destination. */
  readonly onToggle?: (() => void) | undefined
  /** Accessible name of the chevron toggle. */
  readonly toggleLabel?: string | undefined
}

/**
 * Present one navigable file or directory in a file browser.
 * @param props - Entry name, kind, current state, and activation.
 * @returns A keyboard-accessible file row.
 */
export function FileRow({ name, kind, active, expanded, size, depth, path, onOpen, onToggle, toggleLabel }: FileRowProps): ReactNode {
  const directory = kind === 'directory'
  return <TreeRow
    name={name}
    kind={directory ? 'branch' : 'leaf'}
    depth={depth ?? 0}
    expanded={expanded === true}
    selected={active === true}
    title={path ?? name}
    toggleLabel={toggleLabel}
    icon={directory ? <IconFolderCloseRegular size={14} /> : <FileTile name={name} />}
    meta={size === undefined ? undefined : displaySize(size)}
    onOpen={onOpen}
    onToggle={onToggle}
  />
}

/**
 * Say why a directory could not be listed as one plain localized sentence, never exposing raw messages.
 * @param t - namespace-bound translate.
 * @param failure - the settled Remote failure.
 * @returns the plain-language sentence to show under the directory.
 */
export function failureLine(t: TranslateNS<'sidebarFiles'>, failure: RemoteFailure): string {
  switch (failure.code) {
    case 'workspace-file/not-found': return t('error.notFound')
    case 'workspace-file/outside-workspace': return t('error.outsideWorkspace')
    case 'workspace-file/not-directory': return t('error.notDirectory')
    default: return t('error.unavailable')
  }
}

/** What every level shares: the tab's tree and the two gestures. */
interface TreeContext {
  readonly state: FilesTabState
  readonly pendingRoot: boolean
  readonly onToggle: (parent: string, path: string) => void
  readonly onOpen: (path: string) => void
  readonly onFolder: (parent: string, path: string | null) => void
  readonly onReload: () => void
  /** Read the tree again and this folder, which the tree may not have expanded. */
  readonly onRetryFolder: (path: string) => void
  readonly t: TranslateNS<'sidebarFiles'>
}

/** One entry's row, and its children when it is an expanded directory. */
function Entry({ parent, entry, tree, depth }: {
  parent: string
  entry: WorkspaceDirectoryEntry
  tree: TreeContext
  depth: number
}): ReactNode {
  const path = childPath(parent, entry.name)
  if (entry.type === 'directory') {
    const expanded = tree.state.expanded.includes(path)
    return (
      <li className={css.item} data-files-entry="directory" data-files-path={path}>
        <FileRow name={entry.name} kind="directory" depth={depth} expanded={expanded} active={tree.state.folder === path}
          toggleLabel={tree.t('row.toggle', { name: entry.name })}
          onToggle={() => { tree.onToggle(parent, path) }} onOpen={() => { tree.onFolder(parent, path) }} />
        {expanded && <ul className={css.level}><Level path={path} tree={tree} depth={depth + 1} /></ul>}
      </li>
    )
  }
  if (entry.type === 'file') {
    return (
      <li className={css.item} data-files-entry="file" data-files-path={path}>
        <FileRow name={entry.name} kind="file" depth={depth} size={entry.size} onOpen={() => { tree.onOpen(path) }} />
      </li>
    )
  }
  return (
    <li className={css.item} data-files-entry="other" data-files-path={path}>
      <span className={css.other} aria-disabled="true" title={tree.t('entry.other')}>
        <span className={css.name}>{entry.name}</span>
      </span>
    </li>
  )
}

/** One directory's rows: its state while listing, its entries once listed. */
function Level({ path, tree, depth = 0 }: { path: string; tree: TreeContext; depth?: number }): ReactNode {
  const { state, t } = tree
  const level = state.levels[path]
  if (level === undefined || level.kind === 'loading') {
    return <li className={css.note} data-files-row="loading"><SkeletonRows rows={2} label={t('loading')} /></li>
  }
  if (level.kind === 'failed') {
    return depth === 0
      ? <li data-files-row="failed" data-files-code={level.failure.code}>
        <ErrorState compact centered title={t('failedTitle')} desc={failureLine(t, level.failure)} retryLabel={t('retry')} onRetry={tree.onReload} />
      </li>
      : <li className={css.errorNote} data-files-row="failed" data-files-code={level.failure.code}>
        <span>{failureLine(t, level.failure)}</span>
        <Button size="xs" variant="ghost" onClick={() => { tree.onRetryFolder(path) }}>{t('retry')}</Button>
      </li>
  }
  const entries = orderEntries(level.level.entries)
  const showRefreshing = level.refreshing === true || (depth === 0 && tree.pendingRoot)
  const showOffline = !showRefreshing && level.level.offline === true
  return (
    <>
      {showRefreshing && <li className={css.statusNote} data-files-row="refreshing">{t('status.refreshing')}</li>}
      {showOffline && <li className={css.statusNote} data-files-row="offline">{offlineLine(t, level.level.fetchedAt)}</li>}
      {level.failure !== undefined && (
        <li className={css.errorNote} data-files-row="failed">
          <span>{failureLine(t, level.failure)}</span>
          <Button size="xs" variant="ghost" onClick={() => { if (depth === 0) tree.onReload(); else tree.onRetryFolder(path) }}>{t('retry')}</Button>
        </li>
      )}
      {entries.length === 0 && (depth === 0
        ? <li data-files-row="empty"><EmptyState compact centered illustration="folder" title={t('empty')} body={t('emptyBody')} /></li>
        : <li className={css.note} data-files-row="empty">{t('empty')}</li>)}
      {entries.map(entry => <Entry key={entry.name} parent={path} entry={entry} tree={tree} depth={depth} />)}
      {level.level.truncated && <li className={css.note} data-files-row="truncated">{t('truncated')}</li>}
    </>
  )
}

function FilteredFiles({ tree, query, onClear }: { tree: TreeContext; query: string; onClear: () => void }): ReactNode {
  const matches = Object.entries(tree.state.levels).flatMap(([parent, level]) => {
    if (level.kind !== 'ready') return []
    return level.level.entries.flatMap((entry) => {
      if (entry.type !== 'file') return []
      const path = childPath(parent, entry.name)
      const label = relativizeToCwd(path, tree.state.root)
      return label.toLocaleLowerCase().includes(query) ? [{ path, label, size: entry.size }] : []
    })
  }).sort((left, right) => byName.compare(left.label, right.label))
  if (matches.length === 0) {
    return <li>
      <EmptyState compact centered illustration="search-none" title={tree.t('noMatches')} body={tree.t('noMatchesBody')}
        action={<Button size="md" variant="secondary" onClick={onClear}>{tree.t('clearFilter')}</Button>} />
    </li>
  }
  return matches.map(match => <li key={match.path} className={css.item}>
    <FileRow kind="file" name={match.label} size={match.size} onOpen={() => { tree.onOpen(match.path) }} />
  </li>)
}

/**
 * A folder as a destination: its path as breadcrumbs and its entries as one flat list.
 * A folder entry navigates into it, a file opens through the owner.
 */
function FolderView({ tree, folder }: { tree: TreeContext; folder: string }): ReactNode {
  const { state, t } = tree
  const level = state.levels[folder]
  const relative = relativizeToCwd(folder, state.root)
  const trail = relative === '' || relative === folder
    ? []
    : relative.split('/').filter(segment => segment !== '').reduce<{ name: string; path: string }[]>((acc, name) => {
      acc.push({ name, path: childPath(acc.at(-1)?.path ?? state.root, name) })
      return acc
    }, [])
  const entries = level?.kind === 'ready' ? orderEntries(level.level.entries) : []
  return (
    <div className={css.folder} data-files-folder={folder}>
      <nav className={css.crumbs} aria-label={t('folder.path')}>
        <Button size="xs" onClick={() => { tree.onFolder(state.root, null) }}>{t('folder.back')}</Button>
        {[{ name: relativizeToCwd(state.root, state.root) || state.root.split('/').filter(Boolean).at(-1) || state.root, path: state.root }, ...trail].map((crumb, index, all) => (
          <span key={crumb.path} className={css.crumbItem}>
            {index === all.length - 1
              ? <span aria-current="page">{crumb.name}</span>
              : <Button size="xs" onClick={() => { tree.onFolder(state.root, crumb.path) }}>{crumb.name}</Button>}
          </span>
        ))}
        {level?.kind === 'ready' && <span className={css.count}>{t('folder.items', { count: entries.length })}</span>}
      </nav>
      <ul className={css.level} data-files-folder-list>
        {level === undefined || level.kind === 'loading' ? <li className={css.note} data-files-row="loading"><SkeletonRows rows={2} label={t('loading')} /></li> : null}
        {level?.kind === 'failed' && <li data-files-row="failed">
          <ErrorState compact centered title={t('failedTitle')} desc={failureLine(t, level.failure)} retryLabel={t('retry')}
            onRetry={() => { tree.onRetryFolder(folder) }} />
        </li>}
        {level?.kind === 'ready' && level.refreshing === true && (
          <li className={css.statusNote} data-files-row="refreshing">{t('status.refreshing')}</li>
        )}
        {level?.kind === 'ready' && level.refreshing !== true && level.level.offline === true && (
          <li className={css.statusNote} data-files-row="offline">{offlineLine(t, level.level.fetchedAt)}</li>
        )}
        {level?.kind === 'ready' && entries.length === 0 && <li data-files-row="empty">
          <EmptyState compact centered illustration="folder" title={t('empty')} body={t('emptyBody')} />
        </li>}
        {entries.map((entry) => {
          const path = childPath(folder, entry.name)
          return entry.type === 'other'
            ? <li key={entry.name} className={css.item}><span className={css.other} aria-disabled="true" title={t('entry.other')}><span className={css.name}>{entry.name}</span></span></li>
            : (
              <li key={entry.name} className={css.item} data-files-entry={entry.type} data-files-path={path}>
                <FileRow name={entry.name} kind={entry.type} size={entry.type === 'file' ? entry.size : undefined}
                  onOpen={() => { if (entry.type === 'directory') tree.onFolder(folder, path); else tree.onOpen(path) }} />
              </li>
            )
        })}
      </ul>
    </div>
  )
}

interface SessionSummaryProjectionShape {
  readonly cwd?: string | undefined
  readonly projectionValues?: {
    readonly workingDirectory?: string | null | undefined
    readonly workspaceLocation?: {
      readonly location: WorkspaceLocation
      readonly path: string
    } | null | undefined
  } | undefined
}

/** The file tree's body: the workspace root and whatever the reader has opened under it. */
export function FilesBody({
  useTabInfo, sessionId, useSessions, useSessionFolder, useStore, actions,
  start, refresh, setAutoRefresh, toggle, load, peekKept, resolveLocation, t, renderSlot,
}: FilesBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLocaleLowerCase()
  useEffect(() => tab.actions.bindCommands({ refresh: () => { refresh(tab.id) } }), [tab.actions, tab.id, refresh])
  const { signal, actions: tabActions } = tab
  const sessionFolder = useSessionFolder(folder => folder)
  const sessionSummary = useSessions(sessions => sessions.byId[sessionId] as SessionSummaryProjectionShape | undefined)
  const projectedLocation = sessionSummary?.projectionValues?.workspaceLocation ?? undefined
  const projectedWorkingDir = sessionSummary?.projectionValues?.workingDirectory ?? undefined
  const fallbackRoot = projectedLocation?.path ?? projectedWorkingDir ?? sessionSummary?.cwd
  const effectiveRoot = sessionFolder !== undefined ? sessionFolder.path : fallbackRoot
  const effectiveLocation = sessionFolder?.location
    ?? projectedLocation?.location
    ?? (effectiveRoot === undefined ? undefined : resolveLocation?.(sessionId, effectiveRoot))

  const state = useStore(store => store.byTab[tab.id])
  const bodyRef = useRef<HTMLDivElement>(null)
  const onKeyDown = useTreeKeys()
  const scrollTopRef = useRef(0)

  const effectiveLocKey = locationKeyOf(effectiveLocation)
  const rootMatches = state !== undefined
    && effectiveRoot !== undefined
    && state.root === effectiveRoot
    && (state.locationKey ?? 'host') === effectiveLocKey

  const seeded = rootMatches
  useLayoutEffect(() => {
    const body = bodyRef.current
    if (seeded && body !== null) {
      body.scrollTop = state.scrollTop
      scrollTopRef.current = body.scrollTop
    }
  }, [seeded])
  // Scrolling only moves the ref; the store hears about it once, on unmount,
  // so a scroll neither re-renders the tree nor writes after the owner's
  // abort has forgotten the bucket.
  useEffect(() => () => {
    if (seeded && !signal.aborted) actions.scrolled(tab.id, scrollTopRef.current)
  }, [seeded, signal, tab.id, actions])

  useLayoutEffect(() => {
    if (rootMatches || effectiveRoot === undefined || signal.aborted) return
    start(tab.id, effectiveRoot, signal, effectiveLocation)
  }, [rootMatches, effectiveRoot, effectiveLocKey, tab.id, signal, start])

  // When a pending selection transitions to ready on the same (location, root), refresh through the bound Session.
  const prevPhaseRef = useRef(sessionFolder?.phase)
  useEffect(() => {
    const wasPending = prevPhaseRef.current === 'pending'
    prevPhaseRef.current = sessionFolder?.phase
    if (wasPending && sessionFolder?.phase === 'ready' && rootMatches && !signal.aborted) {
      refresh(tab.id)
    }
  }, [sessionFolder?.phase, rootMatches, signal, refresh, tab.id])

  const deviceLabel = deviceNameOf(effectiveLocation, t)

  if (effectiveRoot === undefined) {
    if (sessionFolder !== undefined) {
      const chooseText = `${t('chooseFolder')} · ${deviceLabel}`
      return (
        <div className={css.root} data-files-state="choose-folder">
          <div className={css.header}>
            <span
              className={css.headerTitle}
              title={chooseText}
              data-files-path
              data-files-location={effectiveLocation?.kind ?? 'host'}
            >
              {chooseText}
            </span>
          </div>
          <div className={css.body}>
            <EmptyState compact centered illustration="folder" title={t('chooseFolder')} body={t('noWorkspaceBody')} />
          </div>
        </div>
      )
    }
    return (
      <div data-files-state="no-workspace">
        <EmptyState compact centered illustration="folder" title={t('noWorkspace')} body={t('noWorkspaceBody')} />
      </div>
    )
  }

  if (signal.aborted && state === undefined) return null

  const keptForNewRoot = !rootMatches ? peekKept?.(effectiveLocation, effectiveRoot) : undefined
  const activeState: FilesTabState = rootMatches
    ? state
    : {
      root: effectiveRoot,
      locationKey: effectiveLocKey,
      levels: keptForNewRoot === undefined
        ? {}
        : {
          [effectiveRoot]: {
            kind: 'ready',
            level: keptForNewRoot,
            ...(keptForNewRoot.offline === true ? {} : { refreshing: true }),
          },
        },
      expanded: [effectiveRoot],
      scrollTop: 0,
      autoRefresh: true,
      folder: null,
    }

  const tree: TreeContext = {
    state: activeState,
    pendingRoot: sessionFolder?.phase === 'pending',
    onToggle: (parent, path) => { toggle(tab.id, parent, path, activeState.expanded, signal) },
    // Every row is under the tree's root, so its address is session-relative.
    onOpen: (path) => { tabActions.openResource(fileAddressFor(sessionId, activeState.root, path)) },
    // A folder click shows that folder's contents; the chevron keeps expansion separate.
    onFolder: (parent, path) => {
      actions.folderOpened(tab.id, path)
      if (path === null) return
      const unloaded = activeState.levels[path] === undefined
      if (parent !== path && !activeState.expanded.includes(path) && unloaded) toggle(tab.id, parent, path, activeState.expanded, signal)
      else if (unloaded) load(tab.id, path, signal)
    },
    onReload: () => { refresh(tab.id) },
    onRetryFolder: (path) => {
      refresh(tab.id)
      if (path !== activeState.root) load(tab.id, path, signal)
    },
    t,
  }
  const reload = (): void => {
    refresh(tab.id)
  }
  const folderName = folderNameOf(activeState.root)
  const headerText = `${folderName} · ${deviceLabel}`
  const hoverTitle = activeState.root !== folderName ? `${headerText} — ${activeState.root}` : headerText
  return (
    <div className={css.root} data-files-state="tree" data-files-root={activeState.root}>
      <div className={css.header}>
        <span
          className={css.headerTitle}
          title={hoverTitle}
          data-files-path
          data-files-location={effectiveLocation?.kind ?? 'host'}
        >
          {headerText}
        </span>
        <span hidden>
          <Button size="sm" className={css.tool} aria-label={t('autoRefresh')}
            aria-pressed={activeState.autoRefresh} data-files-auto-refresh
            title={t(activeState.autoRefresh ? 'autoRefresh.disable' : 'autoRefresh.enable')}
            onClick={() => { setAutoRefresh(tab.id, !activeState.autoRefresh) }}
            icon={activeState.autoRefresh ? <IconPauseOutlineRegular /> : <IconPlayOutlineRegular />} />
        </span>
        <Tooltip label={t('reload')} shortcutKeys={tab.refreshShortcut?.keys} side="bottom" delayMs={500}>
          <Button size="sm"
            className={css.tool}
            aria-label={t('reload')}
            aria-keyshortcuts={tab.refreshShortcut?.aria}
            data-files-reload
            onClick={reload} icon={<IconRefreshOutlineRegular />} />
        </Tooltip>
        {renderSlot('sidebar.right.tab.files.actions', {
          absolutePath: activeState.root,
        })}
      </div>
      <div className={css.filter}><input type="search" value={filter} placeholder={t('filter')}
        aria-label={t('filterLabel')} onChange={(event) => { setFilter(event.target.value) }} /></div>
      <div
        ref={bodyRef}
        className={css.body}
        data-files-body
        onKeyDown={onKeyDown}
        onScroll={(event) => { scrollTopRef.current = event.currentTarget.scrollTop }}
      >
        {activeState.folder !== null && query === ''
          ? <FolderView tree={tree} folder={activeState.folder} />
          : <ul className={css.level}>{query === '' ? <Level path={activeState.root} tree={tree} /> : <FilteredFiles tree={tree} query={query} onClear={() => { setFilter('') }} />}</ul>}
      </div>
    </div>
  )
}
