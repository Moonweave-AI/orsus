/** Space isolation, data minimization, cancellation, and Host plugin lifecycle. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { ObjectiveBindingResolver, ObjectiveNode } from '@moonweaveai/dsh-experimental-objectives'
import { Config, GoalsController } from '../src/goals/controller.ts'
import { hostNode } from './support.host.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

function fixture(options: { invocation?: boolean; memberSpace?: string | null; role?: 'member' | 'guest'; roots?: readonly ObjectiveNode[] } = {}) {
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
  const objective = vi.fn(() => root.objective)
  const keyResult = vi.fn(() => root.keyResults[0])
  const recordValue = vi.fn(async () => ({ id: 'result-1' }))
  const createObjective = vi.fn(async () => ({ id: 'new-1' }))
  const createKeyResult = vi.fn(async () => ({ id: 'result-1' }))
  const updateObjective = vi.fn(async (id: string) => ({ id }))
  const removeObjective = vi.fn(async () => undefined)
  ctx.provide('objectives', {
    registerResolver, refresh, tree, objective, keyResult, recordValue, createObjective, createKeyResult,
    updateObjective, removeObjective,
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
    } } as never)
  const controller = new GoalsController(ctx, Config({ spaceId: 'space' }))
  return {
    ctx, controller, verifiedSpaceMember, registerResolver, refresh, tree, objective, keyResult, recordValue,
    createObjective, createKeyResult,
    updateObjective, removeObjective,
  }
}

const signal = (): AbortSignal => new AbortController().signal

describe('Goals Host adapter', () => {
  it.each([{ invocation: false }, { memberSpace: null }])('requires a verified invocation: %j', async (options) => {
    const { controller, tree } = fixture(options)
    await expect(controller.getTree(signal())).rejects.toMatchObject({ code: 'goals/unauthenticated' })
    expect(tree).not.toHaveBeenCalled()
  })

  it('rejects another Space before reading objectives', async () => {
    const { controller, tree } = fixture({ memberSpace: 'other' })
    await expect(controller.getTree(signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    expect(tree).not.toHaveBeenCalled()
  })

  it('rechecks membership on every call', async () => {
    const { controller, verifiedSpaceMember, tree } = fixture()
    await expect(controller.getTree(signal())).resolves.toMatchObject({ roots: [] })
    verifiedSpaceMember.mockReturnValue(undefined)
    await expect(controller.getTree(signal())).rejects.toMatchObject({ code: 'goals/unauthenticated' })
    expect(tree).toHaveBeenCalledTimes(1)
  })

  it('projects recursive trees without binding definitions or history actors', async () => {
    const child = hostNode()
    const root = { ...hostNode(), children: [child] }
    const { controller } = fixture({ roots: [root] })
    const view = await controller.getTree(signal())
    expect(view.roots[0]?.children[0]?.id).toBe(child.objective.id)
    const measurement = view.roots[0]?.keyResults[0]
    expect(measurement).toMatchObject({ current: 50, progress: 0.5 })
    expect(measurement).not.toHaveProperty('binding')
    expect(measurement).not.toHaveProperty('setBy')
    expect(measurement?.history[0]).toEqual({ at: 1, value: 0, state: 'ok' })
  })

  it('creates goals only as an active writer of the configured Space', async () => {
    const { controller, createObjective } = fixture()
    const guest = fixture({ role: 'guest' })
    const request = { title: '  Improve retention  ', startsAt: 1, endsAt: 10 }
    await expect(guest.controller.createObjective(request, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    expect(guest.createObjective).not.toHaveBeenCalled()
    await expect(controller.createObjective(request, signal())).resolves.toEqual({ id: 'new-1' })
    expect(createObjective).toHaveBeenCalledWith({
      title: 'Improve retention', period: { startsAt: 1, endsAt: 10 }, state: 'active', owner: { kind: 'human', principal: 'ada' },
    })
  })

  it('records a manual result for the verified owner without accepting another actor', async () => {
    const { controller, objective, keyResult, recordValue, createKeyResult } = fixture()
    const root = hostNode()
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'other' } })
    const result = root.keyResults[0]!
    keyResult.mockReturnValue({ ...result, binding: { kind: 'manual' } })
    await expect(controller.checkIn({ resultId: result.id, value: 75 }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    expect(recordValue).not.toHaveBeenCalled()
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'ada' }, state: 'active' })
    await expect(controller.checkIn({ resultId: result.id, value: 75 }, signal())).resolves.toEqual({ id: 'result-1' })
    expect(recordValue).toHaveBeenCalledWith(result.id, 75, { kind: 'human', principal: 'ada' },
      { authorize: expect.any(Function) as () => void })
    await expect(controller.addKeyResult({ objectiveId: root.objective.id, title: 'Value', start: 0, goal: 5 }, signal()))
      .resolves.toEqual({ id: 'result-1' })
    expect(createKeyResult).toHaveBeenCalledWith({ objectiveId: root.objective.id, title: 'Value', target: { kind: 'number', start: 0, goal: 5 } },
      { kind: 'human', principal: 'ada' }, expect.any(Function))
  })

  it('binds a result to the current rate while excluding private and role-restricted tasks', async () => {
    const { ctx, controller, registerResolver, refresh, createKeyResult, objective } = fixture()
    const root = hostNode()
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'ada' }, state: 'active' })
    Object.assign(ctx.spaceRegistry, {
      getPrincipal: () => ({ kind: 'account' }),
      listMembers: () => ['ada', 'bo'].map(principalId => ({ principalId, status: 'active', role: 'member' })),
      listPages: () => [
        { id: 'open', status: 'queued' }, { id: 'complete', status: 'done' }, { id: 'private', status: 'done' },
        { id: 'restricted', status: 'done' }, { id: 'cancelled', status: 'cancelled' },
        { id: 'restricted-by-parent', status: 'done', parentId: 'private-parent' },
        { id: 'restricted-mode', status: 'done', aclMode: 'restrict' },
      ].map(page => ({ aclMode: 'inherit', parentId: null, spaceId: 'space', ...page, kind: 'task', lifecycle: 'active', headRevisionId: 'head' })),
      getSpace: () => ({ settings: { memberCanReadInherited: true } }),
      getPage: () => ({ spaceId: 'space', lifecycle: 'active', aclMode: 'inherit', parentId: null }),
      pageAudience: (id: string) => id === 'private' || id === 'private-parent' ? 'private' : 'space',
      resolveReadableRevision: (id: string, actor: string) => id === 'restricted' && actor === 'bo' ? undefined : { id: 'head' },
    })
    await expect(controller.addKeyResult({ objectiveId: root.objective.id, title: 'Task rate', source: 'shared-task-rate' }, signal()))
      .resolves.toEqual({ id: 'result-1' })
    const binding = { kind: 'task-rate', scope: { kind: 'space-shared-tasks', id: 'space' } } as const
    expect(createKeyResult).toHaveBeenCalledWith({ objectiveId: root.objective.id, title: 'Task rate', target: { kind: 'task-rate' }, binding },
      { kind: 'human', principal: 'ada' }, expect.any(Function))
    expect(refresh).toHaveBeenCalledWith('result-1')
    const resolver = registerResolver.mock.calls[0]![1]
    await expect(resolver.resolve(binding, { signal: signal() })).resolves.toMatchObject({ value: 0.5 })
    await expect(resolver.resolve({ ...binding, scope: { ...binding.scope, id: 'other' } }, { signal: signal() }))
      .resolves.toEqual({ missing: true })
  })

  it('stops cancellation before reads, during projection, and after the last read', async () => {
    const aborted = new AbortController()
    aborted.abort()
    const { controller, tree } = fixture()
    await expect(controller.getTree(aborted.signal)).rejects.toBeDefined()
    expect(tree).not.toHaveBeenCalled()
    for (const rows of [[], [hostNode()]]) {
      const active = new AbortController()
      tree.mockImplementationOnce(() => { active.abort(); return rows })
      await expect(controller.getTree(active.signal)).rejects.toBeDefined()
    }
  })

  it('propagates read failures without returning partial success', async () => {
    const { controller, tree } = fixture()
    tree.mockImplementationOnce(() => { throw new Error('storage unavailable') })
    await expect(controller.getTree(signal())).rejects.toThrow('storage unavailable')
  })

  it.each([{}, { spaceId: '' }, { spaceId: ' padded' }, { spaceId: 'two words' }])('rejects invalid Space config %j', (input) => {
    expect(() => Config(input as never)).toThrow()
  })

  it('mounts and removes the controller without replacing objectives', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('objectives', { tree: () => [], registerResolver: () => () => {} } as never)
    ctx.provide('residents', {} as never)
    ctx.provide('verifiedSpaceMember', (() => undefined) as never)
    ctx.provide('spaceRegistry', {} as never)
    const objectives = ctx.objectives
    const fiber = ctx.plugin(GoalsController, Config({ spaceId: 'space' }))
    await fiber.await()
    expect(ctx.get('goalsPage')).toBeInstanceOf(GoalsController)
    expect(ctx.objectives).toBe(objectives)
    await fiber.dispose()
    expect(ctx.get('goalsPage')).toBeUndefined()
  })

  it('updates and removes owned objectives', async () => {
    const { controller, objective, updateObjective, removeObjective } = fixture()
    const root = hostNode()
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'ada' }, state: 'active' })

    await expect(controller.updateObjective({ objectiveId: root.objective.id, title: '  Updated  ', state: 'achieved' }, signal()))
      .resolves.toEqual({ id: root.objective.id })
    expect(updateObjective).toHaveBeenCalledWith(root.objective.id, { title: 'Updated', state: 'achieved' }, expect.any(Function))
    await expect(controller.updateObjective({ objectiveId: root.objective.id }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })

    await expect(controller.removeObjective({ objectiveId: root.objective.id }, signal()))
      .resolves.toEqual({ id: root.objective.id })
    expect(removeObjective).toHaveBeenCalledWith(root.objective.id, expect.any(Function))
    await expect(controller.removeObjective({ objectiveId: ' ' }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
  })
})

describe('Goals linked projects', () => {
  const request = { title: 'Linked goal', startsAt: 1, endsAt: 10 }

  it('offers the readable active projects and shows each goal only the linked ones it can read', async () => {
    const root = hostNode()
    const { controller } = fixture({ roots: [{
      ...root, objective: { ...root.objective, projects: ['beta', 'secret', 'trashed', 'gone'] as never },
    }] })
    const view = await controller.getTree(signal())
    expect(view.projectChoices).toEqual([{ id: 'alpha', title: 'Alpha' }, { id: 'beta', title: 'Beta' }])
    expect(view.roots[0]?.projects).toEqual([{ id: 'beta', title: 'Beta' }])
    expect(view.summary).toMatchObject({ active: 1, progress: 0.5 })
  })

  it('leaves out the list when no linked project is readable and withholds choices from a reader', async () => {
    const root = hostNode()
    const { controller } = fixture({ role: 'guest', roots: [{ ...root, objective: { ...root.objective, projects: ['secret'] as never } }] })
    const view = await controller.getTree(signal())
    expect(view.roots[0]).not.toHaveProperty('projects')
    expect(view).not.toHaveProperty('projectChoices')
  })

  it('rethrows a registry failure that is not a denial', async () => {
    const root = hostNode()
    const { ctx, controller } = fixture({ roots: [{ ...root, objective: { ...root.objective, projects: ['beta'] as never } }] })
    Object.assign(ctx.spaceRegistry, { assertPageAction: () => { throw new Error('registry failure') } })
    await expect(controller.getTree(signal())).rejects.toThrow('registry failure')
  })

  it('creates with readable projects and refuses any other page', async () => {
    const { controller, createObjective } = fixture()
    await controller.createObjective({ ...request, projectIds: ['beta', 'alpha'] }, signal())
    expect(createObjective).toHaveBeenCalledWith(expect.objectContaining({ projects: ['beta', 'alpha'] }))
    createObjective.mockClear()
    for (const projectIds of [['secret'], ['trashed'], ['foreign'], ['folder'], ['task'], ['gone'], [' '], [1], 'beta',
      Array.from({ length: 201 }, () => 'beta')]) {
      await expect(controller.createObjective({ ...request, projectIds: projectIds as never }, signal()))
        .rejects.toMatchObject({ code: 'goals/invalid' })
    }
    expect(createObjective).not.toHaveBeenCalled()
  })

  it('keeps links the member cannot read when it replaces the list, and admits only readable new ones', async () => {
    const { controller, objective, updateObjective } = fixture()
    const root = hostNode()
    const current = { ...root.objective, owner: { kind: 'human' as const, principal: 'ada' }, state: 'active' as const,
      projects: ['beta', 'secret'] }
    objective.mockReturnValue(current as never)
    updateObjective.mockImplementation((async (id: string, _patch: unknown, authorize: (row: unknown) => void) => {
      authorize(current)
      return { id }
    }) as never)
    await expect(controller.updateObjective({ objectiveId: root.objective.id, projectIds: ['alpha'] }, signal()))
      .resolves.toEqual({ id: root.objective.id })
    expect(updateObjective).toHaveBeenCalledWith(root.objective.id, { projects: ['alpha', 'secret'] }, expect.any(Function))
    await expect(controller.updateObjective({ objectiveId: root.objective.id, projectIds: [] }, signal()))
      .resolves.toEqual({ id: root.objective.id })
    expect(updateObjective).toHaveBeenLastCalledWith(root.objective.id, { projects: ['secret'] }, expect.any(Function))
    await expect(controller.updateObjective({ objectiveId: root.objective.id, projectIds: ['foreign'] }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
  })
})

describe('Goals participants', () => {
  const ada = { kind: 'human', id: 'ada' } as const
  const scout = { kind: 'agent', id: 'scout' } as const
  const request = { title: 'Shared goal', startsAt: 1, endsAt: 10 }

  it('offers people and residents of the Space and names former contributors', async () => {
    const root = hostNode()
    const participants = [
      { kind: 'human', principal: 'ada' }, { kind: 'agent', resident: 'scout' }, { kind: 'agent', resident: 'retired' },
      { kind: 'agent', resident: 'vanished' }, { kind: 'human', principal: 'left' }, { kind: 'human', principal: 'forgotten' },
    ]
    const { ctx, controller } = fixture({ roots: [
      { ...root, objective: { ...root.objective, owner: { kind: 'agent', resident: 'scout' } as never, participants: participants as never } },
    ] })
    Object.assign(ctx.spaceRegistry, {
      getPrincipal: (id: string) => id === 'forgotten' ? undefined : { kind: id === 'bot' ? 'service' : 'account', displayName: id.toUpperCase() },
      listMembers: () => [
        { principalId: 'ada', status: 'active', role: 'member' }, { principalId: 'bot', status: 'active', role: 'member' },
        { principalId: 'left', status: 'removed', role: 'member' },
      ],
    })
    const view = await controller.getTree(signal())
    expect(view.participantChoices).toEqual([{ ...ada, name: 'ADA' }, { ...scout, name: 'Scout' }])
    expect(view.roots[0]?.ownerName).toBe('Scout')
    expect(view.roots[0]?.participants).toEqual([
      { ...ada, name: 'ADA' }, { ...scout, name: 'Scout' },
      { kind: 'agent', id: 'retired', name: 'Retired', former: true },
      { kind: 'agent', id: 'vanished', name: 'vanished', former: true },
      { kind: 'human', id: 'left', name: 'LEFT', former: true },
      { kind: 'human', id: 'forgotten', name: 'forgotten', former: true },
    ])
  })

  it('refuses a missing request and saves fields without a contributor list', async () => {
    const { controller, objective, updateObjective } = fixture()
    await expect(controller.createObjective(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(controller.updateObjective(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    const current = { ...hostNode().objective, owner: { kind: 'human' as const, principal: 'ada' }, state: 'active' as const }
    objective.mockReturnValue(current)
    updateObjective.mockImplementation((async (id: string, _patch: unknown, authorize: (row: unknown) => void) => {
      authorize(current)
      return { id }
    }) as never)
    await expect(controller.updateObjective({ objectiveId: current.id, title: 'Renamed' }, signal())).resolves.toEqual({ id: current.id })
  })

  it('names no owner for a goal a circle owns', async () => {
    const root = hostNode()
    const { controller } = fixture({ roots: [
      { ...root, objective: { ...root.objective, owner: { kind: 'circle', circle: 'circle-1' } as never } },
    ] })
    expect((await controller.getTree(signal())).roots[0]).not.toHaveProperty('ownerName')
  })

  it('withholds the choices from a reader', async () => {
    const { controller } = fixture({ role: 'guest' })
    await expect(controller.getTree(signal())).resolves.not.toHaveProperty('participantChoices')
  })

  it('creates with members of the Space and refuses anyone else', async () => {
    const { controller, createObjective } = fixture()
    await controller.createObjective({ ...request, participants: [ada, scout] }, signal())
    expect(createObjective).toHaveBeenCalledWith(expect.objectContaining({
      participants: [{ kind: 'human', principal: 'ada' }, { kind: 'agent', resident: 'scout' }],
    }))
    createObjective.mockClear()
    for (const participants of [
      [{ kind: 'agent', id: 'retired' }], [{ kind: 'agent', id: 'visitor' }], [{ kind: 'human', id: 'stranger' }],
      [{ kind: 'circle', id: 'ada' }], [{ kind: 'human', id: ' ' }], [null], 'ada',
      Array.from({ length: 501 }, () => ada),
    ]) {
      await expect(controller.createObjective({ ...request, participants: participants as never }, signal()))
        .rejects.toMatchObject({ code: 'goals/invalid' })
    }
    expect(createObjective).not.toHaveBeenCalled()
  })

  it('keeps stored former contributors but admits no new ones, judged against the stored objective', async () => {
    const { controller, objective, updateObjective } = fixture()
    const root = hostNode()
    const current = { ...root.objective, owner: { kind: 'human' as const, principal: 'ada' }, state: 'active' as const,
      participants: [{ kind: 'agent', resident: 'retired' }] }
    objective.mockReturnValue(current as never)
    updateObjective.mockImplementation((async (id: string, _patch: unknown, authorize: (row: unknown) => void) => {
      authorize(current)
      return { id }
    }) as never)
    const retired = { kind: 'agent', id: 'retired' } as const
    await expect(controller.updateObjective({ objectiveId: root.objective.id, participants: [retired, scout] }, signal()))
      .resolves.toEqual({ id: root.objective.id })
    await expect(controller.updateObjective({ objectiveId: root.objective.id, participants: [] }, signal()))
      .resolves.toEqual({ id: root.objective.id })
    await expect(controller.updateObjective({ objectiveId: root.objective.id, participants: [{ kind: 'agent', id: 'visitor' }] }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
    const unstored = { ...current, participants: undefined }
    updateObjective.mockImplementationOnce((async (id: string, _patch: unknown, authorize: (row: unknown) => void) => {
      authorize(unstored)
      return { id }
    }) as never)
    await expect(controller.updateObjective({ objectiveId: root.objective.id, participants: [retired] }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })
  })
})
