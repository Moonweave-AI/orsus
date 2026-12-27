/** A wire view leaves bodies out and bounds receipts; differences applied to a held view rebuild the new view. */
import { expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'
import { applySnapshotChanges, snapshotView, SnapshotViews } from '../src/snapshot-view.ts'

it('sends bodies on demand only, keeps the newest receipts, and rebuilds a view from its differences', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Views')
  const owner = await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')
  const create = async (title: string, text: string) => (await registry.createPage({ spaceId: space.id, title,
    kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text, actorId: owner.principalId })).page.id
  const long = `# Heading\n\n\`\`\`\n\nThe first sentence.\n${'filler line\n'.repeat(2_000)}`
  await create('Long', long)
  const bounds = { limit: 2, maxAgeMs: 60_000 }
  const view = () => snapshotView(registry.snapshot(space.id, owner.principalId), bounds, Date.now())

  const before = view()
  expect(before.revisions.map(revision => [revision.bodyOmitted, revision.text, revision.blocks]))
    .toContainEqual([true, null, []])
  expect(before.revisions.find(revision => revision.preview?.startsWith('# Heading'))?.preview)
    .toContain('The first sentence.')
  expect(JSON.stringify(before).length).toBeLessThan(long.length)

  const views = new SnapshotViews(2)
  const cursor = views.remember('viewer', before)
  for (const title of ['B', 'C', 'D']) await create(title, 'short')
  const after = view()
  expect(after.receipts).toHaveLength(2)
  expect(after.receipts).toEqual(registry.snapshot(space.id, owner.principalId).receipts.slice(-2))
  expect(snapshotView(registry.snapshot(space.id, owner.principalId), bounds, Date.now() + 120_000).receipts).toEqual([])

  const update = views.update('viewer', cursor, after)
  expect(update.snapshot).toBeNull()
  const received = JSON.parse(JSON.stringify(before)) as typeof before
  expect(applySnapshotChanges(received, update.changes ?? '')).toEqual(JSON.parse(JSON.stringify(after)))
  expect((update.changes ?? '').length).toBeLessThan(JSON.stringify(after).length)

  // Another viewer's cursor, an evicted one, and none are all answered with a whole view.
  expect(views.update('other', update.cursor, after).snapshot).toBe(after)
  expect(views.update('viewer', cursor, after).snapshot).toBe(after)
  expect(views.update('viewer', null, after).changes).toBeNull()
  await ctx.fiber.dispose()
})
