/** Regression tests for S2 work task/project fixes: caller origin, actor normalization, dynamic blocked, and goal sync. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { computeTaskBlocked, normalizeLegacyTaskActors, reconcileLegacySpaceWorkPages, reconcileProjectGoalLinks } from '../src/index.ts'
import { workDomainSpec } from '../src/schema.ts'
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
    ok(await act('createProject', { name: 'Cantilune', id: 'cantilune' }))
    const objectiveProjects = new Map<string, string[]>([['goal-migrated', ['cantilune']]])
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
    expect(get('project', 'cantilune')?.['goalId']).toBe('goal-migrated')

    // Verify updateProject({ goalId: null }) unlinks migrated objective
    ok(await act('updateProject', { id: 'cantilune', patch: { goalId: null } }))
    expect(unlinked).toContainEqual({ id: 'goal-migrated', project: 'cantilune' })
    expect(objectiveProjects.get('goal-migrated')).toEqual([])
    expect(linked).toEqual([])
    expect(get('project', 'cantilune')?.['goalId']).toBeNull()

    // Verify startup reconciliation stamps goalId onto migrated project rows even without objective.spaceId
    const { ctx: memCtx, workDomain } = await openIsolatedWorkDomain()
    try {
      await workDomain.transaction((tx) => {
        scopedTxTable(tx.table('project'), actor.spaceId).put('cantilune', {
          id: 'cantilune',
          spaceId: actor.spaceId,
          rev: 1,
          name: 'Cantilune',
          lead: null,
          members: [],
          health: 'on',
          due: null,
          hue: 'var(--dsx-cat-violet)',
          status: 'active',
        } as never)
      })
      const announced: unknown[] = []
      const reconciled = await reconcileProjectGoalLinks(
        { announce: (_spaceId: string, patches: unknown[]) => { announced.push(...patches) } } as never,
        workDomain,
        { objectives: () => [{ id: 'goal-migrated', projects: ['cantilune'] }] },
      )
      expect(reconciled).toBe(1)
      expect(workDomain.table('project').get(`${actor.spaceId}\0cantilune`)?.goalId).toBe('goal-migrated')
      expect(announced).toHaveLength(1)
    } finally {
      await memCtx.fiber.dispose()
    }
    expect(computeTaskBlocked({ status: 'done', blockedBy: ['x'] }, () => undefined)).toBe(false)
  })

  it('reconciles legacy u_space_pages project and task pages into workspace-work idempotently without duplicating existing CAN tasks', async () => {
    const spaceId = 'space-local-1'
    const { ctx: memCtx, workDomain } = await openIsolatedWorkDomain()
    try {
      // Seed existing workspace-work project + CAN-1 task (matching one legacy title to verify deduplication).
      await workDomain.transaction((tx) => {
        scopedTxTable(tx.table('project'), spaceId).put('cantilune', {
          id: 'cantilune',
          spaceId,
          rev: 1,
          name: '完成cantilune测试',
          lead: null,
          members: [],
          health: 'on',
          due: 20823,
          hue: 'var(--dsx-cat-violet)',
          status: 'active',
        })
        scopedTxTable(tx.table('task'), spaceId).put('CAN-1', {
          id: 'CAN-1',
          spaceId,
          rev: 1,
          title: 'T-1 内容层测试：页面创建、块写入与修订推进',
          status: 'done',
          prio: 2,
          assignee: null,
          project: 'cantilune',
          labels: [],
          start: null,
          due: null,
          created: 20793,
        })
      })

      const legacyPort = {
        listSpaces: () => [{ id: spaceId }],
        snapshot: () => ({
          pages: [
            {
              id: 'proj-collab-1',
              spaceId,
              title: 'Cantilune 协同测试验证',
              kind: 'organization',
              organizationRole: 'project',
              parentId: null,
              status: null,
              lifecycle: 'active',
              createdAt: '2026-12-06T15:59:48.626Z',
              createdBy: 'owner',
            },
            {
              id: 'task-page-t1',
              spaceId,
              title: 'T-1 内容层测试报告',
              kind: 'task',
              organizationRole: null,
              parentId: null,
              status: 'draft',
              lifecycle: 'active',
              createdAt: '2026-12-06T16:01:40.047Z',
              createdBy: 'owner',
            },
            {
              id: 'task-page-t2',
              spaceId,
              title: 'T-2 计划层复核报告',
              kind: 'task',
              organizationRole: null,
              parentId: null,
              status: 'submitted',
              lifecycle: 'active',
              createdAt: '2026-12-06T16:01:47.468Z',
              createdBy: 'owner',
            },
            {
              id: 'task-page-dup-title',
              spaceId,
              title: '  t-1 内容层测试：页面创建、块写入与修订推进  ',
              kind: 'task',
              organizationRole: null,
              parentId: null,
              status: 'draft',
              lifecycle: 'active',
            },
            {
              id: 'content-doc-1',
              spaceId,
              title: '普通文档不应导入',
              kind: 'content',
              organizationRole: null,
              parentId: null,
              status: null,
              lifecycle: 'active',
            },
          ],
          taskMeta: [
            {
              pageId: 'task-page-t1',
              objective: '验证内容层页面与块写入',
              acceptanceCriteria: '页面创建并修订推进',
              priority: 'high',
            },
            {
              pageId: 'task-page-t2',
              objective: '验证计划层目标与验收规则',
            },
          ],
          taskRelations: [
            {
              taskPageId: 'task-page-t1',
              primaryProjectId: 'proj-collab-1',
              projectIds: ['proj-collab-1'],
              dependencyTaskIds: [],
            },
            {
              taskPageId: 'task-page-t2',
              primaryProjectId: 'proj-collab-1',
              projectIds: ['proj-collab-1'],
              dependencyTaskIds: ['task-page-t1'],
            },
          ],
        }),
      }

      const announced: unknown[] = []
      const fakeWorkspace = { announce: (_sid: string, patches: unknown[]) => { announced.push(...patches) } } as never
      const first = await reconcileLegacySpaceWorkPages(fakeWorkspace, workDomain, legacyPort, () => Date.UTC(2026, 11, 8))

      expect(first).toEqual({ importedProjects: 1, importedTasks: 2 })
      expect(announced).toHaveLength(3)

      const importedProject = workDomain.table('project').get(`${spaceId}\0proj-collab-1`)
      expect(importedProject?.name).toBe('Cantilune 协同测试验证')

      const t1 = workDomain.table('task').get(`${spaceId}\0task-page-t1`)
      expect(t1?.project).toBe('proj-collab-1')
      expect(t1?.status).toBe('backlog')
      expect(t1?.prio).toBe(1)
      expect(t1?.desc).toContain('验证内容层页面与块写入')
      expect(t1?.desc).toContain('页面创建并修订推进')

      const t2 = workDomain.table('task').get(`${spaceId}\0task-page-t2`)
      expect(t2?.project).toBe('proj-collab-1')
      expect(t2?.status).toBe('review')
      expect(t2?.blockedBy).toEqual(['task-page-t1'])
      expect(t2?.blocked).toBe(true)

      // Existing CAN-1 was preserved without duplicating the normalized-title match or importing content pages.
      expect(workDomain.table('task').get(`${spaceId}\0CAN-1`)?.status).toBe('done')
      expect(workDomain.table('task').get(`${spaceId}\0task-page-dup-title`)).toBeUndefined()
      expect(workDomain.table('task').get(`${spaceId}\0content-doc-1`)).toBeUndefined()

      // Second run is strictly idempotent.
      const second = await reconcileLegacySpaceWorkPages(fakeWorkspace, workDomain, legacyPort, () => Date.UTC(2026, 11, 8))
      expect(second).toEqual({ importedProjects: 0, importedTasks: 0 })
    } finally {
      await memCtx.fiber.dispose()
    }
  })
})
