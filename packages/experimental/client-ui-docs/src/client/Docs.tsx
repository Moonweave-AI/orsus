/** Docs main panel: start page with favourites and recent cards, open page or database, comments column, banners, and dialogs. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { FilePlus2, Plus, Star, Upload } from 'lucide-react'
import { ErrorBar,
  Button, EmptyState, IconButton, IconCloseOutlineRegular, IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular, Skeleton,
  Toast, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import { AgentChangeBar } from './AgentChanges.tsx'
import { CommentsPanel } from './Comments.tsx'
import type { DocsController, DocsModel, Outcome } from './controller.ts'
import { DbPage } from './DbPage.tsx'
import {
  DeleteDialog, ImportExportDialog, ManageTemplatesDialog, MoveDialog, SaveTemplateDialog, ShareDialog,
  TemplatesDialog, TrashDialog, type DialogProps,
} from './Dialogs.tsx'
import { DocPage } from './DocPage.tsx'
import css from './Docs.module.css'
import { HistoryDialog } from './HistoryDialog.tsx'
import type { DocsT } from './locales.ts'
import { ago, personOf } from './people.ts'
import { parseDocsHash, writeDocsHash } from './route.ts'
import { cardExcerpt } from './excerpt.ts'
import { docIcon } from './tree.ts'
import type { DocEntity } from './types.ts'
import { ViewOnlyBar } from './ViewOnlyBar.tsx'

const { ErrorState, LabCopyContext, OverlayPanel, PersonAvatar, en: labEn, zh: labZh } = kit

const RECENT_INITIAL_COUNT = 12

/** The refused-save bar, naming who wrote the revision that refused it from the page's activity. */
function ConflictBar({
  t, commands, docId, people,
}: {
  readonly t: DocsT
  readonly commands: DocsController
  readonly docId: string
  readonly people: DocsModel['people']
}): ReactNode {
  const [writer, setWriter] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void commands.activity(docId).then((items) => {
      const latest = items.find(item => item.op === 'writeDoc' && item.result === 'applied')
      if (active && latest !== undefined) setWriter(latest.actor.id)
    })
    return () => { active = false }
  }, [commands, docId])
  const person = writer === null ? undefined : personOf(people, writer)
  const conflictCopy = person === undefined
    ? t('bar.conflict')
    : person.self ? t('bar.conflictSelf') : t('bar.conflictBy', { name: person.name })
  return (
    <div className={css.bar} data-tone="warning" role="alert">
      {person === undefined
        ? <IconWarningTriangleOutlineRegular size={14} />
        : <PersonAvatar id={person.id} name={person.name} kind={person.kind} avatar={person.avatar} size={18} presence />}
      <span className={css.grow}>{conflictCopy}</span>
      <Button variant="ghost" size="xs" onClick={() => { commands.openDialog('history') }}>{t('bar.compare')}</Button>
      <Button variant="ghost" size="xs" onClick={() => { void commands.keepMine() }}>{t('bar.keepMine')}</Button>
      <Button variant="ghost" size="xs" icon={<IconRefreshOutlineRegular size={14} />} onClick={() => { commands.reloadBody() }}>
        {t('bar.reload')}
      </Button>
    </div>
  )
}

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
  /** Resolve an id that no page shows to the view of the record it names, or `undefined` when it names none. */
  readonly openRecord?: (id: string) => Promise<(() => void) | undefined>
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface DocsProps extends DocsInjected {
  readonly t: DocsT
  readonly useModel: SnapshotSelectorHook<DocsModel>
}

/** A message the page shows for a moment, with an optional undo and visual tone. */
interface Notice {
  readonly text: string
  readonly tone?: 'success' | 'danger'
  readonly undo?: () => Promise<Outcome>
  /** Page the notice offers to open. */
  readonly open?: string
}

/** One calm document card on the start page. */
function DocHomeCard({
  doc, docs, people, lang, now, t, onOpen, onToggleFav,
}: {
  readonly doc: DocEntity
  readonly docs: readonly DocEntity[]
  readonly people: DocsModel['people']
  readonly lang: string
  readonly now: number
  readonly t: DocsT
  readonly onOpen: (id: string) => void
  readonly onToggleFav: (doc: DocEntity) => void
}): ReactNode {
  const authorId = doc.owner ?? doc.by
  const author = authorId === undefined || authorId === '' ? undefined : personOf(people, authorId)
  const words = cardExcerpt(doc.excerpt ?? '', doc.title)
  const children = docs.filter(item => item.parent === doc.id && item.trashed !== true).length
  const summary = words !== ''
    ? words
    : doc.kind === 'db'
      ? t('db.rowCount', { count: doc.db?.rows.length ?? 0 })
      : children > 0 ? t('home.subpages', { count: children }) : t('home.emptyPage')
  return (
    <div className={css.homeCard} data-doc-card={doc.id}>
      <button
        type="button"
        className={css.homeCardOpen}
        aria-label={doc.title}
        onClick={() => { onOpen(doc.id) }}
      />
      <div className={css.homeCardTop}>
        <span className={css.homeCardIcon} aria-hidden="true">{docIcon(doc, 16)}</span>
        <span className={`${css.homeCardTitle} ${css.trunc}`}>{doc.title}</span>
        <button
          type="button"
          className={css.homeCardFav}
          data-fav={doc.fav === true || undefined}
          aria-label={t(doc.fav === true ? 'sidebar.unfavorite' : 'sidebar.favorite')}
          aria-pressed={doc.fav === true}
          onClick={() => { onToggleFav(doc) }}
        >
          <Star size={14} />
        </button>
      </div>
      <p className={css.homeCardSnippet}>{summary}</p>
      <div className={css.homeCardFoot}>
        {author !== undefined && (
          <PersonAvatar id={author.id} name={author.name} kind={author.kind} avatar={author.avatar} size={16} presence />
        )}
        <span className={`${css.caption} ${css.trunc}`}>
          {author !== undefined ? `${author.name} · ` : ''}{ago(lang, doc.updated, now)}
        </span>
      </div>
    </div>
  )
}

/** Documents start page: favourites, recent pages as calm cards, and clear ways to create or import a page. */
function DocsStartPage({
  t, lang, now, docs, people, commands, report,
}: {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly docs: readonly DocEntity[]
  readonly people: DocsModel['people']
  readonly commands: DocsController
  readonly report: (outcome: Outcome, done?: string) => void
}): ReactNode {
  const [showAll, setShowAll] = useState(false)
  const [creating, setCreating] = useState(false)
  const favorites = useMemo(
    () => docs.filter(doc => doc.fav === true).toSorted((a, b) => b.updated - a.updated || a.title.localeCompare(b.title)),
    [docs],
  )
  const recents = useMemo(
    () => docs.filter(doc => doc.fav !== true).toSorted((a, b) => b.updated - a.updated || a.order - b.order),
    [docs],
  )
  const visibleRecents = showAll ? recents : recents.slice(0, RECENT_INITIAL_COUNT)

  const createBlank = async (): Promise<void> => {
    if (creating) return
    setCreating(true)
    const outcome = await commands.run('createDoc', { title: t('title.untitled'), parent: null, kind: 'page' })
    setCreating(false)
    report(outcome)
    if (outcome.ok) {
      const id = (outcome.value as { readonly id?: string } | null)?.id
      if (id !== undefined && id !== '') commands.select(id)
    }
  }

  const toggleFav = (target: DocEntity): void => {
    void commands.run('toggleDocFav', { id: target.id, fav: target.fav !== true }).then((outcome) => {
      if (!outcome.ok) report(outcome)
    })
  }

  const card = (item: (typeof docs)[number]): ReactNode => (
    <DocHomeCard
      key={item.id}
      doc={item}
      docs={docs}
      people={people}
      lang={lang}
      now={now}
      t={t}
      onOpen={(id) => { commands.select(id) }}
      onToggleFav={toggleFav}
    />
  )

  return (
    <div className={css.homeWrap} data-docs-home="">
      <header className={css.homeHead}>
        <div className={css.homeHeadCopy}>
          <h1 className={css.homeHeading}>{t('home.title')}</h1>
          <p className={css.homeSub}>{t('home.subtitle')}</p>
        </div>
        <div className={css.homeActions}>
          <Button variant="secondary" size="sm" icon={<Upload size={16} />} onClick={() => { commands.openDialog('importExport') }}>
            {t('empty.import')}
          </Button>
          <Button variant="secondary" size="sm" icon={<FilePlus2 size={16} />} onClick={() => { commands.openDialog('templates', null) }}>
            {t('empty.action')}
          </Button>
          {docs.length > 0 && (
            <Button variant="primary" size="sm" icon={<Plus size={16} />} disabled={creating} onClick={() => { void createBlank() }}>
              {t('home.newBlank')}
            </Button>
          )}
        </div>
      </header>

      {docs.length === 0 ? (
        <EmptyState
          illustration="docs"
          title={t('empty.title')}
          body={t('empty.desc')}
          hint={t('empty.hint')}
          action={(
            <Button variant="primary" icon={<Plus size={16} />} disabled={creating} onClick={() => { void createBlank() }}>
              {t('home.newBlank')}
            </Button>
          )}
        />
      ) : (
        <>
          <section className={css.homeSection} aria-labelledby="docs-home-favs">
            <div className={css.homeSectionHead}>
              <h2 id="docs-home-favs" className={css.homeSectionTitle}>{t('home.favorites')}</h2>
            </div>
            {favorites.length === 0 ? (
              <div className={css.homeQuietRow}>
                <span>{t('home.noFavorites')}</span>
                {(() => {
                  const latest = recents[0]
                  return latest === undefined ? null : (
                    <Button variant="ghost" size="xs" icon={<Star size={14} />} onClick={() => { toggleFav(latest) }}>
                      {t('home.starLatest')}
                    </Button>
                  )
                })()}
              </div>
            ) : (
              <div className={css.homeGrid}>
                {favorites.map(card)}
              </div>
            )}
          </section>

          {recents.length > 0 && <section className={css.homeSection} aria-labelledby="docs-home-recent">
            <div className={css.homeSectionHead}>
              <h2 id="docs-home-recent" className={css.homeSectionTitle}>{t('home.recent')}</h2>
              {recents.length > RECENT_INITIAL_COUNT && (
                <Button variant="ghost" size="xs" onClick={() => { setShowAll(prev => !prev) }}>
                  {showAll ? t('home.showLess') : t('home.showAll', { count: recents.length })}
                </Button>
              )}
            </div>
            <div className={css.homeGrid}>
              {visibleRecents.map(card)}
            </div>
          </section>}
        </>
      )}
    </div>
  )
}

/** Loading placeholder keeping the page proportions stable. */
function PageSkeleton({ label, cards = false }: { readonly label: string; readonly cards?: boolean }): ReactNode {
  return (
    <div aria-busy="true" aria-label={label} className={css.skeleton}>
      <div className={css.column}>
        <Skeleton width="42%" height={32} />
        {cards && <div className={css.homeSkeletonGrid}>
          {[0, 1, 2].map(idx => <Skeleton key={idx} height={116} width="100%" />)}
        </div>}
        {[92, 84, 76].map(width => <Skeleton key={width} width={`${width}%`} height={14} />)}
      </div>
    </div>
  )
}

/**
 * Render the Docs panel: start page when no document is chosen, or the open editable page or database.
 * @param props - model source, injected services, and the translator.
 * @returns the start page or open document in its loading, error, or ready state.
 */
export function Docs({ t, useModel, commands, lang, now, onOpenFile, onOpenTask, openRecord }: DocsProps): ReactNode {
  const model = useModel(current => current)
  const [notice, setNotice] = useState<Notice | null>(null)
  const { ui } = model
  const live = useMemo(() => model.docs.filter(doc => doc.trashed !== true), [model.docs])
  const pendingResolved = useMemo(() => {
    if (ui.pendingDocId === null) return undefined
    const needle = ui.pendingDocId.trim().toLowerCase()
    return live.find(doc => doc.id === ui.pendingDocId || doc.title.trim().toLowerCase() === needle)
  }, [live, ui.pendingDocId])
  const open = live.find(doc => doc.id === ui.docId)
  const missingPending = ui.pendingDocId !== null && pendingResolved === undefined && model.status === 'ready'
  const node = missingPending ? undefined : (pendingResolved ?? open)
  const language = lang()

  // An address can name a record that is not a page, such as an agent's persona; that record opens in its own view.
  const unshown = model.status !== 'ready' ? null
    : missingPending ? ui.pendingDocId
      : node !== undefined && ui.body?.id === node.id && ui.body.status === 'error' ? node.id : null
  const [notARecord, setNotARecord] = useState<string | null>(null)
  const [offlineClosed, setOfflineClosed] = useState(false)
  useEffect(() => { if (model.online) setOfflineClosed(false) }, [model.online])
  const lookingUp = unshown !== null && openRecord !== undefined && notARecord !== unshown
  useEffect(() => {
    if (unshown === null || openRecord === undefined) return
    let current = true
    void openRecord(unshown).then((show) => {
      if (!current) return
      if (show === undefined) {
        setNotARecord(unshown)
        return
      }
      const parsed = parseDocsHash(window.location.hash)
      if (parsed !== null && parsed.kind !== 'root') window.history.replaceState(window.history.state, '', '#/docs')
      commands.select(null)
      show()
    }, (_lookupFailed: unknown) => {
      // The lookup only improves on the not-found and load-error views, which stay.
      if (current) setNotARecord(unshown)
    })
    return () => { current = false }
  }, [commands, openRecord, unshown])

  useEffect(() => commands.onPersonAction(() => { setNotice(shown => shown?.undo === undefined ? shown : null) }), [commands])
  useEffect(() => {
    if (pendingResolved !== undefined) {
      commands.select(pendingResolved.id)
      return
    }
    if (missingPending || model.status !== 'ready') return
    if (ui.docId !== null && open === undefined) {
      setNotice({ text: t('notice.deleted') })
      commands.select(null)
    }
  }, [commands, missingPending, model.status, open, pendingResolved, ui.docId, t])
  useEffect(() => { if (node !== undefined) commands.sync(node.id, node.rev) }, [commands, node])
  // The open page shows its own save state; a page the member has left can only say it here.
  const left = live.find(doc => doc.id !== ui.docId && ui.unsavedIds?.includes(doc.id) === true)
  const [leftId, leftTitle] = [left?.id, left?.title]
  useEffect(() => {
    if (leftId === undefined) {
      setNotice(shown => (shown?.open !== undefined ? null : shown))
      return
    }
    setNotice({ text: t('notice.leftUnsaved', { title: leftTitle === '' || leftTitle === undefined ? t('title.untitled') : leftTitle }), tone: 'danger', open: leftId })
  }, [leftId, leftTitle, t])
  useEffect(() => {
    if (!missingPending && ui.pendingDocId === null) writeDocsHash(node?.id ?? null, ui.dialog === 'trash')
  }, [missingPending, node?.id, ui.dialog, ui.pendingDocId])

  const report = (outcome: Outcome, done?: string): void => {
    if (!outcome.ok) setNotice({ text: t(outcome.key), tone: 'danger' })
    else if (done !== undefined) {
      setNotice({ text: done, tone: 'success', ...(outcome.undo === undefined ? {} : { undo: outcome.undo }) })
    }
  }
  const copy = language.startsWith('zh') ? labZh : labEn
  const dialogProps: DialogProps = {
    t, lang: language, now: now(), commands, docs: model.docs, people: model.people, report,
    onClose: () => { commands.openDialog(null) },
  }
  const startSafeDialog = ui.dialog === 'trash' || ui.dialog === 'templates'
    || ui.dialog === 'manageTemplates' || ui.dialog === 'importExport'
  const dialog = node === undefined && !startSafeDialog ? null : ui.dialog
  const templateParent = ui.templateParentId === null ? (node ?? null) : (live.find(d => d.id === ui.templateParentId) ?? null)
  const isEditablePage = node !== undefined && node.kind !== 'db'

  let body: ReactNode
  if (model.status === 'loading' || (ui.pendingDocId !== null && pendingResolved === undefined && model.status !== 'ready')) {
    body = <PageSkeleton label={t('loading')} cards={ui.docId === null && ui.pendingDocId === null} />
  } else if (model.status === 'error') {
    body = (
      <ErrorState
        illustration="offline"
        title={t('error.title')}
        desc={t('error.desc')}
        onRetry={() => { commands.reload() }}
        retryLabel={t('retry')}
      />
    )
  } else if (lookingUp) {
    body = <PageSkeleton label={t('loading')} />
  } else if (missingPending) {
    body = (
      <div data-doc-not-found={ui.pendingDocId}>
        <EmptyState
          illustration="missing"
          title={t('error.notFound.title')}
          body={t('error.notFound.desc')}
          action={<Button variant="primary" onClick={() => {
            const parsed = parseDocsHash(window.location.hash)
            if (parsed !== null && parsed.kind !== 'root') window.location.hash = '#/docs'
            commands.select(null)
          }}>{t('error.notFound.back')}</Button>}
        />
      </div>
    )
  } else if (node === undefined) {
    body = (
      <DocsStartPage
        t={t}
        lang={language}
        now={now()}
        docs={live}
        people={model.people}
        commands={commands}
        report={report}
      />
    )
  } else if (node.kind === 'db') {
    const routedRowId = ui.pendingRow?.docId === node.id ? ui.pendingRow.rowId : null
    const dbBody = ui.body?.id === node.id && ui.body.status === 'ready' ? ui.body : null
    body = (
      <DbPage
        t={t}
        lang={language}
        now={now()}
        commands={commands}
        doc={node}
        docs={model.docs}
        people={model.people}
        report={report}
        onOpenDoc={(id) => { commands.select(id) }}
        {...(routedRowId === null ? {} : { routedRowId })}
        {...(onOpenTask === undefined ? {} : { onOpenTask })}
        readOnly={!(dbBody !== null && dbBody.access === undefined)}
        {...(dbBody === null ? {} : { description: dbBody.text.trim() })}
      />
    )
  } else if (ui.body === null || ui.body.id !== node.id || ui.body.status === 'loading') {
    body = <PageSkeleton label={t('loading')} />
  } else if (ui.body.status === 'error') {
    body = (
      <ErrorState
        illustration="offline"
        title={t('error.page.title')}
        desc={t('error.page.desc')}
        onRetry={() => { commands.reloadBody() }}
        retryLabel={t('retry')}
      />
    )
  } else {
    body = (
      <DocPage
        t={t}
        lang={language}
        now={now()}
        commands={commands}
        doc={node}
        report={report}
        docs={model.docs}
        comments={model.comments}
        syncedBlocks={model.syncedBlocks}
        people={model.people}
        tasks={model.tasks}
        files={model.files}
        projects={model.projects}
        goals={model.goals}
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
  const toOpen = notice?.open
  const loaded = node !== undefined && ui.body?.id === node.id && ui.body.status === 'ready' ? ui.body : null
  const activeAgentChange = node !== undefined && loaded?.agentChange !== undefined
    && loaded.headRevisionId === loaded.agentChange.revisionId && loaded.access === undefined
    && ui.save !== 'conflict' && ui.save !== 'error'
    ? { docId: node.id, change: loaded.agentChange, text: loaded.text, headRevisionId: loaded.headRevisionId }
    : null
  // A database has no save state in the top bar, so its failed description write is offered here.
  const databaseSaveError = node?.kind === 'db' && ui.save === 'error' ? ui.saveError ?? 'save.failed' : undefined
  const showBars = model.status === 'ready'
    && ((!model.online && !offlineClosed) || ui.save === 'conflict' || databaseSaveError !== undefined || loaded?.access !== undefined
      || activeAgentChange !== null)
  return (
    <LabCopyContext.Provider value={copy}>
      <div className={css.page} data-doc-page="">
        <div className={css.main} data-page-scroll="">
          <div className={css.scroll}>
            {showBars ? <div className={css.bars}>
              {model.online || offlineClosed ? null : (
                <div className={css.bar} data-tone="warning" role="status">
                  <IconWarningTriangleOutlineRegular size={14} />
                  <span className={css.grow}>{t('bar.offline')}</span>
                  <IconButton icon={IconCloseOutlineRegular} size="xs" label={t('close')} onClick={() => { setOfflineClosed(true) }} />
                </div>
              )}
              {ui.save === 'conflict' && node !== undefined
                ? <ConflictBar key={node.id} t={t} commands={commands} docId={node.id} people={model.people} />
                : null}
              {databaseSaveError === undefined ? null : (
                <ErrorBar tone="warning">
                  <IconWarningTriangleOutlineRegular size={14} />
                  <span className={css.grow}>{t(databaseSaveError)}</span>
                  <Button variant="ghost" size="xs" onClick={() => { void commands.retrySave() }}>{t('retry')}</Button>
                </ErrorBar>
              )}
              {node !== undefined && loaded?.access !== undefined
                ? <ViewOnlyBar key={node.id} t={t} commands={commands} doc={node} people={model.people} />
                : null}
              {activeAgentChange !== null
                ? (
                  <AgentChangeBar
                    key={activeAgentChange.change.revisionId}
                    t={t}
                    lang={language}
                    now={now()}
                    docId={activeAgentChange.docId}
                    change={activeAgentChange.change}
                    text={activeAgentChange.text}
                    agent={personOf(model.people, activeAgentChange.change.by)}
                    onWrite={async (text) => {
                      const outcome = await commands.run('writeDoc', {
                        id: activeAgentChange.docId,
                        text,
                        expectedHeadId: activeAgentChange.headRevisionId,
                      })
                      report(outcome)
                      if (outcome.ok) commands.refreshBody()
                      return outcome.ok
                    }}
                  />
                )
                : null}
            </div> : null}
            {body}
          </div>
        </div>
        <OverlayPanel
          open={ui.commentsOpen && isEditablePage}
          onClose={() => { commands.toggleComments() }}
          dockKey="peek.docs"
          besideBar
          width={440}
          label={t('comments.title')}
        >
          {isEditablePage
            ? (
              <CommentsPanel
                t={t}
                now={now()}
                commands={commands}
                docId={node.id}
                comments={model.comments}
                people={model.people}
                anchor={ui.anchor}
                report={report}
              />
            )
            : null}
        </OverlayPanel>
      </div>
      {dialog === 'share' && node !== undefined
        ? (
          <ShareDialog
            {...dialogProps}
            doc={node}
            viewOnly={ui.body?.id === node.id && ui.body.status === 'ready' && ui.body.access !== undefined}
          />
        )
        : null}
      {dialog === 'templates'
        ? (
          <TemplatesDialog
            {...dialogProps}
            parent={templateParent}
            onOpen={(id) => { commands.select(id) }}
            onManage={() => { commands.openDialog('manageTemplates') }}
          />
        )
        : null}
      {dialog === 'trash' ? <TrashDialog {...dialogProps} /> : null}
      {dialog === 'move' && node !== undefined ? <MoveDialog {...dialogProps} doc={node} /> : null}
      {dialog === 'delete' && node !== undefined
        ? <DeleteDialog {...dialogProps} doc={node} onDone={() => { commands.select(null) }} />
        : null}
      {dialog === 'history' && node !== undefined ? <HistoryDialog {...dialogProps} doc={node}
        viewOnly={ui.body?.id === node.id && ui.body.status === 'ready' && ui.body.access !== undefined} /> : null}
      {dialog === 'saveTemplate' && node !== undefined
        ? <SaveTemplateDialog {...dialogProps} doc={node} bodyText={ui.body?.text ?? ''} />
        : null}
      {dialog === 'manageTemplates' ? <ManageTemplatesDialog {...dialogProps} /> : null}
      {dialog === 'importExport'
        ? (
          <ImportExportDialog
            {...dialogProps}
            doc={node ?? null}
            bodyText={ui.body?.text ?? ''}
            onOpen={(id) => { commands.select(id) }}
          />
        )
        : null}
      {notice === null ? null : (
        <Toast
          {...(notice.tone === 'danger' ? { icon: <IconWarningTriangleOutlineRegular size={14} /> } : { tone: 'success' as const })}
          text={notice.text}
          holdMs={6000}
          actions={[
            ...undo === undefined ? [] : [{ label: t('undo'), onClick: () => { setNotice(null); void undo().then(report) } }],
            ...toOpen === undefined ? [] : [{ label: t('notice.openPage'), onClick: () => { setNotice(null); commands.select(toOpen) } }],
          ]}
          onDone={() => { setNotice(null) }}
        />
      )}
    </LabCopyContext.Provider>
  )
}
