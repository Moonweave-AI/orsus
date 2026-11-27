/** Task assignee changes move the page assignee and agreement owner together, under membership checks. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function boot() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return ctx.spaceRegistry
}

it('assigns a task to a person or AI member, notifies the new person and records who changed it', async () => {
  const registry = await boot()
  const space = await registry.createSpace('Assignees')
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const person = await registry.inviteMember(space.id, owner.id, 'Grace', 'member', 'password-grace')
  const guest = await registry.inviteMember(space.id, owner.id, 'Linus', 'guest', 'password-linus')
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Builder', duty: '', instructions: 'Build.',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const { page } = await registry.createPage({ spaceId: space.id, title: 'Check totals', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/markdown', text: '', actorId: owner.principalId })
  const meta = () => registry.snapshot(space.id, owner.principalId).taskMeta.find(item => item.pageId === page.id)

  await expect(registry.assignTask(page.id, 1, guest.principalId, owner.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.assignTask(page.id, 1, 'stranger', owner.principalId)).rejects.toMatchObject({ code: 'page/forbidden' })
  await expect(registry.assignTask(page.id, 9, person.principalId, owner.principalId))
    .rejects.toMatchObject({ code: 'page/revision-conflict' })

  const human = await registry.assignTask(page.id, meta()?.revision ?? 1, person.principalId, owner.principalId)
  expect(human.ownerPrincipalId).toBe(person.principalId)
  expect(registry.getPage(page.id)).toMatchObject({ assigneeAgentId: null, status: 'queued' })
  const notices = () => registry.snapshot(space.id, person.principalId).notices
    .filter(notice => notice.kind === 'assignment' && notice.recipientPrincipalId === person.principalId && notice.archivedAt === null)
  expect(notices()).toHaveLength(1)

  const machine = await registry.assignTask(page.id, human.revision, agent.id, owner.principalId)
  expect(machine.ownerPrincipalId).toBe(agent.id)
  expect(registry.getPage(page.id)?.assigneeAgentId).toBe(agent.id)
  expect(notices()).toHaveLength(0)

  const cleared = await registry.assignTask(page.id, machine.revision, null, owner.principalId)
  expect(cleared.ownerPrincipalId).toBeNull()
  expect(registry.getPage(page.id)?.assigneeAgentId).toBeNull()
  expect(registry.teamActivity({ spaceId: space.id, actorId: owner.principalId, limit: 50, cursor: null }).items
    .filter(item => item.action === 'task-assigned').map(item => item.actorId))
    .toEqual([owner.principalId, owner.principalId, owner.principalId])
})
