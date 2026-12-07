/** Workbench presentation facts: task tones, saved views, project progress, participants, and dates. */
import { expect, it } from 'vitest'
import type { ProjectOverview, TeamTask } from '@moonweaveai/cantilune-space/types'
import { TASK_VIEWS, healthTone, inTaskView, nextMilestone, participantAvatars, projectRatio, relativeTime, ringTone, taskTimeline,
  taskTone } from '../src/client/team-view.ts'

const task = (patch: Partial<TeamTask> = {}): TeamTask => ({ id: 'task', title: 'Task', assigneeId: null, human: false, humanSubmission: null,
  humanActions: [], group: 'notStarted', status: 'queued', stage: null, activeRunCount: 0, runIds: [], sessionIds: [],
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', startedAt: null, acceptedAt: null, attentionAt: null, ...patch })
const project = (patch: Partial<ProjectOverview> = {}): ProjectOverview => ({
  projectId: 'p', title: 'P', health: 'on_track', milestones: [], participants: [], progress: { accepted: 0, planned: 0, ratio: null },
  taskCounts: { total: 0, needsAttention: 0, inProgress: 0, notStarted: 0, completed: 0, cancelled: 0 }, ...patch } as ProjectOverview)

it('derives the tone of a task row from attention, active runs, and acceptance', () => {
  expect(taskTone(task({ group: 'needsAttention' }))).toBe('warning')
  expect(taskTone(task({ activeRunCount: 1 }))).toBe('ongoing')
  expect(taskTone(task({ status: 'done' }))).toBe('done')
  expect(taskTone(task())).toBe('idle')
})

it('filters tasks by every built-in view', () => {
  expect(TASK_VIEWS).toEqual(['all', 'attention', 'running', 'done'])
  const rows = [task({ group: 'needsAttention' }), task({ activeRunCount: 2 }), task({ group: 'recentComplete' }), task({ group: 'history' }), task()]
  expect(TASK_VIEWS.map(view => rows.filter(row => inTaskView(row, view)).length)).toEqual([5, 1, 1, 2])
})

it('maps project health, progress, and ring tones', () => {
  expect(['on_track', 'unknown', 'at_risk', 'needs_attention'].map(value => healthTone(value as ProjectOverview['health'])))
    .toEqual(['done', 'idle', 'warning', 'warning'])
  expect(projectRatio(project({ progress: { accepted: 1, planned: 4, ratio: 0.25 } }))).toBe(0.25)
  expect(projectRatio(project({ progress: { accepted: 5, planned: 4, ratio: 1.5 } }))).toBe(1)
  expect(projectRatio(project({ progress: { accepted: 0, planned: 0, ratio: -1 } }))).toBe(0)
  expect(projectRatio(project())).toBeNull()
  expect(projectRatio(project({ taskCounts: { total: 4, completed: 1 } as ProjectOverview['taskCounts'] }))).toBe(0.25)
  expect(ringTone(project(), null)).toBe('idle')
  expect(ringTone(project(), 1)).toBe('done')
  expect(ringTone(project({ health: 'at_risk' }), 0.5)).toBe('warning')
  expect(ringTone(project(), 0.5)).toBe('ongoing')
})

const counts: ProjectOverview['taskCounts'] = { total: 0, needsAttention: 0, inProgress: 0, notStarted: 0, completed: 0, cancelled: 0 }
const milestone = (title: string, acceptedAt: string | null): ProjectOverview['milestones'][number] => ({ id: title, title, acceptedAt,
  taskIds: [], taskCounts: counts, state: acceptedAt === null ? 'not_started' : 'accepted' })
const participant = (principalId: string): ProjectOverview['participants'][number] => ({ principalId, kind: 'human', roles: ['member'],
  taskIds: [], projectRole: null })

it('names the first unaccepted milestone', () => {
  const done = milestone('Draft', '2026-11-02T00:00:00.000Z')
  expect(nextMilestone(project({ milestones: [done, milestone('Review', null)] }))).toBe('Review')
  expect(nextMilestone(project({ milestones: [done] }))).toBeNull()
  expect(nextMilestone(project())).toBeNull()
})

it('resolves participants to active members and cached avatar images', () => {
  const members = [{ id: 'img', name: 'Ada', kind: 'human' as const, avatar: { kind: 'image' as const, blobId: 'blob' } },
    { id: 'plain', name: 'Bo', kind: 'ai' as const, avatar: { kind: 'monogram' as const } }]
  const value = project({ participants: ['img', 'plain', 'missing'].map(participant) })
  expect(participantAvatars(value, members, { blob: 'data:ada' }).map(item => [item.name, item.src])).toEqual([['Ada', 'data:ada'], ['Bo', undefined]])
  expect(participantAvatars(value, members, {})[0]?.src).toBeUndefined()
})

it('formats dates relative to the supplied instant', () => {
  const now = Date.parse('2026-11-15T12:00:00.000Z')
  const at = (seconds: number) => new Date(now - seconds * 1000).toISOString()
  expect(relativeTime(at(10), now)).toBe(new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' }).format(0, 'minute'))
  expect(relativeTime(at(3 * 3600), now)).toBe(new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' }).format(-3, 'hour'))
  expect(relativeTime(at(2 * 86_400), now)).toContain('2')
  expect(relativeTime(at(90 * 86_400), now)).toContain('3')
  expect(relativeTime(at(800 * 86_400), now)).toContain('2')
  expect(relativeTime(at(120), now)).toContain('2')
})

it('orders task dates newest first and shows an update only when it is the latest fact', () => {
  expect(taskTimeline(task()).map(event => event.key)).toEqual(['created'])
  const full = task({ startedAt: '2026-11-02T00:00:00.000Z', acceptedAt: '2026-11-04T00:00:00.000Z',
    humanSubmission: { note: 'done', submittedAt: '2026-11-03T00:00:00.000Z' } as TeamTask['humanSubmission'], updatedAt: '2026-11-05T00:00:00.000Z' })
  expect(taskTimeline(full).map(event => event.key)).toEqual(['updated', 'accepted', 'submitted', 'started', 'created'])
  expect(taskTimeline({ ...full, updatedAt: '2026-11-04T00:00:00.000Z' }).map(event => event.key)).toEqual(['accepted', 'submitted', 'started', 'created'])
})
