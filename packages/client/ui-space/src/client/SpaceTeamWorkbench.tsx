/** Projects and tasks over the authorized Space ledger and its execution surfaces. */
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import { Button, EmptyState, Input, Menu, MenuItemButton, Pill, SegmentedTabs, Sheet, StateDot, Toast, Tooltip, IconPlusOutlineRegular,
  IconFolderOpenOutlineRegular, IconChevronRightOutlineRegular, IconPinOutlineRegular, IconPinFillRegular,
  IconAgentPresetOutlineRegular, IconDeliverDocRegular, IconSearchOutlineRegular, IconTrashOutlineRegular,
  IconWarningOutlineRegular, IconChecklistOutlineRegular, IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { teamMembers, teamTasks } from '@moonweaveai/dsh-space/types'
import type { ProjectApplyRequest, ProjectOverview, ProjectResourceRef, TeamTask } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen, TeamWorkbenchSelection } from './store.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { SpaceExecutionOverlays, SpaceTaskAdvanced } from './SpacePage.tsx'
import { SpaceProjectForm } from './SpaceProjectForm.tsx'
import { SpaceProjectKickoff, type ProjectKickoffState } from './SpaceProjectKickoff.tsx'
import { TaskTrash } from './TaskTrash.tsx'
import { SpaceTeamActivity } from './SpaceTeamActivity.tsx'
import { SpaceTaskPeek } from './SpaceTaskPeek.tsx'
import { WorkBoard } from './SpaceWorkBoard.tsx'
import { WorkTaskForm } from './SpaceWorkTaskForm.tsx'
import { SpaceStructuredPlan } from './SpaceStructuredPlan.tsx'
import { SpaceProjectMap } from './SpaceProjectMap.tsx'
import { SpaceProjectExecution } from './SpaceNativeWork.tsx'
import { VerificationHistory } from './VerificationHistory.tsx'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import { teamTaskLabel } from './team-presentation.ts'
import { healthTone, participantAvatars, projectRatio, ringTone } from './team-view.ts'
import { AvatarStack, ProgressRing, StatusChip } from './SpaceWorkVisuals.tsx'
import { WorkBurnUp, workProjectDashboard, workTaskMetrics, workTaskOpen } from './SpaceWorkDashboard.tsx'
import { WORK_GROUPS, WorkTaskDates, WorkTaskList, WorkTaskLoad, type WorkGroup } from './SpaceWorkTaskViews.tsx'
import css from './SpaceTeamWorkbench.module.css'
import pageCss from './SpaceWorkPages.module.css'

type WorkbenchProps = SpaceInjected & PropsRuntime<'main'>
const TASK_VIEWS = ['list', 'board', 'timeline', 'workload', 'calendar'] as const
const TASK_FILTERS = ['all', 'mine', 'review', 'running', 'done'] as const
const PROJECT_FILTERS = ['all', 'risk', 'mine', 'archived'] as const
const PROJECT_TAB_IDS = ['overview', 'map', 'timeline', 'graph', 'activity'] as const
type TaskView = typeof TASK_VIEWS[number]
type TaskFilter = typeof TASK_FILTERS[number]
type ProjectFilter = typeof PROJECT_FILTERS[number]
type ProjectTab = typeof PROJECT_TAB_IDS[number]
const EMPTY_SELECTION: TeamWorkbenchSelection = { mode: 'tasks', projectId: null, taskId: null,
  taskProjectFilterId: null, projectQuery: '', taskQuery: '', pinnedProjectIds: [], aiBinding: { mode: 'follow' } }

function workTabs<Id extends string>([first, ...rest]: readonly [Id, ...Id[]], id: string, label: (value: Id) => string) {
  const item = (value: Id) => ({ value, label: label(value), id: `${id}-${value}`, panelId: `${id}-panel` })
  return [item(first), ...rest.map(item)] as const
}

/** @param props - current Space, live resources and Work actions. @returns Work pages for the selected Space and actor. */
export function SpaceTeamWorkbench(props: WorkbenchProps) {
  const identity = props.useSpace(value => JSON.stringify([value.spaceId, value.actorId]))
  return <Workbench key={identity} {...props} />
}

function Workbench(props: WorkbenchProps) {
  const { t, actions, navigate, openSession } = props
  const screen = props.useSpace(value => value)
  const teamResource = props.useResource<'team'>(screen.spaceId === null ? '' : teamAddress(screen.spaceId, screen.actorId ?? 'owner', 'overview'))
  const denied = teamResourceDenied(teamResource)
  const overview = !denied && teamResource.value?.kind === 'overview' ? teamResource.value.value : undefined
  const snapshot = denied ? null : screen.snapshot
  const selection = screen.teamWorkbenches?.[JSON.stringify([screen.spaceId, screen.actorId ?? 'owner'])] ?? EMPTY_SELECTION
  const [creating, setCreating] = useState<'project' | 'task' | null>(null)
  const [projectLaunch, setProjectLaunch] = useState<number | null>(null)
  const [taskLaunch, setTaskLaunch] = useState<TeamWorkbenchSelection['taskCreationRequest']>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [projectTaskId, setProjectTaskId] = useState<string | null>(null)
  const [executionTaskId, setExecutionTaskId] = useState<string | null>(null)
  const [kickoffs, setKickoffs] = useState<Readonly<Record<string, ProjectKickoffState>>>({})
  const [dismissedPlans, setDismissedPlans] = useState<readonly string[]>([])
  const [feedback, setFeedback] = useState<{ text: string; bottom?: true; undo?: () => Promise<void> } | null>(null)
  const [lifecycleError, setLifecycleError] = useState<string | null>(null)
  const undoInFlight = useRef(false)
  useEffect(() => {
    if (feedback?.bottom !== true) return
    const timer = setTimeout(() => { setFeedback(current => current === feedback ? null : current) }, 8000)
    return () => { clearTimeout(timer) }
  }, [feedback])
  const planningRequests = useRef(new Set<string>())
  const [taskView, setTaskView] = useState<TaskView>('list')
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all')
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>('all')
  const [grouping, setGrouping] = useState<WorkGroup>('status')
  const [assignee, setAssignee] = useState('')
  const [projectTab, setProjectTab] = useState<ProjectTab>('overview')
  const [now] = useState(() => Date.now())
  const mainRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const tabsId = useId()
  const actorId = screen.actorId ?? 'owner'
  const viewerRole = screen.actorId === null ? 'owner' : snapshot?.members.find(member =>
    member.principalId === actorId && member.status === 'active')?.role
  const canManage = viewerRole === 'owner' || viewerRole === 'admin'
  const projects = snapshot?.projects ?? []
  const members = snapshot === null ? [] : teamMembers(snapshot)
  const activeProjects = projects.filter(project => project.status === 'active')
  const project = selection.mode === 'projects' ? projects.find(item => item.projectId === selection.projectId) : undefined
  const isProjectDetail = project !== undefined
  const drawerTaskId = isProjectDetail ? projectTaskId : selection.mode === 'tasks' ? selection.taskId : null
  useLayoutEffect(() => { if (mainRef.current !== null) mainRef.current.scrollTop = 0 },
    [isProjectDetail, projectTab, selection.mode, selection.projectId, taskView, trashOpen])
  const liveTasks = new Map(overview?.groups.flatMap(group => group.items.map(task => [task.id, task] as const)))
  const manualActions = new Map(snapshot?.taskMeta.map(meta => [meta.pageId, meta.humanActions] as const))
  const attentionTaskIds = new Set([...(overview?.attentionTaskIds ?? []), ...projects.flatMap(project => project.attentionTaskIds)])
  const tasks = snapshot === null ? [] : teamTasks(snapshot, new Date(now).toISOString(), true).map((task) => {
    const live = liveTasks.get(task.id)
    const current = live?.updatedAt === task.updatedAt
      ? { ...live, humanActions: manualActions.get(task.id) ?? live.humanActions } : task
    return attentionTaskIds.has(task.id)
      ? { ...current, group: 'needsAttention' as const, stage: current.stage ?? t('teams.group.needsAttention') }
      : current
  })
  const filterTasks = (task: TeamTask, filter: TaskFilter): boolean => {
    switch (filter) {
      case 'all': return true
      case 'mine': return task.assigneeId === actorId
      case 'review': return task.status === 'review' || task.group === 'needsAttention'
      case 'running': return task.group === 'inProgress'
      case 'done': return task.status === 'done'
    }
  }
  const filterProjects = (item: ProjectOverview, filter: ProjectFilter): boolean => {
    if (filter === 'archived') return item.status === 'archived'
    if (item.status !== 'active') return false
    if (filter === 'risk') return item.health === 'needs_attention' || item.health === 'at_risk'
    if (filter === 'mine') return item.participants.some(person => person.principalId === actorId)
    return true
  }
  const taskProject = projects.find(item => item.projectId === selection.taskProjectFilterId)
  const taskScope = tasks.filter(task => (taskProject === undefined || taskProject.taskIds.includes(task.id))
    && (assignee === '' || (assignee === 'none' ? task.assigneeId === null : task.assigneeId === assignee)))
  const matchingTasks = taskScope.filter(item => filterTasks(item, taskFilter)
    && item.title.toLocaleLowerCase().includes(selection.taskQuery.trim().toLocaleLowerCase()))
  const matchingProjects = projects.filter(item => filterProjects(item, projectFilter)
    && item.title.toLocaleLowerCase().includes(selection.projectQuery.trim().toLocaleLowerCase()))
    .toSorted((a, b) => Number(selection.pinnedProjectIds.includes(b.projectId)) - Number(selection.pinnedProjectIds.includes(a.projectId))
      || a.createdAt.localeCompare(b.createdAt))
  const trashedTasks = snapshot?.pages.filter(page => page.kind === 'task' && page.lifecycle === 'trashed') ?? []
  const projectDestination = (item: ProjectOverview) => ({
    id: `space:${item.spaceId}:project:${item.projectId}`,
    label: item.title,
    restore: async () => {
      await props.openWork?.(item.spaceId)
      actions.setTeamSelection({ mode: 'projects', projectId: item.projectId })
    },
  })
  const openProject = (item: ProjectOverview): void => {
    setProjectTab('overview')
    actions.setTeamSelection({ mode: 'projects', projectId: item.projectId, taskId: null })
    props.navigationTrail?.visit(projectDestination(item))
  }
  const selectTask = (id: string, initialTab?: 'execution'): void => {
    setExecutionTaskId(initialTab === 'execution' ? id : null)
    if (project !== undefined) setProjectTaskId(id)
    else actions.setTeamSelection({ taskId: id })
  }
  const closeTask = (): void => {
    if (screen.revisionHistory?.pageId === drawerTaskId) actions.closeRevisionHistory()
    setProjectTaskId(null)
    setExecutionTaskId(null)
    actions.setTeamSelection({ taskId: null })
  }
  const startPlan = (projectId: string, agentId: string, requestId: string = randomUUID()): void => {
    const start = props.startProjectPlanning
    if (start === undefined || planningRequests.current.has(projectId)) return
    planningRequests.current.add(projectId)
    setDismissedPlans(current => current.filter(id => id !== projectId))
    setKickoffs(current => ({ ...current, [projectId]: { status: 'starting', agentId, requestId } }))
    void start({ projectId, agentId, requestId }).then(({ sessionId }) => {
      setKickoffs(current => ({ ...current, [projectId]: { status: 'started', sessionId } }))
    }, (cause: unknown) => {
      const error = cause instanceof Error ? cause.message : String(cause)
      setKickoffs(current => ({ ...current, [projectId]: { status: 'failed', agentId, requestId, error } }))
    }).finally(() => { planningRequests.current.delete(projectId) })
  }
  const archive = async (item: ProjectOverview): Promise<void> => {
    const action = props.archiveProject
    if (action === undefined) return
    const archived = item.status === 'active'
    await action(item.projectId, archived)
    actions.setTeamSelection({ projectId: null })
    setProjectFilter(archived ? 'archived' : 'all')
    setFeedback({ text: t(archived ? 'work.project.archived' : 'work.project.restored', { title: item.title }),
      ...(archived ? { undo: async () => { await action(item.projectId, false); setProjectFilter('all'); openProject(item) } } : {}) })
  }
  const trashTask = props.trashTask
  const restoreTask = props.untrashTask
  const purgeTask = props.purgeTask
  const trash = trashTask === undefined ? undefined : async (id: string): Promise<void> => {
    const item = tasks.find(candidate => candidate.id === id)
    await trashTask(id)
    if (item === undefined) return
    setFeedback({ text: t('work.task.trashed', { title: item.title }), bottom: true,
      ...(restoreTask === undefined ? {} : { undo: async () => { await restoreTask(id); selectTask(id) } }) })
  }
  const undoFeedback = (): void => {
    if (feedback?.undo === undefined || undoInFlight.current) return
    undoInFlight.current = true
    void feedback.undo().then(() => { setFeedback(current => current === feedback ? null : current) }, (cause: unknown) => {
      setLifecycleError(cause instanceof Error ? cause.message : String(cause))
    }).finally(() => { undoInFlight.current = false })
  }
  const viewTasks = (id: string, assigneeId = ''): void => {
    setTaskView('list')
    setTaskFilter('all')
    setAssignee(assigneeId)
    actions.setTeamSelection({ mode: 'tasks', projectId: null, taskId: null, taskProjectFilterId: id, taskQuery: '' })
  }
  const canCreate = snapshot !== null && (snapshot.canCreateRoot || snapshot.creatableParentPageIds.length > 0)
  const projectCreationRequest = selection.projectCreationRequest
  const taskCreationRequest = selection.taskCreationRequest
  const projectCreationReady = screen.snapshot !== null && screen.snapshot.space.id === screen.spaceId
  const canCreateProject = snapshot?.canCreateRoot === true
  useEffect(() => {
    if (projectCreationRequest == null || !projectCreationReady || creating !== null) return
    if (actions.takeProjectCreationRequest(projectCreationRequest) && canCreateProject) {
      setProjectLaunch(projectCreationRequest)
      setCreating('project')
    }
  }, [actions, canCreateProject, creating, projectCreationReady, projectCreationRequest])
  useEffect(() => {
    if (taskCreationRequest == null || !projectCreationReady || creating !== null) return
    if (actions.takeTaskCreationRequest(taskCreationRequest.id) && canCreate) {
      setTaskLaunch(taskCreationRequest)
      setCreating('task')
    }
  }, [actions, canCreate, creating, projectCreationReady, taskCreationRequest])
  const startCreation = (kind: 'project' | 'task'): void => { setCreating(kind) }
  const focusSearch = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.target instanceof HTMLElement && event.target.matches('input, textarea, select, [contenteditable]')) return
    event.preventDefault()
    searchRef.current?.focus()
  }
  const newTask = <Button variant="primary" className={pageCss.primary}
    disabled={!canCreate || (project !== undefined && snapshot?.creatableParentPageIds.includes(project.projectId) !== true)} onClick={() => { startCreation('task') }}>
    <IconPlusOutlineRegular size={16} />{t('work.page.newTask')}</Button>
  const newProject = <Button variant="primary" className={pageCss.primary} disabled={!canCreateProject} onClick={() => { startCreation('project') }}>
    <IconPlusOutlineRegular size={16} />{t('workbench.newProject')}</Button>
  const changeMode = (mode: TeamWorkbenchSelection['mode']): void => {
    setProjectTab('overview')
    actions.setTeamSelection({ mode, projectId: null, taskId: null })
  }
  const dashboard = snapshot === null || selection.mode !== 'projects' || isProjectDetail ? null
    : workProjectDashboard({ projects, shown: matchingProjects, tasks, snapshot, avatars: screen.avatars, now, t, onOpen: openProject })
  const taskMode = selection.mode === 'tasks'
  return <div className={css.page} data-team-workbench onKeyDown={focusSearch}>
    {screen.spaceId === null ? <main className={css.empty}>
      <span className={css.emptyTile}><IconFolderOpenOutlineRegular size={22} /></span>
      <p>{t('teams.chooseSpace')}</p><Button onClick={() => { navigate('home') }}>{t('entry.home')}</Button>
    </main> : snapshot === null ? <main className={css.empty}>
      {teamResource.status === 'failed' || screen.status === 'error' ? <>
        <span className={css.emptyTile} data-tone="error"><IconWarningOutlineRegular size={22} /></span>
        <p className={css.errorLine} role="alert">{teamResource.failure?.message ?? screen.error ?? t('teams.loadFailed')}</p>
        <Button onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button>
      </> : <StateDot state="ongoing" size={24} />}
    </main> : <main ref={mainRef} className={pageCss.page} data-project-detail={isProjectDetail || undefined}>
      {trashOpen && restoreTask !== undefined && purgeTask !== undefined ? <>
        <Button size="sm" variant="ghost" onClick={() => { setTrashOpen(false) }}><IconChevronLeftOutlineRegular size={14} />{t('teams.panel')}</Button>
        <header className={pageCss.header}><h1>{t('work.page.trash')}</h1></header>
        <TaskTrash pages={trashedTasks} t={t} restore={restoreTask} purge={purgeTask}
          onSuccess={(text) => { setFeedback({ text }) }} />
      </> : <>
        {project === undefined ? <>
          <header className={pageCss.header} data-window-drag>
            <div><h1>{t('teams.panel')}</h1><p>{taskMode
              ? t('work.page.taskSubtitle', { tasks: tasks.filter(workTaskOpen).length, projects: activeProjects.length })
              : t('work.page.projectSubtitle', { count: activeProjects.length })}</p></div>
            <div className={pageCss.actions}>{taskMode ? <>
              {restoreTask === undefined || purgeTask === undefined ? null : <Button variant="ghost" onClick={() => { setTrashOpen(true) }}>
                <IconTrashOutlineRegular size={14} />{t('work.page.trashCount', { count: trashedTasks.length })}</Button>}
              {newTask}</> : newProject}</div>
          </header>
          <SegmentedTabs<TeamWorkbenchSelection['mode']> label={t('teams.panel')} appearance="line" value={selection.mode}
            className={pageCss.tabs} onChange={changeMode}
            items={workTabs(['tasks', 'projects'], tabsId, mode => t(mode === 'tasks' ? 'teams.tasks' : 'workbench.projects'))} />
        </> : null}
        {screen.error === null ? null : <div className={css.notice} role="alert">{screen.error}<Button size="sm" variant="ghost"
          onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></div>}
        {lifecycleError === null ? null : <p className={css.notice} role="alert">{lifecycleError}
          <Button size="sm" variant="ghost" onClick={() => { setLifecycleError(null) }}>{t('reference.close')}</Button></p>}
        {project !== undefined ? <ProjectOverviewPanel key={project.projectId} {...props} screen={{ ...screen, snapshot }}
          project={project} tasks={tasks}
          tab={projectTab} onTab={setProjectTab} newTask={newTask} onBack={() => { changeMode('projects') }}
          selection={selection} onTasks={viewTasks} onTask={selectTask} kickoff={kickoffs[project.projectId]}
          kickoffDismissed={dismissedPlans.includes(project.projectId)} onPlan={(agentId) => { startPlan(project.projectId, agentId) }}
          onPlanRetry={(agentId, requestId) => { startPlan(project.projectId, agentId, requestId) }}
          onPlanDismiss={() => { setDismissedPlans(current => [...current, project.projectId]) }}
          onPlanShow={() => { setDismissedPlans(current => current.filter(id => id !== project.projectId)) }}
          onOpenPlanningSession={(sessionId) => { openSession(sessionId, undefined, projectDestination(project)) }}
          onPlanApplied={() => {
            setDismissedPlans(current => [...current, project.projectId])
            setKickoffs((current) => {
              const attempt = current[project.projectId]
              return { ...current, [project.projectId]: attempt?.status === 'started'
                ? { status: 'adopted', sessionId: attempt.sessionId } : { status: 'adopted' } }
            })
            setFeedback({ text: t('work.project.applied') })
          }}
          {...(props.archiveProject === undefined ? {} : { onArchive: () => archive(project) })} />
          : dashboard !== null ? <>
            {dashboard.metrics}
            <div className={pageCss.filters} role="group" aria-label={t('workbench.projectList')}>
              <Input ref={searchRef} icon={<IconSearchOutlineRegular size={14} />} value={selection.projectQuery}
                aria-label={t('workbench.searchProjects')} placeholder={t('workbench.searchProjects')}
                onChange={(event) => { actions.setTeamSelection({ projectQuery: event.target.value }) }} />
              {PROJECT_FILTERS.map(filter => <Pill key={filter} active={projectFilter === filter} aria-pressed={projectFilter === filter}
                onClick={() => { setProjectFilter(filter) }}>{t(`work.page.projectFilter.${filter}`)}
                {filter === 'mine' ? null : <span className={pageCss.filterCount}>{projects.filter(item => filterProjects(item, filter)).length}</span>}</Pill>)}
            </div>
            {dashboard.cards}
          </> : <>
            <div className={pageCss.tools}>
              <div className={pageCss.filters} role="group" aria-label={t('workbench.views')}>
                <Input ref={searchRef} icon={<IconSearchOutlineRegular size={14} />} value={selection.taskQuery}
                  aria-label={t('workbench.searchTasks')} placeholder={t('workbench.searchTasks')}
                  onChange={(event) => { actions.setTeamSelection({ taskQuery: event.target.value }) }} />
                {TASK_FILTERS.map(filter => <Pill key={filter} active={taskFilter === filter} aria-pressed={taskFilter === filter}
                  onClick={() => { setTaskFilter(filter) }}>{t(`work.page.filter.${filter}`)}
                  <span className={pageCss.filterCount}>{taskScope.filter(task => filterTasks(task, filter)).length}</span></Pill>)}
              </div>
              <SegmentedTabs<TaskView> label={t('work.page.view')} appearance="line" value={taskView} className={pageCss.viewTabs}
                onChange={setTaskView} items={workTabs(TASK_VIEWS, `${tabsId}-task-view`,
                  view => t(view === 'board' ? 'view.board' : `work.page.${view}`))} />
            </div>
            <div className={pageCss.scope}>
              <select aria-label={t('workbench.projects')} value={taskProject?.projectId ?? ''}
                onChange={(event) => { actions.setTeamSelection({ taskProjectFilterId: event.target.value || null }) }}>
                <option value="">{t('work.page.allProjects')}</option>
                {projects.map(item => <option key={item.projectId} value={item.projectId}>{item.title}</option>)}
              </select>
              <select aria-label={t('task.assignee')} value={assignee} onChange={(event) => { setAssignee(event.target.value) }}>
                <option value="">{t('work.page.allPeople')}</option><option value="none">{t('work.page.unassigned')}</option>
                {members.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
              </select>
              {taskView !== 'list' ? null : <select aria-label={t('work.page.group')} value={grouping}
                onChange={(event) => {
                  const next = WORK_GROUPS.find(item => item === event.target.value)
                  if (next !== undefined) setGrouping(next)
                }}>
                {WORK_GROUPS.map(item => <option key={item} value={item}>{t(`work.page.group.${item}`)}</option>)}
              </select>}
            </div>
            <section role="tabpanel" id={`${tabsId}-task-view-panel`} aria-labelledby={`${tabsId}-task-view-${taskView}`} aria-label={t(taskView === 'board' ? 'view.board' : `work.page.${taskView}`)}>
              {taskView === 'board' ? <WorkBoard tasks={matchingTasks} allTasks={tasks} snapshot={snapshot} avatars={screen.avatars} t={t} onSelect={selectTask}
                onAdd={() => { startCreation('task') }} canCreate={canCreate} canManage={canManage} error={screen.error}
                onSaveLimits={(boardWipLimits, revision) => actions.saveSettings({ boardWipLimits }, revision)}
                onStart={id => props.humanTask(id, 'start')} />
                : matchingTasks.length === 0 ? <EmptyState className={pageCss.nothing ?? ''} icon={<IconChecklistOutlineRegular size={24} />}
                  title={t(tasks.length === 0 ? 'workbench.noTasksYet' : 'workbench.emptyView')}
                  body={t(tasks.length === 0 ? 'workbench.noTasksHint' : 'work.page.clearHint')}
                  primary={tasks.length === 0 ? newTask : <Button onClick={() => {
                    setAssignee('')
                    setTaskFilter('all')
                    actions.setTeamSelection({ taskProjectFilterId: null, taskQuery: '' })
                  }}>{t('workbench.clearFilter')}</Button>} />
                  : taskView === 'workload' ? <WorkTaskLoad tasks={matchingTasks} snapshot={snapshot} avatars={screen.avatars} t={t}
                    onPerson={(id) => { setAssignee(id); setTaskView('list') }} />
                    : taskView === 'timeline' || taskView === 'calendar' ? <WorkTaskDates tasks={matchingTasks} snapshot={snapshot} t={t} onSelect={selectTask}
                      calendar={taskView === 'calendar'} />
                      : <WorkTaskList tasks={matchingTasks} snapshot={snapshot} avatars={screen.avatars} t={t} grouping={grouping}
                        selected={drawerTaskId} onSelect={selectTask} />}
            </section>
          </>}
      </>}
    </main>}
    {creating !== 'project' || snapshot === null ? null : <SpaceProjectForm snapshot={snapshot}
      actorId={actorId} actions={actions} t={t} error={screen.error}
      planningAvailable={props.startProjectPlanning !== undefined && props.adoptProjectPlan !== undefined}
      onClose={() => {
        setCreating(null)
        if (projectLaunch !== null) props.finishWorkCreation?.(projectLaunch, true)
        setProjectLaunch(null)
      }} onCreated={(item, agentId) => {
        const archiveProject = props.archiveProject
        setFeedback({ text: t('work.page.projectCreated', { title: item.title }),
          ...(archiveProject === undefined ? {} : { undo: async () => {
            await archiveProject(item.projectId, true)
            actions.setTeamSelection({ mode: 'projects', projectId: null })
          } }) })
        openProject(item)
        setCreating(null)
        if (projectLaunch !== null) props.finishWorkCreation?.(projectLaunch, false)
        setProjectLaunch(null)
        if (agentId !== null) startPlan(item.projectId, agentId)
      }} />}
    {creating !== 'task' || snapshot === null ? null : <WorkTaskForm snapshot={snapshot} actions={actions} t={t}
      parentId={project?.projectId ?? taskProject?.projectId ?? null} avatars={screen.avatars} error={screen.error}
      initialInbox={taskLaunch != null} initialTitle={taskLaunch?.title ?? ''}
      onClose={() => {
        setCreating(null)
        if (taskLaunch != null) props.finishWorkCreation?.(taskLaunch.id, true)
        setTaskLaunch(null)
      }} onCreated={(id, title) => {
        setCreating(null)
        if (taskLaunch == null) selectTask(id)
        else {
          props.finishWorkCreation?.(taskLaunch.id, false)
          setProjectTaskId(null)
          actions.setTeamSelection({ mode: 'tasks', projectId: null, taskId: id, taskProjectFilterId: null, taskQuery: '' })
        }
        setTaskLaunch(null)
        setFeedback({ text: t('work.page.taskCreated', { title }) })
      }} />}
    {drawerTaskId === null || snapshot === null ? null : <Sheet open title={tasks.find(item => item.id === drawerTaskId)?.title ?? t('teams.tasks')}
      description={projects.filter(item => item.taskIds.includes(drawerTaskId)).map(item => item.title).join(' / ') || t('work.page.noProject')}
      className={pageCss.peekSheet ?? ''} contentClassName={pageCss.sheetBody ?? ''} closeLabel={t('reference.close')} onClose={closeTask}>
      <SpaceTaskPeek key={drawerTaskId} {...props} taskId={drawerTaskId} screen={screen}
        embedded managedEscape workLayout initialTab={executionTaskId === drawerTaskId ? 'execution' : 'overview'} onClose={closeTask}
        detailsExtra={tasks.filter(task => task.id === drawerTaskId).map(task =>
          <TaskAssociations key={task.id} {...props} screen={{ ...screen, snapshot }} task={task} />)}
        planExtra={tasks.filter(task => task.id === drawerTaskId).map(task => <Fragment key={task.id}>
          <SpaceStructuredPlan taskPlan ownerPageId={task.id}
            defaultGoal={snapshot.taskMeta.find(meta => meta.pageId === task.id)?.objective ?? task.title}
            state={snapshot.structuredPlans.find(plan => plan.ownerPageId === task.id)} tasks={[task]}
            {...(task.assigneeId === null || props.startTaskPlanning === undefined
              || !snapshot.agents.some(agent => agent.id === task.assigneeId && agent.status === 'active') ? {}
              : { taskPlanner: { plannerId: task.assigneeId, start: props.startTaskPlanning, openSession: props.openSession } })}
            editable={snapshot.creatableParentPageIds.includes(task.id)} t={t} actions={actions} />
          {!snapshot.creatableParentPageIds.includes(task.id) ? null
            : <SpaceTaskAdvanced taskId={task.id} screen={screen} t={t} actions={actions} showBrief />}
        </Fragment>)}
        {...(trash === undefined ? {} : { onTrash: trash, onTrashed: closeTask })} />
    </Sheet>}
    {feedback === null ? null : feedback.bottom ? <div className={pageCss.taskUndo}>
      <span role="status">{feedback.text}</span>
      {feedback.undo === undefined ? null : <Button size="sm" variant="ghost" onClick={undoFeedback}>{t('work.project.undo')}</Button>}
    </div> : <Toast key={feedback.text} text={feedback.text} tone="success" holdMs={8000}
      onDone={() => { setFeedback(current => current === feedback ? null : current) }}
      {...(feedback.undo === undefined ? {} : { actions: [{ label: t('work.project.undo'), onClick: undoFeedback }] })} />}
    {denied ? null : <SpaceExecutionOverlays {...props} screen={screen} />}
  </div>
}

function ProjectOverviewPanel({ project, tasks, screen, selection, onTasks, onTask, kickoff, kickoffDismissed,
  tab, onTab, onBack, newTask,
  onPlan, onPlanRetry, onPlanDismiss, onPlanShow, onPlanApplied, onOpenPlanningSession, onArchive, ...props }: WorkbenchProps & {
    tab: ProjectTab
    onTab: (tab: ProjectTab) => void
    onBack: () => void
    newTask: React.ReactNode
    kickoff: ProjectKickoffState | undefined
    kickoffDismissed: boolean
    onPlan: (agentId: string) => void
    onPlanRetry: (agentId: string, requestId: string) => void
    onPlanDismiss: () => void
    onPlanShow: () => void
    onPlanApplied: () => void
    onOpenPlanningSession: (sessionId: string) => void
    onArchive?: () => Promise<void>
    project: ProjectOverview
    tasks: readonly TeamTask[]
    screen: SpaceScreen & { snapshot: NonNullable<SpaceScreen['snapshot']> }
    selection: TeamWorkbenchSelection
    onTask: (id: string) => void
    onTasks: (id: string, assignee?: string) => void
  }) {
  const { t, actions, openPage } = props
  const snapshot = screen.snapshot
  const [settings, setSettings] = useState(false)
  const projectTabsId = useId()
  const [projectMenu, setProjectMenu] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [aiError, setAIError] = useState<string | null>(null)
  const [now] = useState(() => Date.now())
  const projectTasks = tasks.filter(task => project.taskIds.includes(task.id))
  const counts = workTaskMetrics(projectTasks, snapshot.pages, now)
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
  const eligiblePlanners = snapshot.agents.filter(agent => agent.status === 'active'
    && project.agentBindings.some(binding => binding.agentId === agent.id))
  const [plannerId, setPlannerId] = useState('')
  const planner = eligiblePlanners.find(agent => agent.id === plannerId) ?? eligiblePlanners[0]
  const hasKickoffDraft = plan?.versions.some(version => version.status === 'draft'
    && (version.plan.taskBlueprints.length > 0 || version.plan.milestones.length > 0)) === true
  const hasKickoffHistory = props.getProjectPlanningSession !== undefined && eligiblePlanners.length > 0 && plan?.activeVersion != null
  const kickoffAvailable = kickoff !== undefined || hasKickoffDraft || hasKickoffHistory
  const kickoffVisible = !kickoffDismissed && kickoffAvailable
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
    <header className={pageCss.detailHeader} data-window-drag>
      <nav aria-label={t('work.page.backProjects')}><Button size="sm" variant="ghost" onClick={onBack}>{t('workbench.projects')}</Button>
        <IconChevronRightOutlineRegular size={13} /><span>{project.title}</span></nav>
      <div className={pageCss.header}>
        <div className={pageCss.detailTitle}>
          <h1><Input className={pageCss.headingInput ?? ''} aria-label={t('workbench.projectTitle')} value={draft?.fields.title ?? project.title} disabled={!editable}
            maxLength={200} onChange={(event) => { actions.editTeamProject(project.projectId, { title: event.target.value }) }}
            onBlur={() => { if ((draft?.fields.title ?? project.title).trim() !== '') void actions.saveTeamProject(project.projectId) }} /></h1>
          <div className={pageCss.detailMeta}><span role="group" aria-label={t('workbench.projectHealth')}><StatusChip tone={healthTone(project.health)}>{t(`workbench.health.${project.health}`)}</StatusChip></span>
            <span>{t('work.page.projectMeta', { open: counts.open, done: counts.done })}</span></div>
        </div>
        <div className={pageCss.actions}>
          {!editable || project.status !== 'active' || props.startProjectPlanning === undefined || planner === undefined ? null :
            <Button variant="ghost" onClick={() => {
              onTab('overview')
              if (kickoffAvailable) onPlanShow(); else onPlan(planner.id)
            }}><IconAgentPresetOutlineRegular size={16} />{t('work.project.startPlan')}</Button>}
          {project.status === 'archived' && onArchive !== undefined ? <Button variant="ghost" onClick={() => {
            setProjectError(null)
            void onArchive().catch((cause: unknown) => { setProjectError(cause instanceof Error ? cause.message : String(cause)) })
          }}>{t('workbench.restore')}</Button> : <Menu compact portal open={projectMenu} onClose={() => { setProjectMenu(false) }}
            anchor={<Button variant="ghost" aria-expanded={projectMenu} aria-haspopup="menu" aria-label={t('work.page.more')}
              onClick={() => { setProjectMenu(value => !value) }}><IconEllipsisOutlineRegular size={16} /></Button>}>
            <MenuItemButton onSelect={() => { setProjectMenu(false); setSettings(true) }}>{t('workbench.projectSettings')}</MenuItemButton>
          </Menu>}
          {project.status === 'archived' ? null : newTask}
        </div>
      </div>
      {projectError === null ? null : <p className={css.notice} role="alert">{projectError}</p>}
      {draft?.fields.title?.trim() !== '' ? null : <p className={css.notice} role="alert">{t('workbench.titleRequired')}</p>}
      {draft?.status !== 'error' ? null : <p className={css.notice} role="alert">{draft.error}<Button size="sm" variant="ghost"
        onClick={() => { void actions.saveTeamProject(project.projectId) }}>{t('workbench.retrySave')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { actions.discardTeamProject(project.projectId) }}>{t('project.discard')}</Button>
      </p>}
      {draft?.status !== 'saving' ? null : <p className={css.secondary} role="status">{t('workbench.saving')}</p>}
    </header>
    <SegmentedTabs<ProjectTab> label={t('workbench.projects')} appearance="line" value={tab} className={pageCss.tabs}
      onChange={onTab} items={workTabs(PROJECT_TAB_IDS, projectTabsId, value => t(`work.page.${value}`))} />
    <div role="tabpanel" id={`${projectTabsId}-panel`} aria-labelledby={`${projectTabsId}-${tab}`}>
      {tab === 'map' ? <div className={pageCss.projectMap}>
        {project.milestones.map(milestone => <section key={milestone.id} aria-label={milestone.title}>
          <h2>{milestone.title}</h2>
          {milestone.taskIds.length === 0 ? <p>{t('work.page.emptyBoard')}</p> : projectTasks.filter(task => milestone.taskIds.includes(task.id)).map(task =>
            <Button size="sm" key={task.id} variant="ghost" onClick={() => { onTask(task.id) }}><StateDot state={task.status === 'done' ? 'done' : 'idle'} />{task.title}</Button>)}
        </section>)}
        <section aria-label={t('work.page.otherTasks')}><h2>{t('work.page.otherTasks')}</h2>
          {projectTasks.filter(task => !project.milestones.some(item => item.taskIds.includes(task.id))).map(task =>
            <Button size="sm" key={task.id} variant="ghost" onClick={() => { onTask(task.id) }}><StateDot state={task.status === 'done' ? 'done' : 'idle'} />{task.title}</Button>)}
          {projectTasks.every(task => project.milestones.some(item => item.taskIds.includes(task.id))) ? <p>{t('work.page.emptyBoard')}</p> : null}
        </section>
        <WorkDependencyGroups snapshot={snapshot} taskIds={project.taskIds} t={t} onTask={onTask} />
      </div> : tab === 'timeline' || tab === 'graph' ? <ProjectMapPanel key={tab} {...props} screen={screen} project={project} tasks={projectTasks}
        initialView={tab === 'timeline' ? 'gantt' : 'graph'} onTasks={onTasks} onTask={onTask} />
        : tab === 'activity' ? <SpaceTeamActivity {...props} spaceId={project.spaceId}
          actorId={screen.actorId ?? 'owner'} memberId={undefined} members={people} avatars={screen.avatars}
          targetPageIds={[project.projectId, ...project.taskIds, ...project.resourceRefs.filter(ref => ref.type === 'page').map(ref => ref.objectId)]} onRetry={() => { void actions.refresh() }} /> : <>
          <div className={pageCss.detailSummary}>
            <div className={pageCss.detailProgress}><ProgressRing ratio={ratio} tone={ringTone(project, ratio)} size={82}
              label={ratio === null ? t('workbench.progressUnmeasured') : t('workbench.progressPercent', { percent })}>
              {ratio === null ? '–' : `${percent}%`}</ProgressRing></div>
            <div className={pageCss.detailGoal}>
              <textarea className={css.projectGoal} aria-label={t('workbench.projectGoal')} placeholder={t('workbench.goalPlaceholder')}
                value={draft?.fields.description ?? project.description} disabled={!editable} maxLength={8000}
                onChange={(event) => { actions.editTeamProject(project.projectId, { description: event.target.value }) }}
                onBlur={() => { void actions.saveTeamProject(project.projectId) }} />
              <div className={pageCss.detailMeta}>
                {!editable ? null : <div className={pageCss.healthControls} role="group" aria-label={t('workbench.projectHealth')}>
                  {(['on_track', 'needs_attention', 'at_risk'] as const).map(health => <Pill key={health}
                    active={(draft?.fields.health ?? project.health) === health}
                    aria-pressed={(draft?.fields.health ?? project.health) === health}
                    onClick={() => {
                      actions.editTeamProject(project.projectId, { health })
                      void actions.saveTeamProject(project.projectId)
                    }}>
                    {t(`workbench.health.${health}`)}</Pill>)}
                </div>}
                <AvatarStack people={stack} label={t('workbench.participantsLabel', { names: stack.map(person => person.name).join(', ') })} />
                <span>{t('workbench.projectParticipantCount', { count: project.participantCounts.total })}</span>
                {project.milestones.find(item => item.acceptedAt === null) === undefined ? null :
                  <Button size="sm" variant="ghost" onClick={() => { onTab('map') }}>{project.milestones.find(item => item.acceptedAt === null)?.title}</Button>}
              </div>
            </div>
            <div className={pageCss.detailCounters}>
              <span>{t('work.page.openTasks')}<strong>{counts.open}</strong></span>
              <span>{t('work.page.taskStatus.review')}<strong>{counts.review}</strong></span>
              <span>{t('work.page.overdue')}<strong>{counts.overdue}</strong></span>
              <span>{t('work.page.done')}<strong>{counts.done}</strong></span>
            </div>
          </div>
          <div className={`${pageCss.overviewCharts} ${pageCss.overviewChartRow}`}>
            <WorkBurnUp tasks={projectTasks} now={now} t={t} />
            <WorkTaskLoad compact tasks={projectTasks} snapshot={snapshot} avatars={screen.avatars} t={t}
              onPerson={(id) => { onTasks(project.projectId, id) }} />
          </div>
          {!editable || project.status !== 'active' || props.adoptProjectPlan === undefined ? null : kickoffVisible
            ? <SpaceProjectKickoff projectId={project.projectId} attempt={kickoff} plan={plan} t={t} adopt={props.adoptProjectPlan}
              onRetry={onPlanRetry} onReload={actions.refresh} onClose={onPlanDismiss}
              openSession={onOpenPlanningSession} onApplied={onPlanApplied}
              {...(props.getProjectPlanningSession === undefined ? {} : { getPlanningSession: props.getProjectPlanningSession })} />
            : kickoffAvailable
              ? <Button size="sm" variant="ghost" onClick={onPlanShow}>{t('work.project.planTitle')}</Button>
              : props.startProjectPlanning === undefined || planner === undefined ? null : <form className={css.planStart}
                onSubmit={(event) => { event.preventDefault(); onPlan(planner.id) }}>
                <label>{t('work.project.planner')} <select value={planner.id} onChange={(event) => { setPlannerId(event.target.value) }}>
                  {eligiblePlanners.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
                </select></label>
                <Button size="sm" variant="outline" type="submit">{t('work.project.startPlan')}</Button>
              </form>}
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
          <SpaceStructuredPlan ownerPageId={project.projectId} defaultGoal={project.description || project.title} state={plan}
            overview={project} tasks={projectTasks} editable={editable} t={t} actions={actions} />
          <section className={css.section} aria-label={t('teams.tasks')}>
            <div className={css.sectionHeading}><h2>{t('teams.tasks')}</h2>
              <Button size="sm" variant="ghost" onClick={() => { onTasks(project.projectId) }}>{t('workbench.viewTasks')}</Button></div>
            {counts.open === 0 ? <p className={css.secondary}>{t('work.page.noOpenTasks')}</p> : projectTasks.filter(workTaskOpen).slice(0, 6).map(task =>
              <button type="button" className={css.workRow} key={task.id} onClick={() => { onTask(task.id) }}>
                <StateDot state={task.group === 'needsAttention' ? 'warning' : task.group === 'inProgress' ? 'ongoing' : 'idle'} />
                <span><strong>{task.title}</strong></span><small>{teamTaskLabel(task, t)}</small>
              </button>)}
          </section>
          <SpaceProjectExecution projectId={project.projectId} screen={screen} t={t} actions={actions}
            openSession={props.openSession} useResource={props.useResource} controlNativeProject={props.controlNativeProject} />
          <VerificationHistory key={JSON.stringify([project.projectId, screen.actorId])}
            projectId={project.projectId} spaceId={project.spaceId}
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
        </>}
      {tab !== 'overview' ? null : <section className={css.section} aria-label={t('workbench.recent')}>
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
      </section>}
    </div>
    {aiError === null ? null : <p role="alert" className={css.notice}>{aiError}</p>}
    <Sheet open={settings} title={t('workbench.projectSettings')} closeLabel={t('confirm.cancel')} onClose={() => { setSettings(false) }}>
      <div className={pageCss.actions}>
        <Button size="sm" variant="ghost" onClick={() => { openPage(project.projectId) }}>{t('workbench.openProject')}</Button>
        <Tooltip label={t(selection.pinnedProjectIds.includes(project.projectId) ? 'workbench.unpinProject' : 'workbench.pinProject')}>
          <Button size="sm" variant="ghost" aria-label={t(selection.pinnedProjectIds.includes(project.projectId) ? 'workbench.unpinProject' : 'workbench.pinProject')}
            onClick={() => { actions.setTeamSelection({ pinnedProjectIds: selection.pinnedProjectIds.includes(project.projectId)
              ? selection.pinnedProjectIds.filter(id => id !== project.projectId)
              : [...selection.pinnedProjectIds, project.projectId] }) }}>
            {selection.pinnedProjectIds.includes(project.projectId)
              ? <IconPinFillRegular size={14} /> : <IconPinOutlineRegular size={14} />}
          </Button>
        </Tooltip>
        <Button size="sm" variant="ghost" onClick={() => {
          actions.setTeamSelection({ aiBinding: selection.aiBinding.mode === 'pinned' ? { mode: 'follow' }
            : { mode: 'pinned', type: 'project', id: project.projectId } })
        }}>{t(selection.aiBinding.mode === 'pinned' ? 'workbench.unpin' : 'workbench.pin')}</Button>
        <Button size="sm" variant="ghost" onClick={() => { setAIError(null); void props.openTeamCollaboration(undefined).then(() => {
          setSettings(false)
        }, (error: unknown) => {
          setAIError(error instanceof Error ? error.message : String(error))
        }) }}>{t('workbench.openAI')}</Button>
      </div>
      <ProjectSettings {...props} project={project} screen={screen} editable={editable}
        {...(onArchive === undefined ? {} : { onArchive: async () => { await onArchive(); setSettings(false) } })} /></Sheet>
  </article>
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
  const trashedTaskIds = useMemo(() => new Set(snapshot.pages.filter(page => page.kind === 'task' && page.lifecycle === 'trashed')
    .map(page => page.id)), [snapshot.pages])
  return <SpaceProjectMap project={project} tasks={tasks}
    plan={snapshot.structuredPlans.find(plan => plan.ownerPageId === project.projectId)}
    relations={snapshot.taskRelations} pages={snapshot.pages} t={t} onTask={onTask}
    onTasks={() => { onTasks(project.projectId) }} {...(initialView === undefined ? {} : { lockedView: initialView })}
    graph={{ spaceId: project.spaceId, actorId: screen.actorId ?? 'owner', projectId: project.projectId,
      useResource: props.useResource, actions, openPage, openSession: props.openSession, openContentReference: props.openContentReference,
      openGraphDataReference: props.openGraphDataReference, trashedTaskIds,
      phases: project.phases.map(phase => ({ id: phase.id, title: phase.title })),
      owners: project.participants.map(person => ({
        id: person.principalId, title: people.find(member => member.id === person.principalId)?.name
          ?? snapshot.principals.find(principal => principal.id === person.principalId)?.displayName ?? person.principalId,
      })) }} />
}

function ProjectSettings({ project, screen, editable, t, actions, onArchive }: Pick<WorkbenchProps, 't' | 'actions'> & {
  project: ProjectOverview
  screen: SpaceScreen & { snapshot: NonNullable<SpaceScreen['snapshot']> }
  editable: boolean
  onArchive?: () => Promise<void>
}) {
  const snapshot = screen.snapshot
  const [resourceType, setResourceType] = useState<ProjectResourceRef['type']>('page')
  const [resourceObject, setResourceObject] = useState('')
  const [resourceLabel, setResourceLabel] = useState('')
  const [resourceVersion, setResourceVersion] = useState('')
  const resourceRequest = useRef<{ digest: string; request: Omit<ProjectApplyRequest, 'actorId'> } | null>(null)
  const [pending, setPending] = useState(false)
  const [archiveError, setArchiveError] = useState<string | null>(null)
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
    {archiveError === null ? null : <p role="alert" className={css.notice}>{archiveError}</p>}
    <Button size="sm" variant="ghost" disabled={(!editable && project.status === 'active') || pending} onClick={() => {
      setPending(true)
      setArchiveError(null)
      const operation = onArchive?.() ?? actions.applyTeamProject({ spaceId: project.spaceId, projectId: project.projectId,
        requestId: randomUUID(), expectedRevision: project.revision, action: project.status === 'active' ? 'archive' : 'restore' })
      void operation.catch((cause: unknown) => { setArchiveError(cause instanceof Error ? cause.message : String(cause)) })
        .finally(() => { setPending(false) })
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
  return <section className={pageCss.peekAssociations} aria-label={t('workbench.relatedTasks')}>
    <div className={css.sectionHeading}>
      <h2>{t('workbench.relatedTasks')}</h2>
      <Button size="sm" variant="ghost" onClick={() => { setEditing(value => !value) }}>{t('workbench.projectSettings')}</Button></div>
    <p className={css.secondary}>{projectIds.map(id => snapshot.projects.find(project => project.projectId === id)?.title).filter(Boolean).join(' · ') || t('workbench.noPrimary')}</p>
    <WorkDependencyGroups snapshot={snapshot} taskIds={[task.id]} t={t} />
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

function WorkDependencyGroups({ snapshot, taskIds, t, onTask }: Pick<WorkbenchProps, 't'> & {
  snapshot: NonNullable<SpaceScreen['snapshot']>
  taskIds: readonly string[]
  onTask?: (id: string) => void
}) {
  const targets = new Set(taskIds)
  const dependencies = new Set(snapshot.taskRelations.filter(relation => targets.has(relation.taskPageId))
    .flatMap(relation => relation.dependencies.map(dependency => dependency.taskId)))
  if (dependencies.size === 0) return null
  const visible = teamTasks(snapshot, new Date().toISOString(), true).filter(task => dependencies.has(task.id))
  const groups = new Map<TeamTask['status'], TeamTask[]>()
  for (const task of visible) {
    const group = groups.get(task.status)
    if (group === undefined) groups.set(task.status, [task])
    else group.push(task)
  }
  return <section className={pageCss.dependencyGroups} aria-label={t('workbench.dependencies')}>
    <h2>{t('workbench.dependencies')}</h2>
    {Array.from(groups, ([status, items]) => {
      const state = status === 'done' ? 'done' : status === 'failed' ? 'error' : status === 'running' ? 'ongoing'
        : status === 'review' || status === 'waiting' || status === 'paused' ? 'warning' : 'idle'
      return <div key={status}>
        <h3><StateDot state={state} />{t(`status.${status}`)}<small>{items.length}</small></h3>
        <ul>{items.map(item => <li key={item.id}>{onTask === undefined ? item.title
          : <Button size="sm" variant="ghost" onClick={() => { onTask(item.id) }}>{item.title}</Button>}</li>)}</ul>
      </div>
    })}
    {visible.length === dependencies.size ? null
      : <p>{t('workbench.projectMap.unavailable', { count: dependencies.size - visible.length })}</p>}
  </section>
}
