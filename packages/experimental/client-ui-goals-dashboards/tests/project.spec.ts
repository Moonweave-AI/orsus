/** Card projection keeps only rows the caller can already see. */
import { describe, expect, it } from 'vitest'
import { projectCards, type ProjectInput } from '../src/dashboards/project.ts'
import type { DashboardCard, DashboardDocument } from '../src/dashboards/document.ts'

const signal = (): AbortSignal => new AbortController().signal

function input(patch: Partial<ProjectInput> = {}): ProjectInput {
  return {
    tasks: [
      { id: 'run', title: 'Run', status: 'running', assigneeId: 'ada' },
      { id: 'again', title: 'Again', status: 'waiting', assigneeId: 'ada' },
      { id: 'queued', title: 'Queued', status: 'queued', assigneeId: 'outsider' },
      { id: 'open', title: 'Open', status: 'queued', assigneeId: null },
      { id: 'done', title: 'Done', status: 'done', assigneeId: 'ada' },
      { id: 'stop', title: 'Stop', status: 'cancelled', assigneeId: null },
    ],
    tasksTruncated: true,
    objectives: [
      { id: 'root', title: 'Root', progress: 0.5, root: true },
      { id: 'child', title: 'Child', progress: 1, root: false },
    ],
    objectivesStatus: 'ok',
    workforce: [{ state: 'active', count: 2 }],
    workforceStatus: 'ok',
    stories: [{
      id: 'story', title: 'Story', relevance: 1, cosine: 2, credibility: 3, novelty: 4, routedResidents: ['resident'],
    }],
    storiesTruncated: true,
    storiesStatus: 'ok',
    lanes: [{ id: 'ada', name: 'Ada' }, { id: 'idle', name: 'Idle' }],
    page: pageId => pageId === 'visible'
      ? { access: 'visible', title: 'Shown' }
      : pageId === 'untitled' ? { access: 'visible' } : pageId === 'secret' ? { access: 'denied', title: 'Secret' } : { access: 'missing' },
    memberName: id => id === 'ada' ? 'Ada' : id,
    summaryAuthorName: id => id === 'ada' ? 'Ada' : undefined,
    ...patch,
  }
}

function cards(list: readonly DashboardCard[]): DashboardDocument {
  return { cards: list }
}

describe('dashboard card projection', () => {
  it('projects every card from the rows this caller can see', () => {
    const view = projectCards(cards([
      { kind: 'metric', id: 'count', title: 'Count', source: { kind: 'tasks', status: 'running' } },
      { kind: 'metric', id: 'all', title: 'All', source: { kind: 'tasks' } },
      { kind: 'metric', id: 'found', title: 'Found', source: { kind: 'objective', objectiveId: 'child' } },
      { kind: 'metric', id: 'gone', title: 'Gone', source: { kind: 'objective', objectiveId: 'missing' } },
      { kind: 'line', id: 'line', title: 'Line', source: 'task-status' },
      { kind: 'bar', id: 'bar', title: 'Bar', source: 'objectives' },
      { kind: 'pie', id: 'pie', title: 'Pie', source: 'task-status' },
      { kind: 'task-list', id: 'tasks', title: 'Tasks' },
      { kind: 'burndown', id: 'burn', title: 'Burn' },
      { kind: 'workload', id: 'load', title: 'Load' },
      { kind: 'workforce', id: 'staff', title: 'Staff' },
      { kind: 'signal-radar', id: 'radar', title: 'Radar' },
      {
        kind: 'agent-summary', id: 'sum', title: 'Sum', body: 'Body', authorId: 'ada', generatedAt: '2026-01-02T03:04:05.006Z',
        sources: ['visible', 'untitled', 'secret', 'absent'],
      },
      { kind: 'embedded-page', id: 'show', title: 'Show', pageId: 'visible' },
      { kind: 'embedded-page', id: 'hide', title: 'Hide', pageId: 'secret' },
      { kind: 'embedded-page', id: 'blank', title: 'Blank', pageId: 'untitled' },
      { kind: 'embedded-page', id: 'none', title: 'None', pageId: 'absent' },
    ]), input(), signal())
    expect(view.find(card => card.id === 'count')).toMatchObject({ value: 1, status: 'ok' })
    expect(view.find(card => card.id === 'all')).toMatchObject({ value: 6, status: 'ok' })
    expect(view.find(card => card.id === 'found')).toMatchObject({ value: 1, status: 'ok' })
    expect(view.find(card => card.id === 'gone')).toMatchObject({ value: null, status: 'missing' })
    expect(view.find(card => card.id === 'line')).toMatchObject({
      points: [
        { label: 'queued', value: 2 }, { label: 'running', value: 1 }, { label: 'waiting', value: 1 },
        { label: 'done', value: 1 }, { label: 'cancelled', value: 1 },
      ],
      truncated: true, status: 'ok',
    })
    expect(view.find(card => card.id === 'bar')).toMatchObject({ points: [{ label: 'Root', value: 0.5 }], status: 'ok', truncated: false })
    expect(view.find(card => card.id === 'pie')).toMatchObject({ kind: 'pie', truncated: true })
    expect(view.find(card => card.id === 'tasks')).toMatchObject({
      tasks: [
        { id: 'run', assignee: 'Ada' },
        { id: 'again', assignee: 'Ada' },
        { id: 'queued', assignee: 'outsider' },
        { id: 'open', assignee: null },
        { id: 'done', assignee: 'Ada' },
        { id: 'stop', assignee: null },
      ],
    })
    expect(view.find(card => card.id === 'burn')).toMatchObject({ remaining: 4, done: 1, truncated: true })
    expect(view.find(card => card.id === 'load')).toMatchObject({
      lanes: [
        { id: 'ada', name: 'Ada', open: 2 },
        { id: 'idle', name: 'Idle', open: 0 },
        { id: 'outsider', name: 'outsider', open: 1 },
        { id: '', name: '', open: 1, unassigned: true },
      ],
    })
    expect(view.find(card => card.id === 'staff')).toMatchObject({ counts: [{ state: 'active', count: 2 }], status: 'ok' })
    expect(view.find(card => card.id === 'radar')).toMatchObject({ status: 'ok', truncated: true, stories: [{ id: 'story' }] })
    const summary = view.find(card => card.id === 'sum')
    expect(summary).toMatchObject({ kind: 'agent-summary', authorId: 'ada', authorName: 'Ada' })
    if (summary?.kind !== 'agent-summary') throw new Error('summary card missing')
    expect(summary.sources).toEqual([
      { id: 'visible', access: 'visible', title: 'Shown' },
      { id: 'untitled', access: 'visible' },
      { id: 'secret', access: 'denied' },
      { id: 'absent', access: 'missing' },
    ])
    expect(view.find(card => card.id === 'show')).toMatchObject({ access: 'visible', pageTitle: 'Shown' })
    expect(view.find(card => card.id === 'hide')).toEqual({
      id: 'hide', title: 'Hide', kind: 'embedded-page', pageId: 'secret', access: 'denied',
    })
    expect(view.find(card => card.id === 'blank')).toEqual({
      id: 'blank', title: 'Blank', kind: 'embedded-page', pageId: 'untitled', access: 'visible',
    })
    expect(view.find(card => card.id === 'none')).toMatchObject({ access: 'missing' })
  })

  it('omits objective series when the objective service is unavailable', () => {
    const view = projectCards(cards([
      { kind: 'metric', id: 'obj', title: 'Obj', source: { kind: 'objective', objectiveId: 'root' } },
      { kind: 'line', id: 'line', title: 'Line', source: 'objectives' },
      { kind: 'workforce', id: 'staff', title: 'Staff' },
      { kind: 'signal-radar', id: 'radar', title: 'Radar' },
      { kind: 'workload', id: 'load', title: 'Load' },
    ]), input({
      objectivesStatus: 'unavailable', workforce: [], workforceStatus: 'unavailable',
      stories: [], storiesTruncated: false, storiesStatus: 'unavailable', tasks: [], tasksTruncated: false, lanes: [],
    }), signal())
    expect(view.find(card => card.id === 'obj')).toMatchObject({ status: 'unavailable', value: null })
    expect(view.find(card => card.id === 'line')).toMatchObject({ status: 'unavailable', points: [], truncated: false })
    expect(view.find(card => card.id === 'staff')).toMatchObject({ status: 'unavailable', counts: [] })
    expect(view.find(card => card.id === 'radar')).toMatchObject({ status: 'unavailable', stories: [], truncated: false })
    expect(view.find(card => card.id === 'load')).toMatchObject({ lanes: [], truncated: false })
  })

  it('stops on an aborted signal and rejects an unknown card', () => {
    const aborted = new AbortController()
    aborted.abort()
    expect(() => projectCards(cards([{ kind: 'task-list', id: 't', title: 'T' }]), input(), aborted.signal)).toThrow()
    const active = new AbortController()
    expect(() => projectCards(cards([
      { kind: 'embedded-page', id: 'a', title: 'A', pageId: 'visible' },
      { kind: 'embedded-page', id: 'b', title: 'B', pageId: 'visible' },
    ]), input({ page: () => { active.abort(); return { access: 'missing' } } }), active.signal)).toThrow()
    expect(() => projectCards(cards([{ kind: 'nope' } as never]), input(), signal())).toThrow()
  })
})
