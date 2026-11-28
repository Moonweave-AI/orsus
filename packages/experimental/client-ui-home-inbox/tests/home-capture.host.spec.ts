/** Home writes (task capture and checklist dismissal) and the plugin's storage and tool wiring. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { Context } from '@moonweaveai/cordis'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import * as plugin from '../src/index.ts'
import { Config, HomeController } from '../src/home/controller.ts'
import { plannerBlockDomain } from '../src/planner/block-storage.ts'

vi.mock('@moonweaveai/dsh-experimental-space-peer-auth', () => ({ verifiedSpaceMember: vi.fn() }))

const ME = { kind: 'space-member', spaceId: 'space-1', principalId: 'me' } as never
const roots: Context[] = []

beforeEach(() => { vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(ME) })

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
})

type Capture = (input: Record<string, string>, authorize: () => void) => Promise<{ id: string; projectId: string }>

async function fixture(captureTask: Capture = (_input, authorize) => {
  authorize()
  return Promise.resolve({ id: 'task-1', projectId: 'project-1' })
}) {
  const ctx = new Context()
  roots.push(ctx)
  ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
  const capture = vi.fn(captureTask)
  ctx.provide('spaceRegistry', { captureTask: capture } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  await mountMemoryStorageDomain(ctx)
  const blocks = await ctx.storageDomain.open(plannerBlockDomain)
  const controller = new HomeController(ctx, { ...Config({}), blocks })
  return { controller, capture, blocks }
}

const signal = () => new AbortController().signal
const request = { title: '  Ship it  ', requestId: 'r-1', inboxProjectTitle: ' Inbox ' }

describe('task capture', () => {
  it('files the trimmed task for the authenticated member and names their Space', async () => {
    const { controller, capture } = await fixture()
    await expect(controller.capture(request, signal())).resolves
      .toEqual({ id: 'task-1', projectId: 'project-1', spaceId: 'space-1' })
    expect(capture.mock.calls[0]?.[0]).toEqual({
      spaceId: 'space-1', actorId: 'me', requestId: 'r-1', title: 'Ship it', inboxProjectTitle: 'Inbox',
    })
  })

  it.each([
    ['a blank title', { title: '  ' }],
    ['a long title', { title: 'x'.repeat(301) }],
    ['a blank project name', { inboxProjectTitle: ' ' }],
    ['a long project name', { inboxProjectTitle: 'x'.repeat(301) }],
    ['a blank request id', { requestId: ' ' }],
    ['a long request id', { requestId: 'x'.repeat(201) }],
  ])('refuses %s before writing', async (_label, patch) => {
    const { controller, capture } = await fixture()
    await expect(controller.capture({ ...request, ...patch }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(capture).not.toHaveBeenCalled()
  })

  it.each([
    ['another Space', { spaceId: 'space-2', principalId: 'me' }],
    ['another member', { spaceId: 'space-1', principalId: 'you' }],
  ])('stops publication when the Peer now belongs to %s', async (_label, next) => {
    const { controller } = await fixture((_input, authorize) => {
      vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue(next as never)
      authorize()
      return Promise.resolve({ id: 'never', projectId: 'never' })
    })
    await expect(controller.capture(request, signal())).rejects.toMatchObject({ code: 'home/unauthenticated' })
  })

  it('reports a Space refusal as a denial and rethrows anything else', async () => {
    const denied = await fixture(() => Promise.reject(new SpaceStateError('page/forbidden', 'no')))
    await expect(denied.controller.capture(request, signal()))
      .rejects.toMatchObject({ code: 'home/capture-denied', details: { reason: 'page/forbidden' } })
    const failure = new Error('disk full')
    const broken = await fixture(() => Promise.reject(failure))
    await expect(broken.controller.capture(request, signal())).rejects.toBe(failure)
  })
})

describe('checklist preference', () => {
  it('stores the dismissal once, undoes it, and refuses a Peer that changed before the write', async () => {
    const { controller, blocks } = await fixture()
    const stored = () => blocks.table('home_checklists').get(JSON.stringify(['space-1', 'me']))
    await controller.setChecklistDismissed(true, signal())
    await expect(controller.setChecklistDismissed(true, signal())).resolves.toEqual({ dismissed: true })
    expect(stored()).toBe(true)
    await controller.setChecklistDismissed(false, signal())
    expect(stored()).toBeUndefined()
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValueOnce(ME)
      .mockReturnValueOnce({ spaceId: 'space-1', principalId: 'you' } as never)
    await expect(controller.setChecklistDismissed(true, signal())).rejects.toMatchObject({ code: 'home/unauthenticated' })
    expect(stored()).toBeUndefined()
  })
})

describe('plugin wiring', () => {
  const config = () => plugin.Config({}) as plugin.PluginConfig

  it('closes the calendar storage when its first transaction fails', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const failure = new Error('corrupt')
    const close = vi.fn(async () => {})
    const open = vi.fn(async () => ({ transaction: () => Promise.reject(failure), close }))
    ctx.provide('storageDomain', { open } as never)
    await expect(plugin.apply(ctx, config())).rejects.toBe(failure)
    expect(close).toHaveBeenCalledOnce()
  })

  it('mounts the Planner proposal tool where a tool registry exists', async () => {
    const ctx = new Context()
    roots.push(ctx)
    const close = vi.fn(async () => {})
    ctx.provide('storageDomain', { open: async () => ({ transaction: async () => {}, close }) } as never)
    const agents = { list: vi.fn(() => []), get: () => undefined }
    ctx.provide('agents', agents as never)
    ctx.provide('tools', { register: () => () => {} } as never)
    ctx.provide('spaceRegistry', {} as never)
    await plugin.apply(ctx, config())
    await vi.waitFor(() => { expect(agents.list).toHaveBeenCalled() })
  })
})
