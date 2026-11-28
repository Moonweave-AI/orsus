/** Dashboard list, detail, and revision-checked card editing. */
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { Button, HoldToConfirm, IconCopyOutlineRegular, IconDataOutlineRegular, IconEllipsisOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSparkleRegular, Input, Menu, Modal, PageFrame, Switch, Toast, Tooltip, writeClipboard } from '@moonweaveai/dsh-client-ui-primitives'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { longAttribute, resolveLongListThreshold } from '../client/long-list.ts'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { DashboardKey } from './locales.ts'
import {
  barWidth, failureKey, linePoints, pieShare, taskStatusLabel, withdrawsPage,
  type DashboardTranslate,
} from './model.ts'
import { summaryFacts } from './summary-facts.ts'
import type { DashboardsPort } from './port.ts'
import { DASHBOARD_TASK_STATUSES, type DashboardCard, type DashboardCardView, type DashboardEdit, type DashboardPageSummary, type DashboardView } from './types.ts'
import type { DashboardCrumb } from './breadcrumbs.ts'
import { Pulse, type PulseMetric } from './Pulse.tsx'
import css from './Dashboards.module.css'

/** Port injected by the registration owner. */
export interface DashboardsInjected {
  readonly port: DashboardsPort
  /** Open the product panel corresponding to a metric when it is registered. */
  readonly openPulsePeek?: (metric: PulseMetric) => boolean
  /** Name the open dashboard in the page's breadcrumb until the returned disposer runs. */
  readonly onShowDashboard?: (detail: DashboardCrumb) => () => void
  /** Open a logged native Session draft from a source-backed dashboard. */
  readonly openSummaryDraft?: (pageId: string, title: string, prompt: string) => boolean
  /** Recover a dashboard opened by the native Session's return affordance. */
  readonly returnDashboardId?: () => string | null
  /** Capture an admitted Trash receipt across Space permission refresh. */
  readonly onSetTrashed?: NonNullable<DashboardsPort['setTrashed']>
  /** Keep the share operation and dialog across a Space access refresh. */
  readonly onSetSharing?: NonNullable<DashboardsPort['edit']>
  readonly reopenShare?: boolean
  readonly onShareClosed?: () => void
  /** Subscribe to changes in the Space ledger while the pulse is mounted. */
  readonly subscribePulse?: (refresh: () => void) => () => void
}

/** Dashboard component's injected port and localized copy. */
export interface DashboardsProps extends DashboardsInjected {
  /** Cards above which off-screen cards skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
  readonly t: DashboardTranslate
  /** Aborted when the member or their current permissions change. */
  readonly accessSignal?: AbortSignal
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly failure: DashboardKey; readonly busy: boolean }
  | {
    readonly status: 'ready'
    readonly pages: readonly DashboardPageSummary[]
    readonly selected: DashboardView | null
    readonly busy: boolean
    readonly failure?: DashboardKey
  }

function pageBusy(load: Load): boolean {
  return load.status === 'loading' || load.busy
}

/**
 * Show the dashboards the caller can read. A failed reload keeps the previous page.
 * Authentication and authorization failures withdraw it. An unmounted or replaced request cannot land late.
 * @param props - Remote port and translator.
 * @returns localized dashboard page.
 */
export function Dashboards({
  port, t, longListThreshold, accessSignal, openPulsePeek, onShowDashboard, subscribePulse, openSummaryDraft, returnDashboardId,
  onSetTrashed, onSetSharing, reopenShare, onShareClosed,
}: DashboardsProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(() => returnDashboardId?.() ?? null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [arranging, setArranging] = useState(false)
  const [removeOpen, setRemoveOpen] = useState(false)
  const [undo, setUndo] = useState<DashboardPageSummary | null>(null)
  const [editor, setEditor] = useState<'new' | 'summary' | null>(null)
  const [writeBusy, setWriteBusy] = useState(false)
  const [writeError, setWriteError] = useState<DashboardKey>()
  const mutation = useRef<AbortController | null>(null)
  const [title, setTitle] = useState('')
  const [shareOpen, setShareOpen] = useState(reopenShare === true)
  const [copied, setCopied] = useState<'success' | 'failure' | null>(null)
  useEffect(() => () => mutation.current?.abort(), [port, accessSignal])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setLoad(current => current.status === 'loading' ? current : { ...current, busy: true })
    const fail = (failure: DashboardKey): void => {
      if (signal.aborted) return
      setLoad(current => current.status === 'ready' && !withdrawsPage(failure)
        ? { ...current, busy: false, failure }
        : { status: 'failed', busy: false, failure })
    }
    const run = async (): Promise<void> => {
      const listed = await port.list(signal)
      if (signal.aborted) return
      if (!listed.ok) { fail(failureKey(listed.error)); return }
      const pages = listed.value
      const id = selectedId !== null && pages.some(page => page.id === selectedId) ? selectedId : null
      if (id === null) {
        setLoad({ status: 'ready', pages, selected: null, busy: false })
        return
      }
      const loaded = await port.get({ pageId: id }, signal)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (signal.aborted) return
      if (!loaded.ok) { fail(failureKey(loaded.error)); return }
      setLoad({ status: 'ready', pages, selected: loaded.value, busy: false })
    }
    void run().catch(() => { fail('error.transport') })
    return () => { controller.abort() }
  }, [port, attempt, selectedId, accessSignal])
  const reload = (): void => { setAttempt(value => value + 1) }
  const busy = pageBusy(load)
  const selected = load.status === 'ready' && load.selected?.page.id === selectedId ? load.selected : null
  const reference = selected?.reference
  const shownId = selected?.page.id
  const shownTitle = selected?.page.title
  useEffect(() => {
    if (shownId === undefined || shownTitle === undefined) return
    return onShowDashboard?.({ id: shownId, label: shownTitle, close: () => { setSelectedId(null) } })
  }, [onShowDashboard, shownId, shownTitle])
  const canShare = selected?.canShare === true && port.edit !== undefined
  const closeShare = (): void => {
    if (writeBusy) return
    setShareOpen(false)
    onShareClosed?.()
  }
  const summaryCard = selected?.cards.find(card => card.kind === 'agent-summary')
  const dashboardPages = load.status === 'ready' ? load.pages : []
  const writable = selected?.canEdit === true
  const navigate = (id: string | null): void => {
    setSelectedId(id)
    setArranging(false)
    setMenuOpen(false)
    setWriteError(undefined)
  }
  const write = async <T,>(operation: (signal: AbortSignal) => Promise<RemoteResult<T>>,
    commit: (value: T) => void): Promise<void> => {
    if (mutation.current !== null || accessSignal?.aborted === true) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    mutation.current = controller
    setWriteBusy(true)
    setWriteError(undefined)
    try {
      const result = await operation(signal)
      if (signal.aborted) return
      if (result.ok) commit(result.value)
      else setWriteError(failureKey(result.error))
    } catch {
      if (!signal.aborted) setWriteError('error.transport')
    } finally {
      mutation.current = null
      setWriteBusy(false)
    }
  }
  const requestSummaryDraft = (): void => {
    /* v8 ignore next -- the draft button exists only inside a selected dashboard that has a draft command. */
    if (selected === null || openSummaryDraft === undefined) return
    void write(signal => port.get({ pageId: selected.page.id }, signal), (fresh) => {
      if (fresh.canEdit !== true || fresh.page.headRevisionId !== selected.page.headRevisionId) {
        setWriteError('error.conflict')
        return
      }
      const facts = summaryFacts(fresh.cards)
      if (facts.length === 0) {
        setWriteError('summary.noSources')
        return
      }
      if (!openSummaryDraft(fresh.page.id, fresh.page.title, t('summary.draftPrompt', { facts: JSON.stringify(facts) }))) {
        setWriteError('error.transport')
      }
    })
  }
  const closeCreate = (): void => {
    if (writeBusy) return
    setTitle('')
    setCreateOpen(false)
    setWriteError(undefined)
  }
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const next = title.trim()
    if (next === '' || busy) return
    void write(signal => port.create({ title: next }, signal), (page) => {
      setCreateOpen(false)
      setTitle('')
      navigate(page.id)
      reload()
    })
  }
  const edit = (operation: DashboardEdit): void => {
    /* v8 ignore next -- authoring controls render only for a selected dashboard whose port can edit. */
    if (selected === null || port.edit === undefined) return
    const { page } = selected
    const save = operation.kind === 'set-sharing' ? onSetSharing ?? port.edit : port.edit
    void write(signal => save({ pageId: page.id, expectedHeadId: page.headRevisionId, edit: operation }, signal), (view) => {
      setLoad(current => current.status === 'ready' ? {
        ...current, selected: view, pages: current.pages.map(item => item.id === view.page.id ? view.page : item),
      } : current)
      setEditor(null)
    })
  }
  const setTrashed = (page: DashboardPageSummary, trashed: boolean): void => {
    const trash = onSetTrashed ?? port.setTrashed
    /* v8 ignore next -- Trash and undo are offered only when a Trash command exists. */
    if (trash === undefined) return
    void write(signal => trash({ pageId: page.id, expectedHeadId: page.headRevisionId, trashed }, signal), (stored) => {
      setRemoveOpen(false)
      if (onSetTrashed === undefined) setUndo(trashed ? stored : null)
      navigate(trashed ? null : stored.id)
      reload()
    })
  }
  if (load.status === 'loading') {
    /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
    return <PageFrame title={t('panel')} className={css.page ?? ''}><div className={css.loading} role="status" aria-label={t('loading')}><span /><span /><span /></div></PageFrame>
  }
  const newButton = <Button variant="accent" icon={<IconPlusOutlineRegular size={14} />}
    onClick={() => { setCreateOpen(true); setWriteError(undefined) }} disabled={writeBusy}>{t('new')}</Button>
  return (
    <PageFrame title={selected?.page.title ?? t('panel')}
      /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
      className={css.page ?? ''}
      breadcrumb={selected === null ? null : <button className={css.back} type="button" onClick={() => { navigate(null) }} disabled={writeBusy}>{t('panel')}</button>}
      subtitle={selected === null ? t(dashboardPages.length === 1 ? 'list.count.one' : 'list.count', { count: dashboardPages.length }) : t(selected.page.shared === true ? 'share.shared' : 'share.private')}
      actions={<div className={css.headerActions}>
        <Tooltip label={t('refresh')}>
          <Button variant="ghost" size="sm" aria-label={t('refresh')} onClick={reload} disabled={busy || writeBusy}><IconRefreshOutlineRegular size={16} /></Button>
        </Tooltip>
        {selected === null ? newButton : <>
          {arranging ? <Button size="sm" onClick={() => { setArranging(false) }}>{t('arrange.done')}</Button> : null}
          {writable && port.edit !== undefined ? <Button variant="accent" icon={<IconPlusOutlineRegular size={14} />}
            onClick={() => { setWriteError(undefined); setEditor('new') }}>{t('card.add')}</Button> : null}
          {reference === undefined && !writable && !canShare ? null : <Menu
            open={menuOpen} onClose={() => { setMenuOpen(false) }} align="end" portal autoFocus
            items={[
              ...(reference === undefined && !canShare ? [] : [{ id: 'share', label: t('share') }]),
              ...(!writable || port.edit === undefined || arranging || selected.cards.length === 0 ? [] : [{ id: 'arrange', label: t('arrange') }]),
              ...(!writable || port.setTrashed === undefined ? [] : [{ id: 'remove', label: t('delete') }]),
            ]}
            onSelect={(id) => {
              setMenuOpen(false)
              if (id === 'share') { setCopied(null); setShareOpen(true) }
              else if (id === 'arrange') setArranging(true)
              else { setWriteError(undefined); setRemoveOpen(true) }
            }}
            anchor={<Button size="sm" aria-haspopup="menu" aria-expanded={menuOpen} aria-label={t('more')}
              icon={<IconEllipsisOutlineRegular size={16} />} onClick={() => { setMenuOpen(value => !value) }} />}
          />}
        </>}
      </div>}>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={busy}>{t('retry')}</Button>
        </div>
      )}
      {!createOpen && editor === null && !removeOpen && !shareOpen && writeError !== undefined ? <p className={css.notice} role="alert">{t(writeError)}</p> : null}
      {load.status !== 'ready' ? null : selected === null ? <>
        {port.pulse === undefined ? null : <Pulse port={port} t={t} accessSignal={accessSignal}
          refresh={attempt} openPeek={openPulsePeek} subscribe={subscribePulse} />}
        {dashboardPages.length === 0 ? <p className={css.empty}>{t('empty')}</p> : <ul className={css.dashboardList} aria-label={t('choose')}>
          {dashboardPages.map(page => <li key={page.id}>
            <button className={css.dashboardTile} type="button" onClick={() => { navigate(page.id) }}>
              <DashboardCover preview={page.preview} />
              <span className={css.tileTitle}><strong>{page.title}</strong>
                {page.shared === true ? <span>{t('share.shared')}</span> : null}</span>
              {page.summary === undefined ? null : <span className={css.preview}>{page.summary}</span>}
              {page.cardKinds === undefined ? null : <>
                <span className={css.kinds}>{[...new Set(page.cardKinds)].map(kind => <span key={kind}>{t(`kind.${kind}`)}</span>)}</span>
                <span className={css.kinds}>{t(page.cardKinds.length === 1 ? 'list.cards.one' : 'list.cards', { count: page.cardKinds.length })}</span>
              </>}
            </button>
          </li>)}
        </ul>}
      </> : <>
        <section className={css.summary} aria-label={t('summary.body')}>
          <p>{summaryCard?.body ?? t('summary.empty')}</p>
          {writable && port.edit !== undefined ? <Button size="sm" variant="ghost" icon={<IconSparkleRegular size={14} />}
            onClick={() => { setWriteError(undefined); setEditor('summary') }}>
            {t(summaryCard === undefined ? 'summary.write' : 'summary.edit')}
          </Button> : null}
        </section>
        {selected.cards.length === 0 ? <p className={css.empty}>{t('card.empty')}</p> : (
          <section className={css.cards} aria-label={t('cards')} data-long={longAttribute(selected.cards.length, threshold)}>
            {selected.cards.map((card, index) => <DashboardCard key={card.id} card={card} t={t} actions={
              !arranging ? undefined : <div className={css.headerActions}>
                <Button size="sm" disabled={writeBusy || index === 0} onClick={() => { edit({ kind: 'move', cardId: card.id, direction: 'earlier' }) }}>{t('card.earlier')}</Button>
                <Button size="sm" disabled={writeBusy || index === selected.cards.length - 1} onClick={() => { edit({ kind: 'move', cardId: card.id, direction: 'later' }) }}>{t('card.later')}</Button>
                <Button size="sm" disabled={writeBusy} onClick={() => { edit({ kind: 'remove', cardId: card.id }) }}>{t('card.remove')}</Button>
              </div>
            } />)}
          </section>
        )}
      </>}
      <Modal open={createOpen}
        /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
        className={css.createModal ?? ''} title={t('new')} closeLabel={t('cancel')} onClose={closeCreate} description={t('new.description')}>
        <form className={css.create} onSubmit={submit}>
          <label>{t('newTitle')}<Input value={title} data-modal-autofocus required onChange={(event) => { setTitle(event.target.value) }} /></label>
          {writeError === undefined ? null : <p className={css.notice} role="alert">{t(writeError)}</p>}
          <div className={css.formActions}>
            <Button onClick={closeCreate} disabled={writeBusy}>{t('cancel')}</Button>
            <Button type="submit" variant="primary" disabled={busy || writeBusy || title.trim() === ''}>{t('create')}</Button>
          </div>
        </form>
      </Modal>
      {editor === 'new' ? <CardEditor t={t} busy={writeBusy} error={writeError}
        close={() => { if (!writeBusy) { setWriteError(undefined); setEditor(null) } }}
        add={(card) => { edit({ kind: 'add', card }) }} /> : null}
      {editor === 'summary' && selected !== null ? <Modal open title={t(summaryCard === undefined ? 'summary.write' : 'summary.edit')} closeLabel={t('cancel')}
        onClose={() => { if (!writeBusy) { setWriteError(undefined); setEditor(null) } }}>
        <form className={css.create} onSubmit={(event) => {
          event.preventDefault()
          const body = new FormData(event.currentTarget).get('body')
          if (typeof body !== 'string' || body.trim() === '') return
          edit(summaryCard === undefined
            ? { kind: 'create-summary', id: randomUUID(), title: t('summary.body'), body: body.trim() }
            : { kind: 'rewrite', cardId: summaryCard.id, body: body.trim() })
        }}>
          <label>{t('summary.body')}<textarea data-modal-autofocus name="body" required defaultValue={summaryCard?.body} /></label>
          {openSummaryDraft === undefined ? null : <div>
            <Button size="sm" variant="ghost" disabled={writeBusy} icon={<IconSparkleRegular size={14} />}
              onClick={requestSummaryDraft}>{t('summary.draft')}</Button>
            <p>{t('summary.draftHint')}</p>
          </div>}
          {writeError === undefined ? null : <p className={css.notice} role="alert">{t(writeError)}</p>}
          <div className={css.formActions}><Button type="submit" variant="primary" disabled={writeBusy}>{t('save')}</Button></div>
        </form>
      </Modal> : null}
      <Modal open={removeOpen && selected !== null} title={t('delete')} closeLabel={t('cancel')}
        onClose={() => { if (!writeBusy) setRemoveOpen(false) }} description={t('delete.description')}
        footer={<HoldToConfirm label={t('delete')} disabled={writeBusy}
          /* v8 ignore next -- the dialog is open only while a dashboard is selected. */
          onConfirm={() => { if (selected !== null) setTrashed(selected.page, true) }} />}>
        {writeError === undefined ? null : <p className={css.notice} role="alert">{t(writeError)}</p>}
      </Modal>
      {undo === null ? null : <Toast tone="success" holdMs={8000} text={t('delete.done')}
        actions={[{ label: t('undo'), onClick: () => { setTrashed(undo, false) } }]}
        onDone={() => { setUndo(null) }} />}
      {reference === undefined && !canShare ? null : <Modal open={shareOpen} title={t('share.title')} closeLabel={t('share.close')}
        /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
        className={css.shareModal ?? ''}
        description={t(canShare ? 'share.scope' : 'share.viewScope')} onClose={closeShare}
        footer={<Button variant="primary" disabled={writeBusy} onClick={closeShare}>{t('share.done')}</Button>}>
        <div className={css.share}>
          {selected === null || !canShare ? null : <div className={css.shareOption}>
            <div>
              <span aria-hidden="true">{t('share.switch')}</span>
              <p>{t('share.help')}</p>
            </div>
            <Switch label={t('share.switch')} checked={selected.page.shared === true} disabled={writeBusy}
              onChange={(shared) => { setCopied(null); edit({ kind: 'set-sharing', shared, expectedShared: selected.page.shared === true }) }} />
          </div>}
          {writeError === undefined ? null : <p role="alert">{t(writeError)}</p>}
          {reference === undefined ? null : <div className={css.shareReference}>
            <Input aria-label={t('share.reference')} readOnly value={reference} onFocus={(event) => { event.currentTarget.select() }} />
            <Button size="sm" variant="ghost" icon={<IconCopyOutlineRegular size={14} />} onClick={() => {
              void writeClipboard(reference).then((copied) => { setCopied(copied ? 'success' : 'failure') })
            }}>{t('share.copy')}</Button>
          </div>}
          {copied === 'success' ? <p role="status">{t('share.copied')}</p> : copied === 'failure' ? <p role="alert">{t('share.copyFailed')}</p> : null}
        </div>
      </Modal>}
    </PageFrame>
  )
}

/**
 * Draw one projected card. Denied and missing targets show a label instead of a title.
 * @param props - card view and translator.
 * @returns one card.
 */
export function DashboardCard({ card, t, actions }: {
  readonly card: DashboardCardView
  readonly t: DashboardTranslate
  readonly actions?: ReactNode
}): ReactNode {
  const headingId = `dashboard-card-${card.id}`
  return (
    <section className={css.card} data-kind={card.kind} aria-labelledby={headingId}>
      <h2 id={headingId}>{card.title}</h2>
      {card.kind === 'metric' ? null : <p className={css.cardKind}>{t(`kind.${card.kind}`)}</p>}
      {cardBody(card, t)}
      {actions}
    </section>
  )
}

const CARD_KINDS = ['metric', 'line', 'bar', 'pie', 'task-list', 'burndown', 'workload'] as const

function CardEditor({ t, add, close, busy, error }: {
  readonly t: DashboardTranslate
  readonly add: (card: Extract<DashboardCard, { readonly kind: typeof CARD_KINDS[number] }>) => void
  readonly close: () => void
  readonly busy: boolean
  readonly error: DashboardKey | undefined
}): ReactNode {
  const [kind, setKind] = useState<typeof CARD_KINDS[number]>('metric')
  const [name, setName] = useState('')
  return <Modal open title={t('card.add')} closeLabel={t('cancel')} onClose={close}>
    <form className={css.create} onSubmit={(event) => {
      event.preventDefault()
      const title = name.trim()
      if (title === '' || busy) return
      const id = randomUUID()
      if (kind === 'metric') {
        const status = DASHBOARD_TASK_STATUSES.find(status => status === new FormData(event.currentTarget).get('status'))
        add({ kind, id, title, source: { kind: 'tasks', ...(status === undefined ? {} : { status }) } })
      }
      else if (kind === 'line' || kind === 'bar' || kind === 'pie') {
        const value = new FormData(event.currentTarget).get('source')
        if (kind === 'line' && value === 'goal-history') add({ kind, id, title, source: value })
        else add({ kind, id, title, source: value === 'objectives' ? 'objectives' : 'task-status' })
      } else add({ kind, id, title })
    }}>
      <label>{t('card.title')}<Input value={name} data-modal-autofocus required onChange={(event) => { setName(event.target.value) }} /></label>
      <fieldset className={css.kindOptions}><legend>{t('card.kind')}</legend>
        {CARD_KINDS.map(value => <label key={value}><input type="radio" name="kind" value={value} checked={kind === value}
          onChange={() => { setKind(value) }} />{t(`kind.${value}`)}</label>)}
      </fieldset>
      {kind !== 'metric' ? null : <label>{t('card.source')}
        <select name="status"><option value="">{t('card.source.tasks')}</option>
          {DASHBOARD_TASK_STATUSES.map(status => <option key={status} value={status}>{taskStatusLabel(status, t)}</option>)}
        </select>
      </label>}
      {kind === 'line' || kind === 'bar' || kind === 'pie' ? <label>{t('card.source')}
        <select name="source">
          {kind === 'line' ? <option value="goal-history">{t('card.source.goalHistory')}</option> : null}
          <option value="task-status">{t('card.source.tasks')}</option>
          <option value="objectives">{t('card.source.objectives')}</option>
        </select>
      </label> : null}
      {error === undefined ? null : <p className={css.notice} role="alert">{t(error)}</p>}
      <div className={css.formActions}><Button onClick={close} disabled={busy}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={busy || name.trim() === ''}>{t('card.add')}</Button></div>
    </form>
  </Modal>
}

function DashboardCover({ preview }: { readonly preview: DashboardPageSummary['preview'] }): ReactNode {
  if (preview === undefined) return <span className={css.cover}><IconDataOutlineRegular size={24} /></span>
  const series = preview.values.map((value, index) => ({ label: String(index), value }))
  if (preview.kind === 'pie') return <span className={css.cover} aria-hidden="true">
    <span className={css.coverDonut} style={pieStyle(series)} />
  </span>
  const points = linePoints(series)
  const max = Math.max(0, ...preview.values)
  return <span className={css.cover} aria-hidden="true">
    {preview.kind === 'bar' ? <span className={css.coverBars}>
      {series.map(point => <span key={point.label} style={{ height: barWidth(point.value, max) }} />)}
    </span> : <svg className={css.coverLine} viewBox="0 0 100 40" preserveAspectRatio="none">
      {series.length === 1 ? <circle cx="50" cy={points.split(',')[1]} r="1" fill="currentColor" />
        : <polyline points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />}
    </svg>}
  </span>
}

function cardBody(card: DashboardCardView, t: DashboardTranslate): ReactNode {
  switch (card.kind) {
    case 'metric': return metric(card, t)
    case 'line': return line(card, t)
    case 'bar': return bar(card, t)
    case 'pie': return pie(card, t)
    case 'task-list': return taskList(card, t)
    case 'burndown': return numbers(card, t)
    case 'workload': return workload(card, t)
    case 'agent-summary': return summary(card, t)
    case 'embedded-page': return embedded(card, t)
    default: return assertNever(card)
  }
}

type ChartCard = Extract<DashboardCardView, { kind: 'line' | 'bar' | 'pie' }>

function metric(card: Extract<DashboardCardView, { kind: 'metric' }>, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  if (card.status === 'missing' || card.value === null) return <p>{t('metricMissing')}</p>
  const activity = card.recentCreations
  if (activity === undefined || activity.length === 0) return <>
    <p className={css.metricValue}>{card.value}</p>
    <p className={css.metricCaption}>{t('metric.historyUnavailable')}</p>
  </>
  const count = activity.reduce((sum, point) => sum + point.value, 0)
  const caption = t('metric.creations', { count })
  const points = linePoints(activity)
  return <>
    <p className={css.metricValue}>{card.value}</p>
    <figure className={css.metricActivity}>
      <figcaption className={css.metricCaption}>{caption}</figcaption>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
        <polygon points={`0,40 ${points} 100,40`} fill="var(--dsx-success-soft)" />
        <polyline points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
      </svg>
    </figure>
  </>
}

function chartLabel(card: ChartCard, label: string, t: DashboardTranslate): string {
  return card.source === 'task-status' ? taskStatusLabel(label, t) : label
}

function line(card: ChartCard, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  if (card.source === 'goal-history') return <HistoryLine card={card} t={t} />
  const points = linePoints(card.points)
  return (
    <>
      {points === '' ? null : (
        <figure className={css.figure}>
          <svg className={css.line} viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={t('chart.line', { title: card.title })}>
            {[4, 12, 20, 28, 36].map(y => <line key={y} x1="0" x2="100" y1={y} y2={y}
              stroke="var(--dsx-chart-grid)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />)}
            {card.points.length === 1 ? <circle cx="50" cy={points.split(',')[1]} r="1" fill="currentColor" /> : <>
              <polygon points={`0,40 ${points} 100,40`} fill="var(--dsx-accent-soft)" />
              <polyline points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
            </>}
          </svg>
          <figcaption className={css.chartLabels}>
            {card.points.map(point => <span key={point.label}>{chartLabel(card, point.label, t)}<b>{point.value}</b></span>)}
          </figcaption>
        </figure>
      )}
      {card.truncated ? <p>{t('truncated')}</p> : null}
    </>
  )
}

function HistoryLine({ card, t }: { readonly card: ChartCard; readonly t: DashboardTranslate }): ReactNode {
  const observed = card.points.flatMap(point => point.at === undefined ? [] : [{ ...point, at: point.at }])
  const first = observed[0]
  const last = observed[observed.length - 1]
  if (first === undefined || last === undefined) return <p>{t('chart.historyEmpty')}</p>
  const elapsed = last.at - first.at
  const coordinates = observed.map(point => ({
    x: elapsed === 0 ? 50 : (point.at - first.at) / elapsed * 100,
    y: 36 - point.value * 0.32,
  }))
  const coordinatesText = coordinates.map(({ x, y }) => `${x},${y}`).join(' ')
  const date = new Intl.DateTimeFormat(t('time.locale'), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return <figure className={css.figure} data-source="goal-history">
    <svg className={css.line} viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={t('chart.line', { title: card.title })}>
      {[4, 12, 20, 28, 36].map(y => <line key={y} x1="0" x2="100" y1={y} y2={y}
        stroke="var(--dsx-chart-grid)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />)}
      {elapsed === 0 ? <circle cx={coordinates[0]?.x} cy={coordinates[0]?.y} r="1" fill="currentColor" /> : <>
        <polygon points={`0,36 ${coordinatesText} 100,36`} fill="var(--dsx-success-soft)" />
        <polyline points={coordinatesText} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
      </>}
    </svg>
    <figcaption className={css.historyCaption}>
      <span>{date.formatRange(first.at, last.at)}</span>
      <span>{t(observed.length === 1 ? 'chart.latestHistory.one' : 'chart.latestHistory',
        { count: observed.length, percent: Math.round(last.value) })}</span>
    </figcaption>
    {card.truncated ? <p>{t('truncated')}</p> : null}
  </figure>
}

function bar(card: ChartCard, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  const max = Math.max(0, ...card.points.map(point => point.value))
  return (
    <ul className={css.columns}>
      {card.points.map(point => (
        <li key={point.label} className={css.barRow}>
          <span>{point.value}</span>
          <span className={css.track}><span className={css.bar} style={{ height: barWidth(point.value, max) }} /></span>
          <span>{chartLabel(card, point.label, t)}</span>
        </li>
      ))}
      {card.truncated ? <li>{t('truncated')}</li> : null}
    </ul>
  )
}

const PIE_COLORS = ['accent-fill', 'info-dot', 'success-dot', 'warn-dot', 'danger-dot'] as const

function pieStyle(points: ChartCard['points']): CSSProperties {
  const total = points.reduce((sum, point) => sum + point.value, 0)
  let previous = 0
  const segments = total <= 0 ? [] : points.map(({ value }, index) => {
    const start = previous
    previous += value / total * 100
    return `var(--dsx-${PIE_COLORS[index % PIE_COLORS.length]}) ${start}% ${previous}%`
  })
  return { '--card-distribution': segments.length === 0 ? 'var(--dsx-sunken)' : `conic-gradient(${segments.join(', ')})` } as CSSProperties
}

function pie(card: ChartCard, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  const total = card.points.reduce((sum, point) => sum + point.value, 0)
  return (
    <div className={css.distribution}>
      {total <= 0 ? null : <span className={css.donut} role="presentation"
        style={pieStyle(card.points)} />}
      <ul className={css.series}>
        {card.points.map((point, index) => (
          <li key={point.label}><span className={css.pieLegend} style={{ '--dot-color': `var(--dsx-${PIE_COLORS[index % PIE_COLORS.length]})` } as CSSProperties}>
            {chartLabel(card, point.label, t)}</span><span>{pieShare(point.value, total)}</span></li>
        ))}
        {card.truncated ? <li>{t('truncated')}</li> : null}
      </ul>
    </div>
  )
}

function taskList(card: Extract<DashboardCardView, { kind: 'task-list' }>, t: DashboardTranslate): ReactNode {
  return (
    <ul className={css.series}>
      {card.tasks.map(task => (
        <li key={task.id}>
          <span>{task.title}</span>
          <span>{taskStatusLabel(task.status, t)}</span>
          <span>{task.assignee === null ? t('unassigned') : task.assignee}</span>
        </li>
      ))}
      {card.truncated ? <li>{t('truncated')}</li> : null}
    </ul>
  )
}

function numbers(card: Extract<DashboardCardView, { kind: 'burndown' }>, t: DashboardTranslate): ReactNode {
  return (
    <ul className={css.series}>
      <li><span>{t('remaining')}</span><span>{card.remaining}</span></li>
      <li><span>{t('done')}</span><span>{card.done}</span></li>
      {card.truncated ? <li>{t('truncated')}</li> : null}
    </ul>
  )
}

function workload(card: Extract<DashboardCardView, { kind: 'workload' }>, t: DashboardTranslate): ReactNode {
  return (
    <ul className={css.series}>
      {card.lanes.map(lane => (
        <li key={lane.unassigned === true ? 'unassigned' : lane.id}>
          <span>{lane.unassigned === true ? t('unassigned') : lane.name}</span>
          <span>{t('open')}</span>
          <span>{lane.open}</span>
        </li>
      ))}
      {card.truncated ? <li>{t('truncated')}</li> : null}
    </ul>
  )
}

function summary(card: Extract<DashboardCardView, { kind: 'agent-summary' }>, t: DashboardTranslate): ReactNode {
  const timestamp = new Intl.DateTimeFormat(t('time.locale'), {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: 'UTC', timeZoneName: 'short',
  }).format(new Date(card.generatedAt))
  return (
    <>
      <p>{card.body}</p>
      <p className={css.summaryByline}>
        {card.authorName === undefined ? null : <>
          <span>{t('author')} {card.authorName}</span>
          <span aria-hidden="true">·</span>
        </>}
        <time dateTime={card.generatedAt}>{timestamp}</time>
      </p>
      <ul className={css.series}>
        {card.sources.map(source => (
          <li key={source.id}>
            <span>{t('sources')}</span>
            <span>{referencedTitle(source.access, source.title, t)}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

function embedded(card: Extract<DashboardCardView, { kind: 'embedded-page' }>, t: DashboardTranslate): ReactNode {
  return <p>{referencedTitle(card.access, card.pageTitle, t)}</p>
}

function referencedTitle(
  access: 'visible' | 'denied' | 'missing',
  title: string | undefined,
  t: DashboardTranslate,
): string | undefined {
  if (access === 'visible' && title !== undefined) return title
  return t(access === 'visible' ? 'missing' : access)
}
