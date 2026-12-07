/** Host access and retention for received WeChat articles. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'
import { readWechatMessageArticle } from '../src/wechat-message-provider.ts'

declare module '@moonweaveai/cantilune-typert-protocol' {
  interface PrincipalMap {
    'wechat-feed-test-guest': { kind: 'wechat-feed-test-guest' }
  }
}

const url = 'https://mp.weixin.qq.com/s/Article_123'
const body = '<h1 class="rich_media_title">Garden report</h1><div id="js_content"><p>Full article text.</p><span hidden>Hidden</span></div>'

it.each(['微信公众号订阅', '微信公众号文章'])('fences %s collection, subscriptions, search and detail to the current source', async (sourceName) => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  const guest = new Peer(ctx, { principal: { kind: 'wechat-feed-test-guest' } })
  const invocation: RemoteInvocation = {
    peer: owner, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  }
  let capability = false
  let account: string | null = 'account-a'
  let rejectScope = false
  const read = vi.fn(async (_limit: number, _signal: AbortSignal, _accountKey?: string): Promise<{
    id: string
    title: string
    url: string
    summary: string
  }[] | undefined> => [{ id: 'article-1', title: 'Garden report', url, summary: 'City News\nDigest' }])
  const readPublisher = vi.fn(async (_publisher: string, _limit: number, _signal: AbortSignal, expected: string) =>
    expected === account ? [{ id: 'publisher-article', title: 'Selected article', url, summary: 'Publisher digest' }] : undefined)
  const requestPage = vi.fn(async () => new Response(body, { headers: { 'content-type': 'text/html' } }))
  vi.stubGlobal('fetch', requestPage)
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    ctx.provide('wechatMessageFeedProvider', {
      available: () => capability,
      accountKey: async () => {
        if (rejectScope) throw new Error('Native connection closed')
        return capability ? account : null
      },
      read,
      readPublisher,
    })
    const config = FeedController.Config({})
    const original = await ctx.plugin(FeedController, config)
    const ownerContext = ctx.extend({ invocation })
    const guestContext = ctx.extend({ invocation: { ...invocation, peer: guest } })
    const catalog = () => ownerContext.feedController.catalog().find(entry => entry.name === sourceName)!
    const request = { source: catalog().id, flow: 'F2' as const, enabled: true }
    const search = { source: request.source, flow: request.flow, mode: 'collected' as const, query: 'City News' }
    const desktopRead = vi.fn(async () => ({ status: 'failed' } as const))
    if (sourceName === '微信公众号文章') ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: request.source, flows: [], nativeDetail: true, nativeDetailPublic: true }],
      accountKey: async () => null, read: desktopRead, search: desktopRead, readItem: desktopRead,
    })
    expect(catalog().available).not.toContain('F2')
    expect(catalog().unavailableReasons?.F2).toBe('local-source-unavailable')
    await expect(ownerContext.feedController.read(request.source, request.flow)).resolves.toEqual({ status: 'unavailable' })
    await expect(ownerContext.feedController.upsertSubscription(request)).rejects.toThrow('Unsupported')
    capability = true
    expect(catalog().available).toContain('F2')
    expect(guestContext.feedController.catalog().find(entry => entry.id === request.source)?.available).not.toContain('F2')
    await expect(guestContext.feedController.read(request.source, request.flow)).resolves.toEqual({ status: 'unavailable' })
    expect(read).not.toHaveBeenCalled()
    if (sourceName === '微信公众号文章') {
      const publisher = { source: request.source, flow: 'F5' as const, enabled: true }
      expect(catalog().inputByFlow?.F5).toBe('account')
      expect(catalog().available).toContain('F5')
      await expect(ownerContext.feedController.read(publisher.source, publisher.flow)).resolves.toEqual({ status: 'unavailable' })
      await expect(ownerContext.feedController.readInput(publisher.source, publisher.flow, 'Display name')).resolves.toEqual({ status: 'unavailable' })
      await expect(guestContext.feedController.readInput(publisher.source, publisher.flow, 'gh_fixture')).resolves.toEqual({ status: 'unavailable' })
      expect(readPublisher).not.toHaveBeenCalled()
      await expect(ownerContext.feedController.readInput(publisher.source, publisher.flow, 'gh_fixture')).resolves.toMatchObject({
        status: 'ok', items: [{ id: 'publisher-article' }],
      })
      expect(readPublisher).toHaveBeenCalledExactlyOnceWith('gh_fixture', expect.any(Number), expect.any(AbortSignal), 'account-a')
      await expect(ownerContext.feedController.search({ source: publisher.source, flow: publisher.flow, mode: 'collected', query: 'Selected' }))
        .resolves.toMatchObject({ status: 'ok', items: [{ item: { id: 'publisher-article' } }] })
    }

    const readAfterAccountSwitch = async (_limit: number, _signal: AbortSignal, expected?: string) => {
      account = 'account-b'
      try {
        return expected === undefined || expected === account
          ? [{ id: 'article-b', title: 'Account B article', url, summary: 'Private summary' }] : undefined
      } finally { account = 'account-a' }
    }
    read.mockImplementationOnce(readAfterAccountSwitch)
    await expect(ownerContext.feedController.read(request.source, request.flow)).resolves.toEqual({ status: 'unavailable' })
    expect(read).toHaveBeenLastCalledWith(expect.any(Number), expect.any(AbortSignal), 'account-a')

    read.mockImplementationOnce(readAfterAccountSwitch)
    await ownerContext.feedController.upsertSubscription(request)
    await expect.poll(() => ownerContext.feedController.listSubscriptions()).toMatchObject({
      items: [{ ...request, lastStatus: 'unavailable' }],
    })
    expect((await ownerContext.feedController.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
    expect(read).toHaveBeenLastCalledWith(expect.any(Number), expect.any(AbortSignal), 'account-a')

    await ownerContext.feedController.upsertSubscription(request)
    await expect.poll(() => ownerContext.feedController.listSubscriptions()).toMatchObject({
      items: [{ ...request, lastStatus: 'ok', snapshot: { items: [{ id: 'article-1' }] } }],
    })
    await original.dispose()
    await ctx.plugin(FeedController, config)
    const result = await ownerContext.feedController.search(search)
    expect(result).toMatchObject({ status: 'ok', items: [{ item: { id: 'article-1' } }] })
    if (result.status !== 'ok' || !result.items[0]) throw new Error('Expected the saved article')
    const { ref } = result.items[0]
    await expect(guestContext.feedController.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
    await expect(ownerContext.feedController.readItem(ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'full', origin: 'native', text: 'Full article text.' },
    })
    expect(requestPage).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'error' }))
    requestPage.mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'text/plain' } }))
    await expect(ownerContext.feedController.readItem(ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'summary', text: 'City News\nDigest' },
    })
    requestPage.mockImplementationOnce(async () => {
      account = 'account-b'
      return new Response(body, { headers: { 'content-type': 'text/html' } })
    })
    await expect(ownerContext.feedController.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
    await expect(ownerContext.feedController.search(search)).resolves.toMatchObject({ status: 'ok', items: [] })
    rejectScope = true
    await expect(ownerContext.feedController.search({ mode: 'collected', query: 'anything' }))
      .resolves.toMatchObject({ status: 'ok', items: [] })
    await expect(ownerContext.feedController.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
    expect(requestPage).toHaveBeenCalledTimes(3)
    expect(desktopRead).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    await owner.dispose()
    await guest.dispose()
    await ctx.fiber.dispose()
  }
})

it('requires the same WeChat article identity and treats verification pages as unavailable', async () => {
  const response = { url, statusCode: 200, truncated: false, body: { kind: 'html', content: body } }
  const fetchPage = vi.fn(async (_url: URL) => response)
  await expect(readWechatMessageArticle('https://lookalike.example/s/Article_123', fetchPage)).resolves.toBeUndefined()
  expect(fetchPage).not.toHaveBeenCalled()
  fetchPage.mockResolvedValueOnce({ ...response, url: 'https://mp.weixin.qq.com/s/Wrong_123' })
  await expect(readWechatMessageArticle(url, fetchPage)).resolves.toBeUndefined()
  fetchPage.mockResolvedValueOnce({ ...response, body: { kind: 'html', content: body + '<div id="js_verify_page"></div>' } })
  await expect(readWechatMessageArticle(url, fetchPage)).resolves.toBeUndefined()
  await expect(readWechatMessageArticle(url + '?uin=secret', fetchPage)).resolves.toEqual({ format: 'text', text: 'Full article text.' })
  expect(fetchPage.mock.lastCall?.[0].href).toBe(url)
})
