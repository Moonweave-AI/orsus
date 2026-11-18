import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, IconArchiveCheckOutlineRegular, IconCheckOutlineRegular, IconLinkOutlineRegular, IconChevronRightOutlineRegular, IconClockOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, StateDot, Tooltip, type StateDotState } from '@moonweaveai/dsh-client-ui-primitives'
import css from './Home.module.css'
import { PageSkeleton } from '../client/PageSkeleton.tsx'
import { avatarLetter } from '../inbox/model.ts'
import type { InboxPort } from '../inbox/port.ts'
import { budgetBar, failureMessage, formatAmount, formatDay, formatTime, type FailureMessage, type HomeTranslate } from './model.ts'
import type { HomePort, HomeSignalsPort } from './port.ts'
import type { HomeAwaitingItem, HomeDueTask, HomeResident, HomeView, ResidentHeartbeat } from './types.ts'

/** Port supplied by the registration owner. */
export interface HomeInjected {
  /** The `home` Remote namespace. */
  readonly port: HomePort
  /** Optional Inbox actions available on the same member connection. */
  readonly inbox?: InboxPort | undefined
  /** Optional signal radar on the same member connection. */
  readonly signals?: HomeSignalsPort | undefined
  /** Create and open a task draft in the active Space. */
  readonly newTask?: ((title?: string) => Promise<boolean>) | undefined
  /** Find a current navigation action for a readable task. */
  readonly taskLink?: ((id: string) => (() => void) | undefined) | undefined
  /** Open the corresponding registered workspace panel. */
  readonly openPanel?: ((id: 'inbox' | 'planner' | 'signals') => void) | undefined
  /** Open the specified item in Inbox. */
  readonly openInboxItem?: ((id: string) => void) | undefined
}

/** Props of the Home page: the injected port and the translator. */
export interface HomeProps extends HomeInjected {
  /** Current verified Space access, when the page belongs to the Web profile. */
  readonly accessSignal?: AbortSignal
  /** Translate in the Home namespace. */
  readonly t: HomeTranslate
}

type Ready = { readonly status: 'ready'; readonly view: HomeView; readonly refreshing: boolean; readonly failure?: FailureMessage }

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: FailureMessage; readonly refreshing: boolean }
  | Ready

/** Running is a solid dot. `ongoing` is the page-load spinner and is not a resident state. */
const DOT: Readonly<Record<ResidentHeartbeat, StateDotState>> = { running: 'done', idle: 'idle', warning: 'warning' }

/**
 * Show the member’s due work, decisions, latest brief, and resident status in the Today reading column.
 * The first load shows skeleton rows. Refresh failures leave the content available.
 * @param props - the Remote port and the translator.
 * @returns the page, a loading skeleton, or a retryable first-load error.
 */
export function Home({ port, signals, t, accessSignal, ...actions }: HomeProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [newSignals, setNewSignals] = useState<number>()
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setLoad((current) => {
      if (current.status === 'ready') return { status: 'ready', view: current.view, refreshing: true }
      if (current.status === 'failed') return { status: 'failed', message: current.message, refreshing: true }
      return current
    })
    const message = (key: FailureMessage): void => {
      setLoad(current => current.status === 'ready'
        ? { status: 'ready', view: current.view, refreshing: false, failure: key }
        : { status: 'failed', message: key, refreshing: false })
    }
    void port.getToday(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', view: result.value, refreshing: false })
      else message(failureMessage(result.error))
    }, () => {
      if (signal.aborted) return
      message({ key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signals === undefined || signal.aborted) return
    void signals.listStories({}, signal).then((result) => {
      if (!signal.aborted) setNewSignals(result.ok ? result.value.newToday : undefined)
    }, () => {
      if (!signal.aborted) setNewSignals(undefined)
    })
    return () => { controller.abort() }
  }, [signals, attempt, accessSignal])

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('page.loading')}>
          <PageSkeleton variant="reading" />
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.column}>
        <div className={`${css.loading} ${css.inset}`}>
          <div className={css.failureBlock}>
            <p className={css.failure} role="alert">{t(load.message.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        </div>
      </article>
    )
  }
  return (
    <Loaded load={load} newSignals={signals === undefined ? undefined : newSignals}
      t={t} reload={reload} accessSignal={accessSignal} {...actions} />
  )
}

function Loaded({
  load, newSignals, t, reload, accessSignal, newTask, openPanel, openInboxItem, taskLink, inbox,
}: Omit<HomeInjected, 'port' | 'signals'> & {
  readonly load: Ready
  readonly newSignals: number | undefined
  readonly t: HomeTranslate
  readonly reload: () => void
  readonly accessSignal: AbortSignal | undefined
}): ReactNode {
  const { view } = load
  const day = formatDay(view.generatedAt)
  const capture = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [creating, setCreating] = useState(false)
  const [createFailed, setCreateFailed] = useState(false)
  const [pending, setPending] = useState<string>()
  const [decisionFailed, setDecisionFailed] = useState(false)
  const decision = useRef<AbortController | undefined>(undefined)
  const [settled, setSettled] = useState<readonly string[]>([])
  const awaiting = view.awaiting.filter(item => !settled.includes(item.id))
  const overdue = view.dueTasks.filter(task => task.overdue).length
  const activeAgents = view.residents.filter(resident => resident.heartbeat === 'running').length
  const remaining = Math.max(0, view.awaitingTotal - (view.awaiting.length - awaiting.length))

  useEffect(() => () => { decision.current?.abort() }, [])
  useEffect(() => {
    function focusCapture(event: KeyboardEvent): void {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'j') return
      if (capture.current === null || event.defaultPrevented) return
      event.preventDefault()
      capture.current.focus()
    }
    document.addEventListener('keydown', focusCapture)
    return () => document.removeEventListener('keydown', focusCapture)
  }, [])

  async function create(title?: string): Promise<void> {
    if (newTask === undefined || creating || accessSignal?.aborted === true) return
    setCreating(true)
    setCreateFailed(false)
    try {
      if (await newTask(title)) setDraft('')
      else setCreateFailed(true)
    } catch {
      setCreateFailed(true)
    } finally {
      setCreating(false)
    }
  }

  async function decide(id: string, result: 'approved' | 'rejected'): Promise<void> {
    if (inbox === undefined || decision.current !== undefined || load.refreshing || accessSignal?.aborted === true) return
    const controller = new AbortController()
    decision.current = controller
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    setPending(id)
    setDecisionFailed(false)
    try {
      const response = await inbox.decide({ ids: [id], decision: result }, signal)
      if (signal.aborted) return
      if (!response.ok || !response.value.settled.includes(id)) { setDecisionFailed(true); return }
      setSettled(ids => [...ids, id])
      reload()
    } catch {
      if (!signal.aborted) setDecisionFailed(true)
    } finally {
      decision.current = undefined
      if (!signal.aborted) setPending(undefined)
    }
  }

  return (
    <article className={css.page} aria-labelledby="home-day">
      <header className={css.appBar}>
        <h1 id="home-day">{t('page.title')}</h1>
        {openPanel && <Tooltip label={t('page.openInbox')} side="bottom">
          <Button size="sm" variant="ghost" className={css.iconButton} aria-label={t('page.openInbox')} onClick={() => openPanel('inbox')}>
            <IconArchiveCheckOutlineRegular size={16} />
          </Button>
        </Tooltip>}
        <Tooltip label={t('page.refresh')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing || pending !== undefined}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>
        {newTask && <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />}
          disabled={creating} onClick={() => { void create() }}>{t('page.new')}</Button>}
      </header>
      <div className={css.column}>
        <div className={css.greeting}>
          <p className={css.date}>{day}</p>
          <p className={css.day}>{t('today.greeting')}</p>
          <p className={css.intro}>{view.dueTasks.length + remaining === 0 ? t('today.empty')
            : t('today.summary', { total: view.dueTasks.length + remaining, decisions: remaining })}</p>
        </div>
        {load.failure === undefined ? null : (
          <div className={css.notice}>
            <p className={css.failure} role="alert">{t(load.failure.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
          </div>
        )}
        <dl className={css.facts} data-signals={newSignals === undefined ? undefined : ''}>
          <div><dt>{t('today.decisions')}</dt><dd>{remaining}</dd></div>
          <div><dt>{t('today.tasks')}</dt><dd>{view.dueTasks.length}</dd></div>
          <div><dt>{t('today.activeAgents')}</dt><dd>{activeAgents}<small aria-label={t('today.totalAgents')}>/{view.residents.length}</small></dd></div>
          {newSignals !== undefined && <div>
            <dt>{openPanel
              ? <button className={css.signalLink} type="button" onClick={() => openPanel('signals')}>{t('today.newSignals')}</button>
              : t('today.newSignals')}</dt>
            <dd>{newSignals}</dd>
          </div>}
        </dl>
        {newTask && <form className={css.capture} onSubmit={(event) => {
          event.preventDefault()
          const title = draft.trim()
          if (title !== '') void create(title)
        }}>
          <input ref={capture} aria-label={t('capture.label')} placeholder={t('capture.placeholder')}
            value={draft} onChange={event => setDraft(event.target.value)} disabled={creating} aria-describedby="home-capture-hint" />
          <kbd>{t('capture.key')}</kbd>
          <Button size="sm" variant="outline" type="submit" disabled={creating || draft.trim() === ''}>{t('capture.add')}</Button>
          <p id="home-capture-hint" className={css.hint}>{t('capture.hint')}</p>
        </form>}
        {createFailed && <p className={css.failure} role="alert">{t('error.create')}</p>}
        {decisionFailed && <p className={css.failure} role="alert">{t('error.decide')}</p>}
        {overdue > 0 && openPanel && <div className={css.overdueNotice}>
          <IconClockOutlineRegular size={16} />
          <span>{t('today.overdueNotice', { count: overdue })}</span>
          <Button size="sm" variant="outline" onClick={() => openPanel('planner')}>{t('today.replan')}</Button>
        </div>}
        {remaining > 0 && <section className={css.block} aria-labelledby="home-decisions">
          <div className={css.sectionHead}>
            <h2 id="home-decisions" className={css.section}>{t('today.decisions')}</h2>
            <span className={css.count} aria-hidden="true">{remaining}</span>
            {openPanel && <Button variant="ghost" size="sm" aria-label={t('page.openInbox')} onClick={() => openPanel('inbox')}>{t('page.inbox')}</Button>}
          </div>
          <ul className={css.list}>{awaiting.map(item =>
            <AwaitingRow key={item.id} item={item} day={view.generatedAt} t={t}
              disabled={pending !== undefined || load.refreshing} decide={inbox === undefined ? undefined : decide}
              open={openInboxItem === undefined ? undefined : () => openInboxItem(item.id)} />)}</ul>
          {remaining > awaiting.length && <p className={css.more}>{t('today.awaitingMore', { count: remaining - awaiting.length })}</p>}
        </section>}
        <section className={css.block} aria-labelledby="home-plan">
          <div className={css.sectionHead}>
            <h2 id="home-plan" className={css.section}>{t('today.plan')}</h2>
            {openPanel && <Button variant="ghost" size="sm" onClick={() => openPanel('planner')}>{t('today.openPlan')}</Button>}
          </div>
          {view.dueTasks.length === 0 ? <p className={css.empty}>{t('today.planEmpty')}</p> :
            <ul className={css.list}>{view.dueTasks.map(task => <TaskRow key={task.id} task={task}
              day={view.generatedAt} t={t} open={taskLink?.(task.id)} />)}</ul>}
        </section>
        <section className={css.block} aria-labelledby="home-brief">
          <h2 id="home-brief" className={css.section}>{t('brief.title')}</h2>
          {view.brief === undefined
            ? <p className={css.empty}>{t('brief.empty')}</p>
            : (
              <div className={css.brief}>
                <h3 className={css.briefTitle}>
                  {view.brief.unread ? <span className={css.unread} role="img" aria-label={t('brief.unread')} /> : null}
                  <span>{view.brief.title}</span>
                </h3>
                <p className={css.briefTime}>{t('brief.posted', { time: formatTime(view.brief.createdAt, view.generatedAt) })}</p>
                <p className={css.body}>{view.brief.body}</p>
              </div>
            )}
        </section>
        <section className={css.block} aria-labelledby="home-agents">
          <h2 id="home-agents" className={css.section}>{t('agents.title')}</h2>
          {view.residents.length === 0
            ? <p className={css.empty}>{t('agents.empty')}</p>
            : <ul className={css.list}>{view.residents.map(resident => <ResidentRow key={resident.id} resident={resident} t={t} />)}</ul>}
        </section>
      </div>
    </article>
  )
}

function TaskRow({ task, day, t, open }: {
  readonly task: HomeDueTask
  readonly day: number
  readonly t: HomeTranslate
  readonly open?: (() => void) | undefined
}): ReactNode {
  const time = t('today.due', { time: formatTime(task.dueAt, day) })
  return (
    <li className={css.row}>
      <IconClockOutlineRegular size={16} className={css.rowIcon} />
      <div className={css.rowContent}>
        {open ? <button className={css.taskTitle} type="button" onClick={open}>{task.title}</button>
          : <p className={css.title}>{task.title}</p>}
        <p className={css.sub}>
          <span>{t('kind.task')}</span>
          {task.overdue ? <span className={css.late}>{t('today.overdue')}</span> : null}
          <span className={task.overdue ? css.late : undefined}>{time}</span>
        </p>
      </div>
      {open && <IconChevronRightOutlineRegular size={14} className={css.rowIcon} />}
    </li>
  )
}

function AwaitingRow({ item, day, t, disabled, decide, open }: {
  readonly item: HomeAwaitingItem
  readonly day: number
  readonly t: HomeTranslate
  readonly disabled: boolean
  readonly decide: ((id: string, result: 'approved' | 'rejected') => Promise<void>) | undefined
  readonly open: (() => void) | undefined
}): ReactNode {
  return (
    <li className={css.row}>
      <span className={css.avatar} data-kind={item.fromAgent ? 'agent' : 'human'} aria-hidden="true">{avatarLetter(item.from)}</span>
      <div className={css.rowContent}>
        <p className={css.title}>{item.title}</p>
        <p className={css.sub}>
          <span>{t(`kind.${item.kind}`)}</span>
          <span>{t('today.awaitingFrom', { from: item.from })}</span>
          <span>{formatTime(item.createdAt, day)}</span>
        </p>
      </div>
      {(decide || open) && <div className={css.actions}>
        {decide && <>
          <Button variant="primary" size="sm" disabled={disabled} icon={<IconCheckOutlineRegular size={14} />}
            onClick={() => { void decide(item.id, 'approved') }}>{t('today.approve')}</Button>
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => { void decide(item.id, 'rejected') }}>{t('today.reject')}</Button>
        </>}
        {open && <Tooltip label={t('today.details')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('today.detailsFor', { title: item.title })} onClick={open}>
            <IconLinkOutlineRegular size={14} />
          </Button>
        </Tooltip>}
      </div>}
    </li>
  )
}

function ResidentRow({ resident, t }: { readonly resident: HomeResident; readonly t: HomeTranslate }): ReactNode {
  return (
    <li className={css.person}>
      <span className={css.avatar} data-kind="agent" aria-hidden="true">{avatarLetter(resident.name)}</span>
      <p className={css.title}>
        <span>{resident.name}</span>
        <span className={css.role}>{resident.role}</span>
      </p>
      <span className={css.status} data-heartbeat={resident.heartbeat}>
        <StateDot state={DOT[resident.heartbeat]} />
        <span>{resident.warning === undefined ? t(`agents.heartbeat.${resident.heartbeat}`) : t(`agents.warning.${resident.warning}`)}</span>
      </span>
      <Budget resident={resident} t={t} />
    </li>
  )
}

function Budget({ resident, t }: { readonly resident: HomeResident; readonly t: HomeTranslate }): ReactNode {
  const bar = budgetBar(resident.budget)
  const spent = formatAmount(resident.budget.spentUsd)
  if (bar.kind !== 'limited') {
    return (
      <span className={css.amount}>
        {bar.kind === 'tokens' ? t('budget.tokens', { limit: formatAmount(bar.limit) }) : t('budget.usedOnly', { spent })}
      </span>
    )
  }
  const used = t('budget.used', { spent, limit: formatAmount(bar.limit) })
  return (
    <span className={css.budget}>
      <span
        className={css.track}
        role="progressbar"
        aria-label={t('budget.label')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={bar.percent}
        aria-valuetext={used}
      >
        <span className={css.fill} data-over={bar.over ? 'true' : undefined} style={{ '--home-budget': `${bar.percent}%` } as CSSProperties} />
      </span>
      <span className={css.amount}>{used}</span>
    </span>
  )
}
