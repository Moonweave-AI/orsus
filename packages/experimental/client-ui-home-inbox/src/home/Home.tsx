import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular, StateDot, Tooltip, type StateDotState } from '@moonweaveai/dsh-client-ui-primitives'
import css from './Home.module.css'
import { budgetBar, failureMessage, formatAmount, formatDay, formatTime, type FailureMessage, type HomeTranslate } from './model.ts'
import type { HomePort } from './port.ts'
import type { HomeAwaitingItem, HomeDueTask, HomeResident, HomeView, ResidentHeartbeat } from './types.ts'

/** Port supplied by the registration owner. */
export interface HomeInjected {
  /** The `home` Remote namespace. */
  readonly port: HomePort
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
 * Show the member's day in one reading column: due work and decisions in one list, the newest brief as prose,
 * and residents as a compact status list. The first load centers a spinner. A later failure keeps the column.
 * @param props - the Remote port and the translator.
 * @returns the column, a centered spinner, or the same column with a retry.
 */
export function Home({ port, t, accessSignal }: HomeProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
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

  if (load.status === 'loading') {
    return (
      <div className={css.column}>
        <div className={`${css.loading} ${css.inset}`} role="status" aria-label={t('page.loading')}>
          <StateDot state="ongoing" />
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
  return <Loaded load={load} t={t} reload={reload} />
}

function Loaded({ load, t, reload }: { readonly load: Ready; readonly t: HomeTranslate; readonly reload: () => void }): ReactNode {
  const { view } = load
  const day = formatDay(view.generatedAt)
  return (
    <article className={css.column} aria-labelledby="home-day">
      <header className={`${css.heading} ${css.inset}`}>
        <h1 id="home-day" className={css.day}>{day}</h1>
        <Tooltip label={t('page.refresh')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={load.refreshing}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>
        </div>
      )}
      <Today view={view} t={t} />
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
    </article>
  )
}

function Today({ view, t }: { readonly view: HomeView; readonly t: HomeTranslate }): ReactNode {
  const empty = view.dueTasks.length === 0 && view.awaiting.length === 0
  return (
    <section>
      {empty ? <p className={css.empty}>{t('today.empty')}</p> : (
        <ul className={css.list}>
          {view.dueTasks.map(task => <TaskRow key={`task-${task.id}`} task={task} day={view.generatedAt} t={t} />)}
          {view.awaiting.map(item => <AwaitingRow key={`inbox-${item.id}`} item={item} day={view.generatedAt} t={t} />)}
        </ul>
      )}
      {view.awaitingTotal > view.awaiting.length
        ? <p className={css.more}>{t('today.awaitingMore', { count: view.awaitingTotal - view.awaiting.length })}</p>
        : null}
    </section>
  )
}

function TaskRow({ task, day, t }: { readonly task: HomeDueTask; readonly day: number; readonly t: HomeTranslate }): ReactNode {
  const time = t('today.due', { time: formatTime(task.dueAt, day) })
  return (
    <li className={css.row}>
      <p className={css.title}>{task.title}</p>
      <p className={css.sub}>
        <span>{t('kind.task')}</span>
        {task.overdue ? <span className={css.late}>{t('today.overdue')}</span> : null}
        <span className={task.overdue ? css.late : undefined}>{time}</span>
      </p>
    </li>
  )
}

function AwaitingRow({ item, day, t }: { readonly item: HomeAwaitingItem; readonly day: number; readonly t: HomeTranslate }): ReactNode {
  return (
    <li className={css.row}>
      <p className={css.title}>{item.title}</p>
      <p className={css.sub}>
        <span>{t(`kind.${item.kind}`)}</span>
        <span>{t('today.awaitingFrom', { from: item.from })}</span>
        <span>{formatTime(item.createdAt, day)}</span>
      </p>
    </li>
  )
}

function ResidentRow({ resident, t }: { readonly resident: HomeResident; readonly t: HomeTranslate }): ReactNode {
  return (
    <li className={css.person}>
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
