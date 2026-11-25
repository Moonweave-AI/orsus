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
  ctx.provide('verifiedSpaceMember', vi.fn(() => member) as never)
  const registerResolver = vi.fn((_kind: string, _resolver: ObjectiveBindingResolver) => () => {})
  const refresh = vi.fn(async () => ({ id: 'result-1', status: 'changed' }))
  const tree = vi.fn(() => options.roots ?? [])
  const northStar = vi.fn((): { title: string; statement: string; setBy: string } | undefined => undefined)
  const root = hostNode()
  const objective = vi.fn(() => root.objective)
  const keyResult = vi.fn(() => root.keyResults[0])
  const recordValue = vi.fn(async () => ({ id: 'result-1' }))
  const createObjective = vi.fn(async () => ({ id: 'new-1' }))
  const createKeyResult = vi.fn(async () => ({ id: 'result-1' }))
  const setNorthStar = vi.fn(async (input: { title: string; statement: string }) => input)
  const updateObjective = vi.fn(async (id: string) => ({ id }))
  const removeObjective = vi.fn(async () => undefined)
  ctx.provide('objectives', {
    registerResolver, refresh, tree, northStar, objective, keyResult, recordValue, createObjective, createKeyResult,
    setNorthStar, updateObjective, removeObjective,
  } as never)
  ctx.provide('spaceRegistry', { getPrincipal: () => ({ kind: 'account' }),
    listMembers: () => [{ principalId: 'ada', status: 'active', role: options.role ?? 'member' }] } as never)
  const controller = new GoalsController(ctx, Config({ spaceId: 'space' }))
  return {
    ctx, controller, registerResolver, refresh, tree, northStar, objective, keyResult, recordValue, createObjective, createKeyResult,
    setNorthStar, updateObjective, removeObjective,
  }
}

const signal = (): AbortSignal => new AbortController().signal

describe('Goals Host adapter', () => {
  it.each([{ invocation: false }, { memberSpace: null }])('requires a verified invocation: %j', async (options) => {
    const { controller, tree, northStar } = fixture(options)
    await expect(controller.getTree(signal())).rejects.toMatchObject({ code: 'goals/unauthenticated' })
    expect(tree).not.toHaveBeenCalled()
    expect(northStar).not.toHaveBeenCalled()
  })

  it('rejects another Space before reading objectives', async () => {
    const { controller, tree, northStar } = fixture({ memberSpace: 'other' })
    await expect(controller.getTree(signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    expect(tree).not.toHaveBeenCalled()
    expect(northStar).not.toHaveBeenCalled()
  })

  it('rechecks membership on every call', async () => {
    const { ctx, controller, tree } = fixture()
    await expect(controller.getTree(signal())).resolves.toMatchObject({ roots: [] })
    vi.mocked(ctx.verifiedSpaceMember).mockReturnValue(undefined)
    await expect(controller.getTree(signal())).rejects.toMatchObject({ code: 'goals/unauthenticated' })
    expect(tree).toHaveBeenCalledTimes(1)
  })

  it('projects recursive trees without binding definitions, history actors, or north star actors', async () => {
    const child = hostNode()
    const root = { ...hostNode(), children: [child] }
    const { controller, northStar } = fixture({ roots: [root] })
    northStar.mockReturnValue({ title: 'Aim', statement: 'Purpose', setBy: 'secret' })
    const view = await controller.getTree(signal())
    expect(view.northStar).toEqual({ title: 'Aim', statement: 'Purpose' })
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
      { authorize: expect.any(Function) })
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
    ctx.provide('objectives', { tree: () => [], northStar: () => undefined, registerResolver: () => () => {} } as never)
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

  it('sets north star, updates owned objectives, and removes owned objectives', async () => {
    const { controller, objective, setNorthStar, updateObjective, removeObjective } = fixture()
    const root = hostNode()
    objective.mockReturnValue({ ...root.objective, owner: { kind: 'human', principal: 'ada' }, state: 'active' })

    await expect(controller.setNorthStar({ title: '  North Star  ', statement: '  Build durable orgs  ' }, signal()))
      .resolves.toEqual({ title: 'North Star', statement: 'Build durable orgs' })
    expect(setNorthStar).toHaveBeenCalledWith(
      { title: 'North Star', statement: 'Build durable orgs' },
      { kind: 'human', principal: 'ada' },
    )
    await expect(controller.setNorthStar({ title: ' ', statement: 'x' }, signal()))
      .rejects.toMatchObject({ code: 'goals/invalid' })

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
