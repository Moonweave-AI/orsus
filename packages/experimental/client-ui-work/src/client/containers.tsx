/** Containers: read the workspace store, run actions with undo, and pass props to the prop-driven pages. */

import { createElement, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, EmptyState, ErrorState, kit, localDayOf } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-store'
import type { PeekId } from '@moonweaveai/orsus-client-ui-layout/client'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { KindName, StoreResult, WorkspaceState } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { Translate } from './locales.ts'
import { CancelTaskDialog } from './projects/Dialogs.tsx'
import { DeleteTaskDialog, taskDrawerMenuItems } from './projects/Flows.tsx'
import { Peek } from './projects/Peek.tsx'
import { ProjectsPage } from './projects/Projects.tsx'
import type { WorkTab } from './projects/Workspace.tsx'
import { WorkProvider, actions, buildModel, useDo, usePersonOf, useT, useWork, type Call, type Task, type WorkModel } from './projects/model.tsx'
import type { BoardPager, PageState, WorkNavigationProps } from './types.ts'
import entityCss from './entity-cards.module.css'

/** Props both containers receive: the store state through the renderer's `hooks` compartment, plus bound callbacks. */
export interface ContainerProps extends WorkNavigationProps {
  /** Selector hook the renderer synthesizes from the `snapshot` source; the identity selector returns the whole state. */
  readonly useSnapshot: SnapshotSelectorHook<WorkspaceState>
  /** Request a kind once; the store keeps it current. */
  readonly load: (kind: KindName) => void
  /** Run a workspace action. */
  readonly act: (name: string, input: JsonValue, options?: { readonly force?: boolean }) => Promise<StoreResult>
  /** Read one page of the activity log. */
  readonly activity: WorkModel['activity']
  /** Undo one applied activity entry. */
  readonly undo: WorkModel['undo']
  /** Reload every loaded kind. */
  readonly refetch: () => void
  readonly t: Translate
  readonly locale: string
  /** Current time in epoch milliseconds. */
  readonly now: () => number
  /** Optional callback opening another task inside the shell SidePeek. */
  readonly openTaskPeek?: ((taskId: string) => boolean) | undefined
  /** Optional callback closing the shell SidePeek. */
  readonly closePeek?: (() => void) | undefined
  /** Optional callback to open an Inbox approval item. */
  readonly openInboxItem?: ((id: string) => void) | undefined
  /** Optional callback to navigate to the Projects panel. */
  readonly openProjects?: (() => void) | undefined
  /** Optional callback to navigate to the Calendar panel. */
  readonly openCalendar?: (() => void) | undefined
  /** Optional embedded Goals renderer boxed in an object (so snapshot stores never invoke it as an updater). */
  readonly useGoalsEmbed?: SnapshotSelectorHook<{
    readonly component: ((props: { readonly toolbarHost: HTMLElement | null; readonly peekHost: HTMLElement | null }) => ReactNode) | null
  }> | undefined
  /** Renderer-supplied selector for the tab resolved from the shell URL. */
  readonly useWorkTab?: SnapshotSelectorHook<WorkTab> | undefined
  /** Navigate to the selected tab's URL. */
  readonly onTabChange?: ((tab: WorkTab) => void) | undefined
  /** Navigate from another tab to a task detail. */
  readonly openTask?: ((taskId: string) => void) | undefined
  /** Optional external subscription to clear open task and project side peeks. */
  readonly onClearPeek?: ((listener: () => void) => () => void) | undefined
  /** Initial active tab for unified workspace entry points (defaults to `'tasks'`). */
  readonly initialTab?: WorkTab | undefined
  /** Optional callback to create/bind and open a Conversation Session for a task run. */
  readonly openTaskSession?: WorkModel['openTaskSession'] | undefined
  /** Optional opener of the agents section of Settings. */
  readonly openAgentSettings?: (() => void) | undefined
  /** Optional reactive selector hook reading whether the workspace week starts on Sunday. */
  readonly useWeekStartsOnSunday?: SnapshotSelectorHook<boolean> | undefined
  /** Optional reactive selector hook reading whether the shell is showing its own connection bar. */
  readonly useHostBanner?: SnapshotSelectorHook<boolean> | undefined
  /** Optional page-by-page workspace query capability for Board server counts and column paging. */
  readonly boardPager?: BoardPager | undefined
}

function readStoredTaskView(): string {
  if (typeof localStorage === 'undefined') return 'list'
  try {
    return localStorage.getItem('orsus.work.taskView') ?? 'list'
  } catch (error) {
    void error /* unavailable storage falls back to default list view */
    return 'list'
  }
}

function readDocumentWeekStartsSunday(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset['weekStart'] === 'sunday'
}

function useDocumentWeekStartsSunday(): boolean {
  const [sunday, setSunday] = useState<boolean>(readDocumentWeekStartsSunday)
  useEffect(() => {
    setSunday(readDocumentWeekStartsSunday())
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined
    const observer = new MutationObserver(() => { setSunday(readDocumentWeekStartsSunday()) })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-week-start'] })
    return () => { observer.disconnect() }
  }, [])
  return sunday
}

/**
 * Request each kind once and derive the page load state from the required kinds.
 * @param props - container props.
 * @param snapshot - current store state.
 * @param kinds - required kinds that gate page readiness.
 * @param optional - optional cross-area kinds loaded without blocking readiness.
 * @returns `error` when any required kind failed, `loading` until all required kinds are ready, else `ready`.
 */
export function useKinds(
  { load }: ContainerProps,
  snapshot: WorkspaceState,
  kinds: readonly string[],
  optional: readonly string[] = [],
): PageState {
  const key = [...kinds, ...optional].join(',')
  useEffect(() => { for (const kind of key.split(',') as KindName[]) load(kind) }, [load, key])
  const kindsRecord = snapshot.kinds as Readonly<Record<string, { readonly status: string } | undefined>>
  const views = kinds.map(kind => kindsRecord[kind]?.status)
  if (views.includes('error')) return 'error'
  return views.every(status => status === 'ready') ? 'ready' : 'loading'
}

/** How often an open page checks whether a new day began. */
const DAY_CHECK_MS = 60_000

/** Local calendar day, renewed when midnight passes while the page is open. */
function useToday(now: () => number): number {
  const [today, setToday] = useState(() => localDayOf(now()))
  useEffect(() => {
    const check = (): void => { setToday(localDayOf(now())) }
    check()
    const timer = setInterval(check, DAY_CHECK_MS)
    return () => { clearInterval(timer) }
  }, [now])
  return today
}

/**
 * Projects page bound to the store.
 * @param props - container props.
 * @returns the page element.
 */
function useWorkModel(props: ContainerProps, snapshot: Parameters<typeof buildModel>[0]) {
  const {
    act, t, locale, now, activity, undo,
    openInboxItem, openProjects, openCalendar, openDoc, openAgentSettings, openTaskSession, useWeekStartsOnSunday, useHostBanner,
  } = props
  const docWeekStartsSunday = useDocumentWeekStartsSunday()
  const injectedWeekStartsSunday = useWeekStartsOnSunday?.(value => value)
  const weekStartsOnSunday = injectedWeekStartsSunday ?? docWeekStartsSunday
  const hostBanner = useHostBanner?.(value => value) === true
  const run = useCallback(
    (call: Call, force: boolean): Promise<StoreResult> => act(call.action, call.input as JsonValue, force ? { force } : undefined),
    [act],
  )
  const today = useToday(now)
  return useMemo(
    () => buildModel(snapshot, today, run, t, locale, {
      activity,
      undo,
      weekStartsOnSunday,
      hostBanner,
      ...(openInboxItem === undefined ? {} : { openInboxItem }),
      ...(openProjects === undefined ? {} : { openProjects }),
      ...(openCalendar === undefined ? {} : { openCalendar }),
      ...(openDoc === undefined ? {} : { openDoc }),
      ...(openAgentSettings === undefined ? {} : { openAgentSettings }),
      ...(openTaskSession === undefined ? {} : { openTaskSession }),
    }),
    [
      snapshot, today, run, t, locale, activity, undo, weekStartsOnSunday, hostBanner,
      openInboxItem, openProjects, openCalendar, openDoc, openAgentSettings, openTaskSession,
    ],
  )
}

/**
 * Bind the workspace store and the shell's selected tab to the Projects page.
 * @param props - workspace selectors and commands.
 * @returns the workspace page.
 */
export function ProjectsContainer(props: ContainerProps) {
  const { act: rawAct, undo: rawUndo, refetch: rawRefetch, boardPager } = props
  const snapshot = props.useSnapshot(state => state)
  const tab = props.useWorkTab?.(value => value)
  const effectiveInitialTab = tab ?? props.initialTab ?? 'tasks'
  const [boardMode, setBoardMode] = useState<boolean>(
    () => boardPager !== undefined && effectiveInitialTab === 'tasks' && readStoredTaskView() === 'board',
  )
  const [allTasksWanted, setAllTasksWanted] = useState(false)
  const requestAllTasks = useCallback((): void => { setAllTasksWanted(true) }, [])
  const [mutationEpoch, setMutationEpoch] = useState(0)
  const bumpEpoch = useCallback((): void => { setMutationEpoch(n => n + 1) }, [])
  const wrappedAct = useCallback<ContainerProps['act']>(
    async (name, input, options) => {
      const res = await rawAct(name, input, options)
      if (res.ok) bumpEpoch()
      return res
    },
    [rawAct, bumpEpoch],
  )
  const wrappedUndo = useCallback<ContainerProps['undo']>(
    async (id) => {
      const res = await rawUndo(id)
      if (res.ok) bumpEpoch()
      return res
    },
    [rawUndo, bumpEpoch],
  )
  const wrappedRefetch = useCallback((): void => {
    rawRefetch()
    bumpEpoch()
  }, [rawRefetch, bumpEpoch])
  const skipFullTaskLoad = boardPager !== undefined && boardMode
  // The board reads pages. The whole list is read only when an action needs every task, without blocking the page.
  const { load } = props
  useEffect(() => { if (skipFullTaskLoad && allTasksWanted) load('task') }, [skipFullTaskLoad, allTasksWanted, load])
  const taskStatus = snapshot.kinds.task?.status
  const allTasks: PageState = taskStatus === 'ready' ? 'ready' : taskStatus === 'error' ? 'error' : 'loading'
  const state = useKinds(
    props,
    snapshot,
    skipFullTaskLoad
      ? ['project', 'label', 'view', 'milestone', 'person']
      : ['project', 'task', 'label', 'view', 'milestone', 'person'],
    ['comment', 'attachment', 'run', 'inbox', 'doc', 'goal', 'block', 'schedule', 'automation'],
  )
  const calendarState = useKinds(
    props,
    snapshot,
    skipFullTaskLoad
      ? ['block', 'project', 'label', 'milestone', 'person']
      : ['block', 'task', 'project', 'label', 'milestone', 'person'],
    ['inbox', 'run', 'comment', 'attachment', 'doc', 'goal', 'schedule'],
  )
  const goalsComponent = props.useGoalsEmbed?.(value => value.component) ?? null
  const model = useWorkModel({ ...props, act: wrappedAct, undo: wrappedUndo, refetch: wrappedRefetch }, snapshot)
  // Both numbers only grow; the board merges changes that arrive close together into one refresh.
  const boardRefreshToken = mutationEpoch + (snapshot.kinds.work_task_board?.items[0]?.rev ?? 0)
  const handleSurfaceModeChange = useCallback(
    (activeTab: WorkTab, activeView: 'list' | 'board' | 'timeline'): void => {
      const next = boardPager !== undefined && activeTab === 'tasks' && activeView === 'board'
      setBoardMode(prev => (prev === next ? prev : next))
    },
    [boardPager],
  )
  return (
    <WorkProvider model={model}>
      <ProjectsPage
        state={state}
        calendarState={calendarState}
        initialTab={props.initialTab}
        tab={tab}
        onTabChange={props.onTabChange}
        onRetry={wrappedRefetch}
        onCreateRequest={props.onCreateRequest}
        onFocusTask={props.onFocusTask}
        onFocusProject={props.onFocusProject}
        openTask={props.openTask}
        onClearPeek={props.onClearPeek}
        onProjectCrumb={props.onProjectCrumb}
        openDoc={props.openDoc}
        boardPager={props.boardPager}
        allTasks={allTasks}
        requestAllTasks={requestAllTasks}
        boardRefreshToken={boardRefreshToken}
        onSurfaceModeChange={handleSurfaceModeChange}
        renderGoals={goalsComponent === null ? undefined : (toolbarHost, peekHost) =>
          createElement(goalsComponent, { toolbarHost, peekHost })}
      />
    </WorkProvider>
  )
}

/**
 * Calendar entry bound to the store: opens the unified 4-tab workspace directly on the Calendar tab.
 * @param props - container props.
 * @returns the unified workspace element focused on Calendar.
 */
export function CalendarContainer(props: ContainerProps) {
  return <ProjectsContainer {...props} initialTab="calendar" />
}

function WorkTaskPeekBody({
  task, tasks, onClose, onNav, onOpen, openDoc,
}: {
  readonly task: Task
  readonly tasks: readonly Task[]
  readonly onClose: () => void
  readonly onNav: (dir: 1 | -1) => void
  readonly onOpen: (id: string) => void
  readonly openDoc?: ((ref: string) => void) | undefined
}) {
  const t = useT()
  const d = useDo()
  const personOf = usePersonOf()
  const { labels } = useWork()
  const push = kit.useLabToast()
  const [del, setDel] = useState(false)
  const [cancel, setCancel] = useState(false)
  const menu = taskDrawerMenuItems(task, {
    patch: (change) => { void d.patch(task.id, change) },
    dup: () => {
      void d.create(t('p1Copy', { p1: task.title[0] }), { project: task.project, status: task.status, assignee: task.assignee, labels: task.labels, prio: task.prio, due: task.due, start: task.start }, { quiet: true })
    },
    cancel: () => { setCancel(true) },
    archive: () => { void d.act(() => actions.archiveTask({ id: task.id }), { ok: t('taskArchived') }) },
    del: () => { setDel(true) },
    onCopy: () => { push({ v: 'success', title: t('linkCopied') }) },
  }, { t, personOf, labels })
  return (
    <>
      <Peek
        key={task.id}
        embedded
        task={task}
        all={[...tasks]}
        onPatch={patch => d.patch(task.id, patch)}
        onClose={onClose}
        onNav={onNav}
        onOpen={onOpen}
        menu={menu}
        openDoc={openDoc}
      />
      {del && (
        <DeleteTaskDialog
          tasks={[task]}
          onClose={() => { setDel(false) }}
          onConfirm={() => { void d.remove([task.id]); onClose() }}
        />
      )}
      {cancel && <CancelTaskDialog tasks={[task]} onClose={() => { setCancel(false) }} />}
      {d.node}
    </>
  )
}

/**
 * Shell SidePeek body for one task (`WORK_TASK_PEEK`).
 * @param props - container props plus the previewed task id.
 * @returns the task detail peek, or a loading, failed, or not-found view.
 */
export function WorkTaskPeekContainer(props: ContainerProps & { readonly id: PeekId }) {
  const snapshot = props.useSnapshot(state => state)
  const state = useKinds(props, snapshot, ['task', 'project', 'label', 'milestone', 'person'], ['comment', 'attachment', 'run', 'inbox', 'doc', 'goal'])
  const model = useWorkModel(props, snapshot)
  const tasks = useMemo(() => model.tasks.filter(item => item.archived !== true && item.trashed !== true), [model.tasks])
  const task = tasks.find(item => item.id === String(props.id))
  const onNav = useCallback((dir: 1 | -1) => {
    if (task === undefined || tasks.length === 0) return
    const idx = tasks.findIndex(item => item.id === task.id)
    const next = tasks[(idx + dir + tasks.length) % tasks.length]
    if (next !== undefined) props.openTaskPeek?.(next.id)
  }, [props, task, tasks])
  if (task === undefined) {
    if (state === 'loading') return <div className={entityCss.peekEmpty} role="status">{props.t('loading.label')}</div>
    if (state === 'error') {
      return (
        <ErrorState compact title={props.t('entity.taskLoadFailed')} desc={props.t('error.desc')}
          retryLabel={props.t('error.retry')} onRetry={props.refetch} />
      )
    }
    const { openProjects, closePeek } = props
    return (
      <EmptyState
        compact
        illustration="missing"
        title={props.t('entity.taskNotFoundTitle')}
        body={props.t('entity.taskNotFound')}
        action={openProjects === undefined ? undefined : (
          <Button variant="primary" size="md" onClick={() => { openProjects() }}>{props.t('entity.openProjects')}</Button>
        )}
        secondary={closePeek === undefined ? undefined : <Button size="md" onClick={() => { closePeek() }}>{props.t('close')}</Button>}
      />
    )
  }
  return (
    <WorkProvider model={model}>
      <WorkTaskPeekBody
        task={task}
        tasks={tasks}
        onClose={() => { props.closePeek?.() }}
        onNav={onNav}
        onOpen={(nextId) => { props.openTaskPeek?.(nextId) }}
        openDoc={props.openDoc}
      />
    </WorkProvider>
  )
}
