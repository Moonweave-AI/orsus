/** Regression tests for S2 work task/project fixes: caller origin, actor normalization, dynamic blocked, and goal sync. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { computeTaskBlocked, normalizeLegacyTaskActors, reconcileProjectGoalLinks } from '../src/index.ts'
import { workDomainSpec } from '../src/schema.ts'
import { ACCESS, rewriteBySpace } from '../src/kernel.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

async function fixture() {
  const host = await setup()
  hosts.push(host)
  const actor = host.human(host.owner)
  const act = (name: string, input: unknown, as = actor) => host.domain.act(name, input, as)
  const get = (kind: string, id: string) => host.domain.get(kind, EntityId(id), actor)
  return { host, actor, act, get }
}

async function openIsolatedWorkDomain() {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  const workDomain = await facility.open(workDomainSpec)
  return { ctx, workDomain }
}

describe('S2 work fixes', () => {
  it('recomputes blocked dynamically on task completion, cancellation, and deletion', async () => {
    const { act, get } = await fixture()
    ok(await act('createProject', { name: 'Alpha', id: 'alpha' }))
    const blockerId = ok(await act('createTask', { title: 'Blocker', project: 'alpha' })).value as string
    const childId = ok(await act('createTask', {
      title: 'Blocked child',
      project: 'alpha',
      blockedBy: [blockerId],
    })).value as string

    expect(get('task', childId)?.['blocked']).toBe(true)

    // Completing blocker automatically unblocks downstream child
    ok(await act('updateTask', { id: blockerId, patch: { status: 'done' } }))
    expect(get('task', childId)?.['blocked']).toBe(false)

    // Reopening blocker re-blocks active child
    ok(await act('updateTask', { id: blockerId, patch: { status: 'in_progress' } }))
    expect(get('task', childId)?.['blocked']).toBe(true)

    // Completing the child itself clears its blocked state even while blocker is open
    ok(await act('updateTask', { id: childId, patch: { status: 'done' } }))
    expect(get('task', childId)?.['blocked']).toBe(false)

    // Canceling a blocker unblocks a fresh active child
    const secondChildId = ok(await act('createTask', {
      title: 'Second child',
      project: 'alpha',
      blockedBy: [blockerId],
    })).value as string
    expect(get('task', secondChildId)?.['blocked']).toBe(true)
    ok(await act('cancelTask', { id: blockerId }))
    expect(get('task', secondChildId)?.['blocked']).toBe(false)

    // Deleting a live blocker also unblocks downstream child
    const liveBlockerId = ok(await act('createTask', { title: 'Live blocker', project: 'alpha' })).value as string
    const thirdChildId = ok(await act('createTask', {
      title: 'Third child',
      project: 'alpha',
      blockedBy: [liveBlockerId],
    })).value as string
    expect(get('task', thirdChildId)?.['blocked']).toBe(true)
    ok(await act('deleteTask', { id: liveBlockerId }))
    expect(get('task', thirdChildId)?.['blocked']).toBe(false)
  })

  it('counts a dependency recorded without the mark only once a blocker closes and reopens or a link is edited', async () => {
    const { act, get } = await fixture()
    ok(await act('createProject', { name: 'Alpha', id: 'alpha' }))
    ok(await act('createTask', { id: 'CAN-1', title: 'Blocker', project: 'alpha' }))
    ok(await act('createTask', { id: 'CAN-2', title: 'Planned after it', project: 'alpha', blockedBy: ['CAN-1'], blocked: false }))

    ok(await act('updateTask', { id: 'CAN-2', patch: { title: 'Renamed' } }))
    ok(await act('updateTask', { id: 'CAN-1', patch: { status: 'review' } }))
    expect(get('task', 'CAN-2')?.['blocked']).toBe(false)

    ok(await act('updateTask', { id: 'CAN-2', patch: { blocked: true } }))
    expect(get('task', 'CAN-2')?.['blocked']).toBe(true)
    ok(await act('updateTask', { id: 'CAN-2', patch: { blockedBy: ['CAN-1'], blocked: false } }))
    expect(get('task', 'CAN-2')?.['blocked']).toBe(false)
    ok(await act('updateTask', { id: 'CAN-2', patch: { blockedBy: ['CAN-1'] } }))
    expect(get('task', 'CAN-2')?.['blocked']).toBe(true)

    // A hand-set mark without any link stays through later edits.
    ok(await act('createTask', { id: 'CAN-3', title: 'Waiting on an audit', project: 'alpha', blocked: true }))
    ok(await act('updateTask', { id: 'CAN-3', patch: { title: 'Audit' } }))
    expect(get('task', 'CAN-3')?.['blocked']).toBe(true)

    // Removing a finished blocker leaves an unmarked dependent unmarked.
    ok(await act('createTask', { id: 'CAN-4', title: 'Finished', project: 'alpha', status: 'done' }))
    ok(await act('createTask', { id: 'CAN-5', title: 'Follower', project: 'alpha', blockedBy: ['CAN-4', 'CAN-1'], blocked: false }))
    ok(await act('deleteTask', { id: 'CAN-4' }))
    expect(get('task', 'CAN-5')).toMatchObject({ blocked: false, blockedBy: ['CAN-1'] })
  })

  it('normalizes display-name assignee/by on write and via startup migration', async () => {
    const { host, actor, act, get } = await fixture()
    ok(await act('createProject', { name: 'Norm', id: 'norm' }))

    // Add a Space member with display name "test role B"
    const invited = await host.registry.inviteMember(actor.spaceId, host.owner, 'test role B', 'member', 'pw-role-b')
    const personId = invited.principalId

    const taskId = ok(await act('createTask', {
      title: 'Legacy display name',
      project: 'norm',
      assignee: 'test role B',
      by: 'test role B',
    })).value as string
    const created = get('task', taskId)
    expect(created?.['assignee']).toBe(personId)
    expect(created?.['by']).toBe(personId)

    // Verify idempotent startup migration normalizes raw display names in stored task rows
    const { ctx: memCtx, workDomain } = await openIsolatedWorkDomain()
    try {
      await workDomain.transaction((tx) => {
        scopedTxTable(tx.table('task'), actor.spaceId).put('CAN-6', {
          id: 'CAN-6',
          spaceId: actor.spaceId,
          rev: 1,
          title: 'Legacy row',
          project: 'norm',
          status: 'todo',
          prio: 2,
          assignee: 'test role B',
          by: 'test role B',
          labels: [],
          start: null,
          due: null,
          created: 1,
        } as never)
      })
      const fixed = await normalizeLegacyTaskActors(
        { announce: () => undefined } as never,
        workDomain,
        (spaceId, raw) => (spaceId === actor.spaceId && raw === 'test role B' ? personId : raw),
      )
      expect(fixed).toBe(1)
      const normalized = workDomain.table('task').get(`${actor.spaceId}\0CAN-6`)
      expect(normalized?.assignee).toBe(personId)
      expect(normalized?.by).toBe(personId)
    } finally {
      await memCtx.fiber.dispose()
    }
  })

  it('reconciles migrated objective->project links and unlinks migrated goals on updateProject(goalId: null)', async () => {
    const { host, actor, act, get } = await fixture()
    ok(await act('createProject', { name: 'Orsus', id: 'orsus' }))
    const objectiveProjects = new Map<string, string[]>([['goal-migrated', ['orsus']]])
    const unlinked: Array<{ readonly id: string; readonly project: string }> = []
    const linked: Array<{ readonly id: string; readonly project: string }> = []
    const mockObjectives = {
      objectives: () => [...objectiveProjects.entries()].map(([id, projects]) => ({ id, projects })),
      get: (id: string) => objectiveProjects.has(id) ? { id, projects: objectiveProjects.get(id) ?? [] } : undefined,
      linkProject: async (id: string, project: string) => {
        linked.push({ id, project })
        const list = objectiveProjects.get(id) ?? []
        if (!list.includes(project)) objectiveProjects.set(id, [...list, project])
      },
      unlinkProject: async (id: string, project: string) => {
        unlinked.push({ id, project })
        objectiveProjects.set(id, (objectiveProjects.get(id) ?? []).filter(p => p !== project))
      },
    }
    host.ctx.provide('objectives' as never, mockObjectives as never)
    // Wait a tick for ctx.inject(['objectives']) startup reconciliation to finish
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(get('project', 'orsus')?.['goalId']).toBe('goal-migrated')

    // Verify updateProject({ goalId: null }) unlinks migrated objective
    ok(await act('updateProject', { id: 'orsus', patch: { goalId: null } }))
    expect(unlinked).toContainEqual({ id: 'goal-migrated', project: 'orsus' })
    expect(objectiveProjects.get('goal-migrated')).toEqual([])
    expect(linked).toEqual([])
    expect(get('project', 'orsus')?.['goalId']).toBeNull()

    // Verify startup reconciliation stamps goalId onto migrated project rows even without objective.spaceId
    const { ctx: memCtx, workDomain } = await openIsolatedWorkDomain()
    try {
      await workDomain.transaction((tx) => {
        scopedTxTable(tx.table('project'), actor.spaceId).put('orsus', {
          id: 'orsus',
          spaceId: actor.spaceId,
          rev: 1,
          name: 'Orsus',
          lead: null,
          members: [],
          health: 'on',
          due: null,
          hue: 'var(--dsw-cat-violet)',
          status: 'active',
        } as never)
      })
      const announced: unknown[] = []
      const reconciled = await reconcileProjectGoalLinks(
        { announce: (_spaceId: string, patches: unknown[]) => { announced.push(...patches) } } as never,
        workDomain,
        { objectives: () => [{ id: 'goal-migrated', projects: ['orsus'] }] },
      )
      expect(reconciled).toBe(1)
      expect(workDomain.table('project').get(`${actor.spaceId}\0orsus`)?.goalId).toBe('goal-migrated')
      expect(announced).toHaveLength(1)
    } finally {
      await memCtx.fiber.dispose()
    }
    expect(computeTaskBlocked({ status: 'done', blockedBy: ['x'] }, () => undefined)).toBe(false)
  })
})

describe('blocked marks and startup rewrites', () => {
  it('keeps a task blocked while another of its blockers is open, and marks a reopened task blocked again', async () => {
    const { act, get } = await fixture()
    ok(await act('createProject', { name: 'Gamma', id: 'gamma' }))
    const make = async (title: string, blockedBy?: string[]) =>
      ok(await act('createTask', { title, project: 'gamma', ...blockedBy && { blockedBy } })).value as string
    const first = await make('First')
    const second = await make('Second')
    const child = await make('Child', [first, second])
    ok(await act('updateTask', { id: first, patch: { status: 'done' } }))
    expect(get('task', child)).toMatchObject({ blocked: true })
    ok(await act('updateTask', { id: child, patch: { status: 'done' } }))
    expect(get('task', child)).toMatchObject({ blocked: false })
    ok(await act('updateTask', { id: child, patch: { status: 'todo' } }))
    expect(get('task', child)).toMatchObject({ blocked: true })
  })

  it('skips a row that changed since the rewrite was planned, and reports any other failure', async () => {
    const { ctx, workDomain } = await openIsolatedWorkDomain()
    try {
      const row = { id: 'CAN-1', spaceId: 's', rev: 2, title: 'Row', project: 'p', status: 'todo', prio: 2, labels: [], created: 1 }
      await workDomain.transaction((tx) => { scopedTxTable(tx.table('task'), 's').put('CAN-1', row as never) })
      const plan = (rev: number) => new Map([['s', [{ before: { ...row, rev }, after: { ...row, rev: rev + 1 } } as never]]])
      const announce = vi.fn()
      await expect(rewriteBySpace({ announce } as never, workDomain, 'task', ACCESS.task, plan(1))).resolves.toBe(0)
      expect(announce).not.toHaveBeenCalled()
      announce.mockImplementation(() => { throw new Error('listener failed') })
      await expect(rewriteBySpace({ announce } as never, workDomain, 'task', ACCESS.task, plan(2))).rejects.toThrow('listener failed')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
