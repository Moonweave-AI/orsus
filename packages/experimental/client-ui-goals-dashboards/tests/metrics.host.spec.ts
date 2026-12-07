/** Work metrics: one count source of pending decisions, due tasks, running agents, and goal progress. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { ObjectiveNode } from '@moonweaveai/cantilune-experimental-objectives'
import { Config, goalMetrics, WorkMetricsService } from '../src/goals/metrics.ts'
import { hostNode } from './support.host.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

const NOW = Date.parse('2026-11-09T12:00:00.000Z')
const HOUR = 3_600_000
const member = { spaceId: 'space', principalId: 'ada' } as never

type Page = {
  id: string
  title: string
  kind: string
  lifecycle: string
  status: string | null
  dueAt: string | null
  assigneeAgentId: string | null
}
const task = (id: string, dueAt: string | null, patch: Partial<Page> = {}): Page => ({
  id, title: `Task ${id}`, kind: 'task', lifecycle: 'active', status: 'todo', dueAt, assigneeAgentId: null, ...patch,
})

function node(
  patch: {
    state?: string
    confidence?: string
    progress?: number
    keyState?: string
    children?: ObjectiveNode[]
  },
): ObjectiveNode {
  const base = hostNode()
  return {
    ...base, progress: patch.progress ?? 0.5, children: patch.children ?? [],
    objective: { ...base.objective, state: (patch.state ?? 'active') as never, ...(patch.confidence === undefined ? {} : { confidence: patch.confidence as never }) },
    keyResults: [{ ...base.keyResults[0]!, state: (patch.keyState ?? 'ok') as never }],
  }
}

function fixture(options: {
  pages?: Page[]
  taskMeta?: object[]
  principals?: object[]
  runs?: object[]
  items?: object[][]
  tree?: ObjectiveNode[]
  running?: string[]
  hidden?: string[]
  brokenPage?: boolean
  config?: { dueWindowHours?: number }
} = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const snapshot = vi.fn(() => ({
    pages: options.pages ?? [], taskMeta: options.taskMeta ?? [], principals: options.principals ?? [], runs: options.runs ?? [],
  }))
  ctx.provide('spaceRegistry', {
    snapshot,
    assertPageAction: (pageId: string) => {
      if (options.hidden?.includes(pageId) === true) throw Object.assign(new Error('denied'), { name: 'SpaceStateError' })
      if (pageId === 'broken') throw new Error('registry failure')
    },
  } as never)
  const pages = options.items ?? [[]]
  const total = pages.reduce((sum, page) => sum + page.length, 0)
  const list = vi.fn((_principal: string, _section: unknown, page: { offset: number }) => {
    const index = Math.floor(page.offset / 100)
    return { items: pages[index] ?? [], total }
  })
  ctx.provide('humanInbox', { list } as never)
  const resident = (id: string, state = 'active', spaceId = 'space', pageId = `persona-${id}`) =>
    ({ id, state, charter: { personaPage: { spaceId, pageId } } })
  ctx.provide('residents', {
    list: () => [
      resident('scout'), resident('idle'), resident('retired', 'archived'), resident('visitor', 'active', 'other'),
      resident('hidden', 'active', 'space', 'secret'),
      ...(options.brokenPage === true ? [resident('broken', 'active', 'space', 'broken')] : []),
    ],
    threads: (id: string) => id === 'idle' ? [{ sessionId: 'quiet' }] : [{ sessionId: `session-${id}` }, { sessionId: 'second' }],
  } as never)
  ctx.provide('agents', { get: (id: string) => ({ status: options.running?.includes(id) === true ? 'running' : 'idle' }) } as never)
  const tree = vi.fn((_spaceId?: string) => options.tree ?? [])
  ctx.provide('objectives', { tree } as never)
  const service = new WorkMetricsService(ctx, { spaceId: 'space', ...Config({ workMetrics: options.config ?? {} }) })
  return { ctx, service, snapshot, list, tree }
}

describe('goalMetrics', () => {
  it('counts states over the whole tree and averages the active and achieved progress', () => {
    const tree = [
      node({ progress: 0.5, confidence: 'at-risk', children: [node({ progress: 0.25, confidence: 'off-track', keyState: 'source-missing' })] }),
      node({ progress: 1, state: 'achieved' }),
      node({ progress: 0.9, state: 'draft' }),
      node({ progress: 0.9, state: 'dropped' }),
      node({ progress: 0.75, confidence: 'on-track' }),
    ]
    expect(goalMetrics(tree)).toEqual({ active: 3, achieved: 1, atRisk: 2, unmeasured: 1, progress: 0.625 })
  })

  it('reports no progress when nothing is active or achieved', () => {
    expect(goalMetrics([])).toEqual({ active: 0, achieved: 0, atRisk: 0, unmeasured: 0, progress: null })
    expect(goalMetrics([node({ state: 'draft' })]).progress).toBeNull()
  })
})

describe('WorkMetricsService', () => {
  it('counts overdue and upcoming open tasks; a date-only deadline passes at the end of its UTC day', () => {
    const { service } = fixture({ pages: [
      task('past', '2026-11-09T10:00:00.000Z'),
      task('today', '2026-11-09T00:00:00.000Z'),
      task('yesterday', '2026-11-08T00:00:00.000Z'),
      task('soon', '2026-11-10T08:00:00.000Z'),
      task('later', '2026-11-12T08:00:00.000Z'),
      task('edge', '2026-11-11T00:00:00.000Z'),
      task('undated', null),
      task('finished', '2026-11-08T10:00:00.000Z', { status: 'done' }),
      task('stopped', '2026-11-08T10:00:00.000Z', { status: 'cancelled' }),
      task('no-status', '2026-11-08T10:00:00.000Z', { status: null }),
      task('trashed', '2026-11-08T10:00:00.000Z', { lifecycle: 'trashed' }),
      task('verify', '2026-11-08T10:00:00.000Z'),
      { ...task('note', '2026-11-08T10:00:00.000Z'), kind: 'content' },
    ], taskMeta: [{ pageId: 'verify', verificationFor: 'past' }, { pageId: 'finished' }] })
    expect(service.read(member, { now: NOW }).due).toEqual({ overdue: 2, upcoming: 2 })
  })

  it('counts a done task that still needs acceptance, and honors the configured window', () => {
    const { service } = fixture({ config: { dueWindowHours: 72 }, pages: [
      task('rejected', '2026-11-12T10:00:00.000Z', { status: 'done' }),
      task('recheck', '2026-11-08T10:00:00.000Z', { status: 'done' }),
      task('nometa', '2026-11-08T10:00:00.000Z', { status: 'done' }),
      task('accepted', '2026-11-08T10:00:00.000Z', { status: 'done' }),
      task('far', '2026-11-30T10:00:00.000Z'),
    ], taskMeta: [
      { pageId: 'rejected', currentAcceptance: { reason: 'rejected' } },
      { pageId: 'recheck', recheckRequired: true },
      { pageId: 'accepted' },
    ] })
    expect(service.read(member, { now: NOW }).due).toEqual({ overdue: 2, upcoming: 1 })
  })

  it('lists due tasks with the member share and a custom horizon', () => {
    const { service } = fixture({
      pages: [
        task('mine', '2026-11-09T10:00:00.000Z'),
        task('agent', '2026-11-09T10:00:00.000Z', { assigneeAgentId: 'scout' }),
        task('running', '2026-11-09T10:00:00.000Z'),
        task('theirs', '2026-11-09T10:00:00.000Z'),
        task('bot-owned', '2026-11-09T10:00:00.000Z'),
        task('week', '2026-11-14T10:00:00.000Z'),
      ],
      taskMeta: [
        { pageId: 'mine', ownerPrincipalId: 'ada' }, { pageId: 'agent', ownerPrincipalId: 'ada' },
        { pageId: 'running', ownerPrincipalId: 'ada' }, { pageId: 'theirs', ownerPrincipalId: 'bob' },
        { pageId: 'bot-owned', ownerPrincipalId: 'bot' },
      ],
      principals: [{ id: 'ada', kind: 'account' }, { id: 'bob', kind: 'account' }, { id: 'bot', kind: 'service' }],
      runs: [{ taskPageId: 'running' }],
    })
    const tasks = service.dueTasks(member, { now: NOW, horizonHours: 7 * 24 })
    expect(tasks.map(row => [row.id, row.mine])).toEqual([
      ['mine', true], ['agent', false], ['running', false], ['theirs', false], ['bot-owned', false], ['week', false],
    ])
    expect(service.dueTasks(member, { now: NOW, horizonHours: 1 }).map(row => row.id)).not.toContain('week')
    expect(tasks[0]).toEqual({ id: 'mine', title: 'Task mine', due: '2026-11-09T10:00:00.000Z', mine: true })
  })

  it('uses the clock when no time is given', () => {
    vi.useFakeTimers({ now: NOW })
    try {
      const { service } = fixture({ pages: [task('past', '2026-11-09T10:00:00.000Z')] })
      expect(service.read(member).due.overdue).toBe(1)
      expect(service.dueTasks(member)).toHaveLength(1)
      expect(service.read(member).generatedAt).toBe(NOW)
    } finally { vi.useRealTimers() }
  })

  it('counts open awaiting items across inbox pages and skips deferred ones', () => {
    const item = (kind: string, patch: object = {}) => ({ kind, state: 'open', ...patch })
    const first = Array.from({ length: 100 }, () => item('approval'))
    const second = [
      item('draft'), item('requisition'), item('proposal'), item('brief'), item('notice'),
      item('approval', { deferredFor: ['ada'] }), item('approval', { deferredFor: ['bob'] }),
      item('approval', { snoozedFor: [{ principal: 'ada', until: NOW + HOUR }] }),
      item('approval', { snoozedFor: [{ principal: 'ada', until: NOW - HOUR }] }),
    ]
    const { service, list } = fixture({ items: [first, second] })
    expect(service.read(member, { now: NOW }).pendingDecisions).toBe(100 + 3 + 1 + 1)
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenCalledWith('ada', undefined, { offset: 100, limit: 100, states: ['open'] })
  })

  it('stops reading the inbox when a page comes back empty', () => {
    const { service, list } = fixture({ items: [[], [{ kind: 'approval', state: 'open' }]] })
    // The first page is empty while the total claims more, which only a changing inbox can produce.
    list.mockImplementation(() => ({ items: [], total: 5 }))
    expect(service.read(member, { now: NOW }).pendingDecisions).toBe(0)
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('counts residents of the member Space with a running thread that the member can read', () => {
    const { service } = fixture({ running: ['session-scout', 'session-hidden', 'session-visitor', 'session-retired'], hidden: ['secret'] })
    expect(service.read(member, { now: NOW }).runningAgents).toBe(1)
  })

  it('rethrows a page access failure that is not a denial', () => {
    const { service } = fixture({ brokenPage: true })
    expect(() => service.read(member, { now: NOW })).toThrow('registry failure')
  })

  it('reads goals only for the Space they are bound to and scopes objectives.tree to member.spaceId', () => {
    const { service, tree } = fixture({ tree: [node({ progress: 0.4 })] })
    expect(service.read(member, { now: NOW }).goals).toEqual({ active: 1, achieved: 0, atRisk: 0, unmeasured: 0, progress: 0.4 })
    expect(tree).toHaveBeenCalledWith('space')
    expect(service.read({ spaceId: 'other', principalId: 'ada' } as never, { now: NOW }).goals).toBeNull()
  })

  it('stops a scan when the caller cancels', () => {
    const { service } = fixture({
      pages: [task('past', '2026-11-09T10:00:00.000Z')], items: [[{ kind: 'approval', state: 'open' }]], tree: [node({})],
    })
    const stopped = AbortSignal.abort()
    expect(() => service.read(member, { now: NOW, signal: stopped })).toThrow()
    expect(() => service.dueTasks(member, { signal: stopped })).toThrow()
  })

  it('stops the inbox and resident scans on cancel after the tasks were read', () => {
    const { service } = fixture({ items: [[{ kind: 'approval', state: 'open' }]] })
    const controller = new AbortController()
    const original = service.dueTasks.bind(service)
    vi.spyOn(service, 'dueTasks').mockImplementation((...args) => { const rows = original(...args); controller.abort(); return rows })
    expect(() => service.read(member, { now: NOW, signal: controller.signal })).toThrow()
  })

  it('uses the default due window of one day', () => {
    expect(Config({}).workMetrics.dueWindowHours).toBe(24)
  })
})
