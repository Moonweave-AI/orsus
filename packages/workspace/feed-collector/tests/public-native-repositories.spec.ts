/** Provider query transport, retained identity, and coverage of public catalog descriptions. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'
import { nugetNativeDetail } from '../src/platform-batches/wave1/a14.ts'
import { figshareCollection, repositoryNativeDetail } from '../src/routes/repository-native.ts'
import { techCrunchNativeSearch } from '../src/routes/techcrunch.ts'

const packageId = 'Newtonsoft.Json@13.0.4'
const manifest = '<package><metadata><id>Newtonsoft.Json</id><version>13.0.4.0</version><description>Package description.</description></metadata></package>'
const figshareUrl = 'https://figshare.com/articles/dataset/example/1234'
const article = 'https://techcrunch.com/2026/11/05/example-article/'
const self = 'https://techcrunch.com/?s=climate&amp;feed=rss2'
const searchFeed = `<rss xmlns:atom="http://www.w3.org/2005/Atom" version="2.0"><channel>
  <title>Search results</title><atom:link rel="self" href="${self}" />
  <item><title>Tech article</title><link>${article}?utm_source=feed</link><description>RSS excerpt</description></item>
  <item><title>External result</title><link>https://other.example/2026/11/05/example-article/</link></item>
</channel></rss>`
const publisherText = 'The article describes a public transit project. '.repeat(20)

it('preserves a selected Figshare collection’s institutional links and binds descriptions to the retained URL', () => {
  const institution = 'https://rs.figshare.com/articles/dataset/study/124'
  const value = { id: 124, title: 'Study', url_public_html: institution, published_date: '2026-11-05T00:00:00Z' }
  expect(figshareCollection.resolve('19', 'F2')?.href)
    .toBe('https://api.figshare.com/v2/collections/19/articles?page=1&page_size=20&order=published_date&order_direction=desc')
  const parsed = figshareCollection.parse?.(JSON.stringify([value]))
  expect(parsed).toEqual([{ id: '124', title: 'Study', url: institution, publishedAt: value.published_date }])
  expect(() => figshareCollection.parse?.(JSON.stringify([{ ...value, url_public_html: 'https://example.org/articles/study/124' }])))
    .toThrow('Invalid Figshare collection record')
  const detail = repositoryNativeDetail.find(route => route.sourceName === 'Figshare')!
  const body = JSON.stringify({ ...value, status: 'public', is_public: true, description: '<p>Study description</p>' })
  expect(detail.parse(body, parsed![0]!)).toEqual({ text: 'Study description', format: 'text' })
  expect(detail.parse(body, { ...parsed![0]!, url: 'https://rs.figshare.com/articles/dataset/unrelated/124' })).toBeUndefined()
})

it('queries the provider and reads the matching package, repository record, or public article as a summary', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const searchOrDetail = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    if (url.origin === 'https://azuresearch-usnc.nuget.org') {
      expect(url.searchParams.get('q')).toBe('climate')
      return Response.json({ data: [{ id: 'Newtonsoft.Json', version: '13.0.4', title: 'Json.NET' }] })
    }
    if (url.origin === 'https://api.nuget.org') {
      expect(url.pathname).toBe('/v3-flatcontainer/newtonsoft.json/13.0.4/newtonsoft.json.nuspec')
      return new Response(manifest)
    }
    if (url.origin === 'https://api.figshare.com' && url.pathname.endsWith('/search')) {
      expect(init?.method).toBe('POST')
      if (typeof init?.body !== 'string') throw new Error('Expected a Figshare JSON request body')
      const body: unknown = JSON.parse(init.body)
      expect(body).toEqual({ search_for: 'climate', limit: 20 })
      return Response.json([{ id: 1234, title: 'Dataset', url_public_html: figshareUrl },
        { id: 1235, title: 'Institution dataset', url_public_html: 'https://institution.figshare.com/articles/dataset/external/1235' }])
    }
    if (url.origin === 'https://api.figshare.com') {
      expect(url.pathname).toBe('/v2/articles/1234')
      return Response.json({ id: 1234, title: 'Dataset', url_public_html: figshareUrl, is_public: true,
        status: 'public', description: '<p>Dataset description.</p><script>secretScript</script>' })
    }
    if (url.origin === 'https://zenodo.org' && url.pathname === '/api/records') {
      expect(url.searchParams.get('q')).toBe('climate')
      return Response.json({ hits: { hits: [{ id: 4321, metadata: { title: 'Report' } }] } })
    }
    if (url.origin === 'https://zenodo.org') {
      expect(url.pathname).toBe('/api/records/4321')
      return Response.json({ id: 4321, status: 'published', links: { self: url.href },
        metadata: { description: '<p>Report description.</p><span hidden>Hidden text</span>' } })
    }
    expect(url.href).toBe('https://techcrunch.com/?s=climate&feed=rss2')
    return new Response(searchFeed)
  })
  vi.stubGlobal('fetch', searchOrDetail)
  const articleFetch = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
    expect(url).toBe(article)
    return { url, statusCode: 200, truncated: false, body: { kind: 'html',
      content: `<link rel="canonical" href="${article}"><title>Tech article</title><article><h1>Tech article</h1><p>${publisherText}</p></article>` } }
  })
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    for (const [name, flow, id, text, origin] of [
      ['NuGet', 'F4', packageId, 'Package description.', 'native'],
      ['Figshare', 'F5', '1234', 'Dataset description.', 'native'],
      ['Zenodo', 'F5', '4321', 'Report description.', 'native'],
      ['TechCrunch', 'F5', article + '?utm_source=feed', publisherText.trim(), 'public-article'],
    ] as const) {
      const source = feeds.catalog().find(row => row.name === name)!
      expect(source.nativeSearchFlows).toContain(flow)
      const result = await feeds.search({ mode: 'native', source: source.id, flow, query: 'climate' })
      expect(result).toMatchObject({ status: 'ok', items: [{ item: { id } }] })
      if (result.status !== 'ok' || !result.items[0]) throw new Error('Expected a retained native result')
      const expectedText: unknown = expect.stringContaining(text)
      await expect(feeds.readItem(result.items[0].ref)).resolves.toMatchObject({
        status: 'ok', content: { kind: 'summary', origin, text: expectedText },
      })
    }
    expect(searchOrDetail).toHaveBeenCalledTimes(7)
    expect(articleFetch).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
    articleFetch.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('rejects a different provider record, nonpublic description, or unrelated search feed', () => {
  expect(nugetNativeDetail.resolve({ id: "https://www.nuget.org/api/v2/Packages(Id='Newtonsoft.Json',Version='13.0.4')", title: 'Json.NET' }, 'F5')?.pathname)
    .toBe('/v3-flatcontainer/newtonsoft.json/13.0.4/newtonsoft.json.nuspec')
  expect(nugetNativeDetail.parse(manifest, { id: 'Newtonsoft.Json@14.0.0', title: 'Json.NET' })).toBeUndefined()
  const figshare = repositoryNativeDetail.find(route => route.sourceName === 'Figshare')!
  expect(figshare.parse(JSON.stringify({ id: 1234, title: 'Dataset', url_public_html: figshareUrl,
    is_public: false, description: 'Private record' }), { id: '1234', title: 'Dataset' })).toBeUndefined()
  const zenodo = repositoryNativeDetail.find(route => route.sourceName === 'Zenodo')!
  expect(zenodo.parse(JSON.stringify({ id: 4322, status: 'published',
    links: { self: 'https://zenodo.org/api/records/4322' }, metadata: { description: 'Another record' } }),
  { id: '4321', title: 'Report' })).toBeUndefined()
  expect(() => techCrunchNativeSearch.parse(searchFeed, 'unrelated')).toThrow('different search feed')
})

it('queries Apple storefronts and reads only the matching Apple show or episode', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const apple = 'https://podcasts.apple.com'
  const embed = 'https://embed.podcasts.apple.com'
  let showId = '123'
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    if (url.origin === 'https://itunes.apple.com') {
      const region = url.searchParams.get('country')?.toLowerCase()
      expect(url.pathname).toBe('/search')
      expect(url.searchParams.get('term')).toBe('astronomy')
      if (url.searchParams.get('entity') === 'podcastEpisode') return Response.json({ results: [
        { kind: 'podcast-episode', trackId: 456, trackName: 'Episode', description: '<p>Episode description.</p>', trackViewUrl: `${apple}/${region}/podcast/astronomy/id123?i=456` },
      ] })
      return Response.json({ results: [
        { kind: 'podcast', trackId: 123, trackName: 'Astronomy', trackViewUrl: `${apple}/${region}/podcast/astronomy/id123?utm_source=index` },
        { kind: 'podcast', trackId: 124, trackName: 'Unrelated', trackViewUrl: `${apple}/${region}/podcast/unrelated/id125` },
      ] })
    }
    if (url.origin === embed) {
      const region = url.pathname.slice(1, 3)
      expect(url.pathname).toBe(`/${region}/podcast/123`)
      const data = [{ intent: { $kind: 'PodcastsShowIntent', storefront: region, showId },
        data: { canonicalURL: url.href, url: `${apple}/${region}/podcast/astronomy/id123`,
          sections: [{ $kind: 'podcastShowDetailsSection', description: '<p>Show description.</p><script>secret</script>' }] } }]
      return new Response(`<script id="serialized-server-data" type="application/json">${JSON.stringify({ data }).replaceAll('<', '\\u003c')}</script>`)
    }
    if (url.origin === apple) return new Response('', { status: 404 })
    throw new Error('Unexpected public catalog request')
  })
  vi.stubGlobal('fetch', fetcher)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    for (const [name, flow, text, kind] of [
      ['Apple Podcasts', 'F4', 'Show description.', 'summary'],
      ['Apple Podcasts中文内容', 'F4', 'Show description.', 'summary'],
      ['Apple Podcasts', 'F5', 'Episode description.', 'summary'],
    ] as const) {
      const source = feeds.catalog().find(row => row.name === name)!
      const result = await feeds.search({ mode: 'native', source: source.id, flow, query: 'astronomy' })
      if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing retained provider result')
      expect(result.items).toHaveLength(1)
      const { ref } = result.items[0]
      await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind, text } })
      if (name === 'Apple Podcasts' && flow === 'F4') {
        showId = '999'
        await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
        showId = '123'
      }
    }
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
