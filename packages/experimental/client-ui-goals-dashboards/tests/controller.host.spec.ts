/** Space isolation, data minimization, cancellation, and Host plugin lifecycle. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { ObjectiveNode } from '@moonweaveai/dsh-experimental-objectives'
import * as plugin from '../src/index.ts'
import { Config, GoalsController } from '../src/goals/controller.ts'
import { hostNode } from './support.host.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

function fixture(options: { invocation?: boolean; memberSpace?: string | null; roots?: readonly ObjectiveNode[] } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  ctx.root.accessor('invocation', { get: () => options.invocation === false ? undefined : { peer: {} } })
  const member = options.memberSpace === null ? undefined : { spaceId: options.memberSpace ?? 'space' }
  ctx.provide('verifiedSpaceMember', vi.fn(() => member) as never)
  const tree = vi.fn(() => options.roots ?? [])
  const northStar = vi.fn((): { title: string; statement: string; setBy: string } | undefined => undefined)
  ctx.provide('objectives', { tree, northStar } as never)
  const controller = new GoalsController(ctx, Config({ spaceId: 'space' }))
  return { ctx, controller, tree, northStar }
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
    await expect(controller.getTree(signal())).resolves.toEqual({ roots: [] })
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
    expect(() => Config(input as Config)).toThrow()
  })

  it('mounts and removes the controller without replacing objectives', async () => {
    const ctx = new Context()
    roots.push(ctx)
    ctx.provide('objectives', { tree: () => [], northStar: () => undefined } as never)
    ctx.provide('verifiedSpaceMember', (() => undefined) as never)
    const objectives = ctx.objectives
    const fiber = ctx.plugin(plugin, { spaceId: 'space' })
    await fiber.await()
    expect(ctx.get('goalsPage')).toBeInstanceOf(GoalsController)
    expect(ctx.objectives).toBe(objectives)
    await fiber.dispose()
    expect(ctx.get('goalsPage')).toBeUndefined()
    expect(plugin.name).toBe('client-ui-goals-dashboards')
  })
})
