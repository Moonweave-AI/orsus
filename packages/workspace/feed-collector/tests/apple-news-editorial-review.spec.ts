/** A retained editorial result cannot outlive revocation during the Host's final ownership check. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AppleNewsEditorialCacheAccount, parseAppleNewsEditorialRecords } from '../src/apple-news-editorial-cache-provider.ts'
import type { AppleNewsCachedChannelProvider } from '../src/apple-news-cache-provider.ts'
import type { AppleNewsNativeFeedProvider } from '../src/apple-news-native-provider.ts'
import FeedController from '../src/index.ts'

it.each(['F1', 'F4'] as const)('discards %s metadata when its final Host credential snapshot completes after revoke', async (flow) => {
  const ctx = new Context(), lifetime = new AbortController()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const records = new Map<string, CredentialRecord>()
  const snapshot = parseAppleNewsEditorialRecords({ configs: [{ key: 'synthetic-config', record: {
    base: { identifier: 'synthetic-config', record_type: 7 }, todayFeedTopStoriesArticleIDs: ['Aabcdefghijklmnopqrstuv'],
  } }], lists: [] }, 'top-stories', 1, '2026-11-07T00:00:00.000Z')
  for (const purpose of ['saved', 'channel-cache', 'following-cache']) {
    records.set(credentialKey('feed-collector', `apple-news-native-${purpose}`),
      { kind: 'grant', payload: { untouched: purpose } })
  }
  const previous = structuredClone([...records])
  let metadataReturned = false, postMetadataCredentials = 0
  const provider = new AppleNewsEditorialCacheAccount({
    readRecord: async (key) => {
      const value = records.get(key)
      // The provider's terminal authorization consumes two reads; the next pair belongs to Host retention.
      if (metadataReturned && ++postMetadataCredentials === 4) { entered.resolve(undefined); await release.promise }
      return value
    },
    modifyRecord: async (key, update) => {
      const value = await update(records.get(key)); if (value !== undefined) records.set(key, value)
      return records.get(key)
    },
  }, lifetime.signal, { maxBytes: 1_048_576, maxItems: 10, timeoutMs: 5000 }, {
    available: () => true, scope: async () => 'synthetic-editorial-directory', validate: async () => {},
    read: async () => snapshot,
  }, async (input) => {
    metadataReturned = true
    const url = input instanceof Request ? input.url : String(input)
    return new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Editorial story">
      <meta name="apple-itunes-app" content="app-id=1066498020, app-argument=${url}">`)
  })
  const saved: AppleNewsNativeFeedProvider = { available: () => false, connection: async () => 'disconnected',
    connect: async () => 'disconnected', disconnect: async () => false, dispose: () => {}, accountKey: async () => null,
    read: async () => undefined }
  const channel: AppleNewsCachedChannelProvider = { available: () => false, connection: async () => 'disconnected',
    connect: async () => 'disconnected', disconnect: async () => false, dispose: () => {}, accountKey: async () => null,
    read: async () => undefined }
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain); ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry); await ctx.plugin(MemoryCredentials)
    ctx.provide('appleNewsNativeFeedProvider', saved); ctx.provide('appleNewsCachedChannelProvider', channel)
    ctx.provide('appleNewsCachedFollowingProvider', channel); ctx.provide('appleNewsEditorialCacheProvider', provider)
    await ctx.plugin(FeedController, FeedController.Config({ maxItems: 10 }))
    const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: lifetime.signal, uplink: async function* () {} }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(row => row.name === 'Apple News')
    if (!source) throw new Error('Missing Apple News source')
    expect(await feeds.connectAppleNewsEditorialCache(lifetime.signal)).toEqual({ ok: true, value: 'connected' })
    const reading = feeds.read(source.id, flow)
    await entered.promise
    expect(await feeds.disconnectAppleNewsEditorialCache()).toEqual({ ok: true, value: true })
    release.resolve(undefined)
    expect(await reading).toEqual({ status: 'unavailable' })
    expect(await feeds.search({ source: source.id, mode: 'collected', query: 'Editorial' })).toMatchObject({ status: 'ok', items: [] })
    for (const [key, value] of previous) expect(records.get(key)).toEqual(value)
  } finally {
    release.resolve(undefined); lifetime.abort(); provider.dispose(); await peer.dispose(); await ctx.fiber.dispose()
  }
})
