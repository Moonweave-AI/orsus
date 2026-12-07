/** Task ownership receipts and private knowledge drafts use the same Space publication path as ordinary pages. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })
async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(SpaceRegistry)
  const space = ctx.spaceRegistry
  const root = await space.createSpace('Work')
  const task = await space.createPage({ spaceId: root.id, title: 'Task', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', actorId: 'owner' })
  await space.saveTask(task.page.id, 1, { ownerPrincipalId: 'resident' })
  return { ctx, space, root, task }
}

describe('offboarding Space writes', () => {
  it('commits an ownership receipt, rejects different replays, and preserves later task edits', async () => {
    const h = await fixture()
    await h.space.handoffTask(h.task.page.id, 'op', 2, 'resident', 'successor', () => undefined)
    await h.space.saveTask(h.task.page.id, 3, { ownerPrincipalId: 'later-owner' })
    await h.space.handoffTask(h.task.page.id, 'op', 2, 'resident', 'successor', () => undefined)
    expect(h.space.snapshot(h.root.id).taskMeta[0]?.ownerPrincipalId).toBe('later-owner')
    await expect(h.space.handoffTask(h.task.page.id, 'op', 2, 'resident', 'other', () => undefined)).rejects.toThrow()
    await expect(h.space.handoffTask(h.task.page.id, 'fresh', 2, 'resident', 'other', () => undefined)).rejects.toThrow()
    await expect(h.space.handoffTask(h.task.page.id, '', 4, 'later-owner', '', () => undefined)).rejects.toThrow()
    await expect(h.space.handoffTask(h.task.page.id, 'denied', 4, 'later-owner', 'next', () => { throw new Error('denied') }))
      .rejects.toThrow('denied')
  })

  it('never silently transfers terminal tasks after the inventory was captured', async () => {
    const h = await fixture()
    await h.space.transitionTask(h.task.page.id, 'cancelled', 'owner')
    await expect(h.space.handoffTask(h.task.page.id, 'op', 2, 'resident', 'successor', () => undefined)).rejects.toThrow()
    expect(h.space.snapshot(h.root.id).taskMeta[0]?.ownerPrincipalId).toBe('resident')
  })

  it('publishes private draft bytes with independent ACL and request deduplication', async () => {
    const h = await fixture()
    const other = await h.space.inviteMember(h.root.id, 'owner', 'Reader', 'member', 'password')
    const librarian = await h.space.inviteMember(h.root.id, 'owner', 'Librarian', 'admin', 'password')
    const input = { requestId: 'draft', spaceId: h.root.id, actorId: librarian.principalId, title: 'Knowledge draft',
      kind: 'content' as const, bodyKind: 'prose' as const, mediaType: 'text/plain', text: 'private facts', privateDraft: true as const }
    const draft = await h.space.createPage(input)
    expect(draft.page.aclMode).toBe('restrict')
    expect(h.space.resolveReadableRevision(draft.page.id, librarian.principalId)?.text).toBe('private facts')
    expect(h.space.grantsFor(draft.page.id).map(grant => grant.granteePrincipalId)).toEqual([librarian.principalId])
    expect(h.space.snapshot(h.root.id).pageMeta.find(item => item.pageId === draft.page.id)?.audience).toBe('private')
    expect(h.space.resolveReadableRevision(draft.page.id, other.principalId)).toBeUndefined()
    expect((await h.space.createPage(input)).page.id).toBe(draft.page.id)
    const { requestId, ...withoutRequest } = input
    const { actorId, ...withoutActor } = input
    expect([requestId, actorId]).toEqual([input.requestId, input.actorId])
    await expect(h.space.createPage(withoutRequest)).rejects.toThrow()
    await expect(h.space.createPage(withoutActor)).rejects.toThrow()
    await expect(h.space.createPage({ ...input, kind: 'task' })).rejects.toThrow()
  })
})
