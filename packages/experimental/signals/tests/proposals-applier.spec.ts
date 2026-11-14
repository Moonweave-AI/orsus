import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SpaceRegistry from '@moonweaveai/dsh-space'
import ProjectGraph from '@moonweaveai/dsh-project-graph'
import { defaultReplanApplier } from '../src/proposals-applier.ts'
import { ReplanConfig, ReplanInvalid, createReplanPlugin, type ReplanApplyRequest, type ReplanChange } from '../src/index.ts'
import { contexts } from './harness.ts'
import { bootReplans, proposalFor, OWNER } from './proposals-harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function fixture() {
  const h = await bootReplans({ withApplier: false, prepare: async (ctx) => {
    await ctx.plugin(SpaceRegistry)
    await ctx.plugin(ProjectGraph)
  } })
  const registry = h.ctx.spaceRegistry
  const space = await registry.createSpace('Research')
  const project = await registry.applyProject({ spaceId: space.id, actorId: 'owner', requestId: 'create', action: 'create',
    project: { title: 'Project' } })
  const task = await registry.createPage({ spaceId: space.id, parentId: project.projectId,
    title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', actorId: 'owner' })
  const change: ReplanChange = { op: 'update', target: { kind: 'task', id: task.page.id },
    patch: { ownerPrincipalId: 'new-owner', expectedRevision: 1 } }
  const proposal = await h.replans.submit(proposalFor((await h.space('a')).signal!.id, { changes: [change] }))
  const request: ReplanApplyRequest = { proposalId: proposal.id, changes: [change],
    approvedBy: { kind: 'human', principal: 'owner' }, route: 'coordinator' }
  const applier = defaultReplanApplier(h.ctx)!
  return { h, registry, space, project, task, change, proposal, request, applier }
}

it('leaves the applier unregistered without the optional services', () => {
  const ctx = new Context()
  contexts.push(ctx)
  expect(defaultReplanApplier(ctx)).toBeUndefined()
  ctx.provide('projectGraph', {} as ProjectGraph)
  expect(defaultReplanApplier(ctx)).toBeUndefined()
})

it('automatically writes a real task agreement and retains the proposal approval', async () => {
  const { h, registry, space, task, proposal, project } = await fixture()
  h.coordinator.current = { kind: 'human', principal: 'owner' }
  expect((await h.replans.apply(proposal.id, { kind: 'human', principal: 'owner' })).state).toBe('applied')
  const agreement = registry.snapshot(space.id, 'owner').taskMeta.find(row => row.pageId === task.page.id)
  expect(agreement).toMatchObject({ ownerPrincipalId: 'new-owner', revision: 2 })
  expect(h.replans.proposal(proposal.id)).toMatchObject({ receipt: { revisions: [] }, decidedBy: { kind: 'human', principal: 'owner' } })
  expect(h.ctx.projectGraph.taskRevision({ spaceId: space.id, projectId: project.projectId, actorId: 'owner' }, task.page.id)).toBe(2)
})

it('uses a later provider exclusively and restores the fallback when its fiber unloads', async () => {
  const { h, registry, space, task, proposal, change } = await fixture()
  const actor = { kind: 'human' as const, principal: 'owner' }
  h.coordinator.current = actor
  const fallbackWrite = vi.spyOn(h.ctx.projectGraph, 'setTaskOwner')
  const apply = vi.fn(() => Promise.resolve({ revisions: ['custom-revision'] }))
  const provider = await h.ctx.plugin({
    name: 'custom-replan-applier',
    inject: ['replans'],
    apply: (ctx) => { ctx.effect(() => ctx.replans.registerApplier({ apply })) },
  })

  expect(await h.replans.apply(proposal.id, actor)).toMatchObject({
    state: 'applied', receipt: { revisions: ['custom-revision'] },
  })
  await h.replans.recover()
  expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ proposalId: proposal.id }))
  expect(fallbackWrite).not.toHaveBeenCalled()

  await provider.dispose()
  const next = await h.replans.submit(proposalFor((await h.space('b')).signal!.id, { changes: [change] }))
  expect(await h.replans.apply(next.id, actor)).toMatchObject({ state: 'applied', receipt: { revisions: [] } })
  await h.replans.recover()
  expect(apply).toHaveBeenCalledTimes(1)
  expect(fallbackWrite).toHaveBeenCalledTimes(1)
  expect(registry.snapshot(space.id, 'owner').taskMeta.find(row => row.pageId === task.page.id))
    .toMatchObject({ ownerPrincipalId: 'new-owner', revision: 2 })
})

it('rejects unsupported edits before writing any task', async () => {
  const { applier, request, change, registry, space, task } = await fixture()
  const patches: ReplanChange['patch'][] = [{}, { ownerPrincipalId: '' }, { ownerPrincipalId: 'x', expectedRevision: '1' },
    { ownerPrincipalId: 1, expectedRevision: 1 }, { ownerPrincipalId: 'x', expectedRevision: 0 },
    { ownerPrincipalId: 'x', expectedRevision: 1.5 }, { ownerPrincipalId: 'x', expectedRevision: 1, title: 'x' }]
  for (const patch of patches) {
    await expect(applier.apply({ ...request, changes: [change, { ...change, patch }] })).rejects.toBeInstanceOf(ReplanInvalid)
  }
  await expect(applier.apply({ ...request, changes: [{ ...change, op: 'cancel' }] })).rejects.toBeInstanceOf(ReplanInvalid)
  await expect(applier.apply({ ...request, changes: [{ ...change, target: { kind: 'project', id: 'p' } }] }))
    .rejects.toBeInstanceOf(ReplanInvalid)
  await expect(applier.apply({ ...request, approvedBy: { kind: 'agent', resident: 'r' as never } }))
    .rejects.toBeInstanceOf(ReplanInvalid)
  expect(registry.snapshot(space.id, 'owner').taskMeta.find(row => row.pageId === task.page.id)?.ownerPrincipalId).not.toBe('new-owner')
})

it('propagates stale agreement and denied authorization failures', async () => {
  const { applier, request } = await fixture()
  await applier.apply(request)
  await expect(applier.apply(request)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' })
  await expect(applier.apply({ ...request, approvedBy: { kind: 'human', principal: 'outsider' },
    changes: request.changes.map(change => ({ ...change, patch: { ...change.patch, expectedRevision: 2 } })) }))
    .rejects.toThrow()
})

it('requires a task in an existing same-space project without ancestor cycles', async () => {
  const { applier, request, registry, task, project } = await fixture()
  const get = registry.getPage.bind(registry)
  const spy = vi.spyOn(registry, 'getPage')
  spy.mockImplementation(id => id === task.page.id ? undefined : get(id))
  await expect(applier.apply(request)).rejects.toThrow('task is unavailable')
  spy.mockImplementation(id => id === task.page.id ? { ...task.page, kind: 'content' } : get(id))
  await expect(applier.apply(request)).rejects.toThrow('task is unavailable')
  spy.mockImplementation(id => id === task.page.id ? { ...task.page, parentId: null } : get(id))
  await expect(applier.apply(request)).rejects.toThrow('no project')
  spy.mockImplementation(id => id === task.page.id ? { ...task.page, parentId: task.page.id } : get(id))
  await expect(applier.apply(request)).rejects.toThrow('no project')
  spy.mockImplementation(id => id === project.projectId ? undefined : get(id))
  await expect(applier.apply(request)).rejects.toThrow('project is unavailable')
  spy.mockImplementation((id) => {
    const page = get(id)
    return page !== undefined && id === project.projectId ? { ...page, spaceId: 'other' } : page
  })
  await expect(applier.apply(request)).rejects.toThrow('project is unavailable')
})

it('closes the domain if publication fails', async () => {
  const h = await bootReplans()
  const ctx = h.ctx
  const close = vi.fn(() => Promise.resolve())
  vi.spyOn(ctx.storageDomain, 'open').mockResolvedValue({ close } as never)
  vi.spyOn(ctx, 'provide').mockImplementation(() => { throw new Error('publication failed') })
  await expect(createReplanPlugin({ clock: h.clock }).apply(ctx, ReplanConfig({ ownerPrincipal: OWNER })))
    .rejects.toThrow('publication failed')
  expect(close).toHaveBeenCalledOnce()
})
