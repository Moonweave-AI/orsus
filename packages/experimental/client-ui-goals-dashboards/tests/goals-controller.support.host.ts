/** Host controller fixture shared by the Goals controller behavior specs. */
import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { KeyResultView, Objective, ObjectiveBindingResolver, ObjectiveCheckIn, ObjectiveNode } from '@moonweaveai/dsh-experimental-objectives'
import { Config, GoalsController } from '../src/goals/controller.ts'
import { hostNode } from './support.host.ts'

const roots: Context[] = []

/**
 * Register a Context for disposal by {@link disposeFixtures}.
 * @param ctx - Context created outside {@link fixture}.
 */
export function track(ctx: Context): void {
  roots.push(ctx)
}

/** Dispose every Context created by {@link fixture}; call from `afterEach`. */
export async function disposeFixtures(): Promise<void> {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
}

/**
 * Build a Goals controller over mocked objectives, residents, and Space registry services.
 * @param options - invocation presence, verified member Space and role, and the objective roots served.
 * @returns the controller, its Context, and the service mocks.
 */
export function fixture(options: { invocation?: boolean; memberSpace?: string | null; role?: 'member' | 'guest'; roots?: readonly ObjectiveNode[] } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  ctx.root.accessor('invocation', { get: () => options.invocation === false ? undefined : { peer: {} } })
  const member = options.memberSpace === null ? undefined : { spaceId: options.memberSpace ?? 'space', principalId: 'ada' }
  const verifiedSpaceMember = vi.fn((): typeof member | undefined => member)
  ctx.provide('verifiedSpaceMember', verifiedSpaceMember as never)
  const registerResolver = vi.fn((_kind: string, _resolver: ObjectiveBindingResolver) => () => {})
  const refresh = vi.fn(async () => ({ id: 'result-1', status: 'changed' }))
  const tree = vi.fn(() => options.roots ?? [])
  const residents = vi.fn(() => [
    { id: 'scout', name: 'Scout', state: 'active', charter: { personaPage: { spaceId: 'space' } } },
    { id: 'retired', name: 'Retired', state: 'archived', charter: { personaPage: { spaceId: 'space' } } },
    { id: 'visitor', name: 'Visitor', state: 'active', charter: { personaPage: { spaceId: 'other' } } },
  ])
  ctx.provide('residents', { list: residents } as never)
  const root = hostNode()
  const objective = vi.fn((): Objective | undefined => root.objective)
  const keyResult = vi.fn(() => root.keyResults[0])
  const recordValue = vi.fn(async () => ({ id: 'result-1' }))
  const createObjective = vi.fn(async () => ({ id: 'new-1' }))
  const createKeyResult = vi.fn(async () => ({ id: 'result-1' }))
  const updateObjective = vi.fn(async (id: string) => ({ id }))
  const removeObjective = vi.fn(async () => undefined)
  const checkIns = vi.fn((): ObjectiveCheckIn[] => [])
  const checkIn = vi.fn((): ObjectiveCheckIn | undefined => undefined)
  const postCheckIn = vi.fn(async () => ({ id: 'check-1' }))
  const publishCheckIn = vi.fn(async () => ({ id: 'check-1' }))
  const removeCheckIn = vi.fn(async () => undefined)
  const objectives = vi.fn((): Objective[] => [])
  const progress = vi.fn(() => 0.25)
  const keyResults = vi.fn((): readonly KeyResultView[] => [])
  ctx.provide('objectives', {
    registerResolver, refresh, tree, objective, keyResult, recordValue, createObjective, createKeyResult,
    updateObjective, removeObjective, checkIns, checkIn, postCheckIn, publishCheckIn, removeCheckIn, objectives, progress, keyResults,
  } as never)
  const pages = [
    { id: 'beta', title: 'Beta', kind: 'organization', organizationRole: 'project', lifecycle: 'active', spaceId: 'space' },
    { id: 'alpha', title: 'Alpha', kind: 'organization', organizationRole: 'project', lifecycle: 'active', spaceId: 'space' },
    { id: 'secret', title: 'Secret', kind: 'organization', organizationRole: 'project', lifecycle: 'active', spaceId: 'space' },
    { id: 'trashed', title: 'Trashed', kind: 'organization', organizationRole: 'project', lifecycle: 'trashed', spaceId: 'space' },
    { id: 'foreign', title: 'Foreign', kind: 'organization', organizationRole: 'project', lifecycle: 'active', spaceId: 'other' },
    { id: 'folder', title: 'Folder', kind: 'organization', organizationRole: 'folder', lifecycle: 'active', spaceId: 'space' },
    { id: 'task', title: 'Task', kind: 'task', organizationRole: null, lifecycle: 'active', spaceId: 'space' },
  ]
  ctx.provide('spaceRegistry', { getPrincipal: () => ({ kind: 'account' }),
    listMembers: () => [{ principalId: 'ada', status: 'active', role: options.role ?? 'member' }],
    listPages: () => pages,
    getPage: (id: string) => pages.find(page => page.id === id),
    assertPageAction: (id: string) => {
      if (id === 'secret') throw Object.assign(new Error('forbidden'), { name: 'SpaceStateError' })
    },
    projectOverview: (id: string) => {
      if (id === 'beta') return { status: 'active', leadPersonId: 'ada', taskCounts: { total: 5, cancelled: 1, completed: 2 } }
      if (id === 'alpha') return { status: 'archived', leadPersonId: null, taskCounts: { total: 0, cancelled: 0, completed: 0 } }
      throw Object.assign(new Error('no workstream'), { name: 'SpaceStateError' })
    } } as never)
  const controller = new GoalsController(ctx, Config({ spaceId: 'space' }))
  return {
    ctx, controller, verifiedSpaceMember, registerResolver, refresh, tree, objective, keyResult, recordValue,
    createObjective, createKeyResult,
    updateObjective, removeObjective, checkIns, checkIn, postCheckIn, publishCheckIn, removeCheckIn, objectives, progress, keyResults,
  }
}
