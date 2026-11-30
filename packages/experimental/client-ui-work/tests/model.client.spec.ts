/** Day arithmetic, grouping, and recurrence of the work pages. */
import { describe, expect, it } from 'vitest'
import { dayOf, dueOn, formatDay, groupTasks, liveTasks, monthGrid, occursOn, progressOf, shiftMonth, weekStartOf } from '../src/client/model.ts'
import { block, milestone, task, TODAY } from './support.client.ts'

// 20_800 is 2026-12-14, a Monday.
describe('work model', () => {
  it('maps timestamps to UTC days and formats them', () => {
    expect(dayOf(TODAY * 86_400_000 + 5)).toBe(TODAY)
    expect(formatDay(TODAY, 'en', { day: 'numeric', month: 'short' })).toBe('Dec 14')
  })

  it('finds the week start for Monday and Sunday weeks', () => {
    expect(weekStartOf(TODAY + 3)).toBe(TODAY)
    expect(weekStartOf(TODAY + 6)).toBe(TODAY)
    expect(weekStartOf(TODAY + 3, true)).toBe(TODAY - 1)
    expect(weekStartOf(TODAY - 1, true)).toBe(TODAY - 1)
  })

  it('builds a 42-day month grid starting on the first week', () => {
    const grid = monthGrid(TODAY)
    expect(grid).toHaveLength(42)
    expect(formatDay(grid[0] ?? 0, 'en', { day: 'numeric', month: 'short' })).toBe('Nov 30')
    expect(monthGrid(TODAY, true)[0]).toBe((grid[0] ?? 0) - 1)
  })

  it('shifts months and clamps the day', () => {
    expect(formatDay(shiftMonth(TODAY, 1), 'en', { day: 'numeric', month: 'short' })).toBe('Jan 14')
    const jan31 = dayOf(Date.UTC(2027, 0, 31))
    expect(formatDay(shiftMonth(jan31, 1), 'en', { day: 'numeric', month: 'short' })).toBe('Feb 28')
    expect(formatDay(shiftMonth(TODAY, -1), 'en', { day: 'numeric', month: 'short' })).toBe('Nov 14')
  })

  it('decides when a block occurs', () => {
    const single = block()
    expect(occursOn(single, TODAY)).toBe(true)
    expect(occursOn(single, TODAY + 1)).toBe(false)
    expect(occursOn({ ...single, state: 'canceled' }, TODAY)).toBe(false)
    const weekly = block({ repeat: 'weekly' })
    expect(occursOn(weekly, TODAY + 7)).toBe(true)
    expect(occursOn(weekly, TODAY + 8)).toBe(false)
    expect(occursOn(weekly, TODAY - 7)).toBe(false)
    const weekdays = block({ repeat: 'weekdays' })
    expect(occursOn(weekdays, TODAY + 4)).toBe(true)
    expect(occursOn(weekdays, TODAY + 5)).toBe(false)
    expect(occursOn(weekdays, TODAY + 6)).toBe(false)
  })

  it('groups live tasks by status and priority', () => {
    const tasks = [
      task({ id: 'a' as never, status: 'todo', prio: 1, due: 5 }), task({ id: 'b' as never, status: 'todo', prio: 3, due: 9 }),
      task({ id: 'c' as never, status: 'todo', prio: 1, due: null }), task({ id: 'g' as never, status: 'todo', prio: 1, due: null }),
      task({ id: 'h' as never, status: 'todo', prio: 1, due: 2 }), task({ id: 'd' as never, status: 'progress' }),
      task({ id: 'e' as never, trashed: true }), task({ id: 'f' as never, archived: true }),
    ]
    const groups = groupTasks(liveTasks(tasks))
    expect(groups.map(group => group.status)).toEqual(['progress', 'todo'])
    expect(groups[1]?.tasks.map(item => item.id)).toEqual(['b', 'h', 'a', 'c', 'g'])
  })

  it('lists due tasks and milestones of a day', () => {
    const tasks = [task({ due: TODAY }), task({ id: 'x' as never, due: TODAY, status: 'done' }), task({ id: 'y' as never, due: TODAY, status: 'canceled' })]
    const items = dueOn(TODAY, tasks, [milestone({ at: TODAY }), milestone({ id: 'm2' as never, at: TODAY, trashed: true })])
    expect(items.map(item => item.milestone)).toEqual([false, true])
  })

  it('counts progress without canceled tasks', () => {
    const tasks = [task({ status: 'done' }), task({ status: 'todo' }), task({ status: 'canceled' }), task({ project: 'other' })]
    expect(progressOf(tasks, 'launch')).toEqual({ done: 1, total: 2 })
  })
})
