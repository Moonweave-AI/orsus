import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  Avatar, Button, Card, EmptyState, ListRow, PageFrame, Select, Skeleton, StatusChip, Toast, Tooltip,
  IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  type StatusChipStatus,
} from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { bindHomeCapture, bindHomeUndo, type UiHomeCaptureTask } from './capture.ts'
import { FirstRunChecklist } from './FirstRunChecklist.tsx'
import css from './Home.module.css'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import type { PlannerPort } from '../planner/port.ts'
import type { PlannerBlock } from '../planner/types.ts'
import type { InboxPort } from '../inbox/port.ts'
import { authorityKey } from '../inbox/model.ts'
import { plainKey } from '../inbox/risk.ts'
import { permits } from '../inbox/sections.ts'
import {
  dueWork, failureMessage, formatAgo, formatDay, formatDueDay, formatTime, sinceLeft,
  type FailureMessage, type HomeDueTask, type HomeTranslate,
} from './model.ts'
import type { HomePort } from './port.ts'
import type {
  HomeAttentionReason, HomeAttentionTask, HomeAwaitingItem, HomeCaptureChoices, HomeCaptureResult, HomeSetupProgress,
  HomeUndoCaptureRequest, HomeUndoCaptureResult, HomeView,
} from './types.ts'
import { readLastVisit, writeLastVisit } from './visit.ts'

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
  /** Open the Space question mode when it is mounted. */
  readonly ask?: (() => void) | undefined
  /** Create and open a task draft in the active Space. */
  readonly newTask?: ((title?: string) => Promise<boolean>) | undefined
  /** Preview a task in the side peek. */
  readonly openTaskPeek?: ((pageId: string) => void) | undefined
  /** Open the Inbox page. */
  readonly openInbox?: (() => void) | undefined
  /** Open the calendar of tasks inside Projects and tasks, when that page is registered. */
  readonly openCalendar?: (() => void) | undefined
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

const INBOX_PROJECT = '__inbox'
const UNASSIGNED = '__none'
const NEEDS_LIMIT = 5

/**
 * Show what needs the member now and what is on today, and record tasks.
 * The first load shows skeleton rows. Refresh failures leave the content available.
 * @param props - the Remote port and the translator.
 * @returns the page, a loading skeleton, or a retryable first-load error.
 */
export function Home({ port, planner, watchInbox, t, formatLocale, accessSignal, ...actions }: HomeProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [calendar, setCalendar] = useState<readonly PlannerBlock[]>()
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
    void planner?.listBlocks?.(signal).then((result) => { if (!signal.aborted && result.ok) setCalendar(result.value) })
    return () => { controller.abort(); supplementalRead.current = undefined }
  }, [planner, attempt, accessSignal])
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
        <PageFrame title={t('page.title')}><div className={css.loading} role="status" aria-label={t('page.loading')}>
          <Skeleton height={56} radius={12} />
          <Skeleton height={160} radius={12} />
          <Skeleton height={160} radius={12} />
        </div></PageFrame>
      </div>
    )
  }
  if (load.status === 'failed') {
    return (
      <article className={css.page}>
        <PageFrame title={t('page.title')}>
          <div className={css.failureBlock} role="alert">
            <EmptyState illustration="error" title={t(load.message.key)}
              primary={<Button variant="accent" size="sm" onClick={reload} disabled={load.refreshing}>{t('page.retry')}</Button>} />
          </div>
        </PageFrame>
      </article>
    )
  }
  return (
    <Loaded load={load} calendar={calendar} locale={locale}
      t={t} reload={reload} captureTask={bindHomeCapture(port, t)} undo={bindHomeUndo(port)} accessSignal={accessSignal}
      setChecklist={setChecklist} savingChecklist={savingChecklist} checklistFailed={checklistFailed} {...actions} />
  )
}

function Loaded({
  load, calendar, locale, t, reload, accessSignal, newTask, captureTask, openInbox, openCalendar, openInboxItem, onInboxChanged,
  openTaskPeek, inbox, ask, setupActions, undo, setChecklist, savingChecklist, checklistFailed,
}: Omit<HomeInjected, 'port' | 'formatLocale' | 'watchInbox' | 'planner'> & {
  readonly load: Ready
  readonly calendar: readonly PlannerBlock[] | undefined
  readonly locale: string | undefined
  readonly t: HomeTranslate
  readonly reload: () => void
  readonly captureTask: UiHomeCaptureTask | undefined
  readonly undo: ((request: HomeUndoCaptureRequest) => Promise<HomeUndoCaptureResult | undefined>) | undefined
  readonly setChecklist: ((dismissed: boolean) => Promise<void>) | undefined
  readonly savingChecklist: boolean
  readonly checklistFailed: boolean
  readonly accessSignal: AbortSignal | undefined
}): ReactNode {
  const { view } = load
  const readOnly = accessSignal?.aborted === true
  const hour = new Date(view.generatedAt).getHours()
  const viewer = view.viewerName?.trim().split(/\s+/u)[0]
  const greeting = viewer ? t(hour < 12 ? 'today.morning' : hour < 18 ? 'today.afternoon' : 'today.evening', { name: viewer }) : t('page.title')
  const capture = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [project, setProject] = useState(INBOX_PROJECT)
  const [assignee, setAssignee] = useState(UNASSIGNED)
  const [dueDraft, setDueDraft] = useState('')
  const [undoState, setUndoState] = useState<'idle' | 'busy' | 'undone' | 'changed' | 'failed'>('idle')
  const [creating, setCreating] = useState(false)
  const [captured, setCaptured] = useState<HomeCaptureResult & { title: string }>()
  const captureRequest = useRef<AbortController>()
  const captureAttempt = useRef<{ title: string; requestId: string; project: string; assignee: string; due: string }>()
  const canCapture = captureTask !== undefined || newTask !== undefined
  const [createFailed, setCreateFailed] = useState(false)
  const [emptyCapture, setEmptyCapture] = useState(false)
  const [pending, setPending] = useState<string>()
  const [decisionFailed, setDecisionFailed] = useState(false)
  const decision = useRef<AbortController | undefined>(undefined)
  const [settled, setSettled] = useState<readonly string[]>([])
  const [awayDismissed, setAwayDismissed] = useState(false)
  const lastVisit = useRef(readLastVisit(view.visitKey))
  const away = awayDismissed ? undefined : sinceLeft(view, lastVisit.current)
  const awaiting = view.awaiting.filter(item => !settled.includes(item.id))
  const due = dueWork(view.due, view.generatedAt)
  const calendarDate = new Date(view.generatedAt)
  calendarDate.setHours(0, 0, 0, 0)
  const nextDate = new Date(calendarDate)
  nextDate.setDate(nextDate.getDate() + 1)
  const blocks = calendar?.filter(block => block.kind !== 'proposal' && Date.parse(block.start) < nextDate.getTime()
    && Date.parse(block.end) > calendarDate.getTime()) ?? []
  const plannedTaskIds = new Set(blocks.flatMap(block => block.taskId === undefined ? [] : [block.taskId]))
  const dueTasks = due.tasks.filter(task => !plannedTaskIds.has(task.id))
  const todayCount = blocks.length + dueTasks.length
  const setup = view.setup !== undefined && Object.values(view.setup).some(done => !done)
  const remainingDecisions = Math.max(0, view.awaitingTotal - (view.awaiting.length - awaiting.length))
  const needsTotal = remainingDecisions + view.attentionTotal
  const listed = [
    ...awaiting.map(item => ({ kind: 'decision' as const, item })),
    ...view.attention.map(item => ({ kind: 'task' as const, item })),
  ].slice(0, NEEDS_LIMIT)

  useEffect(() => {
    const key = view.visitKey
    const leave = (): void => { writeLastVisit(key, Date.now()) }
    window.addEventListener('pagehide', leave)
    return () => { window.removeEventListener('pagehide', leave); leave() }
  }, [view.visitKey])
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
      const previous = captureAttempt.current
      const request = previous?.title === title && previous.project === project && previous.assignee === assignee
        && previous.due === dueDraft ? previous : { title, project, assignee, due: dueDraft, requestId: randomUUID() }
      captureAttempt.current = request
      const person = view.captureChoices.people.some(choice => choice.id === assignee)
      const result = await captureTask({
        title, requestId: request.requestId,
        ...(project === INBOX_PROJECT ? {} : { projectId: project }),
        ...(dueDraft === '' ? {} : { due: `${dueDraft}T00:00:00.000Z` }),
        ...(assignee === UNASSIGNED ? {} : { assignee: { kind: person ? 'person' as const : 'agent' as const, id: assignee } }),
      }, signal)
      if (signal.aborted) return
      if (result !== undefined) {
        captureAttempt.current = undefined
        setDraft('')
        setDueDraft('')
        setUndoState('idle')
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

  async function undoCapture(done: HomeCaptureResult & { title: string }): Promise<void> {
    if (undo === undefined || done.revision === undefined || undoState === 'busy') return
    setUndoState('busy')
    try {
      const result = await undo({ id: done.id, revision: done.revision })
      setUndoState(result === undefined ? 'failed' : result.outcome)
      if (result?.outcome === 'undone') reload()
    } catch {
      setUndoState('failed')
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

  const summary = needsTotal === 0 ? t('today.empty')
    : t('today.summary', { needs: t(needsTotal === 1 ? 'needs.count.one' : 'needs.count', { count: needsTotal }), today: t(todayCount === 1 ? 'today.count.one' : 'today.count', { count: todayCount }) })
  return (
    <article className={css.page} aria-label={greeting}>
      <PageFrame
        title={greeting}
        subtitle={<><span className={css.date}>{formatDay(view.generatedAt, locale)}</span> · {summary}</>}
        actions={<Tooltip label={t('page.refresh')} side="bottom">
          <Button variant="ghost" size="sm" aria-label={t('page.refresh')} onClick={reload} disabled={readOnly || load.refreshing || pending !== undefined}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>}>
        {load.failure !== undefined && <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={readOnly || load.refreshing}>{t('page.retry')}</Button>
        </div>}
        {canCapture && <CaptureForm
          t={t} draft={draft} setDraft={setDraft} inputRef={capture} disabled={readOnly || creating} invalid={emptyCapture}
          choices={captureTask === undefined ? undefined : view.captureChoices} project={project} setProject={setProject}
          assignee={assignee} setAssignee={setAssignee} due={dueDraft} setDue={setDueDraft} ask={ask} placeholder={t(captureTask === undefined ? 'capture.placeholder' : 'capture.placeholderInbox')}
          onSubmit={() => {
            const title = draft.trim()
            if (title === '') { setEmptyCapture(true); capture.current?.focus() } else void create(title)
          }}
          clearInvalid={() => { setEmptyCapture(false) }} />}
        {captured && <Toast key={captured.id} tone="success" holdMs={8000}
          text={t(undoState === 'undone' ? 'capture.undone' : undoState === 'changed' ? 'capture.undoChanged' : 'capture.confirmation', { title: captured.title })}
          actions={[
            ...(openTaskPeek === undefined || undoState === 'undone' ? [] : [{ label: t('capture.open'), prefix: ' ', onClick: () => { openTaskPeek(captured.id); setCaptured(undefined) } }]),
            ...(undo === undefined || captured.revision === undefined || undoState !== 'idle' ? [] : [{ label: t('capture.undo'), prefix: ' ', onClick: () => { void undoCapture(captured) } }]),
          ]} onDone={() => { setCaptured(undefined) }} />}
        {undoState === 'failed' && <p className={css.failure} role="alert">{t('capture.undoFailed')}</p>}
        {createFailed && <p className={css.failure} role="alert">{t('error.create')}</p>}
        {decisionFailed && <p className={css.failure} role="alert">{t('error.decide')}</p>}
        {away !== undefined && <Card as="section" title={t('away.title', { time: formatAgo(away.since, view.generatedAt, locale) })} padding="sm"
          actions={<Button size="sm" variant="ghost" onClick={() => { setAwayDismissed(true) }}>{t('away.dismiss')}</Button>}>
          <p className={css.away}>
            {away.decisions > 0 && <span>{t(away.decisions === 1 ? 'away.decisions.one' : 'away.decisions', { count: away.decisions })}</span>}
            {away.brief !== undefined && (openInboxItem === undefined
              ? <span>{t('away.brief', { title: away.brief.title })}</span>
              : <button type="button" className={css.link} onClick={() => { if (away.brief) openInboxItem(away.brief.id) }}>{t('away.brief', { title: away.brief.title })}</button>)}
          </p>
        </Card>}
        {setup && (view.checklistDismissed === true
          ? setChecklist !== undefined && <Button className={css.checklistToggle} size="sm" disabled={savingChecklist}
            onClick={() => { void setChecklist(false) }}>
            {t('firstRun.show')}
          </Button>
          : <FirstRunChecklist
            t={t} space={view.spaceName} saving={savingChecklist}
            onDismiss={setChecklist === undefined ? undefined : () => { void setChecklist(true) }}
            steps={(['invite', 'folder', 'project', 'agent', 'task'] as const).map(id => ({
              id,
              done: view.setup?.[id] === true,
              onSelect: id === 'task' ? canCapture ? focusCapture : undefined : setupActions?.[id],
            }))} />
        )}
        {checklistFailed && <p className={css.failure} role="alert">{t('firstRun.saveFailed')}</p>}
        <section className={css.block} aria-labelledby="home-needs">
          <div className={css.sectionHead}>
            <h2 id="home-needs">{t('needs.title')}</h2>
            {needsTotal > 0 && <span className={css.count}>{needsTotal}</span>}
            {needsTotal > 0 && openInbox && <Button variant="ghost" size="sm" aria-label={t('page.openInbox')} onClick={openInbox}>{t('page.inbox')}<IconChevronRightOutlineRegular size={12} /></Button>}
          </div>
          {needsTotal === 0 ? <EmptyState compact illustration="inbox-zero" title={t('needs.empty')} body={t('needs.emptyBody')} /> :
            <ul className={css.list}>{listed.map(entry => entry.kind === 'decision'
              ? <DecisionRow key={entry.item.id} item={entry.item} day={view.generatedAt} locale={locale} t={t}
                disabled={readOnly || pending !== undefined || load.refreshing} decide={inbox === undefined ? undefined : decide}
                open={openInboxItem === undefined ? undefined : () => { openInboxItem(entry.item.id) }} openInbox={openInbox} />
              : <TaskNeedRow key={entry.item.id} task={entry.item} t={t}
                open={openTaskPeek && (() => { openTaskPeek(entry.item.id) })} />)}</ul>}
          {needsTotal > listed.length && <p className={css.more}>{t('needs.more', { count: needsTotal - listed.length })}</p>}
        </section>
        <section className={css.block} aria-labelledby="home-today">
          <div className={css.sectionHead}>
            <h2 id="home-today">{t('today.title')}</h2>
            {todayCount > 0 && <span className={css.count}>{todayCount}</span>}
            {openCalendar && <Button variant="ghost" size="sm" onClick={openCalendar}>{t('today.openCalendar')}<IconChevronRightOutlineRegular size={12} /></Button>}
          </div>
          {todayCount === 0 ? <EmptyState compact illustration="tasks" title={t('today.planEmpty')} body={t('today.planEmptyBody')} /> :
            <ol className={css.timeline}>
              {blocks.map((block) => {
                const start = Date.parse(block.start)
                const taskId = block.taskId
                const open = taskId === undefined || openTaskPeek === undefined ? undefined : () => { openTaskPeek(taskId) }
                return <li key={block.id} className={css.timelineItem} data-past={Date.parse(block.end) < view.generatedAt || undefined}>
                  <time className={css.time} dateTime={block.start}>{formatTime(start, view.generatedAt, locale)}</time>
                  <div className={css.rowContent}>
                    {open ? <button type="button" className={css.link} onClick={open}>{block.title}</button> : <span className={css.title}>{block.title}</span>}
                    <p className={css.sub}>{t('today.planRange', { start: formatTime(start, view.generatedAt, locale), end: formatTime(Date.parse(block.end), view.generatedAt, locale) })}</p>
                  </div>
                </li>
              })}
              {dueTasks.map(task => <TaskRow key={task.id} task={task} day={view.generatedAt}
                locale={locale} t={t} open={openTaskPeek && (() => { openTaskPeek(task.id) })} />)}
            </ol>}
        </section>
      </PageFrame>
    </article>
  )
}

function CaptureForm({
  t, draft, setDraft, inputRef, disabled, invalid, choices, project, setProject, assignee, setAssignee, due, setDue, ask, placeholder,
  onSubmit, clearInvalid,
}: {
  readonly t: HomeTranslate
  readonly draft: string
  readonly setDraft: (value: string) => void
  readonly inputRef: RefObject<HTMLInputElement>
  readonly disabled: boolean
  readonly invalid: boolean
  readonly choices: HomeCaptureChoices | undefined
  readonly project: string
  readonly setProject: (value: string) => void
  readonly assignee: string
  readonly setAssignee: (value: string) => void
  readonly due: string
  readonly setDue: (value: string) => void
  readonly ask: (() => void) | undefined
  readonly placeholder: string
  readonly onSubmit: () => void
  readonly clearInvalid: () => void
}): ReactNode {
  const projects = [{ id: INBOX_PROJECT, label: t('capture.projectNone') }, ...(choices?.projects ?? []).map(item => ({ id: item.id, label: item.title }))]
  const assignees = [
    { id: UNASSIGNED, label: t('capture.assigneeNone') },
    ...(choices?.people ?? []).map(item => ({ id: item.id, label: item.name })),
    ...(choices?.agents ?? []).map(item => ({
      id: item.id,
      label: item.role === undefined ? t('capture.agent', { name: item.name }) : t('capture.agentRole', { name: item.name, role: item.role }),
    })),
  ]
  return (
    <form role="search" aria-label={t('capture.label')} className={css.capture} data-invalid={invalid || undefined}
      onSubmit={(event) => { event.preventDefault(); onSubmit() }}>
      <span className={css.captureIcon} aria-hidden="true"><IconPlusOutlineRegular size={16} /></span>
      <input ref={inputRef} aria-label={t('capture.label')} placeholder={placeholder}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? 'home-capture-error' : undefined}
        value={draft} onChange={(event) => { setDraft(event.target.value); clearInvalid() }} disabled={disabled} />
      {choices !== undefined && projects.length > 1 && <Select options={projects} value={project} onChange={setProject}
        ariaLabel={t('capture.projectLabel')} placeholder={t('capture.projectNone')} disabled={disabled} />}
      {choices !== undefined && assignees.length > 1 && <Select options={assignees} value={assignee} onChange={setAssignee}
        ariaLabel={t('capture.assigneeLabel')} placeholder={t('capture.assigneeNone')} disabled={disabled} />}
      {choices !== undefined && <input type="date" className={css.dueInput} aria-label={t('capture.dueLabel')} value={due}
        onChange={(event) => { setDue(event.target.value) }} disabled={disabled} />}
      {ask && <Button size="sm" variant="ghost" aria-label={t('capture.askLabel')} onClick={ask} disabled={disabled}>
        {t('capture.ask')}<kbd>{t('capture.askKey')}</kbd>
      </Button>}
      <Button variant="accent" type="submit" disabled={disabled}>{t('capture.add')}</Button>
      {invalid && <p className={css.captureError} id="home-capture-error" role="alert">{t('capture.empty')}</p>}
    </form>
  )
}

const REASON_STATUS: Readonly<Record<HomeAttentionReason, StatusChipStatus>> = { review: 'needs-you', blocked: 'paused', failed: 'failed' }

function TaskNeedRow({ task, t, open }: {
  readonly task: HomeAttentionTask
  readonly t: HomeTranslate
  readonly open?: (() => void) | undefined
}): ReactNode {
  return <li><ListRow density="lg" title={task.title} onPress={open}
    meta={<StatusChip status={REASON_STATUS[task.reason]} label={t(`needs.${task.reason}`)} />}
    trailing={open && <IconChevronRightOutlineRegular size={14} />} /></li>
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
      <div className={css.rowContent}>
        {open ? <button className={css.link} type="button" onClick={open}>{task.title}</button>
          : <p className={css.title}>{task.title}</p>}
        <p className={css.sub}>
          <span>{t('kind.task')}</span>
          {task.overdue ? <span className={css.late}>{t('today.overdue')}</span> : null}
          <span className={task.overdue ? css.late : undefined}>{time}</span>
        </p>
      </div>
    </li>
  )
}

function DecisionRow({ item, day, locale, t, disabled, decide, open, openInbox }: {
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
  const plain = item.plain
  const title = plain?.autonomy === true
    ? t(`plain.${plainKey(plain)}`, { from: item.from, target: plain.call.target ?? '', tool: plain.toolName })
    : item.title
  return (
    <li className={css.row}>
      <Avatar kind={item.fromAgent ? 'agent' : 'human'} name={item.from} size={24} />
      <div className={css.rowContent}>
        {open ? <button className={css.link} type="button" onClick={open}>{title}</button> : <p className={css.title}>{title}</p>}
        <p className={css.sub}>
          <span>{t(`kind.${item.kind}`)}</span>
          {item.risk !== undefined && <span className={css.risk} data-risk={item.risk}>{t(`risk.${item.risk}`)}</span>}
          <span>{t('today.awaitingFrom', { from: item.from })}</span>
          <span>{formatTime(item.createdAt, day, locale)}</span>
          {item.runsToolCall && review === undefined && <span>{t('today.reviewInInbox')}</span>}
        </p>
        {limit !== undefined && <p className={css.sub}>{t(limit)}</p>}
      </div>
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
          <Button variant="ghost" size="sm" aria-label={t('today.detailsFor', { title })} onClick={open}>
            <IconChevronRightOutlineRegular size={14} />
          </Button>
        </Tooltip>}
      </div>}
    </li>
  )
}
