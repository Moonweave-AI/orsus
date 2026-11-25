import { expect, it } from 'vitest'
import { activityTotals, activityWeeks, axisLabels, axisTicks, axisTop, callSeries, combined, lifetimeStats, messageSeries, percents, plotX, plotY, pointParts, rankedChats, slots, slotWidth, stacked, type UsageReport } from '../src/client/usage-view.ts'

// Usage buckets use local calendar days, so their events share this local noon.
const reportTime = new Date(2026, 9, 22, 12).getTime()

const report: UsageReport = {
  points: [{
    time: reportTime, sessionId: 'chat', parentId: '', title: 'Chat', model: 'cantilune',
    output: 2, plugin: 0, skill: 0, reasoning: 1, cacheRead: 4, cacheMiss: 1,
  }],
  calls: [{ time: reportTime, name: 'read', kind: 'plugin' }],
  messages: [{ time: reportTime, model: 'cantilune', cache: 'hit', role: 'assistant' }],
}

it('splits one call by model, cache, and purpose', () => {
  const point = report.points[0]!
  expect(pointParts(point, 'model')).toEqual([{ key: 'cantilune', value: 8 }])
  expect(pointParts(point, 'cache').map(part => part.key)).toEqual(['hit', 'miss'])
  expect(pointParts(point, 'purpose').map(part => part.key)).toEqual(['output', 'plugin', 'skill', 'thinking'])
  expect(pointParts({ ...point, model: '' }, 'model')[0]?.key).toBe('unknown')
  expect(percents([])).toEqual([])
  expect(percents(pointParts(point, 'cache'))).toEqual([{ key: 'hit', percent: 80 }, { key: 'miss', percent: 20 }])
})

it('sums a day and ranks the chat', () => {
  const day = slots(reportTime, 1, 'day')
  expect(day.length).toBeGreaterThan(0)
  const column = stacked(report, day[0]!, day[0]! + 86_400_000, 'model')
  expect(column).toEqual([{ key: 'cantilune', value: 8 }])
  expect(combined([column, []])).toEqual(column)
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
  expect(axisLabels([], 'day')).toEqual([])
  expect(axisLabels([one], 'hour')).toHaveLength(1)
  expect(axisLabels(Array.from({ length: 7 }, (_, index) => one + index * 86_400_000), 'day')).toHaveLength(7)
  expect(axisLabels(Array.from({ length: 9 }, (_, index) => one + index * 86_400_000), 'day')).toHaveLength(3)
  expect(axisLabels(Array.from({ length: 7 }, (_, index) => one + index * 3_600_000), 'minute')[0]?.text).toMatch(/\d/)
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
  expect(rankedChats({ ...report, points: [...report.points, { ...report.points[0]!, model: 'other', output: 20 }] })[0]?.models.map(part => part.key)).toEqual(['other', 'cantilune'])
  expect(slots(reportTime, 7, 'hour').length).toBeGreaterThan(24)
  expect(slots(reportTime, 7, 'minute').length).toBeGreaterThan(60)
  const width = slotWidth('day')
  expect(callSeries([...report.calls, report.calls[0]!], day, width)[0]?.values.some(value => value > 1)).toBe(true)
  expect(callSeries(report.calls, day, width)[0]?.name).toBe('read')
  expect(callSeries([{ time: 0, name: 'old', kind: 'plugin' }], day, width)).toEqual([])
  expect(messageSeries(report.messages, day, width, 'model')[0]?.name).toBe('cantilune')
  expect(messageSeries([{ time: report.messages[0]!.time, model: '', cache: 'miss', role: 'user' }], day, width, 'model')).toEqual([])
  expect(messageSeries([{ time: report.messages[0]!.time, model: '', cache: 'miss', role: 'assistant' }], day, width, 'model')[0]?.name).toBe('user')
  expect(messageSeries(report.messages, day, width, 'cache')[0]?.name).toBe('hit')
  expect(messageSeries([report.messages[0]!, report.messages[0]!], day, width, 'cache')[0]?.values.some(value => value > 1)).toBe(true)
  expect(messageSeries([{ time: 0, model: 'old', cache: 'miss', role: 'assistant' }], day, width, 'model')).toEqual([])
  expect(messageSeries([
    report.messages[0]!,
    { time: report.messages[0]!.time, model: 'other', cache: 'miss', role: 'assistant' },
  ], day, width, 'model').map(row => row.name)).toEqual(['cantilune', 'other'])
  expect(slotWidth('hour')).toBe(3_600_000)
  expect(slotWidth('minute')).toBe(60_000)
})

it('groups calendar week totals and includes recorded usage without model detail', () => {
  const monday = new Date(2026, 9, 19).getTime()
  const sunday = new Date(2026, 9, 18).getTime()
  const days = [{ time: monday, tokens: 13 }, { time: sunday, tokens: 21 }]
  expect(activityWeeks(days, reportTime).slice(-2)).toEqual([
    { time: new Date(2026, 9, 12).getTime(), tokens: 21 },
    { time: monday, tokens: 13 },
  ])
  expect(activityTotals({ ...report, days })).toEqual({ models: [{ key: 'cantilune', value: 8 }], unattributed: 26 })
  expect(activityTotals(report).unattributed).toBe(0)
})
