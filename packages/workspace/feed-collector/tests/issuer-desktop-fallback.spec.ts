/** Host arbitration between an issuer grant and the Desktop source's own session. */
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import { expect, it, vi } from 'vitest'
import { registerConversationAuthorization } from '../../../api/space-controller/src/conversation-native.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '../../../test-support/agent-loop-testkit/src/index.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import type { DesktopFeedReadResult, DesktopFeedSource } from '../src/desktop-types.ts'
import FeedController from '../src/index.ts'
import type { FeedSourceId } from '../src/types.ts'

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON text request body')
  const value: unknown = JSON.parse(init.body)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON request object')
  return value as Record<string, unknown>
}

const alternatives = [
  ['MyAnimeList', 'myanimelist', 'F1'], ['DeviantArt', 'deviantart', 'F2'],
  ['SoundCloud', 'soundcloud', 'F2'], ['Nexus Mods', 'nexusmods', 'F2'],
  ['Product Hunt', 'producthunt', 'F2'], ['VK', 'vk', 'F1'],
] as const

it('uses the exact Desktop flow without an issuer grant and preserves its scope across reads and subscriptions', async () => {
  const ctx = new Context()
  const broker = 'https://broker.example'
  const browserA = 'a'.repeat(64)
  const browserB = 'b'.repeat(64)
  let actor: string | null = null
  let scholarSource: FeedSourceId | undefined
  let switchDuringRead = false
  let expiredIssuer = false
  const rows = (title: string) => ({ status: 'ok' as const, fetchedAt: '2026-11-06T00:00:00Z',
    items: [{ id: 'item', title, url: 'https://example.com/article', summary: 'Original summary' }] })
  const browserRead = vi.fn<DesktopFeedProvider['read']>(async (_source, _flow, input, _signal, expected) => {
    if (_flow === 'F4') return { ...rows('Public VK Clips Trend'), items: [{ id: '-123_456',
      title: 'Public VK Clips Trend', url: 'https://vk.ru/clip-123_456', content: { format: 'text', text: 'Native clip caption' } }] }
    if (input === 'gmail') return actor !== null && actor === expected ? rows('Verified Scholar alert') : { status: 'auth-required' }
    if (input !== undefined) return rows('Public exact tag')
    const active = switchDuringRead ? browserB : actor
    return active !== null && expected === active ? rows('Private browser card') : { status: 'auth-required' }
  })
  let privateNativeSource: FeedSourceId | undefined
  let privateNative: ((expected?: string) => Promise<DesktopFeedReadResult>) | undefined
  const browserSearch = vi.fn<DesktopFeedProvider['search']>(async (source, _query, _signal, expected) =>
    source === privateNativeSource && privateNative ? privateNative(expected) : rows('Public native search card'))
  const browserDetail = vi.fn<DesktopFeedProvider['readItem']>(async (source, _flow, _item, _signal, expected) =>
    source === privateNativeSource && privateNative ? privateNative(expected) : { ...rows('Public native detail'),
      items: [{ id: 'item', title: 'Public native detail', summary: 'Public detail summary' }] })
  const catalog: DesktopFeedSource[] = []
  const fetcher = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url)
    expect(url.origin).toBe(broker)
    const body = requestBody(init)
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${'S'.repeat(43)}`)
    if (expiredIssuer) return Response.json({}, { status: 404 })
    const title = url.pathname.endsWith('/search') ? 'Issuer native search' : 'Issuer collection'
    return Response.json({ items: [{ id: body.id ?? 'item', title, summary: 'Issuer detail summary' }] })
  })
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    const approval = vi.fn(async () => 'allowed-once' as const)
    ctx.on('approval/request', approval)
    ctx.provide('desktopFeedProvider', { catalog: () => catalog,
      accountKey: async (source, _flow, _signal, _scope, resource) => source === scholarSource && resource !== 'gmail' ? null : actor,
      read: browserRead, search: browserSearch, readItem: browserDetail })
    vi.stubGlobal('fetch', fetcher)
    try { await ctx.plugin(FeedController, FeedController.Config({ authorizationBroker: broker })) }
    finally { vi.unstubAllGlobals() }
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const roboflow = feeds.catalog().find(value => value.name === 'Roboflow Universe')
    if (!roboflow) throw new Error('Missing Roboflow source')
    catalog.push({ id: roboflow.id, flows: ['F2'], publicFlows: ['F2'], autoFlows: ['F2'], inputFlows: { F2: 'account' } })
    await expect(feeds.readInput(roboflow.id, 'F2', 'workspace')).resolves.toMatchObject({ items: [{ title: 'Public exact tag' }] })
    await expect(feeds.readInput(roboflow.id, 'F2', 'workspace/project')).resolves.toEqual({ status: 'unavailable' })
    await expect(feeds.readInput(roboflow.id, 'F2', 'https://universe.roboflow.com/workspace/project')).resolves
      .toMatchObject({ items: [{ title: 'Public exact tag' }] })
    const scholar = feeds.catalog().find(value => value.name === 'Google Scholar')
    if (!scholar) throw new Error('Missing Google Scholar source')
    scholarSource = scholar.id
    catalog.push({ id: scholar.id, flows: ['F2'], loginFlows: ['F2'], autoFlows: ['F2'], inputFlows: { F2: 'account' } })
    actor = browserA
    await expect(feeds.read(scholar.id, 'F2')).resolves.toMatchObject({ status: 'unavailable' })
    await expect(feeds.readInput(scholar.id, 'F2', 'unrelated')).resolves.toMatchObject({ status: 'unavailable' })
    await expect(ctx.feedController.readInput(scholar.id, 'F2', 'gmail')).resolves.toMatchObject({ status: 'unavailable' })
    await feeds.upsertSubscription({ source: scholar.id, flow: 'F2', resource: 'gmail', enabled: true })
    await expect.poll(async () => (await feeds.listSubscriptions()).items.find(value => value.source === scholar.id)?.snapshot)
      .toMatchObject({ items: [{ title: 'Verified Scholar alert' }] })
    const scholarRead = await feeds.readInput(scholar.id, 'F2', 'gmail')
    if (scholarRead.status !== 'ok' || !scholarRead.items[0]?.ref) throw new Error('Expected Scholar alert')
    const scholarRef = scholarRead.items[0].ref
    await expect(feeds.readItem(scholarRef)).resolves.toMatchObject({ content: { text: 'Original summary' } })
    actor = browserB
    await expect(feeds.readItem(scholarRef)).resolves.toEqual({ status: 'unavailable' })
    actor = null
    const aliyun = feeds.catalog().find(value => value.name === '阿里云开发者社区')
    if (!aliyun) throw new Error('Missing Aliyun source')
    catalog.push({ id: aliyun.id, flows: ['F2'], loginFlows: ['F2'], autoFlows: ['F2'],
      inputFlows: { F2: 'community' }, optionalInputFlows: ['F2'] })
    actor = browserA
    const authors = { source: aliyun.id, flow: 'F2' as const, enabled: true }
    const group = { ...authors, resource: ' aios ' }
    await feeds.upsertSubscription(authors)
    await feeds.upsertSubscription(group)
    const groupItem = async () => (await feeds.listSubscriptions()).items.find(entry =>
      entry.source === aliyun.id && entry.resource === group.resource)?.snapshot?.items[0]
    const stringReference: unknown = expect.any(String)
    await expect.poll(groupItem).toMatchObject({ title: 'Public exact tag', ref: stringReference })
    const groupRef = (await groupItem())?.ref
    await expect(feeds.readInput(aliyun.id, 'F2', group.resource)).resolves
      .toMatchObject({ items: [{ title: 'Public exact tag', ref: groupRef }] })
    expect(browserRead).toHaveBeenLastCalledWith(aliyun.id, 'F2', 'aios', expect.any(AbortSignal), browserA)
    await expect(feeds.removeSubscription(group)).resolves.toBe(true)
    expect((await feeds.listSubscriptions()).items.filter(entry => entry.source === aliyun.id)).toEqual([expect.objectContaining(authors)])
    actor = null
    const nextdoor = feeds.catalog().find(value => value.name === 'Nextdoor')
    if (!nextdoor) throw new Error('Missing Nextdoor source')
    catalog.push({ id: nextdoor.id, flows: ['F5'], loginFlows: ['F5'], autoFlows: ['F5'], inputFlows: { F5: 'account' } })
    const profile = 'https://nextdoor.com/profile/exact_neighbor/'
    await expect(feeds.readInput(nextdoor.id, 'F5', profile)).resolves.toEqual({ status: 'unavailable' })
    actor = browserA
    await expect(feeds.readInput(nextdoor.id, 'F5', profile)).resolves.toMatchObject({ status: 'ok' })
    expect(browserRead).toHaveBeenLastCalledWith(nextdoor.id, 'F5', profile, expect.any(AbortSignal), browserA)
    await expect(feeds.readInput(nextdoor.id, 'F5', 'self')).resolves.toMatchObject({ status: 'ok' })
    expect(browserRead).toHaveBeenLastCalledWith(nextdoor.id, 'F5', 'self', expect.any(AbortSignal), browserA)
    const sources = alternatives.map(([name, issuer, flow]) => ({ source: feeds.catalog().find(value =>
      value.name === name)!.id, issuer, flow }))
    for (const { source, issuer, flow } of sources) {
      const selected = issuer === 'deviantart' || issuer === 'soundcloud'
      const vk = issuer === 'vk'
      const native = issuer !== 'producthunt' && !vk
      const collection = vk ? [flow, 'F2', 'F3', 'F4', 'F5', 'F6'] as const : selected ? [flow, 'F3'] as const : [flow]
      catalog.push({ id: source, flows: [...collection], loginFlows: vk ? [flow, 'F2', 'F6'] : [flow],
        autoFlows: [...collection], ...(selected && { inputFlows: { F3: 'query' }, publicFlows: ['F3'] }),
        ...(vk && { inputFlows: { F3: 'community', F5: 'account' }, publicFlows: ['F3', 'F4', 'F5'] }),
        ...(native && { nativeSearch: true, nativeSearchFlow: flow, nativeSearchPublic: true, nativeDetail: true,
          nativeDetailPublic: true }) })
      actor = null
      await expect(feeds.read(source, flow)).resolves.toEqual({ status: 'unavailable' })
      const publicSearch = await feeds.search({ source, flow, mode: 'native', query: 'public' })
      if (native) {
        expect(publicSearch).toMatchObject({ status: 'ok', items: [{ item: { title: 'Public native search card' } }] })
        if (publicSearch.status !== 'ok' || !publicSearch.items[0]) throw new Error('Expected public search result')
        await expect(feeds.readItem(publicSearch.items[0].ref)).resolves.toMatchObject({ content: { text: 'Public detail summary' } })
      } else expect(publicSearch).toEqual({ status: 'unavailable' })
      if (selected) await expect(feeds.readInput(source, 'F3', 'summer')).resolves.toMatchObject({ items: [{ title: 'Public exact tag' }] })
      if (vk) {
        for (const flow of ['F3', 'F5'] as const) {
          await expect(feeds.readInput(source, flow, 'sample')).resolves.toMatchObject({ items: [{ title: 'Public exact tag' }] })
          expect(browserRead).toHaveBeenLastCalledWith(source, flow, 'sample', expect.any(AbortSignal))
        }
        await expect(feeds.read(source, 'F4')).resolves.toMatchObject({ status: 'ok', items: [{ id: '-123_456' }] })
        const trends = await feeds.search({ source, flow: 'F4', mode: 'collected', query: 'VK Clips Trend' })
        if (trends.status !== 'ok' || !trends.items[0]) throw new Error('Expected retained public VK clip')
        await expect(feeds.readItem(trends.items[0].ref)).resolves.toMatchObject({ content: { kind: 'full', text: 'Native clip caption' } })
      }
      actor = browserA
      const privateRead = await feeds.read(source, flow)
      if (privateRead.status !== 'ok' || !privateRead.items[0]?.ref) throw new Error('Expected retained browser item')
      const { ref } = privateRead.items[0]
      expect(browserRead).toHaveBeenLastCalledWith(source, flow, undefined, expect.any(AbortSignal), browserA)
      await expect(feeds.readItem(ref)).resolves.toMatchObject({ content: { text: native ? 'Public detail summary' : 'Original summary' } })
      if (vk) {
        await expect(feeds.read(source, 'F2')).resolves.toMatchObject({ items: [{ title: 'Private browser card' }] })
        expect(browserRead).toHaveBeenLastCalledWith(source, 'F2', undefined, expect.any(AbortSignal), browserA)
        await expect(feeds.read(source, 'F6')).resolves.toMatchObject({ items: [{ title: 'Private browser card' }] })
        expect(browserRead).toHaveBeenLastCalledWith(source, 'F6', undefined, expect.any(AbortSignal), browserA)
      }
      await feeds.upsertSubscription({ source, flow, enabled: true })
      await expect.poll(async () => (await feeds.listSubscriptions()).items.find(value => value.source === source)?.snapshot)
        .toMatchObject({ items: [{ title: 'Private browser card' }] })
      if (selected) {
        await feeds.upsertSubscription({ source, flow: 'F3', resource: 'summer', enabled: true })
        await expect.poll(async () => (await feeds.listSubscriptions()).items.find(value => value.source === source && value.flow === 'F3')?.snapshot)
          .toMatchObject({ items: [{ title: 'Public exact tag' }] })
      }
      switchDuringRead = true
      await expect(feeds.read(source, flow)).resolves.toEqual({ status: 'unavailable' })
      switchDuringRead = false
      actor = browserB
      await expect(feeds.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
      actor = null
      await expect(feeds.read(source, flow)).resolves.toEqual({ status: 'unavailable' })
    }
    const appleMusic = feeds.catalog().find(value => value.name === 'Apple Music')
    if (!appleMusic) throw new Error('Missing Apple Music source')
    catalog.push({ id: appleMusic.id, flows: ['F1', 'F6'], loginFlows: ['F1', 'F6'], autoFlows: ['F1', 'F6'],
      nativeSearch: true, nativeSearchFlow: 'F6', nativeDetail: true })
    for (const flow of ['F1', 'F6'] as const) {
      actor = null
      await expect(feeds.read(appleMusic.id, flow)).resolves.toEqual({ status: 'unavailable' })
      actor = browserA
      const result = await feeds.read(appleMusic.id, flow)
      expect(result).toMatchObject({ status: 'ok', items: [{ title: 'Private browser card' }] })
      if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected retained Apple Music result')
      expect(browserRead).toHaveBeenLastCalledWith(appleMusic.id, flow, undefined, expect.any(AbortSignal), browserA)
      switchDuringRead = true
      await expect(feeds.read(appleMusic.id, flow)).resolves.toEqual({ status: 'unavailable' })
      switchDuringRead = false
      actor = browserB
      await expect(feeds.readItem(result.items[0].ref)).resolves.toEqual({ status: 'unavailable' })
    }
    actor = browserA
    privateNativeSource = appleMusic.id
    const apple = await feeds.read(appleMusic.id, 'F6')
    if (apple.status !== 'ok' || !apple.items[0]?.ref) throw new Error('Expected an Apple Music library reference')
    const ref = apple.items[0].ref
    for (const operation of ['search', 'detail'] as const) {
      const entered = Promise.withResolvers<undefined>()
      const proceed = Promise.withResolvers<undefined>()
      privateNative = async (expected) => {
        entered.resolve(undefined)
        await proceed.promise
        const producer = actor
        actor = browserA
        return expected === undefined || expected === producer ? {
          ...rows('Other account card'), items: [{ id: 'item', title: 'Other account card', summary: 'Other account summary' }],
        } : { status: 'auth-required' }
      }
      const pending = operation === 'search'
        ? feeds.search({ source: appleMusic.id, flow: 'F6', mode: 'native', query: 'track' })
        : feeds.readItem(ref)
      await entered.promise
      actor = browserB
      proceed.resolve(undefined)
      if (operation === 'search') await expect(pending).resolves.toEqual({ status: 'unavailable' })
      else await expect(pending).resolves.toMatchObject({ status: 'ok', content: { text: 'Original summary' } })
    }
    privateNative = undefined
    expect(fetcher).not.toHaveBeenCalled()
    actor = browserA
    const harness = await mountAgentLoopTestHarness(ctx)
    const source = sources[0]!.source
    const vkSource = sources.find(value => value.issuer === 'vk')!.source
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('public-search', 'canti_feed_search', { source, mode: 'native', query: 'item' }), textResponse('done'),
      toolCallResponse('private-search', 'canti_feed_search', { source, mode: 'collected', query: 'browser' }), textResponse('done'),
      toolCallResponse('vk-search', 'canti_feed_search', { source: vkSource, mode: 'collected', query: 'browser' }), textResponse('done'),
    ]))
    const agent = await harness.create(SessionId('issuer-desktop-fallback'), { provider: 'mock', model: 'fixture' })
    const results: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'tool/result') results.push(JSON.stringify(event.data.message.content))
    })
    for (const requestId of ['public', 'private', 'vk']) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Search this feed.' }],
        source: { kind: 'user', rpcId: brandString<SessionRequestId>(requestId) } }))
      await agent.whenIdle()
    }
    expect(results).toEqual([expect.stringContaining('Public native search card'), expect.stringContaining('Private browser card'),
      expect.stringContaining('Private browser card')])
    expect(approval).toHaveBeenCalledTimes(2)

    await ctx.credentials.modifyRecord(credentialKey('feed-collector', 'issuer'), async () => ({
      kind: 'grant', payload: { version: 1, grants: Object.fromEntries([...sources.map(({ issuer }) => issuer), 'roboflow', 'nextdoor'].map(issuer => [issuer,
        { state: `${issuer}.${'S'.repeat(43)}`, account: 'Issuer owner', proof: 'S'.repeat(43), broker }])) },
    }))
    const browserCalls = browserRead.mock.calls.length
    const desktopSearches = browserSearch.mock.calls.length
    const desktopDetails = browserDetail.mock.calls.length
    for (const { source, issuer, flow } of sources) {
      const issuerRead = await feeds.read(source, flow)
      expect(issuerRead).toMatchObject({ items: [{ title: 'Issuer collection' }] })
      if (issuerRead.status !== 'ok' || !issuerRead.items[0]?.ref) throw new Error('Expected issuer item')
      if (issuer !== 'producthunt' && issuer !== 'vk') {
        await expect(feeds.readItem(issuerRead.items[0].ref)).resolves.toMatchObject({ content: { text: 'Issuer detail summary' } })
        await expect(feeds.search({ source, flow, mode: 'native', query: 'issuer' })).resolves
          .toMatchObject({ items: [{ item: { title: 'Issuer native search' } }] })
      }
      if (issuer === 'deviantart' || issuer === 'soundcloud') {
        await expect(feeds.readInput(source, 'F3', 'summer')).resolves.toMatchObject({ items: [{ title: 'Issuer collection' }] })
      }
      if (issuer === 'vk') {
        for (const flow of ['F3', 'F5'] as const) {
          await expect(feeds.readInput(source, flow, 'sample')).resolves.toMatchObject({ items: [{ title: 'Issuer collection' }] })
        }
        await expect(feeds.read(source, 'F2')).resolves.toMatchObject({ items: [{ title: 'Issuer collection' }] })
        await expect(feeds.read(source, 'F6')).resolves.toMatchObject({ items: [{ title: 'Issuer collection' }] })
      }
      expiredIssuer = true
      await expect(feeds.read(source, flow)).resolves.toEqual({ status: 'failed' })
      if (issuer === 'vk') {
        await expect(feeds.read(source, 'F2')).resolves.toEqual({ status: 'failed' })
        await expect(feeds.readInput(source, 'F3', 'sample')).resolves.toEqual({ status: 'failed' })
      }
      expiredIssuer = false
    }
    expect(browserRead).toHaveBeenCalledTimes(browserCalls)
    expect(browserSearch).toHaveBeenCalledTimes(desktopSearches)
    expect(browserDetail).toHaveBeenCalledTimes(desktopDetails)
    await expect(feeds.readInput(roboflow.id, 'F2', 'workspace')).resolves.toMatchObject({ items: [{ title: 'Public exact tag' }] })
    const project = 'https://universe.roboflow.com/workspace/project/'
    await expect(feeds.readInput(roboflow.id, 'F2', project)).resolves.toMatchObject({ items: [{ title: 'Issuer collection' }] })
    expect(requestBody(fetcher.mock.lastCall?.[1])).toMatchObject({ flow: 'F2', resource: project })
    await expect(feeds.readInput(nextdoor.id, 'F5', 'self')).resolves.toMatchObject({ items: [{ title: 'Issuer collection' }] })
    expect(requestBody(fetcher.mock.lastCall?.[1])).toMatchObject({ flow: 'F5', resource: 'self' })
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
