import { Context } from '@moonweaveai/cordis'
import { createHash } from 'node:crypto'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'

function jsonBody(value: RequestInit['body']): string {
  if (typeof value !== 'string') throw new Error('Expected JSON request body')
  return value
}

it('keeps Kugou Favorites and native History readable under different owner grants', async () => {
  const ctx = new Context()
  const guid = '12345678-1234-4234-8234-123456789abc'
  const mid = BigInt('0x' + createHash('md5').update(guid).digest('hex')).toString()
  const desktopRead = vi.fn<DesktopFeedProvider['read']>(async () => ({ status: 'ok', fetchedAt: '2026-11-06T00:00:00Z',
    items: [{ id: 'web', title: 'Kugou Favorites', content: { text: 'Cloud favorite songs', format: 'text' } }] }))
  const unavailable = async () => ({ status: 'unavailable' as const })
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    const endpoint = new URL(target instanceof Request ? target.url : target)
    expect(endpoint.origin).toBe('https://gateway.kugou.com')
    const data = endpoint.pathname === '/usercenter/v3/get_my_info' ? { userid: '42', nickname: 'Native listener' }
      : endpoint.pathname === '/playhistory/v1/get_songs' ? { userid: '42', has_more: 0, songs: [
        { mxid: 10, op: 1, ot: 1700000000, pc: 1, info: { mixsongid: 10, name: 'Kugou History' } },
      ] } : endpoint.pathname === '/kmr/v2/audio' ? [] : undefined
    if (data === undefined) throw new Error('Unexpected provider route')
    return Response.json({ status: 1, error_code: 0, data })
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController', signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    const owner = ctx.extend({ invocation }).feedController
    const source = owner.catalog().find(entry => entry.name === '酷狗音乐')
    if (!source) throw new Error('Missing Kugou source')
    ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: source.id, flows: ['F6'], loginFlows: ['F6'], autoFlows: ['F6'] }],
      accountKey: async () => 'kugou-web-account', read: desktopRead, search: unavailable, readItem: unavailable,
    })
    expect(source).toMatchObject({ issuer: 'kugou', accountFlows: ['F2', 'F6'], inputByFlow: { F6: 'channel' } })
    await expect(owner.readInput(source.id, 'F6', 'history')).resolves.toEqual({ status: 'unavailable' })
    expect(desktopRead).not.toHaveBeenCalled()
    await ctx.credentials.modifyRecord(credentialKey('feed-collector', 'kugou-native'), async () => ({ kind: 'grant', payload: {
      version: 1, revision: 'G'.repeat(43), grant: { account: 'Native listener', session: { userId: '42', token: 'fixture', device: { guid, mid } } },
    } }))
    const favorite = await owner.read(source.id, 'F6')
    if (favorite.status !== 'ok' || !favorite.items[0]?.ref) throw new Error('Missing favorite reference')
    expect(favorite.items[0].title).toBe('Kugou Favorites')
    expect(desktopRead.mock.calls[0]?.slice(0, 3)).toEqual([source.id, 'F6', undefined])
    const history = await owner.readInput(source.id, 'F6', 'history')
    if (history.status !== 'ok' || !history.items[0]?.ref) throw new Error('Missing history reference')
    expect(history.items[0].title).toBe('Kugou History')
    expect(desktopRead).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(await owner.disconnectIssuer('kugou')).toBe(true)
    await expect(owner.readItem(history.items[0].ref)).resolves.toEqual({ status: 'unavailable' })
    await expect(owner.readItem(favorite.items[0].ref)).resolves.toMatchObject({ status: 'ok', content: { text: 'Cloud favorite songs' } })
    await expect(owner.readInput(source.id, 'F6', 'history')).resolves.toEqual({ status: 'unavailable' })
    expect(desktopRead).toHaveBeenCalledTimes(1)
  } finally {
    fetcher.mockRestore()
    await ctx.fiber.dispose()
  }
})

it('keeps the public Eventbrite organizer selector separate from the owner OAuth selector', async () => {
  const ctx = new Context()
  const proof = 'Z'.repeat(43)
  const state = 'eventbrite.' + 'S'.repeat(43)
  const url = 'https://www.eventbrite.com/e/example-tickets-1234'
  const broker = 'https://auth.moonweaveai.org'
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
    const endpoint = new URL(target instanceof Request ? target.url : target)
    if (endpoint.origin === broker) {
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${proof}`)
      if (endpoint.pathname === '/oauth/feeds/detail') {
        expect(JSON.parse(jsonBody(init?.body))).toEqual({ state, source: 'eventbrite', id: '1234', resource: '43/91' })
        return Response.json({ items: [{ id: '1234', title: 'Authorized selection', content: { text: '<p>Event body</p>', format: 'html' } }] })
      }
      expect(endpoint.pathname).toBe('/oauth/feeds/read')
      expect(JSON.parse(jsonBody(init?.body))).toEqual({ state, flow: 'F5', resource: '43/91' })
      return Response.json({ items: [{ id: '1234', title: 'Authorized selection', url }] })
    }
    expect(endpoint.origin).toBe('https://www.eventbrite.com')
    if (endpoint.href === url) {
      expect(new Headers(init?.headers).get('authorization')).toBeNull()
      return new Response(`<link rel="canonical" href="${url}"><main><div data-testid="event-details"></div>
        <section data-testid="section-wrapper-overview"><div class="Overview-example__summary">Public overview</div></section></main>`)
    }
    expect(endpoint.pathname).toBe('/api/v3/organizers/91/events/')
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    return Response.json({ events: [{ id: '1234', organizer_id: '91', name: { text: 'Public organizer' }, url, listed: true, status: 'live' }],
      pagination: { page_number: 1, has_more_items: false } })
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, { timeoutMs: 1000, maxBytes: 4096, maxItems: 10, refreshIntervalMs: 60000,
      maxInputReads: 1, maxInputRedirects: 0, mastodonAuthorizationTimeoutMs: 300000, authorizationBroker: broker })
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer,
      request: { namespace: 'feeds', method: 'readInput', args: {} },
      service: 'feedController',
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    const owner = ctx.extend({ invocation }).feedController
    const source = owner.catalog().find(entry => entry.name === 'Eventbrite')!
    expect(source).toMatchObject({ issuer: 'eventbrite', accountFlows: ['F5'] })
    expect(source.available).toContain('F5')
    expect(await owner.readInput(source.id, 'F5', '43/91')).toEqual({ status: 'unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    const key = credentialKey('feed-collector', 'issuer')
    await ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant',
      payload: { version: 1, grants: { eventbrite: { state, proof, broker, account: 'Organizer' } } } }))
    const publicRead = await owner.readInput(source.id, 'F5', '91')
    expect(publicRead).toMatchObject({ status: 'ok', items: [{ title: 'Public organizer' }] })
    if (publicRead.status !== 'ok' || !publicRead.items[0]?.ref) throw new Error('Expected retained public event')
    await expect(owner.readItem(publicRead.items[0].ref)).resolves.toMatchObject({ content: { text: 'Public overview' } })
    const issued = await owner.readInput(source.id, 'F5', '43/91')
    expect(issued).toMatchObject({ status: 'ok', items: [{ title: 'Authorized selection' }] })
    if (issued.status !== 'ok' || !issued.items[0]?.ref) throw new Error('Expected retained issuer item')
    expect(source.capabilities).toMatchObject({ nativeSearch: true, nativeRead: true })
    expect(await owner.readItem(issued.items[0].ref)).toMatchObject({ status: 'ok',
      content: { kind: 'full', origin: 'native', text: '<p>Event body</p>' } })
    const issuedReadCount = () => fetcher.mock.calls.filter(([target]) => (typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).startsWith(broker)).length
    expect(issuedReadCount()).toBe(2)
    expect(await ctx.feedController.readInput(source.id, 'F5', '43/91')).toEqual({ status: 'unavailable' })
    expect(issuedReadCount()).toBe(2)
  } finally {
    fetcher.mockRestore()
    await ctx.fiber.dispose()
  }
})

it('routes explicit Discord Web selections and bot selections through distinct account fences', async () => {
  const ctx = new Context()
  const broker = 'https://auth.moonweaveai.org'
  const state = 'discord.' + 'S'.repeat(43)
  const proof = 'P'.repeat(43)
  const channel = '110000000000000001/120000000000000001'
  const web = `web/${channel}`
  let actor: string | null = 'desktop-discord-actor'
  const unavailable = async () => ({ status: 'unavailable' as const })
  const desktopRead = vi.fn<DesktopFeedProvider['read']>(async () => ({
    status: 'ok', fetchedAt: '2026-11-06T00:00:00Z',
    items: [{ id: 'native', title: 'Discord Web result', content: { text: 'Authorized body', format: 'text' } }],
  }))
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
    const requestUrl = typeof target === 'string' ? target : target instanceof URL ? target.href : target.url
    expect(requestUrl).toBe(`${broker}/oauth/feeds/read`)
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${proof}`)
    expect(JSON.parse(jsonBody(init?.body))).toEqual({ state, flow: 'F3', resource: channel })
    return Response.json({ items: [{ id: 'bot', title: 'Discord bot result' }] })
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({ authorizationBroker: broker }))
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer,
      request: { namespace: 'feeds', method: 'readInput', args: {} },
      service: 'feedController',
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    try {
      const owner = ctx.extend({ invocation }).feedController
      const source = owner.catalog().find(entry => entry.name === 'Discord公开公告频道')
      if (!source) throw new Error('Missing Discord source')
      ctx.provide('desktopFeedProvider', {
        catalog: () => [{ id: source.id, flows: ['F3', 'F5'], loginFlows: ['F3', 'F5'],
          inputFlows: { F3: 'channel', F5: 'channel' }, autoFlows: ['F3', 'F5'] }],
        accountKey: async () => actor, read: desktopRead, search: unavailable, readItem: unavailable,
      })
      expect(await owner.readInput(source.id, 'F3', channel)).toEqual({ status: 'unavailable' })
      const native = await owner.readInput(source.id, 'F3', web)
      if (native.status !== 'ok' || !native.items[0]?.ref) throw new Error('Missing retained Discord Web item')
      expect(native.items[0].title).toBe('Discord Web result')
      expect(desktopRead.mock.calls[0]?.slice(0, 3)).toEqual([source.id, 'F3', web])
      expect(fetcher).not.toHaveBeenCalled()
      await ctx.credentials.modifyRecord(credentialKey('feed-collector', 'issuer'), async () => ({ kind: 'grant',
        payload: { version: 1, grants: { discord: { state, proof, broker, account: 'Bot-authorized owner' } } } }))
      expect(await owner.readInput(source.id, 'F3', channel)).toMatchObject({ status: 'ok', items: [{ title: 'Discord bot result' }] })
      expect(desktopRead).toHaveBeenCalledTimes(1)
      expect(fetcher).toHaveBeenCalledTimes(1)
      actor = null
      expect(await owner.readInput(source.id, 'F3', web)).toEqual({ status: 'unavailable' })
      expect(await owner.readItem(native.items[0].ref)).toEqual({ status: 'unavailable' })
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      await peer.dispose()
    }
  } finally {
    fetcher.mockRestore()
    await ctx.fiber.dispose()
  }
})
