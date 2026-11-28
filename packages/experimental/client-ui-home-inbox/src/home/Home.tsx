import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Avatar, AvatarStack, Button, EmptyState, Illustration, Skeleton, StateDot, Toast, Tooltip,
  IconArchiveCheckOutlineRegular, IconCheckOutlineRegular, IconChevronRightOutlineRegular,
  IconClockOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSparkleRegular,
  type StateDotState,
} from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { bindHomeCapture, type UiHomeCaptureTask } from './capture.ts'
import { FirstRunChecklist } from './FirstRunChecklist.tsx'
import css from './Home.module.css'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import { BudgetMeter } from '../client/BudgetMeter.tsx'
import type { PlannerPort } from '../planner/port.ts'
import type { PlannerBlock } from '../planner/types.ts'
import {
  readAutomations, type HomeAutomationRow, type HomeAutomations, type HomeAutomationsPort, type HomeGoal, type HomeGoalsPort,
} from './supplements.ts'
import type { InboxPort } from '../inbox/port.ts'
import { authorityKey } from '../inbox/model.ts'
import { permits } from '../inbox/sections.ts'
import { budgetBar, failureMessage, formatAmount, formatDay, formatTime, formatUsd, type FailureMessage, type HomeTranslate, dueWork, formatDueDay, type HomeDueTask } from './model.ts'
import type { HomePort } from './port.ts'
import type { HomeAwaitingItem, HomeCaptureResult, HomeResident, HomeSetupProgress, HomeView, ResidentHeartbeat } from './types.ts'

/** Port supplied by the registration owner. */
export interface HomeInjected {
  /** The `home` Remote namespace. */
  readonly port: HomePort
  /** Active UI locale for date, time and number formats. */
  readonly formatLocale?: FormatLocale | undefined
  /** Optional Inbox actions available on the same member connection. */
  readonly inbox?: InboxPort | undefined
  /** List the signed-in member's Planner blocks. */
  readonly planner?: Pick<PlannerPort, 'listBlocks'> | undefined
  /** Read the Space's visible objectives. */
  readonly goals?: HomeGoalsPort | undefined
  /** Open the Space question mode when it is mounted. */
  readonly ask?: (() => void) | undefined
  /** Create and open a task draft in the active Space. */
  readonly newTask?: ((title?: string) => Promise<boolean>) | undefined
  /** Preview a task in the side peek. */
  readonly openTaskPeek?: ((pageId: string) => void) | undefined
  /** Open the corresponding registered workspace panel. */
  readonly openPanel?: ((id: 'inbox' | 'planner' | 'goals' | 'org-chart' | 'schedules' | 'dashboards') => void) | undefined
  /** Read the mounted automation sources. */
  readonly automations?: HomeAutomationsPort | undefined
  /** Subscribe to Inbox changes made outside this page, such as a decision in the side peek. */
  readonly watchInbox?: ((changed: () => void) => () => void) | undefined
  /** Start the corresponding Space setup action. */
  readonly setupActions?: Readonly<Partial<Record<Exclude<keyof HomeSetupProgress, 'task'>, () => void>>> | undefined
  /** Preview the specified Inbox item in the side peek. */
  readonly openInboxItem?: ((id: string) => void) | undefined
  /** Refresh the sidebar Inbox count when a Home decision succeeds. */
  readonly onInboxChanged?: (() => void) | undefined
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
 * Summarize the current Space and record tasks in its Inbox project.
 * The first load shows skeleton rows. Refresh failures leave the content available.
 * @param props - the Remote port and the translator.
 * @returns the page, a loading skeleton, or a retryable first-load error.
 */
export function Home({ port, planner, goals, automations, watchInbox, t, formatLocale, accessSignal, ...actions }: HomeProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [calendar, setCalendar] = useState<readonly PlannerBlock[]>()
  const [objectives, setObjectives] = useState<readonly HomeGoal[]>()
  const [automated, setAutomated] = useState<HomeAutomations>()
  const [attempt, setAttempt] = useState(0)
  const [savingChecklist, setSavingChecklist] = useState(false)
  const [checklistFailed, setChecklistFailed] = useState(false)
  const checklistRequest = useRef<AbortController>()
  const activeRead = useRef<AbortController>()
  const supplementalRead = useRef<AbortController>()
  const reload = useCallback(() => {
    if (accessSignal?.aborted !== true) setAttempt(value => value + 1)
  }, [accessSignal])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    activeRead.current = controller
    setLoad((current) => {
      if (current.status === 'ready') return { status: 'ready', view: current.view, refreshing: true }
      if (current.status === 'failed') return { status: 'failed', message: current.message, refreshing: true }
      return current
    })
    const message = (key: FailureMessage): void => {
      if (key.key === 'error.unauthenticated') {
        supplementalRead.current?.abort()
        checklistRequest.current?.abort()
        setSavingChecklist(false)
        setChecklistFailed(false)
        setCalendar(undefined)
        setObjectives(undefined)
        setAutomated(undefined)
        setLoad({ status: 'failed', message: key, refreshing: false })
        return
      }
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
    return () => { controller.abort(); activeRead.current = undefined }
  }, [port, attempt, accessSignal])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    supplementalRead.current = controller
    const reads = [
      planner?.listBlocks?.(signal).then((result) => { if (!signal.aborted && result.ok) setCalendar(result.value) }),
      goals?.getTree(signal).then((result) => { if (!signal.aborted && result.ok) setObjectives(result.value.roots) }),
      automations === undefined ? undefined
        : readAutomations(automations, signal).then((value) => { if (!signal.aborted) setAutomated(value) }),
    ]
    void Promise.allSettled(reads.filter(read => read !== undefined))
    return () => { controller.abort(); supplementalRead.current = undefined }
  }, [planner, goals, automations, attempt, accessSignal])
  useEffect(() => watchInbox?.(reload), [watchInbox, reload])

  useEffect(() => () => { checklistRequest.current?.abort() }, [])
  const submitChecklist = async (dismissed: boolean): Promise<void> => {
    if (checklistRequest.current !== undefined) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    checklistRequest.current = controller
    setSavingChecklist(true)
    setChecklistFailed(false)
    try {
      const result = await port.setChecklistDismissed?.(dismissed, signal)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (signal.aborted || result === undefined) return
      if (!result.ok) { setChecklistFailed(true); return }
      const confirmed = result.value.dismissed
      activeRead.current?.abort()
      /* v8 ignore next -- the checklist exists only on a ready page, and leaving that state aborts this request. */
      setLoad(current => current.status === 'ready'
        ? { ...current, view: { ...current.view, checklistDismissed: confirmed } }
        : current)
      reload()
    } catch {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (!signal.aborted) setChecklistFailed(true)
    } finally {
      checklistRequest.current = undefined
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (!signal.aborted) setSavingChecklist(false)
    }
  }

  const setChecklist = port.setChecklistDismissed === undefined || accessSignal?.aborted === true ? undefined : submitChecklist

  if (load.status === 'loading') {
    return (
      <div className={css.page}>
        <div className={css.loading} role="status" aria-label={t('page.loading')}>
          <Skeleton height={56} radius={14} />
          <div className={css.skeletonMetrics}>{[0, 1, 2].map(index => <Skeleton key={index} height={132} radius={12} />)}</div>
          <div className={css.skeletonCards}>{[0, 1].map(index => <Skeleton key={index} height={260} radius={12} />)}</div>
        </div>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.page}>
        <div className={css.loading}>
          <div className={css.failureBlock} role="alert">
            <EmptyState illustration="error" title={t(load.message.key)}
              primary={<Button variant="accent" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>} />
          </div>
        </div>
      </article>
    )
  }
  return (
    <Loaded load={load} calendar={calendar} objectives={objectives} automated={automated} locale={locale}
      t={t} reload={reload} captureTask={bindHomeCapture(port, t)} accessSignal={accessSignal}
      setChecklist={setChecklist} savingChecklist={savingChecklist} checklistFailed={checklistFailed} {...actions} />
  )
}

function daySummary(t: HomeTranslate, decisions: number, running: number): string {
  return t('today.summary', {
    decisions: t(decisions === 1 ? 'today.summaryDecisions.one' : 'today.summaryDecisions', { count: decisions }),
    running: t(running === 1 ? 'today.summaryRunning.one' : 'today.summaryRunning', { count: running }),
  })
}

function Loaded({
  load, calendar, objectives, automated, locale, t, reload, accessSignal, newTask, captureTask, openPanel, openInboxItem, onInboxChanged,
  openTaskPeek, inbox, ask, setupActions, setChecklist, savingChecklist, checklistFailed,
}: Omit<HomeInjected, 'port' | 'formatLocale' | 'automations' | 'watchInbox'> & {
  readonly automated: HomeAutomations | undefined
  readonly load: Ready
  readonly calendar: readonly PlannerBlock[] | undefined
  readonly locale: string | undefined
  readonly objectives: readonly HomeGoal[] | undefined
  readonly t: HomeTranslate
  readonly reload: () => void
  readonly captureTask: UiHomeCaptureTask | undefined
  readonly setChecklist: ((dismissed: boolean) => Promise<void>) | undefined
  readonly savingChecklist: boolean
  readonly checklistFailed: boolean
  readonly accessSignal: AbortSignal | undefined
}): ReactNode {
  const { view } = load
  const readOnly = accessSignal?.aborted === true
  const day = formatDay(view.generatedAt, locale)
  const hour = new Date(view.generatedAt).getHours()
  const viewer = view.viewerName?.trim().split(/\s+/u)[0]
  const greeting = viewer ? t(hour < 12 ? 'today.morning' : hour < 18 ? 'today.afternoon' : 'today.evening', { name: viewer }) : t('page.title')
  const space = view.spaceName
  const activity = view.activityTrend
  const spend = activity?.days.flatMap(item =>
    item.recordedSpendUsd === undefined ? [] : [{ at: item.dayStart, value: item.recordedSpendUsd }]) ?? []
  const brief = view.brief
  const capture = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [creating, setCreating] = useState(false)
  const [captured, setCaptured] = useState<HomeCaptureResult & { title: string }>()
  const captureRequest = useRef<AbortController>()
  const captureAttempt = useRef<{ title: string; requestId: string }>()
  const canCapture = captureTask !== undefined || newTask !== undefined
  const [createFailed, setCreateFailed] = useState(false)
  const [emptyCapture, setEmptyCapture] = useState(false)
  const [pending, setPending] = useState<string>()
  const [decisionFailed, setDecisionFailed] = useState(false)
  const decision = useRef<AbortController | undefined>(undefined)
  const [settled, setSettled] = useState<readonly string[]>([])
  const awaiting = view.awaiting.filter(item => !settled.includes(item.id))
  const due = dueWork(view.due, view.generatedAt)
  const overdue = due.tasks.filter(task => task.overdue).length
  const working = view.residents.filter(resident => resident.heartbeat === 'running')
  const activeAgents = working.length
  const calendarDate = new Date(view.generatedAt)
  calendarDate.setHours(0, 0, 0, 0)
  const nextDate = new Date(calendarDate)
  nextDate.setDate(nextDate.getDate() + 1)
  const blocks = calendar?.filter(block => block.kind !== 'proposal' && Date.parse(block.start) < nextDate.getTime()
    && Date.parse(block.end) > calendarDate.getTime()) ?? []
  const upcoming = blocks.findIndex(block => Date.parse(block.end) >= view.generatedAt)
  const proposals = calendar?.filter(block => block.kind === 'proposal').length ?? 0
  const plannedTaskIds = new Set(blocks.flatMap(block => block.taskId === undefined ? [] : [block.taskId]))
  const dueTasks = due.tasks.filter(task => !plannedTaskIds.has(task.id))
  const setup = view.setup !== undefined && Object.values(view.setup).some(done => !done)
  const remaining = Math.max(0, view.awaitingTotal - (view.awaiting.length - awaiting.length))
  const dueCount = due.week.total
  const populated = remaining > 0 || dueCount > 0 || view.residents.length > 0 || brief !== undefined
    || blocks.length > 0 || proposals > 0 || (objectives?.length ?? 0) > 0 || (automated?.rows.length ?? 0) > 0
    || (view.setup !== undefined && Object.values(view.setup).some(Boolean))
  const observedNeeds = view.awaitingTotal === view.awaiting.length
    ? countsOnDays(awaiting.map(item => item.createdAt), calendarDate, -6, 7) : undefined
  const hostDayStart = activity?.days.at(-1)?.dayStart ?? calendarDate.getTime()
  const addedToday = view.awaitingToday === undefined ? observedNeeds?.at(-1) : Math.max(0, view.awaitingToday
    - view.awaiting.filter(item => settled.includes(item.id)
      && item.createdAt >= hostDayStart && item.createdAt <= view.generatedAt).length)
  const observedActivity = activity?.truncated ? undefined : activity?.days.map(day => day.activations)
  const observedRuns = automated === undefined ? undefined : countsOnDays(automated.runs, calendarDate, -11, 12)

  useEffect(() => () => { decision.current?.abort(); captureRequest.current?.abort() }, [])
  const focusCapture = useCallback(() => { capture.current?.focus() }, [])
  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent): void {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'j') return
      if (!canCapture || readOnly || event.defaultPrevented) return
      event.preventDefault()
      focusCapture()
    }
    document.addEventListener('keydown', shortcut)
    return () => { document.removeEventListener('keydown', shortcut) }
  }, [canCapture, focusCapture, readOnly])

  async function create(title: string): Promise<void> {
    if (!canCapture || captureRequest.current !== undefined || accessSignal?.aborted === true) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    captureRequest.current = controller
    setCreating(true)
    setCaptured(undefined)
    setCreateFailed(false)
    try {
      if (captureTask === undefined) {
        if (await newTask?.(title) && !signal.aborted) setDraft('')
        else if (!signal.aborted) setCreateFailed(true)
        return
      }
      const request = captureAttempt.current?.title === title ? captureAttempt.current : { title, requestId: randomUUID() }
      captureAttempt.current = request
      const result = await captureTask(request, signal)
      if (signal.aborted) return
      if (result !== undefined) {
        captureAttempt.current = undefined
        setDraft('')
        setCaptured({ ...result, title })
        reload()
      } else setCreateFailed(true)
    } catch {
      if (!signal.aborted) setCreateFailed(true)
    } finally {
      captureRequest.current = undefined
      if (!signal.aborted) setCreating(false)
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
      onInboxChanged?.()
      reload()
    } catch {
      if (!signal.aborted) setDecisionFailed(true)
    } finally {
      decision.current = undefined
      if (!signal.aborted) setPending(undefined)
    }
  }

  const checklist = setup && view.checklistDismissed !== true && <FirstRunChecklist
    t={t} space={space} saving={savingChecklist}
    onDismiss={setChecklist === undefined ? undefined : () => { void setChecklist(true) }}
    steps={(['invite', 'folder', 'project', 'agent', 'task'] as const).map(id => ({
      id,
      done: view.setup?.[id] === true,
      onSelect: id === 'task' ? canCapture ? focusCapture : undefined : setupActions?.[id],
    }))} />
  return (
    <article className={css.page} aria-labelledby="home-day">
      <div className={css.column}>
        <header className={css.hero}>
          <div className={css.greeting}>
            <p className={css.date}>{day}</p>
            <h1 id="home-day">{greeting}</h1>
            <p className={css.intro}>{remaining === 0 && activeAgents === 0 ? t('today.empty')
              : daySummary(t, remaining, activeAgents)}</p>
          </div>
          <div className={css.heroActions}>
            {activeAgents > 0 && <div className={css.presence}>
              <AvatarStack people={working.map(({ name }) => ({ kind: 'agent', name }))} size={28} />
              <span className={css.live}><i />{t('agents.working', { count: activeAgents })}</span>
            </div>}
            <Tooltip label={t('page.refresh')} side="bottom">
              <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('page.refresh')} onClick={reload} disabled={readOnly || load.refreshing || pending !== undefined}>
                <IconRefreshOutlineRegular size={16} />
              </Button>
            </Tooltip>
          </div>
        </header>
        {load.failure !== undefined && <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={readOnly || load.refreshing}>{t('page.retry')}</Button>
        </div>}
        {canCapture && <form role="search" aria-label={t('capture.label')} className={css.capture} data-invalid={emptyCapture || undefined}
          onSubmit={(event) => {
            event.preventDefault()
            const title = draft.trim()
            if (title === '') { setEmptyCapture(true); capture.current?.focus() }
            else void create(title)
          }}>
          <span className={css.captureIcon} aria-hidden="true"><IconPlusOutlineRegular size={18} /></span>
          <input ref={capture} aria-label={t('capture.label')} placeholder={t(captureTask === undefined ? 'capture.placeholder' : 'capture.placeholderInbox')}
            aria-invalid={emptyCapture || undefined} aria-describedby={emptyCapture ? 'home-capture-error' : undefined}
            value={draft} onChange={(event) => { setDraft(event.target.value); setEmptyCapture(false) }} disabled={readOnly || creating} />
          {ask && <Button size="sm" variant="ghost" icon={<IconSparkleRegular size={14} />} aria-label={t('capture.askLabel')} onClick={ask} disabled={readOnly}>
            {t('capture.ask')}<kbd>{t('capture.askKey')}</kbd>
          </Button>}
          <Button variant="accent" type="submit" disabled={readOnly || creating}>{t('capture.add')}</Button>
          {emptyCapture && <p className={css.captureError} id="home-capture-error" role="alert">{t('capture.empty')}</p>}
        </form>}
        {setup && (view.checklistDismissed === true
          ? setChecklist !== undefined && <Button className={css.checklistToggle} size="sm" disabled={savingChecklist}
            onClick={() => { void setChecklist(false) }}>
            {t('firstRun.show')}
          </Button>
          : checklist
        )}
        {checklistFailed && <p className={css.failure} role="alert">{t('firstRun.saveFailed')}</p>}
        {captured && <Toast key={captured.id} tone="success" holdMs={8000} text={t('capture.confirmation', { title: captured.title })}
          {...(openTaskPeek === undefined ? {} : {
            actions: [{ label: t('capture.open'), prefix: ' ', onClick: () => { openTaskPeek(captured.id); setCaptured(undefined) } }],
          })} onDone={() => { setCaptured(undefined) }} />}
        {createFailed && <p className={css.failure} role="alert">{t('error.create')}</p>}
        {decisionFailed && <p className={css.failure} role="alert">{t('error.decide')}</p>}
        {overdue > 0 && openPanel && <div className={css.overdueNotice}>
          <IconClockOutlineRegular size={16} />
          <span>{t(overdue === 1 ? 'today.overdueNotice.one' : 'today.overdueNotice', { count: overdue })}</span>
          <Button size="sm" variant="ghost" onClick={() => { openPanel('planner') }}>{t('today.replan')}</Button>
        </div>}
        {!populated && <section className={css.firstCard} aria-labelledby="home-first">
          <Illustration variant="tasks" size={120} />
          <div><h2 id="home-first">{space === undefined ? t('first.titleBare') : t('first.title', { space })}</h2><p>{t('first.body')}</p></div>
        </section>}
        <div className={css.bento}>
          {populated && <dl className={css.facts} aria-label={t('today.metrics')}>
            <Metric label={t('today.decisions')} icon={<IconCheckOutlineRegular size={14} />} value={remaining} subtitle={
              <>{addedToday !== undefined && addedToday > 0 && <strong className={css.metricDelta}>{t('today.newNeeds', { count: addedToday })}</strong>} {t('today.needsPeriod')}</>
            } trend={observedNeeds} onOpen={openPanel && (() => { openPanel('inbox') })} />
            <Metric label={t('today.tasks')} value={dueCount} subtitle={t('today.dueWeek')} trend={due.week.counts} onOpen={openPanel && (() => { openPanel('planner') })} />
            <Metric label={t('today.activeAgents')} value={activeAgents} subtitle={t(view.residents.length === 1 ? 'today.totalAgents.one' : 'today.totalAgents', { count: view.residents.length })} trend={observedActivity} onOpen={openPanel && (() => { openPanel('org-chart') })} />
            {automated !== undefined && <Metric label={t('automations.active')} value={automated.active}
              subtitle={t('automations.total', { count: automated.rows.length })} trend={observedRuns}
              onOpen={openPanel && (() => { openPanel('schedules') })} />}
          </dl>}
          <section className={css.block} data-span="2" aria-labelledby="home-decisions">
            <div className={css.sectionHead}>
              <IconCheckOutlineRegular size={16} />
              <div>
                <h2 id="home-decisions">{t('today.decisions')}</h2>
                {remaining > 0 && <p>{daySummary(t, remaining, activeAgents)}</p>}
              </div>
              {remaining > 0 && openPanel && <Button variant="ghost" size="sm" aria-label={t('page.openInbox')} onClick={() => { openPanel('inbox') }}>{t('page.inbox')}<IconChevronRightOutlineRegular size={12} /></Button>}
            </div>
            {remaining === 0 ? <EmptyState compact illustration="inbox-zero" title={t('today.inboxEmpty')} body={t('today.inboxEmptyBody')} /> :
              <ul className={css.list}>{awaiting.slice(0, 4).map(item =>
                <AwaitingRow key={item.id} item={item} day={view.generatedAt} locale={locale} t={t}
                  disabled={readOnly || pending !== undefined || load.refreshing} decide={inbox === undefined ? undefined : decide}
                  open={openInboxItem === undefined ? undefined : () => { openInboxItem(item.id) }}
                  openInbox={openPanel === undefined ? undefined : () => { openPanel('inbox') }} />)}</ul>}
            {remaining > Math.min(awaiting.length, 4) && <p className={css.more}>{t('today.awaitingMore', { count: remaining - Math.min(awaiting.length, 4) })}</p>}
          </section>
          <section className={css.block} data-span="2" aria-labelledby="home-plan">
            <div className={css.sectionHead}>
              <IconSparkleRegular size={16} />
              <div><h2 id="home-plan">{t('today.plan')}</h2><p>{t(blocks.length + dueTasks.length === 1 ? 'today.planCount.one' : 'today.planCount',
                { count: blocks.length + dueTasks.length })}</p></div>
              {openPanel && <Button variant="ghost" size="sm" onClick={() => { openPanel('planner') }}>{t('today.openPlan')}<IconChevronRightOutlineRegular size={12} /></Button>}
            </div>
            {brief && <div className={css.brief} role="region" aria-labelledby="home-brief">
              <div className={css.briefHeading}><IconSparkleRegular size={14} /><h3 id="home-brief">{t('brief.title')}</h3></div>
              <p className={css.briefTitle}>
                {brief.unread && <span className={css.unread} role="img" aria-label={t('brief.unread')} />}
                {openInboxItem ? <button type="button" className={css.taskTitle} onClick={() => { openInboxItem(brief.id) }}>{brief.title}</button> : brief.title}
              </p>
              <p className={css.briefTime}>{t('brief.posted', { time: formatTime(brief.createdAt, view.generatedAt, locale) })}</p>
              <p className={css.body}>{brief.body}</p>
            </div>}
            {blocks.length + dueTasks.length === 0 ? <EmptyState compact illustration="tasks" title={t('today.planEmpty')} body={t('today.planEmptyBody')} /> :
              <ol className={css.timeline}>
                {blocks.map((block, index) => {
                  const start = Date.parse(block.start)
                  const taskId = block.taskId
                  const open = taskId === undefined || openTaskPeek === undefined ? undefined : () => { openTaskPeek(taskId) }
                  return <li className={css.timelineItem} key={block.id} data-kind={block.kind}
                    data-past={Date.parse(block.end) < view.generatedAt || undefined}>
                    {index === upcoming && <span className={css.nowMark} role="separator" aria-label={t('today.now')}><i />{t('today.now')}</span>}
                    <time className={css.time} dateTime={block.start}>{formatTime(start, view.generatedAt, locale)}</time>
                    <span className={css.rail} />
                    <div className={css.rowContent}>
                      {open ? <button type="button" className={css.taskTitle} onClick={open}>{block.title}</button> : <span className={css.title}>{block.title}</span>}
                      <p className={css.sub}>{t('today.planRange', { start: formatTime(start, view.generatedAt, locale), end: formatTime(Date.parse(block.end), view.generatedAt, locale) })}</p>
                    </div>
                  </li>
                })}
                {dueTasks.map(task => <TaskRow key={task.id} task={task} day={view.generatedAt}
                  locale={locale} t={t} open={openTaskPeek && (() => { openTaskPeek(task.id) })} />)}
              </ol>}
            {proposals > 0 && openPanel && <Button variant="ghost" size="sm" className={css.proposals} onClick={() => { openPanel('planner') }}>
              <IconSparkleRegular size={14} />{t(proposals === 1 ? 'today.proposals.one' : 'today.proposals', { count: proposals })}
            </Button>}
          </section>
          <section className={css.block} data-span="2" aria-labelledby="home-agents">
            <div className={css.sectionHead}>
              <IconSparkleRegular size={16} />
              <div><h2 id="home-agents">{t('agents.title')}</h2></div>
              <span className={css.live}><i />{t('agents.live')}</span>
            </div>
            {view.residents.length === 0
              ? <EmptyState compact illustration="agents" title={t('agents.empty')} body={t('agents.emptyBody')} />
              : <ul className={css.list}>{view.residents.map(resident =>
                <ResidentRow key={resident.id} resident={resident} locale={locale} t={t} />)}</ul>}
          </section>
          {objectives !== undefined && <section className={css.block} aria-labelledby="home-goals">
            <div className={css.sectionHead}><div><h2 id="home-goals">{t('goals.title')}</h2></div>
              {openPanel && <Tooltip label={t('goals.open')}><Button variant="ghost" size="sm" aria-label={t('goals.open')} onClick={() => { openPanel('goals') }}><IconChevronRightOutlineRegular size={14} /></Button></Tooltip>}
            </div>
            {objectives.length === 0 ? <EmptyState compact illustration="goals" title={t('goals.empty')} body={t('goals.emptyBody')} /> :
              <GoalSummary goals={objectives} t={t} />}
          </section>}
          {automated !== undefined && <section className={css.block} aria-labelledby="home-automations">
            <div className={css.sectionHead}><div><h2 id="home-automations">{t('automations.title')}</h2></div>
              {openPanel && <Tooltip label={t('automations.open')}><Button variant="ghost" size="sm" aria-label={t('automations.open')} onClick={() => { openPanel('schedules') }}><IconChevronRightOutlineRegular size={14} /></Button></Tooltip>}
            </div>
            {automated.rows.length === 0
              ? <EmptyState compact illustration="automations" title={t('automations.empty')} body={t('automations.emptyBody')} />
              : <ul className={css.list}>{automated.rows.slice(0, 4).map(row =>
                <li key={row.id} className={css.automation} data-active={row.active}>
                  <span className={css.title} title={row.name}>{row.name}</span>
                  <span className={css.sub}>{automationWhen(row, view.generatedAt, locale, t)}</span>
                </li>)}</ul>}
          </section>}
          {spend.some(day => day.value > 0) && <section className={css.cost} aria-labelledby="home-cost">
            <div className={css.sectionHead}>
              <div><h2 id="home-cost">{t('cost.title')}</h2><p>{t('cost.period')}</p></div>
              <span>{formatUsd(spend.reduce((total, day) => total + day.value, 0), locale)}</span>
              {openPanel && <Button variant="ghost" size="sm" onClick={() => { openPanel('dashboards') }}>{t('cost.open')}</Button>}
            </div>
            <Trend values={spend.map(day => day.value)} />
            <ul className={css.costLabels}>{spend.map(day => <li key={day.at}>
              <time dateTime={new Date(day.at).toISOString()}>{new Date(day.at).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' })}</time>
              <span>{formatUsd(day.value, locale)}</span>
            </li>)}</ul>
          </section>}
        </div>
      </div>
    </article>
  )
}

function automationWhen(row: HomeAutomationRow, day: number, locale: string | undefined, t: HomeTranslate): string {
  const time = row.at === undefined ? '' : formatTime(row.at, day, locale)
  return t(`automations.when.${row.state}`, { time })
}

function TaskRow({ task, day, locale, t, open }: {
  readonly task: HomeDueTask
  readonly day: number
  readonly locale: string | undefined
  readonly t: HomeTranslate
  readonly open?: (() => void) | undefined
}): ReactNode {
  const when = task.dateOnly ? formatDueDay(task.dueAt, locale) : formatTime(task.dueAt, day, locale)
  const time = t('today.due', { time: when })
  return (
    <li className={css.timelineItem} data-overdue={task.overdue || undefined}>
      <time className={css.time} dateTime={new Date(task.dueAt).toISOString()}>{when}</time>
      <span className={css.rail} />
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

function AwaitingRow({ item, day, locale, t, disabled, decide, open, openInbox }: {
  readonly item: HomeAwaitingItem
  readonly day: number
  readonly locale: string | undefined
  readonly t: HomeTranslate
  readonly disabled: boolean
  readonly decide: ((id: string, result: 'approved' | 'rejected') => Promise<void>) | undefined
  readonly open: (() => void) | undefined
  /** Fallback route to the Inbox page when the item cannot be opened directly. */
  readonly openInbox: (() => void) | undefined
}): ReactNode {
  const review = open ?? openInbox
  const limit = authorityKey(item.authority)
  return (
    <li className={css.row}>
      <span className={css.needIcon}><IconArchiveCheckOutlineRegular size={16} /></span>
      <div className={css.rowContent}>
        {open ? <button className={css.taskTitle} type="button" onClick={open}>{item.title}</button> : <p className={css.title}>{item.title}</p>}
        <p className={css.sub}>
          <span>{t(`kind.${item.kind}`)}</span>
          <span>{t('today.awaitingFrom', { from: item.from })}</span>
          <span>{formatTime(item.createdAt, day, locale)}</span>
          {item.runsToolCall && review === undefined && <span>{t('today.reviewInInbox')}</span>}
        </p>
        {limit !== undefined && <p className={css.sub}>{t(limit)}</p>}
      </div>
      <Avatar kind={item.fromAgent ? 'agent' : 'human'} name={item.from} size={24} />
      {(decide || open || (item.runsToolCall && review)) && <div className={css.actions}>
        {item.runsToolCall && review && <Button variant="ghost" size="sm" onClick={review}>{t('today.reviewCall')}</Button>}
        {decide && <>
          {!item.runsToolCall && <Button variant="ghost" size="sm" disabled={disabled || !permits(item, 'approved')}
            icon={<IconCheckOutlineRegular size={14} />}
            onClick={() => { void decide(item.id, 'approved') }}>{t('today.approve')}</Button>}
          <Button variant="ghost" size="sm" disabled={disabled || !permits(item, 'rejected')}
            onClick={() => { void decide(item.id, 'rejected') }}>{t('today.reject')}</Button>
        </>}
        {open && <Tooltip label={t('today.details')} side="bottom">
          <Button variant="ghost" size="sm" className={css.iconButton} aria-label={t('today.detailsFor', { title: item.title })} onClick={open}>
            <IconChevronRightOutlineRegular size={14} />
          </Button>
        </Tooltip>}
      </div>}
    </li>
  )
}

type ResidentRowProps = {
  readonly resident: HomeResident
  readonly locale: string | undefined
  readonly t: HomeTranslate
}

function ResidentRow({ resident, locale, t }: ResidentRowProps): ReactNode {
  return (
    <li className={css.person}>
      <Avatar kind="agent" name={resident.name} size={32} status={resident.heartbeat === 'running' ? 'running' : resident.heartbeat === 'warning' ? 'needs-you' : 'online'} />
      <p className={css.title}>
        <span>{resident.name}</span>
        <span className={css.role}>{resident.role}</span>
      </p>
      <span className={css.status} data-heartbeat={resident.heartbeat}>
        <StateDot state={DOT[resident.heartbeat]} />
        <span>{resident.warning === undefined ? t(`agents.heartbeat.${resident.heartbeat}`) : t(`agents.warning.${resident.warning}`)}</span>
      </span>
      <Budget resident={resident} locale={locale} t={t} />
    </li>
  )
}

function Metric({ label, icon, value, subtitle, onOpen, trend }: {
  readonly label: string
  readonly icon?: ReactNode
  readonly value: number | string
  readonly subtitle: ReactNode
  readonly trend?: readonly number[] | undefined
  readonly onOpen: (() => void) | undefined
}): ReactNode {
  return <div className={css.metric}>
    <dt>{icon}{onOpen ? <button type="button" className={css.metricLink} onClick={onOpen}>{label}</button> : label}</dt>
    <dd>{value}</dd>
    <dd className={css.metricSub}>{subtitle}</dd>
    {trend !== undefined && trend.length > 1 && <dd className={css.metricTrend}><Trend values={trend} /></dd>}
  </div>
}

function countsOnDays(instants: readonly number[], anchor: Date, offset: number, days: number): readonly number[] {
  const day = new Date(anchor)
  day.setDate(day.getDate() + offset)
  return Array.from({ length: days }, () => {
    const start = day.getTime()
    day.setDate(day.getDate() + 1)
    const end = day.getTime()
    return instants.filter(instant => instant >= start && instant < end).length
  })
}

function Trend({ values }: { readonly values: readonly number[] }): ReactNode {
  const area = useId()
  const max = Math.max(1, ...values)
  const points = values.map((value, index) => ({
    x: 3 + index / Math.max(1, values.length - 1) * 194,
    y: 35 - value / max * 30,
  }))
  const first = points[0]
  const last = points.at(-1)
  /* v8 ignore next -- both callers pass at least one value; the check narrows the array reads. */
  if (first === undefined || last === undefined) return null
  const curve = points.reduce((path, point, index) => {
    const previous = points[index - 1]
    if (previous === undefined) return `M${point.x} ${point.y}`
    const middle = (point.x + previous.x) / 2
    return `${path} C${middle} ${previous.y} ${middle} ${point.y} ${point.x} ${point.y}`
  }, '')
  return <svg className={css.trend} viewBox="0 0 200 38" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id={area} x2="0" y2="1">
      <stop offset="0" stopColor="currentColor" stopOpacity="0.25" />
      <stop offset="1" stopColor="currentColor" stopOpacity="0.01" />
    </linearGradient></defs>
    <path fill={`url(#${area})`} d={`${curve} L${last.x} 38 L${first.x} 38 Z`} />
    <path className={css.trendStroke} d={curve} vectorEffect="non-scaling-stroke" />
    <circle cx={last.x} cy={last.y} r="2.5" vectorEffect="non-scaling-stroke" />
  </svg>
}

function GoalSummary({ goals, t }: { readonly goals: readonly HomeGoal[]; readonly t: HomeTranslate }): ReactNode {
  const percent = Math.round(goals.reduce((total, goal) => total + goal.progress, 0) / goals.length * 100)
  return <div className={css.goalSummary}>
    <div className={css.goalRing} style={{ '--goal-progress': `${percent}%` } as CSSProperties}>
      <div><strong>{percent}%</strong><span>{t('goals.average')}</span></div>
    </div>
    <ul className={css.goalList}>{goals.slice(0, 3).map(goal => <li key={goal.id}>
      <span>{goal.title}</span><span>{Math.round(goal.progress * 100)}%</span>
    </li>)}</ul>
  </div>
}

function Budget({ resident, locale, t }: ResidentRowProps): ReactNode {
  const bar = budgetBar(resident.budget)
  const spent = formatAmount(resident.budget.spentUsd, locale)
  if (bar.kind !== 'limited') {
    return (
      <span className={css.amount}>
        {bar.kind === 'tokens' ? t('budget.tokens', { limit: formatAmount(bar.limit, locale) }) : t('budget.usedOnly', { spent })}
      </span>
    )
  }
  const used = t('budget.used', { spent, limit: formatAmount(bar.limit, locale) })
  return <BudgetMeter percent={bar.percent} over={bar.over} label={t('budget.label')} text={used} classes={css} fillProperty="--home-budget" />
}
