/** Workload model: settings, capacity, member filter, ordering, and number text. */
import { describe, expect, it } from 'vitest'
import {
  buildWorkload, formatQuantity, percent, workloadSettings,
  type WorkloadAgent, type WorkloadPerson, type WorkloadSettings, type WorkloadSourceView,
} from '../src/workload/model.ts'

function view(config: WorkloadSourceView['config']): WorkloadSourceView {
  return {
    id: 'v1', spaceId: 's', databasePageId: 'db', name: 'Load', kind: 'workload', config,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  }
}

const fixed: WorkloadSettings = { capacity: { kind: 'fixed', hoursPerWeek: 40 }, window: 'week', members: { kind: 'all' } }

describe('workloadSettings', () => {
  it('reads valid capacity, window, and member filters', () => {
    expect(workloadSettings(view({ capacity: { kind: 'fixed', hoursPerWeek: 32 }, window: 'month', members: { kind: 'humans' } })))
      .toEqual({ capacity: { kind: 'fixed', hoursPerWeek: 32 }, window: 'month', members: { kind: 'humans' } })
    expect(workloadSettings(view({ capacity: { kind: 'property', property: 'cap' }, window: 'week', members: { kind: 'agents' } })))
      .toEqual({ capacity: { kind: 'property' }, window: 'week', members: { kind: 'agents' } })
    expect(workloadSettings(view({ capacity: { kind: 'property' }, window: 'week', members: { kind: 'selected', memberIds: ['a', 3, 'b'] } })))
      .toEqual({ capacity: { kind: 'property' }, window: 'week', members: { kind: 'selected', memberIds: ['a', 'b'] } })
    expect(workloadSettings(view({ capacity: { kind: 'property' }, window: 'week', members: { kind: 'all' } }))?.members).toEqual({ kind: 'all' })
  })

  it('rejects a missing or malformed configuration', () => {
    const ok = { capacity: { kind: 'property' }, window: 'week', members: { kind: 'all' } }
    expect(workloadSettings(view(null))).toBeNull()
    expect(workloadSettings(view({ ...ok, capacity: null }))).toBeNull()
    expect(workloadSettings(view({ ...ok, capacity: ['x'] }))).toBeNull()
    expect(workloadSettings(view({ ...ok, capacity: { kind: 'fixed', hoursPerWeek: 0 } }))).toBeNull()
    expect(workloadSettings(view({ ...ok, capacity: { kind: 'fixed', hoursPerWeek: 'x' } }))).toBeNull()
    expect(workloadSettings(view({ ...ok, capacity: { kind: 'other' } }))).toBeNull()
    expect(workloadSettings(view({ capacity: ok.capacity, window: ok.window }))).toBeNull()
    expect(workloadSettings(view({ ...ok, members: { kind: 'selected' } }))).toBeNull()
    expect(workloadSettings(view({ ...ok, members: { kind: 'team' } }))).toBeNull()
    expect(workloadSettings(view({ ...ok, window: 'year' }))).toBeNull()
  })
})

describe('buildWorkload', () => {
  const people: WorkloadPerson[] = [
    { id: 'p1', name: 'Bo', plannedHours: 20 },
    { id: 'p2', name: 'Al', plannedHours: 50 },
    { id: 'p3', name: 'Al', plannedHours: 20 },
    { id: 'p0', name: 'Al', plannedHours: 20 },
  ]
  const agents: WorkloadAgent[] = [
    { id: 'a1', name: 'Scout', budgetUsed: 5, budgetLimit: 10, running: 1, maxConcurrency: 4, unit: ' USD' },
    { id: 'a2', name: 'Clerk', budgetUsed: 1, budgetLimit: null, running: 3, maxConcurrency: 2 },
    { id: 'a3', name: 'Idle', budgetUsed: 0, budgetLimit: 0, running: 0, maxConcurrency: null },
    { id: 'a4', name: 'Spend', budgetUsed: 12, budgetLimit: 10, running: 0, maxConcurrency: 4 },
    { id: 'a5', name: 'Free', budgetUsed: 1, budgetLimit: null, running: 1, maxConcurrency: null },
    { id: 'a6', name: 'Budgeted', budgetUsed: 6, budgetLimit: 10, running: 1, maxConcurrency: null },
    { id: 'a7', name: 'Zero', budgetUsed: 2, budgetLimit: 0, running: 0, maxConcurrency: 4 },
    { id: 'a8', name: 'ZeroC', budgetUsed: 0, budgetLimit: 5, running: 1, maxConcurrency: 0 },
  ]

  it('marks the settings invalid', () => {
    expect(buildWorkload({ settings: null, people, agents, windowWeeks: undefined }))
      .toMatchObject({ problem: 'invalid', people: [], agents: [], showPeople: false, showAgents: false })
  })

  it('orders people by use, then name and id, and scales capacity by the window', () => {
    const week = buildWorkload({ settings: fixed, people, agents: [], windowWeeks: undefined })
    expect(week.people.map(row => row.id)).toEqual(['p2', 'p0', 'p3', 'p1'])
    expect(week.people[0]?.hours).toEqual({ used: 50, limit: 40, ratio: 1.25, over: true })
    const reversed = buildWorkload({ settings: fixed, people: [...people].reverse(), agents: [], windowWeeks: undefined })
    expect(reversed.people.map(row => row.id)).toEqual(['p2', 'p0', 'p3', 'p1'])
    const month = buildWorkload({ settings: { ...fixed, window: 'month' }, people, agents: [], windowWeeks: undefined })
    expect(month.window).toBe('month')
    expect(month.people[0]?.hours.limit).toBe(160)
    const custom = buildWorkload({ settings: { ...fixed, window: 'month' }, people, agents: [], windowWeeks: 5 })
    expect(custom.people[0]?.hours.limit).toBe(200)
    for (const bad of [0, -1, Number.NaN, Infinity]) {
      expect(buildWorkload({ settings: { ...fixed, window: 'month' }, people, agents: [], windowWeeks: bad }).people[0]?.hours.limit).toBe(160)
    }
  })

  it('reads per-person capacity for a property source and ranks people without one last', () => {
    const property: WorkloadSettings = { capacity: { kind: 'property' }, window: 'week', members: { kind: 'all' } }
    const built = buildWorkload({
      settings: property,
      people: [
        { id: 'n', name: 'None', plannedHours: 9 },
        { id: 'z', name: 'Zero', plannedHours: 9, capacityHours: 0 },
        { id: 'o', name: 'Off', plannedHours: 0, capacityHours: 0 },
        { id: 'm', name: 'Maybe', plannedHours: 9, capacityHours: null },
        { id: 'c', name: 'Cap', plannedHours: 10, capacityHours: 20 },
        { id: 'd', name: 'Cap2', plannedHours: 5, capacityHours: 20 },
      ],
      agents: [],
      windowWeeks: undefined,
    })
    expect(built.people.map(row => row.id)).toEqual(['z', 'c', 'd', 'o', 'm', 'n'])
    expect(built.people[4]?.hours).toEqual({ used: 9, limit: null, ratio: null, over: false })
    expect(built.people[0]?.hours).toEqual({ used: 9, limit: 0, ratio: Infinity, over: true })
    expect(built.people[3]?.hours).toEqual({ used: 0, limit: 0, ratio: 0, over: false })
  })

  it('ranks agents by their highest ratio and flags either limit', () => {
    const built = buildWorkload({ settings: fixed, people: [], agents, windowWeeks: undefined })
    expect(built.agents.map(row => row.id)).toEqual(['a7', 'a8', 'a2', 'a4', 'a6', 'a1', 'a3', 'a5'])
    const clerk = built.agents.find(row => row.id === 'a2')
    const spend = built.agents.find(row => row.id === 'a4')
    const scout = built.agents.find(row => row.id === 'a1')
    expect(clerk?.over).toBe(true)
    expect(clerk?.budget.ratio).toBeNull()
    expect(spend?.over).toBe(true)
    expect(scout?.over).toBe(false)
    expect(scout?.unit).toBe(' USD')
    expect(clerk?.unit).toBe('')
    expect(built.agents.find(row => row.id === 'a7')).toMatchObject({ over: true, budget: { used: 2, limit: 0, ratio: Infinity, over: true } })
    expect(built.agents.find(row => row.id === 'a8')?.concurrency).toEqual({ used: 1, limit: 0, ratio: Infinity, over: true })
    expect(built.agents.find(row => row.id === 'a3')).toMatchObject({ over: false, budget: { used: 0, limit: 0, ratio: 0, over: false } })
  })

  it('filters by member kind and selected ids', () => {
    const humans = buildWorkload({ settings: { ...fixed, members: { kind: 'humans' } }, people, agents, windowWeeks: undefined })
    expect([humans.showPeople, humans.showAgents, humans.agents.length, humans.people.length]).toEqual([true, false, 0, 4])
    const only = buildWorkload({ settings: { ...fixed, members: { kind: 'agents' } }, people, agents, windowWeeks: undefined })
    expect([only.showPeople, only.showAgents, only.people.length, only.agents.length]).toEqual([false, true, 0, 8])
    const picked = buildWorkload({ settings: { ...fixed, members: { kind: 'selected', memberIds: ['p1', 'a1'] } }, people, agents, windowWeeks: undefined })
    expect(picked.people.map(row => row.id)).toEqual(['p1'])
    expect(picked.agents.map(row => row.id)).toEqual(['a1'])
  })
})

describe('number text', () => {
  it('rounds percentages and trims quantities to two decimals', () => {
    expect(percent(0.456)).toBe(46)
    expect(formatQuantity(3)).toBe('3')
    expect(formatQuantity(2.345)).toBe('2.35')
    expect(formatQuantity(0.1 + 0.2)).toBe('0.3')
  })
})
