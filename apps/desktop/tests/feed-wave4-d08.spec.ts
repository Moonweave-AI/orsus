import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from './feed-page-fixture.ts'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { wave4D08Feeds } from '../src/feed-sources/wave4/d08.ts'

const source = wave4D08Feeds.find(item => item.sourceName === 'PeerTube')!
const id = '0900bd2e-7306-4c39-b48b-2d0cd611742e'
const entry = { uuid: id, name: 'Video', url: `https://framatube.org/videos/watch/${id}`, description: 'Creator description' }

describe('Bilibili International recommendations and regional video ranking', () => {
  it('orders exact uploads by native publication time across every Following page', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'Bilibili海外站')?.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing Bilibili International Following')
    const page = feedPageFixture({ evaluate: vi.fn().mockResolvedValue('101') })
    const video = (id: string, owner: string) => ({
      type: 'ugc', card_type: 'ugc_space', aid: id, author: { mid: owner }, title: id, unavailable: false,
    })
    const response = (data: unknown) => Response.json({ code: 0, data })
    const viewer = { is_login: true, mid: '101' }
    const detail = (aid: string, mid: string, date: string) => response({ archive: {
      aid, uploader: { mid }, formatted_pub_date: date, desc: `Description ${aid}`,
    } })
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(viewer))
      .mockResolvedValueOnce(response({ has_more: true, cursor: 'older', followings: [{ mid: '201' }] }))
      .mockResolvedValueOnce(response({ has_more: false, followings: [{ mid: '202' }, { mid: '201' }] }))
      .mockResolvedValueOnce(response({ pn: 1, has_next: true, cards: [video('1001', '201'), video('9999', '301')] }))
      .mockResolvedValueOnce(detail('1001', '201', '2026-11-05T10:00:00Z'))
      .mockResolvedValueOnce(response({ pn: 1, has_next: false, cards: [video('2001', '202'), { ...video('2002', '202'), unavailable: true }] }))
      .mockResolvedValueOnce(detail('2001', '202', '2026-11-06T10:00:00Z'))
      .mockResolvedValueOnce(response({ pn: 2, has_next: false, cards: [video('1002', '201')] }))
      .mockResolvedValueOnce(detail('1002', '201', '2026-11-04T10:00:00Z'))
      .mockResolvedValueOnce(response(viewer))
    const read = () => command.read({ page, sessionFetch, args: {}, fetch: vi.fn() })
    await expect(read()).resolves.toMatchObject([
      { id: '2001', url: 'https://www.bilibili.tv/en/video/2001', publishedAt: '2026-11-06T10:00:00.000Z',
        content: { text: 'Description 2001', format: 'text' } },
      { id: '1001', publishedAt: '2026-11-05T10:00:00.000Z' },
      { id: '1002', publishedAt: '2026-11-04T10:00:00.000Z' },
    ])
    const urls = sessionFetch.mock.calls.map(([target]) => new URL(requestUrl(target)))
    expect(urls.filter(url => url.searchParams.has('mid')).map(url => [url.origin, url.pathname, url.searchParams.get('mid')])).toEqual([
      ['https://api.bilibili.tv', '/intl/gateway/web/v2/user/following/list', '101'],
      ['https://api.bilibili.tv', '/intl/gateway/web/v2/user/following/list', '101'],
      ['https://api.bilibili.tv', '/intl/gateway/web/v2/user/archives', '201'],
      ['https://api.bilibili.tv', '/intl/gateway/web/v2/user/archives', '202'],
      ['https://api.bilibili.tv', '/intl/gateway/web/v2/user/archives', '201'],
    ])
    expect(urls[1]?.searchParams.get('cursor')).toBe('0')
    expect(urls[2]?.searchParams.get('cursor')).toBe('older')
    expect(urls.filter(url => url.pathname.endsWith('/user/archives')).map(url => url.searchParams.get('pn'))).toEqual(['1', '1', '2'])
    expect(urls.filter(url => url.pathname.endsWith('/ugc/play/info')).map(url => url.searchParams.get('aid'))).toEqual(['1001', '2001', '1002'])
    sessionFetch.mockResolvedValueOnce(response(viewer)).mockResolvedValueOnce(Response.json({ code: -403, data: null }))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(response(viewer))
      .mockImplementation(async () => response({ has_more: true, cursor: 'older', followings: [{ mid: '201' }] }))
    await expect(read()).rejects.toThrow('Invalid Bilibili International Following cursor')
    const singleCreator = () => sessionFetch.mockResolvedValueOnce(response(viewer))
      .mockResolvedValueOnce(response({ has_more: false, followings: [{ mid: '201' }] }))
      .mockResolvedValueOnce(response({ pn: 1, has_next: false, cards: [video('1001', '201')] }))
    singleCreator().mockResolvedValueOnce(detail('1001', '202', '2026-11-05T10:00:00Z'))
    await expect(read()).rejects.toThrow('upload identity or publication date did not match')
    singleCreator().mockResolvedValueOnce(detail('1001', '201', '2026-11-05T10:00:00Z'))
      .mockResolvedValueOnce(response({ is_login: true, mid: '102' }))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('verifies the current actor and captures only native homepage recommendations', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'Bilibili海外站')?.commands.F1
    if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing Bilibili International recommendations')
    const dom = new JSDOM('<div id="app"></div>', { url: 'https://www.bilibili.tv/index.html', runScripts: 'outside-only' })
    const state = { common: { userInfo: { is_login: true, mid: '2110876094' } } }
    Reflect.set(dom.window.document.getElementById('app')!, '__vue_app__', { config: { globalProperties: { $pinia: { state: { value: state } } } } })
    Reflect.set(dom.window, 'scrollTo', vi.fn())
    const captured = (url: string) => ({ url, method: 'GET', captureComplete: true, responseStatus: 200,
      responseBodyTruncated: false, responseContentType: 'application/json', responsePreview: JSON.stringify({
        code: 0, data: { cards: [
          { type: 'ugc', aid: '99111', title: 'Recommended creator video' },
          { type: 'ogv', season_id: '1234', title: 'Recommended season' },
          { type: 'ugc', aid: '99112', title: 'Unavailable', unavailable: true },
          { type: 'live', aid: '99113', title: 'Unrelated stream' },
        ] },
      }),
    })
    const native = 'https://api.bilibili.tv/intl/gateway/web/v2/home/recommend'
    const page = feedPageFixture({
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
      goto: vi.fn().mockResolvedValue(undefined), startNetworkCapture: vi.fn().mockResolvedValue(true),
      readNetworkCapture: vi.fn().mockResolvedValue([
        captured(native + '?pn=2&platform=web'), captured(native + '?pn=1&platform=web'),
      ]),
    })
    try {
      await expect(command.authPage.verifyActor(page)).resolves.toBe('2110876094')
      await expect(command.read({ page, args: {}, fetch: vi.fn() })).resolves.toEqual([
        { id: '99111', title: 'Recommended creator video', url: 'https://www.bilibili.tv/en/video/99111' },
        { id: 'season:1234', title: 'Recommended season', url: 'https://www.bilibili.tv/en/play/1234' },
      ])
      state.common.userInfo.is_login = false
      await expect(command.authPage.verifyActor(page)).resolves.toBeNull()
    } finally {
      dom.window.close()
    }
  })

  it('reads the visible Creator Center video ranks in provider order', async () => {
    const source = wave4D08Feeds.find(feed => feed.sourceName === 'Bilibili海外站')
    const command = source?.commands.F4
    if (command?.driver !== 'local') throw new Error('Missing Bilibili International ranking reader')
    const card = (aid: number, pos: number) => `<div class="card-item-video__item" data-b-expose-data='{"aid":${aid},"pos":${pos}}'>
      <p class="card-item-video-details-title">Video ${aid}</p></div>`
    const dom = new JSDOM(`${card(3, 1)}<div class="top-list"><div class="top-list__select"><input value="Philippines"></div>
      <div class="top-card__content-item">${card(2, 2)}${card(1, 1)}</div></div>`,
    { url: 'https://studio.bilibili.tv/', runScripts: 'outside-only' })
    const page = feedPageFixture({ sleep: vi.fn(),
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    try {
      const context = { page, args: {}, fetch: vi.fn() }
      expect(await command.read(context)).toEqual([
        { id: '1', title: 'Video 1', url: 'https://www.bilibili.tv/en/video/1' },
        { id: '2', title: 'Video 2', url: 'https://www.bilibili.tv/en/video/2' },
      ])
      dom.window.document.querySelector('.top-card__content-item')!.insertAdjacentHTML('beforeend', card(4, 2))
      await expect(command.read(context)).rejects.toThrow('Bilibili International regional video ranking unavailable')
    } finally {
      dom.window.close()
    }
  })
})

describe('GETTR account Following', () => {
  it('accepts only the selected account timeline response and rejects a changed owner', async () => {
    const source = wave4D08Feeds.find(feed => feed.sourceName === 'GETTR')
    const command = source?.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing GETTR Following reader')
    const origin = 'https://gettr.com'
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const activate = (id: string) => { dom.window.localStorage.setItem('LS_SESSION_INFO', JSON.stringify({ authenticated: true, userinfo: { _id: id } })) }
    activate('owner')
    const post = { _id: 'p123', uid: 'author', txt: 'Following post' }
    const activity = { tgt_type: 'post', tgt_id: post._id, pstid: post._id, action: 'pub_pst', uid: post.uid }
    const captured = (url: string) => ({ url, method: 'GET', captureComplete: true, responseStatus: 200,
      responseBodyTruncated: false, responseContentType: 'application/json', responsePreview: JSON.stringify({
        rc: 'OK', result: { data: { list: [{ activity }, { activity }] }, aux: { post: { p123: post, p999: { ...post, _id: 'p999' } } } },
      }),
    })
    const expectedPath = '/api/u/user/owner/timeline'
    const expected = captured(`${origin}${expectedPath}?offset=0&incl=posts%7Cstats`)
    const startNetworkCapture = vi.fn().mockResolvedValue(true)
    const goto = vi.fn().mockResolvedValue(undefined)
    const readNetworkCapture = vi.fn().mockResolvedValue([
      captured(`${origin}/api/u/user/other/timeline?offset=0&incl=posts`),
      captured(`https://other.invalid${expectedPath}?offset=0&incl=posts`),
      captured(`${origin}${expectedPath}?offset=20&incl=posts`), expected,
    ])
    const page = feedPageFixture({ startNetworkCapture, goto, readNetworkCapture,
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    const context = { page, args: {}, fetch: vi.fn() }
    try {
      expect(source?.loginUrl).toBe(`${origin}/login`)
      expect(command.authStorage).toEqual({ origin, names: ['LS_SESSION_INFO'] })
      expect(await command.read(context)).toEqual([{ id: 'p123', title: 'Following post', url: `${origin}/post/p123`, content: 'Following post' }])
      expect(startNetworkCapture).toHaveBeenCalledWith(expectedPath)
      expect(goto).toHaveBeenCalledWith(`${origin}/following`)
      readNetworkCapture.mockImplementationOnce(async () => { activate('other'); return [expected] })
      await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      dom.window.localStorage.clear()
      await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      expect(readNetworkCapture).toHaveBeenCalledTimes(2)
    } finally {
      dom.window.close()
    }
  })
})

describe('Twitch native content operations', () => {
  it('reads only the account currentUser followed live list and rejects expired login', async () => {
    const source = wave4D08Feeds.find(feed => feed.sourceName === 'Twitch')
    const command = source?.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing Twitch Following reader')
    const page = feedPageFixture({ getCookies: vi.fn().mockResolvedValue([{ name: 'auth-token', value: 'fixture-token' }]) })
    const stream = { id: '456', title: 'Live stream', createdAt: '2026-11-01T00:00:00.000Z' }
    const node = { id: '123', login: 'streamer', stream }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ data: { currentUser: { id: '89',
      followedLiveUsers: { edges: [{ node }, { node }, { node: { ...node, login: 'offline', stream: null } }] },
    }, streams: { edges: [{ node: { ...node, id: '999' } }] } } })).mockResolvedValueOnce(Response.json({ data: { currentUser: null } }))
    const context = { page, args: {}, fetch }
    expect(source?.loginUrl).toBe('https://www.twitch.tv/login')
    expect(command.authCookies).toEqual({ url: 'https://www.twitch.tv', names: ['auth-token'] })
    expect(await command.read(context)).toEqual([{ id: '456', title: 'Live stream', url: 'https://www.twitch.tv/streamer', publishedAt: stream.createdAt }])
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe('https://gql.twitch.tv/gql')
    expect(new Headers(request?.headers).get('authorization')).toBe('OAuth fixture-token')
    expect(requestBody(request?.body)).toContain('currentUser { id followedLiveUsers')
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('merges clips only from complete followed-channel pages and keeps the account token out of clip requests', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'Twitch Clips')?.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing Twitch followed clips reader')
    const page = feedPageFixture({ getCookies: vi.fn().mockResolvedValue([{ name: 'auth-token', value: 'fixture-token' }]) })
    const first = { id: '11', login: 'first' }
    const second = { id: '12', login: 'second' }
    const connection = (nodes: object[], hasNextPage = false) => ({ edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage } })
    const memberPage = (hasNextPage = false) => Response.json({ data: { currentUser: { id: '89', follows: connection([first, second], hasNextPage) } } })
    const clip = (id: string, broadcasterId: string, day: string) => ({ id, broadcaster: { id: broadcasterId }, slug: `Clip${id}`,
      title: `Clip ${id}`, createdAt: `2026-11-${day}T00:00:00.000Z` })
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(memberPage()).mockResolvedValueOnce(Response.json({ data: {
      channel0: { id: first.id, clips: connection([clip('101', first.id, '01'), clip('109', second.id, '05')]) },
      channel1: { id: second.id, clips: connection([clip('102', second.id, '02')]) },
    } })).mockResolvedValueOnce(memberPage(true))
    const context = { page, args: {}, fetch }
    const items = await command.read(context)
    expect(items).toEqual([
      { id: '102', title: 'Clip 102', url: 'https://clips.twitch.tv/Clip102', publishedAt: '2026-11-02T00:00:00.000Z' },
      { id: '101', title: 'Clip 101', url: 'https://clips.twitch.tv/Clip101', publishedAt: '2026-11-01T00:00:00.000Z' },
    ])
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('OAuth fixture-token')
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).has('authorization')).toBe(false)
    expect(jsonObject(fetch.mock.calls[1]?.[1]?.body).variables).toEqual({ login0: 'first', login1: 'second' })
    await expect(command.read(context)).rejects.toThrow('Twitch followed channels exceeds the available collection window')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('searches videos and channels, then resolves only a matching public description', async () => {
    const source = wave4D08Feeds.find(feed => feed.sourceName === 'Twitch')
    const search = source?.search?.command
    const detail = source?.detail?.command
    if (search?.driver !== 'local' || detail?.driver !== 'local') throw new Error('Missing Twitch native reader')
    const channel = { id: '37402112', login: 'shroud', displayName: 'Shroud', description: 'Channel profile' }
    const video = { id: '2914038727', title: 'VOD', description: 'Video description', createdAt: '2026-10-29T16:41:33Z' }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ data: { searchFor: {
      channels: { items: [channel, { ...channel, id: '1', login: '../other' }] }, videos: { items: [video, video] },
    } } })).mockResolvedValueOnce(Response.json({ data: { user: channel } }))
      .mockResolvedValueOnce(Response.json({ data: { video: { ...video, id: '11' } } }))
      .mockResolvedValueOnce(Response.json({ data: { video: { ...video, description: null } } }))
    const context = { page: null, fetch }
    const query = 'Twitch & videos'
    expect(await search.read({ ...context, args: { query } })).toEqual([
      { id: video.id, title: 'VOD', url: `https://www.twitch.tv/videos/${video.id}`, content: 'Video description', publishedAt: video.createdAt },
      { id: `channel:${channel.id}`, title: 'Shroud', url: 'https://www.twitch.tv/shroud/about', content: 'Channel profile' },
    ])
    const [url, request] = fetch.mock.calls[0]!
    expect(url).toBe('https://gql.twitch.tv/gql')
    expect(jsonObject(request?.body).variables).toEqual({ q: query })
    await expect(detail.read({ ...context, args: { url: 'https://www.twitch.tv/shroud/about' } })).resolves.toEqual([
      { id: `channel:${channel.id}`, title: 'Shroud', url: 'https://www.twitch.tv/shroud/about', content: 'Channel profile' },
    ])
    const vod = { url: `https://www.twitch.tv/videos/${video.id}` }
    await expect(detail.read({ ...context, args: vod })).resolves.toEqual([])
    await expect(detail.read({ ...context, args: vod })).resolves.toEqual([])
    await expect(detail.read({ ...context, args: { url: 'https://example.com/shroud' } })).rejects.toThrow('Invalid Twitch item URL')
    await expect(detail.read({ ...context, args: { url: 'https://www.twitch.tv/shroud' } })).rejects.toThrow('Invalid Twitch item URL')
    expect(fetch).toHaveBeenCalledTimes(4)
  })
})

describe('Framatube desktop operations', () => {
  it('reads authenticated native subscription videos and rejects an expired or missing sign-in', async () => {
    const command = source.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing Framatube reader')
    const evaluate = vi.fn().mockResolvedValue('test-access-token')
    const page = feedPageFixture({ evaluate })
    const sessionFetch = vi.fn(async () => Response.json({ total: 2, data: [entry, entry] }))
    const fetch = vi.fn()
    const context = { page, args: {}, sessionFetch, fetch }
    expect(source.loginUrl).toBe('https://framatube.org/login')
    expect(await command.read(context)).toEqual([{ id, title: 'Video', url: entry.url, summary: 'Creator description' }])
    expect(evaluate).toHaveBeenCalledWith(expect.any(Function), 'https://framatube.org')
    expect(sessionFetch).toHaveBeenCalledWith(
      'https://framatube.org/api/v1/users/me/subscriptions/videos?start=0&count=20&sort=-publishedAt',
      { headers: { authorization: 'Bearer test-access-token', accept: 'application/json' } },
    )
    expect(fetch).not.toHaveBeenCalled()
    sessionFetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    evaluate.mockResolvedValueOnce(null)
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(2)
  })
})

describe('Niconico Following videos', () => {
  it('reads the native signed-in timeline and retains only uploads in provider order', async () => {
    const source = wave4D08Feeds.find(feed => feed.sourceName === 'Niconico')
    const command = source?.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing Niconico Following reader')
    const upload = {
      kind: 'nicovideo.user.video.upload', createdAt: '2026-06-12T18:00:00+09:00',
      content: { type: 'video', title: 'First upload', url: 'https://www.nicovideo.jp/watch/sm9?ref=timeline' },
    }
    const second = {
      ...upload, kind: 'nicovideo.channel.video.upload',
      content: { type: 'video', title: 'Channel upload', url: '/watch/so10786476' },
    }
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 'ok', activities: [
        upload, { ...second, kind: 'nicovideo.user.video.first_like' },
        { ...second, content: { ...second.content, url: 'https://example.com/watch/so10786476' } },
      ], nextCursor: 'cursor+1' }))
      .mockResolvedValueOnce(Response.json({ code: 'ok', activities: [upload, second] }))
    const context = { page: null, args: {}, fetch: vi.fn(), sessionFetch }
    expect(source?.loginUrl).toBe('https://www.nicovideo.jp/my/timeline')
    expect(command.authCookies).toEqual({ url: 'https://api.feed.nicovideo.jp', names: ['user_session'] })
    expect(await command.read(context)).toEqual([
      { id: 'sm9', title: 'First upload', url: 'https://www.nicovideo.jp/watch/sm9', publishedAt: upload.createdAt },
      { id: 'so10786476', title: 'Channel upload', url: 'https://www.nicovideo.jp/watch/so10786476', publishedAt: upload.createdAt },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.feed.nicovideo.jp/v1/activities/followings/all?context=my_timeline',
      'https://api.feed.nicovideo.jp/v1/activities/followings/all?context=my_timeline&cursor=cursor%2B1',
    ])
    expect(context.fetch).not.toHaveBeenCalled()
    sessionFetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockImplementation(async () => Response.json({ code: 'ok', activities: [], nextCursor: 'repeating' }))
    await expect(command.read(context)).rejects.toThrow('Invalid Niconico Following cursor')
  })
})

describe('YouTube subscription Shorts', () => {
  it('reads the signed-in subscription Shorts shelf and excludes other placements and formats', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'YouTube Shorts')?.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing subscription Shorts reader')
    const dom = new JSDOM(`
      <ytd-browse page-subtype="home">
        <ytd-rich-shelf-renderer is-shorts><a href="/shorts/AAAAAAAAAAA">Home video</a></ytd-rich-shelf-renderer>
      </ytd-browse>
      <ytd-browse page-subtype="subscriptions">
        <ytd-rich-shelf-renderer><a href="/shorts/BBBBBBBBBBB">Other shelf</a></ytd-rich-shelf-renderer>
        <ytd-rich-shelf-renderer is-shorts hidden><a href="/shorts/CCCCCCCCCCC">Inactive shelf</a></ytd-rich-shelf-renderer>
        <ytd-rich-shelf-renderer is-shorts>
          <a href="/shorts/8Lw4yu3Zv5M?feature=share" title="Creator Short"></a>
          <a href="/shorts/8Lw4yu3Zv5M">Duplicate</a>
          <a href="/watch?v=DDDDDDDDDDD">Long video</a>
          <a href="https://example.com/shorts/EEEEEEEEEEE">External link</a>
        </ytd-rich-shelf-renderer>
      </ytd-browse>`, { url: 'https://www.youtube.com/feed/subscriptions', runScripts: 'outside-only' })
    const evaluate = vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`))
    const page = feedPageFixture({ evaluate })
    const context = { page, args: {}, fetch: vi.fn() }
    try {
      dom.window.eval('window.ytcfg = { get: () => true }')
      expect(await command.read(context)).toEqual([{
        id: '8Lw4yu3Zv5M', title: 'Creator Short', url: 'https://www.youtube.com/shorts/8Lw4yu3Zv5M',
      }])
      dom.window.eval('window.ytcfg = { get: () => false }')
      await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      dom.reconfigure({ url: 'https://www.youtube.com/' })
      await expect(command.read(context)).rejects.toThrow('YouTube subscription Shorts unavailable')
    } finally {
      dom.window.close()
    }
  })
})

describe('YouTube Shorts recommendations', () => {
  it('reads the signed-in native sequence using HTTP metadata requests without playing videos', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'YouTube Shorts')?.commands.F1
    if (command?.driver !== 'local') throw new Error('Missing YouTube Shorts recommendation reader')
    const origin = 'https://www.youtube.com'
    const signedIn = { responseContext: { mainAppWebResponseContext: { loggedOut: false } } }
    const endpoint = (id: string) => ({ reelWatchEndpoint: { videoId: id },
      commandMetadata: { webCommandMetadata: { webPageType: 'WEB_PAGE_TYPE_SHORTS', url: `/shorts/${id}` } } })
    const panel = (content: object) => ({ engagementPanelSectionListRenderer: { content } })
    const description = (title: string) => panel({ structuredDescriptionContentRenderer: { items: [
      { videoTitleHeaderViewModel: { videoTitle: { content: title } } },
    ] } })
    const identity = (id: string) => panel({ richGridRenderer: { header: { pageHeaderViewModel: { title: { dynamicTextViewModel: {
      rendererContext: { commandContext: { onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: id } } } } },
    } } } } } })
    const status = 'REEL_ITEM_WATCH_STATUS_SUCCEEDED'
    const config = { LOGGED_IN: true, INNERTUBE_API_KEY: 'a'.repeat(28), INNERTUBE_CONTEXT: { client: { clientName: 'WEB' } } }
    const document = (data: object) => `<script>ytcfg.set("unrelated", true);ytcfg.set(${JSON.stringify(config)}); window.ytcfg.obfuscatedData_ = [];</script>`
      + `<script>var ytInitialData = ${JSON.stringify(data)};</script>`
    const first = 'AAAAAAAAAAA'
    const second = 'BBBBBBBBBBB'
    const seed = { ...signedIn, status, replacementEndpoint: endpoint(first), sequenceContinuation: 'provider-sequence', engagementPanels: [description('Starter')] }
    const sequence = { ...signedIn, entries: [
      { command: endpoint(second) }, { command: endpoint(second) }, { command: { ...endpoint('CCCCCCCCCCC'), commandMetadata: {} } },
    ] }
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(document(seed)))
      .mockResolvedValueOnce(Response.json(sequence))
      .mockResolvedValueOnce(new Response(document({ ...signedIn, status, engagementPanels: [description('Next'), identity(second)] })))
      .mockResolvedValueOnce(new Response(document({ ...seed, responseContext: { mainAppWebResponseContext: { loggedOut: true } } })))
    const page = feedPageFixture({ getCookies: vi.fn().mockResolvedValue([{ name: 'SAPISID', value: 'provider/session-cookie' }]) })
    const context = { page, args: {}, fetch: vi.fn(), sessionFetch }
    expect(await command.read(context)).toEqual([
      { id: first, title: 'Starter', url: `${origin}/shorts/${first}` },
      { id: second, title: 'Next', url: `${origin}/shorts/${second}` },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual([
      '/shorts/', '/youtubei/v1/reel/reel_watch_sequence', `/shorts/${second}`,
    ])
    expect(new Headers(sessionFetch.mock.calls[1]?.[1]?.headers).get('authorization')).toMatch(/^SAPISIDHASH \d+_[a-f0-9]{40}$/)
    expect(context.fetch).not.toHaveBeenCalled()
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(4)
  })
})

describe('LinkedIn Saved Posts', () => {
  it('reads retained-account post cards only from the native saved collection', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'LinkedIn')?.commands.F6
    if (command?.driver !== 'local') throw new Error('Missing LinkedIn Saved Posts reader')
    const dom = new JSDOM(`
      <aside><div class="feed-shared-update-v2" data-urn="urn:li:activity:123"><div class="update-components-text">Suggested</div></div></aside>
      <main><ul>
        <li class="my-items__list-item">
          <div class="feed-shared-update-v2" data-urn="urn:li:activity:456">
            <div class="update-components-text">Saved post text</div>
          </div>
        </li>
        <li class="my-items__list-item">
          <a href="/pulse/saved-article?trackingId=abc">Saved article</a>
        </li>
        <li class="my-items__list-item"><a href="/jobs/view/56789">Saved job</a></li>
      </ul></main>`, { url: 'https://www.linkedin.com/my-items/saved-posts/', runScripts: 'outside-only' })
    const page = feedPageFixture({
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    const context = { page, args: {}, fetch: vi.fn() }
    try {
      expect(await command.read(context)).toEqual([
        { id: 'urn:li:activity:456', title: 'Saved post text', url: 'https://www.linkedin.com/feed/update/urn:li:activity:456/', content: 'Saved post text' },
        { id: 'https://www.linkedin.com/pulse/saved-article', title: 'Saved article', url: 'https://www.linkedin.com/pulse/saved-article' },
      ])
      dom.reconfigure({ url: 'https://www.linkedin.com/uas/login?session_redirect=saved' })
      await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      dom.reconfigure({ url: 'https://www.linkedin.com/my-items/saved-jobs/' })
      await expect(command.read(context)).rejects.toThrow('LinkedIn saved posts unavailable')
    } finally {
      dom.window.close()
    }
  })
})

describe('Plex Discover Watchlist and Watch History', () => {
  it('uses the retained Plex account for the watchlist and its exact Discover history', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'Plex Discover')?.commands.F6
    if (command?.driver !== 'local') throw new Error('Missing Plex Watchlist reader')
    const page = feedPageFixture({ evaluate: vi.fn().mockResolvedValue({ token: 'test-token', client: 'test-client' }) })
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      MediaContainer: { size: 3, Metadata: [
        { guid: 'plex://movie/01234567890123456789abcd', type: 'movie', title: 'A Movie', slug: 'a-movie', summary: 'The description' },
        { guid: 'plex://show/01234567890123456789abcd', type: 'movie', title: 'Wrong kind' },
        { guid: 'plex://movie/01234567890123456789abcd', type: 'movie', title: 'Duplicate' },
      ] },
    })).mockResolvedValueOnce(Response.json({ uuid: 'owner-1234', anonymous: false }))
      .mockResolvedValueOnce(Response.json({ data: { user: { watchHistory: { nodes: [
        { id: 'event-1', date: '2026-11-06T03:27:03Z', metadataItem: { title: 'A Movie', publicPagesURL: 'https://watch.plex.tv/movie/a-movie' } },
        { id: 'event-1', date: '2026-11-06T03:27:03Z', metadataItem: { title: 'Repeated event' } },
        { id: 'event-2', date: '2026-11-05T03:27:03Z', metadataItem: { title: 'Episode', publicPagesURL: 'https://watch.plex.tv.other/movie/a-movie' } },
      ] } } } }))
    const context = { page, args: {}, fetch }
    expect(await command.read(context)).toEqual([{
      id: 'plex://movie/01234567890123456789abcd', title: 'A Movie',
      url: 'https://watch.plex.tv/movie/a-movie', summary: 'The description',
    }, {
      id: 'plex-history:event-1', title: 'A Movie', publishedAt: '2026-11-06T03:27:03.000Z', url: 'https://watch.plex.tv/movie/a-movie',
    }, {
      id: 'plex-history:event-2', title: 'Episode', publishedAt: '2026-11-05T03:27:03.000Z',
    }])
    const request = fetch.mock.calls[0]!
    expect(requestUrl(request[0])).toBe('https://discover.provider.plex.tv/library/sections/watchlist/all?sort=watchlistedAt%3Adesc&includeCollections=1&includeExternalMedia=1')
    expect(request[1]?.headers).toMatchObject({ 'x-plex-token': 'test-token', 'x-plex-container-size': '20' })
    expect(fetch.mock.calls[1]?.[0]).toBe('https://plex.tv/api/v2/user')
    expect(fetch.mock.calls[2]?.[0]).toBe('https://community.plex.tv/api')
    expect(jsonValue(fetch.mock.calls[2]?.[1]?.body)).toMatchObject({
      operationName: 'GetWatchHistoryHub', variables: { uuid: 'owner-1234', first: 20 },
    })
    expect(command.authStorage).toEqual({ origin: 'https://app.plex.tv', names: ['myPlexAccessToken'] })
    fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(Response.json({ MediaContainer: { size: 0 } }))
      .mockResolvedValueOnce(Response.json({ uuid: 'guest-1234', guest: true }))
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).toHaveBeenCalledTimes(6)
  })
})

describe('Odysee Following streams', () => {
  it('uses verified Odysee account preferences and only keeps signed claims from followed channels', async () => {
    const command = wave4D08Feeds.find(feed => feed.sourceName === 'Odysee')?.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing Odysee Following reader')
    const channel = 'a'.repeat(40)
    const claim = 'b'.repeat(40)
    const stranger = 'c'.repeat(40)
    const evaluate = vi.fn().mockResolvedValueOnce({ kind: 'pending' }).mockResolvedValueOnce({ kind: 'ready', ids: [channel] })
    const sleep = vi.fn()
    const page = feedPageFixture({ evaluate, sleep })
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ result: { items: [
      { claim_id: claim, signing_channel: { claim_id: channel }, canonical_url: 'lbry://@creator#a/video#b', value: { title: 'Video', description: 'Description' } },
      { claim_id: stranger, signing_channel: { claim_id: stranger }, canonical_url: 'lbry://@stranger#c/other#c', value: { title: 'Recommended' } },
    ] } }))
    expect(await command.read({ page, args: {}, fetch })).toEqual([
      { id: claim, title: 'Video', url: 'https://odysee.com/@creator:a/video:b', content: 'Description' },
    ])
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.na-backend.odysee.com/api/v1/proxy?m=claim_search')
    const body = fetch.mock.calls[0]?.[1]?.body
    expect(typeof body === 'string' && jsonObject(body).params).toMatchObject({ channel_ids: [channel], order_by: ['release_time'], claim_type: 'stream' })
    evaluate.mockResolvedValueOnce({ kind: 'auth' })
    await expect(command.read({ page, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function jsonValue(body: RequestInit['body']): unknown {
  return JSON.parse(requestBody(body))
}

function jsonObject(body: RequestInit['body']): Record<string, unknown> {
  const value = jsonValue(body)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON request object')
  return value as Record<string, unknown>
}

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a captured text request body')
  return body
}
