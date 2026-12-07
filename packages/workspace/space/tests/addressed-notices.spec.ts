/** Notices addressed to one person: assignment on agreement owner changes, and single-notice resolution. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose() })

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Notices')
  const member = await registry.inviteMember(space.id, null, 'Researcher', 'member', 'secret')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const task = await registry.createPage({ spaceId: space.id, title: 'Check evidence', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain' })
  const revision = () => registry.snapshot(space.id).taskMeta.find(meta => meta.pageId === task.page.id)?.revision ?? 1
  const assignments = () => registry.listAddressedNotices(space.id, member.principalId).filter(row => row.kind === 'assignment')
  return { ctx, registry, space, member, agent, taskId: task.page.id, revision, assignments }
}

it('notifies a person once when a task agreement hands them ownership', async () => {
  const { registry, member, agent, taskId, revision, assignments } = await fixture()
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId })
  expect(assignments()).toMatchObject([{ pageId: taskId, pageTitle: 'Check evidence', pageKind: 'task', summary: 'Check evidence' }])

  await registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId, objective: 'Unchanged owner' })
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: agent.id })
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: null })
  await registry.saveTask(taskId, revision(), { objective: 'No owner change' })
  expect(assignments()).toHaveLength(1)
})

it('keeps one assignment notice for a task a Team message dispatches to a person', async () => {
  const { registry, space, member } = await fixture()
  const dispatch = await registry.reserveTeamDispatch({ spaceId: space.id, actorId: 'owner', targetPrincipalId: member.principalId,
    requestId: 'one-notice', text: 'Review the measurement report' })
  const taskId = await registry.prepareTeamTask(dispatch.id)
  expect(registry.listAddressedNotices(space.id, member.principalId).filter(row => row.pageId === taskId))
    .toMatchObject([{ kind: 'assignment', summary: 'Review the measurement report' }])
})

it('lists only notices addressed to the viewer that they can still read, newest first', async () => {
  const { registry, space, member, taskId } = await fixture()
  const revisionId = registry.getPage(taskId)!.headRevisionId
  await registry.addComment({ pageId: taskId, revisionId, anchor: 'page', body: 'for everyone', authorId: 'owner' })
  await registry.addComment({ pageId: taskId, revisionId, anchor: 'page', body: 'for you', authorId: 'owner',
    mentionedPrincipalIds: [member.principalId] })
  expect(registry.listAddressedNotices(space.id, member.principalId).map(row => row.summary)).toEqual(['for you'])
  expect(registry.listAddressedNotices(space.id, 'owner')).toEqual([])

  await registry.trashPage(taskId)
  expect(registry.listAddressedNotices(space.id, member.principalId)).toEqual([])
})

it('archives exactly the addressed notice and refuses others', async () => {
  const { registry, space, member, taskId, revision, assignments } = await fixture()
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId })
  const [notice] = assignments()
  expect(await registry.resolveNotice(space.id, notice!.id, 'owner')).toBe('not-found')
  expect(await registry.resolveNotice(space.id, 'missing', member.principalId)).toBe('not-found')
  expect(await registry.resolveNotice('other-space', notice!.id, member.principalId)).toBe('not-found')
  expect(await registry.resolveNotice(space.id, notice!.id, member.principalId, () => false)).toBe('not-found')
  expect(await registry.resolveNotice(space.id, notice!.id, member.principalId)).toBe('resolved')
  expect(await registry.resolveNotice(space.id, notice!.id, member.principalId)).toBe('not-open')
  expect(assignments()[0]!.archivedAt).not.toBeNull()
})

it('orders several notices newest first', async () => {
  const { registry, space, member, taskId, revision } = await fixture()
  await registry.addComment({ pageId: taskId, revisionId: registry.getPage(taskId)!.headRevisionId, anchor: 'page',
    body: 'first', authorId: 'owner', mentionedPrincipalIds: [member.principalId] })
  await new Promise(resolve => setTimeout(resolve, 5))
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId })
  expect(registry.listAddressedNotices(space.id, member.principalId).map(row => row.kind)).toEqual(['assignment', 'mention'])
})

async function agreedTask(registry: SpaceRegistry, spaceId: string, ownerPersonId: string, actorId: string, requestId: string) {
  return await registry.createPage({ requestId, spaceId, title: 'Draft the summary', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: 'x', actorId,
    taskAgreement: { requestId, objective: 'Summarize', acceptanceCriteria: '', ownerPersonId } })
}

const addressedTo = (registry: SpaceRegistry, spaceId: string, principalId: string, pageId: string) =>
  registry.listAddressedNotices(spaceId, principalId).filter(row => row.kind === 'assignment' && row.pageId === pageId)

it('addresses the assignee of a task created with a human owner, once, and not a self-assignment', async () => {
  const { registry, space, member } = await fixture()
  const created = await agreedTask(registry, space.id, member.principalId, 'owner', 'create-for-member')
  await agreedTask(registry, space.id, member.principalId, 'owner', 'create-for-member')
  expect(addressedTo(registry, space.id, member.principalId, created.page.id))
    .toMatchObject([{ summary: 'Draft the summary', archivedAt: null }])

  const own = await agreedTask(registry, space.id, member.principalId, member.principalId, 'create-for-self')
  expect(addressedTo(registry, space.id, member.principalId, own.page.id)).toEqual([])
})

it('moves the open assignment notice to the new owner on handoff and on reassignment', async () => {
  const { registry, space, member, agent, taskId, revision } = await fixture()
  const second = await registry.inviteMember(space.id, null, 'Writer', 'member', 'secret-2')
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId })
  await registry.handoffTask(taskId, 'handoff-1', revision(), member.principalId, second.principalId, () => {})
  expect(addressedTo(registry, space.id, member.principalId, taskId)[0]!.archivedAt).not.toBeNull()
  expect(addressedTo(registry, space.id, second.principalId, taskId)).toMatchObject([{ archivedAt: null }])

  await registry.saveTask(taskId, revision(), { ownerPrincipalId: agent.id })
  expect(addressedTo(registry, space.id, second.principalId, taskId)[0]!.archivedAt).not.toBeNull()
})

it('does not notify a person who assigns the task to themselves', async () => {
  const { registry, space, member, taskId, revision } = await fixture()
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId }, undefined, member.principalId)
  expect(addressedTo(registry, space.id, member.principalId, taskId)).toEqual([])
})

it('announces a resolved notice as a Space change', async () => {
  const { registry, space, member, taskId, revision, assignments, ctx } = await fixture()
  await registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId })
  const reasons: string[] = []
  ctx.on('space/changed', ({ reason }) => { reasons.push(reason) })
  await registry.resolveNotice(space.id, assignments()[0]!.id, member.principalId)
  expect(reasons).toEqual(['notice-resolved'])
})

it('keeps a committed task save successful when the assignment notice cannot be written, and logs it', async () => {
  const { registry, space, member, taskId, revision, assignments, ctx } = await fixture()
  const warnings: unknown[][] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((...args: unknown[]) => { warnings.push(args) })
  Reflect.set(registry, 'addNotice', () => Promise.reject(new Error('disk full')))
  await expect(registry.saveTask(taskId, revision(), { ownerPrincipalId: member.principalId }))
    .resolves.toMatchObject({ ownerPrincipalId: member.principalId })
  await expect(agreedTask(registry, space.id, member.principalId, 'owner', 'create-with-failure')).resolves.toBeTruthy()
  expect(assignments()).toEqual([])
  expect(JSON.stringify(warnings.map(args => args.map(String)))).toContain('disk full')
})
