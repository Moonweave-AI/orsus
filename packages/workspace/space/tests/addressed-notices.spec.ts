/** Notices addressed to one person: assignment on agreement owner changes, and single-notice resolution. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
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
  return { registry, space, member, agent, taskId: task.page.id, revision, assignments }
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
