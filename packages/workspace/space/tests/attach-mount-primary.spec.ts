/** Attaching a new mount updates the Space's active mountWorkspaceId and emits mount-attached. */
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

it('updates space.mountWorkspaceId when attaching a directory over an auto-mounted scratch workspace', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)

  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Files space')
  await registry.setMount(space.id, 'auto-scratch-ws')
  expect(registry.getSpace(space.id)?.mountWorkspaceId).toBe('auto-scratch-ws')

  const reasons: string[] = []
  ctx.on('space/changed', (event: { readonly spaceId: string; readonly reason: string }) => {
    if (event.spaceId === space.id) reasons.push(event.reason)
  })

  await registry.attachMount(space.id, 'user-mounted-folder', 'Project', null)
  expect(registry.getSpace(space.id)?.mountWorkspaceId).toBe('user-mounted-folder')
  expect(reasons).toContain('mount-attached')
})
