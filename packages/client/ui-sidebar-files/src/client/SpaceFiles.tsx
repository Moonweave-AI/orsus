/** Explorer and preview for authorized folders in the active Space. */
import { useEffect, useState, type ReactNode } from 'react'
import {
  Button, EmptyState, IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconFolderCloseRegular, IconPlusOutlineRegular, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories, PropsRuntime, SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-documentpreview/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import { SpaceFileTree, useSpaceFileTree } from './SpaceFileTree.tsx'
import type { SpaceFilesScope, SpaceFilesSource } from './space-files-source.ts'
import css from './SpaceFiles.module.css'

/** An exact directory and optional file selected within a mounted Space. */
export interface SpaceFilesSelection {
  readonly spaceId: string
  readonly actorId: string
  readonly mountId: string
  readonly directory: string
  readonly file?: string
  readonly label: string
}

type Scope = Extract<SpaceFilesScope, { kind: 'ready' }>
type BrowserCommands = {
  readonly useScope: SnapshotSelectorHook<SpaceFilesScope>
  readonly openSelection: (selection: SpaceFilesSelection) => void
}
type SelectionHook = { readonly useSelection: SnapshotSelectorHook<SpaceFilesSelection | undefined> }
type SpaceFilesActions = Pick<SpaceFilesSource, 'browse' | 'read' | 'openSpace' | 'manageMounts' | 'discuss'>
type SpaceFilesProps = BrowserCommands & SelectionHook & PropsLocale<'sidebarFiles'> & PropsRenderFactories & SpaceFilesActions

function rootSelection(scope: Scope, mount: Scope['mounts'][number]): SpaceFilesSelection {
  return { spaceId: scope.spaceId, actorId: scope.actorId, mountId: mount.id, label: mount.label, directory: '' }
}

/**
 * Render the peer Files section under Space.
 * @param props - Visible mounts and selection actions for the active Space.
 * @returns The sidebar Files section while Space access is available.
 */
export function SpaceFilesSidebar({ wide, dismissDrawer, useScope, useSelection, usePanelInfo, openFiles, openSelection, t }:
  PropsRuntime<'sidebar.navigation'> & PropsLocale<'sidebarFiles'> & BrowserCommands & SelectionHook & { readonly openFiles: () => void }) {
  const scope = useScope(value => value)
  const shown = usePanelInfo(value => value.activePanelId === 'space-files')
  const selectedMount = useSelection(value => scope.kind === 'ready' && value?.spaceId === scope.spaceId && value.actorId === scope.actorId
    ? value.mountId : undefined)
  if (scope.kind === 'unavailable') return null
  const current = scope.kind === 'ready' ? (scope.mounts.find(mount => mount.id === selectedMount) ?? scope.mounts.at(0))?.id : undefined
  return <section className={css.sidebar} aria-label={t('type.label')}>
    <Tooltip label={t('type.label')} disabled={wide}>
      <button type="button" className={css.sidebarLink} aria-label={t('type.label')}
        aria-current={shown && current === undefined ? 'page' : undefined} onClick={() => { openFiles(); dismissDrawer?.() }}>
        {wide ? t('type.label') : <IconFolderCloseRegular size={16} />}
      </button>
    </Tooltip>
    {wide && scope.kind === 'ready' && scope.mounts.length > 0 && <ul className={css.mountRows}>
      {scope.mounts.map((mount) => {
        const active = shown && current === mount.id
        return <li key={mount.id}><button type="button" className={css.sidebarMount} title={mount.label}
          aria-current={active ? 'page' : undefined} onClick={() => {
            openSelection(rootSelection(scope, mount))
            dismissDrawer?.()
          }}>
          <IconFolderCloseRegular size={15} /><span>{mount.label}</span>
          {active && <IconCheckOutlineRegular size={12} />}
        </button></li>
      })}
    </ul>}
  </section>
}

type FileRead = Awaited<ReturnType<SpaceFilesSource['read']>>
type PreviewState = { readonly kind: 'ready'; readonly signal: AbortSignal; readonly value: FileRead }
  | { readonly kind: 'failed' }

function FilePreview({ read, target, path, renderFactorySlot, t }: PropsLocale<'sidebarFiles'> & PropsRenderFactories & {
  readonly read: SpaceFilesSource['read']
  readonly target: SpaceFilesSelection
  readonly path: string
}): ReactNode {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<PreviewState>()
  const { spaceId, mountId } = target
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    void read(spaceId, mountId, path, signal).then((value) => {
      if (!signal.aborted) setResult({ kind: 'ready', signal, value })
    }, (_error: unknown) => {
      if (!signal.aborted) setResult({ kind: 'failed' })
    })
    return () => { controller.abort() }
  }, [read, spaceId, mountId, path, attempt])

  if (result === undefined) return <p className={css.note} role="status">{t('loading')}</p>
  if (result.kind === 'failed') return <div className={css.note} role="alert">
    <p>{t('space.fileFailed')}</p>
    <Button size="sm" onClick={() => { setResult(undefined); setAttempt(value => value + 1) }}>{t('space.retry')}</Button>
  </div>
  return renderFactorySlot('document.loaded', { path, file: result.value.body, signal: result.signal }, {
    fallback: <p className={css.note} role="status">{t('space.previewUnavailable')}</p>,
  })
}

type HeaderProps = PropsLocale<'sidebarFiles'> & {
  readonly scope: SpaceFilesScope
  readonly openSpace?: (() => void) | undefined
  readonly manage?: (() => void) | undefined
  readonly discuss?: (() => void) | undefined
  readonly canDiscuss: boolean
}

function FilesHeader({ scope, openSpace, manage, discuss, canDiscuss, t }: HeaderProps) {
  return <header className={css.header}>
    <nav className={css.crumbs} aria-label={t('space.breadcrumb')}>
      {openSpace === undefined ? <span>{t('space.home')}</span>
        : <button type="button" onClick={openSpace}>{t('space.home')}</button>}
      <IconChevronRightOutlineRegular size={12} />
      <span aria-current="page">{t('space.files')}</span>
    </nav>
    <div className={css.headRow}>
      <div className={css.title}>
        <h1>{t('space.title')}</h1>
        {scope.kind === 'ready' && <p>{t('space.subtitle', { name: scope.spaceName })}</p>}
      </div>
      <div className={css.actions}>
        {manage !== undefined && <Button onClick={manage}>{t('space.manageMounts')}</Button>}
        {canDiscuss && <Button variant="primary" className={css.discuss} disabled={discuss === undefined}
          icon={<IconPlusOutlineRegular size={14} />} onClick={discuss}>{t('space.discuss')}</Button>}
      </div>
    </div>
  </header>
}

function MountedFiles({ scope, target, openSelection, manageMounts, openSpace, discuss, browse, read, renderFactorySlot, t }:
  PropsLocale<'sidebarFiles'> & PropsRenderFactories & SpaceFilesActions & {
    readonly scope: Scope
    readonly target: SpaceFilesSelection | undefined
    readonly openSelection: BrowserCommands['openSelection']
  }) {
  const tree = useSpaceFileTree(target, browse)
  const selectedFile = target?.file ?? tree.firstFile
  const openFile = (path: string, label: string): void => {
    if (target === undefined) return
    openSelection({ ...target, directory: path.split('/').slice(0, -1).join('/'), file: path, label })
  }
  const manage = manageMounts === undefined ? undefined : () => { manageMounts(scope.spaceId) }
  const discussFile = target !== undefined && selectedFile !== undefined && discuss !== undefined
    ? () => {
      if (target.file === undefined) openFile(selectedFile, selectedFile.split('/').at(-1) ?? selectedFile)
      discuss(target.spaceId, target.mountId, selectedFile)
    } : undefined
  return <>
    <FilesHeader scope={scope} t={t} manage={manage} discuss={discussFile} canDiscuss={discuss !== undefined}
      openSpace={openSpace === undefined ? undefined : () => { openSpace(scope.spaceId) }} />
    {scope.mounts.length > 0 && <div className={css.mounts} role="group" aria-label={t('space.mounts')}>
      <span>{t('space.mounts')}</span>
      {scope.mounts.map(mount => <button type="button" className={css.mount} key={mount.id}
        aria-pressed={mount.id === target?.mountId} onClick={() => { openSelection(rootSelection(scope, mount)) }}>
        <code>{mount.path ?? mount.label}</code>
      </button>)}
    </div>}
    {target === undefined
      ? <EmptyState illustration="docs" title={t('space.noMounts')} />
      : <div className={css.split}>
        <SpaceFileTree tree={tree} t={t} selected={selectedFile} onOpen={openFile} />
        <section className={css.pane} aria-label={t('space.preview')}>
          {selectedFile === undefined
            ? <EmptyState compact illustration="docs" title={t('space.selectFile')} />
            : <FilePreview key={selectedFile} path={selectedFile} target={target}
              read={read} renderFactorySlot={renderFactorySlot} t={t} />}
        </section>
      </div>}
  </>
}

/**
 * Render mounted folders and preview already authorized project source.
 * @param props - Active Space scope, exact selection, file reads, localized copy and shared preview factory.
 * @returns The Space Files panel.
 */
export function SpaceFiles({ useScope, useSelection, t, ...props }: SpaceFilesProps) {
  const scope = useScope(value => value)
  const selected = useSelection(value => value)
  if (scope.kind !== 'ready') return <div className={css.screen}>
    <FilesHeader scope={scope} t={t} canDiscuss={false} />
    <p className={css.note} role="status">{t(scope.kind === 'pending' ? 'loading' : 'space.unavailable')}</p>
  </div>
  const current = selected?.spaceId === scope.spaceId && selected.actorId === scope.actorId ? selected : undefined
  const mount = scope.mounts.find(entry => entry.id === current?.mountId) ?? scope.mounts.at(0)
  const target = mount === undefined ? undefined : current?.mountId === mount.id ? current : rootSelection(scope, mount)
  return <div className={css.screen}>
    <MountedFiles key={JSON.stringify([scope.actorId, scope.spaceId, scope.accessVersion, mount?.id])}
      scope={scope} target={target} t={t} {...props} />
  </div>
}
