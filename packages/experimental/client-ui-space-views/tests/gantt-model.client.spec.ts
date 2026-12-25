/** Pure Gantt schedule: dates, blockers, critical path, and the day scale. */
import { describe, expect, it } from 'vitest'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/orsus-client-ui-space/client'
import {
  appendId, buildGantt, configString, criticalIds, dependencyConflicts, dropTransitiveLinks, durationOf, formatDay, ganttSettings,
  indexValues, listed, localToday, parseDay, pushLink, storedNumber, textId, textOrder, writeDates,
  type GanttLink, type GanttProperty, type GanttSourceView,
} from '../src/gantt/model.ts'
import {
  barFrame, dayTicks, dragDays, ganttWindow, keyDelta, linkCurve, linkPaths, nextDayWidth, rowCenter, todayScroll,
  GANTT_DEFAULT_VIEWPORT, GANTT_HEADER_HEIGHT, GANTT_LABEL_WIDTH, GANTT_ROW_HEIGHT,
} from '../src/gantt/window.ts'

function view(config: GanttSourceView['config']): GanttSourceView {
  return {
    id: 'v', spaceId: 's', databasePageId: 'db', name: 'Plan', kind: 'gantt', config,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  }
}

function row(id: string, title = id, patch: Partial<SpaceViewRow> = {}): SpaceViewRow {
  return {
    id, spaceId: 's', parentId: 'db', title, status: null, assigneeAgentId: null, createdBy: null,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z', lifecycle: 'active', ...patch,
  } as SpaceViewRow
}

const dates: GanttProperty[] = [
  { id: 'start', name: 'Start', type: 'date' },
  { id: 'due', name: 'Due', type: 'date' },
  { id: 'deps', name: 'Deps', type: 'relation' },
]

function values(entries: readonly [string, string, string][]): SpaceViewOwnerProps['values'] {
  return entries.map(([pageId, propertyId, text], index) => ({ id: String(index), pageId, propertyId, text }))
}

describe('gantt settings and dates', () => {
  it('reads saved references and ignores missing or empty fields', () => {
    expect(ganttSettings(view(null))).toEqual({ start: null, due: null, dependencies: null })
    expect(configString({ start: 'a', count: 1, blank: '' }, 'start')).toBe('a')
    expect(configString({ start: 'a' }, 'missing')).toBeNull()
    expect(configString({ count: 1 }, 'count')).toBeNull()
    expect(configString({ blank: '' }, 'blank')).toBeNull()
    expect(ganttSettings(view({ start: 'start', due: '', dependencies: 1 }))).toEqual({ start: 'start', due: null, dependencies: null })
  })

  it('parses calendar days and formats them back', () => {
    expect(parseDay('')).toBeNull()
    expect(parseDay('tomorrow')).toBeNull()
    expect(parseDay('2026-02-31')).toBeNull()
    expect(parseDay('2026-13-01')).toBeNull()
    const day = parseDay('2026-11-12')
    expect(day).toBe(parseDay('2026-11-12T15:00:00.000Z'))
    expect(day).toBe(parseDay('2026-11-12 15:00'))
    expect(formatDay(day ?? 0)).toBe('2026-11-12')
    expect(formatDay((day ?? 0) + 20)).toBe('2026-12-02')
    expect(localToday(new Date(2026, 10, 12))).toBe(day)
    expect(textOrder('a', 'b')).toBe(-1)
    expect(textOrder('b', 'a')).toBe(1)
    expect(textOrder('a', 'a')).toBe(0)
    expect(textId(null)).toBe('')
    expect(textId('start')).toBe('start')
  })
})

describe('critical path', () => {
  it('marks zero-slack bars and ignores unknown, repeated, and self links', () => {
    const bars = [
      { id: 'a', start: 0, due: 2 },
      { id: 'b', start: 0, due: 0 },
      { id: 'c', start: 0, due: 0 },
    ]
    const links: GanttLink[] = [
      { fromId: 'missing', toId: 'a' },
      { fromId: 'a', toId: 'missing' },
      { fromId: 'a', toId: 'a' },
      { fromId: 'a', toId: 'c' },
      { fromId: 'a', toId: 'c' },
      { fromId: 'b', toId: 'c' },
    ]
    const critical = criticalIds(bars, links)
    expect(critical.cycle).toBe(false)
    expect([...critical.ids].sort()).toEqual(['a', 'c'])
    expect(durationOf(0, 2)).toBe(3)
    expect(durationOf(5, 1)).toBe(1)
    expect(listed(undefined)).toEqual([])
    expect(listed(['a'])).toEqual(['a'])
    expect(storedNumber(undefined, 4)).toBe(4)
    expect(storedNumber(2, 4)).toBe(2)
    const bucket = ['a']
    expect(appendId(undefined, 'a')).toBe(false)
    expect(appendId(bucket, 'a')).toBe(false)
    expect(appendId(bucket, 'b')).toBe(true)
  })

  it('drops a cycle and keeps a chain critical', () => {
    const bars = [
      { id: 'a', start: 0, due: 0 },
      { id: 'b', start: 0, due: 0 },
      { id: 'c', start: 0, due: 0 },
    ]
    const cycled = criticalIds(bars, [{ fromId: 'a', toId: 'b' }, { fromId: 'b', toId: 'a' }, { fromId: 'a', toId: 'c' }])
    expect(cycled.cycle).toBe(true)
    expect(cycled.ids.size).toBeGreaterThan(0)
    const chain = criticalIds(bars, [{ fromId: 'a', toId: 'b' }, { fromId: 'b', toId: 'c' }])
    expect([...chain.ids].sort()).toEqual(['a', 'b', 'c'])
    const equal = criticalIds([{ id: 'a', start: 0, due: 0 }, { id: 'b', start: 0, due: 0 }], [])
    expect([...equal.ids].sort()).toEqual(['a', 'b'])
    expect(criticalIds([], []).ids.size).toBe(0)
  })

  it('walks a 2,000-bar chain', () => {
    const bars = Array.from({ length: 2000 }, (_, index) => ({ id: `t${index}`, start: 0, due: 0 }))
    const links = Array.from({ length: 1999 }, (_, index) => ({ fromId: `t${index}`, toId: `t${index + 1}` }))
    expect(criticalIds(bars, links).ids.size).toBe(2000)
  })

  it('walks a 60,000-bar chain with a closing cycle without overflowing the call stack', () => {
    const bars = Array.from({ length: 60_000 }, (_, index) => ({ id: `t${index}`, start: 0, due: 0 }))
    const links = Array.from({ length: 59_999 }, (_, index) => ({ fromId: `t${index}`, toId: `t${index + 1}` }))
    links.push({ fromId: 't59999', toId: 't0' })
    const walked = criticalIds(bars, links)
    expect(walked.cycle).toBe(true)
    expect(walked.ids.size).toBe(60_000)
  })
})

describe('dependency conflicts and writes', () => {
  const bars = [
    { id: 'a', start: 0, due: 2 },
    { id: 'b', start: 4, due: 5 },
  ]
  const links: GanttLink[] = [{ fromId: 'a', toId: 'b' }]

  it('reports a start that overlaps the blocker and a due that overlaps the follower', () => {
    expect(dependencyConflicts(bars, links, 'b', 2, 3)).toEqual([{ pageId: 'b', otherId: 'a' }])
    expect(dependencyConflicts(bars, links, 'b', 3, 4)).toEqual([])
    expect(dependencyConflicts(bars, links, 'a', 0, 4)).toEqual([{ pageId: 'a', otherId: 'b' }])
    expect(dependencyConflicts(bars, links, 'a', 0, 3)).toEqual([])
    expect(dependencyConflicts(bars, [{ fromId: 'missing', toId: 'b' }, { fromId: 'a', toId: 'missing' }], 'b', 0, 1)).toEqual([])
    expect(dependencyConflicts(bars, links, 'z', 0, 1)).toEqual([])
  })

  it('writes both dates, restores a rejected due, and reports a start that could not be restored', async () => {
    const calls: string[] = []
    const save = async (_pageId: string, propertyId: string): Promise<boolean> => {
      calls.push(propertyId)
      return propertyId !== 'stop'
    }
    await expect(writeDates(save, 'p', 'start', 'due', 'a', 'b', 'c', 'd')).resolves.toBe('saved')
    expect(calls).toEqual(['start', 'due'])
    calls.length = 0
    await expect(writeDates(save, 'p', 'stop', 'due', 'a', 'b', 'c', 'd')).resolves.toBe('unchanged')
    expect(calls).toEqual(['stop'])
    calls.length = 0
    const restored: string[] = []
    await expect(writeDates(async (_pageId, propertyId, text, expected) => {
      restored.push(`${propertyId}:${text}:${expected ?? ''}`)
      return propertyId === 'start'
    }, 'p', 'start', 'due', 'a', 'b', 'c', 'd')).resolves.toBe('unchanged')
    expect(restored).toEqual(['start:c:a', 'due:d:b', 'start:a:c'])
    await expect(writeDates(save, 'p', 'start', 'start', 'a', 'b', 'c', 'd')).resolves.toBe('saved')
    expect(calls).toEqual(['start'])
    await expect(writeDates(async () => { throw new Error('no') }, 'p', 'start', 'due', 'a', 'b', 'c', 'd')).rejects.toThrow('no')
    const afterThrow: string[] = []
    await expect(writeDates(async (_pageId, propertyId) => {
      afterThrow.push(propertyId)
      if (propertyId === 'due') throw new Error('due')
      return true
    }, 'p', 'start', 'due', 'a', 'b', 'c', 'd')).rejects.toThrow('due')
    expect(afterThrow).toEqual(['start', 'due', 'start'])
    const partial: string[] = []
    await expect(writeDates(async (_pageId, propertyId, text) => {
      partial.push(`${propertyId}:${text}`)
      return false
    }, 'p', 'start', 'due', 'a', 'b', 'c', 'd')).resolves.toBe('unchanged')
    expect(partial).toEqual(['start:c'])
    const unrestored: string[] = []
    await expect(writeDates(async (_pageId, propertyId) => {
      unrestored.push(propertyId)
      return unrestored.length === 1
    }, 'p', 'start', 'due', 'a', 'b', 'c', 'd')).resolves.toBe('partial')
    expect(unrestored).toEqual(['start', 'due', 'start'])
    await expect(writeDates(async (_pageId, propertyId) => {
      if (propertyId === 'due') throw new Error('due')
      if (propertyId === 'start' && unrestored.length > 3) throw new Error('restore')
      unrestored.push(propertyId)
      return true
    }, 'p', 'start', 'due', 'a', 'b', 'c', 'd')).resolves.toBe('partial')
  })
})

describe('buildGantt', () => {
  const today = parseDay('2026-11-10') ?? 0

  it('places bars, blockers, and the scale around today', () => {
    const model = buildGantt({
      today,
      settings: { start: 'start', due: 'due', dependencies: 'deps' },
      properties: dates,
      blockedBy: [{ pageId: 'a', blockerIds: ['b'] }],
      rows: [
        row('b', 'Beta'),
        row('a', 'Alpha'),
        row('a', 'Duplicate'),
        row('c', 'Later'),
        row('d', 'Same'),
        row('e', 'Same'),
        row('p', 'Twin'),
        row('q', 'Twin'),
        row('f', 'No dates'),
        row('g', 'Reversed'),
        row('h', 'Only start'),
        row('i', 'Blank'),
        row('j', 'Blank'),
      ],
      values: values([
        ['b', 'start', '2026-11-01'], ['b', 'due', '2026-11-02'], ['b', 'deps', ''],
        ['a', 'start', '2026-11-01'], ['a', 'due', '2026-11-03'], ['a', 'deps', 'b, b, , missing, a'],
        ['c', 'start', '2026-11-12'], ['c', 'due', '2026-11-12'],
        ['d', 'start', '2026-11-04'], ['d', 'due', '2026-11-04'],
        ['e', 'start', '2026-11-04'], ['e', 'due', '2026-11-05'],
        ['p', 'start', '2026-11-07'], ['p', 'due', '2026-11-07'],
        ['q', 'start', '2026-11-07'], ['q', 'due', '2026-11-07'],
        ['g', 'start', '2026-11-08'], ['g', 'due', '2026-11-01'],
        ['h', 'start', '2026-11-01'],
      ]),
    })
    expect(model.problem).toBeNull()
    expect(model.missingDependencies).toBe(false)
    expect(model.links).toEqual([{ fromId: 'b', toId: 'a' }])
    expect(model.rows.map(item => item.id)).toEqual(['b', 'a', 'd', 'e', 'p', 'q', 'c', 'i', 'j', 'f', 'h', 'g'])
    expect(model.rows.find(item => item.id === 'a')).toMatchObject({ dated: true, critical: true })
    expect(model.rows.find(item => item.id === 'c')).toMatchObject({ dated: true, critical: false })
    expect(model.rows.find(item => item.id === 'f')).toMatchObject({ dated: false })
    expect(model.rangeStart).toBe(parseDay('2026-11-01'))
    expect(model.rangeEnd).toBe(parseDay('2026-11-12'))
    const early = buildGantt({
      today: parseDay('2026-11-01') ?? 0,
      settings: { start: 'start', due: 'due', dependencies: 'project-graph' },
      properties: dates,
      blockedBy: [{ pageId: 'a', blockerIds: ['b', 'a'] }],
      rows: [row('a', 'Alpha'), row('b', 'Beta')],
      values: values([
        ['a', 'start', '2026-11-03'], ['a', 'due', '2026-11-04'],
        ['b', 'start', '2026-11-05'], ['b', 'due', '2026-11-06'],
      ]),
    })
    expect(early.links).toEqual([{ fromId: 'b', toId: 'a' }])
    expect(early.rangeStart).toBe(parseDay('2026-11-01'))
    expect(early.rangeEnd).toBe(parseDay('2026-11-06'))
    const late = buildGantt({
      today: parseDay('2026-11-20') ?? 0,
      settings: { start: 'start', due: 'due', dependencies: 'gone' },
      properties: dates,
      blockedBy: [],
      rows: [row('a')],
      values: values([['a', 'start', '2026-11-03'], ['a', 'due', '2026-11-04']]),
    })
    expect(late.missingDependencies).toBe(true)
    expect(late.links).toEqual([])
    expect(late.rangeEnd).toBe(parseDay('2026-11-20'))
  })

  it('uses created and edited times and refuses a view without its date properties', () => {
    const timed = buildGantt({
      today,
      settings: { start: 'made', due: 'edited', dependencies: 'project-graph' },
      properties: [{ id: 'made', name: 'Made', type: 'created-time' }, { id: 'edited', name: 'Edited', type: 'last-edited' }],
      blockedBy: [],
      rows: [row('a', 'Alpha')],
      values: [],
    })
    expect(timed.rows[0]).toMatchObject({ dated: true, startText: '2026-11-01T00:00:00.000Z' })
    expect(buildGantt({
      today, settings: { start: null, due: 'due', dependencies: 'project-graph' }, properties: dates, blockedBy: [], rows: [], values: [],
    }).problem).toBe('invalid')
    expect(buildGantt({
      today, settings: { start: 'start', due: null, dependencies: 'project-graph' }, properties: dates, blockedBy: [], rows: [], values: [],
    }).problem).toBe('invalid')
    expect(buildGantt({
      today, settings: { start: 'start', due: 'due', dependencies: null }, properties: dates, blockedBy: [], rows: [], values: [],
    }).problem).toBe('invalid')
    expect(buildGantt({
      today, settings: { start: 'missing', due: 'due', dependencies: 'project-graph' }, properties: dates, blockedBy: [], rows: [], values: [],
    }).problem).toBe('missing-dates')
    expect(buildGantt({
      today, settings: { start: 'start', due: 'missing', dependencies: 'project-graph' }, properties: dates, blockedBy: [], rows: [], values: [],
    }).problem).toBe('missing-dates')
    const empty = buildGantt({
      today, settings: { start: 'start', due: 'due', dependencies: 'project-graph' }, properties: dates, blockedBy: [], rows: [], values: [],
    })
    expect(empty.rows).toEqual([])
    expect(empty.rangeStart).toBe(today)
    expect(empty.rangeEnd).toBe(today)
    expect(indexValues(values([['a', 'start', 'one'], ['a', 'start', 'two']])).get('a\u0000start')).toBe('two')
    const links: GanttLink[] = []
    const seen = new Set<string>()
    const dated = new Set(['a'])
    pushLink(links, seen, dated, 'a', 'a')
    pushLink(links, seen, dated, 'b', 'a')
    pushLink(links, seen, dated, 'a', 'b')
    pushLink(links, seen, new Set(['a', 'b']), 'a', 'b')
    pushLink(links, seen, new Set(['a', 'b']), 'a', 'b')
    expect(links).toEqual([{ fromId: 'a', toId: 'b' }])
  })

  it('schedules 2,000 linked bars', () => {
    const rows = Array.from({ length: 2000 }, (_, index) => row(`t${index}`, `Task ${index}`))
    const triple = (pageId: string, propertyId: string, text: string): [string, string, string] => [pageId, propertyId, text]
    const stored = rows.flatMap((item, index) => [
      triple(item.id, 'start', '2026-11-01'),
      triple(item.id, 'due', '2026-11-02'),
      triple(item.id, 'deps', index === 0 ? '' : `t${index - 1}`),
    ])
    const model = buildGantt({
      today, settings: { start: 'start', due: 'due', dependencies: 'deps' }, properties: dates,
      blockedBy: [], rows, values: values(stored),
    })
    expect(model.rows).toHaveLength(2000)
    expect(model.links).toHaveLength(1999)
    expect(model.rows.filter(item => item.critical)).toHaveLength(2000)
  })

  it('drops implied transitive links while keeping multi-step dependency chains and cycle edges safe', () => {
    const reduced = dropTransitiveLinks(['a', 'b', 'c', 'd'], [
      { fromId: 'a', toId: 'b' },
      { fromId: 'b', toId: 'c' },
      { fromId: 'a', toId: 'c' },
      { fromId: 'a', toId: 'd' },
    ])
    expect(reduced).toEqual([
      { fromId: 'a', toId: 'b' },
      { fromId: 'b', toId: 'c' },
      { fromId: 'a', toId: 'd' },
    ])
    expect(linkCurve(120, 40, 60, 96)).toContain('L 60')
  })
})

describe('gantt window', () => {
  it('steps the day width and drag distance', () => {
    expect(nextDayWidth(12, -1)).toBe(12)
    expect(nextDayWidth(12, 1)).toBe(20)
    expect(nextDayWidth(20, 1)).toBe(28)
    expect(nextDayWidth(28, 1)).toBe(40)
    expect(nextDayWidth(40, 1)).toBe(40)
    expect(nextDayWidth(40, -1)).toBe(28)
    expect(nextDayWidth(99, 1)).toBe(40)
    expect(dragDays(14, 28)).toBe(1)
    expect(dragDays(-14, 28)).toBe(-0)
    expect(dragDays(-20, 28)).toBe(-1)
    expect(dragDays(10, 0)).toBe(0)
    expect(dragDays(10, -2)).toBe(0)
    expect(keyDelta('ArrowLeft')).toBe(-1)
    expect(keyDelta('ArrowRight')).toBe(1)
    expect(keyDelta('Enter')).toBe(0)
  })

  it('windows rows, ticks, bars, and dependency curves', () => {
    expect(ganttWindow(0, 0, 100)).toEqual({ start: 0, end: 0 })
    expect(ganttWindow(3, 0, 0).end).toBeLessThan(3 + 20)
    expect(ganttWindow(3, 0, 0).start).toBe(0)
    const scrolled = ganttWindow(2000, GANTT_HEADER_HEIGHT + GANTT_ROW_HEIGHT * 100, 200)
    expect(scrolled.start).toBeGreaterThan(0)
    expect(scrolled.end).toBeLessThan(2000)
    expect(ganttWindow(1, 0, GANTT_DEFAULT_VIEWPORT).end).toBe(1)
    expect(dayTicks(5, 1, 28)).toEqual([])
    expect(dayTicks(0, 0, 28)).toEqual([0])
    expect(dayTicks(0, 5, 28)).toEqual([0, 3, 5])
    expect(dayTicks(0, 3, 0)).toEqual([0, 3])
    expect(barFrame(2, 4, 0, 10)).toEqual({ x: 20, width: 30 })
    expect(barFrame(4, 2, 0, 10)).toEqual({ x: 40, width: 10 })
    expect(rowCenter(1)).toBe(GANTT_HEADER_HEIGHT + GANTT_ROW_HEIGHT + GANTT_ROW_HEIGHT / 2)
    expect(linkCurve(0, 0, 10, 10)).toContain('C')
    expect(linkCurve(0, 0, 100, 0)).toContain('50')
    const spans = [
      { index: 0, id: 'a', start: 0, due: 1, critical: true },
      { index: 1, id: 'b', start: 2, due: 3, critical: true },
      { index: 8, id: 'c', start: 4, due: 4, critical: false },
    ]
    const visible = linkPaths(spans, [
      { fromId: 'a', toId: 'b' },
      { fromId: 'a', toId: 'missing' },
      { fromId: 'missing', toId: 'b' },
      { fromId: 'b', toId: 'c' },
    ], { start: 0, end: 2 }, 0, 28)
    expect(visible.map(path => `${path.fromId}-${path.toId}`)).toEqual(['a-b', 'b-c'])
    expect(visible[0]?.critical).toBe(true)
    expect(visible[1]?.critical).toBe(false)
    expect(visible[1]?.d).toContain(` ${GANTT_HEADER_HEIGHT + 2 * GANTT_ROW_HEIGHT}`)
    const crossing = linkPaths(spans, [{ fromId: 'a', toId: 'c' }], { start: 4, end: 6 }, 0, 28)
    expect(crossing.map(path => `${path.fromId}-${path.toId}`)).toEqual(['a-c'])
    expect(crossing[0]?.d).toContain(` ${GANTT_HEADER_HEIGHT + 4 * GANTT_ROW_HEIGHT}`)
    expect(crossing[0]?.d).toContain(` ${GANTT_HEADER_HEIGHT + 6 * GANTT_ROW_HEIGHT}`)
    const outside = linkPaths(spans, [{ fromId: 'a', toId: 'b' }], { start: 4, end: 6 }, 0, 28)
    expect(outside).toEqual([])
    const fromBelow = linkPaths(spans, [{ fromId: 'c', toId: 'b' }], { start: 0, end: 2 }, 0, 28)
    expect(fromBelow[0]?.d.startsWith(`M ${GANTT_LABEL_WIDTH + 5 * 28} ${GANTT_HEADER_HEIGHT + 2 * GANTT_ROW_HEIGHT}`)).toBe(true)
    const quiet = linkPaths(spans, [{ fromId: 'b', toId: 'c' }], { start: 0, end: 9 }, 0, 28)
    expect(quiet[0]?.critical).toBe(false)
    const node = { clientWidth: 0, scrollLeft: 0 } as HTMLElement
    todayScroll(null, 10, 0, 28)
    todayScroll(node, 0, 0, 28)
    expect(node.scrollLeft).toBe(GANTT_LABEL_WIDTH)
    const wide = { clientWidth: 1000, scrollLeft: 0 } as HTMLElement
    todayScroll(wide, 0, 0, 28)
    expect(wide.scrollLeft).toBe(0)
  })
})
