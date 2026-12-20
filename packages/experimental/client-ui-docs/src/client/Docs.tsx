/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Docs main panel: the open page or database (Everything-is-a-Page), its comments column, banners, and dialogs. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { IconListPenOutlineRegular, IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular, Toast, kit, Skeleton, Button, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import { CommentsPanel } from './Comments.tsx'
import type { DocsController, DocsModel, Outcome } from './controller.ts'
import { DbPage } from './DbPage.tsx'
import {
  DeleteDialog, HistoryDialog, ImportExportDialog, ManageTemplatesDialog, MoveDialog, SaveTemplateDialog, ShareDialog,
  TemplatesDialog, TrashDialog, type DialogProps,
} from './Dialogs.tsx'
import { DocPage } from './DocPage.tsx'
import type { DocsT } from './locales.ts'
import { buildTree, flatten } from './tree.ts'
import css from './Docs.module.css'

const { ErrorState, LabCopyContext, OverlayPanel, en: labEn, zh: labZh } = kit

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
      <Skeleton height={168} radius={0} />
      <div className={css.column}>
        <Skeleton width="46%" height={32} />
        {[96, 84, 90, 62].map(width => <Skeleton key={width} width={`${width}%`} height={14} />)}
        <Skeleton width="30%" height={22} />
        {[74, 88, 58].map(width => <Skeleton key={width} width={`${width}%`} height={14} />)}
      </div>
    </div>
  )
}

/**
 * Render the Docs panel. Every non-database document (including legacy `folder` docs) opens as a full editable page.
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
    return rows.find(row => row.node.doc.kind !== 'db' && row.node.doc.fav === true)?.node.doc
      ?? rows[0]?.node.doc
  }, [model.docs])
  const pendingResolved = useMemo(() => {
    if (ui.pendingDocId === null) return undefined
    const needle = ui.pendingDocId.trim().toLowerCase()
    return live.find(doc => doc.id === ui.pendingDocId || doc.title.trim().toLowerCase() === needle)
  }, [live, ui.pendingDocId])
  const open = live.find(doc => doc.id === ui.docId)
  const missingPending = ui.pendingDocId !== null && pendingResolved === undefined && model.status === 'ready'
  const node = missingPending ? undefined : (pendingResolved ?? open ?? first)
  const language = lang()
  useEffect(() => {
    if (pendingResolved !== undefined) {
      commands.select(pendingResolved.id)
      return
    }
    if (missingPending) return
    if (node !== undefined && ui.docId !== node.id) {
      if (ui.docId !== null) setNotice({ text: t('notice.deleted') })
      commands.select(node.id)
    }
  }, [commands, missingPending, node, pendingResolved, ui.docId, t])
  useEffect(() => { if (node !== undefined) commands.sync(node.id, node.rev) }, [commands, node])
  const report = (outcome: Outcome, done?: string): void => {
    if (!outcome.ok) setNotice({ text: t(outcome.key), tone: 'danger' })
    else if (done !== undefined) setNotice({ text: done, tone: 'success', ...outcome.undo === undefined ? {} : { undo: outcome.undo } })
  }
  const copy = language.startsWith('zh') ? labZh : labEn
  const dialogProps: DialogProps = { t, lang: language, now: now(), commands, docs: model.docs, people: model.people, report, onClose: () => { commands.openDialog(null) } }
  const dialog = node === undefined && ui.dialog !== 'trash' && ui.dialog !== 'templates' && ui.dialog !== 'manageTemplates' ? null : ui.dialog
  const templateParent = ui.templateParentId === null ? (node ?? null) : (live.find(d => d.id === ui.templateParentId) ?? null)
  const isEditablePage = node !== undefined && node.kind !== 'db'

  let body: ReactNode
  if (model.status === 'loading') body = <PageSkeleton label={t('loading')} />
  else if (model.status === 'error') body = <div className={css.state}><ErrorState title={t('error.title')} desc={t('error.desc')} onRetry={() => { commands.reload() }} retryLabel={t('retry')} /></div>
  else if (missingPending) {
    body = (
      <div className={css.state} data-doc-not-found={ui.pendingDocId}>
        <EmptyState
          icon={<IconWarningTriangleOutlineRegular size={20} />}
          title={t('error.notFound.title')}
          body={t('error.notFound.desc')}
          action={<Button variant="primary" onClick={() => { commands.select(first?.id ?? null) }}>{t('error.notFound.back')}</Button>}
        />
      </div>
    )
  } else if (node === undefined) {
    body = <div className={css.state}><EmptyState icon={<IconListPenOutlineRegular size={20} />} title={t('empty.title')} body={t('empty.desc')}
      action={<Button variant="primary" onClick={() => { commands.openDialog('templates') }}>{t('empty.action')}</Button>} /></div>
  } else if (node.kind === 'db') {
    body = <DbPage t={t} lang={language} now={now()} commands={commands} doc={node} docs={model.docs} people={model.people} report={report} onOpenDoc={(id) => { commands.select(id) }} />
  } else if (ui.body === null || ui.body.id !== node.id || ui.body.status === 'loading') body = <PageSkeleton label={t('loading')} />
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
        syncedBlocks={model.syncedBlocks}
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
                <Button variant="ghost" size="xs" icon={<IconRefreshOutlineRegular size={14} />} onClick={() => { commands.reloadBody() }}>{t('bar.reload')}</Button></div> : null}
            </div> : null}
            {body}
          </div>
        </div>
        <OverlayPanel open={ui.commentsOpen && isEditablePage} onClose={() => { commands.toggleComments() }} dockKey="peek.docs" width={360} label={t('comments.title')}>
          {isEditablePage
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
