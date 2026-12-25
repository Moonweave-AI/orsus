/** Project diagrams preserve dependency order and display only recorded scheduling facts. */
import { expect, it } from 'vitest'
import type { PageRecord, ProjectOverview, StructuredPlanState, TaskRelations, TeamTask } from '@moonweaveai/orsus-space/types'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { projectDatePosition, projectLayeredMap, projectMap } from '../src/client/project-map.ts'

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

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

it('omits implied transitive edges and folds finished columns, >7-card columns, and >60-node graphs', () => {
  const transitive = projectMap({
    project: project(['a', 'b', 'c']),
    tasks: ['a', 'b', 'c'].map(id => task(id)),
    relations: [relation('b', ['a']), relation('c', ['a', 'b'])],
    plan: undefined,
    pages: [],
  })
  expect(transitive.edges.map(edge => [edge.source, edge.target])).toEqual([
    ['task:a', 'task:b'],
    ['task:b', 'task:c'],
  ])

  const ids = ['d1', 'd2', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']
  const foldedMap = projectMap({
    project: project(ids),
    tasks: ids.map(id => task(id, id.startsWith('d') ? { status: 'done', acceptedAt: instant } : { status: 'queued' })),
    relations: [],
    plan: undefined,
    pages: [],
  })
  const folded = projectLayeredMap(foldedMap, translate)
  expect(folded.cards).toHaveLength(7)
  expect(folded.cards.some(card => card.kind === 'fold-more' && card.title === '3 more')).toBe(true)

  const expandedMore = projectLayeredMap(foldedMap, translate, new Set(['more:0']))
  expect(expandedMore.cards.some(card => card.kind === 'fold-done' && card.title === '2 finished')).toBe(true)

  const largeIds = Array.from({ length: 62 }, (_, i) => `t${String(i)}`)
  const largeMap = projectMap({
    project: project(largeIds, {
      phases: [
        { id: 'p1', title: 'Alpha', taskIds: largeIds.slice(0, 31), taskCounts: counts, state: 'in_progress' },
        { id: 'p2', title: 'Beta', taskIds: largeIds.slice(31), taskCounts: counts, state: 'not_started' },
      ],
    }),
    tasks: largeIds.map(id => task(id)),
    relations: [relation('t31', ['t0'])],
    plan: undefined,
    pages: [],
  })
  const grouped = projectLayeredMap(largeMap, translate)
  expect(grouped.grouped).toBe(true)
  expect(grouped.cards.map(card => card.title)).toEqual(['Alpha (31)', 'Beta (31)'])
  expect(grouped.edges.map(edge => [edge.source, edge.target])).toEqual([['group:p1', 'group:p2']])
})
