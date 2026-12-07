/** Native editorial caches require their own consent and retain exact cached views without current-region claims. */
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AppleNewsEditorialCacheAccount, type AppleNewsEditorialCacheSystem, type AppleNewsEditorialCacheView } from '../src/apple-news-editorial-cache-provider.ts'
import { AppleNewsCacheError, type AppleNewsCacheAccountKey } from '../src/apple-news-cache-types.ts'
import type { AppleNewsCachedChannelProvider } from '../src/apple-news-cache-provider.ts'
import type { AppleNewsArticleId, AppleNewsLocalAccountKey, AppleNewsNativeFeedProvider } from '../src/apple-news-native-provider.ts'
import FeedController from '../src/index.ts'

it('fences both cached editorial views under separate consent, reports ambiguity and preserves the other three purposes', async () => {
  const ctx = new Context(), lifetime = new AbortController()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const first = brandString<AppleNewsArticleId>('Aabcdefghijklmnopqrstuv')
  const second = brandString<AppleNewsArticleId>('A1111111111111111111111')
  const cacheModifiedAt = '2026-11-06T05:00:00.000Z'
  const records = new Map<string, CredentialRecord>()
  for (const purpose of ['saved', 'channel-cache', 'following-cache']) {
    records.set(credentialKey('feed-collector', `apple-news-native-${purpose}`),
      { kind: 'grant', payload: { version: 1, revision: 'a'.repeat(64), scope: 'b'.repeat(64) } })
  }
  const previous = structuredClone([...records])
  const store = {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key)); if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
  }
  let ambiguous = true
  const system: AppleNewsEditorialCacheSystem = { available: () => true, scope: vi.fn(async () => 'synthetic-editorial-store'),
    validate: vi.fn(async () => { if (ambiguous) throw new AppleNewsCacheError('ambiguous-cache') }),
    read: vi.fn(async (view: AppleNewsEditorialCacheView) => ({ configID: 'unique-cached-config', ...(view === 'trending' && { listID: 'referenced-trending' }),
      articleIDs: view === 'top-stories' ? [first, second] : [second, first], cacheModifiedAt })) }
  const metadata = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    return new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Editorial ${url.pathname}">
      <meta property="og:description" content="Publisher synopsis"><meta name="apple-itunes-app" content="app-id=1066498020, app-argument=${url.href}">`)
  })
  const provider = new AppleNewsEditorialCacheAccount(store, lifetime.signal,
    { maxBytes: 1_048_576, maxItems: 10, timeoutMs: 5000 }, system, metadata)
  const saved: AppleNewsNativeFeedProvider = { available: () => true, connection: async () => 'connected', connect: async () => 'connected',
    disconnect: async () => true, dispose: () => {}, accountKey: async () => brandString<AppleNewsLocalAccountKey>('saved-scope'),
    read: async () => [] }
  const channel: AppleNewsCachedChannelProvider = { available: () => true, connection: async () => 'connected', connect: async () => 'connected',
    disconnect: async () => true, dispose: () => {}, accountKey: async () => brandString<AppleNewsCacheAccountKey>('channel-scope'),
    read: async () => [] }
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
    const source = feeds.catalog().find(row => row.name === 'Apple News')!
    expect(source.nativeAppleNewsEditorialCacheFlows).toEqual(['F1', 'F4'])
    expect(await feeds.read(source.id, 'F1')).toEqual({ status: 'unavailable' })
    expect(await feeds.read(source.id, 'F4')).toEqual({ status: 'unavailable' })
    expect(system.scope).not.toHaveBeenCalled(); expect(metadata).not.toHaveBeenCalled()
    expect(await ctx.feedController.connectAppleNewsEditorialCache(lifetime.signal)).toEqual({ ok: false, code: 'unavailable' })
    expect(await feeds.connectAppleNewsEditorialCache(lifetime.signal)).toEqual({ ok: true, value: 'ambiguous-cache' })
    expect([...records]).toEqual(previous)
    ambiguous = false
    expect(await feeds.connectAppleNewsEditorialCache(lifetime.signal)).toEqual({ ok: true, value: 'connected' })
    const refs = []
    for (const flow of ['F1', 'F4'] as const) {
      const result = await feeds.read(source.id, flow)
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained editorial-cache summary')
      expect(result.items.map(item => item.id)).toEqual(flow === 'F1' ? [first, second] : [second, first])
      expect(result.items[0].summary).toContain(cacheModifiedAt)
      expect(result.items[0].summary).toContain('active region unverified')
      expect(result.items[0]).not.toHaveProperty('publishedAt')
      const ref = result.items[0].ref; refs.push(ref)
      const detail = await feeds.readItem(ref)
      if (detail.status !== 'ok' || detail.content.kind === 'unavailable') throw new Error('Expected retained cache summary')
      expect(detail.content.kind).toBe('summary'); expect(detail.content.text).toContain(cacheModifiedAt)
      await feeds.upsertSubscription({ source: source.id, flow, enabled: true })
      await expect.poll(async () => (await feeds.listSubscriptions()).items.find(item => item.flow === flow)?.snapshot?.items[0]?.ref)
        .toBe(ref)
    }
    const search = await feeds.search({ source: source.id, mode: 'collected', query: 'local cache' })
    if (search.status !== 'ok') throw new Error('Expected collected cached editorial search')
    expect(search.items).toHaveLength(4)
    expect(await feeds.disconnectAppleNewsEditorialCache()).toEqual({ ok: true, value: true })
    for (const ref of refs) expect(await feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect((await feeds.listSubscriptions()).items.every(item => item.snapshot === undefined)).toBe(true)
    expect(await feeds.appleNewsLocalConnection()).toEqual({ ok: true, value: 'connected' })
    expect(await feeds.appleNewsCacheConnection()).toEqual({ ok: true, value: 'connected' })
    expect(await feeds.appleNewsFollowingCacheConnection()).toEqual({ ok: true, value: 'connected' })
    for (const [key, value] of previous) expect(records.get(key)).toEqual(value)
  } finally { lifetime.abort(); provider.dispose(); await peer.dispose(); await ctx.fiber.dispose() }
})
