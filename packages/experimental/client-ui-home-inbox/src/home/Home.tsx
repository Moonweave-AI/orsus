import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  Avatar, Button, Card, EmptyState, ListRow, Menu, PageFrame, Select, Skeleton, StatusChip, Toast, Tooltip,
  IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconEllipsisOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconSettingsOutlineRegular, type MenuEntry,
  type StatusChipStatus,
} from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { bindHomeCapture, bindHomeDuplicate, bindHomeTaskUpdate, bindHomeUndo, type UiHomeCaptureTask } from './capture.ts'
import { CustomizeHome } from './CustomizeHome.tsx'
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
  dueWork, duePreset, failureMessage, formatAgo, formatDay, formatDueDay, formatTime, sinceLeft,
  type DuePreset, type FailureMessage, type HomeDueTask, type HomeTranslate,
} from './model.ts'
import type { HomePort } from './port.ts'
import type {
  HomeAttentionReason, HomeAttentionTask, HomeAwaitingItem, HomeCaptureChoices, HomeCaptureResult, HomeDuplicateResult,
  HomeSectionId, HomeSectionsRequest, HomeSetupProgress, HomeTaskChange, HomeTaskUpdateRequest, HomeTaskUpdateResult,
  HomeUndoCaptureRequest, HomeUndoCaptureResult, HomeView,
} from './types.ts'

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

/** Result of a row menu action, shown under the capture form. */
type RowNotice =
  | { readonly kind: 'done'; readonly text: string; readonly undo?: () => void }
  | { readonly kind: 'changed' | 'failed' }

const DUE_PRESETS = ['today', 'tomorrow', 'monday', 'none'] as const satisfies readonly DuePreset[]
const ADVANCE_TEXT = { start: 'row.started', submit: 'row.submitted', accept: 'row.accepted' } as const

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: FailureMessage; readonly refreshing: boolean }
  | Ready

const INBOX_PROJECT = '__inbox'
const UNASSIGNED = '__none'
const NEEDS_LIMIT = 5
/** Wait after the last keystroke before the Host looks for a duplicate title. */
const DUPLICATE_DELAY_MS = 300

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
  const markVisit = useCallback(() => {
    if (port.markVisit === undefined || accessSignal?.aborted === true) return
    void port.markVisit().then(undefined, () => {
      // The next visit's summary then starts from the older marker.
    })
  }, [port, accessSignal])
  const updateTask = useMemo(() => bindHomeTaskUpdate(port), [port])
  const findDuplicate = useMemo(() => bindHomeDuplicate(port), [port])
  const setLayout = port.setSections?.bind(port)
  const saveSections = setLayout === undefined || accessSignal?.aborted === true ? undefined
    : async (request: HomeSectionsRequest): Promise<boolean> => {
      const result = await setLayout(request, accessSignal)
      if (!result.ok) return false
      const stored = result.value
      setLoad(current => current.status === 'ready'
        ? { ...current, view: { ...current.view, sections: { ...current.view.sections, order: stored.order, hidden: stored.hidden } } }
        : current)
      return true
    }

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
      setChecklist={setChecklist} savingChecklist={savingChecklist} checklistFailed={checklistFailed}
      markVisit={markVisit} updateTask={updateTask} findDuplicate={findDuplicate} saveSections={saveSections} {...actions} />
  )
}

function Loaded({
  load, calendar, locale, t, reload, accessSignal, newTask, captureTask, openInbox, openCalendar, openInboxItem, onInboxChanged,
  openTaskPeek, inbox, ask, setupActions, undo, setChecklist, savingChecklist, checklistFailed,
  markVisit, updateTask, findDuplicate, saveSections,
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
  readonly markVisit: () => void
  readonly updateTask: ((request: HomeTaskUpdateRequest) => Promise<HomeTaskUpdateResult | undefined>) | undefined
  readonly findDuplicate: ((title: string, signal?: AbortSignal) => Promise<HomeDuplicateResult | undefined>) | undefined
  readonly saveSections: ((request: HomeSectionsRequest) => Promise<boolean>) | undefined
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
  const firstVisit = useRef(view.lastVisitAt === undefined)
  const away = awayDismissed ? undefined : sinceLeft(view)
  const brief = away?.brief
  const [customizing, setCustomizing] = useState(false)
  const [menuFor, setMenuFor] = useState<string>()
  const [rowBusy, setRowBusy] = useState(false)
  const [rowNotice, setRowNotice] = useState<RowNotice>()
  const [duplicate, setDuplicate] = useState<HomeDuplicateResult['match']>()
  const [duplicateAck, setDuplicateAck] = useState(false)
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
    if (firstVisit.current) markVisit()
    window.addEventListener('pagehide', markVisit)
    return () => { window.removeEventListener('pagehide', markVisit); markVisit() }
  }, [markVisit])
  useEffect(() => {
    setDuplicateAck(false)
    const title = draft.trim()
    if (findDuplicate === undefined || title === '') { setDuplicate(undefined); return }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void findDuplicate(title, controller.signal).then((result) => {
        if (!controller.signal.aborted) setDuplicate(result?.match)
      }, () => {
        // A failed check never blocks capture.
        if (!controller.signal.aborted) setDuplicate(undefined)
      })
    }, DUPLICATE_DELAY_MS)
    return () => { clearTimeout(timer); controller.abort() }
  }, [draft, findDuplicate])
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

  function undoActions({ id, revision }: HomeCaptureResult): readonly { label: string; prefix: string; onClick: () => void }[] {
    const undoRun = undo
    if (undoRun === undefined || revision === undefined || undoState !== 'idle') return []
    return [{ label: t('capture.undo'), prefix: ' ', onClick: () => { void undoCapture(undoRun, id, revision) } }]
  }

  async function undoCapture(undoRun: NonNullable<typeof undo>, id: string, revision: string): Promise<void> {
    setUndoState('busy')
    try {
      const result = await undoRun({ id, revision })
      setUndoState(result === undefined ? 'failed' : result.outcome)
      if (result?.outcome === 'undone') reload()
    } catch {
      setUndoState('failed')
    }
  }

  async function changeTask(
    task: HomeDueTask, change: HomeTaskChange, text: string, undo?: { readonly change: HomeTaskChange; readonly text: string },
  ): Promise<void> {
    if (updateTask === undefined || rowBusy || accessSignal?.aborted === true) return
    setRowBusy(true)
    setRowNotice(undefined)
    try {
      const result = await updateTask({ id: task.id, change })
      if (result === undefined) setRowNotice({ kind: 'failed' })
      else if (result.outcome === 'changed') { setRowNotice({ kind: 'changed' }); reload() }
      else {
        const inverse = undo ?? (result.undo === undefined ? undefined : { change: result.undo, text: t('row.assignUndone', { title: task.title }) })
        setRowNotice({
          kind: 'done', text,
          ...(inverse === undefined ? {} : { undo: () => { void changeTask(task, inverse.change, inverse.text) } }),
        })
        reload()
      }
    } catch {
      setRowNotice({ kind: 'failed' })
    } finally {
      setRowBusy(false)
    }
  }

  function taskMenu(task: HomeDueTask): MenuEntry[] {
    const choices = view.captureChoices
    const owners = [
      ...choices.people.map(item => ({ id: `assign:person:${item.id}`, label: item.name })),
      ...choices.agents.map(item => ({ id: `assign:agent:${item.id}`, label: t('capture.agent', { name: item.name }) })),
    ]
    return [
      ...task.actions.map(action => ({ id: `advance:${action}`, label: t(`row.${action}`) })),
      { id: 'due', label: t('row.reschedule'), submenu: DUE_PRESETS.map(preset => ({ id: `due:${preset}`, label: t(`row.due.${preset}`) })) },
      ...(owners.length === 0 ? [] : [{
        id: 'assign', label: t('row.reassign'), submenu: [...owners, { id: 'assign:none', label: t('capture.assigneeNone') }],
      }]),
      ...(openTaskPeek === undefined ? [] : [{ id: 'open', label: t('row.open') }]),
      { type: 'separator' as const, id: 'sep-delete' },
      { id: 'trash', label: t('row.delete'), danger: true },
    ]
  }

  function onTaskMenu(task: HomeDueTask, id: string): void {
    setMenuFor(undefined)
    const preset = DUE_PRESETS.find(candidate => id === `due:${candidate}`)
    const action = task.actions.find(candidate => id === `advance:${candidate}`)
    const title = task.title
    if (id === 'open') openTaskPeek?.(task.id)
    else if (id === 'trash') void changeTask(task, { kind: 'trash' }, t('row.deleted', { title }), { change: { kind: 'restore' }, text: t('row.restored', { title }) })
    else if (preset !== undefined) {
      void changeTask(task, { kind: 'due', due: duePreset(preset, view.generatedAt) }, t('row.rescheduled', { title }),
        { change: { kind: 'due', due: task.due }, text: t('row.rescheduled', { title }) })
    } else if (action !== undefined) {
      void changeTask(task, { kind: 'advance', action, ...(action === 'start' ? {} : { note: t(`row.note.${action}`) }) }, t(ADVANCE_TEXT[action], { title }))
    } else if (id === 'assign:none') void changeTask(task, { kind: 'assign', assignee: null }, t('row.assigned', { title }))
    else if (id.startsWith('assign:person:')) {
      void changeTask(task, { kind: 'assign', assignee: { kind: 'person', id: id.slice('assign:person:'.length) } }, t('row.assigned', { title }))
    } else {
      void changeTask(task, { kind: 'assign', assignee: { kind: 'agent', id: id.slice('assign:agent:'.length) } }, t('row.assigned', { title }))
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
  const sectionNodes: Record<HomeSectionId, ReactNode> = {
    away: (
      away !== undefined && <Card as="section" title={t('away.title', { time: formatAgo(away.since, view.generatedAt, locale) })} padding="sm"
        actions={<Button size="sm" variant="ghost" onClick={() => { setAwayDismissed(true); markVisit() }}>{t('away.dismiss')}</Button>}>
        <p className={css.away}>
          {away.decisions > 0 && <span>{t(away.decisions === 1 ? 'away.decisions.one' : 'away.decisions', { count: away.decisions })}</span>}
          {away.finished > 0 && <span>{t(away.finished === 1 ? 'away.runs.finished.one' : 'away.runs.finished', { count: away.finished })}</span>}
          {away.failed > 0 && <span>{t(away.failed === 1 ? 'away.runs.failed.one' : 'away.runs.failed', { count: away.failed })}</span>}
          {brief !== undefined && (openInboxItem === undefined
            ? <span>{t('away.brief', { title: brief.title })}</span>
            : <button type="button" className={css.link} onClick={() => { openInboxItem(brief.id) }}>{t('away.brief', { title: brief.title })}</button>)}
        </p>
        {away.runs.length > 0 && <ul className={css.awayRuns} aria-label={t('section.away')}>
          {away.runs.map(run => <li key={run.id}>
            {openTaskPeek === undefined
              ? <span>{t(run.outcome === 'failed' ? 'away.run.failed' : 'away.run.finished', { title: run.title })}</span>
              : <button type="button" className={css.link} onClick={() => { openTaskPeek(run.taskId) }}>
                {t(run.outcome === 'failed' ? 'away.run.failed' : 'away.run.finished', { title: run.title })}
              </button>}
          </li>)}
        </ul>}
      </Card>
    ),
    setup: (
      <>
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
      </>
    ),
    needs: (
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
    ),
    today: (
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
              locale={locale} t={t} open={openTaskPeek && (() => { openTaskPeek(task.id) })}
              menu={updateTask === undefined ? undefined : {
                open: menuFor === task.id, disabled: readOnly || rowBusy, items: taskMenu(task),
                onToggle: () => { setMenuFor(current => current === task.id ? undefined : task.id) },
                onClose: () => { setMenuFor(undefined) }, onSelect: (id) => { onTaskMenu(task, id) },
              }} />)}
          </ol>}
      </section>
    ),
  }
  const shown = view.sections.order.filter(id => !view.sections.hidden.includes(id))
  return (
    <article className={css.page} aria-label={greeting}>
      <PageFrame
        title={greeting}
        subtitle={<><span className={css.date}>{formatDay(view.generatedAt, locale)}</span> · {summary}</>}
        actions={<>
          {view.sections.customizable && saveSections !== undefined && <Button variant="ghost" size="sm" onClick={() => { setCustomizing(true) }}
            icon={<IconSettingsOutlineRegular size={14} />}>{t('customize.open')}</Button>}
          <Tooltip label={t('page.refresh')} side="bottom">
            <Button variant="ghost" size="sm" aria-label={t('page.refresh')} onClick={reload} disabled={readOnly || load.refreshing || pending !== undefined}>
              <IconRefreshOutlineRegular size={16} />
            </Button>
          </Tooltip>
        </>}>
        {load.failure !== undefined && <div className={css.notice}>
          <p className={css.failure} role="alert">{t(load.failure.key)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={readOnly || load.refreshing}>{t('page.retry')}</Button>
        </div>}
        {canCapture && <CaptureForm
          t={t} draft={draft} setDraft={setDraft} inputRef={capture} disabled={readOnly || creating} invalid={emptyCapture}
          choices={captureTask === undefined ? undefined : view.captureChoices} project={project} setProject={setProject}
          assignee={assignee} setAssignee={setAssignee} due={dueDraft} setDue={setDueDraft} ask={ask} placeholder={t(captureTask === undefined ? 'capture.placeholder' : 'capture.placeholderInbox')}
          duplicate={duplicate} duplicateAck={duplicateAck}
          onSubmit={() => {
            const title = draft.trim()
            if (title === '') { setEmptyCapture(true); capture.current?.focus() } else if (duplicate !== undefined && !duplicateAck) setDuplicateAck(true)
            else void create(title)
          }}
          clearInvalid={() => { setEmptyCapture(false) }} />}
        {captured && <Toast key={captured.id} tone="success" holdMs={8000}
          text={t(undoState === 'undone' ? 'capture.undone' : undoState === 'changed' ? 'capture.undoChanged' : 'capture.confirmation', { title: captured.title })}
          actions={[
            ...(openTaskPeek === undefined || undoState === 'undone' ? [] : [{ label: t('capture.open'), prefix: ' ', onClick: () => { openTaskPeek(captured.id); setCaptured(undefined) } }]),
            ...undoActions(captured),
          ]} onDone={() => { setCaptured(undefined) }} />}
        {undoState === 'failed' && <p className={css.failure} role="alert">{t('capture.undoFailed')}</p>}
        {createFailed && <p className={css.failure} role="alert">{t('error.create')}</p>}
        {decisionFailed && <p className={css.failure} role="alert">{t('error.decide')}</p>}
        {rowNotice?.kind === 'done' && <Toast key={rowNotice.text} tone="success" holdMs={8000} text={rowNotice.text}
          {...(rowNotice.undo === undefined ? {} : { actions: [{ label: t('capture.undo'), prefix: ' ', onClick: rowNotice.undo }] })}
          onDone={() => { setRowNotice(undefined) }} />}
        {rowNotice?.kind === 'changed' && <p className={css.failure} role="alert">{t('row.changed')}</p>}
        {rowNotice?.kind === 'failed' && <p className={css.failure} role="alert">{t('row.failed')}</p>}
        {shown.length === 0
          ? <EmptyState compact illustration="tasks" title={t('sections.allHidden')} body={t('sections.allHiddenBody')}
            primary={saveSections === undefined ? undefined : <Button variant="ghost" size="sm" onClick={() => { void saveSections({ order: view.sections.order, hidden: [] }) }}>{t('sections.showAll')}</Button>} />
          : shown.map(id => <Fragment key={id}>{sectionNodes[id]}</Fragment>)}
      </PageFrame>
      {customizing && saveSections !== undefined && <CustomizeHome layout={view.sections} t={t} save={saveSections}
        onClose={() => { setCustomizing(false) }} />}
    </article>
  )
}

function CaptureForm({
  t, draft, setDraft, inputRef, disabled, invalid, choices, project, setProject, assignee, setAssignee, due, setDue, ask, placeholder,
  duplicate, duplicateAck, onSubmit, clearInvalid,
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
  /** An open task with the same title, when the Host found one. */
  readonly duplicate: HomeDuplicateResult['match']
  /** Whether the member has seen the duplicate and pressed Add again. */
  readonly duplicateAck: boolean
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
      <Button variant="accent" type="submit" disabled={disabled}>{t(duplicate !== undefined && !duplicateAck ? 'capture.check' : 'capture.add')}</Button>
      {invalid && <p className={css.captureError} id="home-capture-error" role="alert">{t('capture.empty')}</p>}
      {duplicate !== undefined && <p className={css.duplicate} role="status">
        {t(duplicateAck ? 'capture.duplicateConfirm' : 'capture.duplicate', { title: duplicate.title })}
      </p>}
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

/** Row menu state of one due task. */
interface RowMenu {
  /** Whether the menu is open. */
  readonly open: boolean
  /** Whether a change is pending. */
  readonly disabled: boolean
  /** Entries to show. */
  readonly items: MenuEntry[]
  /** Open or close from the More button. */
  readonly onToggle: () => void
  /** Close without choosing. */
  readonly onClose: () => void
  /** Choose an entry. */
  readonly onSelect: (id: string) => void
}

function TaskRow({ task, day, locale, t, open, menu }: {
  readonly task: HomeDueTask
  readonly day: number
  readonly locale: string | undefined
  readonly t: HomeTranslate
  readonly open?: (() => void) | undefined
  readonly menu?: RowMenu | undefined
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
      {menu !== undefined && <Menu open={menu.open} portal align="end" autoFocus onClose={menu.onClose}
        anchor={<Tooltip label={t('row.more', { title: task.title })}>
          <Button variant="ghost" size="sm" className={css.rowMenu} aria-label={t('row.more', { title: task.title })}
            aria-haspopup="menu" aria-expanded={menu.open} disabled={menu.disabled} onClick={menu.onToggle}>
            <IconEllipsisOutlineRegular size={16} />
          </Button>
        </Tooltip>}
        items={menu.items} onSelect={menu.onSelect} />}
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
