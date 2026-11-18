/** Project and task workbench over the authorized space ledger and existing execution surfaces. */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import { Button, Input, Modal, Pill, SegmentedTabs, StateDot, Tooltip, IconPlusOutlineRegular,
  IconFolderOpenOutlineRegular, IconChevronRightOutlineRegular, IconPinOutlineRegular, IconPinFillRegular,
  IconAgentPresetOutlineRegular, IconCloseOutlineRegular, IconDeliverDocRegular, IconSearchOutlineRegular,
  IconBranchOutlineRegular, IconClockOutlineRegular,
  IconWarningOutlineRegular, IconChecklistOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { teamMembers, teamTasks, teamTaskPage } from '@moonweaveai/dsh-space/types'
import type { ProjectApplyRequest, ProjectOverview, ProjectResourceRef, TeamTask, TeamTaskGroup } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen, TeamWorkbenchSelection } from './store.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { SpaceExecutionOverlays } from './SpacePage.tsx'
import { SpaceTaskPeek } from './SpaceTaskPeek.tsx'
import { SpaceTaskLocation } from './SpaceTaskLocation.tsx'
import { SpaceTeamActivity } from './SpaceTeamActivity.tsx'
import { SpaceStructuredPlan } from './SpaceStructuredPlan.tsx'
import { SpaceProjectMap } from './SpaceProjectMap.tsx'
import { SpaceProjectExecution } from './SpaceNativeWork.tsx'
import { VerificationHistory } from './VerificationHistory.tsx'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import { teamTaskLabel } from './team-presentation.ts'
import { TASK_VIEWS, healthTone, inTaskView, nextMilestone, participantAvatars, projectRatio, relativeTime, ringTone, taskTone,
  type TaskView } from './team-view.ts'
import { AvatarStack, ProgressRing, StatusChip } from './SpaceWorkVisuals.tsx'
import css from './SpaceTeamWorkbench.module.css'

const BOARD_FILTERS = ['all', 'mine', 'agent', 'overdue'] as const
type BoardFilter = typeof BOARD_FILTERS[number]
type WorkbenchView = 'projects' | 'tasks' | 'board' | 'timeline' | 'graph'

// The five line icons used by the project workbench in ui-showcase.
const WORKBENCH_TAB_ICONS = {
  projects: <><path d="m12 4 8.5 4.5L12 13 3.5 8.5z" /><path d="m3.5 12.5 8.5 4.5 8.5-4.5M3.5 16.5 12 21l8.5-4.5" /></>,
  tasks: <><path d="M9 6.5h11M9 12h11M9 17.5h11" />
    <circle cx="4.8" cy="6.5" r=".9" fill="currentColor" stroke="none" />
    <circle cx="4.8" cy="12" r=".9" fill="currentColor" stroke="none" />
    <circle cx="4.8" cy="17.5" r=".9" fill="currentColor" stroke="none" /></>,
  board: <><rect x="4" y="4.5" width="4.8" height="15" rx="1.4" />
    <rect x="9.6" y="4.5" width="4.8" height="9" rx="1.4" />
    <rect x="15.2" y="4.5" width="4.8" height="12" rx="1.4" /></>,
  timeline: <><circle cx="6.5" cy="5.5" r="2" /><circle cx="6.5" cy="18.5" r="2" /><circle cx="17.5" cy="8.5" r="2" />
    <path d="M6.5 7.5v9M17.5 10.5c0 3-4.5 3-9 6" /></>,
  graph: <><rect x="9" y="3.5" width="6" height="5" rx="1.5" />
    <rect x="3" y="15.5" width="6" height="5" rx="1.5" /><rect x="15" y="15.5" width="6" height="5" rx="1.5" />
    <path d="M12 8.5V12M6 15.5V12h12v3.5" /></>,
} as const satisfies Record<WorkbenchView, ReactNode>

function workbenchTabLabel(view: WorkbenchView, label: string) {
  return <><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{WORKBENCH_TAB_ICONS[view]}</svg>{label}</>
}

type WorkbenchProps = SpaceInjected & PropsRuntime<'main'>
const GROUPS: readonly TeamTaskGroup[] = ['needsAttention', 'inProgress', 'notStarted', 'recentComplete']
const EMPTY_SELECTION: TeamWorkbenchSelection = { mode: 'projects', projectId: null, taskId: null,
  taskProjectFilterId: null, projectQuery: '', taskQuery: '', pinnedProjectIds: [], aiBinding: { mode: 'follow' } }

/**
 * Keep project and task navigation independent from live run ownership.
 * @param props - authorized space snapshot, shared viewing state, and existing page and Session commands.
 * @returns bounded work lists, the selected overview, and persistent background activity.
 */
export function SpaceTeamWorkbench(props: WorkbenchProps) {
  const identity = props.useSpace(value => JSON.stringify([value.spaceId, value.actorId]))
  return <Workbench key={identity} {...props} />
}

function Workbench(props: WorkbenchProps) {
  const { t, actions, navigate, openPage, openSession } = props
  const screen = props.useSpace(value => value)
  const teamResource = props.useResource<'team'>(screen.spaceId === null ? '' : teamAddress(screen.spaceId, screen.actorId ?? 'owner', 'overview'))
  const denied = teamResourceDenied(teamResource)
  const overview = !denied && teamResource.value?.kind === 'overview' ? teamResource.value.value : undefined
  const snapshot = denied ? null : screen.snapshot
  const selection = screen.teamWorkbenches?.[JSON.stringify([screen.spaceId, screen.actorId ?? 'owner'])] ?? EMPTY_SELECTION
  const [creating, setCreating] = useState<'project' | 'task' | null>(null)
  const [newTitle, setNewTitle] = useState('')
  const [newGoal, setNewGoal] = useState('')
  const [parent, setParent] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const [projectLimit, setProjectLimit] = useState(12)
  const [aiError, setAIError] = useState<string | null>(null)
  const [taskView, setTaskView] = useState<TaskView>('all')
  const [boardFilter, setBoardFilter] = useState<BoardFilter>('all')
  const [alternateView, setAlternateView] = useState<Exclude<WorkbenchView, 'projects' | 'tasks'> | null>(null)
  const [quickTask, setQuickTask] = useState('')
  const [quickAdding, setQuickAdding] = useState(false)
  const quickRequest = useRef(randomUUID())
  const view: WorkbenchView = alternateView ?? selection.mode
  const [now] = useState(() => Date.now())
  const searchRef = useRef<HTMLInputElement>(null)
  const createRequest = useRef(randomUUID())
  const tabsId = useId()
  const projects = snapshot?.projects ?? []
  const members = snapshot === null ? [] : teamMembers(snapshot)
  const currentProjects = projects.filter(project => selection.showArchived === true || project.status === 'active')
  const project = currentProjects.find(item => item.projectId === selection.projectId) ?? currentProjects[0]
  const liveTasks = new Map(overview?.groups.flatMap(group => group.items.map(task => [task.id, task] as const)))
  const attentionTaskIds = new Set([...(overview?.attentionTaskIds ?? []), ...projects.flatMap(project => project.attentionTaskIds)])
  const tasks = snapshot === null ? [] : teamTasks(snapshot, new Date().toISOString(), true).map((task) => {
    const live = liveTasks.get(task.id)
    const projected = live ?? task
    return attentionTaskIds.has(task.id) ? { ...projected, group: 'needsAttention' as const,
      stage: live?.stage ?? t('teams.group.needsAttention'),
    } : projected
  })
  const filter = projects.find(item => item.projectId === selection.taskProjectFilterId)
  const taskScope = filter === undefined ? tasks : tasks.filter(task => filter.taskIds.includes(task.id))
  const task = taskScope.find(item => item.id === selection.taskId) ?? taskScope.find(item => item.group !== 'history') ?? taskScope[0]
  const query = selection.mode === 'projects' && view !== 'board' ? selection.projectQuery : selection.taskQuery
  const matchingProjects = currentProjects.filter(item => `${item.title} ${item.description}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
    .toSorted((a, b) => Number(selection.pinnedProjectIds.includes(b.projectId)) - Number(selection.pinnedProjectIds.includes(a.projectId))
      || Number(b.health === 'needs_attention' || b.health === 'at_risk') - Number(a.health === 'needs_attention' || a.health === 'at_risk')
      || (snapshot?.recentVisits.find(item => item.pageId === b.projectId)?.visitedAt ?? '').localeCompare(
        snapshot?.recentVisits.find(item => item.pageId === a.projectId)?.visitedAt ?? '')
      || a.createdAt.localeCompare(b.createdAt) || a.projectId.localeCompare(b.projectId))
  const searchedTasks = taskScope.filter(item => `${item.title} ${teamTaskLabel(item, t)} ${snapshot?.agents.find(agent => agent.id === item.assigneeId)?.name ?? ''}`
    .toLocaleLowerCase().includes(selection.taskQuery.toLocaleLowerCase()))
  const matchingTasks = searchedTasks.filter(item => inTaskView(item, taskView))
  const boardTasks = searchedTasks.filter((task) => {
    if (boardFilter === 'all') return true
    if (boardFilter === 'mine') return task.assigneeId === (screen.actorId ?? 'owner')
    if (boardFilter === 'agent') return snapshot?.agents.some(agent => agent.id === task.assigneeId) === true
    const dueAt = snapshot?.pages.find(page => page.id === task.id)?.dueAt
    return task.status !== 'done' && task.status !== 'cancelled' && dueAt != null && Date.parse(dueAt) < now
  })
  const running = tasks.filter(item => item.activeRunCount > 0).length
  const attention = tasks.filter(item => item.group === 'needsAttention').length
  const completionCutoff = Date.now()
  const weekStart = new Date(completionCutoff)
  weekStart.setHours(0, 0, 0, 0)
  weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7)
  const completedThisWeek = tasks.filter((item) => {
    if (item.status !== 'done' || item.acceptedAt === null || item.verificationFor !== undefined) return false
    const acceptedAt = Date.parse(item.acceptedAt)
    return acceptedAt >= weekStart.getTime() && acceptedAt <= completionCutoff
  }).length
  const focus = selection.aiBinding.mode === 'pinned' ? selection.aiBinding
    : selection.mode === 'projects' && project !== undefined ? { type: 'project' as const, id: project.projectId }
      : task === undefined ? null : { type: 'task' as const, id: task.id }
  const focusProject = focus?.type === 'project' ? projects.find(item => item.projectId === focus.id) : undefined
  const focusTask = focus?.type === 'task' ? tasks.find(item => item.id === focus.id) : undefined
  const focusTitle = focusProject?.title ?? focusTask?.title
  const selectTask = (id: string): void => { setAlternateView(null); actions.setTeamSelection({ taskId: id, mode: 'tasks' }); setNavigationOpen(false) }
  const viewTasks = (id: string): void => {
    setAlternateView(null)
    const next = projects.find(item => item.projectId === id)
    actions.setTeamSelection({ mode: 'tasks', taskProjectFilterId: id, taskQuery: '',
      ...(next?.taskIds.includes(selection.taskId ?? '') === true ? {} : { taskId: next?.taskIds[0] ?? null }) })
    setNavigationOpen(false)
  }
  const canCreate = snapshot !== null && (snapshot.canCreateRoot || snapshot.creatableParentPageIds.length > 0)
  const startCreation = (kind: 'project' | 'task' = selection.mode === 'projects' ? 'project' : 'task'): void => {
    setNewTitle(''); setNewGoal(''); createRequest.current = randomUUID()
    setParent(snapshot?.canCreateRoot === true ? null : snapshot?.creatableParentPageIds[0] ?? null)
    setCreating(kind)
  }
  const focusSearch = (event: KeyboardEvent<HTMLElement>): void => {
    const target = event.target as HTMLElement
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
    if (target.matches('input, textarea, select, [contenteditable]')) return
    event.preventDefault(); searchRef.current?.focus()
  }
  const moveFocus = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-nav-item]')]
    const index = items.indexOf(document.activeElement as HTMLElement)
    if (index === -1) return
    event.preventDefault()
    items[Math.min(items.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }
  const navigation = snapshot === null ? null : <>
    <div className={css.navHeading}><h2>{t(selection.mode === 'projects' ? 'workbench.projectList' : 'teams.tasks')}
      <span className={css.navCount}>{selection.mode === 'projects' ? matchingProjects.length : matchingTasks.length}</span></h2>
    <Tooltip label={t(selection.mode === 'projects' ? 'workbench.newProject' : 'task.new')}><Button size="sm" variant="ghost"
      aria-label={t(selection.mode === 'projects' ? 'workbench.newProject' : 'task.new')}
      disabled={!snapshot.canCreateRoot && snapshot.creatableParentPageIds.length === 0} onClick={() => { startCreation() }}>
      <IconPlusOutlineRegular size={16} />
      {selection.mode === 'projects' ? t('workbench.newProject') : null}
    </Button>
    </Tooltip>
    </div>
    <div className={css.search}>
      <Input ref={searchRef} icon={<IconSearchOutlineRegular size={14} />} value={query}
        aria-label={t(selection.mode === 'projects' ? 'workbench.searchProjects' : 'workbench.searchTasks')}
        placeholder={t(selection.mode === 'projects' ? 'workbench.searchProjects' : 'workbench.searchTasks')}
        onChange={(event) => { actions.setTeamSelection(selection.mode === 'projects' ? { projectQuery: event.target.value } : { taskQuery: event.target.value }) }} />
      <kbd className={css.shortcut} title={t('workbench.searchShortcut')} aria-hidden="true">/</kbd>
    </div>
    {selection.mode !== 'tasks' ? null : <div className={css.views} role="group" aria-label={t('workbench.views')}>
      {TASK_VIEWS.map(view => <Pill key={view} active={taskView === view} aria-pressed={taskView === view}
        onClick={() => { setTaskView(view) }}>{t(`workbench.view.${view}`)}
        <span className={css.viewCount}>{searchedTasks.filter(item => inTaskView(item, view)).length}</span></Pill>)}
    </div>}
    {selection.mode !== 'tasks' || filter === undefined ? null : <div className={css.filter}>
      <span>{t('workbench.filtered', { title: filter.title })}</span>
      <Tooltip label={t('workbench.clearFilter')}><Button size="sm" variant="ghost" aria-label={t('workbench.clearFilter')}
        onClick={() => { actions.setTeamSelection({ taskProjectFilterId: null }) }}>
        <IconCloseOutlineRegular size={14} />
      </Button>
      </Tooltip>
    </div>}
    <div className={css.navScroll} role="tabpanel" id={`${tabsId}-${selection.mode}-panel`} aria-labelledby={`${tabsId}-${selection.mode}`} onKeyDown={moveFocus}>
      {selection.mode === 'projects' ? <>
        {matchingProjects.length === 0 ? <p className={css.emptyLine}>{t(currentProjects.length === 0 ? 'workbench.noProjects' : 'workbench.noMatches')}</p>
          : <>
            <div className={css.projectTableHeading} aria-hidden="true"><span>{t('workbench.projects')}</span>
              <span>{t('workbench.projectHealth')}</span><span>{t('workbench.progressColumn')}</span>
              <span>{t('workbench.peopleAgents')}</span><span>{t('workbench.milestonesColumn')}</span></div>
            {matchingProjects.slice(0, projectLimit).map((item) => {
              const attention = tasks.filter(task => item.taskIds.includes(task.id) && task.group === 'needsAttention').length
              const ratio = projectRatio(item)
              const next = nextMilestone(item)
              const people = participantAvatars(item, members, screen.avatars)
              return <button type="button" key={item.projectId} className={css.projectCard} data-nav-item data-health={item.health}
                aria-current={project?.projectId === item.projectId ? 'true' : undefined}
                onClick={() => { actions.setTeamSelection({ projectId: item.projectId }); setNavigationOpen(false) }}>
                <span className={css.cardBody}><strong>{item.title}</strong><small>
                  {t('workbench.runningCount', { count: item.taskCounts.inProgress })} · {t('workbench.attentionCount', { count: attention })}</small>
                </span>
                <span className={css.rowHealth}><StatusChip tone={healthTone(item.health)}>{t(`workbench.health.${item.health}`)}</StatusChip></span>
                <span className={css.projectRowProgress}>{ratio === null
                  ? <span title={t('workbench.progressUnmeasured')}>–</span>
                  : <><progress value={ratio} max={1} aria-label={t('workbench.progressPercent', { percent: Math.round(ratio * 100) })} />
                    <span>{Math.round(ratio * 100)}%</span></>}</span>
                <span className={css.cardAside}>
                  {selection.pinnedProjectIds.includes(item.projectId) ? <IconPinFillRegular size={12} /> : null}
                  {item.health !== 'needs_attention' && item.health !== 'at_risk' ? null : <StateDot state="warning" size={8} />}
                  <AvatarStack people={people} limit={3} label={t('workbench.participantsLabel', { names: people.map(person => person.name).join(', ') })} />
                </span>
                <span className={css.rowMilestone}>{next ?? (item.milestones.length === 0 ? t('teams.none') : t('workbench.allMilestonesAccepted'))}</span>
              </button>
            })}</>}
        {matchingProjects.length <= projectLimit ? null : <Button size="sm" variant="ghost" onClick={() => { setProjectLimit(value => value + 12) }}>{t('teams.more')}</Button>}
        <label className={css.archivedToggle}>
          <input type="checkbox" checked={selection.showArchived === true} onChange={(event) => { actions.setTeamSelection({ showArchived: event.target.checked }) }} />{t('workbench.showArchived')}</label>
      </> : <>
        {canCreate ? <form className={css.quickTask} onSubmit={(event) => {
          event.preventDefault()
          const title = quickTask.trim()
          if (title === '' || quickAdding) return
          const target = filter?.projectId
          const parent = target !== undefined && snapshot.creatableParentPageIds.includes(target) ? target
            : snapshot.canCreateRoot ? null : snapshot.creatableParentPageIds[0] ?? null
          setQuickAdding(true)
          void actions.createTeamTask(title, parent, quickRequest.current).then((created) => {
            if (created) { setQuickTask(''); quickRequest.current = randomUUID() }
          }).finally(() => { setQuickAdding(false) })
        }}><Input aria-label={t('workbench.quickTask')} placeholder={t('workbench.quickTask')}
            icon={<IconPlusOutlineRegular size={16} />} value={quickTask} maxLength={200} disabled={quickAdding}
            onChange={(event) => { setQuickTask(event.target.value); quickRequest.current = randomUUID() }} />
          <Button size="sm" type="submit" variant="outline" disabled={quickAdding || quickTask.trim() === ''}>{t('task.new')}</Button></form> : null}
        {[...GROUPS, 'history' as const].filter(group => taskView === 'all' ? group !== 'history' || matchingTasks.some(task => task.group === 'history')
          : matchingTasks.some(task => task.group === group)).map(group => <WorkbenchTaskGroup
          key={`${group}:${selection.taskProjectFilterId}:${selection.taskQuery}:${taskView}`} group={group} forceOpen={taskView !== 'all'}
          tasks={matchingTasks} selectedId={task?.id} snapshot={snapshot} avatars={screen.avatars} now={now} t={t}
          onSelect={selectTask} onOpenPage={openPage} onOpenSession={openSession} />)}
        {matchingTasks.length > 0 ? null : <div className={css.listEmpty}><IconChecklistOutlineRegular size={20} />
          <p>{t(tasks.length === 0 ? 'workbench.noTasksYet' : 'workbench.emptyView')}</p>
          {tasks.length === 0 ? <small>{t('workbench.noTasksHint')}</small> : null}</div>}
      </>}
    </div>
  </>
  return <div className={css.page} data-team-workbench onKeyDown={focusSearch}>
    <header className={css.header} data-window-drag>
      <div className={css.appBreadcrumb}>
        <span>{snapshot?.space.title ?? t('teams.chooseSpace')}</span>
        <IconChevronRightOutlineRegular size={14} />
        <strong>{t('teams.panel')}</strong>
      </div>
      <div className={css.headerActions}>
        <Button size="sm" variant="ghost" onClick={() => { navigate('settings') }}>{t('settings.heading')}</Button>
        <Button size="sm" variant="primary" disabled={!canCreate} onClick={() => { startCreation('task') }}>
          <IconPlusOutlineRegular size={14} />{t('task.new')}</Button>
      </div>
    </header>
    {screen.spaceId === null ? <main className={css.empty}>
      <span className={css.emptyTile}><IconFolderOpenOutlineRegular size={22} /></span>
      <p>{t('teams.chooseSpace')}</p>
      <Button onClick={() => { navigate('home') }}>{t('entry.home')}</Button>
    </main>
      : snapshot === null ? <main className={css.empty}>{teamResource.status === 'failed' || screen.status === 'error'
        ? <><span className={css.emptyTile} data-tone="error"><IconWarningOutlineRegular size={22} /></span>
          <p className={css.errorLine} role="alert">{teamResource.failure?.message ?? screen.error ?? t('teams.loadFailed')}</p>
          <Button onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></>
        : <StateDot state="ongoing" size={24} />}</main> : <>
        <div className={css.workspaceHeading}><span>{snapshot.space.title}</span><h1>{t('teams.panel')}</h1></div>
        {screen.error === null ? null : <div className={css.notice} role="alert">{screen.error}<Button size="sm" variant="ghost"
          onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></div>}
        <div className={css.modeBar}>
          <div className={css.modeScroll}>
            <SegmentedTabs<WorkbenchView> label={t('workbench.mode')} appearance="line" value={view}
              className={css.modeTabs}
              onChange={(mode) => {
                if (mode === 'tasks' || mode === 'projects') {
                  setAlternateView(null)
                  actions.setTeamSelection(mode === 'tasks' ? { mode, taskProjectFilterId: null } : { mode })
                } else setAlternateView(mode)
              }}
              items={[{ value: 'projects', label: workbenchTabLabel('projects', t('workbench.overview')), id: `${tabsId}-projects`, panelId: `${tabsId}-projects-panel` },
                { value: 'tasks', label: workbenchTabLabel('tasks', t('teams.tasks')), id: `${tabsId}-tasks`, panelId: `${tabsId}-tasks-panel` },
                { value: 'board', label: workbenchTabLabel('board', t('view.board')), id: `${tabsId}-board`, panelId: `${tabsId}-board-panel` },
                { value: 'timeline', label: workbenchTabLabel('timeline', t('workbench.timeline')), id: `${tabsId}-timeline`, panelId: `${tabsId}-timeline-panel` },
                { value: 'graph', label: workbenchTabLabel('graph', t('workbench.graph')), id: `${tabsId}-graph`, panelId: `${tabsId}-graph-panel` }]} />
          </div>
          {view !== 'tasks' ? null : <div className={css.mobileNavigation}>
            <Tooltip label={t('teams.tasks')}>
              <Button size="sm" variant="ghost" aria-label={t('teams.tasks')} onClick={() => { setNavigationOpen(true) }}>
                <IconFolderOpenOutlineRegular size={16} /><IconChevronRightOutlineRegular size={12} /></Button>
            </Tooltip>
          </div>}
        </div>
        {view !== 'projects' ? null : <div className={css.summary} aria-label={t('workbench.overview')}>
          <span className={css.stat} data-tone="idle"><IconFolderOpenOutlineRegular size={14} />
            <strong>{projects.filter(item => item.status === 'active').length}<small> / {projects.length}</small></strong><small>{t('workbench.activeProjects')}</small></span>
          <span className={css.stat} data-tone={completedThisWeek > 0 ? 'success' : 'idle'}>
            <IconChecklistOutlineRegular size={14} />
            <strong>{completedThisWeek}</strong><small>{t('workbench.completedThisWeek')}</small></span>
          <span className={css.stat} data-tone={attention > 0 ? 'warning' : 'idle'}>
            <StateDot state={attention > 0 ? 'warning' : 'idle'} />
            <strong>{attention}</strong><small>{t('teams.group.needsAttention')}</small></span>
        </div>}
        {view === 'board' ? <section className={css.alternatePanel} role="tabpanel" id={`${tabsId}-board-panel`} aria-labelledby={`${tabsId}-board`}>
          <div className={css.boardTools}><Input ref={searchRef} icon={<IconSearchOutlineRegular size={14} />}
            aria-label={t('workbench.searchTasks')} placeholder={t('workbench.searchTasks')} value={selection.taskQuery}
            onChange={(event) => { actions.setTeamSelection({ taskQuery: event.target.value }) }} />
          <Button size="sm" variant="outline" disabled={!canCreate} onClick={() => { startCreation('task') }}><IconPlusOutlineRegular size={14} />{t('task.new')}</Button></div>
          <div className={css.boardFilters} role="group" aria-label={t('workbench.views')}>
            {BOARD_FILTERS.map(item => <Pill key={item} active={boardFilter === item} aria-pressed={boardFilter === item}
              onClick={() => { setBoardFilter(item) }}>{t(`workbench.board.${item}`)}</Pill>)}
            {filter === undefined ? null : <Pill active aria-label={t('workbench.clearFilter')}
              onClick={() => { actions.setTeamSelection({ taskProjectFilterId: null }) }}>
              {filter.title}<IconCloseOutlineRegular size={13} /></Pill>}
          </div>
          <WorkbenchBoard tasks={boardTasks} snapshot={snapshot} avatars={screen.avatars} t={t} onSelect={selectTask}
            onStart={id => props.humanTask(id, 'start')} />
        </section> : view === 'timeline' || view === 'graph' ? <section className={css.alternatePanel} role="tabpanel"
          id={`${tabsId}-${view}-panel`} aria-labelledby={`${tabsId}-${view}`}>
          {project === undefined ? <div className={css.empty}><p>{t('workbench.noProjects')}</p>
            <Button variant="primary" disabled={!canCreate} onClick={() => { startCreation('project') }}>{t('workbench.newProject')}</Button></div> : <>
            <label className={css.mapPicker}>
              {view === 'timeline' ? <IconClockOutlineRegular size={16} /> : <IconBranchOutlineRegular size={16} />}
              <span>{t('workbench.projects')}</span>
              <select value={project.projectId} onChange={(event) => { actions.setTeamSelection({ projectId: event.target.value }) }}>
                {currentProjects.map(item => <option key={item.projectId} value={item.projectId}>{item.title}</option>)}</select>
            </label>
            <ProjectMapPanel key={`${project.projectId}:${view}`} {...props} screen={{ ...screen, snapshot }} project={project}
              tasks={tasks.filter(item => project.taskIds.includes(item.id))} initialView={view === 'timeline' ? 'gantt' : 'graph'}
              onTasks={viewTasks} onTask={selectTask} />
          </>}
        </section> :
          <div className={css.canvas} data-mode={view}>
            {navigationOpen ? null : <aside className={css.navigation} aria-label={t('workbench.mode')}>{navigation}</aside>}

            <main className={css.main}>
              <div className={css.collaboration} aria-label={t('workbench.scope')}><IconAgentPresetOutlineRegular size={18} />
                <span className={css.collaborationTitle} title={`${t(selection.aiBinding.mode === 'pinned' ? 'workbench.pinned' : 'workbench.follow')} · ${focusTitle ?? t('workbench.noSelection')}`}>
                  {focusTitle ?? t(focus === null ? 'workbench.noSelection' : 'workbench.unavailableFocus')}</span>
                <Tooltip label={t(selection.aiBinding.mode === 'pinned' ? 'workbench.unpin' : 'workbench.pin')}>
                  <Button size="sm" variant="ghost"
                    aria-label={t(selection.aiBinding.mode === 'pinned' ? 'workbench.unpin' : 'workbench.pin')} aria-pressed={selection.aiBinding.mode === 'pinned'} disabled={focus === null}
                    onClick={() => { if (focus !== null) actions.setTeamSelection({ aiBinding: selection.aiBinding.mode === 'pinned' ? { mode: 'follow' } : { mode: 'pinned', type: focus.type, id: focus.id } }) }}>
                    {selection.aiBinding.mode === 'pinned' ? <IconPinFillRegular size={16} /> : <IconPinOutlineRegular size={16} />}</Button>
                </Tooltip>
                <Button size="sm" variant="ghost" aria-label={t('workbench.openAI')} disabled={focusTitle === undefined} onClick={() => {
                  setAIError(null)
                  const latest = snapshot.runs.filter(run => focusTask?.id === run.taskPageId && run.sessionId !== null)
                    .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
                  void props.openTeamCollaboration(latest?.sessionId ?? undefined).catch((error: unknown) => {
                    setAIError(error instanceof Error ? error.message : String(error))
                  })
                }}>{t('workbench.openAICompact')}</Button>
              </div>
              {aiError === null ? null : <p className={css.notice} role="alert">{aiError}</p>}
              {selection.mode === 'projects' ? project === undefined ? <div className={css.empty}>
                <span className={css.emptyTile}><IconFolderOpenOutlineRegular size={26} /></span><h2>{t('workbench.noProjects')}</h2><p>{t('workbench.noProjectsHint')}</p>
                <Button variant="primary" disabled={!snapshot.canCreateRoot && snapshot.creatableParentPageIds.length === 0} onClick={() => { startCreation() }}>{t('workbench.newProject')}</Button>
              </div>
                : <ProjectOverviewPanel key={project.projectId} {...props} screen={{ ...screen, snapshot }} project={project} tasks={tasks}
                  selection={selection} onTasks={viewTasks} onTask={selectTask} />
                : task === undefined ? <div className={css.empty}>
                  <span className={css.emptyTile}><IconChecklistOutlineRegular size={26} /></span>
                  <p>{t('workbench.chooseTask')}</p>
                  <Button onClick={() => { startCreation() }}>{t('task.new')}</Button>
                </div>
                  : <div className={css.taskDetail}>
                    <SpaceTaskPeek key={task.id} {...props} taskId={task.id} screen={screen} embedded onClose={() => { actions.setTeamSelection({ mode: 'projects' }) }} />
                    <TaskAssociations key={`relations:${task.id}`} {...props} screen={{ ...screen, snapshot }} task={task} />
                    <SpaceStructuredPlan key={`plan:${task.id}`} ownerPageId={task.id} defaultGoal={snapshot.taskMeta.find(meta => meta.pageId === task.id)?.objective ?? task.title}
                      state={snapshot.structuredPlans.find(plan => plan.ownerPageId === task.id)}
                      tasks={[task]}
                      editable={snapshot.creatableParentPageIds.includes(task.id)}
                      t={t} actions={actions} /></div>}
            </main>
          </div>}
        <footer className={css.activity}><button type="button" className={css.activityToggle} aria-expanded={activityOpen}
          onClick={() => { setActivityOpen(value => !value) }}>
          <StateDot state={running > 0 ? 'ongoing' : 'idle'} />
          <strong>{t('workbench.background')}</strong>
          <span>{t('workbench.runningCount', { count: running })} · {t('workbench.attentionCount', { count: attention })}</span>
          <IconChevronRightOutlineRegular size={14} />
        </button>
        {!activityOpen ? null : <div className={css.activityBody}><SpaceTeamActivity {...props} spaceId={screen.spaceId}
          actorId={screen.actorId ?? 'owner'} memberId={undefined} members={teamMembers(snapshot)} avatars={screen.avatars}
          onRetry={() => { void actions.refresh() }} /></div>}</footer>
      </>}
    <Modal open={navigationOpen} title={t('workbench.mode')} closeLabel={t('confirm.cancel')} className={css.navigationModal ?? ''}
      contentClassName={css.modalContent ?? ''}
      onClose={() => { setNavigationOpen(false) }}>
      <aside className={css.drawerNavigation} aria-label={t('workbench.mode')}>{navigation}</aside>
    </Modal>
    <Modal open={creating !== null} title={t(creating === 'project' ? 'workbench.newProject' : 'task.new')} closeLabel={t('confirm.cancel')}
      className={css.workbenchModal ?? ''} contentClassName={css.modalContent ?? ''}
      onClose={() => { if (!pending) setCreating(null) }}><form className={`${css.form} ${css.inlineForm}`} onSubmit={(event) => {
        event.preventDefault(); setPending(true)
        void (async () => {
          if (creating === 'project' && screen.spaceId !== null) {
            const created = await actions.applyTeamProject({ spaceId: screen.spaceId, action: 'create', requestId: createRequest.current,
              project: { title: newTitle.trim(), description: newGoal } })
            if (created === null) return
            actions.setTeamSelection({ mode: 'projects', projectId: created.projectId }); setCreating(null)
          } else if (await actions.createTeamTask(newTitle.trim(), parent, createRequest.current)) {
            setCreating(null); actions.setTeamSelection({ mode: 'tasks' })
          }
        })().finally(() => { setPending(false) })
      }}>
        <label>{t(creating === 'project' ? 'workbench.projectTitle' : 'teams.taskTitle')}<Input className={css.inlineInput ?? ''} disabled={pending} required value={newTitle} maxLength={200}
          onChange={(event) => { setNewTitle(event.target.value); createRequest.current = randomUUID() }} /></label>
        {creating !== 'project' ? snapshot === null ? null : <div>
          <span>{t('task.location')}</span>
          <SpaceTaskLocation snapshot={snapshot} value={parent} onChange={setParent} t={t} />
        </div>
          : <label>{t('workbench.projectGoal')}<textarea disabled={pending} value={newGoal} maxLength={8000} onChange={(event) => { setNewGoal(event.target.value); createRequest.current = randomUUID() }} />
          </label>}
        {screen.error === null ? null : <p className={css.notice} role="alert">{screen.error}</p>}
        <Button type="submit" variant="primary" disabled={pending || newTitle.trim() === ''}>{t('create.action')}</Button></form></Modal>
    {denied ? null : <SpaceExecutionOverlays {...props} screen={screen} />}
  </div>
}

function WorkbenchTaskGroup({ group, tasks, selectedId, snapshot, avatars, now, forceOpen, t, onSelect, onOpenPage, onOpenSession }: {
  group: TeamTaskGroup | 'history'
  tasks: readonly TeamTask[]
  selectedId: string | undefined
  snapshot: NonNullable<SpaceScreen['snapshot']>
  avatars: Readonly<Record<string, string>>
  now: number
  forceOpen: boolean
  t: SpaceInjected['t']
  onSelect: (id: string) => void
  onOpenPage: (id: string) => void
  onOpenSession: (id: string) => void
}) {
  const [expanded, setExpanded] = useState(forceOpen || (group !== 'recentComplete' && group !== 'history' && tasks.some(task => task.group === group)))
  const [limit, setLimit] = useState(5)
  const page = teamTaskPage(tasks, group, limit, null)
  return <section className={css.taskGroup} data-group={group} data-filled={page.total > 0}>
    <h3>
      <button type="button" aria-expanded={expanded} onClick={() => { setExpanded(value => !value) }}>
        <IconChevronRightOutlineRegular size={12} />{t(`teams.group.${group}`)}<span>{page.total}</span></button></h3>
    {!expanded ? null : page.items.map((task) => {
      const owner = snapshot.agents.find(agent => agent.id === task.assigneeId)
        ?? snapshot.principals.find(person => person.id === task.assigneeId)
      const ownerName = owner === undefined ? t('teams.none') : 'displayName' in owner ? owner.displayName : owner.name
      const ownerAvatar = owner?.avatar ?? { kind: 'monogram' as const }
      const projects = snapshot.projects.filter(project => project.taskIds.includes(task.id))
      const sessionId = task.sessionIds.at(-1)
      return <div className={css.taskRow} key={task.id} data-tone={taskTone(task)} data-selected={selectedId === task.id}>
        <button type="button" className={css.taskMain} data-nav-item aria-current={selectedId === task.id ? 'true' : undefined}
          onClick={() => { onSelect(task.id) }}>
          <StateDot state={taskTone(task)} size={12} />
          <span className={css.taskBody}>
            <strong>{task.title}</strong>
            <small>
              {ownerName}
              {projects.map(project => <span className={css.projectChip} key={project.projectId}>{project.title}</span>)}
            </small>
          </span>
          <span className={css.taskMeta}>
            {owner === undefined ? null : <Avatar avatar={ownerAvatar} name={ownerName} src={ownerAvatar.kind === 'image' ? avatars[ownerAvatar.blobId] : undefined} />}
            <time dateTime={task.updatedAt}>{relativeTime(task.updatedAt, now)}</time>
          </span>
        </button>
        <span className={css.rowActions}>
          <Tooltip label={t('teams.openPage')}><Button size="sm" variant="ghost" aria-label={t('teams.openPage')}
            onClick={() => { onOpenPage(task.id) }}><IconDeliverDocRegular size={14} /></Button></Tooltip>
          {sessionId === undefined ? null : <Tooltip label={t('teams.openConversation')}><Button size="sm" variant="ghost"
            aria-label={t('teams.openConversation')} onClick={() => { onOpenSession(sessionId) }}><IconAgentPresetOutlineRegular size={14} /></Button></Tooltip>}
        </span>
      </div>
    })}
    {!expanded || page.nextCursor === null ? null : <Button size="sm" variant="ghost" onClick={() => { setLimit(value => value + 5) }}>{t('teams.more')}</Button>}
  </section>
}

function ProjectOverviewPanel({ project, tasks, screen, selection, onTasks, onTask, ...props }: WorkbenchProps & {
  project: ProjectOverview
  tasks: readonly TeamTask[]
  screen: SpaceScreen & { snapshot: NonNullable<SpaceScreen['snapshot']> }
  selection: TeamWorkbenchSelection
  onTask: (id: string) => void
  onTasks: (id: string) => void
}) {
  const { t, actions, openPage } = props
  const snapshot = screen.snapshot
  const [settings, setSettings] = useState(false)
  const projectTasks = tasks.filter(task => project.taskIds.includes(task.id))
  const needsAttention = projectTasks.filter(task => task.group === 'needsAttention')
  const attentionCount = needsAttention.length
  const editable = snapshot.creatableParentPageIds.includes(project.projectId)
  const people = teamMembers(snapshot)
  const ratio = projectRatio(project)
  const percent = Math.round((ratio ?? 0) * 100)
  const stack = participantAvatars(project, people, screen.avatars)
  const humans = project.participants.filter(person => person.kind === 'human')
  const agents = project.participants.filter(person => person.kind === 'ai')
  const participantRole = (person: ProjectOverview['participants'][number]): string => person.projectRole
    || [person.roles.includes('lead') ? t('workbench.lead') : null,
      ...(['assignee', 'collaborator', 'executor'] as const).flatMap(role => person.roles.includes(role) ? [t(`workbench.participant.${role}`)] : []),
    ].filter(Boolean).join(' · ')
  const draft = screen.teamProjectDrafts?.[JSON.stringify([screen.spaceId, screen.actorId ?? 'owner', project.projectId])]
  const plan = snapshot.structuredPlans.find(plan => plan.ownerPageId === project.projectId)
  const outputs = [...new Map((snapshot.taskOutputs ?? []).filter(output => project.taskIds.includes(output.taskId))
    .map(output => [JSON.stringify([output.spaceId, output.pageId, output.revisionId]), output])).values()]
  const resources = [...project.resourceRefs, ...outputs.filter(output => !project.resourceRefs.some(ref => ref.type === 'page'
    && ref.objectId === output.pageId && ref.version === output.revisionId))
    .map(output => ({ id: JSON.stringify([output.spaceId, output.pageId, output.revisionId]), type: 'page' as const, objectId: output.pageId,
      label: output.title, version: output.revisionId }))]
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const [resourceLimit, setResourceLimit] = useState(6)
  const [recentLimit, setRecentLimit] = useState(5)
  const recent = [
    ...projectTasks.map(task => ({ id: task.id, at: task.updatedAt, title: task.title,
      detail: teamTaskLabel(task, t), pageId: task.id, revisionId: null, spaceId: project.spaceId })),
    ...outputs.map(output => ({ id: JSON.stringify([output.pageId, output.revisionId]), at: output.submittedAt,
      title: output.title, detail: t('workbench.outputVersion'),
      pageId: output.pageId, revisionId: output.revisionId, spaceId: output.spaceId })),
    { id: project.projectId, at: project.updatedAt, title: project.title, detail: t(project.createdAt === project.updatedAt ? 'workbench.created' : 'workbench.updated'), pageId: project.projectId,
      revisionId: null, spaceId: project.spaceId },
  ].toSorted((a, b) => b.at.localeCompare(a.at))
  const openResource = (resource: ProjectResourceRef): void => {
    if (resource.type === 'page') {
      const spaceId = outputs.find(output => output.pageId === resource.objectId
        && output.revisionId === resource.version)?.spaceId ?? project.spaceId
      setReferenceError(null)
      void props.openContentReference(contentReferenceLink({ type: 'page', spaceId, pageId: resource.objectId,
        ...(resource.version === null ? {} : { revisionId: resource.version }) }))
        .catch((error: unknown) => { setReferenceError(error instanceof Error ? error.message : t('reference.openFailed')) })
      return
    }
    if (resource.type === 'mount') { void actions.browseProject(resource.objectId); props.navigate('mounts'); return }
    if (/^https?:\/\//u.test(resource.objectId)) { window.open(resource.objectId, '_blank', 'noopener,noreferrer'); return }
    setSettings(true)
  }
  return <article className={css.projectOverview}>
    <header className={css.projectHeader}>
      <div className={css.sectionHeading}>
        <span className={css.secondary}>{t('workbench.projects')}</span>
        <div>
          <Tooltip label={t(selection.pinnedProjectIds.includes(project.projectId) ? 'workbench.unpinProject' : 'workbench.pinProject')}>
            <Button size="sm" variant="ghost"
              aria-label={t(selection.pinnedProjectIds.includes(project.projectId) ? 'workbench.unpinProject' : 'workbench.pinProject')}
              onClick={() => { actions.setTeamSelection({ pinnedProjectIds: selection.pinnedProjectIds.includes(project.projectId)
                ? selection.pinnedProjectIds.filter(id => id !== project.projectId) : [...selection.pinnedProjectIds, project.projectId],
              }) }}><IconPinOutlineRegular size={14} /></Button></Tooltip>
          <Button size="sm" variant="ghost" onClick={() => { openPage(project.projectId) }}>{t('workbench.openProject')}<IconChevronRightOutlineRegular size={14} />
          </Button>
        </div>
      </div>
      <Input className={css.projectTitle ?? ''} aria-label={t('workbench.projectTitle')} value={draft?.fields.title ?? project.title} disabled={!editable}
        maxLength={200} onChange={(event) => { actions.editTeamProject(project.projectId, { title: event.target.value }) }}
        onBlur={() => { if ((draft?.fields.title ?? project.title).trim() !== '') void actions.saveTeamProject(project.projectId) }} />
      <textarea className={css.projectGoal} aria-label={t('workbench.projectGoal')} placeholder={t('workbench.goalPlaceholder')}
        value={draft?.fields.description ?? project.description} disabled={!editable} maxLength={8000}
        onChange={(event) => { actions.editTeamProject(project.projectId, { description: event.target.value }) }}
        onBlur={() => { void actions.saveTeamProject(project.projectId) }} />
      {draft?.fields.title?.trim() !== '' ? null : <p className={css.notice} role="alert">{t('workbench.titleRequired')}</p>}
      {draft?.status !== 'error' ? null : <p className={css.notice} role="alert">{draft.error}<Button size="sm" variant="ghost"
        onClick={() => { void actions.saveTeamProject(project.projectId) }}>{t('workbench.retrySave')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { actions.discardTeamProject(project.projectId) }}>{t('project.discard')}</Button>
      </p>}
      {draft?.status !== 'saving' ? null : <p className={css.secondary} role="status">{t('workbench.saving')}</p>}
      <div className={css.projectMeta}>
        <span className={css.progressBlock}>
          <ProgressRing ratio={ratio} tone={ringTone(project, ratio)} size={56}
            label={ratio === null ? t('workbench.progressUnmeasured') : t('workbench.progressPercent', { percent })}>
            {ratio === null ? '–' : `${percent}%`}</ProgressRing>
        </span>
        <span className={css.health} data-health={project.health} role="group" aria-label={t('workbench.projectHealth')}>
          <StatusChip tone={healthTone(project.health)}>{t(`workbench.health.${project.health}`)}</StatusChip></span>
        <span className={css.metaChip}>{t('workbench.projectTaskCount', { count: project.taskCounts.total })}</span>
        <span className={css.metaChip}>{t('workbench.projectParticipantCount', { count: project.participantCounts.total })}</span>
        <span className={css.metaChip}>{t('workbench.projectHumanCount', { count: project.participantCounts.human })}</span>
        <span className={css.metaChip}>{t('workbench.projectAIParticipantCount', { count: project.participantCounts.ai })}</span>
        <span className={css.metaChip}>{t('workbench.projectMilestoneCount', { count: project.milestones.length })}</span>
        <AvatarStack people={stack} label={t('workbench.participantsLabel', { names: stack.map(person => person.name).join(', ') })} />
        <Button size="sm" variant="ghost" onClick={() => { setSettings(true) }}>{t('workbench.projectSettings')}</Button></div>
    </header>
    <ProjectMapPanel {...props} screen={screen} project={project} tasks={projectTasks} onTasks={onTasks} onTask={onTask} />
    {attentionCount === 0 ? null : <section className={css.section} aria-label={t('teams.group.needsAttention')}>
      <div className={css.sectionHeading}>
        <h2>{t('teams.group.needsAttention')}</h2><span>{attentionCount}</span></div>
      {needsAttention.slice(0, 3).map(task => <button type="button" key={task.id} className={css.attention} onClick={() => { onTask(task.id) }}>
        <StateDot state="warning" />
        <span>
          <strong>{task.title}</strong>
          <small>{task.status === 'done' ? t('workbench.stage.needs_attention') : teamTaskLabel(task, t)}</small>
        </span>
        <IconChevronRightOutlineRegular size={14} />
      </button>)}</section>}
    <SpaceStructuredPlan compact ownerPageId={project.projectId} defaultGoal={project.description || project.title} state={plan}
      overview={project} tasks={projectTasks} editable={editable} t={t} actions={actions} />
    <SpaceProjectExecution projectId={project.projectId} screen={screen} t={t} actions={actions}
      openSession={props.openSession} useResource={props.useResource} controlNativeProject={props.controlNativeProject} />
    <VerificationHistory key={JSON.stringify([project.projectId, screen.actorId])} projectId={project.projectId} spaceId={project.spaceId}
      actorId={screen.actorId ?? 'owner'} useResource={props.useResource} t={t} openPage={openPage}
      openContentReference={props.openContentReference} onRetry={() => { void actions.refresh() }} />
    <section className={css.section} aria-label={t('workbench.resources')}>
      {referenceError === null ? null : <p role="alert">{referenceError}</p>}
      <div className={css.sectionHeading}>
        <h2>{t('workbench.resources')}</h2>
        {editable ? <Button size="sm" variant="ghost" onClick={() => { setSettings(true) }}>{t('workbench.addResource')}</Button> : null}</div>
      {resources.length === 0 ? <p className={css.secondary}>{t('workbench.noResources')}</p> : <div className={css.resources}>{resources.slice(0, resourceLimit).map(resource =>
        <button type="button" className={css.resource} key={resource.id} onClick={() => { openResource(resource) }}>
          <IconDeliverDocRegular size={18} />
          <span>
            <strong>{resource.label || resource.objectId}</strong>
            <small>{t(`workbench.resource.${resource.type}`)}{resource.version === null ? '' : ` · ${resource.version}`}</small>
          </span>
          <IconChevronRightOutlineRegular size={12} />
        </button>)}</div>}
      {resources.length <= resourceLimit ? null : <Button size="sm" variant="ghost" onClick={() => { setResourceLimit(value => value + 6) }}>{t('teams.more')}</Button>}
    </section>
    <section className={css.section} aria-label={t('workbench.peopleAgents')}>
      <div className={css.sectionHeading}>
        <h2>{t('workbench.peopleAgents')}</h2>
      </div>
      <div className={css.memberColumns}>
        <div>
          <h3>{t('workbench.humans')}</h3>{humans.length === 0 ? <p className={css.secondary}>{t('teams.none')}</p> : humans.map((participant) => {
            const member = people.find(person => person.id === participant.principalId)
            if (member === undefined) return null
            return <div className={css.person} key={member.id}>
              <Avatar avatar={member.avatar} name={member.name} src={member.avatar.kind === 'image' ? screen.avatars[member.avatar.blobId] : undefined} />
              <span>{member.name}<small>{participantRole(participant) || member.responsibility}</small>
              </span>
            </div>
          })}</div>
        <div>
          <h3>{t('workbench.agents')}</h3>{agents.length === 0 ? <p className={css.secondary}>{t('teams.none')}</p> : agents.map((participant) => {
            const agent = snapshot.agents.find(agent => agent.id === participant.principalId)
            if (agent === undefined) return null
            return <button type="button" className={css.person} key={agent.id} onClick={() => { openPage(agent.pageId) }}>
              <Avatar avatar={agent.avatar} name={agent.name} src={agent.avatar.kind === 'image' ? screen.avatars[agent.avatar.blobId] : undefined} />
              <span>{agent.name}<small>{participantRole(participant)}</small></span></button>
          })}</div></div>
    </section>
    <section className={css.section} aria-label={t('workbench.recent')}>
      <div className={css.sectionHeading}>
        <h2>{t('workbench.recent')}</h2>
      </div>
      {recent.slice(0, recentLimit).map(item => <button type="button" className={css.recentRow} key={item.id} onClick={() => {
        if (item.revisionId === null) { openPage(item.pageId); return }
        void props.openContentReference(contentReferenceLink({ type: 'page', spaceId: item.spaceId, pageId: item.pageId, revisionId: item.revisionId }))
          .catch((error: unknown) => { setReferenceError(error instanceof Error ? error.message : t('reference.openFailed')) })
      }}>
        <span>
          <strong>{item.title}</strong>
          <small>{item.detail}</small>
        </span>
        <time dateTime={item.at}>{new Date(item.at).toLocaleDateString()}</time>
      </button>)}
      {recent.length <= recentLimit ? null : <Button size="sm" variant="ghost" onClick={() => { setRecentLimit(value => value + 5) }}>{t('teams.more')}</Button>}
    </section>
    <Modal open={settings} title={t('workbench.projectSettings')} closeLabel={t('confirm.cancel')} onClose={() => { setSettings(false) }}>
      <ProjectSettings {...props} project={project} screen={screen} editable={editable} /></Modal>
  </article>
}

const BOARD_COLUMNS = [
  { label: 'board.start', tone: 'idle' },
  { label: 'board.active', tone: 'ongoing' },
  { label: 'board.review', tone: 'warning' },
  { label: 'board.done', tone: 'done' },
] as const

function WorkbenchBoard({ tasks, snapshot, avatars, t, onSelect, onStart }: {
  tasks: readonly TeamTask[]
  snapshot: NonNullable<SpaceScreen['snapshot']>
  avatars: SpaceScreen['avatars']
  t: SpaceInjected['t']
  onSelect: (id: string) => void
  onStart: (id: string) => Promise<void>
}) {
  const [dragging, setDragging] = useState<string | null>(null)
  const [starting, setStarting] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const start = async (id: string): Promise<void> => {
    if (starting !== null || !tasks.some(task => task.id === id && task.humanActions.includes('start'))) return
    setStarting(id)
    setError(null)
    try { await onStart(id) }
    catch (failure) { setError(failure instanceof Error ? failure.message : t('teams.loadFailed')) }
    finally { setStarting(null) }
  }
  return <>
    {error === null ? null : <p role="alert" className={css.notice}>{error}</p>}
    <div className={css.board}>{BOARD_COLUMNS.map((column, index) => {
      const items = tasks.filter(task => task.group !== 'history' && (task.status === 'done' ? 3 : task.status === 'review' ? 2
        : task.status === 'running' || task.status === 'waiting' || task.status === 'paused' || task.status === 'failed' ? 1 : 0) === index)
      const dropTarget = index === 1 && dragging !== null
      return <section className={css.boardColumn} key={column.label} aria-label={t(column.label)}
        data-drop-ready={dropTarget || undefined}
        onDragOver={(event) => { if (dropTarget) event.preventDefault() }}
        onDrop={(event) => {
          if (!dropTarget || dragging === null) return
          event.preventDefault()
          void start(dragging)
          setDragging(null)
        }}>
        <h2><StateDot state={column.tone} size={10} />{t(column.label)}<small>{items.length}</small></h2>
        {items.length === 0 ? <p className={css.emptyLine}>{t('db.empty')}</p> : items.map((task) => {
          const owner = snapshot.agents.find(item => item.id === task.assigneeId)
          ?? snapshot.principals.find(item => item.id === task.assigneeId)
          const avatar = owner?.avatar ?? { kind: 'monogram' as const }
          const due = snapshot.pages.find(page => page.id === task.id)?.dueAt
          const canStart = task.humanActions.includes('start')
          return <article className={css.boardTask} key={task.id} draggable={canStart && starting === null}
            onDragStart={(event) => {
              if (!canStart || starting !== null) return
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', task.id)
              setDragging(task.id)
            }}
            onDragEnd={() => { setDragging(null) }}>
            <button type="button" className={css.boardOpen} onClick={() => { onSelect(task.id) }}>
              <strong>{task.title}</strong>
              <span><small>{teamTaskLabel(task, t)}</small>
                {due == null ? null : <time dateTime={due}>{new Date(due).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</time>}
                {owner === undefined ? null : <Avatar avatar={avatar} name={'name' in owner ? owner.name : owner.displayName}
                  src={avatar.kind === 'image' ? avatars[avatar.blobId] : undefined} />}</span>
            </button>
            {canStart ? <Button size="sm" variant="ghost" aria-label={t('workbench.board.start', { title: task.title })}
              disabled={starting !== null} onClick={() => { void start(task.id) }}>
              <IconChevronRightOutlineRegular size={14} /></Button> : null}
          </article>
        })}
      </section>
    })}</div></>
}

function ProjectMapPanel({ project, tasks, screen, t, actions, openPage, initialView, onTask, onTasks, ...props }: WorkbenchProps & {
  project: ProjectOverview
  tasks: readonly TeamTask[]
  screen: SpaceScreen & { snapshot: NonNullable<SpaceScreen['snapshot']> }
  initialView?: 'gantt' | 'graph'
  onTask: (id: string) => void
  onTasks: (id: string) => void
}) {
  const snapshot = screen.snapshot
  const people = teamMembers(snapshot)
  return <SpaceProjectMap project={project} tasks={tasks}
    plan={snapshot.structuredPlans.find(plan => plan.ownerPageId === project.projectId)}
    relations={snapshot.taskRelations} pages={snapshot.pages} t={t} onTask={onTask}
    onTasks={() => { onTasks(project.projectId) }} {...(initialView === undefined ? {} : { lockedView: initialView })}
    graph={{ spaceId: project.spaceId, actorId: screen.actorId ?? 'owner', projectId: project.projectId,
      useResource: props.useResource, actions, openPage, openSession: props.openSession, openContentReference: props.openContentReference,
      openGraphDataReference: props.openGraphDataReference,
      phases: project.phases.map(phase => ({ id: phase.id, title: phase.title })),
      owners: project.participants.map(person => ({
        id: person.principalId, title: people.find(member => member.id === person.principalId)?.name
          ?? snapshot.principals.find(principal => principal.id === person.principalId)?.displayName ?? person.principalId,
      })) }} />
}

function ProjectSettings({ project, screen, editable, t, actions }: Pick<WorkbenchProps, 't' | 'actions'> & {
  project: ProjectOverview
  screen: SpaceScreen & { snapshot: NonNullable<SpaceScreen['snapshot']> }
  editable: boolean
}) {
  const snapshot = screen.snapshot
  const [resourceType, setResourceType] = useState<ProjectResourceRef['type']>('page')
  const [resourceObject, setResourceObject] = useState('')
  const [resourceLabel, setResourceLabel] = useState('')
  const [resourceVersion, setResourceVersion] = useState('')
  const resourceRequest = useRef<{ digest: string; request: Omit<ProjectApplyRequest, 'actorId'> } | null>(null)
  const [pending, setPending] = useState(false)
  const draft = screen.teamProjectDrafts?.[JSON.stringify([screen.spaceId, screen.actorId ?? 'owner', project.projectId])]
  const fields = { ...project, ...draft?.fields }
  const humans = teamMembers(snapshot).filter(person => person.kind === 'human')
  const save = (patch: Parameters<SpaceInjected['actions']['editTeamProject']>[1]): void => {
    actions.editTeamProject(project.projectId, patch); void actions.saveTeamProject(project.projectId)
  }
  return <div className={css.form}>
    {draft?.status !== 'error' ? null : <p className={css.notice} role="alert">{draft.error}<Button size="sm" variant="ghost" onClick={() => { void actions.saveTeamProject(project.projectId) }}>{t('workbench.retrySave')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { actions.discardTeamProject(project.projectId) }}>{t('project.discard')}</Button>
    </p>}
    <label>{t('workbench.projectHealth')}<select disabled={!editable} value={fields.health} onChange={(event) => { save({ health: event.target.value as ProjectOverview['health'] }) }}>
      {(['on_track', 'needs_attention', 'at_risk', 'unknown'] as const).map(health => <option key={health} value={health}>{t(`workbench.health.${health}`)}</option>)}</select>
    </label>
    <label>{t('workbench.lead')}<select disabled={!editable} value={fields.leadPersonId ?? ''} onChange={(event) => { save({ leadPersonId: event.target.value || null }) }}>
      <option value="">{t('workbench.noLead')}</option>{humans.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
    </label>
    <fieldset disabled={!editable}>
      <legend>{t('workbench.humans')}</legend>{humans.map(person => <label className={css.checkbox} key={person.id}>
        <input type="checkbox" checked={fields.memberPersonIds.includes(person.id)} onChange={(event) => { save({ memberPersonIds: event.target.checked
          ? [...fields.memberPersonIds, person.id] : fields.memberPersonIds.filter(id => id !== person.id),
        }) }} />{person.name}</label>)}</fieldset>
    <fieldset disabled={!editable}>
      <legend>{t('workbench.agents')}</legend>{snapshot.agents.filter(agent => agent.status !== 'archived').map((agent) => {
        const binding = fields.agentBindings.find(binding => binding.agentId === agent.id)
        return <div className={css.agentBinding} key={agent.id}>
          <label className={css.checkbox}>
            <input type="checkbox" checked={binding !== undefined}
              onChange={(event) => { save({ agentBindings: event.target.checked
                ? [...fields.agentBindings, { agentId: agent.id, role: agent.duty }]
                : fields.agentBindings.filter(binding => binding.agentId !== agent.id) }) }} />{agent.name}</label>
          {binding === undefined ? null : <Input aria-label={`${t('workbench.role')} · ${agent.name}`} value={binding.role} maxLength={200}
            onChange={(event) => { actions.editTeamProject(project.projectId, {
              agentBindings: fields.agentBindings.map(item => item.agentId === agent.id ? { ...item, role: event.target.value } : item),
            }) }}
            onBlur={() => { void actions.saveTeamProject(project.projectId) }} />}</div>
      })}</fieldset>
    <section className={css.section}>
      <h3>{t('workbench.resources')}</h3>{project.resourceRefs.map(resource => <div className={css.resourceSetting} key={resource.id}>
        <span>{resource.label || resource.objectId}<small>{t(`workbench.resource.${resource.type}`)} · {resource.objectId}</small></span>
        <Button size="sm" variant="ghost" disabled={!editable || pending} onClick={() => {
          setPending(true); void actions.applyTeamProject({ spaceId: project.spaceId, projectId: project.projectId, requestId: randomUUID(),
            action: 'unbind_resource', expectedRevision: project.revision, resourceId: resource.id }).finally(() => { setPending(false) })
        }}>{t('workbench.removeResource')}</Button></div>)}</section>
    {!editable ? null : <form className={css.form} onSubmit={(event) => {
      event.preventDefault(); setPending(true)
      const digest = JSON.stringify([resourceType, resourceObject, resourceLabel, resourceVersion])
      if (resourceRequest.current?.digest !== digest) resourceRequest.current = { digest, request: {
        spaceId: project.spaceId, projectId: project.projectId, requestId: randomUUID(), action: 'bind_resource',
        expectedRevision: project.revision, resource: { id: randomUUID(), type: resourceType, objectId: resourceObject,
          label: resourceLabel || snapshot.pages.find(page => page.id === resourceObject)?.title || resourceObject,
          version: resourceVersion || null,
        },
      } }
      void actions.applyTeamProject(resourceRequest.current.request).then((result) => {
        if (result !== null) { setResourceObject(''); setResourceLabel(''); setResourceVersion('') }
      }).finally(() => { setPending(false) })
    }}>
      <h3>{t('workbench.addResource')}</h3>
      <label>{t('workbench.resourceType')}<select value={resourceType} onChange={(event) => { setResourceType(event.target.value as ProjectResourceRef['type']); setResourceObject('') }}>
        {(['page', 'mount', 'repository', 'experiment', 'external'] as const).map(type => <option key={type} value={type}>{t(`workbench.resource.${type}`)}</option>)}</select>
      </label>
      <label>{t('workbench.resourceObject')}{resourceType === 'page' || resourceType === 'mount' ? <select required value={resourceObject} onChange={(event) => { setResourceObject(event.target.value) }}>
        <option value="">{t('teams.notSet')}</option>{resourceType === 'page' ? snapshot.pages.filter(page => page.lifecycle === 'active').map(page => <option key={page.id} value={page.id}>{page.title}</option>)
          : snapshot.mounts.filter(mount => mount.status === 'active').map(mount => <option key={mount.id} value={mount.id}>{mount.label ?? mount.directoryWorkspaceId}</option>)}</select>
        : <Input required value={resourceObject} onChange={(event) => { setResourceObject(event.target.value) }} />}</label>
      <label>{t('workbench.resourceLabel')}<Input value={resourceLabel} maxLength={200} onChange={(event) => { setResourceLabel(event.target.value) }} />
      </label>
      <label>{t('workbench.resourceVersion')}<Input value={resourceVersion} onChange={(event) => { setResourceVersion(event.target.value) }} />
      </label>
      <Button type="submit" disabled={pending || resourceObject === ''}>{t('workbench.addResource')}</Button></form>}
    {screen.error === null ? null : <p className={css.notice} role="alert">{screen.error}</p>}
    <Button size="sm" variant="ghost" disabled={!editable || pending} onClick={() => {
      setPending(true); void actions.applyTeamProject({ spaceId: project.spaceId, projectId: project.projectId, requestId: randomUUID(),
        expectedRevision: project.revision, action: project.status === 'active' ? 'archive' : 'restore' }).finally(() => { setPending(false) })
    }}>{t(project.status === 'active' ? 'workbench.archive' : 'workbench.restore')}</Button>
  </div>
}

function TaskAssociations({ task, screen, actions, t }: Pick<WorkbenchProps, 't' | 'actions'> & { task: TeamTask; screen: SpaceScreen & { snapshot: NonNullable<SpaceScreen['snapshot']> } }) {
  const snapshot = screen.snapshot
  const relations = snapshot.taskRelations.find(item => item.taskPageId === task.id)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const projectIds = relations?.projectIds ?? []
  const [editing, setEditing] = useState(false)
  const editable = snapshot.creatableParentPageIds.includes(task.id)
  const save = (patch: { projectIds?: readonly string[]
    primaryProjectId?: string | null
    dependencyTaskIds?: readonly string[] }): void => {
    setPending(true); setError(null)
    void actions.relateTeamTask({ taskPageId: task.id, requestId: randomUUID(), expectedRevision: relations?.revision ?? 0, ...patch })
      .then((success) => { if (!success) setError(t('teams.saveFailed')) }).finally(() => { setPending(false) })
  }
  return <section className={css.section} aria-label={t('workbench.relatedTasks')}>
    <div className={css.sectionHeading}>
      <h2>{t('workbench.relatedTasks')}</h2>
      <Button size="sm" variant="ghost" onClick={() => { setEditing(value => !value) }}>{t('workbench.projectSettings')}</Button></div>
    <p className={css.secondary}>{projectIds.map(id => snapshot.projects.find(project => project.projectId === id)?.title).filter(Boolean).join(' · ') || t('workbench.noPrimary')}</p>
    {!editing ? null : <div className={css.form}><p className={css.secondary}>{t('workbench.associationsHint')}</p>
      <fieldset disabled={!editable || pending}>
        <legend>{t('workbench.taskProjects')}</legend>{snapshot.projects.filter(project => project.status === 'active').map(project => <label className={css.checkbox} key={project.projectId}>
          <input type="checkbox" checked={projectIds.includes(project.projectId)} onChange={(event) => { const ids = event.target.checked ? [...projectIds, project.projectId]
            : projectIds.filter(id => id !== project.projectId)
          save({ projectIds: ids, ...(relations?.primaryProjectId === project.projectId && !event.target.checked
            ? { primaryProjectId: null } : {}) }) }} />{project.title}</label>)}</fieldset>
      <label>{t('workbench.primaryProject')}<select value={relations?.primaryProjectId ?? ''} disabled={!editable || pending} onChange={(event) => { save({ primaryProjectId: event.target.value || null }) }}>
        <option value="">{t('workbench.noPrimary')}</option>{snapshot.projects.filter(project => projectIds.includes(project.projectId)).map(project => <option key={project.projectId} value={project.projectId}>{project.title}</option>)}</select>
      </label>
      <fieldset disabled={!editable || pending}>
        <legend>{t('workbench.dependencies')}</legend>{snapshot.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active' && page.id !== task.id).map(page =>
          <label className={css.checkbox} key={page.id}>
            <input type="checkbox" checked={relations?.dependencyTaskIds.includes(page.id) === true} onChange={(event) => {
              save({ dependencyTaskIds: event.target.checked ? [...(relations?.dependencyTaskIds ?? []), page.id]
                : relations?.dependencyTaskIds.filter(id => id !== page.id) ?? [] })
            }} />{page.title}</label>)}</fieldset></div>}
    {error === null ? null : <p className={css.notice} role="alert">{error}</p>}
  </section>
}
