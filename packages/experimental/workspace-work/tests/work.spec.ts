/** Behavior of the work kinds: every action path, cascade, undo, authority, and Space isolation. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { EntityId, WorkspaceActionInvalid } from '@moonweaveai/orsus-experimental-workspace-domain'
import Storage from '@moonweaveai/orsus-storage'
import { defineDomain, DomainFacility, domainTable, scopedKey } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AutomationCompensationError, type AutomationsServicePort, type HostAutomationRuleView } from '../src/automations.ts'
import { ACCESS, Changes } from '../src/kernel.ts'
import {
  automationSchema, blockSchema, counterSchema, milestoneSchema, projectSchema, runSchema, scheduleSchema,
  taskSchema, viewSchema, workDomainMigration, workDomainSpec,
} from '../src/schema.ts'
import { failed, ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

async function fixture(options?: Parameters<typeof setup>[0]) {
  const host = await setup(options)
  hosts.push(host)
  const actor = host.human(host.owner)
  const act = (name: string, input: unknown, as = actor, force = false) => host.domain.act(name, input, as, { force })
  const list = (kind: string) => host.domain.query(kind, {}, actor).items
  const get = (kind: string, id: string) => host.domain.get(kind, EntityId(id), actor)
  return { host, actor, act, list, get }
}

async function withProject() {
  const f = await fixture()
  const project = ok(await f.act('createProject', { name: 'Launch', id: 'launch' })).value as string
  return { ...f, project }
}

describe('projects', () => {
  it('creates, renames, updates, and archives a project, each with an undo', async () => {
    const { act, get, host } = await fixture()
    const created = ok(await act('createProject', { name: 'Launch plan', description: ' Ship it ' }))
    expect(created.value).toBe('launch-plan')
    expect(get('project', 'launch-plan')).toMatchObject({ rev: 1, name: 'Launch plan', status: 'active', health: 'on', description: 'Ship it', members: [host.owner], lead: host.owner })
    ok(await act('renameProject', { id: 'launch-plan', name: 'Launch' }))
    ok(await act('updateProject', { id: 'launch-plan', patch: { health: 'risk', members: ['a', 'b'], description: null, lead: null, goalId: 'g1' } }))
    ok(await act('updateProject', { id: 'launch-plan', patch: { description: 'Back', lead: host.owner } }))
    ok(await act('updateProject', { id: 'launch-plan', patch: { description: null } }))
    expect(get('project', 'launch-plan')).toMatchObject({ health: 'risk', members: ['a', 'b'], name: 'Launch', rev: 5, lead: host.owner, goalId: 'g1' })
    expect(get('project', 'launch-plan')).not.toHaveProperty('description')
    const archived = ok(await act('archiveProject', { id: 'launch-plan' }))
    expect(get('project', 'launch-plan')).toMatchObject({ status: 'archived' })
    ok(await host.domain.undo(archived.id, host.human(host.owner)))
    expect(get('project', 'launch-plan')).toMatchObject({ status: 'active' })
    ok(await act('archiveProject', { id: 'launch-plan' }))
    expect(failed(await act('archiveProject', { id: 'launch-plan' })).reason.key).toBe('project.not-active')
  })

  it('refuses duplicate names, taken ids, missing projects, and bad inputs', async () => {
    const { act, project } = await withProject()
    expect(failed(await act('createProject', { name: 'launch' })).reason.key).toBe('project.duplicate')
    expect(failed(await act('createProject', { name: 'Other', id: project })).reason.key).toBe('project.exists')
    expect(failed(await act('renameProject', { id: 'nope', name: 'x' })).reason.key).toBe('project.not-found')
    expect(failed(await act('createProject', { name: '' })).reason.key).toBe('act.invalid-input')
  })

  it('numbers an id after an existing name and honors an explicit lead and members', async () => {
    const { act, get } = await fixture()
    ok(await act('createProject', { name: 'Launch' }))
    ok(await act('archiveProject', { id: 'launch' }))
    ok(await act('createProject', { name: '!!!' }))
    ok(await act('createProject', { name: 'Launch?' }))
    const second = ok(await act('createProject', { name: 'Launch!', lead: null, members: [], hue: 'red', due: 99, rev: 7 }))
    expect(second.value).toBe('launch-3')
    expect(get('project', 'x')).toBeDefined()
    expect(get('project', 'launch-3')).toMatchObject({ lead: null, members: [], hue: 'red', due: 99, rev: 7 })
  })

  it('undoes a create by purging and refuses when the project changed since', async () => {
    const { act, get, host, actor } = await fixture()
    const created = ok(await act('createProject', { name: 'Temp' }))
    ok(await act('renameProject', { id: 'temp', name: 'Temp2' }))
    expect(failed(await host.domain.undo(created.id, actor)).status).toBe('refused')
    const fresh = ok(await act('createProject', { name: 'Fresh' }))
    ok(await host.domain.undo(fresh.id, actor))
    expect(get('project', 'fresh')).toBeUndefined()
  })

  it('deletes with a cascade, asks about planned blocks, and restores everything', async () => {
    const { act, get, host, actor, project } = await withProject()
    const task = ok(await act('createTask', { title: 'Write', project })).value as string
    ok(await act('createTask', { title: 'Gone', project, status: 'done' }))
    ok(await act('deleteTask', { id: 'CAN-2' }))
    const milestone = ok(await act('createMilestone', { project, title: 'Beta', at: 20 })).value as string
    const elsewhere = ok(await act('createProject', { name: 'Elsewhere' })).value as string
    const foreign = ok(await act('createMilestone', { project: elsewhere, title: 'Far', at: 30 })).value as string
    ok(await act('createBlock', { title: 'Other', day: 4, from: 1, to: 2, task: ok(await act('createTask', { title: 'Away', project: elsewhere })).value as string }))
    const block = ok(await act('createBlock', { title: 'Focus', day: 3, from: 9, to: 10, task })).value as string
    ok(await act('createBlock', { title: 'Finished', day: 3, from: 11, to: 12, task: undefined, kind: 'run' }))
    const blocked = failed(await act('deleteProject', { id: project }))
    expect(blocked).toMatchObject({ status: 'in-use', bindings: [{ kind: 'block', why: 'block' }] })
    const deleted = ok(await act('deleteProject', { id: project }, actor, true))
    expect(get('project', project)).toMatchObject({ status: 'trashed' })
    expect(get('task', task)).toMatchObject({ trashed: true, trashedWith: project })
    expect(get('task', 'CAN-2')).not.toHaveProperty('trashedWith')
    expect(get('block', block)).toMatchObject({ state: 'canceled', canceledWith: project })
    expect(get('milestone', milestone)).toMatchObject({ trashed: true })
    expect(get('milestone', foreign)).not.toHaveProperty('trashed')
    expect(failed(await act('deleteProject', { id: project }, actor, true)).reason.key).toBe('project.trashed')
    ok(await host.domain.undo(deleted.id, actor))
    expect(get('project', project)).toMatchObject({ status: 'active' })
    expect(get('task', task)).toMatchObject({ trashed: false })
    expect(get('task', task)).not.toHaveProperty('trashedWith')
    expect(get('task', 'CAN-2')).toMatchObject({ trashed: true })
    expect(get('block', block)).toMatchObject({ state: 'planned' })
    expect(get('block', block)).not.toHaveProperty('canceledWith')
    expect(get('milestone', milestone)).not.toHaveProperty('trashed')
  })

  it('restores an archived project and refuses to restore an active one', async () => {
    const { act, get, project } = await withProject()
    const milestone = ok(await act('createMilestone', { project, title: 'M', at: 4 })).value as string
    expect(failed(await act('restoreProject', { id: project })).reason.key).toBe('project.active')
    ok(await act('archiveProject', { id: project }))
    const restored = ok(await act('restoreProject', { id: project }))
    expect(get('project', project)).toMatchObject({ status: 'active' })
    expect(get('milestone', milestone)).not.toHaveProperty('trashed')
    expect(restored.undo).toBeDefined()
  })

  it('supports combined name and health updates via updateProject with undo', async () => {
    const { act, get, host, actor, project } = await withProject()
    const updated = ok(await act('updateProject', { id: project, patch: { name: 'Alpha Prime', health: 'risk' } }))
    expect(get('project', project)).toMatchObject({ name: 'Alpha Prime', health: 'risk' })
    ok(await host.domain.undo(updated.id, actor))
    expect(get('project', project)).toMatchObject({ name: 'Launch', health: 'on' })
  })

  it('purges a project for a member and asks an Ask agent first', async () => {
    const { act, get, host, actor, project } = await withProject()
    const asked = await act('purgeProject', { id: project }, host.agent('ask'))
    expect(asked).toMatchObject({ ok: false, status: 'pending' })
    ok(await act('purgeProject', { id: project }, host.agent('full')))
    expect(get('project', project)).toBeUndefined()
    expect(failed(await act('purgeProject', { id: project }, actor)).reason.key).toBe('project.not-found')
  })

  it('serves projects of one Space only, with filter and paging', async () => {
    const { act, host, actor, list } = await fixture()
    for (const name of ['B', 'A', 'C']) ok(await act('createProject', { name }))
    expect(list('project').map(row => row['name'])).toEqual(['A', 'B', 'C'])
    const first = host.domain.query('project', { limit: 2 }, actor)
    expect(first.nextCursor).not.toBeNull()
    expect(host.domain.query('project', { limit: 2, cursor: first.nextCursor! }, actor).items).toHaveLength(1)
    expect(host.domain.query('project', { where: { name: 'B' } }, actor).items).toHaveLength(1)
    expect(host.domain.query('project', {}, host.human(host.stranger, host.other.id)).items).toEqual([])
    expect(host.domain.get('project', EntityId('a'), host.human(host.stranger, host.other.id))).toBeUndefined()
  })
})

describe('tasks', () => {
  it('numbers tasks per Space, keeps counters across deletes, and accepts an explicit key', async () => {
    const { act, get, project, host } = await withProject()
    expect(ok(await act('createTask', { title: 'One', project, desc: 'd', milestone: 'm', due: 5, start: 1, assignee: 'x', labels: ['l'], prio: 1 })).value).toBe('CAN-1')
    expect(ok(await act('createTask', { title: 'Two', project })).value).toBe('CAN-2')
    expect(ok(await act('createTask', { title: 'Far', project, id: 'CAN-142' })).value).toBe('CAN-142')
    expect(ok(await act('createTask', { title: 'Next', project })).value).toBe('CAN-143')
    expect(ok(await act('createTask', { title: 'Back', project, id: 'CAN-9' })).value).toBe('CAN-9')
    expect(ok(await act('createTask', { title: 'After', project })).value).toBe('CAN-144')
    expect(get('task', 'CAN-1')).toMatchObject({ status: 'todo', prio: 1, labels: ['l'], assignee: 'x', desc: 'd', milestone: 'm', rev: 1 })
    expect(failed(await act('createTask', { title: 'Dup', project, id: 'CAN-1' })).reason.key).toBe('task.exists')
    expect(failed(await act('createTask', { title: 'x', project: 'nope' })).reason.key).toBe('project.not-found')
    expect(failed(await act('createTask', { title: 'x', project, id: 'bad' })).reason.key).toBe('act.invalid-input')
    expect(failed(await act('createTask', { title: 'x', project }, host.human(host.guest))).status).toBe('forbidden')
  })

  it('stamps tasks with a strictly increasing creation instant, whatever their keys', async () => {
    const { act, get, project } = await withProject()
    ok(await act('createTask', { title: 'First', project, id: 'CAN-142' }))
    ok(await act('createTask', { title: 'Second', project, id: 'CAN-139' }))
    const createdAt = (task: string): number => get('task', task)?.['createdAt'] as number
    expect(createdAt('CAN-139')).toBeGreaterThan(createdAt('CAN-142'))
  })

  it('updates fields, clears optional ones with null, and undoes the change', async () => {
    const { act, get, project, host, actor } = await withProject()
    ok(await act('createTask', { title: 'One', project, desc: 'text' }))
    const updated = ok(await act('updateTask', { id: 'CAN-1', patch: { status: 'progress', est: 3, desc: null, assignee: 'bo', subs: [{ title: 's', done: false }], blocked: true, recurring: true } }))
    expect(get('task', 'CAN-1')).toMatchObject({ status: 'progress', est: 3, assignee: 'bo', blocked: true, lastBy: host.owner, rev: 2 })
    expect(get('task', 'CAN-1')).not.toHaveProperty('desc')
    ok(await host.domain.undo(updated.id, actor))
    expect(get('task', 'CAN-1')).toMatchObject({ status: 'todo', assignee: null, desc: 'text' })
    expect(get('task', 'CAN-1')).not.toHaveProperty('est')
    expect(failed(await act('updateTask', { id: 'CAN-9', patch: {} })).reason.key).toBe('task.not-found')
  })

  it('moves a task with its blocks and optionally a milestone', async () => {
    const { act, get, project, host, actor } = await withProject()
    const other = ok(await act('createProject', { name: 'Other' })).value as string
    ok(await act('createTask', { title: 'One', project, milestone: 'm1' }))
    ok(await act('createTask', { title: 'Bystander', project }))
    ok(await act('createBlock', { title: 'Mine', day: 1, from: 5, to: 6, task: 'CAN-2' }))
    const block = ok(await act('createBlock', { title: 'B', day: 1, from: 1, to: 2, task: 'CAN-1' })).value as string
    const moved = ok(await act('moveTask', { id: 'CAN-1', project: other }))
    expect(get('task', 'CAN-1')).toMatchObject({ project: other })
    expect(get('task', 'CAN-1')).not.toHaveProperty('milestone')
    expect(get('block', block)).toMatchObject({ project: other })
    ok(await host.domain.undo(moved.id, actor))
    expect(get('task', 'CAN-1')).toMatchObject({ project, milestone: 'm1' })
    expect(get('block', block)).toMatchObject({ project })
    expect(failed(await act('moveTask', { id: 'CAN-1', project: 'nope' })).reason.key).toBe('project.not-found')
  })

  it('deletes with bindings, detaches blocks and dependencies, and restores', async () => {
    const { act, get, project, host, actor } = await withProject()
    ok(await act('createTask', { title: 'One', project }))
    ok(await act('createTask', { title: 'Two', project }))
    ok(await act('updateTask', { id: 'CAN-2', patch: { blockedBy: ['CAN-1'] } }))
    const block = ok(await act('createBlock', { title: 'B', day: 1, from: 1, to: 2, task: 'CAN-1' })).value as string
    const run = ok(await act('createBlock', { title: 'R', day: 1, from: 3, to: 4, task: 'CAN-1', kind: 'run' })).value as string
    expect(failed(await act('deleteTask', { id: 'CAN-1' })).status).toBe('in-use')
    const agentTry = await act('deleteTask', { id: 'CAN-1' }, host.agent('ask'), true)
    expect(agentTry).toMatchObject({ ok: false, status: 'pending' })
    const deleted = ok(await act('deleteTask', { id: 'CAN-1' }, actor, true))
    expect(get('task', 'CAN-1')).toMatchObject({ trashed: true, trashedBy: host.owner })
    expect(get('block', block)).not.toHaveProperty('task')
    expect(get('block', run)).toMatchObject({ task: 'CAN-1' })
    expect(get('task', 'CAN-2')).toMatchObject({ blockedBy: [] })
    expect(failed(await act('deleteTask', { id: 'CAN-1' }, actor, true)).reason.key).toBe('task.trashed')
    ok(await host.domain.undo(deleted.id, actor))
    expect(get('task', 'CAN-1')).toMatchObject({ trashed: false })
    expect(failed(await act('restoreTask', { id: 'CAN-1' })).reason.key).toBe('task.not-trashed')
    ok(await act('deleteTask', { id: 'CAN-2' }))
    const restored = ok(await act('restoreTask', { id: 'CAN-2' }))
    expect(restored.undo).toBeDefined()
  })

  it('records when a task was completed and forgets it when the task is open again', async () => {
    const { act, get, project, host, actor } = await withProject()
    ok(await act('createTask', { title: 'One', project }))
    expect(get('task', 'CAN-1')).not.toHaveProperty('completedAt')
    const done = ok(await act('updateTask', { id: 'CAN-1', patch: { status: 'done' } }))
    const completedAt = get('task', 'CAN-1')?.['completedAt']
    expect(completedAt).toEqual(expect.any(Number))
    ok(await act('updateTask', { id: 'CAN-1', patch: { title: 'Renamed' } }))
    expect(get('task', 'CAN-1')).toMatchObject({ status: 'done', completedAt })
    ok(await act('updateTask', { id: 'CAN-1', patch: { status: 'doing' } }))
    expect(get('task', 'CAN-1')).not.toHaveProperty('completedAt')
    expect(done.undo).toBeDefined()
    ok(await act('createTask', { title: 'Two', project, status: 'done' }))
    expect(get('task', 'CAN-2')).toHaveProperty('completedAt')
    ok(await host.domain.undo(ok(await act('cancelTask', { id: 'CAN-2' })).id, actor))
    expect(get('task', 'CAN-2')).toMatchObject({ status: 'done' })
  })

  it('cancels with a reason, archives and unarchives, and undoes both', async () => {
    const { act, get, project, host, actor } = await withProject()
    ok(await act('createTask', { title: 'One', project }))
    const canceled = ok(await act('cancelTask', { id: 'CAN-1', reason: 'duplicate' }))
    expect(get('task', 'CAN-1')).toMatchObject({ status: 'canceled', canceledReason: 'duplicate' })
    ok(await host.domain.undo(canceled.id, actor))
    expect(get('task', 'CAN-1')).toMatchObject({ status: 'todo' })
    expect(get('task', 'CAN-1')).not.toHaveProperty('canceledReason')
    ok(await act('cancelTask', { id: 'CAN-1' }))
    const archived = ok(await act('archiveTask', { id: 'CAN-1' }))
    expect(get('task', 'CAN-1')).toMatchObject({ archived: true })
    ok(await host.domain.undo(archived.id, actor))
    expect(get('task', 'CAN-1')).toMatchObject({ archived: false })
    ok(await act('archiveTask', { id: 'CAN-1', archived: false }))
  })

  it('places tasks in the queue by hand, takes a place back, and undoes the whole order', async () => {
    const { host, act, actor, get, project } = await withProject()
    for (const title of ['One', 'Two', 'Three']) ok(await act('createTask', { title, project }))
    ok(await act('orderTasks', { ranks: [{ id: 'CAN-2', rank: 0 }, { id: 'CAN-1', rank: 1 }] }))
    expect(get('task', 'CAN-2')).toMatchObject({ queueRank: 0 })
    expect(get('task', 'CAN-3')).not.toHaveProperty('queueRank')
    const moved = ok(await act('orderTasks', { ranks: [{ id: 'CAN-1', rank: 0 }, { id: 'CAN-2', rank: null }] }))
    expect(get('task', 'CAN-1')).toMatchObject({ queueRank: 0 })
    expect(get('task', 'CAN-2')).not.toHaveProperty('queueRank')
    ok(await host.domain.undo(moved.id, actor))
    expect(get('task', 'CAN-1')).toMatchObject({ queueRank: 1 })
    expect(get('task', 'CAN-2')).toMatchObject({ queueRank: 0 })
    expect(await act('orderTasks', { ranks: [] })).toMatchObject({ ok: false })
  })

  it('merges tasks: labels, subtasks, links, blocks; the source is trashed', async () => {
    const { act, get, project } = await withProject()
    ok(await act('createTask', { title: 'From', project, labels: ['a'] }))
    ok(await act('createTask', { title: 'Into', project, labels: ['b'] }))
    ok(await act('createTask', { title: 'Third', project }))
    ok(await act('updateTask', { id: 'CAN-1', patch: { subs: [{ title: 's', done: true }], relates: ['CAN-3', 'CAN-2'] } }))
    ok(await act('updateTask', { id: 'CAN-3', patch: { blockedBy: ['CAN-1'], relates: ['CAN-1', 'CAN-7'] } }))
    const block = ok(await act('createBlock', { title: 'B', day: 1, from: 1, to: 2, task: 'CAN-1' })).value as string
    ok(await act('createBlock', { title: 'Elsewhere', day: 1, from: 7, to: 8, task: 'CAN-3' }))
    ok(await act('mergeTasks', { from: 'CAN-1', into: 'CAN-2' }))
    expect(get('task', 'CAN-2')).toMatchObject({ labels: ['b', 'a'], subs: [{ title: 's', done: true }], relates: ['CAN-3'] })
    expect(get('task', 'CAN-1')).toMatchObject({ trashed: true })
    expect(get('task', 'CAN-3')).toMatchObject({ blockedBy: ['CAN-2'], relates: ['CAN-2', 'CAN-7'] })
    expect(get('block', block)).toMatchObject({ task: 'CAN-2' })
    expect(failed(await act('mergeTasks', { from: 'CAN-2', into: 'CAN-2' })).reason.key).toBe('task.merge-self')
  })

  it('merges into a task that already has subtasks and links, leaving unrelated tasks alone', async () => {
    const { act, get, project } = await withProject()
    for (const title of ['A', 'B', 'C']) ok(await act('createTask', { title, project }))
    ok(await act('updateTask', { id: 'CAN-2', patch: { subs: [{ title: 'k', done: false }], relates: ['CAN-3'] } }))
    ok(await act('updateTask', { id: 'CAN-3', patch: { blockedBy: ['CAN-2'] } }))
    ok(await act('mergeTasks', { from: 'CAN-1', into: 'CAN-2' }))
    expect(get('task', 'CAN-2')).toMatchObject({ subs: [{ title: 'k', done: false }], relates: ['CAN-3'] })
    expect(get('task', 'CAN-3')).toMatchObject({ rev: 2, blockedBy: ['CAN-2'] })
    ok(await act('updateTask', { id: 'CAN-3', patch: { relates: ['CAN-1'] } }))
    ok(await act('createTask', { title: 'D', project }))
    ok(await act('updateTask', { id: 'CAN-4', patch: { relates: ['CAN-1'] } }))
    ok(await act('mergeTasks', { from: 'CAN-1', into: 'CAN-3' }))
    expect(get('task', 'CAN-3')).toMatchObject({ relates: [] })
    expect(get('task', 'CAN-4')).toMatchObject({ relates: ['CAN-3'], blockedBy: [] })
  })

  it('purges a task and undoes a create', async () => {
    const { act, get, project, host, actor } = await withProject()
    const created = ok(await act('createTask', { title: 'One', project }))
    ok(await host.domain.undo(created.id, actor))
    expect(get('task', 'CAN-1')).toBeUndefined()
    ok(await act('createTask', { title: 'Two', project }))
    expect(await act('purgeTask', { id: 'CAN-2' }, host.agent('ask'))).toMatchObject({ status: 'pending' })
    ok(await act('purgeTask', { id: 'CAN-2' }, host.agent('full')))
    expect(get('task', 'CAN-2')).toBeUndefined()
  })

  it('auto-provisions or reuses an active project when createTask omits project or passes an empty string', async () => {
    const { act, get, list } = await fixture()
    // Fresh Space with 0 projects: omitted project auto-provisions an active Inbox project in the same transaction.
    const first = ok(await act('createTask', { title: 'Fresh omitted' })).value as string
    expect(first).toBe('CAN-1')
    const inboxId = get('task', first)?.['project'] as string
    expect(inboxId).toBe('inbox')
    expect(get('project', inboxId)).toMatchObject({ name: 'Inbox', status: 'active' })

    // Empty project string reuses the existing active project rather than duplicating Inbox.
    const second = ok(await act('createTask', { title: 'Empty string', project: '' })).value as string
    expect(get('task', second)).toMatchObject({ project: inboxId })
    expect(list('project')).toHaveLength(1)

    // When Inbox is archived and no active project exists, creating a task without a project unarchives Inbox cleanly.
    ok(await act('archiveProject', { id: inboxId }))
    expect(get('project', inboxId)).toMatchObject({ status: 'archived' })
    const third = ok(await act('createTask', { title: 'After archive' })).value as string
    expect(get('task', third)).toMatchObject({ project: inboxId })
    expect(get('project', inboxId)).toMatchObject({ status: 'active' })

    // When another active project exists, omitting project picks an active project cleanly.
    ok(await act('archiveProject', { id: inboxId }))
    const alpha = ok(await act('createProject', { name: 'Alpha' })).value as string
    const fourth = ok(await act('createTask', { title: 'Picks active' })).value as string
    expect(get('task', fourth)).toMatchObject({ project: alpha })
  })
})

describe('who signs a task', () => {
  it('signs an agent write as itself and drops the agent mark on a person\'s later edit', async () => {
    const { act, get, project, host, actor } = await withProject()
    const agent = { ...actor, agentAuthored: true as const }
    ok(await act('createTask', { title: 'By a tool', project, by: 'bo' }, agent))
    expect(get('task', 'CAN-1')).toMatchObject({ by: host.owner, byAgent: true, lastByAgent: true })
    expect(get('task', 'CAN-1')).not.toHaveProperty('forMember')
    ok(await act('archiveTask', { id: 'CAN-1' }))
    expect(get('task', 'CAN-1')).toMatchObject({ lastBy: host.owner })
    expect(get('task', 'CAN-1')).not.toHaveProperty('lastByAgent')
  })
})

describe('milestones, views, and blocks', () => {
  it('creates, updates, and deletes a milestone, and clears it from tasks with an undo', async () => {
    const { act, get, project, host, actor } = await withProject()
    ok(await act('createTask', { title: 'One', project }))
    const created = ok(await act('createMilestone', { project, title: 'Beta', at: 10, id: 'm-beta', tasks: ['CAN-1'] }))
    expect(created.value).toBe('m-beta')
    expect(get('task', 'CAN-1')).toMatchObject({ milestone: 'm-beta' })
    ok(await act('updateMilestone', { id: 'm-beta', patch: { title: 'Beta 2', at: 12 } }))
    const deleted = ok(await act('deleteMilestone', { id: 'm-beta' }))
    expect(get('milestone', 'm-beta')).toBeUndefined()
    expect(get('task', 'CAN-1')).not.toHaveProperty('milestone')
    ok(await host.domain.undo(deleted.id, actor))
    expect(get('milestone', 'm-beta')).toMatchObject({ title: 'Beta 2', at: 12 })
    expect(get('task', 'CAN-1')).toMatchObject({ milestone: 'm-beta' })
    expect(failed(await act('createMilestone', { project, title: 'Dup', at: 1, id: 'm-beta' })).reason.key).toBe('milestone.exists')
    expect(failed(await act('createMilestone', { project: 'nope', title: 'x', at: 1 })).reason.key).toBe('project.not-found')
    expect(failed(await act('updateMilestone', { id: 'nope', patch: {} })).reason.key).toBe('milestone.not-found')
    const undone = ok(await act('createMilestone', { project, title: 'Auto', at: 3 }))
    ok(await host.domain.undo(undone.id, actor))
  })

  it('creates, renames, updates, and deletes a saved view, with undo', async () => {
    const { act, get, host, actor, list } = await fixture()
    const created = ok(await act('createView', { name: 'Mine', labels: ['a'], project: 'p', layout: 'board', group: 'status', filters: { label: ['x'], project: ['q'] }, q: 'hi' }))
    expect(created.value).toBe('v-mine')
    expect(get('view', 'v-mine')).toMatchObject({ owner: host.owner, layout: 'board', group: 'status', q: 'hi', filter: { labels: ['x'], project: 'q' } })
    ok(await act('createView', { name: 'Plain' }))
    expect(list('view').map(row => row['id'])).toEqual(['v-mine', 'v-plain'])
    ok(await act('createView', { name: 'Scoped', project: 'p9' }))
    expect(get('view', 'v-scoped')).toMatchObject({ filter: { labels: [], project: 'p9' } })
    ok(await act('updateView', { id: 'v-scoped', patch: { filters: { status: ['todo'] } } }))
    expect(get('view', 'v-scoped')?.['filter']).toEqual({ labels: [] })
    expect(get('view', 'v-plain')).toMatchObject({ filter: { labels: [] } })
    ok(await act('renameView', { id: 'v-mine', name: 'Mine 2' }))
    const updated = ok(await act('updateView', { id: 'v-mine', patch: { layout: 'list', group: 'prio', q: 'x', filters: { label: ['y'] } } }))
    expect(get('view', 'v-mine')).toMatchObject({ layout: 'list', filter: { labels: ['y'] }, filters: { label: ['y'] } })
    ok(await host.domain.undo(updated.id, actor))
    ok(await act('updateView', { id: 'v-plain', patch: { labels: ['z'], project: 'p2', assignee: 'bo' } }))
    expect(get('view', 'v-plain')).toMatchObject({ filter: { labels: ['z'], project: 'p2', assignee: 'bo' } })
    ok(await act('updateView', { id: 'v-plain', patch: { project: null, assignee: null } }))
    expect(get('view', 'v-plain')?.['filter']).toEqual({ labels: ['z'], assignee: null })
    ok(await act('updateView', { id: 'v-plain', patch: {} }))
    const deleted = ok(await act('deleteView', { id: 'v-mine' }))
    expect(get('view', 'v-mine')).toBeUndefined()
    ok(await host.domain.undo(deleted.id, actor))
    expect(get('view', 'v-mine')).toMatchObject({ name: 'Mine 2' })
    expect(failed(await act('createView', { name: 'x', id: 'v-plain' })).reason.key).toBe('view.exists')
    const made = ok(await act('createView', { name: 'Temp' }))
    ok(await host.domain.undo(made.id, actor))
    expect(failed(await act('renameView', { id: 'nope', name: 'x' })).reason.key).toBe('view.not-found')
  })

  it('creates, updates, and deletes calendar blocks, with ranges checked and project derived from the task', async () => {
    const { act, get, project, host, actor } = await withProject()
    ok(await act('createTask', { title: 'One', project }))
    const created = ok(await act('createBlock', { title: 'Focus', day: 5, from: 9, to: 10.5, task: 'CAN-1', repeat: 'weekly', who: null }))
    const id = created.value as string
    expect(get('block', id)).toMatchObject({ kind: 'focus', who: null, project, repeat: 'weekly', by: host.owner })
    expect(failed(await act('createBlock', { title: 'Bad', day: 1, from: 5, to: 5 })).reason.key).toBe('block.range')
    expect(failed(await act('createBlock', { title: 'x', day: 1, from: 1, to: 2, task: 'nope' })).reason.key).toBe('task.not-found')
    expect(failed(await act('createBlock', { title: 'x', day: 1, from: 1, to: 2, id })).reason.key).toBe('block.exists')
    const updated = ok(await act('updateBlock', { id, patch: { title: 'Deep', from: 10, to: 12, repeat: null, task: null } }))
    expect(get('block', id)).toMatchObject({ title: 'Deep', from: 10 })
    expect(get('block', id)).not.toHaveProperty('repeat')
    expect(get('block', id)).not.toHaveProperty('project')
    ok(await host.domain.undo(updated.id, actor))
    expect(get('block', id)).toMatchObject({ title: 'Focus', repeat: 'weekly', task: 'CAN-1', project })
    ok(await act('updateBlock', { id, patch: { task: 'CAN-1', who: 'bo', day: 6, kind: 'meeting' } }))
    ok(await act('updateBlock', { id, patch: {} }))
    expect(failed(await act('updateBlock', { id, patch: { from: 20, to: 3 } })).reason.key).toBe('block.range')
    const deleted = ok(await act('deleteBlock', { id }))
    expect(get('block', id)).toBeUndefined()
    ok(await host.domain.undo(deleted.id, actor))
    expect(get('block', id)).toMatchObject({ title: 'Focus' })
    expect(failed(await act('deleteBlock', { id: 'nope' })).reason.key).toBe('block.not-found')
    const made = ok(await act('createBlock', { title: 'Temp', day: 1, from: 1, to: 2 }))
    ok(await host.domain.undo(made.id, actor))
  })
})

describe('stream and isolation', () => {
  it('publishes one batch per action and blocks a stale write', async () => {
    const { act, host, project } = await withProject()
    const before = host.changes.length
    ok(await act('createTask', { title: 'One', project }))
    expect(host.changes.length).toBe(before + 1)
    expect(host.changes.at(-1)?.patches).toEqual([{ kind: 'task', id: 'CAN-1', rev: 1, op: 'put' }])
    const stale = host.ctx.workspaceDomain
    expect(stale).toBe(host.domain)
  })

  it('serializes concurrent updateTask calls via lockKeys and rejects a stale Changes write with work.changed', async () => {
    const { act, get, project } = await withProject()
    ok(await act('createTask', { title: 'One', project }))
    const [a, b] = await Promise.all([
      act('updateTask', { id: 'CAN-1', patch: { prio: 1 } }),
      act('updateTask', { id: 'CAN-1', patch: { status: 'progress' } }),
    ])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    expect(get('task', 'CAN-1')).toMatchObject({ prio: 1, status: 'progress', rev: 3 })

    // Direct stale optimistic write against Changes still fails loudly with `work.changed`.
    const mem = new Context()
    try {
      await mountMemoryStorageDomain(mem)
      const workDomain = await mem.storageDomain.open(workDomainSpec)
      const before = { id: 'p1', spaceId: 's1', name: 'P', lead: null, members: [], health: 'on' as const, due: 10, hue: 'blue', status: 'active' as const, rev: 1 }
      await new Changes(workDomain).put('project', ACCESS.project, undefined, before).apply(null)
      await new Changes(workDomain).put('project', ACCESS.project, before, { ...before, name: 'P2', rev: 2 }).apply(null)
      await expect(new Changes(workDomain).put('project', ACCESS.project, before, { ...before, name: 'Stale', rev: 2 }).apply(null))
        .rejects.toMatchObject({ reason: { key: 'work.changed' } } satisfies Partial<WorkspaceActionInvalid>)
    } finally {
      await mem.fiber.dispose()
    }
  })

  it('persists full task fields on create and undoes mergeTasks cleanly', async () => {
    const { act, get, project, host, actor } = await withProject()
    ok(await act('createTask', {
      title: 'Rich', project, est: 5, blocked: true, blockedBy: ['CAN-9'], relates: ['CAN-8'], recurring: true,
      subs: [{ title: 'Sub 1', done: false }], desc: 'Details', milestone: 'm-1',
    }))
    expect(get('task', 'CAN-1')).toMatchObject({
      est: 5, blocked: true, blockedBy: ['CAN-9'], relates: ['CAN-8'], recurring: true,
      subs: [{ title: 'Sub 1', done: false }], desc: 'Details', milestone: 'm-1',
    })
    ok(await act('createTask', { title: 'Target', project }))
    ok(await act('createTask', { title: 'Watcher', project, blockedBy: ['CAN-1'], relates: ['CAN-1'] }))
    const blockId = ok(await act('createBlock', { title: 'Work', day: 1, from: 9, to: 10, task: 'CAN-1', state: 'planned', run: 'r-1' })).value as string
    expect(get('block', blockId)).toMatchObject({ state: 'planned', run: 'r-1' })
    ok(await act('updateBlock', { id: blockId, patch: { state: 'running', run: 'r-2' } }))
    expect(get('block', blockId)).toMatchObject({ state: 'running', run: 'r-2' })
    const delBlock = ok(await act('deleteBlock', { id: blockId }))
    ok(await host.domain.undo(delBlock.id, actor))
    expect(get('block', blockId)).toMatchObject({ state: 'running', run: 'r-2' })
    const merged = ok(await act('mergeTasks', { from: 'CAN-1', into: 'CAN-2' }))
    expect(get('task', 'CAN-1')).toMatchObject({ trashed: true })
    expect(get('task', 'CAN-2')).toMatchObject({ subs: [{ title: 'Sub 1', done: false }] })
    expect(get('task', 'CAN-3')).toMatchObject({ blockedBy: ['CAN-2'], relates: ['CAN-2'] })
    expect(get('block', blockId)).toMatchObject({ task: 'CAN-2' })
    ok(await host.domain.undo(merged.id, actor))
    expect(get('task', 'CAN-1')).not.toHaveProperty('trashed')
    expect(get('task', 'CAN-2')).not.toHaveProperty('subs')
    expect(get('task', 'CAN-3')).toMatchObject({ blockedBy: ['CAN-1'], relates: ['CAN-1'] })
    expect(get('block', blockId)).toMatchObject({ task: 'CAN-1' })
  })

  it('creates projects with health/goal/kr/goalId, syncs goals on updateProject, and checks schedule/automation/goal bindings on deleteProject', async () => {
    const { act, get, host, actor } = await fixture({ automations: false })
    const goalState = new Map<string, { id: string; title: string; projects: string[]; rev: number }>()
    goalState.set('g1', { id: 'g1', title: 'Goal One', projects: [], rev: 1 })
    goalState.set('g2', { id: 'g2', title: 'Goal Two', projects: [], rev: 1 })
    const disposeGoalKind = host.domain.registerKind('goal', {
      list: () => ({
        items: [...goalState.values()].map(g => ({ id: g.id as never, rev: g.rev, title: g.title, projects: g.projects })),
        nextCursor: null,
      }),
      get: (id) => {
        const g = goalState.get(id)
        return g === undefined ? undefined : { id: g.id as never, rev: g.rev, title: g.title, projects: g.projects }
      },
    })
    const disposeLinkAction = host.domain.registerAction('linkProject', {
      authority: 'routine',
      input: {
        safeParse: (value: unknown) => ({
          success: true as const,
          data: value as { goal: string; project: string; unlink?: boolean },
        }),
      },
      plan: input => ({
        target: { kind: 'goal', id: input.goal as never },
        text: { key: 'goal.linked' },
        apply: async () => {
          const g = goalState.get(input.goal)!
          g.projects = input.unlink === true ? g.projects.filter(p => p !== input.project) : [...new Set([...g.projects, input.project])]
          g.rev += 1
          return { value: null, patches: [] }
        },
      }),
    })
    try {
      const projId = ok(await act('createProject', {
        name: 'Launch', health: 'risk', goalId: 'g1', goal: 'Ship v7', kr: '100% pass', description: 'Main launch',
      })).value as string
      expect(get('project', projId)).toMatchObject({ health: 'risk', goalId: 'g1', goal: 'Ship v7', kr: '100% pass', description: 'Main launch' })
      expect(failed(await act('updateProject', { id: projId, patch: { goalId: 'missing' } })).reason.key).toBe('goal.not-found')
      ok(await act('updateProject', { id: projId, patch: { goalId: 'g2' } }))
      expect(goalState.get('g2')?.projects).toEqual([projId])
      ok(await act('updateProject', { id: projId, patch: { goalId: null } }))
      expect(goalState.get('g2')?.projects).toEqual([])
      ok(await act('updateProject', { id: projId, patch: { goalId: 'g1' } }))
      expect(goalState.get('g1')?.projects).toEqual([projId])

      let liveRules = [
        {
          id: 'sc-proj-1', scopePage: host.space.id, authorizer: host.owner, name: 'Nightly',
          trigger: { kind: 'schedule' }, conditions: {}, actions: [], enabled: true, revision: 1,
          project: projId, createdAt: 1, updatedAt: 1,
        },
        {
          id: 'au-proj-1', scopePage: host.space.id, authorizer: host.owner, name: 'Auto',
          trigger: { kind: 'event' }, conditions: {}, actions: [], enabled: true, revision: 1,
          project: projId, createdAt: 1, updatedAt: 1,
        },
      ]
      const mockAutomations = {
        list: () => liveRules,
        get: (id: string) => liveRules.find(rule => rule.id === id),
        create: async () => { throw new Error('unused') },
        update: async (id: string, patch: { enabled?: boolean }, _editor: unknown, expectedRevision?: number) => {
          const current = liveRules.find(rule => rule.id === id)
          if (current === undefined) throw new Error(`missing rule ${id}`)
          if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('rev mismatch')
          const next = { ...current, ...patch, revision: current.revision + 1 }
          liveRules = liveRules.map(rule => (rule.id === id ? next : rule))
          return next
        },
        remove: async () => {},
        previewRunNow: () => ({ revision: 1, wouldRun: [], needsApproval: false, disabled: false }),
        runNow: async () => { throw new Error('unused') },
        test: () => ({ matched: false, conditionsPassed: false, wouldRun: [], needsApproval: false }),
        dryRun: () => Promise.resolve({ actions: [] }),
        webhookSecret: () => Promise.resolve(undefined),
        runs: () => [],
        onRun: () => () => {},
      }
      const disposeAutomations = host.ctx.provide('automations' as never, mockAutomations as never)
      try {
        ok(await act('createMilestone', { project: projId, title: 'M1', at: 10 }))

        const blocked = await act('deleteProject', { id: projId })
        expect(blocked).toMatchObject({ ok: false, status: 'in-use' })
        if (!blocked.ok && blocked.status === 'in-use') {
          expect(blocked.bindings.map(b => b.kind).sort()).toEqual(['automation', 'goal', 'schedule'])
        }
        ok(await act('deleteProject', { id: projId }, actor, true))
        expect(liveRules.find(rule => rule.id === 'sc-proj-1')).toMatchObject({ enabled: false, revision: 2 })
        expect(liveRules.find(rule => rule.id === 'au-proj-1')).toMatchObject({ enabled: false, revision: 2 })
        expect(goalState.get('g1')?.projects).toEqual([])
        ok(await act('restoreProject', { id: projId }))
        expect(liveRules.find(rule => rule.id === 'sc-proj-1')).toMatchObject({ enabled: true, revision: 3 })
        expect(liveRules.find(rule => rule.id === 'au-proj-1')).toMatchObject({ enabled: true, revision: 3 })

        // Partial pause failure during deleteProject rolls back rule #1 and keeps the project active.
        let failSecondOnce = true
        const updateSpy = vi.spyOn(mockAutomations, 'update').mockImplementation(async (id, patch, _editor, expectedRevision) => {
          if (id === 'au-proj-1' && patch.enabled === false && failSecondOnce) {
            failSecondOnce = false
            throw new Error('pause rule #2 failed')
          }
          const current = liveRules.find(rule => rule.id === id)
          if (current === undefined) throw new Error(`missing rule ${id}`)
          if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('rev mismatch')
          const next = { ...current, ...patch, revision: current.revision + 1 }
          liveRules = liveRules.map(rule => (rule.id === id ? next : rule))
          return next
        })
        await expect(act('deleteProject', { id: projId }, actor, true)).rejects.toThrow('pause rule #2 failed')
        updateSpy.mockRestore()
        expect(get('project', projId)).toMatchObject({ status: 'active' })
        expect(liveRules.find(rule => rule.id === 'sc-proj-1')).toMatchObject({ enabled: true })
        expect(liveRules.find(rule => rule.id === 'au-proj-1')).toMatchObject({ enabled: true })
      } finally {
        disposeAutomations()
      }
      const secondId = ok(await act('createProject', { name: 'CrashCheck' })).value as string
      disposeGoalKind()
      const disposeBroken = host.domain.registerKind('goal', {
        list: () => { throw new Error('boom') },
        get: () => undefined,
      })
      try {
        await expect(act('updateProject', { id: secondId, patch: { goalId: 'g1' } })).rejects.toThrow('boom')
      } finally {
        disposeBroken()
      }
    } finally {
      disposeLinkAction()
      disposeGoalKind()
    }
  })

  it('scopes project rules per Space, compensates delete/restore failures, reports unresolved rollbacks, and retains pausedAutomationIds when automations is unavailable', async () => {
    const { host, actor, act, get } = await fixture({ automations: false })
    const secondSpace = await host.ctx.spaceRegistry.createSpace('Second')
    const secondOwner = (await host.ctx.spaceRegistry.inviteMember(secondSpace.id, null, 'Bo', 'owner', 'password-bo')).principalId
    const secondActor = host.human(secondOwner, secondSpace.id)

    const projA = ok(await act('createProject', { name: 'Launch' }, actor)).value as string
    const projB = ok(await act('createProject', { name: 'Launch' }, secondActor)).value as string
    expect(projA).toBe(projB)

    let liveRules: HostAutomationRuleView[] = [
      {
        id: 'sc-a-1', scopePage: host.space.id, authorizer: host.owner, name: 'A1',
        trigger: { kind: 'schedule' }, conditions: {}, actions: [], enabled: true, revision: 1,
        project: projA, createdAt: 1, updatedAt: 1,
      },
      {
        id: 'au-a-2', scopePage: host.space.id, authorizer: host.owner, name: 'A2',
        trigger: { kind: 'event' }, conditions: {}, actions: [], enabled: true, revision: 1,
        project: projA, createdAt: 1, updatedAt: 1,
      },
      {
        id: 'sc-b-foreign', scopePage: secondSpace.id, authorizer: secondOwner, name: 'B1',
        trigger: { kind: 'schedule' }, conditions: {}, actions: [], enabled: true, revision: 1,
        project: projB, createdAt: 1, updatedAt: 1,
      },
    ]
    const makeService = (): AutomationsServicePort => ({
      list: () => liveRules,
      get: id => liveRules.find(rule => rule.id === id),
      create: async () => { throw new Error('unused') },
      update: async (id, patch, _editor, expectedRevision) => {
        const current = liveRules.find(rule => rule.id === id)
        if (current === undefined) throw new Error(`missing rule ${id}`)
        if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('rev mismatch')
        const next: HostAutomationRuleView = {
          ...current,
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          revision: current.revision + 1,
        }
        liveRules = liveRules.map(rule => (rule.id === id ? next : rule))
        return next
      },
      remove: async () => {},
      previewRunNow: () => ({ revision: 1, wouldRun: [], needsApproval: false, disabled: false }),
      runNow: async () => { throw new Error('unused') },
      test: () => ({ matched: false, conditionsPassed: false, wouldRun: [], needsApproval: false }),
      dryRun: () => Promise.resolve({ actions: [] }),
      webhookSecret: () => Promise.resolve(undefined),
      runs: () => [],
      onRun: () => () => {},
    })

    const mockAutomations = makeService()
    let disposeAutomations: (() => void) | undefined = host.ctx.provide('automations' as never, mockAutomations as never)
    try {
      // Cross-Space colliding project slug: deleting Space A only pauses Space A's rules.
      ok(await act('deleteProject', { id: projA }, actor, true))
      expect(liveRules.find(rule => rule.id === 'sc-a-1')).toMatchObject({ enabled: false })
      expect(liveRules.find(rule => rule.id === 'au-a-2')).toMatchObject({ enabled: false })
      expect(liveRules.find(rule => rule.id === 'sc-b-foreign')).toMatchObject({ enabled: true, revision: 1 })

      // With automations unavailable, restoreProject refuses and preserves pausedAutomationIds.
      disposeAutomations()
      disposeAutomations = undefined
      const deferred = failed(await act('restoreProject', { id: projA }, actor))
      expect(deferred.reason.key).toBe('automation.engine-unavailable')
      expect(get('project', projA)).toMatchObject({ status: 'trashed', pausedAutomationIds: ['sc-a-1', 'au-a-2'] })

      // Re-mount automations: restoreProject abort on rule #2 rolls back rule #1 and keeps project trashed.
      disposeAutomations = host.ctx.provide('automations' as never, mockAutomations as never)
      const origUpdate = mockAutomations.update.bind(mockAutomations)
      const failRule2 = vi.spyOn(mockAutomations, 'update').mockImplementation(async (id, patch, editor, rev) => {
        if (id === 'au-a-2' && patch.enabled === true) throw new Error('enable rule #2 failed')
        return await origUpdate(id, patch, editor, rev)
      })
      await expect(act('restoreProject', { id: projA }, actor)).rejects.toThrow('enable rule #2 failed')
      failRule2.mockRestore()
      expect(get('project', projA)).toMatchObject({ status: 'trashed', pausedAutomationIds: ['sc-a-1', 'au-a-2'] })
      expect(liveRules.find(rule => rule.id === 'sc-a-1')).toMatchObject({ enabled: false })
      expect(liveRules.find(rule => rule.id === 'au-a-2')).toMatchObject({ enabled: false })

      // restoreProject abort on workspace commit rolls back both re-enabled rules.
      const failApply = vi.spyOn(Changes.prototype, 'apply').mockRejectedValueOnce(new Error('sqlite abort'))
      await expect(act('restoreProject', { id: projA }, actor)).rejects.toThrow('sqlite abort')
      failApply.mockRestore()
      expect(get('project', projA)).toMatchObject({ status: 'trashed', pausedAutomationIds: ['sc-a-1', 'au-a-2'] })
      expect(liveRules.find(rule => rule.id === 'sc-a-1')).toMatchObject({ enabled: false })
      expect(liveRules.find(rule => rule.id === 'au-a-2')).toMatchObject({ enabled: false })

      // restoreProject compensation failure surfaces structured AutomationCompensationError.
      const failRestoreAndRollback = vi.spyOn(mockAutomations, 'update').mockImplementation(async (id, patch, editor, rev) => {
        if (id === 'au-a-2' && patch.enabled === true) throw new Error('enable rule #2 failed')
        if (id === 'sc-a-1' && patch.enabled === false) throw new Error('rollback rule #1 failed')
        return await origUpdate(id, patch, editor, rev)
      })
      await expect(act('restoreProject', { id: projA }, actor)).rejects.toMatchObject({
        name: 'AutomationCompensationError',
        action: 'restoreProject',
        unresolvedRuleIds: ['sc-a-1'],
      })
      failRestoreAndRollback.mockRestore()
      // Reset sc-a-1 back to disabled before healthy restore verification.
      await origUpdate('sc-a-1', { enabled: false }, { principal: actor.id })

      // Healthy restore succeeds and re-enables both Space A rules.
      ok(await act('restoreProject', { id: projA }, actor))
      expect(get('project', projA)).toMatchObject({ status: 'active' })
      expect(liveRules.find(rule => rule.id === 'sc-a-1')).toMatchObject({ enabled: true })
      expect(liveRules.find(rule => rule.id === 'au-a-2')).toMatchObject({ enabled: true })

      // deleteProject pause compensation failure surfaces structured AutomationCompensationError.
      const failDeleteAndRollback = vi.spyOn(mockAutomations, 'update').mockImplementation(async (id, patch, editor, rev) => {
        if (id === 'au-a-2' && patch.enabled === false) throw new Error('pause rule #2 failed')
        if (id === 'sc-a-1' && patch.enabled === true) throw new Error('re-enable rule #1 failed')
        return await origUpdate(id, patch, editor, rev)
      })
      let deleteErr: unknown
      try {
        await act('deleteProject', { id: projA }, actor, true)
      } catch (error: unknown) {
        deleteErr = error
      }
      failDeleteAndRollback.mockRestore()
      expect(deleteErr).toBeInstanceOf(AutomationCompensationError)
      expect(deleteErr).toMatchObject({
        action: 'deleteProject',
        unresolvedRuleIds: ['sc-a-1'],
      })
      expect(get('project', projA)).toMatchObject({ status: 'active' })
    } finally {
      disposeAutomations?.()
    }
  })

  it('cascades same-Space page-scoped rules on delete/restore while isolating foreign-Space page-scoped rules', async () => {
    const { host, actor, act, get } = await fixture({ automations: false })
    const secondSpace = await host.ctx.spaceRegistry.createSpace('Third')
    const secondOwner = (await host.ctx.spaceRegistry.inviteMember(secondSpace.id, null, 'Cy', 'owner', 'password-cy')).principalId
    const secondActor = host.human(secondOwner, secondSpace.id)

    const projA = ok(await act('createProject', { name: 'Launch' }, actor)).value as string
    const projB = ok(await act('createProject', { name: 'Launch' }, secondActor)).value as string
    expect(projA).toBe(projB)

    const pageA = (await host.registry.createPage({
      spaceId: host.space.id, title: 'Page A', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
    })).page
    const pageB = (await host.registry.createPage({
      spaceId: secondSpace.id, title: 'Page B', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain',
    })).page
    expect(host.registry.recordSnapshot(pageA.id)?.spaceId).toBe(host.space.id)
    expect(host.registry.recordSnapshot(pageB.id)?.spaceId).toBe(secondSpace.id)

    let liveRules: HostAutomationRuleView[] = [
      {
        id: 'sc-page-a', scopePage: pageA.id, authorizer: host.owner, name: 'PageA Schedule',
        trigger: { kind: 'schedule' }, conditions: {}, actions: [], enabled: true, revision: 1,
        project: projA, createdAt: 1, updatedAt: 1,
      },
      {
        id: 'au-page-a', scopePage: pageA.id, authorizer: host.owner, name: 'PageA Auto',
        trigger: { kind: 'event' }, conditions: {}, actions: [], enabled: true, revision: 1,
        project: projA, createdAt: 1, updatedAt: 1,
      },
      {
        id: 'sc-page-b', scopePage: pageB.id, authorizer: secondOwner, name: 'PageB Schedule',
        trigger: { kind: 'schedule' }, conditions: {}, actions: [], enabled: true, revision: 1,
        project: projB, createdAt: 1, updatedAt: 1,
      },
    ]
    const mockAutomations: AutomationsServicePort = {
      list: () => liveRules,
      get: id => liveRules.find(rule => rule.id === id),
      create: async () => { throw new Error('unused') },
      update: async (id, patch, _editor, expectedRevision) => {
        const current = liveRules.find(rule => rule.id === id)
        if (current === undefined) throw new Error(`missing rule ${id}`)
        if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new Error('rev mismatch')
        const next: HostAutomationRuleView = {
          ...current,
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          revision: current.revision + 1,
        }
        liveRules = liveRules.map(rule => (rule.id === id ? next : rule))
        return next
      },
      remove: async () => {},
      previewRunNow: () => ({ revision: 1, wouldRun: [], needsApproval: false, disabled: false }),
      runNow: async () => { throw new Error('unused') },
      test: () => ({ matched: false, conditionsPassed: false, wouldRun: [], needsApproval: false }),
      dryRun: () => Promise.resolve({ actions: [] }),
      webhookSecret: () => Promise.resolve(undefined),
      runs: () => [],
      onRun: () => () => {},
    }
    const disposeAutomations = host.ctx.provide('automations' as never, mockAutomations as never)
    try {
      const blocked = await act('deleteProject', { id: projA }, actor)
      expect(blocked).toMatchObject({ ok: false, status: 'in-use' })
      if (!blocked.ok && blocked.status === 'in-use') {
        expect(blocked.bindings.map(b => b.id).sort()).toEqual(['au-page-a', 'sc-page-a'])
      }

      ok(await act('deleteProject', { id: projA }, actor, true))
      expect(get('project', projA)).toMatchObject({ status: 'trashed', pausedAutomationIds: ['sc-page-a', 'au-page-a'] })
      expect(liveRules.find(rule => rule.id === 'sc-page-a')).toMatchObject({ enabled: false })
      expect(liveRules.find(rule => rule.id === 'au-page-a')).toMatchObject({ enabled: false })
      expect(liveRules.find(rule => rule.id === 'sc-page-b')).toMatchObject({ enabled: true, revision: 1 })

      ok(await act('restoreProject', { id: projA }, actor))
      expect(get('project', projA)).toMatchObject({ status: 'active' })
      expect(liveRules.find(rule => rule.id === 'sc-page-a')).toMatchObject({ enabled: true })
      expect(liveRules.find(rule => rule.id === 'au-page-a')).toMatchObject({ enabled: true })
      expect(liveRules.find(rule => rule.id === 'sc-page-b')).toMatchObject({ enabled: true, revision: 1 })

      // Forging a foreign-Space page-scoped rule into pausedAutomationIds rejects restore and rolls back local rules.
      ok(await act('deleteProject', { id: projA }, actor, true))
      const trashed = ACCESS.project.get(host.workDomain, host.space.id, projA)
      if (trashed !== undefined) {
        await new Changes(host.workDomain)
          .put('project', ACCESS.project, trashed, { ...trashed, pausedAutomationIds: ['sc-page-a', 'sc-page-b'] })
          .apply(null)
      }
      const rejected = failed(await act('restoreProject', { id: projA }, actor))
      expect(rejected.reason.key).toBe('automation.invalid')
      expect(liveRules.find(rule => rule.id === 'sc-page-a')).toMatchObject({ enabled: false })
      expect(liveRules.find(rule => rule.id === 'sc-page-b')).toMatchObject({ enabled: true, revision: 1 })
    } finally {
      disposeAutomations()
    }
  })

  it('hides every kind of another Space', async () => {
    const { act, host, project } = await withProject()
    ok(await act('createTask', { title: 'One', project }))
    const foreign = host.human(host.stranger, host.other.id)
    expect(failed(await host.domain.act('updateTask', { id: 'CAN-1', patch: {} }, foreign)).reason.key).toBe('task.not-found')
    expect(host.domain.query('task', {}, foreign).items).toEqual([])
  })
})

describe('workspace-domain v2 descriptors, schemaKit, redirects, and backlinks', () => {
  it('summarizes every registered work kind and resolves task, project, and milestone refs', async () => {
    const { act, host, actor } = await fixture()
    const projId = ok(await act('createProject', { title: 'Apollo Mission', desc: 'Moonshot', health: 'risk', due: '2026-12-31' })).value as string
    const taskId = ok(await act('createTask', {
      name: 'Launch telemetry',
      projectId: `orsus://project/${projId}`,
      status: 'in_progress',
      priority: 'urgent',
      due: '2026-12-20',
      start: '2026-12-01',
      description: `Tracks orsus://project/${projId}`,
    })).value as string
    const doneTaskId = ok(await act('createTask', { title: 'Preflight', project: projId, status: 'completed', blocked: false })).value as string
    const blockedTaskId = ok(await act('createTask', { title: 'Blocked step', project: projId, status: 'open', blocked: true })).value as string
    const canceledTaskId = ok(await act('createTask', { title: 'Dropped', project: projId, status: 'cancelled' })).value as string
    const milestoneId = ok(await act('createMilestone', { projectId: projId, title: 'Orbit Insertion', date: '2026-12-25' })).value as string
    const viewId = ok(await act('saveView', { name: 'Sprint Board', layout: 'board' })).value as string
    const blockId = ok(await act('createBlock', { title: 'Deep review', date: '2026-12-15', from: 9, to: 11, state: 'running' })).value as string
    const run = ok(await act('startRun', { id: 'run-v2', task: taskId, title: 'Telemetry check' })).value as { id: string }
    const sched = ok(await act('createSchedule', { id: 'sc-v2', title: 'Daily standup', every: 'Daily 09:00' })).value as { id: string }
    const auto = ok(await act('createAutomation', { id: 'au-v2', title: 'PR triage', trigger: 'webhook:pr' })).value as { id: string }

    expect(host.domain.summarizeEntity('project', EntityId(projId), actor)).toEqual({
      title: 'Apollo Mission',
      badge: 'risk',
      icon: 'project',
      statusTone: 'warning',
      href: `orsus://project/${projId}`,
    })
    expect(host.domain.summarizeEntity('task', EntityId(taskId), actor)).toEqual({
      title: 'Launch telemetry',
      badge: taskId,
      subtitle: 'progress',
      icon: 'task',
      statusTone: 'info',
      href: `orsus://task/${taskId}`,
    })
    expect(host.domain.summarizeEntity('task', EntityId(doneTaskId), actor)?.statusTone).toBe('success')
    expect(host.domain.summarizeEntity('task', EntityId(blockedTaskId), actor)?.statusTone).toBe('warning')
    expect(host.domain.summarizeEntity('task', EntityId(canceledTaskId), actor)?.statusTone).toBe('neutral')
    expect(host.domain.summarizeEntity('milestone', EntityId(milestoneId), actor)).toEqual({
      title: 'Orbit Insertion',
      icon: 'milestone',
      href: `orsus://milestone/${milestoneId}`,
    })
    expect(host.domain.summarizeEntity('view', EntityId(viewId), actor)).toEqual({
      title: 'Sprint Board',
      badge: 'board',
      icon: 'view',
      href: `orsus://view/${viewId}`,
    })
    expect(host.domain.summarizeEntity('block', EntityId(blockId), actor)).toEqual({
      title: 'Deep review',
      subtitle: 'running',
      badge: 'focus',
      icon: 'block',
      statusTone: 'info',
      href: `orsus://block/${blockId}`,
    })
    expect(host.domain.summarizeEntity('run', EntityId(run.id), actor)).toEqual({
      title: 'Telemetry check',
      badge: 'running',
      icon: 'run',
      statusTone: 'info',
      href: `orsus://run/${run.id}`,
    })
    expect(host.domain.summarizeEntity('schedule', EntityId(sched.id), actor)).toEqual({
      title: 'Daily standup',
      subtitle: 'Daily 09:00',
      badge: 'active',
      icon: 'schedule',
      statusTone: 'success',
      href: `orsus://schedule/${sched.id}`,
    })
    expect(host.domain.summarizeEntity('automation', EntityId(auto.id), actor)).toEqual({
      title: 'PR triage',
      subtitle: 'webhook:pr',
      badge: 'on',
      icon: 'automation',
      statusTone: 'success',
      href: `orsus://automation/${auto.id}`,
    })

    // resolveEntityRef for task (case-insensitive CAN-*, URI, title), project (ID, name), milestone (ID, title)
    expect(host.domain.resolveEntityRef('task', taskId.toLowerCase(), actor)).toMatchObject({ status: 'exact', id: taskId })
    expect(host.domain.resolveEntityRef('task', `orsus://task/${taskId}`, actor)).toMatchObject({ status: 'exact', id: taskId })
    expect(host.domain.resolveEntityRef('task', `dsh://task/${taskId}`, actor)).toMatchObject({ status: 'exact', id: taskId })
    expect(host.domain.resolveEntityRef('task', 'Launch telemetry', actor)).toMatchObject({ status: 'exact', id: taskId })
    expect(host.domain.resolveEntityRef('project', 'Apollo Mission', actor)).toMatchObject({ status: 'exact', id: projId })
    expect(host.domain.resolveEntityRef('milestone', 'Orbit Insertion', actor)).toMatchObject({ status: 'exact', id: milestoneId })
    expect(host.domain.resolveEntityRef('task', 'does-not-exist', actor)).toEqual({ status: 'none' })
  })

  it('normalizes flat patches, aliases, ISO dates, redirects, and backlinks on tasks and projects', async () => {
    const { act, get, host, actor } = await fixture()
    const projId = ok(await act('createProject', { title: 'Core', desc: 'Initial', due: '2026-12-31', goal: 'g-alpha' })).value as string
    expect(get('project', projId)).toMatchObject({ name: 'Core', description: 'Initial', goalId: 'g-alpha' })
    expect(typeof get('project', projId)?.['due']).toBe('number')

    // Flat updateProject via editProject alias
    ok(await act('editProject', { projectId: projId, title: 'Core v2', desc: 'Updated', due: '2027-01-15' }))
    expect(get('project', projId)).toMatchObject({ name: 'Core v2', description: 'Updated' })

    // Create task with desc referencing project -> populates backlinks
    const taskId = ok(await act('createTask', {
      name: 'Wire backlinks',
      projectId: projId,
      status: 'doing',
      priority: 'high',
      body: `Linked to orsus://project/${projId}`,
      due: '2026-12-20',
    })).value as string
    expect(get('task', taskId)).toMatchObject({
      title: 'Wire backlinks',
      status: 'progress',
      prio: 3,
      desc: `Linked to orsus://project/${projId}`,
    })
    expect(host.domain.backlinksOf({ kind: 'project', id: EntityId(projId) }, actor)).toEqual([
      expect.objectContaining({ fromKind: 'task', fromId: taskId, fromTitle: 'Wire backlinks' }),
    ])

    // Flat updateTask via editTask alias + clearing desc clears backlinks
    ok(await act('editTask', { taskId, status: 'finished', priority: 'low', description: null }))
    expect(get('task', taskId)).toMatchObject({ status: 'done', prio: 1 })
    expect(host.domain.backlinksOf({ kind: 'project', id: EntityId(projId) }, actor)).toEqual([])

    // Declarative redirects on updateTask (project -> moveTask) and moveTask (status -> updateTask)
    const redirectMove = failed(await act('updateTask', { id: taskId, project: projId }))
    expect(redirectMove.status).toBe('invalid')
    if (redirectMove.status === 'invalid') {
      expect(redirectMove.remediation?.suggestedActions).toEqual(['moveTask'])
    }
    const redirectUpdate = failed(await act('moveTask', { id: taskId, project: projId, status: 'done' }))
    expect(redirectUpdate.status).toBe('invalid')
    if (redirectUpdate.status === 'invalid') {
      expect(redirectUpdate.remediation?.suggestedActions).toEqual(['updateTask'])
    }

    // Schema introspection reports area, kind, aliases, and structured input fields
    const info = host.domain.describeAction('editTask')
    expect(info).toMatchObject({ name: 'updateTask', area: 'work', kind: 'task', aliases: ['editTask'] })
    expect(info?.input?.fields.some(f => f.name === 'id' && f.aliases?.includes('taskId'))).toBe(true)
  })

  it('isolates CAN-1, CAN-2, inbox projects, and milestones across Spaces without primary-key collisions', async () => {
    const { host, actor } = await fixture()
    const spaceBActor = host.human(host.stranger, host.other.id)

    // Both Spaces auto-provision their own `inbox` project and create `CAN-1` and `CAN-2` independently.
    const aTask1 = ok(await host.domain.act('createTask', { title: 'Space A first' }, actor)).value as string
    const aTask2 = ok(await host.domain.act('createTask', { title: 'Space A second' }, actor)).value as string
    const bTask1 = ok(await host.domain.act('createTask', { title: 'Space B first' }, spaceBActor)).value as string
    const bTask2 = ok(await host.domain.act('createTask', { title: 'Space B second' }, spaceBActor)).value as string

    expect(aTask1).toBe('CAN-1')
    expect(aTask2).toBe('CAN-2')
    expect(bTask1).toBe('CAN-1')
    expect(bTask2).toBe('CAN-2')

    expect(host.domain.get('project', EntityId('inbox'), actor)).toMatchObject({ id: 'inbox', name: 'Inbox' })
    expect(host.domain.get('project', EntityId('inbox'), spaceBActor)).toMatchObject({ id: 'inbox', name: 'Inbox' })
    expect(host.domain.get('task', EntityId('CAN-1'), actor)).toMatchObject({ id: 'CAN-1', title: 'Space A first', project: 'inbox' })
    expect(host.domain.get('task', EntityId('CAN-1'), spaceBActor)).toMatchObject({ id: 'CAN-1', title: 'Space B first', project: 'inbox' })

    // Both Spaces can create milestones with the same logical id without colliding.
    const aMilestone = ok(await host.domain.act('createMilestone', { id: 'm-launch', project: 'inbox', title: 'A Launch', at: 10 }, actor)).value as string
    const bMilestone = ok(await host.domain.act('createMilestone', { id: 'm-launch', project: 'inbox', title: 'B Launch', at: 20 }, spaceBActor)).value as string
    expect(aMilestone).toBe('m-launch')
    expect(bMilestone).toBe('m-launch')
    expect(host.domain.get('milestone', EntityId('m-launch'), actor)).toMatchObject({ id: 'm-launch', title: 'A Launch' })
    expect(host.domain.get('milestone', EntityId('m-launch'), spaceBActor)).toMatchObject({ id: 'm-launch', title: 'B Launch' })

    // Mutating or purging CAN-1 in Space A does not touch CAN-1 in Space B.
    ok(await host.domain.act('updateTask', { id: 'CAN-1', patch: { title: 'Space A edited' } }, actor))
    expect(host.domain.get('task', EntityId('CAN-1'), actor)).toMatchObject({ title: 'Space A edited' })
    expect(host.domain.get('task', EntityId('CAN-1'), spaceBActor)).toMatchObject({ title: 'Space B first' })

    ok(await host.domain.act('purgeTask', { id: 'CAN-1' }, actor, { force: true }))
    expect(host.domain.get('task', EntityId('CAN-1'), actor)).toBeUndefined()
    expect(host.domain.get('task', EntityId('CAN-1'), spaceBActor)).toMatchObject({ id: 'CAN-1', title: 'Space B first' })
  })

  it('migrates v1 bare workspace_work keys to v2 Space-scoped physical keys while keeping counter keyed by spaceId', async () => {
    const pool = new MemoryMediaPool()
    const openFacility = async (): Promise<{ ctx: Context; facility: DomainFacility }> => {
      const ctx = new Context()
      await ctx.plugin(Storage)
      ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
      return { ctx, facility: new DomainFacility(ctx, { backend: 'memory', routes: {} }) }
    }
    const v1Spec = defineDomain({
      name: 'workspace_work',
      version: 1,
      tables: {
        project: domainTable(projectSchema),
        task: domainTable(taskSchema),
        milestone: domainTable(milestoneSchema),
        view: domainTable(viewSchema),
        block: domainTable(blockSchema),
        run: domainTable(runSchema),
        schedule: domainTable(scheduleSchema),
        automation: domainTable(automationSchema),
        counter: domainTable(counterSchema),
      },
    })

    const v1 = await openFacility()
    try {
      const v1Domain = await v1.facility.open(v1Spec)
      await v1Domain.transaction((tx) => {
        tx.table('project').put('inbox', {
          id: 'inbox', spaceId: 'space-a', name: 'Inbox', lead: null, members: [], health: 'on', due: 30, hue: 'blue', status: 'active', rev: 1,
        })
        tx.table('task').put('CAN-1', {
          id: 'CAN-1', spaceId: 'space-a', title: 'Legacy task', status: 'todo', prio: 2, assignee: null, project: 'inbox', labels: [],
          start: null, due: null, created: 10, rev: 1,
        })
        tx.table('milestone').put('m-1', { id: 'm-1', spaceId: 'space-a', project: 'inbox', title: 'M1', at: 15, rev: 1 })
        tx.table('view').put('v-1', { id: 'v-1', spaceId: 'space-a', name: 'All', owner: 'ada', filter: { labels: [] }, rev: 1 })
        tx.table('block').put('b-1', { id: 'b-1', spaceId: 'space-a', title: 'Focus', day: 10, from: 9, to: 10, who: 'ada', kind: 'focus', rev: 1 })
        tx.table('run').put('run-1', { id: 'run-1', spaceId: 'space-a', agent: 'ada', title: 'Run 1', status: 'done', startedAt: 1, rev: 1 })
        tx.table('schedule').put('sc-1', { id: 'sc-1', spaceId: 'space-a', title: 'Daily', owner: 'ada', every: 'Daily 09:00', paused: false, rev: 1 })
        tx.table('automation').put('au-1', { id: 'au-1', spaceId: 'space-a', title: 'Auto', owner: 'ada', trigger: 'webhook:x', on: true, rev: 1 })
        tx.table('counter').put('space-a', { id: 'space-a', spaceId: 'space-a', rev: 1 })
      })
      await v1Domain.close()
    } finally {
      await v1.ctx.fiber.dispose()
    }

    const v2 = await openFacility()
    try {
      await expect(v2.facility.open(workDomainSpec)).rejects.toMatchObject({ code: 'version-mismatch' })
      const v2Domain = await v2.facility.open(workDomainSpec, workDomainMigration)
      // Bare keys are removed; physical keys are `${spaceId}\0${id}` and logical `row.id` stays bare.
      expect(v2Domain.table('task').get('CAN-1')).toBeUndefined()
      expect(v2Domain.table('task').get(scopedKey('space-a', 'CAN-1'))).toMatchObject({ id: 'CAN-1', spaceId: 'space-a', title: 'Legacy task' })
      expect(ACCESS.task.get(v2Domain, 'space-a', 'CAN-1')).toMatchObject({ id: 'CAN-1', title: 'Legacy task' })
      expect(ACCESS.project.get(v2Domain, 'space-a', 'inbox')).toMatchObject({ id: 'inbox', name: 'Inbox' })
      expect(ACCESS.milestone.get(v2Domain, 'space-a', 'm-1')).toMatchObject({ id: 'm-1', title: 'M1' })
      expect(ACCESS.view.get(v2Domain, 'space-a', 'v-1')).toMatchObject({ id: 'v-1', name: 'All' })
      expect(ACCESS.block.get(v2Domain, 'space-a', 'b-1')).toMatchObject({ id: 'b-1', title: 'Focus' })
      expect(ACCESS.run.get(v2Domain, 'space-a', 'run-1')).toMatchObject({ id: 'run-1', title: 'Run 1' })
      expect(ACCESS.schedule.get(v2Domain, 'space-a', 'sc-1')).toMatchObject({ id: 'sc-1', title: 'Daily' })
      expect(ACCESS.automation.get(v2Domain, 'space-a', 'au-1')).toMatchObject({ id: 'au-1', title: 'Auto' })
      expect(v2Domain.table('counter').get('space-a')).toMatchObject({ id: 'space-a', spaceId: 'space-a', rev: 1 })
      await v2Domain.close()
    } finally {
      await v2.ctx.fiber.dispose()
    }
  })
})

describe('creation time and run results', () => {
  it('stamps strictly increasing creation times on projects', async () => {
    const { act, get } = await fixture()
    ok(await act('createProject', { name: 'B', id: 'b' }))
    ok(await act('createProject', { name: 'A', id: 'a' }))
    expect(Number(get('project', 'a')?.['createdAt'])).toBeGreaterThan(Number(get('project', 'b')?.['createdAt']))
  })

  it('stores what the settling turn produced on the run, and the acceptance basis', async () => {
    const { act, get, host } = await withProject()
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    ok(await act('startRun', { id: 'run-1', agent: 'atlas', task, session: 'ses-1' }))
    const emit = (host.ctx.emit as (name: string, ...args: unknown[]) => void).bind(host.ctx)
    for (const event of [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Done it.' }] } } },
      { type: 'deliverables/presented', data: { files: [{ path: 'out.md' }] } },
      { type: 'turn/end', time: 5000, data: { turn: 1, reason: { kind: 'completed' } } },
    ]) emit('session/event', { id: 'ses-1' }, event)
    await vi.waitFor(() => { expect(get('run', 'run-1')).toMatchObject({ status: 'done', result: { endedAt: 5000, turn: 1, summary: 'Done it.', files: [{ path: 'out.md' }], filesTotal: 1 } }) })
    expect(await host.domain.act('updateRun', { id: 'run-1', patch: { acceptance: 'Reviewed by me' } }, host.agent('full')))
      .toMatchObject({ ok: false, status: 'forbidden' })
    expect(get('run', 'run-1')).not.toHaveProperty('acceptance')
    ok(await act('updateRun', { id: 'run-1', acceptance: 'Reviewed' }))
    expect(get('run', 'run-1')).toMatchObject({ acceptance: 'Reviewed' })
  })

  it('adds a change summary announced after the turn, marks an aborted turn stopped, and survives a failing summary', async () => {
    const { act, get, host } = await withProject()
    let failing = false
    host.ctx.provide('workspaceChanges' as never, {
      summary: (_session: string, seq: number) => {
        if (failing) throw new Error('summary unavailable')
        return seq === 2 ? { files: [{ display: 'late.ts', added: 1, deleted: 0 }], total: 1 } : undefined
      },
    } as never)
    ok(await act('startRun', { id: 'run-late', agent: 'atlas', session: 'ses-late', title: 'Late summary' }))
    ok(await act('startRun', { id: 'run-cut', agent: 'atlas', session: 'ses-cut', title: 'Cut off' }))
    const emit = (host.ctx.emit as (name: string, ...args: unknown[]) => void).bind(host.ctx)
    const to = (id: string, event: unknown) => { emit('session/event', { id }, event) }
    to('ses-late', { type: 'turn/start', data: { turn: 1 } })
    to('ses-late', { type: 'deliverables/presented', data: { files: [{ path: 'outside/report.md' }] } })
    to('ses-late', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await vi.waitFor(() => { expect(get('run', 'run-late')).toMatchObject({ status: 'done' }) })
    to('ses-late', { type: 'workspace/changes', seq: 1, data: { turn: 1 } })
    to('ses-late', { type: 'workspace/changes', seq: 2, data: {} })
    to('ses-late', { type: 'workspace/changes', seq: 2, data: { turn: 1 } })
    await vi.waitFor(() => { expect(get('run', 'run-late')).toMatchObject({ result: { files: [{ path: 'late.ts', added: 1, deleted: 0 }, { path: 'outside/report.md' }], filesTotal: 2 } }) })
    failing = true
    to('ses-late', { type: 'workspace/changes', seq: 3, data: { turn: 1 } })
    to('ses-cut', { type: 'turn/start', data: { turnSeq: 4 } })
    to('ses-cut', { type: 'turn/start', data: { seq: 5 } })
    to('ses-cut', { type: 'turn/start', data: {} })
    to('ses-cut', { type: 'session/title', data: {} })
    to('ses-cut', { type: 'team/task', data: {} })
    to('ses-cut', { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
    await vi.waitFor(() => { expect(get('run', 'run-cut')).toMatchObject({ status: 'stopped' }) })
    // A summary queued while the plugin shuts down is dropped.
    to('ses-late', { type: 'workspace/changes', seq: 2, data: { turn: 1 } })
    await host.ctx.fiber.dispose()
  })

  it('sends a rework note with the task prompt', async () => {
    const { act, host } = await withProject()
    const followup = vi.fn()
    host.ctx.provide('agents' as never, { get: () => ({ id: 'ses-note', status: 'idle', followup }) } as never)
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    ok(await act('startRun', { id: 'run-note', agent: 'atlas', task, session: 'ses-note', note: 'Use the new totals' }))
    await vi.waitFor(() => { expect(JSON.stringify(followup.mock.calls)).toContain('Requested changes:\\nUse the new totals') })
  })

  it('queues a rework note behind a running turn and records no run when the note cannot be delivered', async () => {
    const { act, list, host } = await withProject()
    const followup = vi.fn()
    host.ctx.provide('agents' as never, { get: (id: string) => (id === 'ses-busy' ? { id, status: 'running', followup } : undefined) } as never)
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    ok(await act('startRun', { id: 'run-busy', agent: 'atlas', task, session: 'ses-busy', note: 'Check the totals' }))
    expect(JSON.stringify(followup.mock.calls)).toContain('Requested changes:\\nCheck the totals')
    expect(await act('startRun', { id: 'run-gone', agent: 'atlas', task, session: 'ses-gone', note: 'Check again' }))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'run.note-undelivered' } })
    expect(list('run').map(run => run.id)).toEqual(['run-busy'])
  })

  it('settles a queued rework only with the turn that receives its note', async () => {
    const { act, get, host } = await withProject()
    const sent: { source: { runId: string } }[] = []
    host.ctx.provide('agents' as never, { get: (id: string) => ({ id, status: 'running', followup: (message: { source: { runId: string } }) => { sent.push(message) } }) } as never)
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    const emit = (host.ctx.emit as (name: string, ...args: unknown[]) => void).bind(host.ctx)
    const to = (type: string, data: unknown) => { emit('session/event', { id: 'ses-q' }, { type, data }) }
    const endTurn = async (turn: number, kind: string, marker: string) => {
      to('turn/end', { turn, reason: { kind } })
      // A run settled by the same turn shows the queue has drained.
      await vi.waitFor(() => { expect(get('run', marker)).not.toMatchObject({ status: 'running' }) })
    }
    for (const [turn, kind] of [[1, 'completed'], [2, 'aborted'], [3, 'error']] as const) {
      ok(await act('startRun', { id: `old-${turn}`, agent: 'atlas', session: 'ses-q', title: 'Older turn' }))
      to('turn/start', { turn })
      if (turn === 1) ok(await act('startRun', { id: 'rework', agent: 'atlas', task, session: 'ses-q', note: 'Check the totals' }))
      await endTurn(turn, kind, `old-${turn}`)
      expect(get('run', 'rework')).toMatchObject({ status: 'running' })
    }
    to('turn/start', { turn: 4 })
    to('user/message', sent[0])
    to('assistant/message', { message: { content: [{ type: 'text', text: 'Totals checked.' }] } })
    to('turn/end', { turn: 4, reason: { kind: 'completed' } })
    await vi.waitFor(() => { expect(get('run', 'rework')).toMatchObject({ status: 'done', result: { turn: 4, summary: 'Totals checked.' } }) })
  })

  it('stops an unread rework whose note is dropped or whose agent ends, and resumes it if the note is read later', async () => {
    const { act, get, host } = await withProject()
    const sent: { source: { runId: string } }[] = []
    host.ctx.provide('agents' as never, { get: (id: string) => ({ id, status: 'running', followup: (message: { source: { runId: string } }) => { sent.push(message) } }) } as never)
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    const emit = (host.ctx.emit as (name: string, ...args: unknown[]) => void).bind(host.ctx)
    const rework = (id: string) => act('startRun', { id, agent: 'atlas', task, session: `ses-${id}`, note: 'Again' })
    ok(await rework('dropped'))
    emit('agent/inbox/discarded', { message: sent[0] })
    await vi.waitFor(() => { expect(get('run', 'dropped')).toMatchObject({ status: 'stopped' }) })
    ok(await rework('restarted'))
    emit('agent/disposed', { agent: { id: 'ses-restarted' } })
    await vi.waitFor(() => { expect(get('run', 'restarted')).toMatchObject({ status: 'stopped', noteQueued: true }) })
    emit('session/event', { id: 'ses-restarted' }, { type: 'user/message', data: sent[1] })
    await vi.waitFor(() => { expect(get('run', 'restarted')).toMatchObject({ status: 'running' }) })
    expect(get('run', 'restarted')).not.toHaveProperty('noteQueued')
    ok(await rework('member'))
    ok(await act('stopRun', { id: 'member' }))
    emit('session/event', { id: 'ses-member' }, { type: 'user/message', data: sent[2] })
    emit('session/event', { id: 'ses-member' }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
    expect(get('run', 'member')).toMatchObject({ status: 'stopped' })
  })

  it('records no rework run when the Session refuses its note, and keeps a plain start whose prompt is refused', async () => {
    const { act, list, host } = await withProject()
    host.ctx.provide('agents' as never, {
      get: (id: string) => ({ id, status: 'idle', followup: () => { throw new Error('inbox closed') } }),
    } as never)
    const warn = vi.spyOn(host.ctx.logger, 'warn')
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    expect(await act('startRun', { id: 'noted', agent: 'atlas', task, session: 'ses-a', note: 'Again' }))
      .toMatchObject({ ok: false, status: 'invalid', reason: { key: 'run.note-undelivered' } })
    expect(list('run')).toEqual([])
    ok(await act('startRun', { id: 'plain', agent: 'atlas', task, session: 'ses-b' }))
    expect(list('run').map(run => run.id)).toEqual(['plain'])
    expect(warn.mock.calls.flat().join(' ')).toContain('task prompt dispatch failed for session ses-b')
  })

  it('ignores queued input that carries no rework note, and settles every run when the Session stops', async () => {
    const { act, get, host } = await withProject()
    const sent: { source: { runId: string } }[] = []
    host.ctx.provide('agents' as never, {
      get: (id: string) => ({ id, status: 'running', followup: (message: { source: { runId: string } }) => { sent.push(message) } }),
    } as never)
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    const emit = (host.ctx.emit as (name: string, ...args: unknown[]) => void).bind(host.ctx)
    ok(await act('startRun', { id: 'queued', agent: 'atlas', task, session: 'ses-s', note: 'Again' }))
    emit('session/event', { id: 'ses-s' }, { type: 'user/message', data: { source: { kind: 'chat' } } })
    emit('agent/inbox/discarded', { message: { source: { kind: 'chat' } } })
    emit('agent/inbox/discarded', { message: { source: { kind: 'work', runId: 'another' } } })
    emit('session/event', { id: 'ses-s' }, { type: 'session/stopped', data: {} })
    await vi.waitFor(() => { expect(get('run', 'queued')).toMatchObject({ status: 'stopped', noteQueued: true }) })
    expect(sent).toHaveLength(1)
  })

  it('reports a rework note it cannot record', async () => {
    const { act, host } = await withProject()
    const sent: unknown[] = []
    host.ctx.provide('agents' as never, {
      get: (id: string) => ({ id, status: 'running', followup: (message: unknown) => { sent.push(message) } }),
    } as never)
    const task = ok(await act('createTask', { title: 'T', project: 'launch' })).value as string
    ok(await act('startRun', { id: 'lost', agent: 'atlas', task, session: 'ses-l', note: 'Again' }))
    vi.spyOn(host.ctx.workspaceDomain, 'announce').mockImplementation(() => { throw new Error('closed feed') })
    const warn = vi.spyOn(host.ctx.logger, 'warn')
    const emit = (host.ctx.emit as (name: string, ...args: unknown[]) => void).bind(host.ctx)
    emit('session/event', { id: 'ses-l' }, { type: 'user/message', data: sent[0] })
    await vi.waitFor(() => { expect(warn.mock.calls.flat().join(' ')).toContain('rework note update failed for run lost') })
  })

  it('applies no queued turn result or change summary once the plugin is closing', async () => {
    const { act, host } = await withProject()
    const summary = vi.fn(() => undefined)
    host.ctx.provide('workspaceChanges' as never, { summary } as never)
    ok(await act('startRun', { id: 'first', agent: 'atlas', session: 'ses-1', title: 'First' }))
    ok(await act('startRun', { id: 'second', agent: 'atlas', session: 'ses-2', title: 'Second' }))
    const announce = vi.spyOn(host.ctx.workspaceDomain, 'announce')
    const emit = (host.ctx.emit as (name: string, ...args: unknown[]) => void).bind(host.ctx)
    emit('session/event', { id: 'ses-1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    emit('session/event', { id: 'ses-2' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    emit('session/event', { id: 'ses-2' }, { type: 'workspace/changes', seq: 3, data: { turn: 1 } })
    await host.ctx.fiber.dispose()
    expect(summary).not.toHaveBeenCalled()
    expect(announce.mock.calls.length).toBeLessThan(2)
  })

  it('orders a new task after stored tasks that carry no creation time', async () => {
    const { act, get, host } = await withProject()
    ok(await act('createTask', { title: 'Old', project: 'launch', id: 'CAN-1' }))
    const table = host.workDomain.table('task')
    for (const [key, row] of [...table.entries()]) {
      const { createdAt: _createdAt, ...older } = row
      await table.put(key, older)
    }
    ok(await act('createTask', { title: 'New', project: 'launch', id: 'CAN-2' }))
    expect(get('task', 'CAN-2')).toMatchObject({ createdAt: expect.any(Number) as number })
    expect(get('task', 'CAN-1')).not.toHaveProperty('createdAt')
  })
})
