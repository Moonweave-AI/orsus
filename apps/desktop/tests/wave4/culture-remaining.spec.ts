// @vitest-environment jsdom
/** Native culture feed readers preserve the selected provider view and account. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey, type OpenCliFeedDescriptor } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'
import { cultureRemainingFeeds } from '../../src/feed-sources/wave4/culture-remaining.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

type Fixture = { markup: string; globals?: Readonly<Record<string, unknown>> }

function browser(home: string, pages: Readonly<Record<string, Fixture>>) {
  const activate = (target: string) => {
    const fixture = pages[target]
    const document = new DOMParser().parseFromString(fixture?.markup ?? '', 'text/html')
    const base = document.createElement('base')
    base.href = target
    document.head.prepend(base)
    vi.stubGlobal('location', new URL(target))
    vi.stubGlobal('document', document)
    for (const [key, value] of Object.entries(fixture?.globals ?? {})) vi.stubGlobal(key, value)
  }
  activate(home)
  return feedPageFixture({
    goto: async (target: string) => { activate(target) },
    sleep: async () => {},
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
}

function source(name: string): OpenCliFeedDescriptor {
  const value = openCliFeedDescriptors.find(entry => entry.sourceName === name)
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

function command(name: string, flow: keyof OpenCliFeedDescriptor['commands']) {
  const value = source(name).commands[flow]
  if (value?.driver !== 'local') throw new Error(`Missing ${name} ${flow}`)
  return value
}

afterEach(() => vi.unstubAllGlobals())

it('wires culture readers through the Desktop source registry', () => {
  for (const entry of cultureRemainingFeeds) {
    for (const [flow, reader] of Object.entries(entry.commands)) {
      expect(source(entry.sourceName).commands[flow as keyof OpenCliFeedDescriptor['commands']]).toBe(reader)
    }
  }
})

it('projects only official Letterboxd popular lists and distinguishes the diary from the watchlist', async () => {
  const origin = 'https://letterboxd.com'
  const home = origin + '/lists/popular/'
  const film = origin + '/film/alien/'
  const date = '2026-10-31T00:00:00.000Z'
  const viewer = { person: { loggedIn: true, username: 'viewer' } }
  const diary = origin + '/viewer/diary/'
  const watchlist = origin + '/viewer/watchlist/'
  const fixture = browser(home, {
    [home]: { markup: '<main id="content"><div class="list-summary-list"><article data-film-list-id="8"><h2 class="name"><a href="/official/list/popular/">Popular List</a></h2></article></div><a href="/film/alien/">Unrelated</a></main>', globals: viewer },
    [diary]: { markup: '<body data-owner="viewer"><main id="content"><table id="diary-table"><tr data-viewing-id="9" data-object-id="viewing:9"><td><a class="daydate" href="/viewer/diary/films/for/2026/10/31/">31</a><span data-viewingable-link="/film/alien/" data-viewingable-name="Alien"></span></td></tr></table></main></body>', globals: viewer },
    [watchlist]: { markup: '<body><main id="content"><nav><a class="js-page-watchlist" data-owner="viewer"></a></nav><section class="js-watchlist-main-content"><div data-item-link="/film/alien/" data-item-name="Alien (1979)"></div></section></main></body>', globals: viewer },
  })
  const fetch = vi.fn<typeof globalThis.fetch>()
  await expect(command('Letterboxd', 'F4').read({ page: fixture, args: {}, fetch })).resolves.toEqual([
    { id: 'popular:8', title: 'Popular List', url: origin + '/official/list/popular/' },
  ])
  await expect(command('Letterboxd', 'F6').read({ page: fixture, args: { collection: 'diary' }, fetch })).resolves.toEqual([
    { id: 'diary:viewing:9', title: 'Alien', url: film, publishedAt: date },
  ])
  await fixture.goto(home)
  await expect(command('Letterboxd', 'F6').read({ page: fixture, args: { collection: 'watchlist' }, fetch })).resolves.toEqual([
    { id: 'watchlist:/film/alien/', title: 'Alien (1979)', url: film },
  ])
  vi.stubGlobal('person', { loggedIn: false, username: '' })
  await expect(command('Letterboxd', 'F2').read({ page: fixture, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

describe('Bandcamp Music Feed', () => {
  afterEach(() => vi.restoreAllMocks())
  const descriptor = source('Bandcamp')
  const reader = command('Bandcamp', 'F2')
  const home = reader.origin!
  const endpoint = 'https://bandcamp.com/fan_dash_feed_updates'
  const firstCursor = 1_794_000_000
  const pagedata = (id: number | null) => `<div id="pagedata" data-blob='${JSON.stringify({
    current_fan: { fan_id: id, username: id ? 'Viewer' : null },
  })}'></div>`
  const story = (id: number, type = 'nr', fan = 7) => ({
    story_type: type, fan_id: fan, band_id: 12, tralbum_id: id, tralbum_type: 'a',
    item_id: id, item_type: 'a', item_title: `Release ${id}`, band_name: 'Act',
    item_url: `https://act.bandcamp.com/album/release-${id}?from=feed`,
    story_date: '05 Nov 2026 00:00:00 GMT',
  })
  const response = (entries: unknown[], next?: number) => Response.json({
    stories: { entries, oldest_story_date: next },
  })

  it('reads followed release stories beyond purchase-only pages and opens the same release ID', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_795_000_000_000)
    const page = browser(home, { [home]: { markup: pagedata(7) } })
    const requests: { fan: string | null; cursor: string | null }[] = []
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const request = new Request(input, init)
      if (request.url.startsWith('https://bandcamp.com/api/mobile/24/tralbum_details?')) {
        const url = new URL(request.url)
        expect(url.searchParams.get('tralbum_id')).toBe('24')
        expect(url.searchParams.get('band_id')).toBe('12')
        return Response.json({ id: 24, title: 'Release 24', type: 'a', band: { band_id: 12 },
          bandcamp_url: 'https://act.bandcamp.com/album/release-24', about: 'Release notes' })
      }
      expect(request.url).toBe(endpoint)
      expect(request.method).toBe('POST')
      expect(request.credentials).toBe('include')
      const form = await request.formData()
      const fan = form.get('fan_id')
      const cursor = form.get('older_than')
      if (typeof fan !== 'string' || typeof cursor !== 'string') throw new Error('Expected Bandcamp form values')
      requests.push({ fan, cursor })
      return requests.length === 1 ? response([story(91, 'np', 8), story(92, 'fp', 9),
        { ...story(93), item_type: 'p' }], firstCursor) : response([story(24), story(24)], 0)
    })
    vi.stubGlobal('fetch', fetch)
    const accountKey = await feedPageActorKey(descriptor.id, reader.authPage!, page)
    const items = await runFeedCommand(descriptor, reader, page, 30, 20_000, undefined, {
      ...(accountKey && { accountKey }), timeoutMs: 5_000, signal: AbortSignal.timeout(5_000),
    })
    expect(requests).toEqual([{ fan: '7', cursor: '1795000000' }, { fan: '7', cursor: String(firstCursor) }])
    expect(items).toEqual([{ id: '12:a:24', title: 'Release 24', summary: 'Act',
      publishedAt: '2026-11-05T00:00:00.000Z', url: 'https://act.bandcamp.com/album/release-24' }])
    const detail = descriptor.detail?.command
    if (!detail || !items[0]) throw new Error('Missing Bandcamp detail operation')
    await expect(runFeedCommand(descriptor, detail, null, 1, 20_000, items[0].id)).resolves.toMatchObject([
      { id: '12:a:24', content: { text: 'Release notes', format: 'text' } },
    ])
  })

  it('rejects foreign stories, account changes, repeated cursors, and unfinished pages', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_795_000_000_000)
    const read = (pages: Response[], actor: number | null = 7, finalActor = actor) => {
      const page = browser(home, { [home]: { markup: pagedata(actor) } })
      const sessionFetch = vi.fn<typeof globalThis.fetch>(async () => {
        const next = pages.shift()
        if (!next) throw new Error('Unexpected Bandcamp feed request')
        document.getElementById('pagedata')?.remove()
        const template = document.createElement('template')
        template.innerHTML = pagedata(finalActor)
        document.body.append(template.content)
        return next
      })
      const fixture = feedPageFixture({ evaluate: page.evaluate.bind(page), goto: async () => {} })
      return reader.read({ page: fixture, args: {}, fetch: vi.fn(), sessionFetch })
    }
    await expect(read([response([story(24, 'nr', 8)])])).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read([response([story(24)])], 7, 8)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read([], null)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read([response([{ ...story(24), tralbum_type: 'unknown' }])])).rejects.toThrow('Invalid Bandcamp Music Feed release type')
    await expect(read([response([story(24)], firstCursor), response([story(25)], firstCursor)]))
      .rejects.toThrow('Invalid Bandcamp Music Feed cursor')
    await expect(read(Array.from({ length: reader.maxRequests ?? 0 }, (_, index) => response([story(24 + index)], firstCursor - index))))
      .rejects.toThrow('Bandcamp Music Feed pagination is incomplete')
    await expect(read([response([])])).resolves.toEqual([])
  })
})

it('reads the selected Goodreads shelf and keeps completion dates distinct from publication', async () => {
  const reader = command('Goodreads', 'F6')
  const home = reader.origin!
  const shelf = home + 'review/list/123?shelf=read&sort=date_read&order=d'
  const account = (id: number) => ({ ReactStores: { CurrentUserStore: { getState: () => ({ currentUser: { profileUrl: `/user/show/${id}-reader` } }) } } })
  const markup = '<table><tbody id="booksBody"><tr class="bookalike review"><td class="field title"><a href="/book/show/12.Book">Book</a></td><td class="field date_read"><span class="date_read_value">Nov 4, 2026</span></td></tr></tbody></table>'
  const read = (id: number) => reader.read({
    page: browser(home, { [home]: { markup: '', globals: account(123) }, [shelf]: { markup, globals: account(id) } }),
    args: { shelf: 'read' }, fetch: vi.fn(),
  })
  await expect(read(123)).resolves.toEqual([{ id: '12', title: 'Book', summary: 'Date read · Nov 4, 2026', url: home + 'book/show/12.Book' }])
  await expect(read(456)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('checks both Steam Community and Store actors for a wishlist and retains game order', async () => {
  const reader = command('Steam', 'F6')
  const home = reader.origin!
  const target = 'https://store.steampowered.com/wishlist/?l=english'
  const id = '76561198283729610'
  const read = (storeId: string) => reader.read({
    page: browser(home, {
      [home]: { markup: '', globals: { g_steamID: id } },
      [target]: { markup: `<script id="valve-ssr-data" type="application/json">${JSON.stringify({
        UserConfig: { logged_in: true, steamid: storeId }, loaderData: ['{}', '{}'],
      })}</script><div class="Panel" role="button"><a href="https://store.steampowered.com/app/620/Portal_2/?tracking=x">Portal 2</a></div>` },
    }),
    args: { collection: 'wishlist' }, fetch: vi.fn(),
  })
  await expect(read(id)).resolves.toEqual([{ id: '620', title: 'Portal 2', url: 'https://store.steampowered.com/app/620' }])
  await expect(read('76561198283729611')).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads only the verified Steam Store account’s followed creators', async () => {
  const reader = command('Steam', 'F2')
  const home = reader.origin!
  const store = 'https://store.steampowered.com/curators/'
  const creator = 'https://store.steampowered.com/curator/33273264-Capcom/'
  const steamId = '76561198283729610'
  const account = Number(BigInt(steamId) & 0xffffffffn)
  const read = (storeAccount: number) => {
    const page = browser(home, {
      [home]: { markup: '', globals: { g_steamID: steamId } },
      [store]: { markup: '<div id="application_config" data-config=\'{"COUNTRY":"US"}\'></div>', globals: { g_AccountID: storeAccount } },
    })
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(
      `<h2 class="curator_name"><a href="${creator}">Capcom</a></h2>`,
    ))
    const sessionFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      rgCreatorsFollowed: [33273264, 33273264], rgCreatorsIgnored: [11],
    }))
    return { result: reader.read({ page, args: { collection: 'creators' }, fetch, sessionFetch }), fetch, sessionFetch }
  }
  const matched = read(account)
  await expect(matched.result).resolves.toEqual([{ id: 'creator:33273264', title: 'Capcom', url: creator }])
  expect(matched.sessionFetch).toHaveBeenCalledExactlyOnceWith(
    `https://store.steampowered.com/dynamicstore/userdata/?id=${account}&cc=US`,
    { headers: { accept: 'application/json', 'cache-control': 'no-cache' } },
  )
  expect(matched.fetch).toHaveBeenCalledTimes(1)
  const different = read(account + 1)
  await expect(different.result).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(different.sessionFetch).not.toHaveBeenCalled()
})

it('reads successive ArtStation portfolio pages and requires the selected creator on each', async () => {
  const item = { id: 10, title: 'Work', url: 'https://www.artstation.com/artwork/abc123', user: { username: 'creator' } }
  const second = { ...item, id: 11, url: 'https://www.artstation.com/artwork/abc124' }
  const reader = command('ArtStation', 'F5')
  const portfolio = (items: unknown[], total_count = items.length) => Response.json({ data: items, total_count })
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(portfolio([item], 2))
    .mockResolvedValueOnce(portfolio([second], 2))
    .mockResolvedValueOnce(portfolio([item], 2))
    .mockResolvedValueOnce(portfolio([{ ...second, user: { username: 'other' } }], 2))
    .mockResolvedValueOnce(portfolio([{ ...item, user: null }]))
    .mockResolvedValueOnce(portfolio([item], 2))
    .mockResolvedValueOnce(portfolio([item], 2))
  const home = 'https://www.artstation.com/'
  const page = browser(home, { [home]: { markup: '<header><a aria-label="My profile" href="/owner">Profile</a></header>' } })
  const context = { page, args: { username: 'creator' }, fetch: vi.fn<typeof globalThis.fetch>(), sessionFetch: fetch }
  await expect(reader.read(context)).resolves.toEqual([
    { id: '10', title: 'Work', summary: 'creator', url: item.url },
    { id: '11', title: 'Work', summary: 'creator', url: second.url },
  ])
  await expect(reader.read(context)).rejects.toThrow('unverified creator’s portfolio')
  await expect(reader.read(context)).rejects.toThrow('unverified creator’s portfolio')
  await expect(reader.read(context)).rejects.toThrow('repeated a creator portfolio page')
  expect(fetch).toHaveBeenNthCalledWith(1, 'https://www.artstation.com/users/creator/projects.json?album_id=all&page=1', undefined)
  expect(fetch).toHaveBeenNthCalledWith(2, 'https://www.artstation.com/users/creator/projects.json?album_id=all&page=2', undefined)
  await expect(command('ArtStation', 'F2').read({ page: null, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('limits Planet Minecraft author updates to bylined content and rejects a challenge page', async () => {
  const reader = command('Minecraft Planet Minecraft', 'F5')
  const home = 'https://www.planetminecraft.com/'
  const target = home + 'member/creator/submissions/'
  const fixture = browser(home, {
    [target]: { markup: '<main><h1>Content</h1><article><a href="/project/own/">Own work</a><a href="/member/creator/">Creator</a></article><article><a href="/project/other/">Other work</a><a href="/member/other/">Other</a></article><a href="?p=2">2</a></main>' },
    [target + '?p=2']: { markup: '<main><h1>Content | Page 2</h1><article><a href="/project/older/">Older work</a><a href="/member/creator/">Creator</a></article></main>' },
  })
  await expect(reader.read({ page: fixture, args: { member: 'Creator' }, fetch: vi.fn() })).resolves.toEqual([
    { id: '/project/own/', title: 'Own work', url: home + 'project/own/' },
    { id: '/project/older/', title: 'Older work', url: home + 'project/older/' },
  ])
  await expect(reader.read({ page: browser(home, { [target]: { markup: '<h1>Just a moment</h1>' } }), args: { member: 'creator' }, fetch: vi.fn() }))
    .rejects.toThrow('Planet Minecraft author page unavailable')
})

it('preserves the same Planet Minecraft account and submissions filter across the native continuation', async () => {
  const reader = command('Minecraft Planet Minecraft', 'F2')
  const home = 'https://www.planetminecraft.com/'
  const path = 'member/owner/feed/'
  const target = home + path + '?feed_filter=submissions'
  const header = (member: string) => `<header><a href="/member/${member}/">My Profile</a></header>`
  const feed = (member: string, item: string, continuation = '') => `${header(member)}
    <main><h1>Personalized Site Feed</h1><article><a href="/project/${item}/">${item}</a></article>${continuation}</main>`
  const read = (next = path + '?et=1793875449', finalActor = 'owner', finalItem = 'older', continuation = '') => reader.read({
    page: browser(home, {
      [home]: { markup: header('owner') },
      [target]: { markup: feed('owner', 'recent', `<a href="/${next}">View more</a>`) },
      [target + '&et=1793875449']: { markup: feed(finalActor, finalItem, continuation) },
      [target + '&et=1793875000']: { markup: feed('owner', 'another-work') },
    }),
    args: {}, fetch: vi.fn(),
  })
  await expect(read()).resolves.toEqual(['recent', 'older'].map(item => ({
    id: `/project/${item}/`, title: item, url: home + `project/${item}/`,
  })))
  await expect(read('member/other/feed/?et=1793875449')).rejects.toThrow('Invalid Planet Minecraft submission page cursor')
  await expect(read(path + '?et=1793875449&feed_filter=threads')).rejects.toThrow('Invalid Planet Minecraft following cursor')
  await expect(read(undefined, 'other')).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read(undefined, 'owner', 'recent')).rejects.toThrow('repeated a submission page')
  await expect(read(undefined, 'owner', 'older', `<a href="/${path}?et=1793875000">View more</a>`))
    .rejects.toThrow('Planet Minecraft submission pagination is incomplete')
})

it('binds a Behance gallery to the requested field and drops external project links', async () => {
  const reader = command('Behance', 'F3')
  const home = 'https://www.behance.net'
  const target = home + '/galleries/Graphic-Design'
  const fixture = browser(home, {
    [target]: { markup: '<main><h1>Graphic Design</h1><a aria-label="Link to project - Work" href="/gallery/123456/Work">Work</a><a aria-label="Link to project - Other" href="https://other.example/gallery/45/Offsite">Other</a></main>' },
  })
  await expect(reader.read({ page: fixture, args: { field: 'Graphic-Design' }, fetch: vi.fn() })).resolves.toEqual([
    { id: '123456', title: 'Work', url: home + '/gallery/123456/Work' },
  ])
  await expect(reader.read({ page: fixture, args: { field: '../x' }, fetch: vi.fn() })).rejects.toThrow('Invalid Behance creative field')
})

it('reads only the current Epic account’s native Wishlist and rejects a different store actor', async () => {
  const reader = command('Epic Games Store', 'F6')
  const accountPage = reader.origin!
  const wishlistPage = 'https://store.epicgames.com/en-US/wishlist'
  const id = '12121212121212121212121212121212'
  const other = '21212121212121212121212121212121'
  const response = (actor: string) => ({
    method: 'POST', url: 'https://store.epicgames.com/graphql',
    requestBodyPreview: JSON.stringify([{ operationName: 'myAccount' }, { operationName: 'getWishlistQuery' }]),
    requestBodyTruncated: false, captureComplete: true, responseStatus: 200, responseContentType: 'application/json',
    responseBodyTruncated: false, responsePreview: JSON.stringify([
      { data: { Account: { myAccount: { id: actor } } } },
      { data: { Wishlist: { wishlistItems: { elements: [{
        namespace: 'fixture-games', offerId: 'offer-1', created: '2026-11-05T00:00:00Z',
        offer: { id: 'offer-1', namespace: 'fixture-games', title: 'Game One', catalogNs: {
          mappings: [{ pageType: 'productHome', pageSlug: 'game-one' }],
        } },
      }] } } } },
    ]),
  })
  const read = (actor: string, nativeResponse = response(actor)) => {
    const live = browser(accountPage, {
      [accountPage]: { markup: `<pre>${JSON.stringify({ id })}</pre>` },
      [wishlistPage]: { markup: '<h1>Wishlist</h1>' },
    })
    const capture = vi.fn().mockResolvedValueOnce([nativeResponse]).mockResolvedValue([])
    const page = feedPageFixture({ goto: live.goto.bind(live), evaluate: live.evaluate.bind(live), sleep: live.sleep.bind(live),
      startNetworkCapture: vi.fn().mockResolvedValue(true), readNetworkCapture: capture })
    return reader.read({ page, args: {}, fetch: vi.fn() })
  }
  await expect(read(id)).resolves.toEqual([{
    id: 'fixture-games:offer-1', title: 'Game One', url: 'https://store.epicgames.com/en-US/p/game-one',
    publishedAt: '2026-11-05T00:00:00.000Z',
  }])
  await expect(read(other)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read(id, { ...response(id), url: 'https://other.example/graphql' })).rejects.toThrow('account-bound Wishlist')
})

it('uses each native Behance rank and rejects a different active sort', async () => {
  const reader = command('Behance', 'F4')
  const home = 'https://www.behance.net'
  const page = (label: string) => browser(home, {
    [home + '/search/projects?sort=views']: { markup: `<main><button aria-label="Sort - ${label}"></button><a aria-label="Link to project - Work" href="/gallery/123456/Work">Work</a></main>` },
  })
  await expect(reader.read({ page: page('Most Viewed'), args: { sort: 'Most Viewed' }, fetch: vi.fn() })).resolves.toEqual([
    { id: '123456', title: 'Work', url: home + '/gallery/123456/Work' },
  ])
  await expect(reader.read({ page: page('Recommended'), args: { sort: 'Most Viewed' }, fetch: vi.fn() })).rejects.toThrow('requested project view')
})

it('accepts the provider-confirmed Epic and Steam cookie actors and rejects signed-out responses', async () => {
  const epic = command('Epic Games Store', 'F6').authCookies?.verifyActor
  const steam = command('Steam', 'F6').authCookies?.verifyActor
  if (!epic || !steam) throw new Error('Missing store actor verification')
  const epicId = '12121212121212121212121212121212'
  const steamId = '76561198283729610'
  const fetchEpic = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ id: epicId }))
    .mockResolvedValueOnce(new Response('{}', { status: 401 }))
  const fetchSteam = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(`<script>g_steamID = "${steamId}";</script>`))
    .mockResolvedValueOnce(new Response('<script>g_steamID = false;</script>'))
  await expect(epic(fetchEpic, 'https://www.epicgames.com')).resolves.toBe(epicId)
  await expect(epic(fetchEpic, 'https://www.epicgames.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(steam(fetchSteam, 'https://steamcommunity.com')).resolves.toBe(steamId)
  await expect(steam(fetchSteam, 'https://steamcommunity.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('uses the live Behance Following route with the same server-rendered actor', async () => {
  const reader = command('Behance', 'F2')
  const home = reader.origin!
  const following = 'https://www.behance.net/for_you/following'
  const account = (id: number) => `<script id="beconfig-store_state" type="application/json">${JSON.stringify({
    user: { loggedInUser: { id }, isPartialUser: false },
  })}</script>`
  const read = (id: number) => reader.read({
    page: browser(home, {
      [home]: { markup: account(42) },
      [following]: { markup: account(id) + '<title>Following :: Behance</title><main><a aria-label="Link to project - Work" href="/gallery/123456/Work">Work</a></main>' },
    }),
    args: {}, fetch: vi.fn(),
  })
  await expect(read(42)).resolves.toEqual([{ id: '123456', title: 'Work', url: 'https://www.behance.net/gallery/123456/Work' }])
  await expect(read(43)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('uses Goodreads’ linked Following view and never opens an account mutation route', async () => {
  const reader = command('Goodreads', 'F2')
  const home = reader.origin!
  const following = home + 'user/123-reader/following'
  const actor = { ReactStores: { CurrentUserStore: { getState: () => ({ currentUser: { profileUrl: '/user/show/123-reader' } }) } } }
  const run = (target: string) => reader.read({
    page: browser(home, {
      [home]: { markup: '', globals: actor },
      [home + 'friend']: { markup: `<a href="${target}">People you're following</a>`, globals: actor },
      [following]: { markup: '<main class="leftContainer"><h1>People you are following</h1><a href="/author/show/45.Author">Author</a></main>', globals: actor },
    }),
    args: {}, fetch: vi.fn(),
  })
  await expect(run('/user/123-reader/following')).resolves.toEqual([
    { id: 'author:45', title: 'Author', url: home + 'author/show/45.Author' },
  ])
  await expect(run('/friend/add_as_friend/45')).rejects.toThrow('following navigation unavailable')
})
