// @vitest-environment jsdom
/** Project diagrams preserve dependency order and display only recorded scheduling facts. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PageRecord, ProjectOverview, StructuredPlanState, TaskRelations, TeamTask } from '@moonweaveai/cantilune-space/types'
import { projectDatePosition, projectMap } from '../src/client/project-map.ts'
import { SpaceProjectMap } from '../src/client/SpaceProjectMap.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

// The chart adapter has its own lifecycle and browser interaction suites.
vi.mock('../src/client/SpaceProjectForceGraph.tsx', () => ({ SpaceProjectForceGraph: () => null }))

afterEach(cleanup)
const counts = { total: 0, needsAttention: 0, inProgress: 0, notStarted: 0, completed: 0, cancelled: 0 }
const instant = '2026-10-01T00:00:00.000Z'
function task(id: string, fields: Partial<TeamTask> = {}): TeamTask {
  return { id, title: id, assigneeId: null, human: false, humanSubmission: null, humanActions: [], group: 'notStarted',
    status: 'draft', stage: null, activeRunCount: 0, runIds: [], sessionIds: [], createdAt: instant, updatedAt: instant,
    startedAt: null, acceptedAt: null, attentionAt: null, ...fields }
}
function project(taskIds: readonly string[], fields: Partial<ProjectOverview> = {}): ProjectOverview {
  return { spaceId: 'space', pageId: 'project', projectId: 'project', revision: 1, title: 'Project', description: '',
    health: 'unknown', leadPersonId: null, memberPersonIds: [], agentBindings: [], resourceRefs: [], status: 'active',
    createdAt: instant, updatedAt: instant, taskIds, attentionTaskIds: [], taskCounts: { ...counts, total: taskIds.length },
    participants: [], participantCounts: { total: 0, human: 0, ai: 0 }, phases: [], milestones: [],
    progress: { accepted: 0, planned: 0, ratio: null }, ...fields }
}
function relation(taskPageId: string, dependencyTaskIds: readonly string[]): TaskRelations {
  return { spaceId: 'space', taskPageId, revision: 1, projectIds: ['project'], primaryProjectId: 'project',
    dependencyTaskIds: [...dependencyTaskIds], dependencies: dependencyTaskIds.map(taskId => ({ taskId, requires: 'accepted' })), relatedTaskIds: [] }
}
function page(id: string, dueAt: string): PageRecord & { id: string } {
  return { id, spaceId: 'space', title: id, kind: 'task', parentId: null, bodyKind: 'prose', mediaType: 'text/plain',
    mountRelativePath: null, status: 'draft', assigneeAgentId: null, sessionId: null, weight: null, organizationRole: null,
    lifecycle: 'active', previousParentId: null, favorite: false, orderKey: '0', dueAt, aclMode: 'inherit', tags: [],
    headRevisionId: 'revision', createdBy: null, sourcePageId: null, sourceRevisionId: null, cover: null, icon: null,
    locked: false, fullWidth: false, smallText: false, template: false, trashedAt: null, purgedAt: null,
    createdAt: instant, updatedAt: instant }
}
function plan(): StructuredPlanState {
  return { spaceId: 'space', ownerPageId: 'project', level: 'project', revision: 1, activeVersion: 1, draftVersion: null,
    activations: [], milestoneAcceptances: [], versions: [{ version: 1, status: 'active', createdAt: instant, createdBy: 'owner',
      plan: { goal: 'Deliver evidence', acceptanceRules: [], taskBlueprints: [],
        phases: [{ id: 'research', title: 'Research', dependsOn: [], acceptance: [], taskIds: ['a', 'b'] },
          { id: 'publish', title: 'Publish', dependsOn: ['research'], acceptance: [], taskIds: ['c'] }],
        milestones: [{ id: 'release', title: 'Release', phaseId: 'publish', taskIds: ['c'], acceptance: ['Evidence independently verified'] }] } }] }
}
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}

it('places independent tasks in parallel and maps prerequisite arrows into later stages', () => {
  const result = projectMap({ project: project(['a', 'b', 'c', 'd']), tasks: ['a', 'b', 'c', 'd'].map(id => task(id)),
    relations: [relation('c', ['a', 'b']), relation('d', ['c'])], plan: undefined, pages: [] })
  expect(Object.fromEntries(result.nodes.map(node => [node.taskId, node.stage]))).toEqual({ a: 0, b: 0, c: 1, d: 2 })
  expect(result.edges.map(edge => [edge.source, edge.target])).toEqual([
    ['task:a', 'task:c'], ['task:b', 'task:c'], ['task:c', 'task:d'],
  ])
  expect(result.dates).toBeNull()
})

it('keeps phase ordering separate from task prerequisites and links every mapped milestone task', () => {
  const result = projectMap({ project: project(['a', 'b', 'c'], {
    phases: [{ id: 'research', title: 'Research', taskIds: ['a', 'b'], taskCounts: counts, state: 'in_progress' },
      { id: 'publish', title: 'Publish', taskIds: ['c'], taskCounts: counts, state: 'not_started' }],
    milestones: [{ id: 'release', title: 'Release', acceptedAt: null, taskIds: ['c'], taskCounts: counts, state: 'not_started' }],
  }), tasks: ['a', 'b', 'c'].map(id => task(id)), relations: [], plan: plan(), pages: [] })
  expect(result.edges.filter(edge => edge.kind === 'phase').map(edge => [edge.source, edge.target])).toEqual([
    ['task:a', 'task:c'], ['task:b', 'task:c'],
  ])
  expect(result.nodes.find(node => node.kind === 'milestone')).toMatchObject({ stage: 2, phaseTitle: 'Publish',
    completion: 0, acceptance: ['Evidence independently verified'] })
})

it('marks only members of a dependency cycle while keeping downstream nodes reachable', () => {
  const result = projectMap({ project: project(['a', 'b', 'c', 'd']), tasks: ['a', 'b', 'c', 'd'].map(id => task(id)),
    relations: [relation('a', ['b']), relation('b', ['a']), relation('c', ['b']), relation('d', ['d'])], plan: undefined, pages: [] })
  expect(result.nodes.filter(node => node.cycle).map(node => node.taskId).toSorted()).toEqual(['a', 'b', 'd'])
  expect(result.nodes.find(node => node.taskId === 'c')).toMatchObject({ stage: 1, cycle: false })
  expect(new Set(result.nodes.filter(node => node.taskId === 'a' || node.taskId === 'b').map(node => node.stage))).toEqual(new Set([0]))
})

it('shows phase sequence through milestones when a phase has no readable mapped task', () => {
  const state = plan()
  const active = state.versions[0]!
  const result = projectMap({ project: project(['c'], {
    phases: [{ id: 'research', title: 'Research', taskIds: [], taskCounts: counts, state: 'unmapped' },
      { id: 'publish', title: 'Publish', taskIds: ['c'], taskCounts: counts, state: 'not_started' }],
    milestones: [{ id: 'evidence', title: 'Evidence accepted', acceptedAt: null, taskIds: [], taskCounts: counts, state: 'unmapped' }],
  }), tasks: [task('c')], relations: [], pages: [], plan: { ...state, versions: [{ ...active, plan: { ...active.plan,
    milestones: [{ id: 'evidence', title: 'Evidence accepted', phaseId: 'research', acceptance: [], taskIds: [] }] } }] } })
  expect(result.edges).toMatchObject([{ source: 'milestone:evidence', target: 'task:c', kind: 'phase' }])
  expect(result.nodes.find(node => node.taskId === 'c')?.stage).toBe(1)
})

it('does not reveal missing task titles or fabricate nodes for unreadable dependencies', () => {
  const result = projectMap({ project: project(['a', 'unavailable']), tasks: [task('a'), task('outside')],
    relations: [relation('a', ['unavailable', 'outside'])], plan: undefined, pages: [] })
  expect(result.nodes.map(node => node.taskId)).toEqual(['a'])
  expect(result.edges).toEqual([])
  expect(result.unavailable).toBe(2)
})

it('places actual activity and due markers without treating creation as a planned start', () => {
  const startedAt = '2026-10-02T00:00:00.000Z', acceptedAt = '2026-10-04T00:00:00.000Z', dueAt = '2026-10-06T00:00:00.000Z'
  const result = projectMap({ project: project(['a', 'b', 'c']), tasks: [task('a', { startedAt, acceptedAt,
    updatedAt: acceptedAt, status: 'done' }), task('b'), task('c')], relations: [], plan: undefined, pages: [page('c', dueAt)] })
  expect(result.nodes.find(node => node.taskId === 'b')).toMatchObject({ startedAt: null, activityAt: null, finishedAt: null, dueAt: null })
  expect(result.dates).toEqual({ start: Date.parse(startedAt), end: Date.parse(dueAt) })
  expect(projectDatePosition(Date.parse(acceptedAt), result.dates!)).toBe(50)
  expect(projectDatePosition(Date.parse(instant), result.dates!)).toBe(0)
  expect(projectDatePosition(Date.parse('2026-11-01T00:00:00.000Z'), result.dates!)).toBe(100)
})

it('keeps milestone acceptance distinct from task completion intensity', () => {
  const result = projectMap({ project: project(['a'], { milestones: [
    { id: 'pending', title: 'Awaiting signoff', acceptedAt: null, taskIds: ['a'], taskCounts: { ...counts, total: 1, completed: 1 }, state: 'awaiting_acceptance' },
    { id: 'accepted', title: 'Accepted', acceptedAt: instant, taskIds: [], taskCounts: counts, state: 'accepted' },
  ] }), tasks: [task('a', { status: 'done' })], relations: [], plan: undefined, pages: [] })
  expect(result.nodes.find(node => node.id === 'milestone:pending')?.completion).toBeLessThan(1)
  expect(result.nodes.find(node => node.id === 'milestone:accepted')).toMatchObject({ completion: 1, finishedAt: Date.parse(instant) })
})

it('keeps changed accepted tasks visibly in need of attention', () => {
  const result = projectMap({ project: project(['a'], { attentionTaskIds: ['a'] }), tasks: [task('a', { status: 'done', acceptedAt: instant })],
    relations: [], plan: undefined, pages: [] })
  expect(result.nodes[0]).toMatchObject({ attention: true, state: 'done', completion: 0.5, finishedAt: null })
  render(<SpaceProjectMap project={project(['a'], { attentionTaskIds: ['a'], progress: { accepted: 1, planned: 2, ratio: 0.5 } })}
    tasks={[task('a', { status: 'done' })]} relations={[]} plan={undefined} pages={[]} t={t} onTask={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /^a ·/u }))
  const details = screen.getByRole('region', { name: en['workbench.projectMap.details'] })
  expect(within(details).getByText(/Needs attention/)).toBeTruthy()
  expect(screen.getByText(t('workbench.acceptedProgress', { accepted: 1, planned: 2 }))).toBeTruthy()
})

it('retains active-plan milestone acceptance evidence after inputs change without claiming current completion', () => {
  const state: StructuredPlanState = { ...plan(), milestoneAcceptances: [
    { version: 2, milestoneId: 'release', acceptedAt: instant, acceptedBy: 'owner', basis: 'Other plan evidence' },
    { version: 1, milestoneId: 'release', acceptedAt: instant, acceptedBy: 'owner', basis: 'Compared the retained source independently' },
  ] }
  const overview = project([], { milestones: [{ id: 'release', title: 'Release', acceptedAt: instant,
    taskIds: [], taskCounts: counts, state: 'needs_attention' }] })
  const result = projectMap({ project: overview, tasks: [], relations: [], plan: state, pages: [] })
  expect(result.nodes[0]).toMatchObject({ state: 'needs_attention', attention: true, finishedAt: null,
    acceptanceBasis: 'Compared the retained source independently', acceptanceRecordedAt: Date.parse(instant) })
  render(<SpaceProjectMap project={overview} tasks={[]} relations={[]} plan={state} pages={[]} t={t} onTask={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /^Release ·/u }))
  const details = screen.getByRole('region', { name: en['workbench.projectMap.details'] })
  expect(within(details).getByText(en['workbench.acceptBasis'])).toBeTruthy()
  expect(within(details).getByText('Compared the retained source independently')).toBeTruthy()
  expect(within(details).queryByText('Other plan evidence')).toBeNull()
  expect(within(details).getByText(/Needs attention/)).toBeTruthy()
  expect(within(details).queryByText(/^Finished /)).toBeNull()
})

it('selects tasks and milestones, opens tasks, and retains undated items', () => {
  const onTask = vi.fn()
  render(<SpaceProjectMap project={project(['a'], { milestones: [{ id: 'release', title: 'Release', acceptedAt: null,
    taskIds: ['a'], taskCounts: counts, state: 'not_started' }] })} tasks={[task('a', { title: 'Research evidence' })]}
  plan={plan()} relations={[]} pages={[]} t={t} onTask={onTask} />)
  expect({
    defaultView: screen.getByRole('button', { name: en['workbench.projectMap.gantt'] }).getAttribute('aria-pressed'),
    calendar: screen.getByRole('region', { name: en['workbench.projectMap.gantt'] }).getAttribute('aria-label'),
    details: screen.queryByRole('region', { name: en['workbench.projectMap.details'] }) !== null,
    taskPicker: screen.queryByRole('combobox', { name: en['workbench.projectMap.taskList'] }) !== null,
  }).toMatchInlineSnapshot(`
    {
      "calendar": "Timeline",
      "defaultView": "true",
      "details": false,
      "taskPicker": false,
    }
  `)
  expect(screen.queryByRole('region', { name: en['workbench.projectMap.details'] })).toBeNull()
  expect(screen.queryByRole('combobox', { name: en['workbench.projectMap.taskList'] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Research evidence ·/u }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.openTask'] }))
  expect(onTask).toHaveBeenCalledWith('a')
  fireEvent.click(screen.getByRole('button', { name: en['reference.close'] }))
  expect(screen.queryByRole('region', { name: en['workbench.projectMap.details'] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Release ·/u }))
  expect(within(screen.getByRole('region', { name: en['workbench.projectMap.details'] })).getByText('Evidence independently verified')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.gantt'] }))
  expect(screen.getByText(en['workbench.projectMap.dependencyOrder'])).toBeTruthy()
  expect(screen.queryByText(en['workbench.projectMap.dated'])).toBeNull()
})

it('retains all authorized undated tasks and milestones in their timeline rows', () => {
  const tasks = Array.from({ length: 40 }, (_, index) => task(`task-${index}`))
  render(<SpaceProjectMap project={project(tasks.map(task => task.id), { milestones: [{ id: 'release', title: 'Release',
    acceptedAt: null, taskIds: [], taskCounts: counts, state: 'unmapped' }] })} tasks={tasks}
  plan={undefined} relations={[]} pages={[]} t={t} onTask={vi.fn()} />)
  expect(screen.getAllByRole('button').filter(button => button.hasAttribute('data-undated'))).toHaveLength(41)
})

it('shows deadline facts alongside a separate lane for tasks without dates', () => {
  const dueAt = '2026-10-06T00:00:00.000Z'
  render(<SpaceProjectMap project={project(['a', 'b'])} tasks={[task('a'), task('b')]}
    plan={undefined} relations={[relation('b', ['a'])]} pages={[page('a', dueAt)]} t={t} onTask={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.gantt'] }))
  const timeline = screen.getByRole('region', { name: en['workbench.projectMap.gantt'] })
  expect(screen.getByRole('combobox', { name: en['workbench.projectMap.scale'] })).toHaveProperty('value', 'month')
  expect(within(timeline).getByText(en['workbench.projectMap.unscheduled'])).toBeTruthy()
  expect(within(timeline).getByRole('img', { name: /^Due / })).toBeTruthy()
  expect(within(timeline).getByText(en['workbench.projectMap.dependencyOrder'])).toBeTruthy()
})

it('counts one planned milestone and one unreadable item, and offers the task list with either locked view', () => {
  const onTasks = vi.fn()
  const view = render(<SpaceProjectMap project={project(['a', 'hidden'], { progress: { accepted: 0, planned: 1, ratio: 0 } })}
    tasks={[task('a')]} relations={[]} plan={undefined} pages={[]} t={t} onTask={vi.fn()} onTasks={onTasks} />)
  expect(screen.getByText(t('workbench.acceptedProgress.one', { accepted: 0, planned: 1 }))).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe(t('workbench.projectMap.unavailable.one', { count: 1 }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.graph'] }))
  expect(screen.getByText(en['projectGraph.failed'])).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
  view.rerender(<SpaceProjectMap lockedView="gantt" project={project(['hidden', 'removed'])} tasks={[]} relations={[]}
    plan={undefined} pages={[]} t={t} onTask={vi.fn()} onTasks={onTasks} />)
  expect(screen.getByText(en['workbench.projectMap.empty'])).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe(t('workbench.projectMap.unavailable', { count: 2 }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  expect(onTasks).toHaveBeenCalledTimes(2)
})

it('counts unreadable prerequisites and mappings once and ignores shared-phase self links and unreadable dates', () => {
  const state = plan()
  const shared = project(['a'], { phases: [
    { id: 'research', title: 'Research', state: 'in_progress', taskIds: ['a'], taskCounts: counts },
    { id: 'publish', title: 'Publish', state: 'not_started', taskIds: ['a'], taskCounts: counts },
  ] as object as ProjectOverview['phases'], milestones: [{ id: 'release', title: 'Release', acceptedAt: null,
    taskIds: ['hidden'], taskCounts: counts, state: 'not_started' }] })
  const result = projectMap({ project: shared, tasks: [task('a')], relations: [relation('a', ['hidden']), relation('other', ['a'])],
    plan: state, pages: [page('a', 'not a date')] })
  expect(result).toMatchObject({ unavailable: 1, edges: [], dates: null })
  expect(result.nodes.find(node => node.id === 'task:a')).toMatchObject({ dueAt: null, cycle: false })
})
