/** Day arithmetic, grouping, and recurrence of the work pages. */
import { describe, expect, it } from 'vitest'
import { dayOf, dueOn, formatDay, liveTasks, monthGrid, occursOn, shiftMonth, weekStartOf } from '../src/client/model.ts'
import { buildModel, displayBlockTitle, personFace, storeResultError } from '../src/client/projects/model.tsx'
import { block, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

const ready = <T>(items: readonly T[]) => ({ status: 'ready' as const, items })

// 20_800 is 2026-12-14, a Monday.
describe('work model', () => {
  it('lists projects in creation order, keeping records without a creation time first', () => {
    const state = stateOf({ project: { status: 'ready', items: [
      project({ id: 'late' as never, createdAt: 2 }), project({ id: 'early' as never, createdAt: 1 }), project({ id: 'old' as never }),
    ] } })
    const model = buildModel(state, TODAY, async () => ({ ok: true, value: null, id: 'a1' as never, patches: [] }), t, 'en', {
      activity: async () => ({ ok: true as const, value: { items: [], nextCursor: null } }),
      undo: async () => ({ ok: true as const, value: null, id: 'a1' as never, patches: [] }),
      openInboxItem: () => {},
      openProjects: () => {},
      openCalendar: () => {},
      openDoc: () => {},
      openAgentSettings: () => {},
      openTaskSession: () => {},
      weekStartsOnSunday: false,
    })
    expect(model.projects.map(item => item.id)).toEqual(['old', 'early', 'late'])
  })

  it('lists tasks in creation order, older records by creation day and then numbered key', () => {
    const state = stateOf({ task: ready([
      task({ id: 'CAN-9' as never, createdAt: 2 }), task({ id: 'CAN-139' as never, createdAt: 3 }), task({ id: 'CAN-10' as never, created: TODAY }),
      task({ id: 'CAN-2' as never, created: TODAY }), task({ id: 'CAN-30' as never, created: TODAY - 1 }),
    ]) })
    const model = buildModel(state, TODAY, async () => ({ ok: true, value: null, id: 'a1' as never, patches: [] }), t, 'en', {
      activity: async () => ({ ok: true as const, value: { items: [], nextCursor: null } }),
      undo: async () => ({ ok: true as const, value: null, id: 'a1' as never, patches: [] }),
      openInboxItem: () => {},
      openProjects: () => {},
      openCalendar: () => {},
      openDoc: () => {},
      openAgentSettings: () => {},
      openTaskSession: () => {},
      weekStartsOnSunday: false,
    })
    expect(model.tasks.map(item => item.id)).toEqual(['CAN-30', 'CAN-2', 'CAN-10', 'CAN-9', 'CAN-139'])
  })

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

  it('lists due tasks and milestones of a day', () => {
    const tasks = [task({ due: TODAY }), task({ id: 'x' as never, due: TODAY, status: 'done' }), task({ id: 'y' as never, due: TODAY, status: 'canceled' })]
    const items = dueOn(TODAY, tasks, [milestone({ at: TODAY }), milestone({ id: 'm2' as never, at: TODAY, trashed: true })])
    expect(items.map(item => item.milestone)).toEqual([false, true])
  })

  it('filters out trashed and archived tasks', () => {
    const kept = task({ id: 'keep' as never })
    const trashed = task({ id: 'trash' as never, trashed: true })
    const archived = task({ id: 'arch' as never, archived: true })
    expect(liveTasks([kept, trashed, archived]).map(item => item.id)).toEqual(['keep'])
  })

  it('maps raw store error codes to localized human-readable messages', () => {
    expect(storeResultError({ ok: false, status: 'invalid', reason: { key: 'act.invalid-input' } }, t)).not.toContain('act.invalid-input')
    expect(storeResultError({ ok: false, status: 'invalid', reason: { key: 'act.invalid-input', params: { detail: 'title is required' } } }, t))
      .toContain('title is required')
    expect(storeResultError({ ok: false, status: 'invalid', reason: { key: 'project.not-found' } }, t)).not.toBe('project.not-found')
    expect(storeResultError({ ok: false, status: 'invalid', reason: { key: 'project.duplicate' } }, t)).not.toBe('project.duplicate')
    expect(storeResultError({ ok: false, status: 'forbidden', reason: { key: 'x' } }, t)).not.toBe('x')
    expect(storeResultError({ ok: false, status: 'unavailable', reason: { key: 'x' }, error: { code: 'unavailable', message: 'offline' } }, t)).not.toBe('x')
  })

  it('resolves clean Session titles in buildModel and strips raw UUIDs, opaque session ids, and generic run titles', () => {
    const agentUuid = 'a266921a-db47-44a9-b873-84c52a167502'
    const state = stateOf({
      task: ready([
        task({ id: 'CAN-1' as never, title: '测试', assignee: agentUuid }),
        task({ id: 'CAN-2' as never, title: '修复超时', assignee: agentUuid }),
      ]),
      person: ready([
        { id: 'me', kind: 'human', name: 'Me', self: true },
        { id: agentUuid, kind: 'agent', name: '小助手' },
      ]),
      session: ready([
        { id: 'ses_work_1', sessionId: 'ses-prod-1', title: 'CAN-1: 真实会话标题' },
        { id: 'ses_work_2', sessionId: 'ses-prod-2', title: '新会话' },
        { id: 'ses_work_3', sessionId: 'ses-prod-3', title: 'New session' },
        { id: 'ses_work_4', sessionId: 'ses-prod-4', title: 'ses-deadbeef' },
      ]),
      run: ready([
        { id: 'r1', agent: agentUuid, title: `${agentUuid}: 测试`, task: 'CAN-1', session: 'ses-prod-1', status: 'running', startedAt: 100 },
        { id: 'r2', agent: agentUuid, title: 'ses-deadbeef', task: 'CAN-2', session: 'ses-prod-2', status: 'done', startedAt: 90 },
        { id: 'r3', agent: agentUuid, title: `${agentUuid}: 自动巡检`, status: 'done', startedAt: 80 },
      ]),
      block: ready([
        block({ id: 'b1' as never, title: `${agentUuid}: run`, day: TODAY, from: 11, to: 12, who: agentUuid, kind: 'run', state: 'running', run: 'r1', task: 'CAN-1', session: 'ses-prod-1' }),
        block({ id: 'b2' as never, title: '小助手: run', day: TODAY, from: 12, to: 13, who: agentUuid, kind: 'run', state: 'done', session: 'ses_work_1' }),
        block({ id: 'b3' as never, title: 'session-deadbeef', day: TODAY, from: 13, to: 14, who: agentUuid, kind: 'run', state: 'done', task: 'CAN-2', session: 'ses-prod-3' }),
        block({ id: 'b4' as never, title: `${agentUuid}: 巡检任务`, day: TODAY, from: 14, to: 15, who: agentUuid, kind: 'run', state: 'done', session: 'ses-prod-4' }),
      ]),
    } as never)
    const model = buildModel(state, TODAY, async () => ({ ok: true, value: null, id: 'a1' as never, patches: [] }), t, 'zh', {
      activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      undo: async () => ({ ok: true, value: null, id: 'u1' as never, patches: [] }),
    })

    // Runs resolve linked session titles and strip UUID prefixes / opaque ids.
    expect(model.runs.find(r => r.id === 'r1')?.title[0]).toBe('CAN-1: 真实会话标题')
    expect(model.runs.find(r => r.id === 'r1')?.sessionTitle).toBe('CAN-1: 真实会话标题')
    expect(model.runs.find(r => r.id === 'r2')?.title[0]).toBe('CAN-2: 修复超时')
    expect(model.runs.find(r => r.id === 'r2')?.sessionTitle).toBeUndefined()
    expect(model.runs.find(r => r.id === 'r3')?.title[0]).toBe('小助手: 自动巡检')

    // Blocks prefer linked session title (by product sessionId or work session id), fall back to task or agentName.
    expect(model.blocks.find(b => b.id === 'b1')?.title[0]).toBe('CAN-1: 真实会话标题')
    expect(model.blocks.find(b => b.id === 'b1')?.sessionTitle).toBe('CAN-1: 真实会话标题')
    expect(model.blocks.find(b => b.id === 'b2')?.title[0]).toBe('CAN-1: 真实会话标题')
    expect(model.blocks.find(b => b.id === 'b2')?.sessionTitle).toBe('CAN-1: 真实会话标题')
    expect(model.blocks.find(b => b.id === 'b3')?.title[0]).toBe('CAN-2: 修复超时')
    expect(model.blocks.find(b => b.id === 'b4')?.title[0]).toBe('小助手: 巡检任务')

    // displayBlockTitle falls back cleanly even for raw Block objects.
    expect(displayBlockTitle({ title: [`${agentUuid}: 测试`, `${agentUuid}: 测试`], kind: 'run', sessionTitle: '真实会话' })).toBe('真实会话')
    expect(displayBlockTitle({ title: [`${agentUuid}: 测试`, `${agentUuid}: 测试`], kind: 'run' })).toBe('测试')
  })
})

describe('person face', () => {
  it('shows an unknown person as a former member, and a known one with its picture', () => {
    const name = () => 'Ada'
    expect(personFace('ghost', undefined, name)).toEqual({ id: 'ghost', name: 'Former member', kind: 'human' })
    expect(personFace('p-ada', { id: 'p-ada', kind: 'agent', name: 'Ada', avatar: 'a.png' } as never, name))
      .toEqual({ id: 'p-ada', name: 'Ada', kind: 'agent', avatar: 'a.png' })
  })
})
