/** W02 shared work object model tests: dependency cycles, diamond unblock, DST day keys, and cross-view undo. */
import { afterEach, describe, expect, it } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { assertNoTaskDependencyCycle, DAY_MS, dayOf } from '../src/index.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

describe('W02 dependency cycles, DST day keys, and cross-view undo', () => {
  it('rejects self-dependencies and multi-hop blockedBy cycles while allowing valid diamond DAGs', async () => {
    const host = await setup()
    hosts.push(host)
    const actor = host.human(host.owner)
    const act = (name: string, input: unknown) => host.domain.act(name, input, actor)
    const get = (kind: string, id: string) => host.domain.get(kind, EntityId(id), actor)

    const proj = ok(await act('createProject', { id: 'p-dag', name: 'DAG Project' }))
    expect(proj.value).toBe('p-dag')

    // Self-dependency on createTask rejected cleanly.
    const selfRes = await act('createTask', { id: 'CAN-10', project: 'p-dag', title: 'Self', blockedBy: ['CAN-10'] })
    expect(selfRes).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'task.dependency-cycle' } })

    ok(await act('createTask', { id: 'CAN-1', project: 'p-dag', title: 'Root' }))
    ok(await act('createTask', { id: 'CAN-2', project: 'p-dag', title: 'Branch B', blockedBy: ['CAN-1'] }))
    ok(await act('createTask', { id: 'CAN-3', project: 'p-dag', title: 'Branch C', blockedBy: ['CAN-1'] }))
    ok(await act('createTask', { id: 'CAN-4', project: 'p-dag', title: 'Join D', blockedBy: ['CAN-2', 'CAN-3'] }))

    // 2-hop and 3-hop cycles rejected without mutating CAN-1.
    const twoHop = await act('updateTask', { id: 'CAN-1', patch: { blockedBy: ['CAN-2'] } })
    expect(twoHop).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'task.dependency-cycle' } })
    const threeHop = await act('updateTask', { id: 'CAN-1', patch: { blockedBy: ['CAN-4'] } })
    expect(threeHop).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'task.dependency-cycle' } })
    expect(get('task', 'CAN-1')?.['blockedBy']).toBeUndefined()

    // Completing root unblocks branches B and C while keeping join D blocked until both finish.
    expect(get('task', 'CAN-2')?.['blocked']).toBe(true)
    expect(get('task', 'CAN-4')?.['blocked']).toBe(true)
    const doneRoot = ok(await act('updateTask', { id: 'CAN-1', patch: { status: 'done' } }))
    expect(get('task', 'CAN-2')?.['blocked']).toBe(false)
    expect(get('task', 'CAN-3')?.['blocked']).toBe(false)
    expect(get('task', 'CAN-4')?.['blocked']).toBe(true)

    // Undo restores root status and re-blocks dependent branches consistently.
    const undoToken = doneRoot.undo?.id
    if (undoToken === undefined) throw new Error('expected undo token for updateTask')
    expect((await host.domain.undo(undoToken, actor)).ok).toBe(true)
    expect(get('task', 'CAN-1')?.['status']).toBe('todo')
    expect(get('task', 'CAN-2')?.['blocked']).toBe(true)

    // Direct helper rejects cycle even through an in-memory map.
    expect(() => {
      assertNoTaskDependencyCycle('a', ['b'], id => (id === 'b'
        ? {
          id: 'b',
          spaceId: 's',
          title: 'B',
          status: 'todo',
          prio: 3,
          assignee: null,
          project: 'p',
          labels: [],
          start: null,
          due: null,
          created: 0,
          rev: 1,
          blockedBy: ['a'],
        }
        : undefined))
    }).toThrow()
  })

  it('keeps UTC day keys monotonic across America/New_York spring-forward and fall-back DST transitions', () => {
    // 2026-03-08 America/New_York spring-forward (23-hour local day) and 2026-11-01 fall-back (25-hour local day).
    const springStart = Date.UTC(2026, 2, 7, 12, 0, 0)
    const springDays = [0, 1, 2, 3].map(offset => dayOf(springStart + offset * DAY_MS))
    const s0 = springDays[0] ?? 0
    expect(springDays).toEqual([s0, s0 + 1, s0 + 2, s0 + 3])

    const fallStart = Date.UTC(2026, 9, 31, 12, 0, 0)
    const fallDays = [0, 1, 2, 3].map(offset => dayOf(fallStart + offset * DAY_MS))
    const f0 = fallDays[0] ?? 0
    expect(fallDays).toEqual([f0, f0 + 1, f0 + 2, f0 + 3])
  })

  it('synchronizes task, project, milestone, and calendar block creation with clean undo', async () => {
    const host = await setup()
    hosts.push(host)
    const actor = host.human(host.owner)
    const act = (name: string, input: unknown) => host.domain.act(name, input, actor)
    const get = (kind: string, id: string) => host.domain.get(kind, EntityId(id), actor)

    ok(await act('createProject', { id: 'p-sync', name: 'Sync Project' }))
    const taskRes = ok(await act('createTask', { id: 'CAN-20', project: 'p-sync', title: 'Scheduled task', due: 20800 }))
    ok(await act('createMilestone', { id: 'm-sync', project: 'p-sync', title: 'Alpha Gate', at: 20805, tasks: ['CAN-20'] }))
    expect(get('task', 'CAN-20')?.['milestone']).toBe('m-sync')

    const blockRes = ok(await act('createBlock', {
      id: 'b-sync',
      task: 'CAN-20',
      title: 'Scheduled task',
      day: 20800,
      from: 9,
      to: 10,
      kind: 'focus',
    }))
    expect(get('block', 'b-sync')?.['task']).toBe('CAN-20')

    // Undo block removes it cleanly without corrupting task or milestone.
    if (blockRes.undo?.id !== undefined) {
      expect((await host.domain.undo(blockRes.undo.id, actor)).ok).toBe(true)
      expect(get('block', 'b-sync')).toBeUndefined()
      expect(get('task', 'CAN-20')?.['milestone']).toBe('m-sync')
    }

    expect(taskRes.value).toBe('CAN-20')
  })
})
