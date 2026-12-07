/** Separate cache consent reaches manual/scheduled collection without granting access through Saved Stories. */
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AppleNewsCachedChannelAccount, type AppleNewsCacheSystem, type AppleNewsChannelId } from '../src/apple-news-cache-provider.ts'
import type { AppleNewsArticleId, AppleNewsLocalAccountKey, AppleNewsNativeFeedProvider } from '../src/apple-news-native-provider.ts'
import FeedController from '../src/index.ts'

it('requires independent cache consent, retains selected-channel summaries and revokes only that scope', async () => {
  const ctx = new Context(), lifetime = new AbortController()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const channel = brandString<AppleNewsChannelId>('Tabcdefghijklmnopqrstuv')
  const article = brandString<AppleNewsArticleId>('Aabcdefghijklmnopqrstuv')
  const records = new Map<string, CredentialRecord>()
  const store = {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key)); if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
  }
  const system: AppleNewsCacheSystem = { available: () => true, scope: vi.fn(async () => 'synthetic-owner-cache'),
    validate: vi.fn(async () => {}), read: vi.fn(async () => [{ feedID: channel, sourceChannelID: channel, articleID: article, order: '100' }]) }
  const provider = new AppleNewsCachedChannelAccount(store, lifetime.signal, { maxBytes: 1_048_576, maxItems: 10, timeoutMs: 5000 },
    system, async () => new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Cached publisher story">
      <meta property="og:description" content="Cached publisher synopsis"><meta name="apple-itunes-app" content="app-id=1066498020, app-argument=https://apple.news/${article}">`))
  const saved: AppleNewsNativeFeedProvider = { available: () => true, connection: async () => 'connected', connect: async () => 'connected',
    disconnect: async () => true, dispose: () => {}, accountKey: async () => brandString<AppleNewsLocalAccountKey>('saved-scope'),
    read: async () => [{ id: 'saved-story', title: 'Saved story' }] }
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain); ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry); await ctx.plugin(MemoryCredentials)
    ctx.provide('appleNewsNativeFeedProvider', saved); ctx.provide('appleNewsCachedChannelProvider', provider)
    await ctx.plugin(FeedController, FeedController.Config({ maxItems: 10 }))
    const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: lifetime.signal, uplink: async function* () {} }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(row => row.name === 'Apple News')!
    expect(source.nativeAppleNewsCacheFlows).toEqual(['F5'])
    expect(source.accountFlows).toEqual(expect.arrayContaining(['F5', 'F6']))
    expect(await feeds.appleNewsLocalConnection()).toEqual({ ok: true, value: 'connected' })
    expect(await feeds.readInput(source.id, 'F5', `https://apple.news/${channel}`)).toEqual({ status: 'unavailable' })
    expect(system.scope).not.toHaveBeenCalled()
    expect(await ctx.feedController.connectAppleNewsCache(lifetime.signal)).toEqual({ ok: false, code: 'unavailable' })
    expect(await feeds.connectAppleNewsCache(lifetime.signal)).toEqual({ ok: true, value: 'connected' })
    expect(await feeds.readInput(source.id, 'F5', 'Publisher name')).toEqual({ status: 'unavailable' })
    const result = await feeds.readInput(source.id, 'F5', `https://apple.news/${channel}`)
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained cached summary')
    const ref = result.items[0].ref
    const detail = await feeds.readItem(ref)
    if (detail.status !== 'ok' || detail.content.kind === 'unavailable') throw new Error('Expected cached summary text')
    expect(detail.content.text).toContain('Cached publisher synopsis')
    expect(await feeds.search({ source: source.id, mode: 'collected', query: 'cached' })).toMatchObject({ status: 'ok', items: [{ ref }] })
    await feeds.upsertSubscription({ source: source.id, flow: 'F5', resource: `https://apple.news/${channel}`, enabled: true })
    await expect.poll(async () => (await feeds.listSubscriptions()).items[0]?.snapshot?.items[0]?.ref).toBe(ref)
    expect(await feeds.disconnectAppleNewsCache()).toEqual({ ok: true, value: true })
    expect(await feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect((await feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
    expect(await feeds.appleNewsLocalConnection()).toEqual({ ok: true, value: 'connected' })
    expect(await feeds.read(source.id, 'F6')).toMatchObject({ status: 'ok', items: [{ title: 'Saved story' }] })
  } finally { lifetime.abort(); provider.dispose(); await peer.dispose(); await ctx.fiber.dispose() }
})
