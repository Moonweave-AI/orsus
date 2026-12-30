/** Projects & tasks page: Tasks and Projects tabs, Project page, saved views, filters, layouts, and create dialogs. */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bookmark, LogOut, Plus, RotateCcw, Save, Diamond, Download, History, Search, Tags, Trash2, Upload } from 'lucide-react'
import { kit, Button, Dialog, EmptyState, ErrorState, isComposingKey, modalSelector } from '@moonweaveai/orsus-client-ui-primitives'
import { CalendarPage } from '../calendar/Calendar.tsx'
import { BoardView } from './BoardView.tsx'
import { useBoardFoldState } from './board-fold.ts'
import { FilterChips, applyFilters, emptyFilters, filterCount, type FKey, type Filters } from './Filters.tsx'
import { DeleteTaskDialog, NewProjectDialog, NewTaskDialog, taskDrawerMenuItems, taskRowMenuItems } from './Flows.tsx'
import { ActivityDialog, StateBanners } from './Activity.tsx'
import { CancelTaskDialog, ManageViewsDialog, MergeTasksDialog, MilestonesDialog, ProjectDialog, SaveViewDialog, TrashDialog } from './Dialogs.tsx'
import { ExportDialog, ImportDialog } from './ImportExport.tsx'
import { ManageLabelsDialog } from './ManageLabels.tsx'
import { Peek } from './Peek.tsx'
import { ProjectPeek } from './ProjectPeek.tsx'
import { startedRunIds } from './project-helpers.ts'
import { ProjectsOverview } from './ProjectsOverview.tsx'
import { ListView, type GroupBy, type Ops } from './ListView.tsx'
import { TimelineView } from './TimelineView.tsx'
import { STATUSES } from './parts.tsx'
import { actions, useDo, useFmtDate, useName, usePersonOf, useT, useWork, type Project, type SavedView, type Task } from './model.tsx'
import { G } from './icons.tsx'
import type { BoardPager, WorkNavigationProps } from '../types.ts'
import { useBoardPager } from './use-board-pager.ts'
import { ProjectPeekSlot, ProjectToolbar, ProjectWorkspace, useProjectWorkspace, type WorkTab } from './Workspace.tsx'
import css from './projects.module.css'

const { cx } = kit
type View = 'list' | 'board' | 'timeline'
type Phase = 'ok' | 'loading' | 'empty' | 'error'

interface Layout { view: View; by: string; filters: Record<string, string[]>; q: string }

const layoutOf = (v: SavedView): Layout => ({
  view: v.layout === 'board' || v.layout === 'timeline' ? v.layout : 'list',
  by: v.group ?? 'status',
  filters: v.filters ?? {},
  q: v.q ?? '',
})

/** Props of {@link ProjectsPage}. */
export interface ProjectsPageProps extends WorkNavigationProps {
  readonly state: 'loading' | 'error' | 'ready'
  readonly onRetry: () => void
  readonly initialTab?: WorkTab | undefined
  /** Active tab when the shell supplies URL-backed navigation. */
  readonly tab?: WorkTab | undefined
  /** Navigate to the selected tab. */
  readonly onTabChange?: ((tab: WorkTab) => void) | undefined
  /** Navigate to a task detail. */
  readonly openTask?: ((taskId: string) => void) | undefined
  readonly calendarState?: 'loading' | 'error' | 'ready' | undefined
  readonly onClearPeek?: ((listener: () => void) => () => void) | undefined
  readonly renderGoals?: ((toolbarHost: HTMLElement | null, peekHost: HTMLElement | null) => ReactNode) | undefined
  readonly boardPager?: BoardPager | undefined
  readonly boardRefreshToken?: number | undefined
  /** Load state of the whole task list, which the board reads only on request. */
  readonly allTasks?: 'loading' | 'error' | 'ready' | undefined
  /** Ask for the whole task list. */
  readonly requestAllTasks?: (() => void) | undefined
  readonly onSurfaceModeChange?: ((tab: WorkTab, view: View) => void) | undefined
}

/**
 * Unified 4-tab workspace page (`Tasks | Projects | Goals | Calendar`).
 * @param props - load state, deep-link subscriptions, optional Goals embed renderer, and retry callback.
 * @returns the page element.
 */
export function ProjectsPage(props: ProjectsPageProps) {
  const work = useWork()
  const t = useT()
  const tasks = useMemo(() => work.tasks.filter(x => x.archived !== true && x.trashed !== true), [work.tasks])
  const projects = useMemo(() => work.projects.filter(p => p.status !== 'trashed'), [work.projects])
  const [openProjectId, setOpenProjectId] = useState<string | null>(null)
  const openProject = useMemo(() => projects.find(p => p.id === openProjectId), [projects, openProjectId])

  const closeProjectPage = useCallback((): void => {
    setOpenProjectId(null)
    if (props.onTabChange !== undefined) props.onTabChange('projects')
  }, [props.onTabChange])

  const headerTrail = openProject !== undefined
    ? {
      rootLabel: t('proj.backToProjects'),
      currentLabel: openProject.name[0],
      onBack: closeProjectPage,
    }
    : null

  return (
    <ProjectWorkspace
      initialTab={props.initialTab}
      tab={props.tab}
      onTabChange={(nextTab) => {
        setOpenProjectId(null)
        props.onTabChange?.(nextTab)
      }}
      headerTrail={headerTrail}
    >
      <ProjectsWorkspaceBody
        {...props}
        tasks={tasks}
        projects={projects}
        openProjectId={openProjectId}
        setOpenProjectId={setOpenProjectId}
        closeProjectPage={closeProjectPage}
      />
    </ProjectWorkspace>
  )
}

function ProjectsWorkspaceBody({
  state, calendarState, onRetry, onCreateRequest, onFocusTask, onFocusProject,
  tab: routedTab, onTabChange, onClearPeek, onProjectCrumb, openDoc, renderGoals, openTask,
  boardPager, boardRefreshToken, onSurfaceModeChange, allTasks = 'ready', requestAllTasks,
  tasks: storedTasks, projects, openProjectId, setOpenProjectId, closeProjectPage,
}: ProjectsPageProps & {
  readonly tasks: readonly Task[]
  readonly projects: readonly Project[]
  readonly openProjectId: string | null
  readonly setOpenProjectId: (next: string | null) => void
  readonly closeProjectPage: () => void
}) {
  const ws = useProjectWorkspace()
  if (ws === null) throw new Error('ProjectsWorkspaceBody requires an enclosing ProjectWorkspace')
  const {
    tab, setTab, view, setView, zoom, setZoom, by, setBy,
    activeView, setActiveView, filters, setFilters, q, setQ, toolbarHost, peekHost,
  } = ws
  const t = useT()
  const work = useWork()
  const d = useDo()
  const name = useName()
  const personOf = usePersonOf()
  const fmt = useFmtDate()
  const push = kit.useLabToast()

  const [searchOpen, setSearchOpen] = useState(false)
  const [peekId, setPeekId] = useState<string | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [composing, setComposing] = useState<string | null>(null)
  const [dlg, setDlg] = useState<'task' | 'project' | 'saveview' | null>(null)
  const [taskPreset, setTaskPreset] = useState<Partial<Task> | undefined>(undefined)
  const [del, setDel] = useState<string[] | null>(null)
  const [more, setMore] = useState<'labels' | 'views' | 'import' | 'export' | 'trash' | 'milestones' | 'activity' | null>(null)
  const [msProject, setMsProject] = useState('')
  const [editProj, setEditProj] = useState<Project | null>(null)
  const [merge, setMerge] = useState<[string, string] | null>(null)
  const [cancel, setCancel] = useState<string[] | null>(null)

  // The browser's Back button and a link change the tab under an open dialog, which belongs to the tab it was opened on.
  useEffect(() => { setMore(null); setDel(null); setMerge(null); setCancel(null) }, [tab])
  useLayoutEffect(() => { onSurfaceModeChange?.(tab, view) }, [tab, view, onSurfaceModeChange])

  const boardKey = useMemo(() => (
    activeView !== null
      ? `view:${activeView}`
      : filters.project.size > 0
        ? `project:${[...filters.project].sort().join(',')}`
        : 'all'
  ), [activeView, filters.project])
  const viewKey = useMemo(() => JSON.stringify([Object.values(filters).map(set => [...set]), q]), [filters, q])
  const boardFold = useBoardFoldState(work.actor, boardKey, viewKey)
  const pager = useBoardPager({
    enabled: boardPager !== undefined && tab === 'tasks' && view === 'board',
    boardPager,
    filters,
    q,
    today: work.today,
    isFolded: boardFold.isFolded,
    refreshToken: boardRefreshToken ?? 0,
  })
  const tasks = useMemo(() => pager.overlay(storedTasks), [pager.overlay, storedTasks])
  // Whether `tasks` holds every task: always, except on a board that has not read the whole list.
  const complete = !pager.active || allTasks === 'ready'
  const knownTasks = useMemo(() => {
    if (complete) return tasks
    const byId = new Map<string, Task>()
    for (const item of tasks) byId.set(item.id, item)
    for (const item of pager.loadedTasks) byId.set(item.id, item)
    return [...byId.values()]
  }, [complete, pager.loadedTasks, tasks])
  const unloaded = (ids: readonly string[] | null): boolean => ids !== null && ids.some(id => !knownTasks.some(x => x.id === id))
  // Actions on "all" tasks wait for the list; the board itself stays usable.
  const waiting = !complete && (del !== null || merge !== null || unloaded(cancel)
    || more === 'labels' || more === 'trash' || more === 'milestones' || more === 'import' || more === 'export')
  const wantsAll = !complete && (waiting || dlg === 'task' || peekId !== null)
  useEffect(() => { if (wantsAll) requestAllTasks?.() }, [wantsAll, requestAllTasks])

  const patchTask = useCallback((id: string, changes: Partial<Task>) => {
    const task = knownTasks.find(x => x.id === id)
    // Only the board needs a change before the Host's answer: its pages are read separately from the store.
    if (task === undefined || !pager.active) return d.patch(id, changes)
    const settle = pager.begin(task, changes)
    return d.patch(id, changes).then((result) => {
      settle(result.ok)
      return result
    }, (error: unknown) => {
      settle(false)
      throw error
    })
  }, [d, knownTasks, pager.active, pager.begin])

  const empty = pager.active ? pager.unfilteredTotal === 0 : tasks.length === 0
  const phase: Phase = pager.active
    ? (state === 'loading' || pager.phase === 'loading' ? 'loading' : state === 'error' || pager.phase === 'error' ? 'error' : empty ? 'empty' : 'ok')
    : (state === 'loading' ? 'loading' : state === 'error' ? 'error' : empty ? 'empty' : 'ok')
  const visible = useMemo(() => applyFilters(tasks, filters, q), [tasks, filters, q])
  const visibleEmpty = pager.active ? pager.filteredTotal === 0 : visible.length === 0
  const totalTaskCount = pager.active ? pager.unfilteredTotal : tasks.length
  const openProject = projects.find(p => p.id === openProjectId)
  // The columns that hold matches of a filter, when every one of them is folded.
  const counted = pager.active && (filterCount(filters) > 0 || q.trim() !== '')
    ? STATUSES.filter(status => (pager.counts?.[status] ?? 0) > 0)
    : []
  const hidden = counted.every(status => boardFold.isFolded(status, pager.counts?.[status] ?? 0)) ? counted : []

  const selectProjectPage = useCallback((projectId: string): void => {
    setPeekId(null)
    setOpenProjectId(projectId)
    if (onTabChange !== undefined && typeof window !== 'undefined') {
      const targetHash = `#/projects/project/${encodeURIComponent(projectId)}`
      if (window.location.hash !== targetHash) window.location.hash = targetHash
    }
  }, [setOpenProjectId, onTabChange])

  useEffect(() => onCreateRequest?.((kind) => {
    if (kind === 'task') setTaskPreset(openProject === undefined ? undefined : { project: openProject.id })
    setDlg(kind)
  }), [onCreateRequest, openProject])
  const localTab = routedTab === undefined ? setTab : undefined
  useEffect(() => onFocusTask?.((taskId) => {
    localTab?.('tasks')
    setOpenProjectId(null)
    setPeekId(taskId)
  }), [onFocusTask, localTab, setOpenProjectId])
  useEffect(() => onFocusProject?.((projectId) => {
    localTab?.('projects')
    setPeekId(null)
    setOpenProjectId(projectId)
  }), [onFocusProject, localTab, setOpenProjectId])
  useEffect(() => onClearPeek?.(() => { setPeekId(null); setOpenProjectId(null) }), [onClearPeek, setOpenProjectId])

  const revealTask = (taskId: string): void => {
    if (openTask !== undefined) {
      openTask(taskId)
      return
    }
    setOpenProjectId(null)
    setTab('tasks')
    setPeekId(taskId)
  }

  useEffect(() => {
    if (onProjectCrumb === undefined) return
    if (tab === 'projects' && openProject !== undefined) {
      onProjectCrumb(openProject.name[0])
      return
    }
    if (filters.project.size === 1) {
      const [pid] = [...filters.project]
      const found = projects.find(p => p.id === pid)
      onProjectCrumb(found?.name[0] ?? null)
    } else {
      onProjectCrumb(null)
    }
  }, [tab, openProject, filters.project, projects, onProjectCrumb])

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isComposingKey(e) || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
      if (document.querySelector(modalSelector) !== null) return
      const el = e.target instanceof Element ? e.target : null
      const htmlEl = e.target instanceof HTMLElement ? e.target : null
      const editing = (htmlEl !== null && htmlEl.isContentEditable)
        || (el !== null && el.closest('input,textarea,select,[contenteditable],[role="dialog"]') !== null)
      if (editing) return
      if (!work.readOnly && e.key.toLowerCase() === 'c' && tab === 'tasks' && (view === 'list' || view === 'board')) {
        e.preventDefault()
        // The list draws the new-task row, so without a list the dialog opens.
        if (visibleEmpty) { setTaskPreset(undefined); setDlg('task') }
        else setComposing('todo')
      }
    }
    window.addEventListener('keydown', on)
    return () => { window.removeEventListener('keydown', on) }
  }, [tab, view, visibleEmpty, work.readOnly])

  const startTaskRun = useCallback((x: Task): void => {
    if (
      work.readOnly
      || x.assignee === null
      || personOf(x.assignee)?.kind !== 'agent'
      || x.status === 'done'
      || x.status === 'canceled'
      || work.runs.some(run => run.task === x.id && run.status === 'running')
    ) {
      setPeekId(x.id)
      return
    }
    const agentId = x.assignee
    void d.act(() => actions.startRun({
      agent: agentId,
      task: x.id,
      project: x.project,
      title: x.title[0],
    }), {
      ok: t('runStarted'),
      onOk: (result) => {
        setPeekId(x.id)
        if (x.status === 'todo' || x.status === 'backlog') {
          void d.patch(x.id, { status: 'progress' })
        }
        const { sessionId, runId } = startedRunIds(result.value)
        void work.openTaskSession?.({
          agent: agentId,
          task: x.id,
          project: x.project,
          title: x.title[0],
          ...(runId === undefined ? {} : { runId }),
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(x.sessionTurnSeq === undefined ? {} : { turnSeq: x.sessionTurnSeq }),
          ...(x.originChannelId === undefined ? {} : { originChannelId: x.originChannelId }),
          ...(x.originMessageId === undefined ? {} : { originMessageId: x.originMessageId }),
          createIfMissing: true,
        })
      },
    })
  }, [d, personOf, t, work])

  const ops: Ops = useMemo(() => ({
    patch: (id, p) => { if (!work.readOnly) void patchTask(id, p) },
    patchMany: (ids, p) => { if (!work.readOnly) d.patchMany(ids, p) },
    add: (title, def) => { void d.create(title, def, { quiet: true }) },
    open: (id, shouldRun) => {
      if (shouldRun === true) {
        const targetTask = knownTasks.find(item => item.id === id)
        if (targetTask !== undefined) {
          startTaskRun(targetTask)
          return
        }
      }
      setPeekId(id)
    },
    askDelete: (ids) => { if (!work.readOnly) setDel(ids) },
    askCancel: (ids) => { if (!work.readOnly) setCancel(ids) },
    merge: (a, b) => { if (!work.readOnly) setMerge([a, b]) },
  }), [d, patchTask, startTaskRun, knownTasks, work.readOnly])

  const toRecord = (f: Filters) => Object.fromEntries((Object.keys(f) as FKey[]).filter(k => f[k].size > 0).map(k => [k, [...f[k]]]))
  const cur: Layout = { view, by, filters: toRecord(filters), q }
  const applyView = (v: SavedView) => {
    const layout = layoutOf(v)
    setView(layout.view); setBy(layout.by as GroupBy)
    const next = emptyFilters()
    for (const [key, ids] of Object.entries(layout.filters) as [FKey, string[]][]) for (const id of ids) next[key].add(id)
    setFilters(next); setQ(layout.q); setActiveView(v.id); setSel(new Set())
  }
  const current = work.views.find(v => v.id === activeView)
  const modified = current !== undefined && JSON.stringify(layoutOf(current)) !== JSON.stringify(cur)
  const menuCtx = { t, fmt, people: work.people, projects: work.projects.filter(p => p.status === 'active'), name, labels: work.labels, personOf }
  const taskRowMenu = (x: Task): kit.MenuEntry[] => taskRowMenuItems(x, {
    patch: (p) => { ops.patch(x.id, p) },
    open: () => { setPeekId(x.id) },
    run: () => { startTaskRun(x) },
    del: () => { setDel([x.id]) },
    dup: () => { ops.add(t('p1Copy', { p1: x.title[0] }), { project: x.project, status: x.status, assignee: x.assignee, labels: x.labels, prio: x.prio, due: x.due, start: x.start }) },
    cancel: () => { setCancel([x.id]) },
    archive: () => { void d.act(() => actions.archiveTask({ id: x.id }), { ok: t('taskArchived') }) },
    manageLabels: () => { setMore('labels') },
  }, { ...menuCtx, canRun: !work.runs.some(run => run.task === x.id && run.status === 'running') })
  const taskDrawerMenu = (x: Task): kit.MenuEntry[] => taskDrawerMenuItems(x, {
    patch: (p) => { ops.patch(x.id, p) },
    manageLabels: () => { setMore('labels') },
    dup: () => { ops.add(t('p1Copy', { p1: x.title[0] }), { project: x.project, status: x.status, assignee: x.assignee, labels: x.labels, prio: x.prio, due: x.due, start: x.start }) },
    cancel: () => { setCancel([x.id]) },
    archive: () => { void d.act(() => actions.archiveTask({ id: x.id }), { ok: t('taskArchived') }) },
    del: () => { setDel([x.id]) },
    onCopy: () => { push({ v: 'success', title: t('linkCopied') }) },
  }, { t, personOf, labels: work.labels })

  const peeked = knownTasks.find(x => x.id === peekId)
  // The id whose task the drawer has shown: a task that leaves afterwards closes the drawer instead of reading as missing.
  const shownPeek = useRef<string | null>(null)
  if (peeked !== undefined) shownPeek.current = peeked.id
  const peekPending = pager.active && peekId !== null && peeked === undefined && shownPeek.current !== peekId
  const navSource = !pager.active
    ? visible
    : complete ? STATUSES.flatMap(status => visible.filter(x => x.status === status)) : pager.loadedTasks
  const order = navSource.map(x => x.id)
  const nav = (dir: 1 | -1): void => {
    if (order.length === 0) return
    setPeekId(order[(order.indexOf(peekId as string) + dir + order.length) % order.length] as string)
  }
  const navProject = (dir: 1 | -1): void => {
    const projectOrder = projects.map(p => p.id)
    if (projectOrder.length === 0) return
    const nextIndex = (projectOrder.indexOf(openProjectId as string) + dir + projectOrder.length) % projectOrder.length
    const nextId = projectOrder[nextIndex]
    if (nextId !== undefined) selectProjectPage(nextId)
  }
  const viewProjectTasks = (p: Project): void => {
    setOpenProjectId(null)
    setFilters({ ...emptyFilters(), project: new Set([p.id]) })
    setTab('tasks')
  }
  const rowMenu = (target: HTMLElement): kit.MenuEntry[] => {
    const id = target.closest('[data-row]')?.getAttribute('data-row')
    const x = id === null || id === undefined ? undefined : knownTasks.find(y => y.id === id)
    if (work.readOnly) {
      return x === undefined ? [] : [
        { id: 'open', label: t('openDetails'), onSelect: () => { setPeekId(x.id) } },
        { id: 'link', label: t('copyLink'), icon: G.copy, onSelect: () => { void navigator.clipboard.writeText(`#/projects/${x.id}`) } },
      ]
    }
    if (x === undefined) return [{ id: 'new', label: t('newTask'), icon: G.plus, shortcut: 'C', onSelect: () => { setTaskPreset(undefined); setDlg('task') } }]
    return taskRowMenu(x)
  }
  const layouts = [
    { id: 'list' as const, label: t('list'), icon: G.list },
    { id: 'board' as const, label: t('board'), icon: G.columns },
    { id: 'timeline' as const, label: t('timeline'), icon: G.gantt },
  ]
  const groupOpts = [
    { id: 'status', label: t('status') },
    { id: 'assignee', label: t('assignee') },
    { id: 'project', label: t('project') },
    { id: 'priority', label: t('priority') },
  ]

  const moreMenu = (
    <kit.Menu align="end" label={t('moreMenu')} width={240}
      trigger={({ ref, onClick }) => <kit.IconButton ref={ref} icon={G.more} label={t('moreMenu')} onClick={onClick} />}
      items={[
        { id: 'labels', label: t('manageLabels'), icon: Tags, disabled: work.readOnly, onSelect: () => { setMore('labels') } },
        { id: 'ms', label: t('milestones2'), icon: Diamond, disabled: work.readOnly, onSelect: () => { setMsProject(projects.find(x => x.status === 'active')?.id ?? ''); setMore('milestones') } },
        { type: 'sep' },
        { id: 'import', label: t('importCsv'), icon: Upload, disabled: work.readOnly, onSelect: () => { setMore('import') } },
        { id: 'export', label: t('export'), icon: Download, onSelect: () => { setMore('export') } },
        { type: 'sep' },
        { id: 'trash', label: t('trashP1', { p1: complete ? work.tasks.filter(x => x.trashed === true).length : '…' }), icon: Trash2, disabled: work.readOnly, onSelect: () => { setMore('trash') } },
        { id: 'activity', label: t('activityMenu'), icon: History, onSelect: () => { setMore('activity') } },
      ]} />
  )

  const viewsMenu = (
    <kit.Menu label={t('views')} width={260}
      trigger={({ ref, onClick, open: isOpen }) => (
        <Button ref={ref} variant="ghost" size="sm" icon={<Bookmark size={14} />} aria-expanded={isOpen} onClick={onClick}>
          {current === undefined ? t('views') : current.name[0]}
          {modified && <span className={css['c3']}>· {t('modified')}</span>}
        </Button>
      )}
      items={[
        ...work.views.map((v): kit.MenuEntry => ({
          id: v.id,
          label: v.name[0],
          checked: v.id === activeView,
          role: 'menuitemradio',
          onSelect: () => { applyView(v) },
        })),
        ...(work.views.length > 0 && (view !== 'list' || modified) ? [{ type: 'sep' } as const] : []),
        ...(current !== undefined && modified ? [
          { id: 'update', icon: Save, label: t('updateViewWithCurrentSettings'), onSelect: () => { void d.act(() => actions.updateView({ id: current.id, patch: { layout: cur.view, group: cur.by, filters: cur.filters, q: cur.q } }), { ok: t('viewUpdated') }) } },
          { id: 'reset', icon: RotateCcw, label: t('resetToSavedView'), onSelect: () => { applyView(current) } },
        ] : []),
        ...(view === 'list' ? [...(work.views.length > 0 ? [{ type: 'sep' } as const] : []), ...groupOpts.map((g): kit.MenuEntry => ({ id: `g-${g.id}`, label: t('groupByP1', { p1: g.label }), checked: by === g.id, role: 'menuitemradio', onSelect: () => { setBy(g.id as GroupBy); setSel(new Set()) } })), { type: 'sep' } as const] : []),
        { id: 'save', label: t('saveCurrentView'), disabled: work.readOnly, onSelect: () => { setDlg('saveview') } },
        { id: 'manage', label: t('manageViews2'), disabled: work.readOnly, onSelect: () => { setMore('views') } },
        ...(activeView === null ? [] : [{ id: 'none', icon: LogOut, label: t('leaveView'), onSelect: () => { setActiveView(null); setFilters(emptyFilters()); setQ('') } }]),
      ]} />
  )

  return (
    <>
      {tab === 'tasks' && (
        <ProjectToolbar>
          <kit.Segmented collapse items={layouts} value={view} onChange={(v) => { setView(v); setComposing(null) }} />
          {moreMenu}
          <Button variant={peeked !== undefined ? 'secondary' : 'primary'} size="sm" icon={<G.plus size={16} />} kbd="C" disabled={work.readOnly} onClick={() => { setTaskPreset(undefined); setDlg('task') }}>{t('newTask')}</Button>
        </ProjectToolbar>
      )}
      {tab === 'projects' && openProject === undefined && (
        <ProjectToolbar>
          <Button variant="primary" size="sm" icon={<G.plus size={16} />} disabled={work.readOnly} onClick={() => { setDlg('project') }}>{t('newProject')}</Button>
        </ProjectToolbar>
      )}
      {tab === 'goals' ? (
        renderGoals !== undefined ? renderGoals(toolbarHost, peekHost) : (
          <EmptyState illustration="goals" title={t('tab.goals')} body={t('goals.unavailable')} />
        )
      ) : tab === 'calendar' ? (
        <CalendarPage embedded state={calendarState ?? state} onRetry={onRetry} openDoc={openDoc} />
      ) : tab === 'projects' ? (
        <div className={css['pj-embed']} data-ro={work.readOnly || undefined}>
          <StateBanners viewer={work.readOnly} offline={work.offline} onRetry={onRetry} />
          <div className={css['pj-body']}>
            {openProject !== undefined ? (
              <ProjectPeek
                key={openProject.id}
                mode="page"
                project={openProject}
                ro={work.readOnly}
                tasks={tasks}
                onClose={closeProjectPage}
                onNav={navProject}
                onViewTasks={viewProjectTasks}
                onOpenTask={revealTask}
                onEdit={setEditProj}
                onMilestones={(p) => { setMsProject(p.id); setMore('milestones') }}
                onNewTask={(p) => { setTaskPreset({ project: p.id }); setDlg('task') }}
                openDoc={openDoc}
              />
            ) : openProjectId !== null && state === 'ready' ? (
              <EmptyState
                illustration="missing"
                title={t('proj.notFoundTitle')}
                body={t('proj.notFound')}
                action={(
                  <Button variant="primary" size="md" onClick={closeProjectPage}>
                    {t('proj.backToProjects')}
                  </Button>
                )}
              />
            ) : (
              <ProjectsOverview
                state={state}
                onRetry={onRetry}
                tasks={tasks}
                onOpenProject={(p) => { selectProjectPage(p.id) }}
                onViewTasks={viewProjectTasks}
                onEditProject={setEditProj}
                onMilestones={(p) => { setMsProject(p.id); setMore('milestones') }}
                onOpenTask={revealTask}
                {...(work.readOnly ? {} : { onNewProject: () => { setDlg('project') } })}
                moreMenu={moreMenu}
              />
            )}
          </div>
        </div>
      ) : (
        <div className={css['pj-embed']} data-ro={work.readOnly || undefined}>
          <StateBanners viewer={work.readOnly} offline={work.offline} onRetry={onRetry} />
          {/* The bar stands during loading too, so the rows do not move when they arrive. */}
          {(phase === 'error' || phase === 'loading' || !empty) && (
            <div className={css['pj-bar']}>
              {viewsMenu}<FilterChips tasks={tasks} filters={filters} setFilters={setFilters}
                counting={!complete} onOpen={complete ? undefined : requestAllTasks} />
              <span className={css['grow']} />
              {searchOpen || q !== ''
                ? <label className={css['pj-search']}><Search size={14} /><input autoFocus value={q} onChange={(e) => { setQ(e.target.value) }} onBlur={() => { if (q === '') setSearchOpen(false) }} placeholder={t('searchTasks')} aria-label={t('searchTasks')} /></label>
                : <kit.IconButton icon={G.search} label={t('searchTasks')} onClick={() => { setSearchOpen(true) }} />}
              {view === 'timeline' && <kit.Segmented collapse value={zoom} onChange={setZoom} items={[{ id: 'week', label: t('weeks') }, { id: 'month', label: t('months') }]} />}
            </div>
          )}
          {phase === 'ok' && pager.active && pager.stale && (
            <div className={css['pj-boardnote']} role="alert">
              <span>{t('board.stale')}</span>
              <Button variant="ghost" size="sm" onClick={pager.retry}>{t('retry')}</Button>
            </div>
          )}
          {phase === 'ok' && hidden.length > 0 && (
            <div className={css['pj-boardnote']} role="status">
              <span>{t('board.matchesFolded', { n: pager.filteredTotal })}</span>
              <Button variant="ghost" size="sm" onClick={() => { for (const status of hidden) boardFold.setFolded(status, false) }}>{t('board.showColumns')}</Button>
            </div>
          )}
          <kit.ContextMenu width={240} items={rowMenu}>
            <div className={css['pj-body']}>
              {phase === 'loading' ? view === 'board' ? <SkeletonColumns /> : <SkeletonRows />
                : phase === 'error' ? (
                  <ErrorState title={t('tasks.loadFailed')} desc={t('error.safeDesc')} retryLabel={t('retry')} onRetry={() => { onRetry(); if (pager.active) pager.retry() }} />
                ) : empty ? (
                  <EmptyState
                    illustration="tasks"
                    title={t('noTasksYet')}
                    body={t('noTasksYetDesc')}
                    action={work.readOnly ? undefined : (
                      <Button variant="primary" size="md" icon={<Plus size={16} />} onClick={() => { setTaskPreset(undefined); setDlg('task') }}>
                        {t('task.new')}
                      </Button>
                    )}
                  />
                ) : visibleEmpty ? (
                  <EmptyState illustration="search-none" title={t('noTasksMatch')} filtered={{ count: t(totalTaskCount === 1 ? 'tasks.one' : 'tasks', { n: totalTaskCount }), text: t('hiddenByFiltersText'), action: t('clearFilters'), onAction: () => { setFilters(emptyFilters()); setQ('') } }} />
                ) : view === 'list' ? <ListView tasks={visible} by={by} ops={ops} peekId={peekId} sel={sel} setSel={setSel} composing={work.readOnly ? null : composing} setComposing={setComposing} total={tasks.length} onManageLabels={() => { setMore('labels') }} />
                  : view === 'board' ? (
                    <div className={cx(css['pj-scroll'], css['pj-scroll-x'])} data-board="">
                      <BoardView
                        tasks={visible}
                        ops={ops}
                        peekId={peekId}
                        composing={work.readOnly ? null : composing}
                        setComposing={setComposing}
                        boardKey={boardKey}
                        foldState={boardFold}
                        pager={pager.active ? pager : undefined}
                      />
                    </div>
                  ) : <TimelineView tasks={visible} ops={ops} peekId={peekId} zoom={zoom} onShowList={() => { setView('list') }} />}
            </div>
          </kit.ContextMenu>
        </div>
      )}
      <ProjectPeekSlot>
        <kit.OverlayPanel className={css['pj-dockpeek']} open={(peeked !== undefined || peekPending) && tab === 'tasks'} onClose={() => { setPeekId(null) }} dockKey="peek.projects" label={t('taskDetails')}>
          {peeked !== undefined ? (
            <Peek key={peeked.id} task={peeked} all={knownTasks}
              allPending={complete ? undefined : <AllTasksState state={allTasks} onRetry={onRetry} />}
              onPatch={p => patchTask(peeked.id, p)} onClose={() => { setPeekId(null) }}
              onNav={nav}
              onOpen={setPeekId} menu={work.readOnly ? undefined : taskDrawerMenu(peeked)} onManageLabels={() => { setMore('labels') }}
              onMilestones={() => { setMsProject(peeked.project); setMore('milestones') }}
              openDoc={openDoc} />
          ) : peekPending && (complete
            ? <EmptyState compact illustration="missing" title={t('entity.taskNotFoundTitle')} body={t('entity.taskNotFound')} />
            : <AllTasksState state={allTasks} onRetry={onRetry} />)}
        </kit.OverlayPanel>
      </ProjectPeekSlot>
      {dlg === 'task' && (
        <NewTaskDialog
          {...(taskPreset === undefined ? {} : { preset: taskPreset })}
          onClose={() => { setDlg(null); setTaskPreset(undefined) }}
          onCreate={(title, def) => {
            void d.create(title, def, {
              onId: (createdId) => { if (tab === 'tasks') setPeekId(createdId) },
            })
          }}
        />
      )}
      {dlg === 'project' && (
        <NewProjectDialog
          onClose={() => { setDlg(null) }}
          onCreate={(p) => {
            void d.act(() => actions.createProject({ ...p }), { ok: t('createdProjectP1', { p1: p.name }) }).then((r) => {
              if (r.ok) {
                setOpenProjectId(null)
                setTab('projects')
              }
            })
          }}
        />
      )}
      {dlg === 'saveview' && <SaveViewDialog draft={{ view: cur.view, by: cur.by, filters: cur.filters, q: cur.q }} onClose={() => { setDlg(null) }} onSaved={setActiveView} />}
      {waiting && (
        <Dialog title={t('board.allTasksTitle')} width={440} closeLabel={t('close')}
          onClose={() => { setMore(null); setDel(null); setMerge(null); setCancel(null) }}>
          <AllTasksState state={allTasks} onRetry={onRetry} />
        </Dialog>
      )}
      {!waiting && del !== null && <DeleteTaskDialog tasks={knownTasks.filter(x => del.includes(x.id))} onClose={() => { setDel(null) }}
        onConfirm={() => { void d.remove(del); setPeekId(p => (p !== null && del.includes(p) ? null : p)) }} />}
      {!waiting && more === 'labels' && <ManageLabelsDialog onClose={() => { setMore(null) }} onShow={(id) => { setOpenProjectId(null); setTab('tasks'); setFilters({ ...emptyFilters(), label: new Set([id]) }); setActiveView(null) }} />}
      {more === 'activity' && <ActivityDialog onClose={() => { setMore(null) }} onOpenTask={revealTask} />}
      {more === 'views' && <ManageViewsDialog onClose={() => { setMore(null) }} />}
      {!waiting && more === 'import' && <ImportDialog onClose={() => { setMore(null) }} />}
      {!waiting && more === 'export' && <ExportDialog tasks={visible} onClose={() => { setMore(null) }} />}
      {!waiting && more === 'trash' && <TrashDialog onClose={() => { setMore(null) }} />}
      {!waiting && more === 'milestones' && <MilestonesDialog project={msProject} onClose={() => { setMore(null) }} />}
      {editProj !== null && <ProjectDialog project={editProj} onClose={() => { setEditProj(null) }} />}
      {!waiting && merge !== null && (
        <MergeTasksDialog ids={merge} tasks={knownTasks} onClose={() => { setMerge(null) }} onDone={() => { setSel(new Set()) }} />
      )}
      {!waiting && cancel !== null && (
        <CancelTaskDialog tasks={knownTasks.filter(x => cancel.includes(x.id))} onClose={() => { setCancel(null) }}
          onDone={() => { setSel(new Set()) }} />
      )}
      {d.node}
      <span hidden>{filterCount(filters)}</span>
    </>
  )
}

/** The visible state of reading the whole task list. */
function AllTasksState({ state, onRetry }: { readonly state: 'loading' | 'error' | 'ready'; readonly onRetry: () => void }) {
  const t = useT()
  return state === 'error' ? (
    <div className={css['pj-boardnote']} role="alert">
      <span>{t('board.allTasksFailed')}</span>
      <Button variant="ghost" size="sm" onClick={onRetry}>{t('retry')}</Button>
    </div>
  ) : (
    <div className={css['pj-boardnote']} role="status">{t('board.allTasksLoading')}</div>
  )
}

function SkeletonRows() {
  const t = useT()
  return (
    <div className={css['pj-pad']} role="status" aria-busy="true" aria-label={t('loading.label')}>
      {[5, 3, 4].map((n, g) => (
        <div key={g} style={{ marginBottom: 20 }}>
          <div className={cx(css['row'], css['gap2'])} style={{ height: 34 }}><div className={css['sk']} style={{ width: 16, height: 16 }} /><div className={css['sk']} style={{ width: 90 + g * 20, height: 12 }} /></div>
          {Array.from({ length: n }, (_, i) => (
            <div key={i} className={cx(css['row'], css['gap3'])} style={{ height: 36 }}>
              <div className={css['sk']} style={{ width: 16, height: 16 }} /><div className={css['sk']} style={{ width: 52, height: 10 }} /><div className={css['sk']} style={{ width: 16, height: 16 }} />
              <div className={css['sk']} style={{ width: `${34 + ((i * 17 + g * 11) % 30)}%`, height: 12 }} /><span className={css['grow']} /><div className={css['sk']} style={{ width: 44, height: 10 }} /><div className={css['sk']} style={{ width: 20, height: 20 }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function SkeletonColumns() {
  const t = useT()
  return (
    <div className={cx(css['pj-pad'], css['row'], css['gap3'])} style={{ alignItems: 'flex-start' }} role="status" aria-busy="true" aria-label={t('loading.label')}>
      {[3, 4, 2, 2].map((n, column) => (
        <div key={column} className={css['grow']}>
          <div className={css['sk']} style={{ width: 90, height: 12, margin: '10px 0' }} />
          {Array.from({ length: n }, (_, i) => <div key={i} className={css['sk']} style={{ width: '100%', height: 84, marginTop: 8 }} />)}
        </div>
      ))}
    </div>
  )
}
