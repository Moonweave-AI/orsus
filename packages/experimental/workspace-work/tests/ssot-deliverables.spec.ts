/**
 * Integration tests for P1-08 (lastBy), P1-11 (Comms message anchor),
 * and P1-12/P1-14 (isActiveWorkTask & bi-directional Goal <-> Project sync).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { isActiveWorkTask, type ObjectiveSyncRecord, type ObjectivesSyncPort } from '../src/index.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose()))
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('P1-08: authoritative lastBy and rev across every task mutation', () => {
  it('stamps lastBy and bumps rev consistently on create, update, move, subtask, cancel, archive, delete, restore, merge, and unmerge', async () => {
    const h = await fixture()
    const member = (await h.registry.inviteMember(h.space.id, h.owner, 'Bo', 'member', 'password-bo')).principalId
    const ada = h.human(h.owner)
    const bo = h.human(member)

    const projA = ok(await h.domain.act('createProject', { name: 'Board A' }, ada)).value as string
    const projB = ok(await h.domain.act('createProject', { name: 'Board B' }, ada)).value as string

    const created = ok(await h.domain.act('createTask', { title: 'Core Task', project: projA }, ada))
    const taskId = created.value as string
    let current = h.domain.get('task', EntityId(taskId), ada)!
    expect(current['lastBy']).toBe(h.owner)
    let prevRev = current.rev

    const assertMutatedBy = (expectedActor: string): void => {
      current = h.domain.get('task', EntityId(taskId), ada)!
      expect(current['lastBy']).toBe(expectedActor)
      expect(current.rev).toBeGreaterThan(prevRev)
      prevRev = current.rev
    }

    ok(await h.domain.act('updateTask', { id: taskId, patch: { title: 'Updated Task', status: 'progress' } }, bo))
    assertMutatedBy(member)

    ok(await h.domain.act('moveTask', { id: taskId, project: projB }, ada))
    assertMutatedBy(h.owner)

    ok(await h.domain.act('addSubtask', { id: taskId, title: 'Step 1' }, bo))
    assertMutatedBy(member)

    ok(await h.domain.act('toggleSubtask', { id: taskId, index: 0, done: true }, ada))
    assertMutatedBy(h.owner)

    ok(await h.domain.act('cancelTask', { id: taskId, reason: 'Superseded' }, bo))
    assertMutatedBy(member)

    ok(await h.domain.act('archiveTask', { id: taskId, archived: true }, ada))
    assertMutatedBy(h.owner)

    ok(await h.domain.act('archiveTask', { id: taskId, archived: false }, bo))
    assertMutatedBy(member)

    ok(await h.domain.act('deleteTask', { id: taskId }, ada))
    assertMutatedBy(h.owner)

    ok(await h.domain.act('restoreTask', { id: taskId }, bo))
    assertMutatedBy(member)

    const child = ok(await h.domain.act('createTask', { title: 'Child Task', project: projB }, ada))
    const childId = child.value as string
    const merged = ok(await h.domain.act('mergeTasks', { from: childId, into: taskId }, bo))
    assertMutatedBy(member)
    expect(h.domain.get('task', EntityId(childId), ada)?.['lastBy']).toBe(member)

    ok(await h.domain.undo(merged.undo!.id, ada))
    assertMutatedBy(h.owner)
    expect(h.domain.get('task', EntityId(childId), ada)?.['lastBy']).toBe(h.owner)
  })
})

describe('P1-11: structured Comms message anchor on tasks', () => {
  it('persists and updates originChannelId and originMessageId on task entities', async () => {
    const h = await fixture()
    const actor = h.human(h.owner)

    const made = ok(await h.domain.act('createTask', {
      title: 'Follow up thread',
      originChannelId: 'chn-launch',
      originMessageId: 'msg-42',
    }, actor))
    const id = made.value as string
    expect(h.domain.get('task', EntityId(id), actor)).toMatchObject({
      id,
      originChannelId: 'chn-launch',
      originMessageId: 'msg-42',
    })

    ok(await h.domain.act('updateTask', {
      id,
      patch: { originChannelId: 'chn-exec', originMessageId: 'msg-99' },
    }, actor))
    expect(h.domain.get('task', EntityId(id), actor)).toMatchObject({
      originChannelId: 'chn-exec',
      originMessageId: 'msg-99',
    })
  })
})

describe('P1-12 & P1-14: shared isActiveWorkTask & bi-directional Goal <-> Project sync', () => {
  it('evaluates isActiveWorkTask accurately and projects consistent taskCount/doneTaskCount on projects', async () => {
    expect(isActiveWorkTask({ status: 'todo' })).toBe(true)
    expect(isActiveWorkTask({ status: 'done' })).toBe(true)
    expect(isActiveWorkTask({ status: 'canceled' })).toBe(false)
    expect(isActiveWorkTask({ status: 'cancelled' })).toBe(false)
    expect(isActiveWorkTask({ status: 'todo', archived: true })).toBe(false)
    expect(isActiveWorkTask({ status: 'done', trashed: true })).toBe(false)

    const h = await fixture()
    const actor = h.human(h.owner)
    const projId = ok(await h.domain.act('createProject', { name: 'Alpha' }, actor)).value as string

    const t1 = ok(await h.domain.act('createTask', { title: 'Open', project: projId }, actor)).value as string
    const t2 = ok(await h.domain.act('createTask', { title: 'Done', project: projId, status: 'done' }, actor)).value as string
    const t3 = ok(await h.domain.act('createTask', { title: 'Canceled', project: projId }, actor)).value as string
    const t4 = ok(await h.domain.act('createTask', { title: 'Archived', project: projId, status: 'done' }, actor)).value as string
    const t5 = ok(await h.domain.act('createTask', { title: 'Trashed', project: projId }, actor)).value as string

    ok(await h.domain.act('cancelTask', { id: t3 }, actor))
    ok(await h.domain.act('archiveTask', { id: t4, archived: true }, actor))
    ok(await h.domain.act('deleteTask', { id: t5 }, actor))
    expect(t1).toBeTruthy()
    expect(t2).toBeTruthy()

    const projected = h.domain.get('project', EntityId(projId), actor)!
    expect(projected['taskCount']).toBe(2)
    expect(projected['doneTaskCount']).toBe(1)
  })

  it('links createProject to objectives and syncs project.goalId + workspace announcements when an objective updates its projects', async () => {
    const h = await fixture()
    const actor = h.human(h.owner)

    // Wire a lightweight in-memory objectives port matching ObjectivesService.
    const goals = new Map<string, ObjectiveSyncRecord>()
    goals.set('goal-1', { id: 'goal-1', spaceId: h.space.id, projects: [] })
    goals.set('goal-2', { id: 'goal-2', spaceId: h.space.id, projects: [] })
    const listeners = new Set<(change: { type: 'created'; objective: ObjectiveSyncRecord } | { type: 'updated'; before: ObjectiveSyncRecord; after: ObjectiveSyncRecord } | { type: 'removed'; objective: ObjectiveSyncRecord }) => void>()
    const objectivesPort: ObjectivesSyncPort = {
      objective: (id: string) => goals.get(id),
      objectives: () => [...goals.values()],
      updateObjective: (id: string, patch: { readonly projects?: readonly string[] }) => {
        const prev = goals.get(id)
        if (prev === undefined) return Promise.resolve(undefined)
        const next: ObjectiveSyncRecord = {
          id,
          spaceId: prev.spaceId,
          ...(patch.projects === undefined ? {} : { projects: [...patch.projects] }),
        }
        goals.set(id, next)
        for (const listener of listeners) listener({ type: 'updated', before: prev, after: next })
        return Promise.resolve(next)
      },
      onChange: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
    h.ctx.provide('objectives' as never, objectivesPort as never)

    // Create a project using goalId -> automatically links onto goal-1 in objectives!
    const p1 = ok(await h.domain.act('createProject', { name: 'P1', goalId: 'goal-1' }, actor)).value as string
    expect(h.domain.get('project', EntityId(p1), actor)).toMatchObject({ id: p1, goalId: 'goal-1' })
    expect(goals.get('goal-1')?.projects).toContain(p1)

    // Legacy alias `goal` still works without breaking callers.
    const p2 = ok(await h.domain.act('createProject', { name: 'P2', goal: 'goal-1' }, actor)).value as string
    expect(h.domain.get('project', EntityId(p2), actor)).toMatchObject({ id: p2, goalId: 'goal-1' })
    expect(goals.get('goal-1')?.projects).toEqual(expect.arrayContaining([p1, p2]))

    // Live bi-directional sync: updating an objective's projects via ctx.objectives immediately updates
    // project.goalId, bumps rev, and announces a project patch on workspaceDomain!
    h.changes.length = 0
    await objectivesPort.updateObjective!('goal-1', { projects: [p2] })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.domain.get('project', EntityId(p1), actor)?.['goalId']).toBeNull()
    expect(h.domain.get('project', EntityId(p2), actor)?.['goalId']).toBe('goal-1')
    expect(h.changes.some(c => c.patches.some(p => p.kind === 'project' && p.id === EntityId(p1)))).toBe(true)

    h.changes.length = 0
    await objectivesPort.updateObjective!('goal-2', { projects: [p1] })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(h.domain.get('project', EntityId(p1), actor)?.['goalId']).toBe('goal-2')
    expect(h.changes.some(c => c.patches.some(p => p.kind === 'project' && p.id === EntityId(p1)))).toBe(true)
  })
})
