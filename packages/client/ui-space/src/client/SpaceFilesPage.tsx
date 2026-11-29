/** The `space-files` main panel: folder explorer, page commands and the split file editor. */
import { useRef, useState } from 'react'
import { Button, IconPlusOutlineRegular, IconPaperclipOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRenderFactories } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store-types.ts'
import { bytesToBase64, projectPanes, projectScope } from './project.ts'
import { SpaceProjectTree } from './SpaceProjectTree.tsx'
import { SpaceProjectWorkbench } from './SpaceProjectWorkbench.tsx'
import { NewProjectFile } from './NewProjectFile.tsx'
import css from './SpaceFilesPage.module.css'

/** Space values and commands used by the Files panel. */
export type SpaceFilesPageProps = Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'openContentReference' | 'loadContentReferences'>
  & PropsRenderFactories & {
    /** Open the Space's linked-folder settings. */
    readonly manageFolders: () => void
    /** Start a work session about one file of a linked folder. */
    readonly openInSession: (mountId: string | null, relativePath: string) => void
  }

/**
 * Render the Files workbench for the current Space and reader. Open files and drafts live in the
 * Space screen, so they remain when this panel is left; another reader sees only their own.
 * @param props - authorized Space observation, commands and shared renderers.
 * @returns the full-bleed Files panel.
 */
export function SpaceFilesPage(props: SpaceFilesPageProps) {
  const screen = props.useSpace(value => value)
  const { t } = props
  // A refused refresh withdraws the retained snapshot; a lost connection alone does not.
  const { snapshot } = screen
  if (snapshot === null || snapshot.space.id !== screen.spaceId || snapshot.space.archived
    || screen.accessStale === true && screen.status === 'error') {
    return <section className={css.page} aria-label={t('files.title')}>
      <p className={css.state} role="status">{t(screen.status === 'loading' ? 'files.loading' : 'files.unavailable')}</p>
      {screen.status !== 'error' ? null : <Button size="sm" onClick={() => { void props.actions.refresh() }}>{t('editor.retry')}</Button>}
    </section>
  }
  return <FilesWorkspace key={projectScope(screen.spaceId, screen.actorId)} {...props} screen={screen} snapshot={snapshot} />
}

function FilesWorkspace({ screen, actions, t, manageFolders, openInSession, openContentReference, loadContentReferences,
  renderFactorySlot, snapshot }: SpaceFilesPageProps & {
    readonly screen: SpaceScreen
    readonly snapshot: NonNullable<SpaceScreen['snapshot']>
  }) {
  const state = screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]
  const hasTabs = Object.keys(state?.tabs ?? {}).length > 0
  const [explorer, setExplorer] = useState<boolean | null>(null)
  const [creating, setCreating] = useState(false)
  const explorerShown = explorer ?? !hasTabs
  const folders = snapshot.mounts.filter(mount => mount.status === 'active')
    .map(mount => ({ id: mount.id, label: mount.label ?? t('project.root') }))
  const focused = projectPanes(state ?? { tabs: {}, selected: null }).find(pane => pane.focused)?.selected
  const current = focused == null ? undefined : state?.tabs[focused]
  const initialFolder = folders.find(folder => folder.id === current?.mountId)?.id ?? folders[0]?.id
  const picker = useRef<HTMLInputElement>(null)
  const [uploadNote, setUploadNote] = useState<{ readonly kind: 'status' | 'alert'; readonly text: string } | null>(null)
  // Files land beside the focused file, or at the root of the first linked folder.
  const upload = async (files: readonly File[]): Promise<void> => {
    if (initialFolder === undefined) return
    const directory = current?.mountId === initialFolder ? current.relativePath.split('/').slice(0, -1).join('/') : ''
    let stored = 0
    for (const file of files) {
      setUploadNote({ kind: 'status', text: t('files.uploading', { name: file.name }) })
      const path = directory === '' ? file.name : `${directory}/${file.name}`
      const outcome = await actions.uploadProjectFile(initialFolder, path, bytesToBase64(new Uint8Array(await file.arrayBuffer())))
      if (outcome.status !== 'done') {
        setUploadNote({ kind: 'alert', text: `${file.name}: ${t(`files.entry.${outcome.status}`)}` })
        return
      }
      stored += 1
    }
    setUploadNote({ kind: 'status', text: t('files.uploaded', { count: stored }) })
  }
  return <section className={css.page} aria-label={t('files.title')}>
    <header className={css.header} data-window-drag>
      <h1>{t('files.title')}</h1>
      <Button size="sm" variant="ghost" aria-pressed={explorerShown} onClick={() => { setExplorer(!explorerShown) }}>
        {t('files.explorerToggle')}</Button>
      <Button size="sm" variant="ghost" icon={<IconPlusOutlineRegular size={14} />} disabled={initialFolder === undefined}
        onClick={() => { setCreating(true) }}>{t('files.new')}</Button>
      <Button size="sm" variant="ghost" icon={<IconPaperclipOutlineRegular size={14} />} disabled={initialFolder === undefined}
        onClick={() => { picker.current?.click() }}>{t('files.upload')}</Button>
      <input ref={picker} type="file" multiple hidden aria-label={t('files.upload')} onChange={(event) => {
        const files = [...event.target.files ?? []]
        event.target.value = ''
        void upload(files)
      }} />
      <Button size="sm" variant="ghost" aria-pressed={state?.split != null} onClick={() => { actions.toggleProjectSplit() }}>
        {t('files.split')}</Button>
      <Button size="sm" variant="ghost" onClick={manageFolders}>{t('files.manageFolders')}</Button>
    </header>
    {uploadNote === null ? null : <p className={uploadNote.kind === 'alert' ? css.error : css.hint}
      role={uploadNote.kind}>{uploadNote.text}</p>}
    <div className={css.body} data-explorer={explorerShown || undefined}>
      {!explorerShown ? null : <aside className={css.explorer}>
        <SpaceProjectTree screen={screen} actions={actions} t={t} active onOpen={() => {}} onManage={manageFolders} />
      </aside>}
      <SpaceProjectWorkbench screen={screen} actions={actions} t={t} renderFactorySlot={renderFactorySlot}
        onOpenReference={openContentReference} loadContentReferences={loadContentReferences} onOpenSession={openInSession} />
    </div>
    {!creating || initialFolder === undefined ? null : <NewProjectFile folders={folders} initialFolder={initialFolder}
      actions={actions} t={t} onClose={() => { setCreating(false) }} />}
  </section>
}
