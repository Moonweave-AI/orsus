/** Public Steam selectors and the signed-in Desktop account lists use separate readers. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import FeedController from '../src/index.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

it('routes only exact own Steam selections to Desktop and fences saved items to that session', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const accountA = 'a'.repeat(64)
  let account: string | null = accountA
  const read = vi.fn<DesktopFeedProvider['read']>(async (_source, _flow, selector, _signal, expected) =>
    expected !== undefined && expected === account && selector
      ? { status: 'ok', fetchedAt: '2026-11-06T00:00:00Z', items: [{ id: selector, title: 'Own ' + selector }] }
      : { status: 'auth-required' })
  const unavailable = async () => ({ status: 'unavailable' as const })
  const publicWishlist = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
    expect(url).toBe('https://api.steampowered.com/IWishlistService/GetWishlist/v1/?steamid=76561198000000001')
    return { url, statusCode: 200, truncated: false, body: { kind: 'text', content: '{"response":{"items":[]}}' } }
  })
  const game = 'https://store.steampowered.com/app/730'
  const publicFeed = vi.fn(async (input: RequestInfo | URL) => {
    expect(requestUrl(input)).toBe('https://store.steampowered.com/feeds/news/app/730/')
    return new Response('<rss><channel><item><title>Official update</title><link>https://store.steampowered.com/news/app/730/view/123</link></item></channel></rss>')
  })
  vi.stubGlobal('fetch', publicFeed)
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'readInput', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(value => value.name === 'Steam')!.id
    ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: source, flows: ['F2', 'F6'], loginFlows: ['F2', 'F6'], autoFlows: ['F2', 'F6'],
        inputFlows: { F2: 'channel', F6: 'channel' } }],
      accountKey: async () => account, read, search: unavailable, readItem: unavailable,
    })
    const retainedRef: unknown = expect.any(String)
    for (const [flow, selector] of [['F2', 'friends'], ['F2', 'followed'], ['F6', 'wishlist'], ['F6', 'recent']] as const) {
      await expect(feeds.readInput(source, flow, selector)).resolves.toMatchObject({
        status: 'ok', items: [{ id: selector, ref: retainedRef }],
      })
      expect(read).toHaveBeenLastCalledWith(source, flow, selector, expect.any(AbortSignal), accountA)
    }
    await feeds.upsertSubscription({ source, flow: 'F6', resource: 'wishlist', enabled: true })
    await expect.poll(async () => (await feeds.listSubscriptions()).items[0]?.snapshot)
      .toMatchObject({ items: [{ id: 'wishlist' }] })
    const collected = await feeds.search({ source, flow: 'F2', mode: 'collected', query: 'friends' })
    if (collected.status !== 'ok' || !collected.items[0]) throw new Error('Expected retained Steam account item')
    account = 'b'.repeat(64)
    await expect(feeds.readItem(collected.items[0].ref)).resolves.toEqual({ status: 'unavailable' })
    expect((await feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
    account = null
    await expect(feeds.readInput(source, 'F2', 'friends')).resolves.toEqual({ status: 'unavailable' })
    await expect(ctx.feedController.readInput(source, 'F6', 'recent')).resolves.toEqual({ status: 'unavailable' })
    await expect(feeds.readInput(source, 'F2', game)).resolves.toMatchObject({ items: [{ title: 'Official update' }] })
    await expect(feeds.readInput(source, 'F6', '76561198000000001')).resolves.toMatchObject({ status: 'ok', items: [] })
    expect(read).toHaveBeenCalledTimes(5)
    expect(publicFeed).toHaveBeenCalledTimes(1)
    expect(publicWishlist).toHaveBeenCalledTimes(1)
  } finally {
    publicWishlist.mockRestore()
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
