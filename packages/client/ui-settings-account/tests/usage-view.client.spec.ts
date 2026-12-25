import { expect, it } from 'vitest'
import { activityTotals, activityWeeks, axisTicks, axisTop, lifetimeStats, plotX, plotY, rankedChats, usageHours, usageWindow, type UsageReport } from '../src/client/usage-view.ts'

// Usage buckets use local calendar days, so their events share this local noon.
const reportTime = new Date(2026, 9, 22, 12).getTime()

const report: UsageReport = {
  points: [{
    time: reportTime, sessionId: 'chat', parentId: '', title: 'Chat', model: 'orsus',
    output: 2, plugin: 0, skill: 0, reasoning: 1, cacheRead: 4, cacheMiss: 1,
  }],
  calls: [{ time: reportTime, name: 'read', kind: 'plugin' }],
  messages: [{ time: reportTime, model: 'orsus', cache: 'hit', role: 'assistant' }],
}

it('collects a range of whole local days with models, purposes, and tools', () => {
  const point = report.points[0]!
  const range = usageWindow({
    ...report,
    points: [point, { ...point, time: reportTime - 7 * 86_400_000 }, { ...point, model: '', cacheRead: 0, plugin: 3, time: reportTime - 86_400_000 }],
    calls: [...report.calls, { time: reportTime, name: 'read', kind: 'plugin' }, { time: reportTime, name: 'notes', kind: 'skill' }],
    messages: [...report.messages, { time: reportTime, model: '', cache: 'miss', role: 'user' }],
  }, reportTime, 7, 0)
  expect(range).toMatchObject({ tokens: 15, answers: 1, calls: 3, input: 6, cached: 4 })
  expect(range.days).toHaveLength(7)
  expect(range.days.map(day => day.tokens)).toEqual([0, 0, 0, 0, 0, 7, 8])
  expect(range.models).toEqual([{ key: 'orsus', value: 8 }, { key: 'unknown', value: 7 }])
  expect(range.purposes.map(part => [part.key, part.value])).toEqual([['cached', 4], ['input', 2], ['thinking', 2], ['written', 7]])
  expect(range.tools).toEqual([{ key: 'read', value: 2 }, { key: 'notes', value: 1 }])
  expect(usageWindow({ ...report, points: [{ ...point, time: reportTime - 7 * 86_400_000 }] }, reportTime, 7, 1).tokens).toBe(8)
})

it('adds up tokens per weekday from Monday and per hour', () => {
  const hours = usageHours(report)
  expect(hours).toHaveLength(7)
  // 22 October 2026 is a Thursday.
  expect(hours[3]?.[12]).toBe(8)
  expect(hours.flat().reduce((total, value) => total + value, 0)).toBe(8)
})

it('ranks chats and measures days of use', () => {
  expect(rankedChats(report)[0]).toMatchObject({ id: 'chat', tokens: 8, children: [] })
  const point = report.points[0]!
  const nested = rankedChats({ ...report, points: [
    point,
    { ...point, sessionId: 'child', parentId: 'chat', title: 'Child', output: 1 },
    { ...point, sessionId: 'self', parentId: 'self', title: 'Self', output: 3 },
    { ...point, sessionId: 'orphan', parentId: 'missing', title: 'Orphan', output: 1 },
  ] })
  expect(nested.find(chat => chat.id === 'chat')?.children.map(child => child.id)).toEqual(['child'])
  expect(nested.map(chat => chat.id)).toContain('self')
  expect(nested.map(chat => chat.id)).toContain('orphan')
  expect(axisTop(1)).toBe(1)
  expect(axisTop(10)).toBe(10)
  expect(axisTop(20)).toBe(20)
  expect(axisTop(40)).toBe(50)
  expect(axisTop(80)).toBe(100)
  expect(axisTicks(8)).toEqual([10, 5, 0])
  expect(plotX(0, 1)).toBeGreaterThan(0)
  expect(plotX(1, 2)).toBeGreaterThan(plotX(0, 2))
  expect(plotY(0, 10)).toBeGreaterThan(plotY(10, 10))
  const one = new Date(2026, 9, 22).getTime()
  const start = one
  const stats = lifetimeStats([
    { time: start - 2 * 86_400_000, tokens: 2 },
    { time: start - 86_400_000, tokens: 5 },
    { time: start, tokens: 1 },
    { time: start - 10 * 86_400_000, tokens: 0 },
  ], 3_600_000, start)
  expect(stats).toMatchObject({ total: 8, peak: 5, longest: 3, current: 3, longestTaskMs: 3_600_000 })
  expect(lifetimeStats([{ time: start - 5 * 86_400_000, tokens: 1 }], 0, start).current).toBe(0)
  expect(rankedChats({ ...report, points: [...report.points, { ...report.points[0]!, sessionId: 'other', title: 'Other', output: 1 }] }).map(chat => chat.id)).toEqual(['chat', 'other'])
  expect(rankedChats({ ...report, points: [...report.points, { ...report.points[0]!, model: 'other', output: 20 }] })[0]?.models.map(part => part.key)).toEqual(['other', 'orsus'])
})

it('groups calendar week totals and includes recorded usage without model detail', () => {
  const monday = new Date(2026, 9, 19).getTime()
  const sunday = new Date(2026, 9, 18).getTime()
  const days = [{ time: monday, tokens: 13 }, { time: sunday, tokens: 21 }]
  expect(activityWeeks(days, reportTime).slice(-2)).toEqual([
    { time: new Date(2026, 9, 12).getTime(), tokens: 21 },
    { time: monday, tokens: 13 },
  ])
  expect(activityTotals({ ...report, days })).toEqual({ models: [{ key: 'orsus', value: 8 }], unattributed: 26 })
  expect(activityTotals(report).unattributed).toBe(0)
})
