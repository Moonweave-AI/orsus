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
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import clsx from 'clsx'
import type { RemoteFailure } from '@moonweaveai/dsh-api-remotes/client'
import type {
  PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore, TranslateNS,
} from '@moonweaveai/dsh-client-ui-slots'
import {
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconFolderCloseRegular, IconRefreshOutlineRegular, Tooltip,
  IconPauseOutlineRegular, IconPlayOutlineRegular, PathLabel,
} from '@moonweaveai/dsh-client-ui-primitives'
import { fileAddressFor, relativizeToCwd } from '@moonweaveai/dsh-util-workspace-path'
import type { WorkspaceDirectoryEntry } from '@moonweaveai/dsh-api-workspace-files/types'
import { FileTile, displaySize } from './FileTile.tsx'
import { childPath } from './face.ts'
import { treeKeyAction, TYPEAHEAD_MS, type TreeRow } from './tree-keys.ts'
import type { FilesInjected } from './face.ts'
import type {} from './locales.ts'
import type { FilesTabState, createFilesStore } from './store.ts'
import css from './FilesBody.module.css'

/** The body's composed props: the tab it draws, its store, its face, and its copy. */
export type FilesBodyProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsRenderSlots<'sidebar.right.tab.files.actions'>
  & PropsStore<ReturnType<typeof createFilesStore>>
  & FilesInjected
  & PropsLocale<'sidebarFiles'>

/** Natural, case-insensitive name order, so `file2` precedes `file10`. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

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
  const style = depth === undefined ? undefined : { '--file-tree-depth': depth } as CSSProperties
  return <button type="button" className={css.row} style={style} aria-expanded={expanded} aria-current={active ? 'true' : undefined}
    data-files-row-button title={path ?? name} onClick={onOpen}>
    {directory
      ? <span className={css.chevron} role="presentation" aria-label={toggleLabel} data-files-toggle
        onClick={onToggle === undefined ? undefined : (event) => { event.stopPropagation(); onToggle() }}>
        {expanded ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
      </span>
      : <span className={css.chevronGap} />}
    {directory ? <IconFolderCloseRegular size={14} className={css.icon} /> : <FileTile name={name} />}
    <span className={css.name}>{name}</span>
    {size !== undefined && <span className={css.size}>{displaySize(size)}</span>}
  </button>
}

/**
 * Say why a directory could not be listed, in terms of the directory.
 * @param t - namespace-bound translate.
 * @param failure - the settled Remote failure.
 * @returns the line to show under the directory.
 */
export function failureLine(t: TranslateNS<'sidebarFiles'>, failure: RemoteFailure): string {
  switch (failure.code) {
    case 'workspace-file/not-found': return t('error.notFound')
    case 'workspace-file/outside-workspace': return t('error.outsideWorkspace')
    case 'workspace-file/not-directory': return t('error.notDirectory')
    // Carrier and unclassified host failures reach the reader as themselves:
    // this tree knows nothing useful to add to a transport-level message.
    default: return t('error.unavailable', { message: failure.message })
  }
}

/** What every level shares: the tab's tree and the two gestures. */
interface TreeContext {
  readonly state: FilesTabState
  readonly onToggle: (parent: string, path: string) => void
  readonly onOpen: (path: string) => void
  readonly onFolder: (parent: string, path: string | null) => void
  readonly t: TranslateNS<'sidebarFiles'>
}

/** One entry's row, and its children when it is an expanded directory. */
function Entry({ parent, entry, tree }: { parent: string; entry: WorkspaceDirectoryEntry; tree: TreeContext }): ReactNode {
  const path = childPath(parent, entry.name)
  if (entry.type === 'directory') {
    const expanded = tree.state.expanded.includes(path)
    return (
      <li className={css.item} data-files-entry="directory" data-files-path={path}>
        <FileRow name={entry.name} kind="directory" expanded={expanded} active={tree.state.folder === path}
          toggleLabel={tree.t('row.toggle', { name: entry.name })}
          onToggle={() => { tree.onToggle(parent, path) }} onOpen={() => { tree.onFolder(parent, path) }} />
        {expanded && <ul className={css.level}><Level path={path} tree={tree} /></ul>}
      </li>
    )
  }
  if (entry.type === 'file') {
    return (
      <li className={css.item} data-files-entry="file" data-files-path={path}>
        <FileRow name={entry.name} kind="file" size={entry.size} onOpen={() => { tree.onOpen(path) }} />
      </li>
    )
  }
  return (
    <li className={css.item} data-files-entry="other" data-files-path={path}>
      <span className={clsx(css.row, css.other)} aria-disabled="true" title={tree.t('entry.other')}>
        <span className={css.name}>{entry.name}</span>
      </span>
    </li>
  )
}

/** One directory's rows: its state while listing, its entries once listed. */
function Level({ path, tree }: { path: string; tree: TreeContext }): ReactNode {
  const { state, t } = tree
  const level = state.levels[path]
  if (level === undefined || level.kind === 'loading') {
    return <li className={css.note} data-files-row="loading">{t('loading')}</li>
  }
  if (level.kind === 'failed') {
    return (
      <li className={css.note} data-files-row="failed" data-files-code={level.failure.code}>
        {failureLine(t, level.failure)}
      </li>
    )
  }
  const entries = orderEntries(level.level.entries)
  return (
    <>
      {level.failure !== undefined && <li className={css.note} data-files-row="failed">{failureLine(t, level.failure)}</li>}
      {entries.length === 0 && <li className={css.note} data-files-row="empty">{t('empty')}</li>}
      {entries.map(entry => <Entry key={entry.name} parent={path} entry={entry} tree={tree} />)}
      {level.level.truncated && <li className={css.note} data-files-row="truncated">{t('truncated')}</li>}
    </>
  )
}

function FilteredFiles({ tree, query }: { tree: TreeContext; query: string }): ReactNode {
  const matches = Object.entries(tree.state.levels).flatMap(([parent, level]) => {
    if (level.kind !== 'ready') return []
    return level.level.entries.flatMap((entry) => {
      if (entry.type !== 'file') return []
      const path = childPath(parent, entry.name)
      const label = relativizeToCwd(path, tree.state.root)
      return label.toLocaleLowerCase().includes(query) ? [{ path, label, size: entry.size }] : []
    })
  }).sort((left, right) => byName.compare(left.label, right.label))
  if (matches.length === 0) return <li className={css.note}>{tree.t('noMatches')}</li>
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
        <button type="button" className={css.crumb} onClick={() => { tree.onFolder(state.root, null) }}>{t('folder.back')}</button>
        {[{ name: relativizeToCwd(state.root, state.root) || state.root.split('/').filter(Boolean).at(-1) || state.root, path: state.root }, ...trail].map((crumb, index, all) => (
          <span key={crumb.path} className={css.crumbItem}>
            {index === all.length - 1
              ? <span aria-current="page">{crumb.name}</span>
              : <button type="button" className={css.crumb} onClick={() => { tree.onFolder(state.root, crumb.path) }}>{crumb.name}</button>}
          </span>
        ))}
        {level?.kind === 'ready' && <span className={css.count}>{t('folder.items', { count: entries.length })}</span>}
      </nav>
      <ul className={css.level} data-files-folder-list>
        {level === undefined || level.kind === 'loading' ? <li className={css.note} data-files-row="loading">{t('loading')}</li> : null}
        {level?.kind === 'failed' && <li className={css.note} data-files-row="failed">{failureLine(t, level.failure)}</li>}
        {level?.kind === 'ready' && entries.length === 0 && <li className={css.note} data-files-row="empty">{t('empty')}</li>}
        {entries.map((entry) => {
          const path = childPath(folder, entry.name)
          return entry.type === 'other'
            ? <li key={entry.name} className={css.item}><span className={clsx(css.row, css.other)} aria-disabled="true" title={t('entry.other')}><span className={css.name}>{entry.name}</span></span></li>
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

/** The file tree's body: the workspace root and whatever the reader has opened under it. */
export function FilesBody({
  useTabInfo, sessionId, useSessions, useStore, actions,
  start, refresh, setAutoRefresh, toggle, load, t, renderSlot,
}: FilesBodyProps): ReactNode {
  const { tab } = useTabInfo()
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLocaleLowerCase()
  useEffect(() => tab.actions.bindCommands({ refresh: () => { refresh(tab.id) } }), [tab.actions, tab.id, refresh])
  const { signal, actions: tabActions } = tab
  const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
  const state = useStore(store => store.byTab[tab.id])
  const bodyRef = useRef<HTMLDivElement>(null)
  const typeaheadPrefix = useRef('')
  const typeaheadAt = useRef(0)
  const scrollTopRef = useRef(0)
  // Come back where the reader was: loaded levels outlive the body in the
  // store, so a remounted tree lays out at its full height before this runs
  // and the stored offset re-lands exactly. A fresh tree stores 0.
  const seeded = state !== undefined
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
  useEffect(() => {
    // A bucket gone because the record aborted must not be re-seeded by a
    // component that has not unmounted yet.
    if (state !== undefined || cwd === undefined || signal.aborted) return
    start(tab.id, cwd, signal)
  }, [state, cwd, tab.id, signal, start])

  if (cwd === undefined) {
    return (
      <div className={css.status} data-files-state="no-workspace">
        <p className={css.statusLine}>{t('noWorkspace')}</p>
      </div>
    )
  }
  if (state === undefined) return null
  const tree: TreeContext = {
    state,
    onToggle: (parent, path) => { toggle(tab.id, parent, path, state.expanded, signal) },
    // Every row is under the tree's root, so its address is session-relative.
    onOpen: (path) => { tabActions.openResource(fileAddressFor(sessionId, state.root, path)) },
    // A folder click shows that folder's contents; the chevron keeps expansion separate.
    onFolder: (parent, path) => {
      actions.folderOpened(tab.id, path)
      if (path === null) return
      const unloaded = state.levels[path] === undefined
      if (parent !== path && !state.expanded.includes(path) && unloaded) toggle(tab.id, parent, path, state.expanded, signal)
      else if (unloaded) load(tab.id, path, signal)
    },
    t,
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLElement)) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-files-row-button]')]
    const current = buttons.indexOf(event.target.closest<HTMLElement>('[data-files-row-button]') as HTMLElement)
    if (current === -1) return
    const rows: TreeRow[] = buttons.map((button) => {
      const entry = button.closest<HTMLElement>('[data-files-entry]')
      return {
        name: button.querySelector(`.${css.name}`)?.textContent ?? '',
        depth: Number(button.style.getPropertyValue('--file-tree-depth') || 0),
        directory: entry?.getAttribute('data-files-entry') === 'directory',
        expanded: button.getAttribute('aria-expanded') === 'true',
      }
    })
    const expired = Date.now() - typeaheadAt.current > TYPEAHEAD_MS
    const action = treeKeyAction(rows, current, event.key, expired ? '' : typeaheadPrefix.current)
    if (action === undefined) return
    event.preventDefault()
    const target = buttons[action.index]
    if (action.kind === 'expand' || action.kind === 'collapse') {
      target?.querySelector<HTMLElement>('[data-files-toggle]')?.click()
      return
    }
    if (action.kind === 'typeahead') {
      typeaheadPrefix.current = action.prefix
      typeaheadAt.current = Date.now()
    }
    target?.focus()
  }
  const reload = (): void => {
    refresh(tab.id)
  }
  return (
    <div className={css.root} data-files-state="tree" data-files-root={state.root}>
      <div className={css.header}>
        <PathLabel path={state.root} className={css.path} data-files-path />
        <span hidden>
          <button type="button" className={css.tool} aria-label={t('autoRefresh')}
            aria-pressed={state.autoRefresh} data-files-auto-refresh
            title={t(state.autoRefresh ? 'autoRefresh.disable' : 'autoRefresh.enable')}
            onClick={() => { setAutoRefresh(tab.id, !state.autoRefresh) }}>
            {state.autoRefresh ? <IconPauseOutlineRegular /> : <IconPlayOutlineRegular />}
          </button>
        </span>
        <Tooltip label={t('reload')} shortcutKeys={tab.refreshShortcut?.keys} side="bottom" delayMs={500}>
          <button
            type="button"
            className={css.tool}
            aria-label={t('reload')}
            aria-keyshortcuts={tab.refreshShortcut?.aria}
            data-files-reload
            onClick={reload}
          >
            <IconRefreshOutlineRegular />
          </button>
        </Tooltip>
        {renderSlot('sidebar.right.tab.files.actions', {
          absolutePath: state.root,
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
        {state.folder !== null && query === ''
          ? <FolderView tree={tree} folder={state.folder} />
          : <ul className={css.level}>{query === '' ? <Level path={state.root} tree={tree} /> : <FilteredFiles tree={tree} query={query} />}</ul>}
      </div>
    </div>
  )
}
