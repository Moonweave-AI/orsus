/** Directory expansion and filtering over authorized mount listings. */
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Button, IconRefreshOutlineRegular, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceProjectDirectoryValue } from '@moonweaveai/dsh-api-space-controller/types'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import { FileRow, orderEntries } from './FilesBody.tsx'
import type { SpaceFilesSelection } from './SpaceFiles.tsx'
import type { SpaceFilesSource } from './space-files-source.ts'
import css from './SpaceFiles.module.css'

type ReadDirectory = SpaceFilesSource['browse']
type Listing = SpaceProjectDirectoryValue
type Entry = Listing['entries'][number]
type Result = { readonly kind: 'ready'; readonly listing: Listing } | { readonly kind: 'failed' }
type Report = (path: string, result: Result) => void

function ancestors(path: string): readonly string[] {
  const parts = path === '' ? [] : path.split('/')
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
}

/**
 * Track loaded directory rows for a single active mount and access revision.
 * @param target - active mount and any directory to restore.
 * @param browse - the mount's authorized directory reader.
 * @returns The tree state, load reporting callback, and view actions.
 */
export function useSpaceFileTree(target: SpaceFilesSelection | undefined, browse: ReadDirectory) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(ancestors(target?.directory ?? '')))
  const [results, setResults] = useState<ReadonlyMap<string, Result>>(() => new Map())
  const [attempt, setAttempt] = useState(0)
  const [filter, setFilter] = useState('')
  const report = useCallback<Report>((path, result) => {
    setResults(current => new Map(current).set(path, result))
  }, [])
  const reload = (): void => {
    setResults(new Map())
    setAttempt(current => current + 1)
  }
  const toggle = (path: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }
  const root = results.get('')
  const firstFile = root?.kind === 'ready' ? root.listing.entries.find(entry => entry.kind === 'file')?.relativePath : undefined
  return { target, browse, expanded, results, attempt, filter, setFilter, report, reload, toggle, firstFile }
}

type Tree = ReturnType<typeof useSpaceFileTree>
type TreeProps = PropsLocale<'sidebarFiles'> & {
  readonly tree: Tree
  readonly selected: string | undefined
  readonly onOpen: (path: string, label: string) => void
}

function DirectoryRead({ browse, spaceId, mountId, path, report }: {
  readonly browse: ReadDirectory
  readonly spaceId: string
  readonly mountId: string
  readonly path: string
  readonly report: Report
}) {
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    void browse(spaceId, mountId, path, signal).then((listing) => {
      if (!signal.aborted) report(path, { kind: 'ready', listing })
    }, (_error: unknown) => {
      if (!signal.aborted) report(path, { kind: 'failed' })
    })
    return () => { controller.abort() }
  }, [browse, spaceId, mountId, path, report])
  return null
}


function TreeRow({ entry, depth, filtered, tree, onOpen, selected, t }: TreeProps & {
  readonly entry: Entry
  readonly depth: number
  readonly filtered?: boolean
}) {
  const directory = entry.kind === 'directory'
  const open = tree.expanded.has(entry.relativePath)
  const name = filtered === true ? entry.relativePath : entry.name
  const style = { '--file-tree-depth': depth } as CSSProperties
  if (entry.kind === 'other') return <li className={css.other} style={style}
    aria-disabled="true" title={t('entry.other')}>{name}</li>
  return <li>
    <FileRow name={name} kind={entry.kind} depth={depth} path={entry.relativePath}
      {...(directory ? { expanded: open } : {})} size={entry.byteSize ?? undefined}
      active={entry.relativePath === selected} onOpen={() => {
        if (directory) tree.toggle(entry.relativePath)
        else onOpen(entry.relativePath, entry.name)
      }} />
    {directory && open && filtered !== true
      && <TreeLevel path={entry.relativePath} depth={depth + 1} tree={tree} onOpen={onOpen} selected={selected} t={t} />}
  </li>
}

function TreeLevel({ path, depth, tree, onOpen, selected, t }: TreeProps & {
  readonly path: string
  readonly depth: number
}): ReactNode {
  const result = tree.results.get(path)
  const entries = result?.kind === 'ready'
    ? orderEntries(result.listing.entries.map(entry => ({ ...entry, type: entry.kind })))
    : []
  return <ul className={css.rows}>
    {result === undefined && <li className={css.note} role="status">{t('loading')}</li>}
    {result?.kind === 'failed' && <li className={css.note} role="alert">
      {t('space.directoryFailed')} <Button size="sm" onClick={tree.reload}>{t('space.retry')}</Button>
    </li>}
    {result?.kind === 'ready' && entries.length === 0 && <li className={css.note}>{t('empty')}</li>}
    {entries.map(entry => <TreeRow key={entry.relativePath} entry={entry} depth={depth}
      tree={tree} onOpen={onOpen} selected={selected} t={t} />)}
    {result?.kind === 'ready' && result.listing.truncated && <li className={css.note}>{t('truncated')}</li>}
  </ul>
}

/** Render searchable mounted files and expand child directories on demand.
 * @param props - The mounted file browser state and file activation callback.
 * @returns The directory pane for this mount.
 */
export function SpaceFileTree(props: TreeProps) {
  const { tree, t } = props
  const { target, browse, expanded, results, attempt, filter, report } = tree
  const readPaths = target === undefined ? [] : ['', ...[...expanded].filter(path => ancestors(path).every(parent => expanded.has(parent)))]
  const files = [...results.values()].flatMap(result => result.kind === 'ready'
    ? result.listing.entries.filter(entry => entry.kind === 'file') : [])
  const query = filter.trim().toLocaleLowerCase()
  const matching = files.filter(entry => entry.relativePath.toLocaleLowerCase().includes(query))
  const pending = readPaths.some(path => !results.has(path))
  const showTree = query === '' || results.get('')?.kind === 'failed'
  return <section className={`${css.pane} ${css.explorer}`} aria-label={t('space.directory')}>
    {target !== undefined && readPaths.map(path => <DirectoryRead key={JSON.stringify([attempt, path])}
      spaceId={target.spaceId} mountId={target.mountId} path={path} browse={browse} report={report} />)}
    <div className={css.paneHead}>
      <strong>{t('space.directory')}</strong>
      <span>{t('space.fileCount', { count: files.length })}</span>
      <Tooltip label={t('reload')}>
        <Button size="sm" className={css.reload} aria-label={t('reload')}
          icon={<IconRefreshOutlineRegular size={14} />} onClick={tree.reload} />
      </Tooltip>
    </div>
    <div className={css.filter}><input type="search" value={filter} placeholder={t('filter')}
      aria-label={t('filterLabel')} onChange={(event) => { tree.setFilter(event.target.value) }} /></div>
    <div className={css.tree} aria-busy={pending}>
      {showTree ? <TreeLevel path="" depth={0} {...props} /> : <ul className={css.rows}>
        {matching.length === 0 && <li className={css.note} role={pending ? 'status' : undefined}>
          {t(pending ? 'loading' : 'noMatches')}
        </li>}
        {matching.map(entry => <TreeRow key={entry.relativePath} entry={entry} depth={0} filtered {...props} />)}
      </ul>}
    </div>
  </section>
}
