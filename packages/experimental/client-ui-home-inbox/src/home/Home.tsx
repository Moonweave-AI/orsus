import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Avatar, AvatarStack, Button, EmptyState, PageFrame, Skeleton, StateDot, Toast, Tooltip,
  IconArchiveCheckOutlineRegular, IconCheckOutlineRegular, IconChevronRightOutlineRegular,
  IconClockOutlineRegular, IconInfoOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSparkleRegular,
  type StateDotState,
} from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { bindHomeCapture, type UiHomeCaptureTask } from './capture.ts'
import { FirstRunChecklist } from './FirstRunChecklist.tsx'
import css from './Home.module.css'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import type { PlannerPort } from '../planner/port.ts'
import type { PlannerBlock } from '../planner/types.ts'
import type { HomeGoal, HomeGoalsPort, HomeRadar } from './supplements.ts'
import type { InboxPort } from '../inbox/port.ts'
import { budgetBar, failureMessage, formatAmount, formatDay, formatTime, formatUsd, type FailureMessage, type HomeTranslate } from './model.ts'
import type { HomePort, HomeSignalsPort } from './port.ts'
import type { HomeAwaitingItem, HomeCaptureResult, HomeDueTask, HomeResident, HomeSetupProgress, HomeView, ResidentHeartbeat } from './types.ts'

/** Port supplied by the registration owner. */
export interface HomeInjected {
  /** The `home` Remote namespace. */
  readonly port: HomePort
  /** Active UI locale for date, time and number formats. */
  readonly formatLocale?: FormatLocale | undefined
  /** Optional Inbox actions available on the same member connection. */
  readonly inbox?: InboxPort | undefined
  /** Optional signal radar on the same member connection. */
  readonly signals?: HomeSignalsPort | undefined
  /** List the signed-in member's Planner blocks. */
  readonly planner?: Pick<PlannerPort, 'listBlocks'> | undefined
  /** Read the Space's visible objectives. */
  readonly goals?: HomeGoalsPort | undefined
  /** Open the Space question mode when it is mounted. */
  readonly ask?: (() => void) | undefined
  /** Create and open a task draft in the active Space. */
  readonly newTask?: ((title?: string) => Promise<boolean>) | undefined
  /** Find a current navigation action for a readable task. */
  readonly taskLink?: ((id: string) => (() => void) | undefined) | undefined
  /** Open the captured task against its owning Space through authorized navigation. */
  readonly openTask?: ((spaceId: string, pageId: string, signal?: AbortSignal) => Promise<void>) | undefined
  /** Open the corresponding registered workspace panel. */
  readonly openPanel?: ((id: 'inbox' | 'planner' | 'signals' | 'goals' | 'workforce' | 'dashboards') => void) | undefined
  /** Start the corresponding Space setup action. */
  readonly setupActions?: Readonly<Partial<Record<Exclude<keyof HomeSetupProgress, 'task'>, () => void>>> | undefined
  /** Open the specified item in Inbox. */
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
export function Home({ port, signals, planner, goals, t, formatLocale, accessSignal, ...actions }: HomeProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [radar, setRadar] = useState<HomeRadar>()
  const [calendar, setCalendar] = useState<readonly PlannerBlock[]>()
  const [objectives, setObjectives] = useState<readonly HomeGoal[]>()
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
        setRadar(undefined)
        setCalendar(undefined)
        setObjectives(undefined)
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
      signals?.listStories({}, signal).then((result) => { if (!signal.aborted && result.ok) setRadar(result.value) }),
      planner?.listBlocks?.(signal).then((result) => { if (!signal.aborted && result.ok) setCalendar(result.value) }),
      goals?.getTree(signal).then((result) => { if (!signal.aborted && result.ok) setObjectives(result.value.roots) }),
    ]
    void Promise.allSettled(reads)
    return () => { controller.abort(); supplementalRead.current = undefined }
  }, [signals, planner, goals, attempt, accessSignal])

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
      if (signal.aborted || result === undefined) return
      if (!result.ok) { setChecklistFailed(true); return }
      const confirmed = result.value.dismissed
      activeRead.current?.abort()
      setLoad(current => current.status === 'ready'
        ? { ...current, view: { ...current.view, checklistDismissed: confirmed } }
        : current)
      reload()
    } catch {
      if (!signal.aborted) setChecklistFailed(true)
    } finally {
      if (checklistRequest.current === controller) checklistRequest.current = undefined
      if (!signal.aborted) setSavingChecklist(false)
    }
  }

  const setChecklist = port.setChecklistDismissed === undefined || accessSignal?.aborted === true ? undefined : submitChecklist

  if (load.status === 'loading') {
    return (
      <div className={css.page}>
        <div className={css.loading} role="status" aria-label={t('page.loading')}>
          <Skeleton height={56} radius={14} />
          <div className={css.skeletonMetrics}>{[0, 1, 2, 3].map(index => <Skeleton key={index} height={132} radius={12} />)}</div>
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
    <Loaded load={load} radar={radar} calendar={calendar} objectives={objectives} locale={locale}
      t={t} reload={reload} captureTask={bindHomeCapture(port, t)} accessSignal={accessSignal}
      setChecklist={setChecklist} savingChecklist={savingChecklist} checklistFailed={checklistFailed} {...actions} />
  )
}

function Loaded({
  load, radar, calendar, objectives, locale, t, reload, accessSignal, newTask, captureTask, openPanel, openInboxItem, onInboxChanged,
  taskLink, openTask, inbox, ask, setupActions, setChecklist, savingChecklist, checklistFailed,
}: Omit<HomeInjected, 'port' | 'signals' | 'formatLocale'> & {
  readonly load: Ready
  readonly radar: HomeRadar | undefined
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
  const [beginWithSetup] = useState(() => view.setup?.project === false && view.setup.task === false)
  const [showDashboard, setShowDashboard] = useState(false)
  const [draft, setDraft] = useState('')
  const [creating, setCreating] = useState(false)
  const [captured, setCaptured] = useState<HomeCaptureResult & { title: string }>()
  const [openCaptureFailed, setOpenCaptureFailed] = useState(false)
  const captureLink = captured === undefined ? undefined : taskLink?.(captured.id)
  const canOpenCapture = (captured?.spaceId !== undefined && openTask !== undefined) || captureLink !== undefined
  const captureRequest = useRef<AbortController>()
  const captureNavigation = useRef<AbortController>()
  const captureAttempt = useRef<{ title: string; requestId: string }>()
  const canCapture = captureTask !== undefined || newTask !== undefined
  const [createFailed, setCreateFailed] = useState(false)
  const [emptyCapture, setEmptyCapture] = useState(false)
  const [pending, setPending] = useState<string>()
  const [decisionFailed, setDecisionFailed] = useState(false)
  const decision = useRef<AbortController | undefined>(undefined)
  const [settled, setSettled] = useState<readonly string[]>([])
  const awaiting = view.awaiting.filter(item => !settled.includes(item.id))
  const overdue = view.dueTasks.filter(task => task.overdue).length
  const working = view.residents.filter(resident => resident.heartbeat === 'running')
  const activeAgents = working.length
  const newSignals = radar?.newToday
  const calendarDate = new Date(view.generatedAt)
  calendarDate.setHours(0, 0, 0, 0)
  const nextDate = new Date(calendarDate)
  nextDate.setDate(nextDate.getDate() + 1)
  const blocks = calendar?.filter(block => block.kind !== 'proposal' && Date.parse(block.start) < nextDate.getTime()
    && Date.parse(block.end) > calendarDate.getTime()) ?? []
  const upcoming = blocks.findIndex(block => Date.parse(block.end) >= view.generatedAt)
  const proposals = calendar?.filter(block => block.kind === 'proposal').length ?? 0
  const plannedTaskIds = new Set(blocks.flatMap(block => block.taskId === undefined ? [] : [block.taskId]))
  const dueTasks = view.dueTasks.filter(task => !plannedTaskIds.has(task.id))
  const setup = view.setup !== undefined && Object.values(view.setup).some(done => !done)
  const firstUse = beginWithSetup && !showDashboard && setup && view.checklistDismissed !== true
  const remaining = Math.max(0, view.awaitingTotal - (view.awaiting.length - awaiting.length))
  const dueCount = view.dueWeek?.total ?? view.dueTasks.length
  const populated = remaining > 0 || dueCount > 0 || view.residents.length > 0 || brief !== undefined
    || blocks.length > 0 || proposals > 0 || (objectives?.length ?? 0) > 0 || (radar?.stories?.length ?? 0) > 0
    || (newSignals ?? 0) > 0 || (view.setup !== undefined && Object.values(view.setup).some(Boolean))
  const observedNeeds = view.awaitingTotal === view.awaiting.length
    ? countsOnDays(awaiting.map(item => item.createdAt), calendarDate, -6, 7) : undefined
  const hostDayStart = activity?.days.at(-1)?.dayStart ?? calendarDate.getTime()
  const addedToday = view.awaitingToday === undefined ? observedNeeds?.at(-1) : Math.max(0, view.awaitingToday
    - view.awaiting.filter(item => settled.includes(item.id)
      && item.createdAt >= hostDayStart && item.createdAt <= view.generatedAt).length)
  const observedDue = view.dueWeek?.counts ?? countsOnDays(view.dueTasks.map(task => task.dueAt), calendarDate, -3, 7)
  const observedActivity = activity?.truncated ? undefined : activity?.days.map(day => day.activations)
  const observedSignals = radar?.stories === undefined || radar.truncated === true ? undefined
    : countsOnDays(radar.stories.map(story => story.firstSeen).filter(seenAt => seenAt <= view.generatedAt), calendarDate, -6, 7)
  const recentSignalStart = new Date(calendarDate)
  recentSignalStart.setDate(recentSignalStart.getDate() - 2)
  const recentSignalCount = observedSignals === undefined || radar?.since === undefined || radar.since > recentSignalStart.getTime()
    ? undefined : observedSignals.slice(-3).reduce((total, count) => total + count, 0)

  useEffect(() => () => { decision.current?.abort(); captureRequest.current?.abort(); captureNavigation.current?.abort() }, [])
  const focusCapture = useCallback(() => {
    if (firstUse) setShowDashboard(true)
    else capture.current?.focus()
  }, [firstUse])
  useLayoutEffect(() => { if (showDashboard) capture.current?.focus() }, [showDashboard])
  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent): void {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'j') return
      if (!canCapture || readOnly || event.defaultPrevented) return
      event.preventDefault()
      focusCapture()
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [canCapture, focusCapture, readOnly])

  async function create(title: string): Promise<void> {
    if (!canCapture || captureRequest.current !== undefined || accessSignal?.aborted === true) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    captureRequest.current = controller
    captureNavigation.current?.abort()
    setCreating(true)
    setCaptured(undefined)
    setOpenCaptureFailed(false)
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
      if (captureRequest.current === controller) captureRequest.current = undefined
      if (!signal.aborted) setCreating(false)
    }
  }

  async function openCapturedTask(): Promise<void> {
    if (captured === undefined || captureNavigation.current !== undefined || accessSignal?.aborted === true) return
    if (captured.spaceId === undefined || openTask === undefined) {
      captureLink?.()
      setCaptured(undefined)
      return
    }
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    captureNavigation.current = controller
    setOpenCaptureFailed(false)
    try {
      await openTask(captured.spaceId, captured.id, signal)
      if (!signal.aborted) setCaptured(current => current?.id === captured.id ? undefined : current)
    } catch {
      if (!signal.aborted) setOpenCaptureFailed(true)
    } finally {
      if (captureNavigation.current === controller) captureNavigation.current = undefined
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
    t={t} space={space} standalone={firstUse} saving={savingChecklist}
    onDismiss={setChecklist === undefined ? undefined : () => { void setChecklist(true) }}
    steps={(['invite', 'folder', 'project', 'agent', 'task'] as const).map(id => ({
      id,
      done: view.setup?.[id] === true,
      onSelect: id === 'task' ? canCapture ? focusCapture : undefined : setupActions?.[id],
    }))} />
  if (firstUse) return <article className={css.page} aria-label={greeting}>
    <PageFrame title={greeting} subtitle={t('firstRun.subtitle')} width="content">
      {load.failure !== undefined && <div className={css.notice}>
        <p className={css.failure} role="alert">{t(load.failure.key)}</p>
        <Button variant="outline" size="sm" onClick={reload} disabled={readOnly || load.refreshing}>{t('page.retry')}</Button>
      </div>}
      {checklist}
      {checklistFailed && <p className={css.failure} role="alert">{t('firstRun.saveFailed')}</p>}
      <div className={css.setupNotice}><IconInfoOutlineRegular size={16} aria-hidden="true" /><span>{t('firstRun.notice')}</span></div>
    </PageFrame>
  </article>

  return (
    <article className={css.page} aria-labelledby="home-day">
      <div className={css.column}>
        <header className={css.hero}>
          <div className={css.greeting}>
            <p className={css.date}>{day}</p>
            <h1 id="home-day">{greeting}</h1>
            <p className={css.intro}>{remaining === 0 && activeAgents === 0 ? t('today.empty')
              : t('today.summary', { decisions: remaining, running: activeAgents })}</p>
          </div>
          <div className={css.heroActions}>
            {setup && beginWithSetup && showDashboard && view.checklistDismissed !== true && <Button variant="ghost" size="sm" onClick={() => setShowDashboard(false)}>{t('firstRun.show')}</Button>}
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
          ? setChecklist !== undefined && <Button className={css.checklistToggle} size="sm" disabled={savingChecklist} onClick={() => {
            setShowDashboard(false)
            void setChecklist(false)
          }}>
            {t('firstRun.show')}
          </Button>
          : checklist
        )}
        {checklistFailed && <p className={css.failure} role="alert">{t('firstRun.saveFailed')}</p>}
        {captured && <Toast key={captured.id} tone="success" holdMs={8000} text={t('capture.confirmation', { title: captured.title })}
          {...(!canOpenCapture ? {} : {
            actions: [{ label: t('capture.open'), prefix: ' ', onClick: () => { void openCapturedTask() } }],
          })} onDone={() => setCaptured(undefined)} />}
        {createFailed && <p className={css.failure} role="alert">{t('error.create')}</p>}
        {openCaptureFailed && <p className={css.failure} role="alert">{t('capture.openFailed')}</p>}
        {decisionFailed && <p className={css.failure} role="alert">{t('error.decide')}</p>}
        {overdue > 0 && openPanel && <div className={css.overdueNotice}>
          <IconClockOutlineRegular size={16} />
          <span>{t('today.overdueNotice', { count: overdue })}</span>
          <Button size="sm" variant="ghost" onClick={() => openPanel('planner')}>{t('today.replan')}</Button>
        </div>}
        <div className={css.bento}>
          {populated && <dl className={css.facts} aria-label={t('today.metrics')}>
            <Metric label={t('today.decisions')} icon={<IconCheckOutlineRegular size={14} />} value={remaining} subtitle={
              <>{addedToday !== undefined && addedToday > 0 && <strong className={css.metricDelta}>{t('today.newNeeds', { count: addedToday })}</strong>} {t('today.needsPeriod')}</>
            } trend={observedNeeds} onOpen={openPanel && (() => openPanel('inbox'))} />
            <Metric label={t('today.tasks')} value={dueCount} subtitle={t(view.dueWeek === undefined ? 'today.duePeriod' : 'today.dueWeek')} trend={observedDue} onOpen={openPanel && (() => openPanel('planner'))} />
            <Metric label={t('today.activeAgents')} value={activeAgents} subtitle={t('today.totalAgents', { count: view.residents.length })} trend={observedActivity} onOpen={openPanel && (() => openPanel('workforce'))} />
            <Metric label={t('today.newSignals')} value={recentSignalCount ?? newSignals ?? t('today.metricUnavailable')} subtitle={t(recentSignalCount === undefined ? 'today.signalPeriod' : 'today.signalRecent')} trend={observedSignals} onOpen={openPanel && (() => openPanel('signals'))} />
          </dl>}
          <section className={css.block} data-span="2" aria-labelledby="home-decisions">
            <div className={css.sectionHead}>
              <IconCheckOutlineRegular size={16} />
              <div>
                <h2 id="home-decisions">{t('today.decisions')}</h2>
                {remaining > 0 && <p>{t('today.summary', { decisions: remaining, running: activeAgents })}</p>}
              </div>
              {remaining > 0 && openPanel && <Button variant="ghost" size="sm" aria-label={t('page.openInbox')} onClick={() => openPanel('inbox')}>{t('page.inbox')}<IconChevronRightOutlineRegular size={12} /></Button>}
            </div>
            {remaining === 0 ? <EmptyState compact illustration="inbox-zero" title={t('today.inboxEmpty')} body={t('today.inboxEmptyBody')} /> :
              <ul className={css.list}>{awaiting.slice(0, 4).map(item =>
                <AwaitingRow key={item.id} item={item} day={view.generatedAt} locale={locale} t={t}
                  disabled={readOnly || pending !== undefined || load.refreshing} decide={inbox === undefined ? undefined : decide}
                  open={openInboxItem === undefined ? undefined : () => openInboxItem(item.id)} />)}</ul>}
            {remaining > Math.min(awaiting.length, 4) && <p className={css.more}>{t('today.awaitingMore', { count: remaining - Math.min(awaiting.length, 4) })}</p>}
          </section>
          <section className={css.block} data-span="2" aria-labelledby="home-plan">
            <div className={css.sectionHead}>
              <IconSparkleRegular size={16} />
              <div><h2 id="home-plan">{t('today.plan')}</h2><p>{t('today.planCount', { count: blocks.length + dueTasks.length })}</p></div>
              {openPanel && <Button variant="ghost" size="sm" onClick={() => openPanel('planner')}>{t('today.openPlan')}<IconChevronRightOutlineRegular size={12} /></Button>}
            </div>
            {brief && <div className={css.brief} role="region" aria-labelledby="home-brief">
              <div className={css.briefHeading}><IconSparkleRegular size={14} /><h3 id="home-brief">{t('brief.title')}</h3></div>
              <p className={css.briefTitle}>
                {brief.unread && <span className={css.unread} role="img" aria-label={t('brief.unread')} />}
                {openInboxItem ? <button type="button" className={css.taskTitle} onClick={() => openInboxItem(brief.id)}>{brief.title}</button> : brief.title}
              </p>
              <p className={css.briefTime}>{t('brief.posted', { time: formatTime(brief.createdAt, view.generatedAt, locale) })}</p>
              <p className={css.body}>{brief.body}</p>
            </div>}
            {blocks.length + dueTasks.length === 0 ? <EmptyState compact illustration="tasks" title={t('today.planEmpty')} body={t('today.planEmptyBody')} /> :
              <ol className={css.timeline}>
                {blocks.map((block, index) => {
                  const start = Date.parse(block.start)
                  const open = block.taskId === undefined ? undefined : taskLink?.(block.taskId)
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
                  locale={locale} t={t} open={taskLink?.(task.id)} />)}
              </ol>}
            {proposals > 0 && openPanel && <Button variant="ghost" size="sm" className={css.proposals} onClick={() => openPanel('planner')}>
              <IconSparkleRegular size={14} />{t('today.proposals', { count: proposals })}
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
              {openPanel && <Tooltip label={t('goals.open')}><Button variant="ghost" size="sm" aria-label={t('goals.open')} onClick={() => openPanel('goals')}><IconChevronRightOutlineRegular size={14} /></Button></Tooltip>}
            </div>
            {objectives.length === 0 ? <EmptyState compact illustration="goals" title={t('goals.empty')} body={t('goals.emptyBody')} /> :
              <GoalSummary goals={objectives} t={t} />}
          </section>}
          {radar !== undefined && <section className={css.block} aria-labelledby="home-signals">
            <div className={css.sectionHead}><div><h2 id="home-signals">{t('signals.title')}</h2></div>
              {openPanel && <Tooltip label={t('signals.open')}><Button variant="ghost" size="sm" aria-label={t('signals.open')} onClick={() => openPanel('signals')}><IconChevronRightOutlineRegular size={14} /></Button></Tooltip>}
            </div>
            {!radar.stories?.length ? <EmptyState compact illustration="signals" title={t('signals.empty')} body={t('signals.emptyBody')} /> :
              <ul className={css.signalList}>{radar.stories.slice(0, 3).map(story => <li key={story.id}>
                <IconSparkleRegular size={14} />
                <div>{openPanel ? <button type="button" className={css.taskTitle} onClick={() => openPanel('signals')}>{story.title}</button> : story.title}
                  <p className={css.sub}>{story.sources[0]} {t('signals.relevance', { percent: Math.round(story.score.relevance * 100) })}</p></div>
              </li>)}</ul>}
          </section>}
          {spend.some(day => day.value > 0) && <section className={css.cost} aria-labelledby="home-cost">
            <div className={css.sectionHead}>
              <div><h2 id="home-cost">{t('cost.title')}</h2><p>{t('cost.period')}</p></div>
              <span>{formatUsd(spend.reduce((total, day) => total + day.value, 0), locale)}</span>
              {openPanel && <Button variant="ghost" size="sm" onClick={() => openPanel('dashboards')}>{t('cost.open')}</Button>}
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

function TaskRow({ task, day, locale, t, open }: {
  readonly task: HomeDueTask
  readonly day: number
  readonly locale: string | undefined
  readonly t: HomeTranslate
  readonly open?: (() => void) | undefined
}): ReactNode {
  const time = t('today.due', { time: formatTime(task.dueAt, day, locale) })
  return (
    <li className={css.timelineItem} data-overdue={task.overdue || undefined}>
      <time className={css.time} dateTime={new Date(task.dueAt).toISOString()}>{formatTime(task.dueAt, day, locale)}</time>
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

function AwaitingRow({ item, day, locale, t, disabled, decide, open }: {
  readonly item: HomeAwaitingItem
  readonly day: number
  readonly locale: string | undefined
  readonly t: HomeTranslate
  readonly disabled: boolean
  readonly decide: ((id: string, result: 'approved' | 'rejected') => Promise<void>) | undefined
  readonly open: (() => void) | undefined
}): ReactNode {
  return (
    <li className={css.row}>
      <span className={css.needIcon}><IconArchiveCheckOutlineRegular size={16} /></span>
      <div className={css.rowContent}>
        {open ? <button className={css.taskTitle} type="button" onClick={open}>{item.title}</button> : <p className={css.title}>{item.title}</p>}
        <p className={css.sub}>
          <span>{t(`kind.${item.kind}`)}</span>
          <span>{t('today.awaitingFrom', { from: item.from })}</span>
          <span>{formatTime(item.createdAt, day, locale)}</span>
        </p>
      </div>
      <Avatar kind={item.fromAgent ? 'agent' : 'human'} name={item.from} size={24} />
      {(decide || open) && <div className={css.actions}>
        {decide && <>
          <Button variant="ghost" size="sm" disabled={disabled} icon={<IconCheckOutlineRegular size={14} />}
            onClick={() => { void decide(item.id, 'approved') }}>{t('today.approve')}</Button>
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => { void decide(item.id, 'rejected') }}>{t('today.reject')}</Button>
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
