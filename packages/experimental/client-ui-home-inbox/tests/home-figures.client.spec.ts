import { describe, expect, it, vi } from 'vitest'
import { homeFigures } from '../src/home/figures.ts'
import { deriveHomeLiveSnapshot } from '../src/home/workspace-data.ts'
import { EMPTY_HOME_SLICES } from '../src/home/workspace-types.ts'
import type { InboxEntity } from '../src/inbox/kinds.ts'
import { home, t } from './home.support.client.ts'

const HOUR = 3_600_000
const NOW = new Date(2026, 11, 24, 15, 0).getTime()
const day = (back: number, hour = 12): number => new Date(2026, 11, 24 - back, hour, 0).getTime()
const run = (endedAt: number | undefined, minutes: number, status = 'done') => ({
  id: String(endedAt), status, startedAt: (endedAt ?? NOW) - minutes * 60_000, ...(endedAt === undefined ? {} : { result: { endedAt } }),
})
const answered = (back: number, minutes: number, decidedBy = 'mei'): InboxEntity => ({
  id: `${back}-${minutes}-${decidedBy}`, at: day(back) - minutes * 60_000, decidedAt: day(back), decidedBy,
}) as InboxEntity
const figures = (slices: Partial<Parameters<typeof homeFigures>[0]>) => homeFigures({ runs: [], tasks: [], inbox: [], ...slices }, 'mei', NOW)

describe('figures of the last seven days', () => {
  it('counts finished runs per local day and compares with the seven days before', () => {
    const { finished } = figures({ runs: [run(day(0), 10), run(day(0, 9), 10), run(day(3), 10), run(day(8), 10)] })
    expect(finished?.value).toBe(3)
    expect(finished?.change).toBe(2)
    expect(finished?.days.map(entry => entry.value)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 2])
  })

  it('leaves out the change when nothing was recorded before, and starts the picture at the first record', () => {
    const { finished } = figures({ runs: [run(day(2), 10), run(day(0), 10)] })
    expect(finished).toMatchObject({ value: 2 })
    expect(finished).not.toHaveProperty('change')
    expect(finished?.days).toHaveLength(3)
  })

  it('counts time of every ended run, but only done runs as finished work', () => {
    const { finished, worked } = figures({ runs: [run(day(1), 90, 'stopped'), run(day(1), 30), run(undefined, 500, 'running')] })
    expect(finished?.value).toBe(1)
    expect(worked?.value).toBe(2 * HOUR)
  })

  it('counts tasks only from a recorded completion', () => {
    const { tasks } = figures({ tasks: [{ status: 'done', completedAt: day(1) }, { status: 'done' }, { status: 'done', completedAt: day(1), trashed: true }] })
    expect(tasks?.value).toBe(1)
  })

  it('uses the middle answer time of the viewer and skips days without an answer', () => {
    const { answer } = figures({ inbox: [answered(0, 4), answered(2, 6), answered(2, 600), answered(1, 1, 'someone-else'), answered(9, 10)] })
    expect(answer?.value).toBe(6 * 60_000)
    expect(answer?.change).toBe(-4 * 60_000)
    expect(answer?.days.map(entry => entry.value / 60_000)).toEqual([10, 303, 4])
  })

  it('shows no figure without a record in the last fourteen days', () => {
    expect(figures({ runs: [run(day(30), 10)], tasks: [{ status: 'done', completedAt: NOW + HOUR }] })).toEqual({
      finished: undefined, worked: undefined, tasks: undefined, answer: undefined,
    })
    expect(figures({ inbox: [answered(10, 5)] }).answer).toBeUndefined()
  })
})

describe('agents on Home', () => {
  it('lists exactly the agents the shared state reports busy, and an open question as waiting', () => {
    const agents = ['atlas', 'scout', 'sage', 'relay'].map(id => ({ id, name: id }))
    const live = deriveHomeLiveSnapshot(home({
      choices: { projects: [], agents, people: [] },
      today: [{
        id: 'CAN-1', type: 'task', title: 'Draft notes', startsAt: NOW - HOUR, running: true, done: false,
        who: { id: 'atlas', name: 'Atlas', kind: 'agent' },
      }],
    }), {
      ...EMPTY_HOME_SLICES,
      runs: [{ id: 'r1', agent: 'scout', title: 'Compare vendors', status: 'running', startedAt: NOW - HOUR }],
      inbox: [{ id: 'q', kind: 'approval', status: 'open', agent: 'sage', at: NOW }, { id: 'i', kind: 'info', status: 'open', agent: 'relay', at: NOW }] as InboxEntity[],
    }, [], 'en', t, ['scout'])
    expect(live.workingAgents.map(agent => agent.id)).toEqual(['scout'])
    expect(live.freeAgents.map(agent => agent.id)).toEqual(['atlas', 'relay'])
  })

  it('counts an open turn in the own Session of an Agent as work, and links that Session', () => {
    const agents = ['atlas', 'scout', 'sage'].map(id => ({ id, name: id, role: 'Writer' }))
    const session = (id: string, running: boolean) => ({ id: `resident-${id}`, displayTitle: '', blank: false, running, updatedAt: NOW })
    const live = deriveHomeLiveSnapshot(home({ choices: { projects: [], agents, people: [] } }), {
      ...EMPTY_HOME_SLICES,
      workSessions: ['atlas', 'scout'].map(id => ({ id: `resident-${id}`, agent: id })),
      sessions: [session('atlas', false), session('scout', true)],
    }, [], 'en', t, ['scout'])
    expect(live.workingAgents).toMatchObject([{ id: 'scout', what: 'Writer', sessionId: 'resident-scout' }])
    expect(live.freeAgents.map(free => free.id)).toEqual(['atlas', 'sage'])
  })
})

describe('a busy agent that no record names', () => {
  it('shows what its running Session does, from the shared live state', () => {
    const live = deriveHomeLiveSnapshot(home({ choices: { projects: [], agents: [{ id: 'scout', name: 'Scout', role: 'Writer' }], people: [] } }),
      EMPTY_HOME_SLICES, [], 'en', t, ['scout'],
      [{ sessionId: 'live-1', agentId: 'scout', state: 'thinking', since: NOW - HOUR, text: 'Reading the ledger' }])
    expect(live.workingAgents).toMatchObject([{ id: 'scout', what: 'Reading the ledger', sessionId: 'live-1', startedAt: NOW - HOUR }])
  })
})

describe('a stored run that no live Session stands behind', () => {
  it('does not list its agent as working', () => {
    const live = deriveHomeLiveSnapshot(home({ choices: { projects: [], agents: [{ id: 'scout', name: 'Scout' }], people: [] } }), {
      ...EMPTY_HOME_SLICES,
      runs: [{ id: 'r1', agent: 'scout', title: 'Compare vendors', status: 'running', startedAt: NOW - HOUR }],
    }, [], 'en', t, [])
    expect(live.workingAgents).toEqual([])
    expect(live.freeAgents.map(agent => agent.id)).toEqual(['scout'])
  })
})

describe('today timeline', () => {
  it('keeps repeating blocks from earlier days beside a block dated today', () => {
    const today = Date.UTC(2026, 11, 24) / 86_400_000
    const block = (id: string, patch: Record<string, unknown>) => ({ id, title: id, day: today, from: 9, to: 10, kind: 'event', ...patch })
    const live = deriveHomeLiveSnapshot(home({ now: NOW }), {
      ...EMPTY_HOME_SLICES,
      blocks: [
        block('once', {}),
        block('weekly', { day: today - 14, repeat: 'weekly' }),
        block('weekdays', { day: today - 3, repeat: 'weekdays' }),
        block('other-weekday', { day: today - 1, repeat: 'weekly' }),
        block('past', { day: today - 7 }),
        block('later', { day: today + 7, repeat: 'weekly' }),
        block('canceled', { day: today - 7, repeat: 'weekly', state: 'canceled' }),
        block('planned', { day: today - 7, repeat: 'weekly' }),
        block('plan-run', { plan: 'planned' }),
      ],
    }, [], 'en', t, [])
    expect(live.dayRibbon.events.map(event => event.id).sort()).toEqual(['once', 'plan-run', 'weekdays', 'weekly'])
  })
})

describe('project card dates', () => {
  it('names the stored calendar day west of UTC', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    try {
      const due = Date.UTC(2027, 0, 8) / 86_400_000
      const project = { id: 'p1', name: 'Alpha', status: 'active', due }
      const label = (milestones: readonly Record<string, unknown>[]) => deriveHomeLiveSnapshot(
        home({}), { ...EMPTY_HOME_SLICES, projects: [project], milestones }, [], 'en', t, [],
      ).projectCards[0]?.nextLabel
      expect(label([])).toContain('Jan 8')
      expect(label([{ project: 'p1', title: 'Beta', at: due - 1 }])).toBe('Beta, Jan 7')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
