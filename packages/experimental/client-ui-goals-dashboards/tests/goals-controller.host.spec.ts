/** Space isolation, data minimization, cancellation, and Host plugin lifecycle. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { KeyResultView, Objective, ObjectiveBindingResolver, ObjectiveCheckIn, ObjectiveNode } from '@moonweaveai/dsh-experimental-objectives'
import { KeyResultNotFound } from '@moonweaveai/dsh-experimental-objectives'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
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

  it('moves a key result of an owned objective and refuses another owner, bad input and a vanished result', async () => {
    const { ctx, controller, objective, keyResult } = fixture()
    const root = hostNode()
    const result = root.keyResults[0]!
    const moveKeyResult = vi.fn(async () => [])
    Object.assign(ctx.objectives, { moveKeyResult })
    keyResult.mockReturnValue(result)
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'other' } })
    await expect(controller.moveKeyResult({ resultId: result.id, direction: 'up' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'ada' }, state: 'active' })
    await expect(controller.moveKeyResult({ resultId: result.id, direction: 'sideways' as never }, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(controller.moveKeyResult({ resultId: '', direction: 'up' }, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    expect(moveKeyResult).not.toHaveBeenCalled()
    await expect(controller.moveKeyResult({ resultId: result.id, direction: 'down' }, signal())).resolves.toEqual({ id: result.id })
    expect(moveKeyResult).toHaveBeenCalledWith(result.id, 'down', expect.any(Function))
    keyResult.mockReturnValue(undefined)
    await expect(controller.moveKeyResult({ resultId: result.id, direction: 'up' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    keyResult.mockReturnValue(result)
    moveKeyResult.mockRejectedValueOnce(new KeyResultNotFound(result.id))
    await expect(controller.moveKeyResult({ resultId: result.id, direction: 'up' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    moveKeyResult.mockRejectedValueOnce(new Error('disk'))
    await expect(controller.moveKeyResult({ resultId: result.id, direction: 'up' }, signal())).rejects.toThrow('disk')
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
    expect(view.roots[0]?.projects).toEqual([{ id: 'beta', title: 'Beta', summary: { done: 2, total: 4, status: 'active' } }])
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

describe('Goals check-ins', () => {
  const ada = { kind: 'human', principal: 'ada' } as const
  const scout = { kind: 'agent', resident: ResidentId('scout') } as const
  const open = (extra: Partial<Objective> = {}): Objective => ({
    ...hostNode().objective, owner: ada, state: 'active', participants: [scout, { kind: 'human', principal: 'bo' }], ...extra,
  }) as Objective
  const row = (id: string, author: ObjectiveCheckIn['author'], draft = false): ObjectiveCheckIn => ({
    id: id as never, objectiveId: hostNode().objective.id, author, text: `text ${id}`, confidence: 'at-risk', at: 5,
    ...(draft ? { draft: true as const } : {}),
  })

  it('shows contributors every check-in with who may delete or publish it and hides drafts from readers', async () => {
    const root = hostNode()
    const base = { ...root, objective: open() }
    const rows = [row('mine', ada), row('agent', scout), row('draft', scout, true)]
    const owner = fixture({ roots: [base] })
    owner.checkIns.mockReturnValue(rows)
    const node = (await owner.controller.getTree(signal())).roots[0]
    expect(node).toMatchObject({ canCheckIn: true })
    expect(node?.checkIns.map(({ id, removable, publishable, draft }) => ({ id, removable, publishable, draft }))).toEqual([
      { id: 'mine', removable: true, publishable: undefined, draft: undefined },
      { id: 'agent', removable: true, publishable: undefined, draft: undefined },
      { id: 'draft', removable: true, publishable: true, draft: true },
    ])
    expect(node?.checkIns[1]?.author).toMatchObject({ kind: 'agent', id: 'scout', name: 'Scout' })

    const guest = fixture({ role: 'guest', roots: [base] })
    guest.checkIns.mockReturnValue(rows)
    const hidden = (await guest.controller.getTree(signal())).roots[0]
    expect(hidden).not.toHaveProperty('canCheckIn')
    expect(hidden?.checkIns.map(item => item.id)).toEqual(['mine', 'agent'])
    expect(hidden?.checkIns.some(item => item.removable === true)).toBe(false)
  })

  it('lets a participant who is not the owner delete only their own check-in', async () => {
    const bo = { kind: 'human', principal: 'bo' } as const
    const root = hostNode()
    const view = fixture({ roots: [{ ...root, objective: open({ owner: bo, participants: [ada] }) }] })
    view.checkIns.mockReturnValue([row('mine', ada), row('theirs', bo)])
    const checkIns = (await view.controller.getTree(signal())).roots[0]?.checkIns
    expect(checkIns?.map(item => item.removable === true)).toEqual([true, false])
  })

  it('lists the viewer archived goals with their key results and no children', async () => {
    const root = hostNode()
    const archived = open({ archived: true })
    const view = fixture()
    view.objectives.mockReturnValue([archived, open({ id: 'other' as never, archived: true, owner: { kind: 'human', principal: 'bo' } }), open()])
    view.keyResults.mockReturnValue(root.keyResults)
    const result = await view.controller.getTree(signal())
    expect(result.archived).toHaveLength(1)
    expect(result.archived[0]).toMatchObject({ id: archived.id, archived: true, progress: 0.25, children: [] })
    expect(result.archived[0]).not.toHaveProperty('canCheckIn')
    expect(result.archived[0]?.keyResults[0]).not.toHaveProperty('checkIn')
    const reader = fixture({ role: 'guest' })
    expect((await reader.controller.getTree(signal())).archived).toEqual([])
  })

  it('names the member and the time of the last change of a result', async () => {
    const root = hostNode()
    const kr = { ...root.keyResults[0]!, lastChange: { at: 9, by: scout } }
    const view = fixture({ roots: [{ ...root, keyResults: [kr] }] })
    const result = (await view.controller.getTree(signal())).roots[0]?.keyResults[0]
    expect(result).toMatchObject({ weight: 1, updatedBy: { at: 9, by: { kind: 'agent', id: 'scout', name: 'Scout' } } })
  })

  it('posts as the verified member after trimming and checking the objective, and refuses everyone else', async () => {
    const { controller, objective, postCheckIn } = fixture()
    const current = open()
    objective.mockReturnValue(current)
    postCheckIn.mockImplementation((async (_input: unknown, _actor: unknown, authorize: (row: Objective) => void) => {
      authorize(current)
      return { id: 'check-1' }
    }) as never)
    await expect(controller.postCheckIn({ objectiveId: current.id, text: '  On it  ', confidence: 'on-track' }, signal()))
      .resolves.toEqual({ id: 'check-1' })
    expect(postCheckIn).toHaveBeenCalledWith(
      { objectiveId: current.id, text: 'On it', confidence: 'on-track' }, ada, expect.any(Function),
    )
    for (const request of [
      undefined, { objectiveId: ' ', text: 't', confidence: 'on-track' }, { objectiveId: current.id, text: '  ', confidence: 'on-track' },
      { objectiveId: current.id, text: 'x'.repeat(1001), confidence: 'on-track' }, { objectiveId: current.id, text: 't', confidence: 'fine' },
      { objectiveId: current.id, text: 7, confidence: 'on-track' },
    ]) {
      await expect(controller.postCheckIn(request as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    }
    for (const stranger of [open({ owner: { kind: 'human', principal: 'bo' }, participants: [] }), open({ archived: true }), open({ state: 'achieved' }),
      open({ owner: { kind: 'circle', circle: 'c' } as never, participants: [] })]) {
      objective.mockReturnValue(stranger)
      await expect(controller.postCheckIn({ objectiveId: current.id, text: 't', confidence: 'on-track' }, signal()))
        .rejects.toMatchObject({ code: 'goals/forbidden' })
    }
    objective.mockReturnValue(undefined)
    await expect(controller.postCheckIn({ objectiveId: current.id, text: 't', confidence: 'on-track' }, signal()))
      .rejects.toMatchObject({ code: 'goals/forbidden' })
  })

  it('lets a participant post and rechecks the member inside the write', async () => {
    const { controller, objective, postCheckIn, verifiedSpaceMember } = fixture()
    const current = open({ owner: { kind: 'human', principal: 'bo' }, participants: [ada] })
    objective.mockReturnValue(current)
    postCheckIn.mockImplementation((async (_input: unknown, _actor: unknown, authorize: (row: Objective) => void) => {
      verifiedSpaceMember.mockReturnValue({ spaceId: 'space', principalId: 'bo' })
      authorize(current)
      return { id: 'check-1' }
    }) as never)
    await expect(controller.postCheckIn({ objectiveId: current.id, text: 't', confidence: 'on-track' }, signal()))
      .rejects.toMatchObject({ code: 'goals/forbidden' })
  })

  it('publishes a draft through the contributor check and maps a vanished check-in to forbidden', async () => {
    const { controller, objective, checkIn, publishCheckIn } = fixture()
    const current = open()
    objective.mockReturnValue(current)
    checkIn.mockReturnValue(row('draft', scout, true))
    publishCheckIn.mockImplementation((async (_id: unknown, authorize: (row: Objective) => void) => {
      authorize(current)
      return { id: 'draft' }
    }) as never)
    await expect(controller.publishCheckIn({ checkInId: 'draft' }, signal())).resolves.toEqual({ id: 'draft' })
    await expect(controller.publishCheckIn({ checkInId: ' ' }, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(controller.publishCheckIn(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    checkIn.mockReturnValue(undefined)
    await expect(controller.publishCheckIn({ checkInId: 'draft' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    checkIn.mockReturnValue(row('draft', scout, true))
    const { CheckInNotFound } = await import('@moonweaveai/dsh-experimental-objectives')
    publishCheckIn.mockRejectedValueOnce(new CheckInNotFound('draft' as never))
    await expect(controller.publishCheckIn({ checkInId: 'draft' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
  })

  it('removes a check-in for its author or the owner and refuses a member who is neither', async () => {
    const { controller, objective, checkIn, removeCheckIn } = fixture()
    const current = open()
    objective.mockReturnValue(current)
    removeCheckIn.mockImplementation((async (_id: unknown, _actor: unknown, authorize: (row: Objective) => void) => {
      authorize(current)
    }) as never)
    checkIn.mockReturnValue(row('mine', ada))
    await expect(controller.removeCheckIn({ checkInId: 'mine' }, signal())).resolves.toEqual({ id: 'mine' })
    expect(removeCheckIn).toHaveBeenCalledWith('mine', ada, expect.any(Function))
    checkIn.mockReturnValue(row('agent', scout))
    await expect(controller.removeCheckIn({ checkInId: 'agent' }, signal())).resolves.toEqual({ id: 'agent' })
    const bo = { kind: 'human', principal: 'bo' } as const
    objective.mockReturnValue(open({ owner: bo }))
    await expect(controller.removeCheckIn({ checkInId: 'agent' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    objective.mockReturnValue(open({ archived: true }))
    await expect(controller.removeCheckIn({ checkInId: 'mine' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    checkIn.mockReturnValue(undefined)
    await expect(controller.removeCheckIn({ checkInId: 'mine' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    await expect(controller.removeCheckIn({ checkInId: ' ' }, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    await expect(controller.removeCheckIn(undefined as never, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
  })

  it('rechecks authorship inside the write and maps service denials to forbidden', async () => {
    const { controller, objective, checkIn, removeCheckIn, verifiedSpaceMember } = fixture()
    const current = open()
    objective.mockReturnValue(current)
    checkIn.mockReturnValue(row('mine', ada))
    removeCheckIn.mockImplementation((async (_id: unknown, _actor: unknown, authorize: (row: Objective) => void) => {
      verifiedSpaceMember.mockReturnValue({ spaceId: 'space', principalId: 'bo' })
      authorize(current)
    }) as never)
    await expect(controller.removeCheckIn({ checkInId: 'mine' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    verifiedSpaceMember.mockReturnValue({ spaceId: 'space', principalId: 'ada' })
    removeCheckIn.mockReset()
    const { CheckInNotFound, ObjectivesAuthorityDenied } = await import('@moonweaveai/dsh-experimental-objectives')
    removeCheckIn.mockRejectedValueOnce(new ObjectivesAuthorityDenied('check-in', 'mine'))
    await expect(controller.removeCheckIn({ checkInId: 'mine' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    removeCheckIn.mockRejectedValueOnce(new CheckInNotFound('mine' as never))
    await expect(controller.removeCheckIn({ checkInId: 'mine' }, signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    verifiedSpaceMember.mockReturnValue({ spaceId: 'space', principalId: 'ada' })
    removeCheckIn.mockRejectedValueOnce(new Error('storage down'))
    await expect(controller.removeCheckIn({ checkInId: 'mine' }, signal())).rejects.toThrow('storage down')
  })
})

describe('Goals description and one-request create', () => {
  const period = { startsAt: 1, endsAt: 10 }

  it('stores a trimmed description on create and replaces or clears it on update', async () => {
    const { controller, createObjective, objective, updateObjective } = fixture()
    await controller.createObjective({ title: 'Goal', ...period, description: '  Why  ' }, signal())
    expect(createObjective).toHaveBeenCalledWith(expect.objectContaining({ description: 'Why' }))
    const current = { ...hostNode().objective, owner: { kind: 'human' as const, principal: 'ada' }, state: 'active' as const }
    objective.mockReturnValue(current)
    await controller.updateObjective({ objectiveId: current.id, description: 'New' }, signal())
    expect(updateObjective).toHaveBeenLastCalledWith(current.id, { description: 'New' }, expect.any(Function))
    await controller.updateObjective({ objectiveId: current.id, description: null }, signal())
    expect(updateObjective).toHaveBeenLastCalledWith(current.id, { description: null }, expect.any(Function))
    for (const description of ['x'.repeat(2001), 7]) {
      await expect(controller.createObjective({ title: 'Goal', ...period, description: description as never }, signal()))
        .rejects.toMatchObject({ code: 'goals/invalid' })
      await expect(controller.updateObjective({ objectiveId: current.id, description: description as never }, signal()))
        .rejects.toMatchObject({ code: 'goals/invalid' })
    }
  })

  it('creates the goal and its first key result in one request', async () => {
    const { controller, createKeyResult, objective, refresh } = fixture()
    const current = { ...hostNode().objective, id: 'new-1' as never, owner: { kind: 'human' as const, principal: 'ada' }, state: 'active' as const }
    objective.mockReturnValue(current)
    await expect(controller.createObjective({ title: 'Goal', ...period, keyResult: { title: ' Signups ', start: 0, goal: 50, unit: ' users ' } }, signal()))
      .resolves.toEqual({ id: 'new-1' })
    expect(createKeyResult).toHaveBeenCalledWith(
      { objectiveId: 'new-1', title: 'Signups', target: { kind: 'number', start: 0, goal: 50, unit: 'users' } }, expect.anything(), expect.any(Function),
    )
    await controller.createObjective({ title: 'Goal', ...period, keyResult: { title: 'Rate', source: 'shared-task-rate' } }, signal())
    expect(refresh).toHaveBeenCalledWith('result-1')
  })

  it('refuses an invalid first key result before creating anything and withdraws the goal when its creation fails', async () => {
    const { controller, createObjective, createKeyResult, objective, removeObjective } = fixture()
    for (const keyResult of [null, { title: ' ', start: 0, goal: 1 }, { title: 'k', start: 1, goal: 1 }, { title: 'k', source: 'other', start: 0, goal: 1 }]) {
      await expect(controller.createObjective({ title: 'Goal', ...period, keyResult: keyResult as never }, signal()))
        .rejects.toMatchObject({ code: 'goals/invalid' })
    }
    expect(createObjective).not.toHaveBeenCalled()
    const current = { ...hostNode().objective, id: 'new-1' as never, owner: { kind: 'human' as const, principal: 'ada' }, state: 'active' as const }
    objective.mockReturnValue(current)
    createKeyResult.mockRejectedValueOnce(new Error('storage down'))
    await expect(controller.createObjective({ title: 'Goal', ...period, keyResult: { title: 'k', start: 0, goal: 1 } }, signal()))
      .rejects.toThrow('storage down')
    expect(removeObjective).toHaveBeenCalledWith('new-1')
  })
})

describe('Goals delete', () => {
  it('deletes the key results before the goal and refuses a goal with sub-goals', async () => {
    const { controller, objective, objectives, keyResults, removeObjective, ctx } = fixture()
    const root = hostNode()
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'ada' }, state: 'active' })
    keyResults.mockReturnValue(root.keyResults)
    const removeKeyResult = vi.fn(async () => undefined)
    Object.assign(ctx.objectives, { removeKeyResult })
    await expect(controller.removeObjective({ objectiveId: root.objective.id }, signal())).resolves.toEqual({ id: root.objective.id })
    expect(removeKeyResult).toHaveBeenCalledWith('kr', { kind: 'human', principal: 'ada' }, expect.any(Function))
    expect(removeKeyResult.mock.invocationCallOrder[0]).toBeLessThan(removeObjective.mock.invocationCallOrder[0]!)
    removeKeyResult.mockClear()
    removeObjective.mockClear()
    objectives.mockReturnValue([{ ...root.objective, id: 'sub' as never, parent: root.objective.id } as Objective])
    await expect(controller.removeObjective({ objectiveId: root.objective.id }, signal())).rejects.toMatchObject({ code: 'goals/invalid' })
    expect(removeKeyResult).not.toHaveBeenCalled()
    expect(removeObjective).not.toHaveBeenCalled()
  })
})
