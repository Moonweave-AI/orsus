/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Docs main panel: the open doc, its comments column, banners, and the dialogs. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { IconDatabaseOutlineRegular, IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular, Toast, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import { CommentsPanel } from './Comments.tsx'
import type { DocsController, DocsModel, Outcome } from './controller.ts'
import { DeleteDialog, MoveDialog, ShareDialog, TemplatesDialog, TrashDialog, type DialogProps } from './Dialogs.tsx'
import { DocPage } from './DocPage.tsx'
import type { DocsT } from './locales.ts'
import { buildTree, flatten } from './tree.ts'
import type { DocEntity } from './types.ts'
import css from './Docs.module.css'

const { Button, EmptyState, ErrorState, LabCopyContext, LabToastContext, PageFrame, Skeleton, Tabs, en: labEn, zh: labZh } = lab

/** Services the registration injects. */
export interface DocsInjected {
  readonly commands: DocsController
  /** BCP 47 tag of the active language. */
  readonly lang: () => string
  readonly now: () => number
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface DocsProps extends DocsInjected {
  readonly t: DocsT
  readonly useModel: SnapshotSelectorHook<DocsModel>
  /** Aborted when the member or their permissions change; the registration remounts the page then. */
  readonly accessSignal?: AbortSignal
}

/** A message the page shows for a moment, with an optional undo. */
interface Notice {
  readonly text: string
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

/** Page for a database: the lab's view tabs and an empty state, because the Host has no database rows or views yet. */
function DatabasePage({ t, doc }: { readonly t: DocsT; readonly doc: DocEntity }): ReactNode {
  return (
    <PageFrame width="wide">
      <div className={css.dbHead}><span className={css.icon}>{doc.icon ?? <lab.I icon={IconDatabaseOutlineRegular} size={28} />}</span><h1 className={css.title}>{doc.title}</h1></div>
      <div className={css.disabled} title={t('reason.notAvailable')}>
        <Tabs items={[{ id: 'table', label: t('db.table') }, { id: 'board', label: t('db.board') }, { id: 'gallery', label: t('db.gallery') }, { id: 'calendar', label: t('db.calendar') }]} value="table" />
      </div>
      <EmptyState icon={IconDatabaseOutlineRegular} title={t('db.empty.title')} desc={t('db.empty.desc')} />
    </PageFrame>
  )
}

/** Page for a folder: its sub-pages. */
function FolderPage({ t, doc, docs, onOpen }: { readonly t: DocsT; readonly doc: DocEntity; readonly docs: readonly DocEntity[]; readonly onOpen: (id: string) => void }): ReactNode {
  const children = docs.filter(child => child.trashed !== true && child.parent === doc.id).toSorted((a, b) => a.order - b.order)
  return (
    <PageFrame width="read">
      <div className={css.dbHead}><span className={css.icon}>{doc.icon ?? <lab.I icon={IconFolderOpenOutlineRegular} size={28} />}</span><h1 className={css.title}>{doc.title}</h1></div>
      {children.length === 0
        ? <EmptyState icon={IconFolderOpenOutlineRegular} title={t('folder.empty.title')} desc={t('folder.empty.desc')} />
        : children.map(child => <button key={child.id} type="button" className={css.backlink} onClick={() => { onOpen(child.id) }}>
          <lab.I icon={child.kind === 'db' ? IconDatabaseOutlineRegular : IconListPenOutlineRegular} size={14} /><span className={css.grow}>{child.title}</span></button>)}
    </PageFrame>
  )
}

/**
 * Render the Docs panel.
 * @param props - model source, injected services, and the translator.
 * @returns the page in its loading, error, empty, or data state.
 */
export function Docs({ t, useModel, commands, lang, now }: DocsProps): ReactNode {
  const model = useModel(current => current)
  const [notice, setNotice] = useState<Notice | null>(null)
  const { ui } = model
  const live = useMemo(() => model.docs.filter(doc => doc.trashed !== true), [model.docs])
  const first = useMemo(() => flatten(buildTree(model.docs)).find(row => row.node.doc.kind !== 'folder')?.node.doc ?? flatten(buildTree(model.docs))[0]?.node.doc, [model.docs])
  const open = live.find(doc => doc.id === ui.docId)
  const node = open ?? first
  const language = lang()
  useEffect(() => {
    if (node !== undefined && ui.docId !== node.id) {
      if (ui.docId !== null) setNotice({ text: t('notice.deleted') })
      commands.select(node.id)
    }
  }, [commands, node, ui.docId, t])
  useEffect(() => { if (node !== undefined) commands.sync(node.id, node.rev) }, [commands, node])
  const report = (outcome: Outcome, done?: string): void => {
    if (!outcome.ok) setNotice({ text: t(outcome.key) })
    else if (done !== undefined) setNotice({ text: done, ...outcome.undo === undefined ? {} : { undo: outcome.undo } })
  }
  const copy = language.startsWith('zh') ? labZh : labEn
  const dialogProps: DialogProps = { t, lang: language, now: now(), commands, docs: model.docs, people: model.people, report, onClose: () => { commands.openDialog(null) } }
  const dialog = node === undefined && ui.dialog !== 'trash' && ui.dialog !== 'templates' ? null : ui.dialog
  let body: ReactNode
  if (model.status === 'loading') body = <PageSkeleton label={t('loading')} />
  else if (model.status === 'error') body = <div className={css.state}><ErrorState title={t('error.title')} desc={t('error.desc')} onRetry={() => { commands.reload() }} retryLabel={t('retry')} /></div>
  else if (node === undefined) {
    body = <div className={css.state}><EmptyState icon={IconListPenOutlineRegular} title={t('empty.title')} desc={t('empty.desc')}
      action={<Button v="primary" onClick={() => { commands.openDialog('templates') }}>{t('empty.action')}</Button>} /></div>
  } else if (node.kind === 'db') body = <DatabasePage t={t} doc={node} />
  else if (node.kind === 'folder') body = <FolderPage t={t} doc={node} docs={model.docs} onOpen={(id) => { commands.select(id) }} />
  else if (ui.body === null || ui.body.id !== node.id || ui.body.status === 'loading') body = <PageSkeleton label={t('loading')} />
  else if (ui.body.status === 'error') {
    body = <div className={css.state}><ErrorState title={t('error.page.title')} desc={t('error.page.desc')} onRetry={() => { commands.reloadBody() }} retryLabel={t('retry')} /></div>
  } else {
    body = <DocPage t={t} lang={language} now={now()} commands={commands} doc={node} docs={model.docs} comments={model.comments} people={model.people}
      body={ui.body} onOpen={(id) => { commands.select(id) }} />
  }
  const showBars = model.status === 'ready' && (!model.online || ui.save === 'conflict')
  return (
    <LabCopyContext.Provider value={copy}>
      <LabToastContext.Provider value={(toast) => { setNotice({ text: toast.title }) }}>
        <div className={css.page}>
          <div className={css.main}>
            <div className={css.scroll}>
              {showBars ? <div className={css.bars}>
                {model.online ? null : <div className={css.bar} data-tone="warning" role="status"><IconWarningTriangleOutlineRegular size={14} />{t('bar.offline')}</div>}
                {ui.save === 'conflict' ? <div className={css.bar} data-tone="warning" role="alert"><IconWarningTriangleOutlineRegular size={14} /><span className={css.grow}>{t('bar.conflict')}</span>
                  <Button v="ghost" size="xs" icon={IconRefreshOutlineRegular} onClick={() => { commands.reloadBody() }}>{t('bar.reload')}</Button></div> : null}
              </div> : null}
              {body}
            </div>
          </div>
          {ui.commentsOpen && node !== undefined && node.kind === 'page'
            ? <CommentsPanel t={t} lang={language} now={now()} commands={commands} docId={node.id} comments={model.comments} people={model.people} anchor={ui.anchor} report={report} />
            : null}
        </div>
        {dialog === 'share' && node !== undefined ? <ShareDialog {...dialogProps} doc={node} /> : null}
        {dialog === 'templates' ? <TemplatesDialog {...dialogProps} parent={node ?? null} onOpen={(id) => { commands.select(id) }} /> : null}
        {dialog === 'trash' ? <TrashDialog {...dialogProps} /> : null}
        {dialog === 'move' && node !== undefined ? <MoveDialog {...dialogProps} doc={node} /> : null}
        {dialog === 'delete' && node !== undefined ? <DeleteDialog {...dialogProps} doc={node} onDone={() => { commands.select(null) }} /> : null}
        {notice === null ? null : <Toast tone="success" text={notice.text} holdMs={6000}
          actions={notice.undo === undefined ? [] : [{ label: t('undo'), onClick: () => { const undo = notice.undo; setNotice(null); if (undo !== undefined) void undo().then(report) } }]}
          onDone={() => { setNotice(null) }} />}
      </LabToastContext.Provider>
    </LabCopyContext.Provider>
  )
}
