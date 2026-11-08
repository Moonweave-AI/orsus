import { contentReferenceLink, parseContentReferenceLink } from '@moonweaveai/dsh-space/references'
import type { LoadContentReferences } from './SpaceReferenceBrowser.tsx'
import { CopyContentReference } from './SpaceContentReference.tsx'
/** Flat source tabs and viewers backed by live files, independent of page creation. */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Modal, Button, FileTypeIcon, IconFolderOpenOutlineRegular, MarkdownText } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRenderFactories } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-sidebar-documentpreview/client'
import type { SpaceActions, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { projectScope, type ProjectTab } from './project.ts'
import { SpaceSourceEditor } from './SpaceSourceEditor.tsx'
import css from './SpaceProjectWorkbench.module.css'

/**
 * Display retained file buffers selected through the workspace sidebar.
 * @param props - authorized screen data, source actions and shared renderers.
 * @returns the full-height tabbed document area.
 */
export function SpaceProjectWorkbench({ screen, actions, t, renderFactorySlot, onOpenReference, loadContentReferences }: {
  readonly onOpenReference: (url: string) => Promise<void>
  readonly loadContentReferences: LoadContentReferences
  readonly screen: SpaceScreen
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
} & PropsRenderFactories) {
  const tabPrefix = useId()
  const root = useRef<HTMLElement>(null)
  const state = screen.projectWorkspaces?.[projectScope(screen.spaceId, screen.actorId)]
  const tab = state?.selected == null ? undefined : state.tabs[state.selected]
  const closing = state?.closeRequest == null ? undefined : state.tabs[state.closeRequest.key]
  useEffect(() => {
    const save = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.repeat || !(event.metaKey || event.ctrlKey)
        || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's' || state?.selected == null) return
      if (event.target instanceof Element && (event.target.closest('[role="dialog"]') !== null
        || (!root.current?.contains(event.target) && event.target.closest('input,textarea,[contenteditable="true"]') !== null))) return
      event.preventDefault()
      event.stopPropagation()
      void actions.saveProjectFile(state.selected)
    }
    window.addEventListener('keydown', save)
    return () => { window.removeEventListener('keydown', save) }
  }, [actions, state?.selected])
  return <section ref={root} className={css.workbench} aria-label={t('project.workbench')} aria-keyshortcuts="Control+S Meta+S">
    <div className={css.documents}>
      {state?.error == null ? null : <p className={css.error} role="alert">{state.error}</p>}
      <div className={css.tabs} role="tablist" aria-label={t('project.tabs')}>{Object.entries(state?.tabs ?? {}).map(([key, item]) => <div key={key} className={css.tab}>
        <button type="button" role="tab" id={`${tabPrefix}:${key}`} aria-controls={`${tabPrefix}:document`}
          aria-label={`${screen.snapshot?.mounts.find(mount => mount.id === item.mountId)?.label ?? t('project.root')} / ${item.relativePath}`}
          title={item.relativePath} aria-selected={state?.selected === key}
          onClick={() => { void actions.openProjectFile(item.mountId, item.relativePath) }}>
          <FileTypeIcon path={item.relativePath} size={15} />{item.relativePath.split('/').at(-1)}{item.draft === null ? '' : ' •'}
        </button>
        <button type="button" aria-label={t('project.close', { name: item.relativePath })}
          onClick={() => { actions.closeProjectFile(key) }}>×</button>
      </div>)}</div>
      {tab === undefined || state?.selected == null || screen.spaceId === null ? <div className={css.empty}><IconFolderOpenOutlineRegular size={32} /><p>{t('project.openHint')}</p></div> : <ProjectDocument key={`${state.selected}:${tab.reset}`}
        spaceId={screen.spaceId} onOpenReference={onOpenReference} loadContentReferences={loadContentReferences} tab={tab} tabKey={state.selected} labelledBy={`${tabPrefix}:${state.selected}`} panelId={`${tabPrefix}:document`} actions={actions} t={t} renderFactorySlot={renderFactorySlot} />}
    </div>
    {closing === undefined || state?.closeRequest == null ? null : <CloseProjectFile
      key={`${projectScope(screen.spaceId, screen.actorId)}:${state.closeRequest.key}`}
      tab={closing} actions={actions} t={t} />}
  </section>
}

function CloseProjectFile({ tab, actions, t }: {
  readonly tab: ProjectTab
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
}) {
  const [attempted, setAttempted] = useState(false)
  return <Modal open title={t('project.closeTitle', { name: tab.relativePath.split('/').at(-1) ?? tab.relativePath })}
    closeLabel={t('confirm.cancel')} onClose={actions.cancelProjectClose} className={css.closeModal ?? ''}
    description={t('project.closeDescription')} footer={<>
      <Button size="sm" variant="ghost" onClick={actions.cancelProjectClose}>{t('confirm.cancel')}</Button>
      <Button size="sm" variant="ghost" disabled={tab.saving} onClick={() => { void actions.confirmProjectClose('discard') }}>{t('project.closeDiscard')}</Button>
      <Button size="sm" variant="primary" disabled={tab.saving}
        onClick={() => { setAttempted(true); void actions.confirmProjectClose('save') }}>{t('project.closeSave')}</Button>
    </>}>
    <p className={css.closePath}>{tab.relativePath}</p>
    {tab.saving ? <p role="status">{t('editor.saving')}</p> : null}
    {tab.error === null ? attempted && tab.draft !== null && !tab.saving ? <p role="status">{t('project.closeChanged')}</p> : null
      : <p className={css.error} role="alert">{tab.error}</p>}
  </Modal>
}

function ProjectDocument({ tab, tabKey, labelledBy, panelId, actions, t, renderFactorySlot,
  spaceId, onOpenReference, loadContentReferences }: {
    readonly spaceId: string
    readonly onOpenReference: (url: string) => Promise<void>
    readonly loadContentReferences: LoadContentReferences
    readonly tab: ProjectTab
    readonly tabKey: string
    readonly labelledBy: string
    readonly panelId: string
    readonly actions: SpaceActions
    readonly t: SpaceTranslate
  } & PropsRenderFactories) {
  const [source, setSource] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const reference = { type: 'project' as const, spaceId, mountId: tab.mountId, path: tab.relativePath, kind: 'file' as const }
  const extension = tab.relativePath.split('.').at(-1)?.toLowerCase()
  const spreadsheet = extension === 'csv' || extension === 'tsv' ? extension : null
  const hasPreview = tab.body.kind === 'text' && (tab.body.mediaType === 'text/markdown' || spreadsheet !== null)
  const name = tab.relativePath.split('/').at(-1) ?? tab.relativePath
  const body = tab.body
  return <div className={css.document} role="tabpanel" id={panelId} aria-labelledby={labelledBy}>
    <div className={css.toolbar}><span className={css.path}>{tab.relativePath}</span>
      <CopyContentReference t={t} label={name} url={contentReferenceLink(reference)} />
      {tab.dataObject === undefined ? null : <Button size="sm" variant="ghost" disabled={tab.dataHistoryLoading === true || tab.draft !== null}
        onClick={() => { setHistoryOpen(true); void actions.checkpointProjectFile(tabKey) }}>{t('project.checkpoint')}</Button>}
      {hasPreview ? <Button size="sm" variant="ghost" onClick={() => { setSource(value => !value) }}>{t(source ? 'file.preview' : 'file.source')}</Button> : null}
      {body.kind === 'text' ? <span className={css.saveHint} role={tab.saving ? 'status' : undefined}>
        {t(tab.saving ? 'editor.saving' : tab.draft !== null ? 'project.unsaved' : 'project.saveShortcut')}</span> : null}
    </div>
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
        <time dateTime={new Date(version.createdAt).toISOString()}>{new Date(version.createdAt).toLocaleString()}</time>
        <span>{t(version.retention === 'retained' ? 'project.versionRetained' : version.retention === 'source' ? 'project.versionCurrent' : 'project.versionMetadata')}</span>
        <code>{version.versionId}</code>
      </li>)}</ul>
      {tab.dataHistoryPartial ? <p>{t('project.historyPartial')}</p> : null}
    </details>}
    {referenceError === null ? null : <p role="alert" className={css.error}>{referenceError}</p>}
    {tab.error === null ? null : <p role="alert" className={css.error}>{tab.error}</p>}
    {body.kind === 'text' ? <>
      {body.mediaType === 'text/markdown' && !source ? <div className={css.markdown} onClickCapture={(event) => {
        const anchor = event.target instanceof Element ? event.target.closest('a') : null
        const url = anchor?.getAttribute('href') ?? ''
        if (parseContentReferenceLink(url) === null) return
        event.preventDefault(); event.stopPropagation()
        void onOpenReference(url).catch((error: unknown) => { setReferenceError(error instanceof Error ? error.message : String(error)) })
      }}><MarkdownText text={tab.draft ?? body.text}
          labels={{ code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }, footnotes: t('markdown.footnotes') }} /></div> : null}
      {spreadsheet !== null && !source ? <div className={css.spreadsheet}>{renderFactorySlot('document.spreadsheet', {
        data: new TextEncoder().encode(tab.draft ?? body.text), format: spreadsheet,
      })}</div> : null}
      <div hidden={hasPreview && !source} className={css.source}>
        <SpaceSourceEditor loadContentReferences={loadContentReferences} reference={tab.draft === null ? { ...reference, digest: tab.digest } : undefined} presentation="workbench" pageId={tabKey} revisionId={tab.digest} title={name} text={tab.draft ?? body.text} locked={!tab.writable}
          draft={undefined} t={t} onChange={(text) => { actions.editProjectFile(tabKey, text) }}
          onRetry={() => { void actions.saveProjectFile(tabKey) }} onDiscard={() => actions.discardProjectFile(tabKey)} />
      </div>
    </> : body.kind === 'bytes' ? <ProjectBinary tab={tab} name={name} t={t} renderFactorySlot={renderFactorySlot} /> : <p role="alert" className={css.hint}>{t('project.unavailable', { reason: body.reason })}</p>}
  </div>
}

function ProjectBinary({ tab, name, t, renderFactorySlot }: {
  readonly tab: ProjectTab
  readonly name: string
  readonly t: SpaceTranslate
} & PropsRenderFactories) {
  const [expanded, setExpanded] = useState(false)
  const body = tab.body
  const preview = body.kind === 'bytes' ? body.preview ?? body : null
  const bytes = useMemo(() => {
    const binary = preview === null ? '' : atob(preview.data)
    return Uint8Array.from(binary, character => character.charCodeAt(0))
  }, [preview])
  if (body.kind !== 'bytes' || preview === null) return null
  const src = `data:${preview.mediaType};base64,${preview.data}`, type = preview.mediaType
  const extension = name.split('.').at(-1)?.toLowerCase()
  return <div className={css.viewer}>
    <Modal open={expanded} onClose={() => { setExpanded(false) }} title={name} closeLabel={t('confirm.cancel')}><img alt={name} src={src} /></Modal>
    <div className={css.download}><a download={name} href={`data:${body.mediaType};base64,${body.data}`}><FileTypeIcon path={name} size={16} />{t('file.download')}</a></div>
    {body.previewError === undefined ? null : <p role="alert" className={css.error}>{body.previewError}</p>}
    {extension === 'xlsx' || extension === 'xls' ? <div className={css.spreadsheet}>{renderFactorySlot('document.spreadsheet', { data: bytes, format: extension })}</div>
      : type === 'application/pdf' ? <iframe title={name} src={src} className={css.pdf} />
        : type.startsWith('image/') ? <button type="button" className={css.image} aria-label={t('editor.imageExpand')} onClick={() => { setExpanded(true) }}><img alt={name} src={src} /></button>
          : type.startsWith('video/') ? <video controls preload="metadata" src={src} aria-label={name} />
            : type.startsWith('audio/') ? <div className={css.audio}><FileTypeIcon path={name} size={48} /><p>{name}</p><audio controls preload="metadata" src={src} aria-label={name} /></div>
              : <p className={css.hint}>{t('file.empty')}</p>}
  </div>
}
