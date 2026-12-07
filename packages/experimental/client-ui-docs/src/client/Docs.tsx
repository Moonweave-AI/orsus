/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Docs main panel: the open doc or database, its comments column, banners, and the dialogs. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular, Toast, lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/cantilune-client-ui-slots'
import { CommentsPanel } from './Comments.tsx'
import type { DocsController, DocsModel, Outcome } from './controller.ts'
import { DbPage } from './DbPage.tsx'
import {
  DeleteDialog, HistoryDialog, ImportExportDialog, ManageTemplatesDialog, MoveDialog, SaveTemplateDialog, ShareDialog,
  TemplatesDialog, TrashDialog, type DialogProps,
} from './Dialogs.tsx'
import { DocPage } from './DocPage.tsx'
import type { DocsT } from './locales.ts'
import { SpaceDocHeader } from './SpaceDocHeader.tsx'
import { buildTree, docIcon, flatten } from './tree.ts'
import type { DocEntity } from './types.ts'
import css from './Docs.module.css'

const { Button, EmptyState, ErrorState, LabCopyContext, OverlayPanel, Skeleton, en: labEn, zh: labZh } = lab

/** Services the registration injects. */
export interface DocsInjected {
  readonly commands: DocsController
  /** BCP 47 tag of the active language. */
  readonly lang: () => string
  readonly now: () => number
  /** Open a Space file in the Files panel. */
  readonly onOpenFile?: (id: string) => void
  /** Open a workspace task in the Projects panel. */
  readonly onOpenTask?: (id: string) => void
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface DocsProps extends DocsInjected {
  readonly t: DocsT
  readonly useModel: SnapshotSelectorHook<DocsModel>
  /** Aborted when the member or their permissions change; the registration remounts the page then. */
  readonly accessSignal?: AbortSignal
}

/** A message the page shows for a moment, with an optional undo and visual tone. */
interface Notice {
  readonly text: string
  readonly tone?: 'success' | 'danger'
  readonly undo?: () => Promise<Outcome>
}

/** Loading placeholder with the page's own proportions. */
function PageSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <div aria-busy="true" aria-label={label} className={css.skeleton}>
      <Skeleton h={168} r={0} />
      <div className={css.column}>
        <Skeleton w="46%" h={32} />
        {[96, 84, 90, 62].map(width => <Skeleton key={width} w={`${width}%`} h={14} />)}
        <Skeleton w="30%" h={22} />
        {[74, 88, 58].map(width => <Skeleton key={width} w={`${width}%`} h={14} />)}
      </div>
    </div>
  )
}

/** Page for a folder: shared header plus its sub-pages. */
function FolderPage({
  t, commands, doc, docs, onOpen,
}: {
  readonly t: DocsT
  readonly commands: DocsController
  readonly doc: DocEntity
  readonly docs: readonly DocEntity[]
  readonly onOpen: (id: string) => void
}): ReactNode {
  const children = docs.filter(child => child.trashed !== true && child.parent === doc.id).toSorted((a, b) => a.order - b.order)
  return (
    <SpaceDocHeader t={t} commands={commands} doc={doc} width="read">
      <div className={css.hrSoft} />
      {children.length === 0
        ? <EmptyState icon={IconFolderOpenOutlineRegular} title={t('folder.empty.title')} desc={t('folder.empty.desc')} />
        : children.map(child => <button key={child.id} type="button" className={css.backlink} onClick={() => { onOpen(child.id) }}>
          {docIcon(child, 14)}<span className={css.grow}>{child.title}</span></button>)}
    </SpaceDocHeader>
  )
}

/**
 * Render the Docs panel.
 * @param props - model source, injected services, and the translator.
 * @returns the page in its loading, error, empty, or data state.
 */
export function Docs({ t, useModel, commands, lang, now, onOpenFile, onOpenTask }: DocsProps): ReactNode {
  const model = useModel(current => current)
  const [notice, setNotice] = useState<Notice | null>(null)
  const { ui } = model
  const live = useMemo(() => model.docs.filter(doc => doc.trashed !== true), [model.docs])
  const first = useMemo(() => {
    const rows = flatten(buildTree(model.docs))
    return rows.find(row => row.node.doc.kind === 'page' && row.node.doc.fav === true)?.node.doc
      ?? rows.find(row => row.node.doc.kind !== 'folder')?.node.doc
      ?? rows[0]?.node.doc
  }, [model.docs])
  const pendingResolved = useMemo(() => {
    if (ui.pendingDocId === null) return undefined
    const needle = ui.pendingDocId.trim().toLowerCase()
    return live.find(doc => doc.id === ui.pendingDocId || doc.title.trim().toLowerCase() === needle)
  }, [live, ui.pendingDocId])
  const open = live.find(doc => doc.id === ui.docId)
  const node = pendingResolved ?? open ?? first
  const language = lang()
  useEffect(() => {
    if (pendingResolved !== undefined) {
      commands.select(pendingResolved.id)
      return
    }
    if (node !== undefined && ui.docId !== node.id) {
      if (ui.docId !== null) setNotice({ text: t('notice.deleted') })
      commands.select(node.id)
    }
  }, [commands, node, pendingResolved, ui.docId, t])
  useEffect(() => { if (node !== undefined) commands.sync(node.id, node.rev) }, [commands, node])
  const report = (outcome: Outcome, done?: string): void => {
    if (!outcome.ok) setNotice({ text: t(outcome.key), tone: 'danger' })
    else if (done !== undefined) setNotice({ text: done, tone: 'success', ...outcome.undo === undefined ? {} : { undo: outcome.undo } })
  }
  const copy = language.startsWith('zh') ? labZh : labEn
  const dialogProps: DialogProps = { t, lang: language, now: now(), commands, docs: model.docs, people: model.people, report, onClose: () => { commands.openDialog(null) } }
  const dialog = node === undefined && ui.dialog !== 'trash' && ui.dialog !== 'templates' && ui.dialog !== 'manageTemplates' ? null : ui.dialog
  const templateParent = ui.templateParentId === null ? (node ?? null) : (live.find(d => d.id === ui.templateParentId) ?? null)

  let body: ReactNode
  if (model.status === 'loading') body = <PageSkeleton label={t('loading')} />
  else if (model.status === 'error') body = <div className={css.state}><ErrorState title={t('error.title')} desc={t('error.desc')} onRetry={() => { commands.reload() }} retryLabel={t('retry')} /></div>
  else if (node === undefined) {
    body = <div className={css.state}><EmptyState icon={IconListPenOutlineRegular} title={t('empty.title')} desc={t('empty.desc')}
      action={<Button v="primary" onClick={() => { commands.openDialog('templates') }}>{t('empty.action')}</Button>} /></div>
  } else if (node.kind === 'db') {
    body = <DbPage t={t} lang={language} now={now()} commands={commands} doc={node} docs={model.docs} people={model.people} report={report} onOpenDoc={(id) => { commands.select(id) }} />
  } else if (node.kind === 'folder') body = <FolderPage t={t} commands={commands} doc={node} docs={model.docs} onOpen={(id) => { commands.select(id) }} />
  else if (ui.body === null || ui.body.id !== node.id || ui.body.status === 'loading') body = <PageSkeleton label={t('loading')} />
  else if (ui.body.status === 'error') {
    body = <div className={css.state}><ErrorState title={t('error.page.title')} desc={t('error.page.desc')} onRetry={() => { commands.reloadBody() }} retryLabel={t('retry')} /></div>
  } else {
    body = (
      <DocPage
        t={t}
        lang={language}
        now={now()}
        commands={commands}
        doc={node}
        docs={model.docs}
        comments={model.comments}
        people={model.people}
        tasks={model.tasks}
        files={model.files}
        body={ui.body}
        outlineOpen={ui.outlineOpen}
        sourceMode={ui.sourceMode}
        onOpen={(id) => { commands.openOrQueue(id) }}
        {...(onOpenFile === undefined ? {} : { onOpenFile })}
        {...(onOpenTask === undefined ? {} : { onOpenTask })}
      />
    )
  }
  const undo = notice?.undo
  const showBars = model.status === 'ready' && (!model.online || ui.save === 'conflict')
  return (
    <LabCopyContext.Provider value={copy}>
      <div className={css.page}>
        <div className={css.main} data-page-scroll="">
          <div className={css.scroll}>
            {showBars ? <div className={css.bars}>
              {model.online ? null : <div className={css.bar} data-tone="warning" role="status"><IconWarningTriangleOutlineRegular size={14} />{t('bar.offline')}</div>}
              {ui.save === 'conflict' ? <div className={css.bar} data-tone="warning" role="alert"><IconWarningTriangleOutlineRegular size={14} /><span className={css.grow}>{t('bar.conflict')}</span>
                <Button v="ghost" size="xs" icon={IconRefreshOutlineRegular} onClick={() => { commands.reloadBody() }}>{t('bar.reload')}</Button></div> : null}
            </div> : null}
            {body}
          </div>
        </div>
        <OverlayPanel open={ui.commentsOpen && node !== undefined && node.kind === 'page'} onClose={() => { commands.toggleComments() }} dockKey="peek.docs" width={360} label={t('comments.title')}>
          {node !== undefined && node.kind === 'page'
            ? <CommentsPanel t={t} lang={language} now={now()} commands={commands} docId={node.id} comments={model.comments} people={model.people} anchor={ui.anchor} report={report} />
            : null}
        </OverlayPanel>
      </div>
      {dialog === 'share' && node !== undefined ? <ShareDialog {...dialogProps} doc={node} /> : null}
      {dialog === 'templates' ? <TemplatesDialog {...dialogProps} parent={templateParent} onOpen={(id) => { commands.select(id) }} /> : null}
      {dialog === 'trash' ? <TrashDialog {...dialogProps} /> : null}
      {dialog === 'move' && node !== undefined ? <MoveDialog {...dialogProps} doc={node} /> : null}
      {dialog === 'delete' && node !== undefined ? <DeleteDialog {...dialogProps} doc={node} onDone={() => { commands.select(null) }} /> : null}
      {dialog === 'history' && node !== undefined ? <HistoryDialog {...dialogProps} doc={node} /> : null}
      {dialog === 'saveTemplate' && node !== undefined ? <SaveTemplateDialog {...dialogProps} doc={node} bodyText={ui.body?.text ?? ''} /> : null}
      {dialog === 'manageTemplates' ? <ManageTemplatesDialog {...dialogProps} /> : null}
      {dialog === 'importExport' && node !== undefined ? <ImportExportDialog {...dialogProps} doc={node} bodyText={ui.body?.text ?? ''} onOpen={(id) => { commands.select(id) }} /> : null}
      {notice === null ? null : <Toast
        {...(notice.tone === 'danger' ? { icon: <IconWarningTriangleOutlineRegular size={14} /> } : { tone: 'success' as const })}
        text={notice.text}
        holdMs={6000}
        actions={undo === undefined ? [] : [{ label: t('undo'), onClick: () => { setNotice(null); void undo().then(report) } }]}
        onDone={() => { setNotice(null) }} />}
    </LabCopyContext.Provider>
  )
}
