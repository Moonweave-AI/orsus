import { expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry from '../src/index.ts'

it('preserves every Session work-set revision when concurrently switching logical spaces', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
    const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(SpaceRegistry)
    const registry = ctx.spaceRegistry
    const first = await registry.createSpace('Research', null)
    const second = await registry.createSpace('Experiments', null)
    const bind = (spaceId: string) => registry.bindWorkSet({ spaceId, authorizedBy: 'owner', runId: null,
      sessionId: 'ordinary-conversation', purpose: 'conversation', aiMemberId: null, readablePageIds: [],
      writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
      toolPreset: 'read-only', maxTokens: null, instruction: null })
    const before = await bind(first.id)
    const switched = await Promise.all([bind(second.id), bind(first.id)])
    expect([before, ...switched].map(item => item.revision)).toEqual([1, 2, 3])
    expect(new Set([before, ...switched].map(item => item.id)).size).toBe(3)
    for (const saved of [before, ...switched]) {
      expect(registry.snapshot(saved.spaceId, 'owner').workSets.find(item => item.id === saved.id)).toEqual(saved)
    }
    expect(registry.getSessionWorkSet('ordinary-conversation')).toEqual(switched[1])
  } finally { await ctx.fiber.dispose() }
})
