import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, type FeedCommand } from '../src/feed-descriptor.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

function platform(name: string) {
  const source = openCliFeedDescriptors.find(entry => entry.sourceName === name)
  if (!source) throw new Error('Missing platform descriptor')
  return source
}

function browserDom(dom: JSDOM) {
  return {
    evaluate: (fn: (data: never) => unknown, data: unknown) =>
      dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`),
    goto: (url: string) => { dom.reconfigure({ url }) },
    sleep: vi.fn(),
  }
}

function local(command: FeedCommand | undefined) {
  if (command?.driver !== 'local') throw new Error('Missing local reader')
  return command
}

describe('VK desktop browser walls', () => {
  function post(id: string, content: string, nesting = 0) {
    return `<article data-testid="post" data-post-id="${id}" data-post-nesting-lvl="${nesting}">
      <a data-testid="post_date_block_preview" href="/wall${id}">Date</a>
      <div data-testid="post_text">${content}</div></article>`
  }
  function wallFixture() {
    const dom = new JSDOM(`<div data-testid="group_tab_wall" aria-selected="true"></div>
      <div id="page_wall_posts" class="own">${post('12_52', 'Author post')}${post('99_7', 'Someone else')}</div>
      <div id="page-wall"><div role="feed" data-testid="feed-items">
        ${post('-12_22', 'Community post')}${post('-99_7', 'Suggested post')}${post('-12_23', 'Nested quote', 1)}
      </div></div>${post('-12_24', 'Outside the selected community wall')}`,
    { url: 'https://vk.ru', runScripts: 'outside-only' })
    Reflect.set(dom.window, 'cur', { apiPrefetchCache: [
      { method: 'utils.resolveScreenName', request: { screen_name: 'community' }, response: { object_id: 12, type: 'group' } },
      { method: 'utils.resolveScreenName', request: { screen_name: 'creator' }, response: { object_id: 12, type: 'user' } },
    ] })
    return dom
  }

  it('loads only posts belonging to the selected community and author through their exact registered inputs', async () => {
    const source = platform('VK')
    const dom = wallFixture()
    try {
      const page = feedPageFixture(browserDom(dom))
      const community = source.commands.F3!
      const author = source.commands.F5!
      await expect(runFeedCommand(source, community, page, 20, 24000, 'https://vk.com/community/')).resolves.toEqual([
        { id: '-12_22', title: 'Community post', url: 'https://vk.ru/wall-12_22', content: { text: 'Community post', format: 'text' } },
      ])
      await expect(runFeedCommand(source, author, page, 20, 24000, 'creator')).resolves.toEqual([
        { id: '12_52', title: 'Author post', url: 'https://vk.ru/wall12_52', content: { text: 'Author post', format: 'text' } },
      ])
      await expect(runFeedCommand(source, author, page, 20, 24000, 'community')).rejects.toThrow('VK selected posts unavailable')
      await expect(runFeedCommand(source, community, page, 20, 24000, 'example.org/path')).rejects.toThrow('Invalid feed resource')
      await expect(runFeedCommand(source, source.detail!.command, page, 20, 24000, 'https://vk.com/wall-12_22')).resolves.toMatchObject([
        { id: '-12_22', content: { text: 'Community post' } },
      ])
    } finally {
      dom.window.close()
    }
  })

  it('reads the native recommendation section only and identifies the current VK account', async () => {
    const source = platform('VK')
    const command = local(source.commands.F1)
    const dom = new JSDOM(`<div id="feed_rows">${post('-12_22', 'Recommended')}</div>${post('-99_7', 'Outside feed')}`,
      { url: 'https://vk.ru', runScripts: 'outside-only' })
    const page = feedPageFixture(browserDom(dom))
    try {
      Reflect.set(dom.window, 'vk', { id: 17 })
      Reflect.set(dom.window, 'cur', { module: 'feed', section: 'recommended' })
      await expect(command.authPage!.verifyActor(page)).resolves.toBe('17')
      await expect(command.read({ page, args: {}, fetch: vi.fn() })).resolves.toMatchObject([{ id: '-12_22' }])
      Reflect.set(dom.window, 'cur', { module: 'feed', section: 'news' })
      await expect(command.read({ page, args: {}, fetch: vi.fn() })).rejects.toThrow('VK selected posts unavailable')
      Reflect.set(dom.window, 'vk', { id: 0 })
      await expect(command.authPage!.verifyActor(page)).resolves.toBeNull()
    } finally {
      dom.window.close()
    }
  })

  it('retains only the current VK account’s native bookmark post tab', async () => {
    const command = local(platform('VK').commands.F6)
    const dom = new JSDOM(`<main id="page_body">
      <a class="ui_tab_sel" href="/fave?section=posts">Записи</a>
      ${post('-12_22', 'Saved post')}</main>${post('-99_7', 'Outside bookmarks')}`,
    { url: 'https://vk.ru', runScripts: 'outside-only' })
    const page = feedPageFixture(browserDom(dom))
    try {
      Reflect.set(dom.window, 'vk', { id: 17 })
      const context = { page, fetch: vi.fn(), args: {} }
      await expect(command.read(context)).resolves.toMatchObject([{ id: '-12_22' }])
      dom.window.document.querySelector('.ui_tab_sel')!.classList.remove('ui_tab_sel')
      await expect(command.read(context)).rejects.toThrow('VK selected posts unavailable')
      Reflect.set(dom.window, 'vk', { id: 0 })
      await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })

  it('keeps clips from the public Trends tab and excludes the recommendation response', async () => {
    const source = platform('VK')
    const command = local(source.commands.F4)
    expect(command.authentication).toBe('anonymous')
    const dom = new JSDOM('', { url: 'https://m.vk.ru', runScripts: 'outside-only' })
    const row = (id: number) => ({ type: 'short_video_full_legacy',
      item: { type: 'short_video', id, owner_id: -12, title: `Clip ${id}`, description: `Caption ${id}` } })
    const response = (ref: string, items: readonly unknown[]) => ({
      url: 'https://web.api.vk.ru/method/shortVideo.getRecom?v=5.199', method: 'POST', responseStatus: 200,
      captureComplete: true, requestBodyTruncated: false, responseBodyTruncated: false, requestBodyPreview: `ref=${ref}`,
      responsePreview: JSON.stringify({ response: { feed: { items } } }),
    })
    const page = feedPageFixture({
      ...browserDom(dom), startNetworkCapture: vi.fn(async () => true),
      readNetworkCapture: vi.fn(async () => [
        response('clips_tab', [row(900)]),
        response('clips_trends_tab', [row(200), { ...row(999), type: 'ads' }, row(100), row(200)]),
      ]),
    })
    try {
      Reflect.set(dom.window, 'cur', { screen: 'clips_tab_trends' })
      await expect(runFeedCommand(source, command, page, 20, 24000)).resolves.toEqual([
        { id: '-12_200', title: 'Clip 200', url: 'https://vk.ru/clip-12_200', content: { format: 'text', text: 'Caption 200' } },
        { id: '-12_100', title: 'Clip 100', url: 'https://vk.ru/clip-12_100', content: { format: 'text', text: 'Caption 100' } },
      ])
      Reflect.set(dom.window, 'cur', { screen: 'clips' })
      await expect(runFeedCommand(source, command, page, 20, 24000)).rejects.toThrow('VK Clips Trends did not return its native feed')
    } finally {
      dom.window.close()
    }
  })

  it('keeps native Following clips from current subscribed owners under the same account', async () => {
    const source = platform('VK')
    const command = local(source.commands.F2)
    const dom = new JSDOM('', { url: 'https://m.vk.ru', runScripts: 'outside-only' })
    Reflect.set(dom.window, 'cur', { screen: 'clips' })
    Reflect.set(dom.window, 'vk', { id: 17 })
    const clip = (owner: number) => ({ type: 'short_video_full',
      item: { id: 200, owner_id: owner, title: `Clip from ${owner}`, description: 'Original caption' } })
    let changeAccount = false
    const capture = vi.fn(async () => {
      if (changeAccount) Reflect.set(dom.window, 'vk', { id: 18 })
      return [{
        url: 'https://web.api.vk.ru/method/shortVideo.getSubscriptionsShortVideos', method: 'POST',
        responseStatus: 200, captureComplete: true, requestBodyTruncated: false, responseBodyTruncated: false,
        requestBodyPreview: 'count=10',
        responsePreview: JSON.stringify({ response: {
          feed: { items: [clip(-12), clip(55), clip(-24), clip(17)] },
          groups: [{ id: 12, is_member: 1 }, { id: 24, is_member: 0 }],
          profiles: [{ id: 55, friend_status: 1 }, { id: 17, friend_status: 3 }],
        } }),
      }]
    })
    const page = feedPageFixture({ ...browserDom(dom), startNetworkCapture: vi.fn(async () => true), readNetworkCapture: capture })
    try {
      await expect(runFeedCommand(source, command, page, 20, 24000)).resolves.toMatchObject([
        { id: '-12_200', content: { text: 'Original caption' } }, { id: '55_200' },
      ])
      changeAccount = true
      await expect(runFeedCommand(source, command, page, 20, 24000)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      Reflect.set(dom.window, 'vk', { id: 0 })
      await expect(runFeedCommand(source, command, page, 20, 24000)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      expect(capture).toHaveBeenCalledTimes(2)
    } finally {
      dom.window.close()
    }
  })
})

describe('Instagram Reels recommendations', () => {
  const origin = 'https://www.instagram.com'
  const operation = 'PolarisClipsHomeRootQuery'
  const code = 'ClipAbc9'
  const recommendation = {
    media: { code, product_type: 'clips', media_type: 2, user: { username: 'author' }, caption: { text: 'A reel' }, taken_at: 1_700_000_000 },
  }
  const data = { xdt_api__v1__clips__home__connection_v2: { edges: [
    { node: recommendation }, { node: recommendation }, { node: { media: { ...recommendation.media, code: 'Photo12', media_type: 1 } } },
  ] } }
  const variables = { data: { container_module: 'clips_tab_desktop_page' }, first: 2 }
  const request = new URLSearchParams({ fb_api_req_friendly_name: operation, variables: JSON.stringify(variables) }).toString()

  it('accepts only the unseeded native Reels connection and rechecks the account', async () => {
    const command = local(platform('Instagram Reels').commands.F1)
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    let actor = '42'
    Reflect.set(dom.window, 'require', () => ({ USER_ID: actor }))
    const entry = {
      method: 'POST', url: origin + '/api/graphql/', captureComplete: true, requestBodyPreview: request,
      requestBodyTruncated: false, responseStatus: 200, responseBodyTruncated: false, responsePreview: JSON.stringify({ data }),
    }
    const wrong = { ...entry, requestBodyPreview: request.replace(operation, 'PolarisClipsViewerFollowingRootQuery'),
      responsePreview: JSON.stringify({ data: { xdt_api__v1__clips__home__connection_v2: { edges: [] } } }) }
    const capture = vi.fn().mockResolvedValue([wrong, entry])
    const page = feedPageFixture({ ...browserDom(dom), startNetworkCapture: vi.fn().mockResolvedValue(true), readNetworkCapture: capture })
    try {
      await expect(command.read({ page, fetch: vi.fn(), args: {} })).resolves.toEqual([
        { id: code, title: 'A reel', url: origin + '/reel/' + code + '/', content: 'A reel', publishedAt: '2023-11-14T22:13:20.000Z' },
      ])
      capture.mockImplementationOnce(async () => { actor = '43'; return [entry] })
      await expect(command.read({ page, fetch: vi.fn(), args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
      actor = '0'
      await expect(command.read({ page, fetch: vi.fn(), args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })

  it('accepts an exact actor-owned server preload without a new API request', async () => {
    const command = local(platform('Instagram Reels').commands.F1)
    const id = `adp_${operation}RelayPreloader_123`
    const payload = { require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
      ['CometPlatformRootClient', 'initialize', null, [{ expectedPreloaders: [{ actorID: '42', preloaderID: id, queryName: operation, variables }] }]],
      ['RelayPrefetchedStreamCache', 'next', null, [id, { __bbox: { result: { data } } }]],
    ] } }]]] }
    const dom = new JSDOM(`<script type="application/json" data-sjs>${JSON.stringify(payload)}</script>`, { url: origin, runScripts: 'outside-only' })
    Reflect.set(dom.window, 'require', () => ({ USER_ID: '42' }))
    const capture = vi.fn()
    const page = feedPageFixture({ ...browserDom(dom), startNetworkCapture: vi.fn().mockResolvedValue(true), readNetworkCapture: capture })
    try {
      await expect(command.read({ page, args: {}, fetch: vi.fn() })).resolves.toMatchObject([{ id: code }])
      expect(capture).not.toHaveBeenCalled()
    } finally {
      dom.window.close()
    }
  })
})

describe('Twitch recent watched videos', () => {
  it('uses the signed-in viewer connection and excludes malformed and unwatched videos', async () => {
    const command = local(platform('Twitch').commands.F6)
    const node = { id: '42', title: 'A Twitch VOD', description: 'Video details', createdAt: '2026-10-01T12:00:00Z' }
    const edge = { node, history: { updatedAt: '2026-11-05T14:00:00Z' } }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { currentUser: { id: '17', viewedVideos: { edges: [edge, edge, { node: { ...node, id: '43' } }] } } } }))
      .mockResolvedValueOnce(Response.json({ data: { currentUser: null } }))
    const page = feedPageFixture({ getCookies: vi.fn().mockResolvedValue([{ name: 'auth-token', value: 'fixturetoken' }]) })
    const context = { page, args: {}, fetch: fetcher }
    await expect(command.read(context)).resolves.toEqual([{
      id: '42', title: node.title, url: 'https://www.twitch.tv/videos/42', content: node.description,
      publishedAt: node.createdAt, summary: 'Last watched 2026-11-05T14:00:00.000Z',
    }])
    const watchedVideos: unknown = expect.stringContaining('viewedVideos(first: 20)')
    expect(fetcher).toHaveBeenCalledWith('https://gql.twitch.tv/gql', expect.objectContaining({
      method: 'POST', body: watchedVideos,
    }))
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Lemon8 keyword discovery', () => {
  const origin = 'https://www.lemon8-app.com'
  const article = { groupId: '7574730017262252560', author: { linkName: 'coffee.author' }, title: 'Coffee Beans', articleRegion: 'us' }

  it('uses the requested keyword dataset and filters out unrelated and foreign-region articles', async () => {
    const source = platform('Lemon8')
    const query = 'trail running'
    const data = { query, isBanned: false, article_v2: { items: [
      { article: { ...article, title: 'Trail running tips' } },
      { article: { ...article, groupId: '7574730017262252561' } },
      { article: { ...article, groupId: '7574730017262252562', title: 'Trail running route', articleRegion: 'id' } },
    ] } }
    const dom = new JSDOM(`<script async>__remixContext.r("routes/discover.$keyword", "$DiscoverData+trail%20running", ${JSON.stringify(data)})</script>`,
      { url: origin, runScripts: 'outside-only' })
    const page = feedPageFixture(browserDom(dom))
    try {
      await expect(runFeedCommand(source, source.search!.command, page, 20, 24000, query)).resolves.toEqual([
        { id: article.groupId, title: 'Trail running tips', url: `${origin}/@coffee.author/${article.groupId}?region=us` },
      ])
      await expect(runFeedCommand(source, source.search!.command, page, 20, 24000, 'unrelated')).rejects.toThrow('Lemon8 keyword results unavailable')
    } finally {
      dom.window.close()
    }
  })

  it('reads the native inert hydration envelope used by the desktop page', async () => {
    const source = platform('Lemon8')
    const data = { query: 'coffee beans', isBanned: false, article_v2: { items: [{ article }] } }
    const payload = { fn: 'r', args: ['routes/discover.$keyword', '$DiscoverData+coffee%20beans', data] }
    const dom = new JSDOM(`<script type="application/json">${JSON.stringify(payload)}</script>`,
      { url: origin, runScripts: 'outside-only' })
    try {
      const page = feedPageFixture(browserDom(dom))
      await expect(runFeedCommand(source, source.search!.command, page, 20, 24000, 'coffee beans')).resolves.toMatchObject([{ id: article.groupId }])
    } finally {
      dom.window.close()
    }
  })

  it('accepts a same-keyword Experience redirect verified by the provider’s canonical metadata', async () => {
    const source = platform('Lemon8')
    const canonicalUrl = origin + '/experience/coffee-beans?region=us'
    const data = { state: { loaderData: { 'routes/experience.$keyword': {
      '$SEOCurrentTraffic': { pageType: 'experience_article', standardKeyword: 'Coffee Beans', canonicalUrl },
      '$ExperienceRelatedPost+coffee-beans': { items: [article] },
    } } } }
    const dom = new JSDOM(`<script type="application/json" data-ttark="__remixContext">${encodeURIComponent(JSON.stringify(data))}</script>`,
      { url: origin, runScripts: 'outside-only' })
    const page = feedPageFixture({ ...browserDom(dom), goto: () => { dom.reconfigure({ url: canonicalUrl }) } })
    try {
      await expect(runFeedCommand(source, source.search!.command, page, 20, 24000, 'coffee beans')).resolves.toMatchObject([{ id: article.groupId }])
      await expect(runFeedCommand(source, source.search!.command, page, 20, 24000, 'trail running')).rejects.toThrow('Lemon8 keyword results unavailable')
    } finally {
      dom.window.close()
    }
  })
})

describe('Plex Discover followed activity', () => {
  it('checks the Plex account and keeps native activities whose author the same viewer follows', async () => {
    const source = platform('Plex Discover')
    const command = local(source.commands.F2)
    const actor = 'account_uuid'
    const author = 'followed_user'
    const activity = (id: string, userId: string, following: boolean, scenario = 'activityFeed') => ({
      _component: 'ActivityCard', id, title: 'Pat reviewed', subtitle: 'A Film', message: { content: 'A good film.' },
      data: { userId, type: 'ActivityReview' },
      link: { url: `/discover/activity/${id}?metricsOrigin=activityFeed`,
        metrics: { click: { properties: { activityId: id, page: 'activityFeed', following, scenario } } } },
    })
    const event = 'c716c84a-296e-4a2a-a193-000000000001'
    const id = (i: number) => event.slice(0, -1) + String(i)
    const screen = { _screen: 'Custom', ui: { content: [
      activity(id(2), 'other_friend', false), activity(id(3), actor, true), activity(id(4), author, true, 'promotedActivityZeroState'),
      activity(event, author, true), activity(event, author, true),
    ] } }
    const page = feedPageFixture({ evaluate: vi.fn().mockResolvedValue({ token: 'plex-token', client: 'plex-client' }) })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ uuid: actor }))
      .mockResolvedValueOnce(Response.json(screen))
      .mockResolvedValueOnce(Response.json({ uuid: actor }))
      .mockResolvedValueOnce(Response.json({ ui: { title: 'Unauthorized' } }, { status: 401 }))
    const context = { page, args: {}, fetch: fetcher }
    await expect(command.read(context)).resolves.toEqual([{
      id: event, title: 'Pat reviewed A Film', url: `https://watch.plex.tv/discover/activity/${event}`, content: 'A good film.',
    }])
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://plex.tv/api/v2/user', 'https://luma.plex.tv/api/screen/discover/activity',
    ])
    expect(fetcher.mock.calls.every(([, options]) => new Headers(options?.headers).get('x-plex-token') === 'plex-token')).toBe(true)
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Plex Discover recommendations', () => {
  it('collects the native account shelf without replacing it with Trending tiles or sponsored tiles', async () => {
    const source = platform('Plex Discover')
    const command = local(source.commands.F1)
    const id = '5d9c086d2192ba001f310238'
    const hub = 'hub.home.rec-for-services'
    const tile = {
      _component: 'ArtworkTile', id: `tv.plex.provider.discover-${id}`, label: 'A Show',
      link: { url: '/show/a-show?context=homepage' },
      metrics: { impression: { itemId: id, itemType: 'show', groupId: hub } },
    }
    const shelf = {
      _component: 'TileScroller', id: 'tv.plex.provider.discover-home.rec-for-services', title: 'Recommended On Your Services',
      metricsID: hub, metrics: { impression: { page: 'discover.trending' } },
      content: [{ ...tile, actions: [{ id: 'clickTracker' }] }, tile],
    }
    const trending = { ...shelf, id: 'tv.plex.provider.discover-home.top_watchlisted', title: 'Most Watchlisted This Week' }
    const page = feedPageFixture({ evaluate: vi.fn().mockResolvedValue({ token: 'plex-token', client: 'plex-client' }) })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ uuid: 'account_uuid' }))
      .mockResolvedValueOnce(Response.json({ _screen: 'Stack', ui: { content: [trending, shelf] } }))
      .mockResolvedValueOnce(Response.json({ uuid: 'account_uuid' }))
      .mockResolvedValueOnce(Response.json({ _screen: 'Stack', ui: { content: [trending] } }))
    const context = { page, args: {}, fetch: fetcher }
    await expect(command.read(context)).resolves.toEqual([
      { id: `plex://show/${id}`, title: 'A Show', url: 'https://watch.plex.tv/show/a-show' },
    ])
    expect(fetcher.mock.calls[1]?.[0]).toBe('https://luma.plex.tv/api/screen/discover/trending')
    await expect(command.read(context)).rejects.toThrow('Plex account recommendation shelf unavailable')
  })
})

describe('Facebook Watch recommendations', () => {
  it('uses only the signed-in unseeded Reels bookmark and verifies the response actor', async () => {
    const origin = 'https://www.facebook.com'
    const command = local(platform('Facebook Watch').commands.F1)
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    Reflect.set(dom.window, 'require', () => ({ USER_ID: '42' }))
    const variables = {
      referral_source: 'fb_shorts_bookmark', surface_type: 'FEED_VIDEO_DEEP_DIVE', initial_node_id: '', page_id: '',
      group_id_list: [], shouldIncludeInitialNodeFetch: false, shouldShowReelsForPage: false,
    }
    const node = { __typename: 'Story', sponsored_data: null, message: { text: 'Recommended video' },
      short_form_video_context: { video: { __typename: 'Video', id: '1501' }, shareable_url: origin + '/reel/1501' } }
    const payload = (id: string) => ({ data: { viewer: { actor: { id, __typename: 'User' }, lasso_blue_feed: { edges: [
      { node }, { node: { ...node, sponsored_data: { id: 'ad' } } }, { node },
    ] } } } })
    const entry = (id: string, args = variables) => ({
      method: 'POST', url: origin + '/api/graphql/', captureComplete: true,
      requestBodyPreview: new URLSearchParams({
        fb_api_req_friendly_name: 'FBReelsRootWithEntrypointQuery', variables: JSON.stringify(args),
      }).toString(),
      requestBodyTruncated: false, responseStatus: 200, responseBodyTruncated: false,
      responsePreview: 'for (;;);' + JSON.stringify(payload(id)) + '\n' + JSON.stringify({ path: ['viewer'] }),
    })
    const capture = vi.fn().mockResolvedValue([entry('98', { ...variables, initial_node_id: '1501' }), entry('42')])
    const page = feedPageFixture({ ...browserDom(dom), startNetworkCapture: vi.fn().mockResolvedValue(true), readNetworkCapture: capture })
    const context = { page, fetch: vi.fn(), args: {} }
    try {
      await expect(command.read(context)).resolves.toEqual([
        { id: '1501', title: 'Recommended video', url: origin + '/reel/1501', content: 'Recommended video' },
      ])
      capture.mockResolvedValueOnce([entry('98')])
      await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })
})

describe('Dailymotion For You', () => {
  it('reads only the selected account’s initial personalized query and rejects an account switch', async () => {
    const origin = 'https://www.dailymotion.com'
    const command = local(platform('Dailymotion').commands.F1)
    const dom = new JSDOM(`<a href="/owner-one" data-testid="vertical-nav-item" class="VerticalNav__profileItem___txmY8">Owner</a>
      <a href="/us#for-you" data-testid="vertical-nav-item">For you</a>`, { url: origin + '/us#following', runScripts: 'outside-only' })
    const navigation = dom.window.document.querySelector('a[href="/us#for-you"]')!
    const clicked = vi.fn((event: Event) => {
      event.preventDefault()
      dom.reconfigure({ url: origin + '/us#for-you' })
      navigation.setAttribute('aria-current', 'page')
    })
    navigation.addEventListener('click', clicked)
    const post = { xid: 'xbnjmwy', __typename: 'Video', isPublished: true, title: 'A recommendation' }
    const capture = (operationName: string, watchedVideoIds: string[], story = post) => ({
      url: 'https://api.dailymotion.com/v1/graphql', method: 'POST', captureComplete: true,
      requestBodyTruncated: false, responseBodyTruncated: false, responseStatus: 200,
      requestBodyPreview: JSON.stringify({ operationName, variables: { first: 4, watchedVideoIds, isSEO: false },
        query: 'query HOME_FOR_YOU_FEED_QUERY { conversations(filter: { algorithm: { eq: PERSONALIZED } }) { edges { node { id } } } }' }),
      responsePreview: JSON.stringify({ data: { conversations: { edges: [story, story, { ...story, xid: 'xbnjmzz', isPublished: false }]
        .map(item => ({ node: { story: item } })) } } }),
    })
    const valid = capture('HOME_FOR_YOU_FEED_QUERY', [])
    const network = vi.fn().mockResolvedValue([
      capture('NEW_HOME_QUERY', [], { ...post, xid: 'xbnother' }),
      capture('HOME_FOR_YOU_FEED_QUERY', ['watched'], { ...post, xid: 'xbnseeded' }), valid,
    ])
    const page = feedPageFixture({ ...browserDom(dom), startNetworkCapture: vi.fn().mockResolvedValue(true), readNetworkCapture: network })
    const context = { page, fetch: vi.fn(), args: {} }
    try {
      await expect(command.read(context)).resolves.toEqual([{ id: post.xid, title: post.title, url: `${origin}/video/${post.xid}` }])
      expect(clicked).toHaveBeenCalledTimes(1)
      network.mockImplementationOnce(async () => {
        dom.window.document.querySelector('a[class*="profileItem"]')?.setAttribute('href', '/owner-two')
        return [valid]
      })
      await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })
})
