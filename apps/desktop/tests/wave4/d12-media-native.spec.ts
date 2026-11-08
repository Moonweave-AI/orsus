import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError, type FeedCommand } from '../../src/feed-descriptor.ts'
import { dribbbleEditorialFeed, letterboxdEditorialFeed } from '../../src/feed-sources/wave4/culture-editorial-native.ts'
import { deviantArtNativeFeed } from '../../src/feed-sources/wave4/d12-deviantart-native.ts'
import { malNativeFeed } from '../../src/feed-sources/wave4/d12-mal-native.ts'
import { nexusNativeFeed } from '../../src/feed-sources/wave4/d12-nexus-native.ts'
import { soundCloudNativeFeed } from '../../src/feed-sources/wave4/d12-soundcloud-native.ts'
import { spotifyNativeFeed } from '../../src/feed-sources/wave4/d12-spotify-native.ts'


const noFetch: typeof fetch = () => { throw new Error('Unexpected direct fetch') }

function local(command: FeedCommand | undefined) {
  if (command?.driver !== 'local') throw new Error('Missing native reader')
  return command
}

function browser(url: string, html: string, globals: object = {}, firstEvaluationError?: Error) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' })
  for (const [key, value] of Object.entries({ document: dom.window.document, DOMParser: dom.window.DOMParser,
    location: dom.window.location, window: Object.assign(dom.window, globals) })) vi.stubGlobal(key, value)
  function evaluate<T>(code: string): Promise<T>
  function evaluate<Args extends unknown[], T>(callback: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(callback: string | ((...args: Args) => T | Promise<T>),
    ...args: Args): Promise<Awaited<T>> {
    if (firstEvaluationError) {
      const error = firstEvaluationError
      firstEvaluationError = undefined
      throw error
    }
    if (typeof callback !== 'function') throw new Error('Expected a page callback')
    return await callback(...args)
  }
  const page = { evaluate, goto: vi.fn<IPage['goto']>() } satisfies Pick<IPage, 'evaluate' | 'goto'>
  return { ...new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(page, key) }), ...page }
}

afterEach(() => vi.unstubAllGlobals())

it('reads MyAnimeList own native suggestions using the account placement', async () => {
  const command = local(malNativeFeed.commands.F1)
  const authPage = browser('https://myanimelist.net/', '', { MAL: { USER_NAME: 'FixtureUser' } })
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    expect(url).toBe('/profile/FixtureUser/cardinfo')
    return Response.json({ result: true, id: 192, name: 'FixtureUser' })
  }))
  await expect(command.authPage?.verifyActor(authPage)).resolves.toBe('192')
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([
      { title: 'First anime', path: '/anime/42/First_Anime?ref=dashboard' },
      { title: 'Duplicate', path: '/anime/42/First_Anime' },
    ]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(new Response(null, { status: 302 }))
    .mockResolvedValueOnce(Response.json([{ title: 'Manga', path: '/manga/42/Wrong' }]))
  const ctx = { page: authPage, args: {}, fetch: noFetch, sessionFetch }
  await expect(command.read(ctx)).resolves.toEqual([{ id: '42', title: 'First anime', url: 'https://myanimelist.net/anime/42/First_Anime' }])
  expect(sessionFetch.mock.calls[0]?.[0]).toBe('https://myanimelist.net/auto_recommendation/personalized_suggestions.json?placement=personalized_anime')
  await expect(command.read(ctx)).resolves.toEqual([])
  await expect(command.read(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(command.read(ctx)).rejects.toThrow('non-anime suggestion')
})

it('reads MyAnimeList search result links and the exact anime synopsis', async () => {
  const search = local(malNativeFeed.search?.command)
  const result = browser('https://myanimelist.net/anime.php?q=Fixture&cat=anime', `<div id="content">
    <div class="js-categories-seasonal list"><div class="title"><a class="hoverinfo_trigger" data-l-content-type="anime" href="/anime/42/Fixture">Fixture</a></div></div>
  </div>`)
  await expect(search.read({ page: result, args: { input: 'Fixture' }, fetch: noFetch })).resolves.toEqual([
    { id: '42', title: 'Fixture', url: 'https://myanimelist.net/anime/42/Fixture' },
  ])
  const url = 'https://myanimelist.net/anime/42/Fixture'
  const item = browser(url, '<meta property="og:title" content="Fixture"><p itemprop="description">Synopsis</p>')
  await expect(local(malNativeFeed.detail?.command).read({ page: item, args: { input: url }, fetch: noFetch })).resolves.toEqual([
    { id: '42', title: 'Fixture', url, content: 'Synopsis' },
  ])
})

const da = 'https://www.deviantart.com'
const work = da + '/artist/art/Fixture-42'
const member = '07be9e58-5af8-49b2-bf7c-8fd8b1903007'
function daPage(page: object, session: object = { isLoggedIn: false }, tag?: string, endpoint?: string) {
  const state = {
    '@@publicSession': session,
    '@@entities': { deviation: {
      '42': { deviationId: 42, title: 'Fixture work', url: work, publishedTime: '2026-11-04T01:12:00Z', isAiUseDisallowed: true },
    } },
    '@@streams': { '@@BROWSE_PAGE_STREAM': { items: [42, 42], streamParams: { itemType: 'deviation', requestParams: { tag }, requestEndpoint: endpoint } } },
    currentPageData: page,
  }
  return '<script id="_R_">window.__INITIAL_STATE__ = JSON.parse(' + JSON.stringify(JSON.stringify(state)) + ');</script>'
}
const workItem = {
  id: '42', title: 'Fixture work', url: work, publishedAt: '2026-11-04T01:12:00.000Z', summary: 'DeviantArt · NoAI',
}

it('reads the exact watched deviations and proves the same-site account identity', async () => {
  const command = local(deviantArtNativeFeed.commands.F2)
  const page = browser(da + '/watch/deviations', daPage({ pageType: 'watch', feedType: 'deviations' }, { isLoggedIn: true, useridUuid: member }))
  await expect(command.authPage?.verifyActor(page)).resolves.toBe(member)
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([workItem])
  const guest = browser(da + '/users/login', '<title>Log In</title>')
  await expect(command.authPage?.verifyActor(guest)).resolves.toBeNull()
  await expect(command.read({ page: guest, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('uses distinct DeviantArt selectors for tag, search, and exact work detail', async () => {
  const tag = local(deviantArtNativeFeed.commands.F3)
  const page = browser(da + '/tag/ambient', daPage({ pageType: 'tag', thisTag: { tag: 'ambient' } }, undefined, 'ambient'))
  await expect(tag.read({ page, args: { input: 'ambient' }, fetch: noFetch })).resolves.toEqual([workItem])
  await expect(tag.read({ page, args: { input: 'different' }, fetch: noFetch })).rejects.toThrow('different tag')
  const search = browser(da + '/search?q=Fixture', daPage({ pageType: 'search', searchQuery: 'Fixture' }))
  await expect(local(deviantArtNativeFeed.search?.command).read({ page: search, args: { input: 'Fixture' }, fetch: noFetch }))
    .resolves.toEqual([workItem])
  const detail = browser(work, daPage({}))
  await expect(local(deviantArtNativeFeed.detail?.command).read({ page: detail, args: { input: work }, fetch: noFetch }))
    .resolves.toEqual([workItem])
})

it('reads the signed-in DeviantArt Recommended For You stream and rejects guest or unrelated grids', async () => {
  const command = local(deviantArtNativeFeed.commands.F1)
  const loggedIn = { isLoggedIn: true, useridUuid: member }
  const page = browser(da + '/', daPage({ pageType: 'home', strips: [{ codename: 'merch_deviations' }] }, loggedIn, undefined, 'rfy/deviations'))
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([workItem])
  const wrong = browser(da + '/', daPage({ pageType: 'home' }, loggedIn, undefined, 'tag/deviations'))
  await expect(command.read({ page: wrong, args: {}, fetch: noFetch })).rejects.toThrow('Recommended For You stream')
  const guest = browser(da + '/', daPage({ pageType: 'home' }, undefined, undefined, 'rfy/deviations'))
  await expect(command.read({ page: guest, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

const sc = 'https://soundcloud.com'
const track = sc + '/fixture-user/fixture-track'
const trackHtml = `<li class="soundList__item"><a class="soundTitle__title" href="${track}">Fixture track</a>
  <time datetime="2026-11-04T01:12:00Z"></time></li>`

it('reads SoundCloud Following from the current user document', async () => {
  const command = local(soundCloudNativeFeed.commands.F2)
  const content = '<script>window.__sc_hydration = ' + JSON.stringify([
    { hydratable: 'meUser', data: { urn: 'soundcloud:users:42' } },
    { hydratable: 'apiClient', data: { privateFixture: 'ignored' } },
  ]) + '</script><main class="stream__list"><ul class="lazyLoadingList__list">' + trackHtml + '</ul></main>'
  const page = browser(sc + '/feed', content)
  await expect(command.authPage?.verifyActor(page)).resolves.toBe('soundcloud:users:42')
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
    { id: track, title: 'Fixture track', url: track, publishedAt: '2026-11-04T01:12:00.000Z' },
  ])
  const guest = browser(sc + '/discover', '<script>window.__sc_hydration = [{"hydratable":"anonymousId","data":"guest"}]</script>')
  await expect(command.authPage?.verifyActor(guest)).resolves.toBeNull()
  await expect(command.read({ page: guest, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads SoundCloud tag tracks from its exact heading and the semantic track list', async () => {
  const command = local(soundCloudNativeFeed.commands.F3)
  const page = browser(sc + '/tags/ambient', `<body><noscript><section>
    <h1>New tracks tagged #ambient</h1><section class="sounds">
      <article><a itemprop="url" href="${track}">Fixture track</a><time>2026-11-04T01:12:00Z</time></article>
    </section>
  </section></noscript></body>`)
  await expect(command.read({ page, args: { input: 'ambient' }, fetch: noFetch })).resolves.toEqual([
    { id: track, title: 'Fixture track', url: track, publishedAt: '2026-11-04T01:12:00.000Z' },
  ])
  await expect(command.read({ page, args: { input: 'lofi' }, fetch: noFetch })).rejects.toThrow('different selection')
})

it('reads SoundCloud seed-related tracks from the exact Recommended page without treating them as account recommendations', async () => {
  const command = local(soundCloudNativeFeed.commands.F1)
  const seed = sc + '/fixture-user/seed'
  const page = browser(seed + '/recommended', `<body><noscript><article>
    <header><h1><a itemprop="url" href="/fixture-user/seed">Seed track</a></h1></header>
    <section><h2>Recommended tracks</h2>
      <article><a itemprop="url" href="${track}">Related track</a></article>
    </section>
  </article></noscript></body>`)
  expect(command.input?.kind).toBe('url')
  await expect(command.read({ page, args: { input: seed }, fetch: noFetch })).resolves.toEqual([
    { id: track, title: 'Related track', url: track },
  ])
  await expect(command.read({ page, args: { input: sc + '/fixture-user/other' }, fetch: noFetch })).rejects.toThrow('different selection')
})

it('reads Nexus Mods Tracking Centre only and binds the site GraphQL actor', async () => {
  const nx = 'https://www.nexusmods.com'
  const command = local(nexusNativeFeed.commands.F2)
  const page = browser(nx + '/mods/trackingcentre', `
    <section><h2>Mods you're tracking</h2><table><tr>
      <td><a href="/stardewvalley/mods/42?tab=files">Track A</a></td>
      <td><a href="/skyrimspecialedition/mods/42">Track B</a></td>
    </tr></table></section>
    <section><h2>Recommended mods</h2><a href="/stardewvalley/mods/99">Other</a></section>`)
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    expect(url).toBe('https://api-router.nexusmods.com/graphql')
    expect(init?.credentials).toBe('include')
    return Response.json({ data: { preferences: { id: btoa('gid://api/MembersPreference/42') } } })
  }))
  await expect(command.authPage?.verifyActor(page)).resolves.toBe('42')
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
    { id: 'stardewvalley:42', title: 'Track A', url: nx + '/stardewvalley/mods/42' },
    { id: 'skyrimspecialedition:42', title: 'Track B', url: nx + '/skyrimspecialedition/mods/42' },
  ])
  const denied = browser(nx + '/mods/trackingcentre', '<title>Just a moment...</title>')
  await expect(command.read({ page: denied, args: {}, fetch: noFetch })).rejects.toThrow('tracked mods are unavailable')
})

it('Nexus Mods detail binds the exact game and mod without a developer key', async () => {
  const detail = local(nexusNativeFeed.detail?.command)
  const url = 'https://www.nexusmods.com/stardewvalley/mods/42'
  const response = {
    modId: 42, name: 'Fixture mod', status: 'published', adultContent: false,
    description: 'Original mod details', game: { domainName: 'stardewvalley' },
  }
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: { legacyModsByDomain: { nodes: [response] } } }))
    .mockResolvedValueOnce(Response.json({ data: { legacyModsByDomain: { nodes: [{ ...response, game: { domainName: 'fallout4' } }] } } }))
  const ctx = { page: null, args: { input: url }, fetch }
  await expect(detail.read(ctx)).resolves.toEqual([{ id: 'stardewvalley:42', title: 'Fixture mod', url, content: 'Original mod details' }])
  expect(fetch.mock.calls[0]?.[0]).toBe('https://api.nexusmods.com/v2/graphql')
  const body = fetch.mock.calls[0]?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected JSON request body')
  const payload: unknown = JSON.parse(body)
  expect(payload).toHaveProperty('variables', { ids: [{ gameDomain: 'stardewvalley', modId: 42 }] })
  await expect(detail.read(ctx)).rejects.toThrow('mod metadata is unavailable')
})

it('reads the selected Nexus Mods collection discussion and excludes hidden comments', async () => {
  const command = local(nexusNativeFeed.commands.F3)
  const collectionUrl = 'https://www.nexusmods.com/games/skyrimspecialedition/collections/runfg3'
  const first = { id: '232774', body: 'Earlier comment', createdAt: '2026-05-20T21:27:57Z',
    creator: { name: 'First author' }, isDiscarded: false, hiddenAt: null }
  const latest = { ...first, id: '260362', body: 'Latest comment', createdAt: '2026-09-09T20:47:48Z' }
  const collection = {
    slug: 'runfg3', name: 'Vominheim', adultContent: false, collectionStatus: 'listed', game: { domainName: 'skyrimspecialedition' },
    currentRevision: { revisionNumber: 13 },
    commentThread: { id: '435015', comments: { nodes: [
      first, latest, { ...first, hiddenAt: '2026-11-06T11:00:00Z' }, { ...latest, isDiscarded: true },
    ] } },
  }
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ data: { collection } }))
    .mockResolvedValueOnce(Response.json({ data: { collection: { ...collection, slug: '5c1g1b' } } }))
    .mockResolvedValueOnce(Response.json({ data: { collection: { ...collection, adultContent: true } } }))
  const ctx = { page: null, args: { input: collectionUrl + '/revisions/10/comments' }, fetch }
  await expect(command.read(ctx)).resolves.toEqual([
    {
      id: 'collection-comment:435015:260362', title: 'Vominheim · First author', summary: 'Latest comment',
      url: collectionUrl + '/revisions/13/comments',
      content: 'Latest comment', publishedAt: '2026-09-09T20:47:48.000Z',
    },
    {
      id: 'collection-comment:435015:232774', title: 'Vominheim · First author', summary: 'Earlier comment',
      url: collectionUrl + '/revisions/13/comments',
      content: 'Earlier comment', publishedAt: '2026-05-20T21:27:57.000Z',
    },
  ])
  expect(fetch.mock.calls[0]?.[0]).toBe('https://api.nexusmods.com/v2/graphql')
  const body = fetch.mock.calls[0]?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected JSON request body')
  const payload: unknown = JSON.parse(body)
  expect(payload).toHaveProperty('variables', { domain: 'skyrimspecialedition', slug: 'runfg3' })
  await expect(command.read(ctx)).rejects.toThrow('public collection is unavailable')
  await expect(command.read(ctx)).rejects.toThrow('public collection is unavailable')
  await expect(command.read({ ...ctx, args: { input: 'https://www.nexusmods.com/skyrimspecialedition/mods/12604' } }))
    .rejects.toThrow('Invalid Nexus Mods collection URL')
  expect(fetch).toHaveBeenCalledTimes(3)
})

const spotify = 'https://open.spotify.com'
const mixes = spotify + '/genre/0JQ5DAt0tbjZptfcdMSKl3'
const mix = '37i9dQZEVXcINKAKjHJkzt'
const spotifyTrack = '4cOdK2wGLETKBW3PvgPWqT'
const spotifySession = '<button data-testid="user-widget-link" aria-expanded="true"></button>'

it('verifies the signed-in Spotify profile from its own account menu', async () => {
  const actor = local(spotifyNativeFeed.commands.F1).authPage
  const page = browser(spotify, `${spotifySession}
    <a role="menuitem" href="/user/other-account">Other user</a>
    <div data-testid="user-widget-menu"><a role="menuitem" href="/user/fixture-owner?si=tracking">Profile</a></div>`)
  await expect(actor?.verifyActor(page)).resolves.toBe('user:fixture-owner')
  const account = browser(spotify, `${spotifySession}
    <div data-testid="user-widget-menu"><a role="menuitem" href="/account-profile/fixture-id/handle">Profile</a></div>`)
  await expect(actor?.verifyActor(account)).resolves.toBe('account:fixture-id')
  const guest = browser(spotify, '<button data-testid="login-button">Log in</button>')
  await expect(actor?.verifyActor(guest)).resolves.toBeNull()
})

it('reads only personalized Spotify mixes from the exact hub and rejects guest previews', async () => {
  const command = local(spotifyNativeFeed.commands.F1)
  const shelf = `<main><h1>Made For You</h1><section data-testid="component-shelf"><h2>Uniquely yours</h2>
    <a href="/playlist/${mix}?si=tracking">Discover Weekly</a>
    <a href="https://elsewhere.test/playlist/${mix}">Foreign</a>
    <a href="/track/${spotifyTrack}">Unrelated track</a></section>
    <section data-testid="component-shelf"><h2>Charts</h2><a href="/playlist/${spotifyTrack}">Global chart</a></section></main>`
  const page = browser(mixes, spotifySession + shelf)
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
    { id: 'playlist/' + mix, title: 'Discover Weekly', url: spotify + '/playlist/' + mix },
  ])
  expect(page.goto).toHaveBeenCalledWith(mixes)
  const guest = browser(mixes, '<button data-testid="login-button"></button>' + shelf)
  await expect(command.read({ page: guest, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const offPath = browser(spotify + '/search', spotifySession + shelf)
  await expect(command.read({ page: offPath, args: {}, fetch: noFetch })).rejects.toThrow('different page')
})

it('preserves an empty signed-in Spotify personalized shelf', async () => {
  const page = browser(mixes, spotifySession + '<main><h1>为你打造</h1><section data-testid="component-shelf"><h2>专属私人歌单</h2></section></main>')
  await expect(local(spotifyNativeFeed.commands.F1).read({ page, args: {}, fetch: noFetch })).resolves.toEqual([])
})

it('reads Spotify music search and the exact canonical track metadata', async () => {
  const search = browser(spotify + '/search/Fixture%20Song', `<main><section data-testid="search-tracks-result">
    <a href="/track/${spotifyTrack}">Fixture Song</a><a href="/artist/${mix}">Fixture Artist</a></section></main>`)
  await expect(local(spotifyNativeFeed.search?.command).read({ page: search, args: { input: 'Fixture Song' }, fetch: noFetch })).resolves.toEqual([
    { id: 'track/' + spotifyTrack, title: 'Fixture Song', url: spotify + '/track/' + spotifyTrack },
  ])
  const url = spotify + '/track/' + spotifyTrack
  const detail = browser(url, `<link rel="canonical" href="${url}"><meta property="og:title" content="Fixture Song">
    <meta property="og:description" content="Fixture Artist · Song · 1987"><meta property="og:audio" content="https://example.test/preview">`)
  const read = local(spotifyNativeFeed.detail?.command).read
  await expect(read({ page: detail, args: { input: url }, fetch: noFetch })).resolves.toEqual([
    { id: 'track/' + spotifyTrack, title: 'Fixture Song', url, summary: 'Fixture Artist · Song · 1987' },
  ])
  await expect(read({ page: detail, args: { input: spotify + '/track/' + mix }, fetch: noFetch })).rejects.toThrow('requested resource')
})

it('reads the selected Spotify artist’s latest release or the selected podcast’s own episodes', async () => {
  const artist = spotify + '/artist/' + mix
  const header = '<div data-testid="entity-header"><h1 data-testid="entityTitle">Fixture creator</h1></div>'
  const artistPage = browser(artist, `<main>${header}<section data-testid="component-shelf" aria-label="Discography">
    <div data-encore-id="card"><a href="/album/${mix}">Old favorite</a><time>2025</time></div>
    <div data-encore-id="card"><a href="/album/${spotifyTrack}">Latest album</a><time>Latest Release • </time></div>
    </section></main>`)
  const command = local(spotifyNativeFeed.commands.F5)
  await expect(command.read({ page: artistPage, args: { input: artist }, fetch: noFetch })).resolves.toEqual([
    { id: 'album/' + spotifyTrack, title: 'Latest album', url: spotify + '/album/' + spotifyTrack },
  ])
  const show = spotify + '/show/' + mix
  const showPage = browser(show, `<main>${header}<a href="/episode/${mix}">Unrelated episode</a>
    <div data-testid="show-all-episode-list"><article data-testid="episode-0"><a href="/episode/${spotifyTrack}">New episode</a></article></div></main>`)
  await expect(command.read({ page: showPage, args: { input: show }, fetch: noFetch })).resolves.toEqual([
    { id: 'episode/' + spotifyTrack, title: 'New episode', url: spotify + '/episode/' + spotifyTrack },
  ])
  await expect(command.read({ page: showPage, args: { input: artist }, fetch: noFetch })).rejects.toThrow('different creator')
})

it('reads Dribbble’s New & Noteworthy grid and excludes sponsored fallback cards', async () => {
  const base = 'https://dribbble.com'
  const pageUrl = base + '/shots/recent'
  const shot = '/shots/42-Fixture'
  const grid = `<ol class="shots-grid"><li data-thumbnail-id="42" data-boost-id=""><a class="shot-thumbnail-link" href="${shot}"></a><div class="shot-title">Fixture shot</div></li>
    <li data-thumbnail-id="52" data-boost-id="advertisement"></li><li data-thumbnail-id="62" data-is-boost-fallback="true"></li></ol>`
  const page = browser(pageUrl, `<link rel="canonical" href="${pageUrl}"><span data-test="filter-active-shot-view">New &amp; Noteworthy</span>${grid}`,
    {}, new Error('Execution context was destroyed'))
  const item = { id: '42', title: 'Fixture shot', url: base + shot }
  await expect(local(dribbbleEditorialFeed.commands.F1).read({ page, args: {}, fetch: noFetch })).resolves.toEqual([item])
  const search = browser(base + '/search/branding', `<link rel="canonical" href="${base}/search/branding"><h1 class="search-results-heading">branding</h1>${grid}`)
  await expect(local(dribbbleEditorialFeed.search?.command).read({ page: search, args: { input: 'branding' }, fetch: noFetch })).resolves.toEqual([item])
  const detail = browser(item.url, `<link rel="canonical" href="${item.url}"><meta property="og:title" content="Fixture shot"><h1 class="shot-header__title">Fixture shot</h1>`)
  await expect(local(dribbbleEditorialFeed.detail?.command).read({ page: detail, args: { input: item.url }, fetch: noFetch }))
    .resolves.toEqual([item])
  await expect(local(dribbbleEditorialFeed.commands.F1).read({ page: search, args: {}, fetch: noFetch })).rejects.toThrow('different page')
})

it('reads the signed-in Dribbble Following grid and rejects the signed-out login page', async () => {
  const origin = 'https://dribbble.com'
  const url = origin + '/shots/following'
  const command = local(dribbbleEditorialFeed.commands.F2)
  const active = { Dribbble: { JsConfig: { user: { isLoggedIn: true, id: 142 } } } }
  const page = browser(url, `<link rel="canonical" href="${url}"><span data-test="filter-active-shot-view">Following</span>
    <ol class="shots-grid"><li data-thumbnail-id="42"><a class="shot-thumbnail-link" href="/shots/42-Fixture"></a>
    <div class="shot-title">Fixture shot</div></li></ol>`, active)
  await expect(command.authPage?.verifyActor(page)).resolves.toBe('142')
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
    { id: '42', title: 'Fixture shot', url: origin + '/shots/42-Fixture' },
  ])
  const login = browser(origin + '/session/new', '<title>Sign in</title>', { Dribbble: { JsConfig: { user: { isLoggedIn: false } } } })
  await expect(command.authPage?.verifyActor(login)).resolves.toBeNull()
  await expect(command.read({ page: login, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads films only from Letterboxd’s verified editorial Crew Picks list', async () => {
  const base = 'https://letterboxd.com'
  const picks = base + '/crew/list/letterboxd-crew-picks-films/'
  const markup = `<meta property="og:title" content="Letterboxd Crew Picks Films"><body data-owner="crew"><ul class="poster-list -grid">
    <li class="posteritem"><div data-item-link="/film/fixture/" data-item-name="Fixture (2026)"></div></li></ul></body>`
  const command = local(letterboxdEditorialFeed.commands.F1)
  const page = browser(picks, markup)
  await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
    { id: '/film/fixture/', title: 'Fixture (2026)', url: base + '/film/fixture/' },
  ])
  const imitation = browser(picks, markup.replace('data-owner="crew"', 'data-owner="member"'))
  await expect(command.read({ page: imitation, args: {}, fetch: noFetch })).rejects.toThrow('Crew Picks selection')
})
