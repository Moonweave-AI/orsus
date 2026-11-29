import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/dsh-space/references'
import { appLocale } from './format-locale.ts'
import type { LoadContentReferences } from './SpaceReferenceBrowser.tsx'
import { CopyContentReference } from './SpaceContentReference.tsx'
/** Per-pane tabs, editors and viewers for linked-project files, independent of page creation. */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Modal, Button, CodeBlock, FileTypeIcon, IconFolderOpenOutlineRegular, MarkdownText, SegmentedControl,
  languageForPath } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRenderFactories } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-documentpreview/client'
import type { SpaceActions, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { projectPanes, projectScope, type ProjectPane, type ProjectPaneId, type ProjectTab, type ProjectViewMode } from './project.ts'
import { SpaceSourceEditor } from './SpaceSourceEditor.tsx'
import { ProjectFilePreview } from './ProjectFilePreview.tsx'
import { ProjectFileDownload } from './ProjectFileDownload.tsx'
import { ProjectFileOpen } from './ProjectFileOpen.tsx'
import { ProjectCompare } from './ProjectCompare.tsx'
import css from './SpaceProjectWorkbench.module.css'

/** Authorized screen data, source actions and shared renderers for the open files. */
export type SpaceProjectWorkbenchProps = {
  readonly onOpenReference: (url: string) => Promise<void>
  readonly loadContentReferences: LoadContentReferences
  readonly screen: SpaceScreen
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  /** Start a work session about one file; absent hides the command. */
  readonly onOpenSession?: ((mountId: string | null, relativePath: string) => void) | undefined
} & PropsRenderFactories

/**
 * Whether the folder holding an open file is still linked and visible to the current reader.
 * @param screen - current Space snapshot.
 * @param mountId - folder recorded with the tab; null names the Space's primary folder.
 * @returns false once the folder is no longer an active mount.
 */
export function isLinkedMount(screen: Pick<SpaceScreen, 'snapshot'>, mountId: string | null): boolean {
  return screen.snapshot?.mounts.some(mount => mount.status === 'active' && (mount.id === mountId
    || (mountId === null && mount.directoryWorkspaceId === screen.snapshot?.space.mountWorkspaceId))) === true
}

function previewKind(tab: ProjectTab): 'markdown' | 'html' | 'spreadsheet' | null {
  if (tab.body.kind !== 'text') return null
  const extension = tab.relativePath.split('.').at(-1)?.toLowerCase()
  if (tab.body.mediaType === 'text/markdown') return 'markdown'
  if (extension === 'html' || extension === 'htm') return 'html'
  return extension === 'csv' || extension === 'tsv' ? 'spreadsheet' : null
}

/**
 * Choose the view of a text file: previewable types open live, other text opens in the editor.
 * @param tab - open file.
 * @returns the chosen view, or the type's default.
 */
export function projectViewMode(tab: ProjectTab): ProjectViewMode {
  const previewable = previewKind(tab) !== null
  if (tab.mode === undefined) return previewable ? 'live' : 'edit'
  return tab.mode === 'live' && !previewable ? 'edit' : tab.mode
}

/**
 * Display the open files in one or two panes, each with its own tab bar.
 * @param props - authorized screen data, source actions and shared renderers.
 * @returns the full-height editor area.
 */
export function SpaceProjectWorkbench(props: SpaceProjectWorkbenchProps) {
  const { screen, actions, t } = props
  const root = useRef<HTMLElement>(null)
  const state = screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]
  const closing = state?.closeRequest == null ? undefined : state.tabs[state.closeRequest.key]
  const panes = projectPanes(state ?? { tabs: {}, selected: null })
  const current = useRef(panes)
  current.current = panes
  useEffect(() => {
    const save = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.repeat || !(event.metaKey || event.ctrlKey)
        || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return
      const target = event.target instanceof Element ? event.target : null
      if (target !== null && (target.closest('[role="dialog"]') !== null
        || (!root.current?.contains(target) && target.closest('input,textarea,[contenteditable="true"]') !== null))) return
      // The pane holding the keyboard wins over the focused-pane record.
      const paneId = target === null || !root.current?.contains(target) ? undefined : target.closest('[data-pane]')?.getAttribute('data-pane')
      const pane = current.current.find(item => item.id === paneId) ?? current.current.find(item => item.focused)
      if (pane?.selected == null) return
      event.preventDefault()
      event.stopPropagation()
      void actions.saveProjectFile(pane.selected)
    }
    window.addEventListener('keydown', save)
    return () => { window.removeEventListener('keydown', save) }
  }, [actions])
  return <section ref={root} className={css.workbench} aria-label={t('project.workbench')} aria-keyshortcuts="Control+S Meta+S">
    {state?.error == null ? null : <p className={css.error} role="alert">{state.error}</p>}
    <div className={css.panes} data-split={panes.length > 1 || undefined}>
      {panes.map(pane => <FilePane key={pane.id} {...props} pane={pane} split={panes.length > 1}
        tabs={state?.tabs ?? {}} />)}
    </div>
    {closing === undefined || state?.closeRequest == null ? null : <CloseProjectFile
      key={`${projectScope(screen.spaceId, screen.actorId)}:${state.closeRequest.key}`}
      tab={closing} actions={actions} t={t} />}
  </section>
}

function FilePane({ pane, split, tabs, ...props }: SpaceProjectWorkbenchProps & {
  readonly pane: ProjectPane
  readonly split: boolean
  readonly tabs: Readonly<Record<string, ProjectTab>>
}) {
  const { screen, actions, t } = props
  const tabPrefix = useId()
  const selected = pane.selected
  const tab = selected === null ? undefined : tabs[selected]
  const name = paneName(pane.id, t)
  const walk = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    const last = pane.keys.length - 1
    const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : event.key === 'ArrowLeft'
      ? (index === 0 ? last : index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : undefined
    const key = next === undefined ? undefined : pane.keys[next]
    if (key === undefined) return
    event.preventDefault()
    const list = event.currentTarget.closest('[role="tablist"]')
    actions.selectProjectTab(key)
    list?.querySelectorAll<HTMLElement>('[role="tab"]')[next as number]?.focus()
  }
  const focus = (): void => { if (!pane.focused) actions.focusProjectPane(pane.id) }
  return <div className={css.pane} data-pane={pane.id} data-focused={split && pane.focused || undefined}
    role={split ? 'group' : undefined} aria-label={split ? name : undefined} onPointerDownCapture={focus} onFocusCapture={focus}>
    <div className={css.tabs} role="tablist" aria-label={split ? t('files.paneTabs', { pane: name }) : t('project.tabs')}>
      {pane.keys.map((key, index) => {
        const item = tabs[key] as ProjectTab
        const folder = screen.snapshot?.mounts.find(mount => mount.id === item.mountId)?.label ?? t('project.root')
        return <div key={key} className={css.tab}>
          <button type="button" role="tab" id={`${tabPrefix}:${key}`} aria-controls={`${tabPrefix}:document`}
            aria-label={`${folder} / ${item.relativePath}${item.draft === null ? '' : ` · ${t('project.unsaved')}`}`}
            title={item.relativePath} aria-selected={selected === key} tabIndex={selected === key ? 0 : -1}
            onClick={() => { actions.selectProjectTab(key) }} onKeyDown={(event) => { walk(event, index) }}>
            <FileTypeIcon path={item.relativePath} size={15} /><span>{item.relativePath.split('/').at(-1)}</span>
            {item.draft === null ? null : <span className={css.dirty} aria-hidden="true" />}
          </button>
          <button type="button" aria-label={t('project.close', { name: item.relativePath })}
            onClick={() => { actions.closeProjectFile(key) }}>×</button>
        </div>
      })}
    </div>
    {tab === undefined || selected === null || screen.spaceId === null
      ? <div className={css.empty}><IconFolderOpenOutlineRegular size={32} />
        <p>{t(split ? 'files.paneEmpty' : 'project.openHint')}</p></div>
      : !isLinkedMount(screen, tab.mountId)
        ? <p className={css.hint} role="status" id={`${tabPrefix}:document`}>{t('files.unlinked')}</p>
        : <ProjectDocument key={`${selected}:${tab.reset}`} {...props} spaceId={screen.spaceId} tab={tab} tabKey={selected} tabs={tabs}
          labelledBy={`${tabPrefix}:${selected}`} panelId={`${tabPrefix}:document`} />}
  </div>
}

function paneName(id: ProjectPaneId, t: SpaceTranslate): string {
  return t(id === 'start' ? 'files.paneStart' : 'files.paneEnd')
}

function CloseProjectFile({ tab, actions, t }: {
  readonly tab: ProjectTab
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
}) {
  const [attempted, setAttempted] = useState(false)
  return <Modal open title={t('project.closeTitle', { name: tab.relativePath.slice(tab.relativePath.lastIndexOf('/') + 1) })}
    closeLabel={t('confirm.cancel')} onClose={actions.cancelProjectClose} className={css.closeModal ?? ''}
    description={t('project.closeDescription')} footer={<>
      <Button size="sm" variant="ghost" onClick={actions.cancelProjectClose}>{t('confirm.cancel')}</Button>
      <Button size="sm" variant="ghost" disabled={tab.saving} onClick={() => { void actions.confirmProjectClose('discard') }}>{t('project.closeDiscard')}</Button>
      <Button size="sm" variant="primary" disabled={tab.saving}
        onClick={() => { setAttempted(true); void actions.confirmProjectClose('save') }}>{t('project.closeSave')}</Button>
    </>}>
    <p className={css.closePath}>{tab.relativePath}</p>
    {tab.saving ? <p role="status">{t('editor.saving')}</p> : null}
    {tab.error === null && tab.saveFailure == null
      ? attempted && tab.draft !== null && !tab.saving ? <p role="status">{t('project.closeChanged')}</p> : null
      : <p className={css.error} role="alert">{tab.saveFailure == null ? tab.error : failureText(tab.saveFailure, tab, t)}</p>}
  </Modal>
}

function failureText(failure: NonNullable<ProjectTab['saveFailure']>, tab: ProjectTab, t: SpaceTranslate): string {
  if (failure === 'too-large' && tab.saveLimit !== undefined) {
    return t('files.save.too-large-limit', { limit: tab.saveLimit.toLocaleString(appLocale()) })
  }
  return t(`files.save.${failure}`, { message: tab.error ?? '' })
}

/** A failed save, with the two explicit ways out of a conflict. */
function SaveFailure({ failure, tab, tabKey, actions, t }: {
  readonly failure: NonNullable<ProjectTab['saveFailure']>
  readonly tab: ProjectTab
  readonly tabKey: string
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
}) {
  const [armed, setArmed] = useState<'overwrite' | 'reload' | null>(null)
  return <div className={css.failure}>
    <p role="alert">{failureText(failure, tab, t)}</p>
    {failure !== 'conflict' ? null : <div className={css.failureActions}>
      <Button size="sm" variant="outline" disabled={tab.saving} onClick={() => {
        if (armed !== 'overwrite') { setArmed('overwrite'); return }
        setArmed(null)
        void actions.overwriteProjectFile(tabKey)
      }}>{t(armed === 'overwrite' ? 'files.overwriteConfirm' : 'files.overwrite')}</Button>
      <Button size="sm" variant="ghost" disabled={tab.saving} onClick={() => {
        if (armed !== 'reload') { setArmed('reload'); return }
        setArmed(null)
        void actions.discardProjectFile(tabKey)
      }}>{t(armed === 'reload' ? 'files.reloadConfirm' : 'files.reload')}</Button>
    </div>}
  </div>
}

type ProjectDocumentProps = SpaceProjectWorkbenchProps & {
  readonly spaceId: string
  readonly tab: ProjectTab
  readonly tabKey: string
  /** Every open file, for comparing against another one. */
  readonly tabs: Readonly<Record<string, ProjectTab>>
  readonly labelledBy: string
  readonly panelId: string
}

function ProjectDocument({ tab, tabKey, tabs, labelledBy, panelId, actions, t, renderFactorySlot,
  spaceId, onOpenReference, loadContentReferences, onOpenSession }: ProjectDocumentProps) {
  const modeId = useId()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const reference = { type: 'project' as const, spaceId, mountId: tab.mountId, path: tab.relativePath, kind: 'file' as const }
  const kind = previewKind(tab)
  const mode = projectViewMode(tab)
  const name = tab.relativePath.slice(tab.relativePath.lastIndexOf('/') + 1)
  const body = tab.body
  const text = body.kind === 'text' ? tab.draft ?? body.text : ''
  return <div className={css.document} role="tabpanel" id={panelId} aria-labelledby={labelledBy}>
    <div className={css.toolbar}><span className={css.path} title={tab.relativePath}>{tab.relativePath}</span>
      {body.kind !== 'text' ? null : <SegmentedControl<ProjectViewMode> id={modeId} label={t('files.mode')} value={mode}
        className={css.modes} onChange={(next) => { actions.setProjectViewMode(tabKey, next) }}
        options={(kind === null ? ['edit', 'preview'] as const : ['edit', 'preview', 'live'] as const)
          .map(value => ({ value, label: t(`files.mode.${value}`) }))} />}
      {body.kind !== 'text' ? null : <Button size="sm" variant={tab.draft === null ? 'ghost' : 'primary'}
        disabled={tab.draft === null || tab.saving || !tab.writable} title={t('project.saveShortcut')}
        onClick={() => { void actions.saveProjectFile(tabKey) }}>
        {t(tab.saving ? 'editor.saving' : tab.draft === null ? 'files.saved' : 'files.save')}</Button>}
      {body.kind !== 'text' ? null : <Button size="sm" variant="ghost" onClick={() => { setComparing(true) }}>{t('files.compare')}</Button>}
      {onOpenSession === undefined ? null : <Button size="sm" variant="ghost"
        title={tab.draft === null ? undefined : t('files.openSessionDraft')}
        onClick={() => { onOpenSession(tab.mountId, tab.relativePath) }}>{t('files.openSession')}</Button>}
      <Button size="sm" variant="ghost" onClick={() => { actions.moveProjectTab(tabKey) }}>{t('files.movePane')}</Button>
      <CopyContentReference t={t} label={name} url={contentReferenceLink(reference)} />
      <ProjectFileOpen available={tab.desktopAvailable === true} t={t}
        open={(action, signal) => actions.openProjectPath(tabKey, action, signal)} />
      {tab.dataObject === undefined ? null : <Button size="sm" variant="ghost" disabled={tab.dataHistoryLoading === true || tab.draft !== null}
        onClick={() => { setHistoryOpen(true); void actions.checkpointProjectFile(tabKey) }}>{t('project.checkpoint')}</Button>}
    </div>
    {!comparing ? null : <ProjectCompare tab={tab} others={tabs} t={t} onClose={() => { setComparing(false) }} />}
    {tab.draft === null || onOpenSession === undefined ? null : <p className={css.note}>{t('files.openSessionDraft')}</p>}
    {tab.dataObject === undefined ? null : <details open={historyOpen} className={css.history} onToggle={(event) => {
      setHistoryOpen(event.currentTarget.open)
      if (event.currentTarget.open) void actions.loadProjectHistory(tabKey)
    }}>
      <summary>{t('project.versionHistory')}</summary>
      {tab.dataHistoryLoading ? <p role="status">{t('project.historyLoading')}</p> : null}
      {tab.dataHistoryError == null ? null : <p role="alert" className={css.error}>{tab.dataHistoryError}</p>}
      {tab.checkpoint === undefined ? null : <p>{t(tab.checkpoint.coverage === 'complete' && tab.checkpoint.recoverability === 'complete'
        ? 'project.checkpointRetained' : 'project.checkpointPartial')}</p>}
      <ul>{tab.dataHistory?.map(version => <li key={version.versionId}>
        <time dateTime={new Date(version.createdAt).toISOString()}>{new Date(version.createdAt).toLocaleString(appLocale())}</time>
        <span>{t(version.retention === 'retained' ? 'project.versionRetained' : version.retention === 'source' ? 'project.versionCurrent' : 'project.versionMetadata')}</span>
        <code>{version.versionId}</code>
      </li>)}</ul>
      {tab.dataHistoryPartial ? <p>{t('project.historyPartial')}</p> : null}
    </details>}
    {referenceError === null ? null : <p role="alert" className={css.error}>{referenceError}</p>}
    {tab.saveFailure != null ? <SaveFailure failure={tab.saveFailure} tab={tab} tabKey={tabKey} actions={actions} t={t} />
      : tab.error === null ? null : <p role="alert" className={css.error}>{tab.error}</p>}
    {body.kind === 'text' ? <div className={css.views} id={`${modeId}-${mode}-panel`} data-mode={mode}>
      <div hidden={mode === 'preview'} className={css.source}>
        <SpaceSourceEditor loadContentReferences={loadContentReferences}
          reference={tab.draft === null ? { ...reference, digest: tab.digest } : undefined}
          presentation="workbench" pageId={tabKey} revisionId={tab.digest} title={name} text={text} locked={!tab.writable}
          draft={undefined} t={t} onChange={(next) => { actions.editProjectFile(tabKey, next) }}
          onRetry={() => { void actions.saveProjectFile(tabKey) }} onDiscard={() => actions.discardProjectFile(tabKey)} />
      </div>
      {mode === 'edit' ? null : kind === 'markdown' ? <div className={css.markdown} onClickCapture={(event) => {
        // React reports a text node's parent element as the target, so the target is always an element.
        const anchor = (event.target as Element).closest('a')
        const url = anchor?.getAttribute('href') ?? ''
        if (parseContentReferenceLink(url) === null) return
        event.preventDefault(); event.stopPropagation()
        void onOpenReference(url).catch((error: unknown) => { setReferenceError(error instanceof Error ? error.message : String(error)) })
      }}><MarkdownText text={text}
          labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} /></div>
        : kind === 'spreadsheet' ? <div className={css.spreadsheet}>{renderFactorySlot('document.spreadsheet', {
          data: new TextEncoder().encode(text), format: tab.relativePath.toLowerCase().endsWith('.tsv') ? 'tsv' : 'csv',
        })}</div>
          : kind === 'html' ? <HtmlPreview path={tab.relativePath} text={text} renderFactorySlot={renderFactorySlot} t={t} />
            : <div className={css.code}><CodeBlock code={text} lang={languageForPath(name)} showHeader={false} lineNumbers
              copyLabel={t('markdown.copy')} copiedLabel={t('markdown.copied')} /></div>}
    </div> : body.kind === 'bytes' ? <ProjectFilePreview body={body} name={name} nativeOpenAvailable={tab.desktopAvailable === true}
      t={t} renderFactorySlot={renderFactorySlot} /> : <>
      <p className={css.hint}>{t(body.reason === 'too-large'
        ? tab.desktopAvailable ? 'project.filePreviewLimitNative' : 'project.filePreviewLimit'
        : tab.desktopAvailable ? 'project.fileNoPreviewNative' : 'project.fileNoPreview')}</p>
      <ProjectFileDownload name={name} open={signal => actions.downloadProjectFile(tabKey, signal)} t={t} />
    </>}
  </div>
}

/** HTML goes through the shared static viewer, which strips scripts and network resources. */
function HtmlPreview({ path, text, renderFactorySlot, t }: PropsRenderFactories & {
  readonly path: string
  readonly text: string
  readonly t: SpaceTranslate
}) {
  const file = useMemo(() => ({ kind: 'text' as const, text, mediaType: 'text/html' }), [text])
  const [lifetime] = useState(() => new AbortController())
  return <div className={css.html} role="region" aria-label={t('files.htmlPreview')}>
    {renderFactorySlot('document.loaded', { path, file, signal: lifetime.signal })}
  </div>
}
