/** Planner calendar arithmetic and failure messages. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import {
  dayBlocks, failureMessage, formatClock, formatDayTitle, formatHour, formatWeekday, formatWeekTitle, hasBlock, isPlaced,
  shiftAnchor, tasksInHour, trayTasks, visibleRange,
} from '../src/planner/model.ts'
import { addDays, blockOf, canonicalInstant, HOURS, sameHour, slotRange, startOfDay, startOfWeek, weekDays } from '../src/planner/schedule.ts'
import type { PlannerTask } from '../src/planner/types.ts'

const thursday = new Date(2026, 10, 12, 15, 30, 0)
const task = (patch: Partial<PlannerTask> = {}): PlannerTask => ({
  id: 'task-1', title: 'Write', startText: null, endText: null, ...patch,
})

describe('the task tray', () => {
  const dueOn = (id: string, due: string) => ({ id, spaceId: 's', title: id, status: 'queued', due })
  it('drops a task once it has a due date or a block, and lists dated tasks only inside the range', () => {
    const range = visibleRange(thursday, 'week')
    const inside = new Date(2026, 10, 13, 12).toISOString()
    const later = new Date(2026, 10, 13, 9).toISOString()
    const outside = new Date(2026, 11, 30, 12).toISOString()
    const tasks = [task({ id: 'plain' }), task({ id: 'later' }), task({ id: 'inside' }), task({ id: 'outside' }),
      task({ id: 'placed', start: 1, end: 2 })]
    const dated = [dueOn('inside', inside), dueOn('later', later), dueOn('outside', outside), dueOn('placed', inside)]
    expect(trayTasks(tasks, dated, range).loose.map(item => item.id)).toEqual(['plain'])
    expect(trayTasks(tasks, dated, range).due.map(item => item.id)).toEqual(['later', 'inside'])
    expect(trayTasks(tasks, dated, undefined).due).toEqual([])
  })
})

describe('instants', () => {
  it('canonicalizes a UTC instant and rejects anything else', () => {
    expect(canonicalInstant('2026-11-12T17:00:00.000Z')).toBe('2026-11-12T17:00:00.000Z')
    expect(canonicalInstant('2026-11-12T17:00:00Z')).toBe('2026-11-12T17:00:00.000Z')
    expect(canonicalInstant('2026-11-12T17:00:00.1Z')).toBe('2026-11-12T17:00:00.100Z')
    expect(canonicalInstant('2026-02-31T00:00:00.000Z')).toBeUndefined()
    expect(canonicalInstant('tomorrow')).toBeUndefined()
    expect(blockOf(null, '2026-11-12T18:00:00.000Z')).toBeUndefined()
    expect(blockOf('2026-11-12T17:00:00.000Z', null)).toBeUndefined()
    expect(blockOf('tomorrow', '2026-11-12T18:00:00.000Z')).toBeUndefined()
    expect(blockOf('2026-11-12T17:00:00.000Z', 'later')).toBeUndefined()
    expect(blockOf('2026-11-12T17:00:00.000Z', '2026-11-12T17:00:00.000Z')).toBeUndefined()
    expect(blockOf('2026-11-12T17:00:00.000Z', '2026-11-12T18:00:00.000Z')).toEqual({
      start: Date.parse('2026-11-12T17:00:00.000Z'), end: Date.parse('2026-11-12T18:00:00.000Z'),
    })
  })

  it('keeps Monday as the first day and builds one-hour slots', () => {
    expect(thursday.getDay()).toBe(4)
    const monday = startOfWeek(thursday)
    expect(monday.getDay()).toBe(1)
    expect(monday.getDate()).toBe(9)
    expect(startOfWeek(new Date(2026, 10, 15)).getDate()).toBe(9)
    expect(startOfWeek(monday).getTime()).toBe(monday.getTime())
    const original = new Date(thursday)
    expect(addDays(thursday, 1).getDate()).toBe(13)
    expect(thursday.getTime()).toBe(original.getTime())
    expect(startOfDay(thursday).getHours()).toBe(0)
    expect(weekDays(thursday)).toHaveLength(7)
    expect(HOURS).toHaveLength(24)
    const slot = slotRange(startOfDay(thursday), 9)
    expect(Date.parse(slot.end) - Date.parse(slot.start)).toBe(3_600_000)
    expect(sameHour(Date.parse(slot.start), startOfDay(thursday), 9)).toBe(true)
    expect(sameHour(Date.parse(slot.start), startOfDay(thursday), 10)).toBe(false)
    expect(sameHour(Date.parse(slot.start), addDays(startOfDay(thursday), 1), 9)).toBe(false)
  })
})

describe('the page model', () => {
  it('formats titles and places tasks into the visible hour', () => {
    const day = startOfDay(thursday)
    expect(formatDayTitle(day)).toBe(day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))
    expect(formatWeekTitle(thursday)).toContain('–')
    expect(formatHour(day, 9)).toBe(formatHour(day, 9))
    expect(formatWeekday(day)).toContain(String(day.getDate()))
    const start = Date.parse(slotRange(day, 9).start)
    const end = Date.parse(slotRange(day, 9).end)
    const placed = task({ start, end, startText: 'a', endText: 'b' })
    expect(formatClock(start)).toBe(new Date(start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))
    expect(isPlaced(placed)).toBe(true)
    expect(isPlaced(task({ start }))).toBe(false)
    expect(trayTasks([placed, task({ id: 'open', end: 1 })], [], undefined)).toEqual({ loose: [task({ id: 'open', end: 1 })], due: [] })
    expect(tasksInHour([placed, task()], day, 9)).toEqual([placed])
    expect(tasksInHour([placed], day, 10)).toEqual([])
    const range = visibleRange(thursday, 'day')
    expect(hasBlock([placed], range.start, range.end)).toBe(true)
    expect(hasBlock([task()], range.start, range.end)).toBe(false)
    expect(hasBlock([placed], range.start, range.start)).toBe(false)
    expect(hasBlock([placed], addDays(range.start, 2), addDays(range.end, 2))).toBe(false)
    const week = visibleRange(thursday, 'week')
    expect(week.end.getTime()).toBe(addDays(week.start, 7).getTime())
    expect(shiftAnchor(thursday, 'day', -1).getDate()).toBe(11)
    expect(shiftAnchor(thursday, 'week', 1).getDate()).toBe(19)
  })

  it('keeps a Space refusal message and maps the other codes', () => {
    expect(failureMessage(new RemoteError('planner/unauthenticated', 'sign in', { reason: 'no peer' }))).toEqual({ key: 'error.unauthenticated' })
    expect(failureMessage(new RemoteError('planner/invalid-request', 'no', { reason: 'task' }))).toEqual({ key: 'error.invalid' })
    expect(failureMessage(new RemoteError('planner/not-stored', 'wait', { previewId: 'p' }))).toEqual({ key: 'error.confirm' })
    expect(failureMessage(new RemoteError('planner/place-failed', 'property is not a date', { message: 'property is not a date' }))).toEqual({
      key: 'error.place', message: 'property is not a date',
    })
    expect(failureMessage(new RemoteError('gateway/internal', 'boom', {}))).toEqual({ key: 'error.generic' })
  })
})

it('clips overnight tasks and shares space only between overlapping tasks', () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime()
  const blocks = dayBlocks([
    task({ id: 'overnight', start: at(11, 23), end: at(12, 9, 30) }),
    task({ id: 'overlap', start: at(12, 9), end: at(12, 10) }),
    task({ id: 'next', start: at(12, 10), end: at(12, 11) }),
  ], thursday)
  expect(blocks.map(b => [b.task.id, b.startMinute, b.endMinute, b.lane, b.laneCount])).toEqual([
    ['overnight', 0, 570, 0, 2], ['overlap', 540, 600, 1, 2], ['next', 600, 660, 0, 1],
  ])
})
