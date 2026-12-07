import { Context } from '@moonweaveai/cordis'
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

it('opens a retained Messari report with the current owner grant and preserves public collection', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  const broker = 'https://broker.example'
  const author = 'carlos-gonzalez-campo'
  const id = '6a913939-3161-4497-bd0b-0331d5c19822'
  const slug = 'etherfi-banking-on-growth'
  const title = 'EtherFi: Banking on Growth'
  const url = 'https://app.blockworks.com/report/' + slug
  const credential = credentialKey('feed-collector', 'issuer')
  const installGrant = (revision: string) => ctx.credentials.modifyRecord(credential, async () => ({
    kind: 'grant',
    payload: { version: 1, grants: {
      blockworks: { state: 'blockworks.' + revision.repeat(43), account: revision, proof: revision.repeat(43), broker },
    } },
  }))
  let mode: 'allowed' | 'denied' | 'replaced' = 'allowed'
  let brokerReads = 0
  const fetcher: typeof fetch = async (target, init) => {
    const request = new Request(target, init)
    const address = new URL(request.url)
    if (address.origin === broker) {
      brokerReads++
      expect(address.pathname).toBe('/oauth/feeds/detail')
      expect(request.headers.get('authorization')).toBe('Bearer ' + 'A'.repeat(43))
      expect(await request.json()).toEqual({ state: 'blockworks.' + 'A'.repeat(43), source: 'blockworks', resource: author, id })
      if (mode === 'denied') return new Response(null, { status: 403 })
      if (mode === 'replaced') await installGrant('B')
      return Response.json({ items: [{ id, title, content: { text: 'Entitled report', format: 'text' } }] })
    }
    expect(address.origin).toBe('https://app.blockworks.com')
    expect(request.headers.has('authorization')).toBe(false)
    if (address.pathname === '/api/research/author-articles') {
      expect(address.searchParams.get('authorSlug')).toBe(author)
      return Response.json({ hasNextPage: false, articles: [{
        id, slug, title, authors: [{ slug: author }], publishDate: '2026-10-28T16:18:01.661Z',
      }] })
    }
    expect(address.pathname).toBe('/api/research/articles/' + slug)
    return Response.json({ id, canonicalUrl: url, type: 'strapi_article', subscriptionTier: 'ENTERPRISE', contentPreview: [] })
  }
  vi.stubGlobal('fetch', fetcher)
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const storageDomain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', storageDomain)
    ctx.provide('storageDomain', storageDomain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({ authorizationBroker: broker }))
    const invocation: RemoteInvocation = {
      peer: owner, request: { namespace: 'feeds', method: 'readItem', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(value => value.name === 'Messari')!
    expect(source).toMatchObject({ issuer: 'blockworks', available: ['F4', 'F5'], accountFlows: [], capabilities: { nativeRead: true } })
    await feeds.upsertSubscription({ source: source.id, flow: 'F5', resource: author, enabled: true })
    const ref = await vi.waitFor(async () => {
      const result = await feeds.search({ source: source.id, flow: 'F5', mode: 'collected', query: title })
      if (result.status !== 'ok' || !result.items[0]) throw new Error('Expected the retained public report')
      return result.items[0].ref
    })
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
    expect(brokerReads).toBe(0)
    await installGrant('A')
    await expect(feeds.readItem(ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'full', origin: 'native', text: 'Entitled report' },
    })
    mode = 'denied'
    await expect(feeds.readItem(ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'unavailable', reason: 'account-access' },
    })
    mode = 'replaced'
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
    expect(brokerReads).toBe(3)
  } finally {
    await owner.dispose()
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('retains native issuer details and selected subscriptions only for the owning account generation', async () => {
  const ctx = new Context()
  const broker = 'https://broker.example'
  const key = credentialKey('feed-collector', 'issuer')
  const installGrant = (revision: string) => ctx.credentials.modifyRecord(key, async () => ({
    kind: 'grant',
    payload: { version: 1, grants: Object.fromEntries(['linear', 'google', 'microsoft', 'roboflow'].map(provider => [
      provider, { state: `${provider}.${revision.repeat(43)}`, account: revision, proof: revision.repeat(43), broker },
    ])) },
  }))
  const id = 'issue:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const item = { id, title: 'ENG-1 Issue', url: 'https://linear.app/engineering/issue/ENG-1/issue' }
  const driveItem = { id: 'driveFile12345', title: 'Drive metadata hit' }
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    const url = new URL(new Request(input).url)
    expect(url.origin).toBe(broker)
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer ' + 'A'.repeat(43))
    const value: unknown = await new Request(input, options).json()
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an issuer request object')
    const body = value as Record<string, unknown>
    if (body.source === 'roboflow') {
      expect(body.state).toMatch(/^roboflow\./)
      expect(url.pathname).toBe('/oauth/feeds/search')
      expect(body.query).toBe('hard hats')
      return Response.json({ items: [{
        id: '/example/hats', title: 'Hard Hats', summary: 'Dataset catalog description',
        url: 'https://universe.roboflow.com/example/hats',
      }] })
    }
    if (body.source === 'google-drive') {
      expect(body.state).toMatch(/^google\./)
      if (url.pathname === '/oauth/feeds/search') {
        expect(body.query).toBe('drive file')
        return Response.json({ items: [driveItem] })
      }
      if (url.pathname === '/oauth/feeds/read') {
        expect(body).toMatchObject({ flow: 'F2', resource: driveItem.id + '/folder' })
        return Response.json({ items: [{ id: 'drive-activity:1', title: 'Recent edit' }] })
      }
      expect(url.pathname).toBe('/oauth/feeds/detail')
      expect(body.id).toBe(driveItem.id)
      return Response.json({ items: [{ ...driveItem, summary: 'Authorized file description' }] })
    }
    expect(body.source).toBe('linear')
    if (url.pathname === '/oauth/feeds/search') {
      expect(body.query).toBe('native query')
      return Response.json({ items: [item] })
    }
    expect(url.pathname).toBe('/oauth/feeds/detail')
    expect(body.id).toBe(id)
    return Response.json({ items: [{ ...item, content: { text: 'Private issue description', format: 'text' } }] })
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const storageDomain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', storageDomain)
    ctx.provide('storageDomain', storageDomain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await installGrant('A')
    vi.stubGlobal('fetch', fetcher)
    try {
      await ctx.plugin(FeedController, {
        timeoutMs: 1000, maxBytes: 65536, maxItems: 30, refreshIntervalMs: 60000,
        maxInputReads: 1, maxInputRedirects: 0, mastodonAuthorizationTimeoutMs: 60000, authorizationBroker: broker,
      })
    } finally {
      vi.unstubAllGlobals()
    }
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer: owner,
        request: { namespace: 'feeds', method: 'search', args: {} },
        service: 'feedController',
        signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const service = ctx.extend({ invocation }).feedController
      const source = service.catalog().find(value => value.name === 'Linear项目动态')!
      expect(source.nativeSearchFlows).toContain('F3')
      expect(source.capabilities).toMatchObject({ nativeRead: true })
      const found = await service.search({ source: source.id, mode: 'native', query: 'native query' })
      if (found.status !== 'ok') throw new Error('Expected native issuer result')
      const ref = found.items[0]!.ref
      expect(await service.readItem(ref)).toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: 'Private issue description' },
      })
      expect(fetcher).toHaveBeenCalledTimes(2)
      const drive = service.catalog().find(value => value.name === 'Google Drive变更流')!
      const teams = service.catalog().find(value => value.name === 'Microsoft Teams频道公告')!
      const exchange = service.catalog().find(value => value.name === 'Microsoft 365 Exchange Online')!
      expect(drive.nativeSearchFlows).toEqual(['F6'])
      expect(drive.inputFlows).toContain('F2')
      expect(teams.capabilities).toMatchObject({ nativeSearch: false, nativeRead: false })
      expect(exchange.nativeSearchFlows).toContain('F6')
      const driveHit = await service.search({ source: drive.id, mode: 'native', query: 'drive file' })
      if (driveHit.status !== 'ok') throw new Error('Expected authorized Drive result')
      const driveRef = driveHit.items[0]!.ref
      expect(await service.readItem(driveRef)).toMatchObject({
        status: 'ok', content: { kind: 'summary', origin: 'native', text: 'Authorized file description' },
      })
      expect(await service.search({ source: teams.id, mode: 'native', query: 'private mail' })).toEqual({ status: 'unavailable' })
      expect(fetcher).toHaveBeenCalledTimes(4)
      const subscription = { source: drive.id, flow: 'F2' as const, enabled: true, resource: driveItem.id + '/folder' }
      await expect(service.upsertSubscription({ ...subscription, resource: undefined })).rejects.toThrow('Unsupported feed subscription')
      await service.upsertSubscription(subscription)
      await vi.waitFor(async () => {
        expect(await service.listSubscriptions()).toMatchObject({ items: [{
          ...subscription, lastStatus: 'ok', snapshot: { items: [{ id: 'drive-activity:1' }] },
        }] })
      })
      const roboflow = service.catalog().find(value => value.name === 'Roboflow Universe')!
      expect(roboflow).toMatchObject({ issuer: 'roboflow', accountFlows: ['F2', 'F5'], nativeSearchFlows: ['F1'],
        capabilities: { nativeSearch: true, nativeRead: false } })
      const results = await service.search({ source: roboflow.id, mode: 'native', query: 'hard hats' })
      if (results.status !== 'ok') throw new Error('Expected Roboflow search result')
      const roboflowRef = results.items[0]!.ref
      expect(await service.readItem(roboflowRef)).toMatchObject({
        status: 'ok', content: { kind: 'summary', text: 'Dataset catalog description' },
      })
      await installGrant('B')
      expect(await service.readItem(ref)).toEqual({ status: 'unavailable' })
      expect(await service.readItem(driveRef)).toEqual({ status: 'unavailable' })
      expect((await service.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
      expect(await service.readItem(roboflowRef)).toEqual({ status: 'unavailable' })
      expect(fetcher).toHaveBeenCalledTimes(6)
    } finally { await owner.dispose() }
  } finally {
    await ctx.fiber.dispose()
  }
})
