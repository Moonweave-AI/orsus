import { describe, expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { feeds } from '../../src/feed-sources/wave2/b08.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function page(methods: Partial<Pick<IPage, 'evaluate' | 'fetchJson' | 'goto' | 'getCookies'>>): IPage {
  return {
    goto: async () => {},
    evaluate: async () => '',
    fetchJson: async () => ({}),
    getCookies: async () => [],
    ...methods,
  } as IPage
}

function local(sourceName: string, flow: 'F2' | 'F4' | 'F5') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow}`)
  return command
}

const fetch = vi.fn<typeof globalThis.fetch>()

describe('b08 desktop readers', () => {
  it('reads Bitchute subscriptions after verifying the retained bearer account', async () => {
    const command = local('Bitchute', 'F2')
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Bitchute subscriptions require a signed-in page')
    await expect(command.read({ page: page({}), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const signedIn = page({ evaluate: async () => ({ token: 'valid-test-token-1234' }) })
    const request = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ profile_id: 'profile-1234' }))
      .mockResolvedValueOnce(Response.json({ videos: [
        { video_id: '98gITDev5qk', video_name: ' Sub ', video_url: '/video/98gITDev5qk/', date_published: '2026-11-05T09:23:47.591738Z' },
        { video_id: '98gITDev5qk', video_name: 'Moved', video_url: '/video/other/' },
      ] }))
    const read = () => command.read({ page: signedIn, args: {}, fetch: request })
    expect(await read()).toEqual([{ id: '98gITDev5qk', title: 'Sub', url: 'https://www.bitchute.com/video/98gITDev5qk/', publishedAt: '2026-11-05T09:23:47.591738Z' }])
    expect(request.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url))).toEqual([
      'https://api.bitchute.com/api/beta/profile', 'https://api.bitchute.com/api/beta/videos',
    ])
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: 'Bearer valid-test-token-1234' })
    const videoBody = request.mock.calls[1]?.[1]?.body
    if (typeof videoBody !== 'string') throw new Error('Expected a textual video request body')
    expect(JSON.parse(videoBody)).toMatchObject({ selection: 'subscribed' })
    request.mockResolvedValueOnce(new Response('no', { status: 400 }))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(request).toHaveBeenCalledTimes(3)
    request.mockResolvedValueOnce(Response.json({ profile_id: 'profile-1234' })).mockResolvedValueOnce(Response.json({ videos: {} }))
    await expect(read()).rejects.toThrow('Invalid Bitchute subscriptions')
  })

  it('reads the signed-in Rumble subscription grid', async () => {
    const command = local('Rumble', 'F2')
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Rumble subscriptions require a signed-in page')
    const evaluate = vi.fn(async () => JSON.stringify({ items: [
      { id: 12, title: ' Sub ', url: 'https://rumble.com/v12.html', upload_date: '2026-07-30T20:31:21+00:00' },
      { id: 13, title: 'Offsite', url: 'https://evil.test/v' },
    ] }))
    expect(await command.read({ page: page({ evaluate }), args: {}, fetch })).toEqual([{
      id: '12', title: 'Sub', url: 'https://rumble.com/v12.html', publishedAt: '2026-07-30T20:31:21+00:00',
    }])
    await expect(command.read({ page: page({ evaluate: vi.fn(async () => '') }), args: {}, fetch })).rejects.toThrow('Rumble subscriptions require a signed-in page')
    await expect(command.read({ page: page({ evaluate: vi.fn(async () => '{') }), args: {}, fetch })).rejects.toThrow('Invalid Rumble subscriptions')
    await expect(command.read({ page: page({ evaluate: vi.fn(async () => '{"items":{}}') }), args: {}, fetch })).rejects.toThrow('Invalid Rumble subscriptions')
  })

  it('reads only native Dreamlist updates for the verified account without opening the notification menu', async () => {
    const command = local('GOG', 'F2')
    const verifier = command.authPage
    if (!verifier) throw new Error('Missing GOG actor')
    const response = (data: object) => ({ status: 200, headers: [], bytes: [...Buffer.from(JSON.stringify(data))] })
    const actorPage = (data: object) => page({ evaluate: vi.fn(async () => response(data)) })
    await expect(verifier.verifyActor(actorPage({ isLoggedIn: false }))).resolves.toBeNull()
    await expect(verifier.verifyActor(actorPage({ isLoggedIn: true }))).rejects.toThrow('Invalid GOG account identity')
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const ownerId = '48628349971017'
    const dom = new JSDOM('<nav class="menu-v3"></nav>', { url: verifier.url, runScripts: 'outside-only' })
    let menuActor = ownerId
    const getNotifications = vi.fn(() => [
      { id: 'story', type: 'dreamlist_testimonial_created', product_title: 'A Game', link: '/dreamlist/game/a-game?x=1#story', creationTimestamp: 1793787000 },
      { id: 'launch', type: 'dreamlist_game_released', product_title: 'Another Game', link: '/en/game/another_game', creationTimestamp: 1793788000 },
      { id: 'upvote', type: 'dreamlist_testimonial_upvoted' },
      { id: 'sale', type: 'wishlisted_products_discounted' },
    ])
    const ready = vi.fn(async () => {})
    const services = new Map<string, unknown>([
      ['menuBasicUserData', { isUserLoggedIn: () => true, getUserData: () => ({ id: menuActor }) }],
      ['menuNotificationListLoad', { getIsNotificationListFilledPromise: ready }],
      ['menuNotificationsRepository', { getNotifications }],
    ])
    Reflect.set(dom.window, 'angular', { element: () => ({ injector: () => services }) })
    const browser = feedPageFixture({ evaluate: vi.fn((fn: (arg: never) => unknown, arg: unknown) =>
      arg && typeof arg === 'object' && 'method' in arg ? Promise.resolve(response({ isLoggedIn: true, userId: ownerId }))
        : dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`)) })
    try {
      expect(await command.read({ page: browser, args: {}, fetch })).toEqual([
        { id: 'dreamlist_game_released:launch', title: 'Another Game — Released on GOG', url: 'https://www.gog.com/en/game/another_game', publishedAt: new Date(1793788000000).toISOString() },
        { id: 'dreamlist_testimonial_created:story', title: 'A Game — New Dreamlist story', url: 'https://www.gog.com/dreamlist/game/a-game', publishedAt: new Date(1793787000000).toISOString() },
      ])
      expect(ready).toHaveBeenCalledOnce()
      menuActor = '48628349971018'
      await expect(command.read({ page: browser, args: {}, fetch })).rejects.toThrow('GOG Dreamlist account changed')
      expect(getNotifications).toHaveBeenCalledOnce()
      menuActor = ownerId
      getNotifications.mockReturnValueOnce([])
      await expect(command.read({ page: browser, args: {}, fetch })).resolves.toEqual([])
    } finally {
      dom.window.close()
    }
  })

  it('uses the current Kaskus actor and the native Followed Hot Thread cursor', async () => {
    const command = local('Kaskus', 'F2')
    const verifier = command.authPage
    if (!verifier) throw new Error('Missing Kaskus actor')
    const actorPage = (status: number, data?: object) => feedPageFixture({ evaluate: vi.fn(async () => ({
      status, headers: [], bytes: data ? [...Buffer.from(JSON.stringify(data))] : null,
    })) })
    await expect(verifier.verifyActor(actorPage(200, { data: { id: '11885550' } }))).resolves.toBe('11885550')
    await expect(verifier.verifyActor(actorPage(200, { data: { id: '0' } }))).resolves.toBeNull()
    await expect(verifier.verifyActor(actorPage(403))).rejects.toThrow('Kaskus account request failed')
    const first = { id: '6aade8a17ccc3ee4930b5fd3', slug: 'first', title: 'Followed thread', dateline: 1789782177 }
    const second = { ...first, id: '6aade8a17ccc3ee4930b5fd4', slug: 'second', title: 'Another thread' }
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ meta: { cursor: 'opaque+/=' }, data: [first] }))
      .mockResolvedValueOnce(Response.json({ meta: { cursor: null }, data: [first, second] }))
    const context = { page: null, args: {}, fetch, sessionFetch }
    await expect(command.read(context)).resolves.toMatchObject([
      { id: first.id, title: first.title }, { id: second.id, title: second.title },
    ])
    expect(sessionFetch.mock.calls.map(([target]) => (typeof target === 'string' ? target : target instanceof URL ? target.href : target.url))).toEqual([
      'https://www.kaskus.co.id/api/hot-threads/followed?limit=5&cursor=',
      'https://www.kaskus.co.id/api/hot-threads/followed?limit=5&cursor=opaque%2B%2F%3D',
    ])
    sessionFetch.mockResolvedValueOnce(Response.json({ meta: { cursor: 'opaque' }, data: [first] }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(Response.json({ meta: { cursor: '' }, data: [] }))
    await expect(command.read(context)).resolves.toEqual([])
  })

  it('reads the signed-in Toutiao follow feed and drops ads', async () => {
    const command = local('今日头条', 'F2')
    const actor = { message: 'success', data: { user_id_str: '456' } }
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Toutiao following requires a platform window')
    const items = { message: 'success', data: [
      { title: ' Follow ', source_url: '/group/7686990932536754728/', behot_time: 1793787000, is_feed_ad: false },
      { title: 'Ad', source_url: '/group/1/', is_feed_ad: true },
      { title: 'Bare' },
    ] }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(actor)).mockResolvedValueOnce(Response.json(items)).mockResolvedValueOnce(Response.json(actor))
    expect(await command.read({ page: null, args: {}, fetch, sessionFetch })).toEqual([{
      group_id: '7686990932536754728', title: 'Follow', url: 'https://www.toutiao.com/group/7686990932536754728/', published_at: '2026-11-04T10:10:00.000Z',
    }])
    sessionFetch.mockResolvedValueOnce(Response.json(actor)).mockResolvedValueOnce(Response.json({ message: 'error', data: [] }))
    await expect(command.read({ page: null, args: {}, fetch, sessionFetch })).rejects.toThrow('Invalid Toutiao following')
    sessionFetch.mockResolvedValueOnce(Response.json({ message: 'error', data: { error_code: 1 } }))
    await expect(command.read({ page: null, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('keeps Toutiao updates bound to the selected profile’s first page', async () => {
    const token = 'MS4wLjABAAAAfixture0'
    const goto = vi.fn(async () => {})
    const request = 'https://www.toutiao.com/api/pc/list/feed?category=profile_all&max_behot_time=0&token=' + token
    const capture = (url: string) => feedPageFixture({
      goto, sleep: async () => {}, startNetworkCapture: async () => true,
      readNetworkCapture: async () => [{
        url, method: 'GET', captureComplete: true, responseStatus: 200,
        responseContentType: 'application/json', responseBodyTruncated: false,
        responsePreview: '{"message":"success","data":[{"id":7620000000000000011,"cell_type":32,"content":"First line\\nMore","publish_time":1793787000}]}',
      }],
    })
    const command = local('今日头条', 'F5')
    await expect(command.read({ page: capture(request), args: { token }, fetch })).resolves.toEqual([{
      id: '7620000000000000011', title: 'First line', url: 'https://www.toutiao.com/w/7620000000000000011/',
      publishedAt: '2026-11-04T10:10:00.000Z',
    }])
    expect(goto).toHaveBeenCalledWith('https://www.toutiao.com/c/user/token/' + token + '/')
    await expect(command.read({ page: capture(request + '_'), args: { token }, fetch })).rejects.toThrow('did not return the requested feed')
  })

  it('decodes the Kaskus hot RSS as UTF-8 and drops off-site links', async () => {
    const command = local('Kaskus', 'F4')
    const xml = `<?xml version="1.0" encoding="utf-8"?><rss><channel><item>
      <title>Mbappé</title><link>https://www.kaskus.co.id/thread/6ae98b2fd48ac6194b043527/fadia</link><pubDate>Thu, 05 Nov 2026 09:18:40 GMT</pubDate>
    </item><item><title>Off</title><link>https://evil.test/thread/aaaaaaaa</link></item></channel></rss>`
    const body = new TextEncoder().encode(xml)
    fetch.mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'text/xml; charset=ISO-8859-1' } }))
    expect(await command.read({ page: null, args: {}, fetch })).toEqual([{
      id: '6ae98b2fd48ac6194b043527', title: 'Mbappé', url: 'https://www.kaskus.co.id/thread/6ae98b2fd48ac6194b043527/fadia', publishedAt: 'Thu, 05 Nov 2026 09:18:40 GMT',
    }])
    fetch.mockResolvedValueOnce(new Response('<html></html>'))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Kaskus hot threads')
    fetch.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Kaskus hot threads')
  })
})
