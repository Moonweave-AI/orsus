import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from './feed-page-fixture.ts'
import { FeedAuthRequiredError, type LocalFeedReader } from '../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../src/feed-sources/index.ts'
import { wave4D17Feeds } from '../src/feed-sources/wave4/d17.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a recorded fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function reader(name: string): LocalFeedReader {
  const command = wave4D17Feeds.find(source => source.sourceName === name)?.commands.F2
  if (command?.driver !== 'local') throw new Error('Missing F2 reader')
  return command.read
}

function context(page: IPage, sessionFetch?: typeof fetch) {
  return { page, sessionFetch: sessionFetch ?? null, args: {}, fetch: vi.fn() }
}

describe('Restored social and video account fences', () => {
  it('resolves private reads through the assembled registry with their provider cookie identity', () => {
    const sources = [
      { name: 'X Twitter', flows: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const, cookie: 'auth_token' },
      { name: 'YouTube', flows: ['F1', 'F2', 'F3', 'F6'] as const, cookie: 'LOGIN_INFO' },
      { name: 'Reddit', flows: ['F3', 'F5', 'F6'] as const, cookie: 'reddit_session' },
      { name: 'LinkedIn', flows: ['F1', 'F5'] as const, cookie: 'li_at' },
      { name: 'Instagram', flows: ['F1', 'F5', 'F6'] as const, cookie: 'sessionid' },
      { name: 'Instagram Reels', flows: ['F5'] as const, cookie: 'sessionid' },
      { name: 'Facebook', flows: ['F3', 'F5', 'F6'] as const, cookie: 'c_user' },
      { name: 'Pinterest', flows: ['F6'] as const, cookie: '__Secure-s_a' },
      { name: 'Niconico', flows: ['F6'] as const, cookie: 'user_session' },
      { name: 'Pixelfed', flows: ['F2'] as const, cookie: 'pxfs' },
      { name: 'Rumble', flows: ['F2'] as const, cookie: 'u_s' },
    ]
    for (const { name, flows, cookie } of sources) {
      const source = openCliFeedDescriptors.find(entry => entry.sourceName === name)
      for (const flow of flows) {
        expect(source?.commands[flow]?.authentication, `${name}/${flow}`).toBe('required')
        expect(source?.commands[flow]?.authCookies?.names, `${name}/${flow}`).toContain(cookie)
      }
    }
    for (const [name, flows] of [['TikTok', ['F1', 'F5']], ['TikTok Live', ['F1']]] as const) {
      const source = openCliFeedDescriptors.find(entry => entry.sourceName === name)
      for (const flow of flows) {
        expect(source?.commands[flow]?.authentication, `${name}/${flow}`).toBe('required')
        expect(source?.commands[flow]?.authCookies?.names).toContainEqual(['sessionid', 'sid_tt'])
      }
    }
    const command = (name: string) => openCliFeedDescriptors.find(entry => entry.sourceName === name)?.commands.F2
    expect(command('Bitchute')?.authStorage?.names).toContain('user_access_token')
    expect(command('Misskey')?.authPage?.verifyActor).toBeTypeOf('function')
    expect(command('Pixelfed')?.authCookies?.verifyActor).toBeTypeOf('function')
  })

  it('reads videos from the exact signed-in YouTube subscription feed', async () => {
    const dom = new JSDOM(`
      <a id="video-title-link" href="/watch?v=zzzzzzzzzzz">Other feed</a>
      <ytd-browse page-subtype="subscriptions">
        <ytd-rich-grid-media><a id="video-title-link" href="/watch?v=abcdefghijk&amp;tracking=1">Video</a></ytd-rich-grid-media>
        <ytd-rich-shelf-renderer is-shorts><a href="/shorts/ABCDEFGHIJK">Short</a></ytd-rich-shelf-renderer>
        <ytd-ad-slot-renderer><ytd-rich-grid-media><a id="video-title-link" href="/watch?v=yyyyyyyyyyy">Ad</a></ytd-rich-grid-media></ytd-ad-slot-renderer>
      </ytd-browse>`, { url: 'https://www.youtube.com/feed/subscriptions', runScripts: 'outside-only' })
    const page = feedPageFixture({
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    try {
      const command = openCliFeedDescriptors.find(entry => entry.sourceName === 'YouTube')?.commands.F2
      if (command?.driver !== 'local') throw new Error('Missing YouTube subscriptions reader')
      Reflect.set(dom.window, 'ytcfg', { get: () => true })
      await expect(command.read(context(page))).resolves.toEqual([
        { id: 'abcdefghijk', title: 'Video', url: 'https://www.youtube.com/watch?v=abcdefghijk' },
        { id: 'ABCDEFGHIJK', title: 'Short', url: 'https://www.youtube.com/shorts/ABCDEFGHIJK' },
      ])
      Reflect.set(dom.window, 'ytcfg', { get: () => false })
      await expect(command.read(context(page))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })
})

describe('Instagram Following posts and Reels', () => {
  it('reads the selected Instagram author and classifies Reels using the provider media type', async () => {
    const create = (code: string, username: string, product_type: string, media_type: number) => ({
      code, user: { username }, product_type, media_type, caption: { text: code },
    })
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ status: 'ok', items: [
      create('abcd', 'author', 'clips', 2), create('efgh', 'author', 'feed', 2),
      create('ijkl', 'other', 'clips', 2), create('mnop', 'author', 'clips', 1),
    ] }))
    const source = (name: string) => {
      const command = wave4D17Feeds.find(entry => entry.sourceName === name)?.commands.F5
      if (command?.driver !== 'local') throw new Error('Missing Instagram author command')
      return command
    }
    const ctx = { page: null, fetch: fetcher, sessionFetch: fetcher, args: { username: 'Author' } }
    const regular = source('Instagram')
    const reels = source('Instagram Reels')
    await expect(regular.read(ctx)).resolves.toEqual([
      expect.objectContaining({ id: 'abcd', url: 'https://www.instagram.com/reel/abcd/' }),
      expect.objectContaining({ id: 'efgh', url: 'https://www.instagram.com/p/efgh/' }),
      expect.objectContaining({ id: 'mnop', url: 'https://www.instagram.com/p/mnop/' }),
    ])
    await expect(reels.read(ctx)).resolves.toEqual([expect.objectContaining({ id: 'abcd' })])
    await expect(reels.read({ ...ctx, args: { username: '..' } })).rejects.toThrow('Invalid Instagram creator')
    expect(requestUrl(fetcher.mock.calls[0]?.[0])).toBe('https://www.instagram.com/api/v1/feed/user/author/username/?count=20')
  })

  it('uses the signed-in owner membership and keeps only Reel permalinks in the Reels flow', async () => {
    const instagram = 'https://www.instagram.com'
    const article = (author: string, type: string, id: string) => `<article>
      <header><a href="/${author}/">${author}</a></header>
      <a href="/${type}/${id}/"><time datetime="2026-10-01T00:00:00Z"></time></a>
      <h1 dir="auto">Caption ${id}</h1>
    </article>`
    const dom = new JSDOM('<main>' + article('following', 'p', 'post001')
      + article('following', 'reel', 'reel001') + article('stranger', 'reel', 'reel002') + '</main>',
    { url: instagram + '/?variant=following', runScripts: 'outside-only' })
    const page = feedPageFixture({
      getCookies: vi.fn().mockResolvedValue([{ name: 'ds_user_id', value: '123' }, { name: 'csrftoken', value: 'fixturecsrf' }]),
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ status: 'ok', users: [{ username: 'Following' }] }))
    try {
      expect(await reader('Instagram')(context(page, fetcher))).toEqual([
        expect.objectContaining({ id: 'post001', content: 'Caption post001' }),
        expect.objectContaining({ id: 'reel001', content: 'Caption reel001' }),
      ])
      expect(await reader('Instagram Reels')(context(page, fetcher))).toEqual([
        expect.objectContaining({ id: 'reel001', url: instagram + '/reel/reel001/' }),
      ])
      expect(requestUrl(fetcher.mock.calls[0]?.[0])).toBe(instagram + '/api/v1/friendships/123/following/?count=100')
      dom.reconfigure({ url: instagram })
      await expect(reader('Instagram')(context(page, fetcher))).rejects.toThrow('Invalid Instagram Following articles')
    } finally {
      dom.window.close()
    }
  })

  it('fails on incomplete membership instead of emitting a mixed home feed', async () => {
    const evaluate = vi.fn()
    const page = feedPageFixture({
      getCookies: vi.fn().mockResolvedValue([{ name: 'ds_user_id', value: '123' }, { name: 'csrftoken', value: 'fixturecsrf' }]),
      evaluate,
    })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: 'ok', users: [{ username: 'one' }], next_max_id: 'more' }))
      .mockResolvedValueOnce(Response.json({ status: 'ok', users: [{ username: 'two' }], next_max_id: 'more' }))
    await expect(reader('Instagram')(context(page, fetcher))).rejects.toThrow('Invalid Instagram following cursor')
    expect(evaluate).not.toHaveBeenCalled()
  })
})

function captured(url: string, payload: unknown) {
  return {
    url, method: 'GET', captureComplete: true, responseStatus: 200, responseBodyTruncated: false,
    responseContentType: 'application/json; charset=utf-8', responsePreview: JSON.stringify(payload),
  }
}

function capturePage(...responses: ReturnType<typeof captured>[]) {
  return {
    startNetworkCapture: vi.fn().mockResolvedValue(true),
    readNetworkCapture: vi.fn().mockResolvedValue(responses),
    goto: vi.fn().mockResolvedValue(undefined),
  }
}

describe('TikTok For You and Following', () => {
  it('reads only the signed-in account’s native For You module', async () => {
    const dom = new JSDOM('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json"></script>',
      { url: 'https://www.tiktok.com/foryou', runScripts: 'outside-only' })
    const page = feedPageFixture({
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    const command = wave4D17Feeds.find(source => source.sourceName === 'TikTok')?.commands.F1
    if (command?.driver !== 'local') throw new Error('Missing TikTok For You reader')
    const setData = (loggedIn: boolean) => {
      const node = dom.window.document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')!
      node.textContent = JSON.stringify({ __DEFAULT_SCOPE__: {
        'webapp.user-context': { isLoggedIn: loggedIn, user: { uniqueId: 'owner' } },
        'webapp.foryou.video': { statusCode: 0, itemList: [
          { id: '7608248907960814879', author: { uniqueId: 'author' }, video: { duration: 12 }, desc: 'Native recommendation' },
        ] },
        'webapp.explore.video': { statusCode: 0, itemList: [
          { id: '7608248907960814878', author: { uniqueId: 'author' }, video: { duration: 12 }, desc: 'Explore card' },
        ] },
      } })
    }
    try {
      setData(true)
      await expect(command.read(context(page))).resolves.toEqual([expect.objectContaining({
        id: '7608248907960814879', title: 'Native recommendation',
      })])
      setData(false)
      await expect(command.read(context(page))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })

  it('uses the platform video listing and excludes injected rooms and duplicate videos', async () => {
    const item = { id: '7412345678901234567', author: { uniqueId: 'owner' }, video: { duration: 9 }, desc: 'Video' }
    const page = capturePage(captured('https://www.tiktok.com/api/following/item_list/', {
      statusCode: 0, itemList: [item, { ...item, id: '7412345678901234568', video: undefined }, item],
    }))
    expect(await reader('TikTok')(context(feedPageFixture(page)))).toEqual([
      { id: item.id, title: 'Video', url: 'https://www.tiktok.com/@owner/video/' + item.id, content: 'Video' },
    ])
    expect(page.goto).toHaveBeenCalledWith('https://www.tiktok.com/following')
  })

  it('requires the LIVE Following channel and refresh reason on a first-party regional origin', async () => {
    const payload = { status_code: 0, data: [
      { data: { id_str: '7412345678901234567', title: 'Live stream', owner: { display_id: 'owner' } } },
    ] }
    const reason = 'live_mt_pc_web_follow_tab_refresh'
    const page = capturePage(
      captured('https://unrelated.example/webcast/feed/?channel_id=88&req_from=' + reason, { status_code: 0, data: [] }),
      captured('https://webcast.us.tiktok.com/webcast/feed/?channel_id=87&req_from=' + reason, { status_code: 0, data: [] }),
      captured('https://webcast.us.tiktok.com/webcast/feed/?channel_id=88&req_from=' + reason, payload),
    )
    expect(await reader('TikTok Live')(context(feedPageFixture(page)))).toEqual([
      { id: '7412345678901234567', title: 'Live stream', url: 'https://www.tiktok.com/@owner/live' },
    ])
    expect(page.goto).toHaveBeenCalledWith('https://www.tiktok.com/live/following')
  })
})

describe('TikTok Favorites', () => {
  it('reads only the active Favorites panel on the signed-in owner profile', async () => {
    const source = wave4D17Feeds.find(feed => feed.sourceName === 'TikTok')
    const command = source?.commands.F6
    if (command?.driver !== 'local') throw new Error('Missing TikTok Favorites reader')
    const origin = 'https://www.tiktok.com'
    const dom = new JSDOM(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json"></script>
      <main data-e2e="user-page">
        <a href="/@creator/video/7400000000000000000">Owner's unrelated video</a>
        <button role="tab" data-e2e="favorites-tab" aria-selected="false" aria-controls="favorites">Favorites</button>
        <section id="favorites" role="tabpanel" hidden>
          <a href="/@creator/video/7400000000000000001?track=yes" title="Saved video">Thumbnail</a>
          <a href="/@creator/video/7400000000000000001">Duplicate</a>
          <a href="https://other.invalid/@creator/video/7400000000000000002">External</a>
        </section>
      </main>`, { url: origin, runScripts: 'outside-only' })
    const bootstrap = dom.window.document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')!
    const setOwner = (handle: string, isLoggedIn = true) => {
      bootstrap.textContent = JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.user-context': { isLoggedIn, user: { uniqueId: handle } } } })
    }
    const tab = dom.window.document.querySelector('button')!
    const panel = dom.window.document.getElementById('favorites')!
    const click = vi.fn(() => {
      tab.setAttribute('aria-selected', 'true')
      panel.removeAttribute('hidden')
    })
    tab.addEventListener('click', click)
    const goto = vi.fn(async (url: string) => { dom.reconfigure({ url }) })
    const page = feedPageFixture({ goto, sleep: vi.fn(),
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    try {
      setOwner('owner')
      expect(source?.loginUrl).toBe(`${origin}/login`)
      expect(await command.read(context(page))).toEqual([{
        id: '7400000000000000001', title: 'Saved video', url: `${origin}/@creator/video/7400000000000000001`,
      }])
      expect(click).toHaveBeenCalledTimes(1)
      expect(goto).toHaveBeenCalledWith(`${origin}/@owner`)
      goto.mockImplementationOnce(async (url) => { dom.reconfigure({ url }); setOwner('other') })
      await expect(command.read(context(page))).rejects.toThrow('TikTok Favorites unavailable')
      setOwner('other', false)
      await expect(command.read(context(page))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })
})

describe('LinkedIn following posts', () => {
  it('intersects real posts with positive relationship evidence from the curation hub', async () => {
    const entity = (profile: string, member: string) => ({
      entityUrn: `urn:li:fsd_entityResultViewModel:(urn:li:fsd_profile:${profile},MYNETWORK_CURATION_HUB,DEFAULT)`,
      trackingUrn: 'urn:li:member:' + member,
    })
    const state = (profile: string, following: boolean) => ({
      $type: 'com.linkedin.voyager.dash.feed.FollowingState', entityUrn: 'urn:li:fsd_followingState:urn:li:fsd_profile:' + profile, following,
    })
    const following = entity('profile1', '101')
    const mutual = entity('profile2', '102')
    const follower = entity('profile3', '103')
    const response = (profiles: ReturnType<typeof entity>[], extra: unknown[]) => Response.json({
      data: { data: { searchDashClustersByAll: { elements: [{ items: profiles.map(p => ({ item: { '*entityResult': p.entityUrn } })) }] } } },
      included: [...profiles, ...extra],
    })
    const post = (id: string, member: string) => ({
      actor: { backendUrn: 'urn:li:member:' + member }, metadata: { backendUrn: 'urn:li:activity:' + id },
      commentary: { text: { text: 'Post ' + id } },
    })
    const page = feedPageFixture({ getCookies: vi.fn().mockResolvedValue([{ name: 'JSESSIONID', value: '"ajax:123"' }]) })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response([following], []))
      .mockResolvedValueOnce(response([mutual, follower], [state('profile2', true), state('profile3', false)]))
      .mockResolvedValueOnce(Response.json({ data: { feedDashMainFeedByMainFeed: {
        elements: [post('8001', '101'), post('8002', '102'), post('8003', '103'), post('8004', '104')],
      } } }))
    expect(await reader('LinkedIn')(context(page, fetcher))).toEqual([
      expect.objectContaining({ id: 'urn:li:activity:8001', content: 'Post 8001' }),
      expect.objectContaining({ id: 'urn:li:activity:8002', content: 'Post 8002' }),
    ])
    expect(fetcher.mock.calls.map(([input]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))).toEqual([
      expect.stringContaining('List(PEOPLE_FOLLOW)'),
      expect.stringContaining('List(FOLLOWERS)'),
      expect.stringContaining('sortOrder:REV_CHRON'),
    ])
    const expired = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(reader('LinkedIn')(context(page, expired))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})
