/** Read-only dashboard page with an empty-dashboard create action. */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, IconPlusOutlineRegular, IconRefreshOutlineRegular, Input, Modal, SegmentedTabs, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { longAttribute, resolveLongListThreshold } from '../client/long-list.ts'
import type { DashboardKey } from './locales.ts'
import {
  barWidth, failureKey, linePoints, pieShare, taskStatusLabel, withdrawsPage, workforceStateLabel,
  type DashboardTranslate,
} from './model.ts'
import type { DashboardsPort } from './port.ts'
import type { DashboardCardView, DashboardPageSummary, DashboardView } from './types.ts'
import css from './Dashboards.module.css'

/** Port injected by the registration owner. */
export interface DashboardsInjected {
  readonly port: DashboardsPort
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
export function Dashboards({ port, t, longListThreshold, accessSignal }: DashboardsProps): ReactNode {
  const tabsId = useId()
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [shareOpen, setShareOpen] = useState(false)
  const [copied, setCopied] = useState<'success' | 'failure' | null>(null)
  const pendingTitle = useRef<string | null>(null)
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
      const creating = pendingTitle.current
      pendingTitle.current = null
      let preferred = selectedId
      if (creating !== null) {
        const created = await port.create({ title: creating }, signal)
        if (signal.aborted) return
        if (!created.ok) { fail(failureKey(created.error)); return }
        preferred = created.value.id
        setSelectedId(created.value.id)
        setTitle('')
      }
      const listed = await port.list(signal)
      if (signal.aborted) return
      if (!listed.ok) { fail(failureKey(listed.error)); return }
      const pages = listed.value
      const id = preferred !== null && pages.some(page => page.id === preferred) ? preferred : pages[0]?.id ?? null
      if (id === null) {
        setLoad({ status: 'ready', pages, selected: null, busy: false })
        return
      }
      const loaded = await port.get({ pageId: id }, signal)
      if (signal.aborted) return
      if (!loaded.ok) { fail(failureKey(loaded.error)); return }
      setLoad({ status: 'ready', pages, selected: loaded.value, busy: false })
    }
    void run().catch(() => { fail('error.transport') })
    return () => { controller.abort() }
  }, [port, attempt, selectedId, accessSignal])
  const reload = (): void => { setAttempt(value => value + 1) }
  const busy = pageBusy(load)
  const reference = load.status === 'ready' ? load.selected?.reference : undefined
  const dashboardPages = load.status === 'ready' ? load.pages : []
  const [firstDashboard, ...otherDashboards] = dashboardPages
  const toTab = (page: DashboardPageSummary) => ({
    value: page.id, label: page.title, id: `${tabsId}-${page.id}`, panelId: `${tabsId}-panel`,
  })
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const next = title.trim()
    if (next === '' || busy) return
    pendingTitle.current = next
    reload()
  }
  if (load.status === 'loading') {
    return <article className={css.page}><h1>{t('panel')}</h1><div className={css.loading} role="status" aria-label={t('loading')}><span /><span /><span /></div></article>
  }
  return (
    <article className={css.page}>
      <header className={css.heading}>
        <h1>{t('panel')}</h1>
        <div className={css.headerActions}>
          <Tooltip label={t('refresh')}>
            <Button variant="ghost" size="sm" aria-label={t('refresh')} onClick={reload} disabled={busy}><IconRefreshOutlineRegular size={16} /></Button>
          </Tooltip>
          {reference === undefined ? null : <Button variant="outline" size="sm" onClick={() => { setCopied(null); setShareOpen(true) }}>{t('share')}</Button>}
        </div>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={busy}>{t('retry')}</Button>
        </div>
      )}
      {load.status !== 'ready' ? null : (
        <>
          {load.selected === null || firstDashboard === undefined ? null : <SegmentedTabs className={css.tabs} appearance="line" label={t('choose')}
            value={load.selected.page.id} onChange={setSelectedId}
            items={[toTab(firstDashboard), ...otherDashboards.map(toTab)]} />}
          {load.pages.length === 0 ? <p className={css.empty}>{t('empty')}</p> : null}
          <form className={css.create} onSubmit={submit}>
            <Input aria-label={t('newTitle')} placeholder={t('newTitle')} value={title} onChange={(event) => { setTitle(event.target.value) }} />
            <Button type="submit" variant="primary" size="sm" disabled={busy || title.trim() === ''}>
              <IconPlusOutlineRegular size={14} />{t('create')}</Button>
          </form>
          {load.selected === null ? null : (
            <section role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${load.selected.page.id}`}>
              <div className={css.cards} role="group" aria-label={t('cards')} data-long={longAttribute(load.selected.cards.length, threshold)}>
                {load.selected.cards.toSorted((a, b) => Number(b.kind === 'metric') - Number(a.kind === 'metric'))
                  .map(card => <DashboardCard key={card.id} card={card} t={t} />)}
              </div>
            </section>
          )}
        </>
      )}
      {reference === undefined ? null : <Modal open={shareOpen} title={t('share')} closeLabel={t('share.close')}
        onClose={() => { setShareOpen(false) }}>
        <div className={css.share}>
          <p>{t('share.scope')}</p>
          <Input aria-label={t('share.reference')} readOnly value={reference} onFocus={(event) => { event.currentTarget.select() }} />
          <Button size="sm" variant="primary" onClick={() => {
            void Promise.resolve().then(() => navigator.clipboard.writeText(reference))
              .then(() => { setCopied('success') }, () => { setCopied('failure') })
          }}>{t('share.copy')}</Button>
          {copied === 'success' ? <p role="status">{t('share.copied')}</p> : copied === 'failure' ? <p role="alert">{t('share.copyFailed')}</p> : null}
        </div>
      </Modal>}
    </article>
  )
}

/**
 * Draw one projected card. Denied and missing targets show a label instead of a title.
 * @param props - card view and translator.
 * @returns one card.
 */
export function DashboardCard({ card, t }: { readonly card: DashboardCardView; readonly t: DashboardTranslate }): ReactNode {
  const headingId = `dashboard-card-${card.id}`
  return (
    <section className={css.card} data-kind={card.kind} aria-labelledby={headingId}>
      <h2 id={headingId}>{card.title}</h2>
      <p>{t(`kind.${card.kind}`)}</p>
      {cardBody(card, t)}
    </section>
  )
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
    case 'workforce': return workforce(card, t)
    case 'signal-radar': return radar(card, t)
    case 'agent-summary': return summary(card, t)
    case 'embedded-page': return embedded(card, t)
    default: return assertNever(card)
  }
}

type ChartCard = Extract<DashboardCardView, { kind: 'line' | 'bar' | 'pie' }>

function metric(card: Extract<DashboardCardView, { kind: 'metric' }>, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  if (card.status === 'missing' || card.value === null) return <p>{t('metricMissing')}</p>
  return <p>{card.value}</p>
}

function line(card: ChartCard, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  const points = linePoints(card.points)
  return (
    <>
      {points === '' ? null : (
        <svg className={css.line} viewBox="0 0 100 40" role="img" aria-label={t('chart.line', { title: card.title })}>
          <polyline points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {card.truncated ? <p>{t('truncated')}</p> : null}
    </>
  )
}

function bar(card: ChartCard, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  const max = Math.max(0, ...card.points.map(point => point.value))
  return (
    <ul className={css.series}>
      {card.points.map(point => (
        <li key={point.label}>
          <span>{point.label}</span>
          <span className={css.track}><span className={css.bar} style={{ width: barWidth(point.value, max) }} /></span>
          <span>{point.value}</span>
        </li>
      ))}
      {card.truncated ? <li>{t('truncated')}</li> : null}
    </ul>
  )
}

function pie(card: ChartCard, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  const total = card.points.reduce((sum, point) => sum + point.value, 0)
  return (
    <ul className={css.series}>
      {card.points.map(point => (
        <li key={point.label}><span>{point.label}</span><span>{pieShare(point.value, total)}</span></li>
      ))}
      {card.truncated ? <li>{t('truncated')}</li> : null}
    </ul>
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

function workforce(card: Extract<DashboardCardView, { kind: 'workforce' }>, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  return (
    <ul className={css.series}>
      {card.counts.map(row => (
        <li key={row.state}><span>{workforceStateLabel(row.state, t)}</span><span>{row.count}</span></li>
      ))}
    </ul>
  )
}

function radar(card: Extract<DashboardCardView, { kind: 'signal-radar' }>, t: DashboardTranslate): ReactNode {
  if (card.status === 'unavailable') return <p>{t('unavailable')}</p>
  return (
    <ul className={css.series}>
      {card.stories.map(story => (
        <li key={story.id}>
          <span>{story.title}</span>
          <span>{story.relevance}</span>
          <span>{story.cosine}</span>
          <span>{story.credibility}</span>
          <span>{story.novelty}</span>
          <span>{story.routedResidents.join(' ')}</span>
        </li>
      ))}
      {card.truncated ? <li>{t('truncated')}</li> : null}
    </ul>
  )
}

function summary(card: Extract<DashboardCardView, { kind: 'agent-summary' }>, t: DashboardTranslate): ReactNode {
  return (
    <>
      <p>{card.body}</p>
      <p>{t('author')} {card.authorId}</p>
      <p>{card.generatedAt}</p>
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
