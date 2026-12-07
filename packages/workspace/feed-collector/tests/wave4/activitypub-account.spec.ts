import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../../src/index.ts'
import { MastodonAccount } from '../../src/mastodon.ts'

it('reads ActivityPub F2 with the owner’s Mastodon-compatible grant and shares its account fence', async () => {
  const ctx = new Context()
  const accountKey = vi.spyOn(MastodonAccount.prototype, 'accountKey').mockResolvedValue('account-fence')
  const read = vi.spyOn(MastodonAccount.prototype, 'read').mockResolvedValue([
    { id: 'one', title: 'From the authenticated home timeline' },
  ])
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, {
      timeoutMs: 1000, maxBytes: 4096, maxItems: 10, refreshIntervalMs: 60_000,
      maxInputReads: 1, maxInputRedirects: 0, mastodonAuthorizationTimeoutMs: 300_000,
      authorizationBroker: 'https://auth.moonweaveai.org',
    })
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'read', args: {} },
        service: 'feedController', signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const feeds = ctx.extend({ invocation }).feedController
      const alias = feeds.catalog().find(source => source.name === 'ActivityPub实例')!
      expect(alias).toMatchObject({ mastodon: true, accountFlows: ['F2'] })
      expect(await ctx.feedController.read(alias.id, 'F2')).toEqual({ status: 'unavailable' })
      expect(read).not.toHaveBeenCalled()
      expect(await feeds.read(alias.id, 'F2')).toMatchObject({
        status: 'ok', items: [{ id: 'one', title: 'From the authenticated home timeline' }],
      })
      expect(read).toHaveBeenCalledWith('F2')
      const query = { source: alias.id, query: 'authenticated home', mode: 'collected' as const }
      expect(await feeds.search(query)).toMatchObject({ status: 'ok', items: [{ item: { id: 'one' } }] })
      accountKey.mockResolvedValue(null)
      expect(await feeds.read(alias.id, 'F2')).toEqual({ status: 'unavailable' })
      expect(await feeds.search(query)).toMatchObject({ status: 'ok', items: [] })
    } finally {
      await owner.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
    read.mockRestore()
    accountKey.mockRestore()
  }
})
