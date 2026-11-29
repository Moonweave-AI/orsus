/** Home writes (task capture and checklist dismissal) and the plugin's storage and tool wiring. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { Context } from '@moonweaveai/cordis'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { pageMutationRevision, SpaceStateError } from '@moonweaveai/dsh-space'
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
  const createInboxTask = vi.fn(async (input: { requestId: string }, authorize: () => void) => {
    authorize()
    return { page: { id: `inbox-${input.requestId}` }, projectId: 'inbox-project' }
  })
  const createPage = vi.fn(async (_input: object, authorize: () => void) => {
    authorize()
    return { page: { id: 'page-1' } }
  })
  const pages = new Map<string, object>()
  const getPage = vi.fn((id: string) => pages.get(id))
  const trashPage = vi.fn(async (_id: string, _preconditions: { authorize: () => void; expectedStateRevision: string }) => ({}))
  const assertPageAction = vi.fn()
  ctx.provide('spaceRegistry', { captureTask: capture, createInboxTask, createPage, getPage, trashPage, assertPageAction } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  await mountMemoryStorageDomain(ctx)
  const blocks = await ctx.storageDomain.open(plannerBlockDomain)
  const controller = new HomeController(ctx, { ...Config({}), blocks })
  return { controller, capture, blocks, createInboxTask, createPage, pages, getPage, trashPage, assertPageAction }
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

describe('task capture with a project or an owner', () => {
  const person = { kind: 'person', id: 'you' } as const
  const agent = { kind: 'agent', id: 'agent-1' } as const

  it('files an assigned task in the Inbox project when no project is named', async () => {
    const { controller, capture, createInboxTask } = await fixture()
    await expect(controller.capture({ ...request, assignee: person }, signal()))
      .resolves.toEqual({ id: 'inbox-r-1', projectId: 'inbox-project', spaceId: 'space-1' })
    expect(capture).not.toHaveBeenCalled()
    expect(createInboxTask.mock.calls[0]?.[0]).toMatchObject({
      spaceId: 'space-1', actorId: 'me', title: 'Ship it', inboxProjectTitle: 'Inbox',
      taskAgreement: { requestId: 'home-capture:r-1', objective: 'Ship it', acceptanceCriteria: '', ownerPersonId: 'you' },
    })
    await controller.capture({ ...request, requestId: 'r-2', assignee: agent }, signal())
    expect(createInboxTask.mock.calls[1]?.[0]).toMatchObject({ assigneeAgentId: 'agent-1', taskAgreement: { objective: 'Ship it' } })
    expect(createInboxTask.mock.calls[1]?.[0]).not.toHaveProperty('taskAgreement.ownerPersonId')
  })

  it('files a task in the chosen project as queued work, or with its agreement when owned', async () => {
    const { controller, createPage } = await fixture()
    await expect(controller.capture({ ...request, projectId: 'project-9' }, signal()))
      .resolves.toEqual({ id: 'page-1', projectId: 'project-9', spaceId: 'space-1' })
    expect(createPage.mock.calls[0]?.[0]).toMatchObject({
      kind: 'task', initialTaskProjectId: 'project-9', status: 'queued', mediaType: 'text/markdown',
      plannedTask: { objective: 'Ship it', acceptanceCriteria: '' },
    })
    await controller.capture({ ...request, projectId: 'project-9', assignee: agent }, signal())
    expect(createPage.mock.calls[1]?.[0]).toMatchObject({
      assigneeAgentId: 'agent-1', mediaType: 'text/plain', taskAgreement: { objective: 'Ship it' },
    })
    expect(createPage.mock.calls[1]?.[0]).not.toHaveProperty('plannedTask')
  })

  it('stops an assigned capture when the Peer changed', async () => {
    const { controller, createPage } = await fixture()
    createPage.mockImplementationOnce(async (_input, authorize) => {
      vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ spaceId: 'space-1', principalId: 'you' } as never)
      authorize()
      return { page: { id: 'never' } }
    })
    await expect(controller.capture({ ...request, projectId: 'project-9' }, signal())).rejects.toMatchObject({ code: 'home/unauthenticated' })
  })
})

describe('task capture with a due date', () => {
  const due = '2026-12-01T00:00:00.000Z'

  it('files an unassigned dated task for the capturing member through the Inbox project', async () => {
    const { controller, capture, createInboxTask } = await fixture()
    await controller.capture({ ...request, due }, signal())
    expect(capture).not.toHaveBeenCalled()
    expect(createInboxTask.mock.calls[0]?.[0]).toMatchObject({
      taskAgreement: { ownerPersonId: 'me', dueAt: due, objective: 'Ship it' },
    })
  })

  it('keeps the due date for an agent owner and in a chosen project, without a person owner on the agent', async () => {
    const { controller, createInboxTask, createPage } = await fixture()
    await controller.capture({ ...request, due, assignee: { kind: 'agent', id: 'agent-1' } }, signal())
    expect(createInboxTask.mock.calls[0]?.[0]).toMatchObject({ assigneeAgentId: 'agent-1', taskAgreement: { dueAt: due } })
    expect(createInboxTask.mock.calls[0]?.[0]).not.toHaveProperty('taskAgreement.ownerPersonId')
    await controller.capture({ ...request, due, projectId: 'project-9' }, signal())
    expect(createPage.mock.calls[0]?.[0]).toMatchObject({ taskAgreement: { dueAt: due, ownerPersonId: 'me' } })
  })

  it.each(['tomorrow', '2026-12-01', '2026-12-01T00:00:00Z', '2026-02-31T00:00:00.000Z'])('refuses the due text %s', async (bad) => {
    const { controller, createInboxTask } = await fixture()
    await expect(controller.capture({ ...request, due: bad }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(createInboxTask).not.toHaveBeenCalled()
  })
})

describe('capture undo', () => {
  const page = { id: 'task-1', spaceId: 'space-1', title: 'Ship it', lifecycle: 'active' }

  it('returns the page revision with the captured task', async () => {
    const { controller, pages } = await fixture()
    pages.set('task-1', page)
    await expect(controller.capture(request, signal())).resolves
      .toEqual({ id: 'task-1', projectId: 'project-1', spaceId: 'space-1', revision: pageMutationRevision(page as never) })
  })

  it('trashes the task at that revision for a member who may write it', async () => {
    const { controller, pages, trashPage, assertPageAction } = await fixture()
    pages.set('task-1', page)
    await expect(controller.undoCapture({ id: 'task-1', revision: 'rev-1' }, signal())).resolves.toEqual({ outcome: 'undone' })
    const preconditions = trashPage.mock.calls[0]?.[1]
    expect(preconditions?.expectedStateRevision).toBe('rev-1')
    preconditions?.authorize()
    expect(assertPageAction).toHaveBeenCalledWith('task-1', 'me', 'write')
  })

  it('reports a changed task, refuses other refusals and unknown pages, and stops when the Peer changed', async () => {
    const { controller, pages, trashPage } = await fixture()
    await expect(controller.undoCapture({ id: 'task-1', revision: 'rev-1' }, signal())).rejects.toMatchObject({ code: 'gateway/bad-request' })
    pages.set('task-1', page)
    trashPage.mockRejectedValueOnce(new SpaceStateError('page/revision-conflict', 'changed'))
    await expect(controller.undoCapture({ id: 'task-1', revision: 'old' }, signal())).resolves.toEqual({ outcome: 'changed' })
    trashPage.mockRejectedValueOnce(new SpaceStateError('task/active-run', 'running'))
    await expect(controller.undoCapture({ id: 'task-1', revision: 'rev-1' }, signal()))
      .rejects.toMatchObject({ code: 'home/capture-denied', details: { reason: 'task/active-run' } })
    const failure = new Error('disk')
    trashPage.mockRejectedValueOnce(failure)
    await expect(controller.undoCapture({ id: 'task-1', revision: 'rev-1' }, signal())).rejects.toBe(failure)
    trashPage.mockImplementationOnce(async (_id, preconditions) => {
      vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ spaceId: 'space-1', principalId: 'you' } as never)
      preconditions.authorize()
      return {}
    })
    await expect(controller.undoCapture({ id: 'task-1', revision: 'rev-1' }, signal())).rejects.toMatchObject({ code: 'home/unauthenticated' })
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
