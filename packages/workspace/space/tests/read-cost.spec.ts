/** Reads through `ctx.spaceRegistry` rebind the caller context once, however many rows they check. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

it('checks page access for a whole Space without rebinding the caller context for each page', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  const space = await ctx.spaceRegistry.createSpace('Research')
  const reader = await ctx.spaceRegistry.inviteMember(space.id, null, 'Reader', 'member', 'secret')
  const addPage = async (title: string): Promise<string> => (await ctx.spaceRegistry.createPage({
    spaceId: space.id, title, kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })).page.id
  const first = await addPage('Page 0')
  const rebindsOf = (read: () => void): number => {
    const extend = vi.spyOn(Context.prototype, 'extend')
    read()
    const calls = extend.mock.calls.length
    extend.mockRestore()
    return calls
  }
  const onePage = rebindsOf(() => { ctx.spaceRegistry.snapshot(space.id, reader.principalId) })
  for (let index = 1; index <= 20; index += 1) await addPage(`Page ${String(index)}`)

  let pages = 0
  expect(rebindsOf(() => { pages = ctx.spaceRegistry.snapshot(space.id, reader.principalId).pages.length })).toBe(onePage)
  expect(pages).toBe(21)
  expect(rebindsOf(() => { ctx.spaceRegistry.resolveReadableRevision(first, reader.principalId) })).toBe(onePage)
  expect(rebindsOf(() => { ctx.spaceRegistry.assertPageAction(first, reader.principalId, 'read') })).toBe(onePage)
})
