/** Public document links and visitor comments: what a bearer opens, who may remove a comment, and what a deleted page keeps. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry, { spaceDomainSpec, spacePublicDocuments } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Public')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const member = (await registry.inviteMember(space.id, owner, 'Bo', 'member', 'password-bo')).principalId
  const guest = (await registry.inviteMember(space.id, owner, 'Gus', 'guest', 'password-gus')).principalId
  const addPage = () => registry.createPage({
    spaceId: space.id, title: 'Plan', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body', actorId: owner,
  })
  const { page, revision } = await addPage()
  const links = registry[spacePublicDocuments]()
  const publish = async (comments = true, pageId = page.id, revisionId = revision.id) =>
    (await links.publish(
      pageId, revisionId, undefined, { spaceId: space.id, principalId: owner }, () => undefined, undefined, comments)).token
  return { ctx, registry, space, owner, member, guest, page, links, publish, addPage }
}

it('takes comments only through a current link that allows them, and lists them oldest first', async () => {
  const { links, page, publish, addPage } = await fixture()
  const closed = await publish(false)
  expect(await links.addComment('not-a-token', { text: 'x' }, 5)).toBe('unavailable')
  expect(await links.addComment(closed, { text: 'x' }, 5)).toBe('unavailable')
  const token = await publish()
  expect(await links.addComment(closed, { text: 'x' }, 5)).toBe('unavailable')
  const other = await addPage()
  expect(await links.addComment(await publish(true, other.page.id, other.revision.id), { text: 'elsewhere' }, 1)).toBe('added')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-05-01T00:00:00Z'))
  for (const text of ['first', 'second']) expect(await links.addComment(token, { text }, 2)).toBe('added')
  expect(await links.addComment(token, { text: 'third' }, 2)).toBe('full')
  const shown = links.commentsOf(page.id)
  // Both were written in the same millisecond, so the id decides their order.
  expect(shown[0]!.id < shown[1]!.id).toBe(true)
  expect(shown.map(comment => comment.text).toSorted()).toEqual(['first', 'second'])
  expect(links.read(token)?.comments).toEqual(shown)
})

it('opens nothing once the stored link names another Space than its page', async () => {
  const { ctx, links, publish } = await fixture()
  const token = await publish()
  const table = ctx.storageDomain.get(spaceDomainSpec.name)!.table('public_document_links')
  for (const [digest, link] of table.entries()) await table.put(digest, { ...(link as object), spaceId: 'another-space' })
  expect(links.read(token)).toBeUndefined()
  expect(await links.addComment(token, { text: 'x' }, 5)).toBe('unavailable')
})

it('lets a member delete a visitor comment, and no guest, agent, or unknown id', async () => {
  const { registry, space, member, guest, page, links, publish } = await fixture()
  await links.addComment(await publish(), { text: 'spam' }, 5)
  const [comment] = registry.publicComments(page.id)
  const agent = await registry.upsertAgent({ spaceId: space.id, name: 'Helper', duty: '', instructions: 'Help',
    modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await expect(registry.deletePublicComment('missing', member)).rejects.toMatchObject({ code: 'page/not-found' })
  for (const actor of [guest, agent.id]) {
    await expect(registry.deletePublicComment(comment!.id, actor)).rejects.toMatchObject({ code: 'forbidden' })
  }
  expect(registry.publicComments(page.id)).toHaveLength(1)
  await expect(registry.deletePublicComment(comment!.id, member)).resolves.toEqual({ pageId: page.id })
  expect(registry.publicComments(page.id)).toEqual([])
})

it('removes the comments of a deleted or purged page, and restores them with an undone deletion', async () => {
  const { registry, page, links, publish, addPage } = await fixture()
  await links.addComment(await publish(), { text: 'kept' }, 5)
  const snapshot = registry.snapshotDeletedPage(page.id)!
  await registry.deletePage(page.id)
  expect(registry.publicComments(page.id)).toEqual([])
  await registry.restoreDeletedPage(snapshot)
  expect(registry.publicComments(page.id).map(comment => comment.text)).toEqual(['kept'])
  const other = await addPage()
  await links.addComment(await publish(true, other.page.id, other.revision.id), { text: 'gone' }, 5)
  await registry.trashPage(other.page.id)
  await registry.purgePage(other.page.id)
  expect(registry.publicComments(other.page.id)).toEqual([])
  expect(registry.publicComments(page.id)).toHaveLength(1)
})

it('keeps the owner rights of a signed-in account that owns the Space, and not of one that does not', async () => {
  const { registry, space, owner, member, addPage } = await fixture()
  const { page } = await addPage()
  await registry.setAudience(page.id, 'private', owner)
  const seen = (principalId: string) => {
    registry.setAccountScope({ mode: 'account', principalId } as never)
    return registry.snapshot(space.id, 'owner').pages.some(row => row.id === page.id)
  }
  expect(seen(owner)).toBe(true)
  expect(seen(member)).toBe(false)
})

it('names access targets only while their resolver is registered, and grants nothing to someone outside', async () => {
  const { registry, space, guest } = await fixture()
  const first = () => 'First'
  const second = () => 'Second'
  const stopFirst = registry.registerAccessTarget('file', first)
  const stopSecond = registry.registerAccessTarget('file', second)
  stopFirst()
  expect(registry.accessTargetTitle(space.id, 'file', 'a', guest)).toBe('Second')
  stopSecond()
  expect(registry.accessTargetTitle(space.id, 'file', 'a', guest)).toBeUndefined()
  expect(registry.hasAccessGrant(space.id, 'file', 'a', 'stranger')).toBe(false)
  expect(registry.accessRequests('another-space')).toEqual([])
  registry.registerAccessTarget('file', first)
  await registry.requestPageAccess({ spaceId: space.id, kind: 'file', pageId: 'a', requesterId: guest, level: 'write' })
  expect(registry.accessRequests(space.id)).toHaveLength(1)
  expect(registry.accessRequests('another-space')).toEqual([])
  expect(() => registry.accessTargetTitle(space.id, 'folder' as never, 'a', guest)).toThrow()
})
