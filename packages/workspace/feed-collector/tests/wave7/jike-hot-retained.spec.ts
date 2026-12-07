/** A native Jike topic hot response survives Desktop normalization and Host retained search/read. */
import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../../../../apps/desktop/src/feed-adapters.ts'
import { feedPageActorKey } from '../../../../../apps/desktop/src/feed-descriptor.ts'
import { createSessionFetch } from '../../../../../apps/desktop/src/feed-session-fetch.ts'
import { feedPageFixture } from '../../../../../apps/desktop/tests/feed-page-fixture.ts'
import type { DesktopFeedProvider } from '../../src/desktop-provider.ts'
import FeedController from '../../src/index.ts'

it('retains the selected native 热门 post and full body under the verified Jike account', async () => {
  const topic = '63579abb6724cc583b9bba9a'
  const id = '6aeed8a3136b2761c65b3831'
  const descriptor = openCliFeedDescriptors.find(source => source.sourceName === '即刻')
  const command = descriptor?.commands.F4
  if (!descriptor || !command?.authPage) throw new Error('Missing registered Jike hot reader')
  const actorPage = command.authPage
  const dom = new JSDOM('', { url: actorPage.url })
  dom.window.localStorage.setItem('JK_ACCESS_TOKEN', 'fixture-token')
  const nativeFetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    expect(new Headers(init?.headers).get('x-jike-access-token')).toBe('fixture-token')
    if (url === 'https://api.ruguoapp.com/1.0/users/profile') {
      return Response.json({ success: true, user: { username: 'fixture-account' } })
    }
    if (url === `https://api.ruguoapp.com/1.0/topics/getDetail?id=${topic}`) {
      return Response.json({ success: true, data: { id: topic, type: 'TOPIC', content: 'AI探索站', isValid: true,
        operateStatus: 'ONLINE', tabs: [{ name: '热门', type: 'selected' }] } })
    }
    if (url === 'https://api.ruguoapp.com/1.0/topics/tabs/selected/feed') {
      expect(init?.method).toBe('POST')
      if (!(init?.body instanceof Uint8Array)) throw new Error('Missing Jike native request bytes')
      expect(JSON.parse(new TextDecoder().decode(init.body))).toEqual({ topicId: topic, limit: 20 })
      return Response.json({ success: true, data: [{ id, type: 'ORIGINAL_POST', topic: { id: topic }, status: 'NORMAL',
        content: '原生热门动态\n完整正文', createdAt: '2026-11-07T07:52:03.062Z' }] })
    }
    throw new Error('Unexpected Jike native request')
  })
  const page = feedPageFixture({
    startNetworkCapture: async () => true,
    readNetworkCapture: async () => [{ url: 'https://api.ruguoapp.com/1.0/users/profile', method: 'GET',
      captureComplete: true, responseStatus: 200, responseBodyTruncated: false, responseContentType: 'application/json',
      responsePreview: JSON.stringify({ success: true, user: { username: 'fixture-account' } }) }],
    goto: async (url: string) => { dom.reconfigure({ url }) },
    evaluate: async <Args extends unknown[], T>(callback: (...args: Args) => T, ...args: Args): Promise<Awaited<T>> =>
      await (runInNewContext(`(${callback.toString()})(...args)`, { args, location: dom.window.location,
        localStorage: dom.window.localStorage, fetch: nativeFetch, AbortController, AbortSignal, Uint8Array }) as T),
  })
  const accountKey = () => feedPageActorKey(descriptor.id, actorPage, page, undefined,
    createSessionFetch(page, ['https://api.ruguoapp.com'], 1, 65536, 1000, new AbortController().signal))
  const provider: DesktopFeedProvider = {
    catalog: () => [{ id: descriptor.id, flows: ['F4'], inputFlows: { F4: 'community' }, loginFlows: ['F4'], autoFlows: ['F4'], canConnect: true }],
    accountKey,
    read: async (_source, _flow, input) => {
      const key = await accountKey()
      if (!key) return { status: 'auth-required' }
      const items = await runFeedCommand(descriptor, command, page, 20, 65536, input,
        { signal: new AbortController().signal, timeoutMs: 1000, accountKey: key })
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
    },
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  }
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  ctx.provide('desktopFeedProvider', provider)
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await feeds.readInput(descriptor.id, 'F4', topic)
    if (result.status !== 'ok') throw new Error(`Missing retained Jike native hot post: ${result.status}`)
    const item = result.items[0]
    if (!item?.ref) throw new Error('Missing retained Jike item reference')
    const search = await feeds.search({ mode: 'collected', source: descriptor.id, flow: 'F4', query: item.title })
    if (search.status !== 'ok') throw new Error('Missing retained Jike search')
    expect(search.items[0]?.ref).toBe(item.ref)
    const opened = await feeds.readItem(item.ref)
    if (opened.status !== 'ok') throw new Error('Missing retained Jike body')
    expect(opened.content).toMatchObject({ kind: 'full', text: '原生热门动态\n完整正文', format: 'text' })
    await expect(JSON.stringify({ source: '即刻', flow: 'F4', resource: topic, item: opened.hit.item, content: opened.content }, null, 2) + '\n')
      .toMatchFileSnapshot('./expected/jike-topic-hot-retained.json')
  } finally {
    dom.window.close()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
