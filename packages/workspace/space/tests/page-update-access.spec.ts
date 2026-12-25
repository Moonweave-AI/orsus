/** A page update tells listeners whether it left who may open the page unchanged. */
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

it('marks a rename as keeping access, and a move or an access mode change as not', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Notes')
  const draft = (title: string) => ({ spaceId: space.id, title, kind: 'content' as const, bodyKind: 'prose' as const, mediaType: 'text/plain' })
  const { page: parent } = await registry.createPage(draft('Parent'))
  const { page } = await registry.createPage(draft('Draft'))
  const updates: (true | undefined)[] = []
  ctx.on('space/changed', ({ reason, accessKept }) => { if (reason === 'page-updated') updates.push(accessKept) })

  await registry.updatePage(page.id, { title: 'Plan' })
  await registry.updatePage(page.id, { parentId: parent.id })
  await registry.updatePage(page.id, { aclMode: 'restrict' })
  await registry.updatePage(page.id, { title: 'Plan v2', aclMode: 'restrict' })
  expect(updates).toEqual([true, undefined, undefined, true])
})
