import { Context } from '@moonweaveai/cordis'
import { HttpFetchProvider } from '@moonweaveai/orsus-web-fetch-http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'
import { routes } from '../src/routes.ts'
import { feedCatalog } from '../src/catalog.ts'
import { inputSources } from '../src/input-routes.ts'

const createController = (timeoutMs = 1000) => new FeedController(new Context(), {
  timeoutMs,
  maxBytes: 1024,
  maxItems: 1,
  refreshIntervalMs: 1000,
  maxInputReads: 4,
  maxInputRedirects: 3,
  mastodonAuthorizationTimeoutMs: 300000,
  authorizationBroker: 'https://auth.moonweaveai.org',
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('bundled feed collection', () => {
  it('advertises every built-in route on its corresponding catalog flow', () => {
    const sources = createController().catalog()
    expect(sources).toHaveLength(485)
    expect(new Set(sources.map(source => source.id)).size).toBe(sources.length)
    expect(new Set(routes.map(route => `${route.sourceName}/${route.flow}`)).size).toBe(routes.length)
    for (const route of routes) {
      const source = sources.find(source => source.name === route.sourceName)
      expect(source?.available, route.sourceName).toContain(route.flow)
      expect(feedCatalog.find(entry => entry.name === route.sourceName)?.flows, route.sourceName).toContain(route.flow)
      expect(new URL(route.url).protocol).toBe('https:')
    }
  })

  it('advertises resource selectors only for their registered flows and keeps fixed defaults', () => {
    const sources = createController().catalog()
    for (const [name, adapter] of inputSources) {
      const source = sources.find(source => source.name === name)
      expect(source?.input, name).toBe(adapter.input)
      expect(new Set(source?.inputFlows), name).toEqual(new Set(adapter.flows))
    }
    expect(sources.find(source => source.name === 'GitHub Releases')).toMatchObject({
      input: 'repository', fixedFlows: ['F5'],
    })
    expect(sources.find(source => source.name === 'Discourse站点集群')).toMatchObject({
      input: 'site', inputFlows: ['F2', 'F3'], available: ['F2', 'F3', 'F4', 'F5'],
    })
  })

  it('limits caller-entered URLs to protocol sources and parses a bounded public response', async () => {
    const fetch = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockResolvedValue({
      url: 'https://example.org/news/feed.xml',
      statusCode: 200,
      truncated: false,
      body: { kind: 'text', content: '<rss><channel><item><title>Story</title><link>post</link></item></channel></rss>' },
    })
    const controller = createController()
    const catalog = controller.catalog()
    const feed = catalog.find(row => row.name === 'RSS / Atom 任意网站')!
    const jsonFeed = catalog.find(row => row.name === 'JSON Feed任意网站')!
    const builtIn = catalog.find(row => row.name === 'BBC')!
    const endpoint = 'https://example.org/news/feed.xml'
    expect(feed).toMatchObject({ input: 'url', available: ['F2', 'F4', 'F5'] })
    expect(await controller.readInput(builtIn.id, 'F5', endpoint)).toEqual({ status: 'unavailable' })
    expect(await controller.readInput(feed.id, 'F6', endpoint)).toEqual({ status: 'unavailable' })
    expect(await controller.readInput(feed.id, 'F2', 'http://example.org/feed.xml')).toEqual({ status: 'failed' })
    expect(await controller.readInput(feed.id, 'F2', 'https://user:pass@example.org/feed.xml')).toEqual({ status: 'failed' })
    expect(await controller.readInput(feed.id, 'F2', 'https://example.org:8443/feed.xml')).toEqual({ status: 'failed' })
    expect(fetch).not.toHaveBeenCalled()
    expect(await controller.readInput(feed.id, 'F2', endpoint)).toMatchObject({
      status: 'ok', items: [{ title: 'Story', url: 'https://example.org/news/post' }],
    })
    expect(await controller.readInput(jsonFeed.id, 'F2', endpoint)).toEqual({ status: 'failed' })
  })

  it('negotiates XML and validates mislabelled feeds before retaining items', async () => {
    const controller = createController()
    const catalog = controller.catalog()
    const feed = catalog.find(row => row.name === 'RSS / Atom 任意网站')!
    const jsonFeed = catalog.find(row => row.name === 'JSON Feed任意网站')!
    const url = 'https://example.org/feed'
    const fetch = vi.spyOn(HttpFetchProvider.prototype, 'fetch')
    const reply = (content: string, truncated = false, statusCode = 200) => {
      fetch.mockResolvedValueOnce({ url, statusCode, truncated, body: { kind: 'html', content } })
    }
    const xml = '<?xml version="1.0" encoding="UTF-8"?>'
    const rss = '<rss version="2.0"><channel><item><title>Story</title><link>story</link></item></channel></rss>'
    const read = () => controller.readInput(feed.id, 'F2', url)
    reply(xml + rss)
    expect(await read()).toMatchObject({ status: 'ok', items: [{ title: 'Story' }] })
    expect(fetch).toHaveBeenCalledWith({ url }, expect.any(AbortSignal), 'application/rss+xml, application/atom+xml, application/xml, text/xml')
    reply(xml + '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>News</title><link href="story"/></entry></feed>')
    expect(await read()).toMatchObject({ status: 'ok', items: [{ title: 'News' }] })
    for (const body of [rss, '<html>' + rss + '</html>', xml + '<html/>', xml + '<rss><channel></rss>',
      xml + '<!DOCTYPE rss>' + rss, xml + '<rss><!ENTITY x "y"></rss>']) {
      reply(body)
      expect(await read()).toEqual({ status: 'failed' })
    }
    reply(xml + rss, true)
    expect(await read()).toEqual({ status: 'failed' })
    reply(xml + rss, false, 404)
    expect(await read()).toEqual({ status: 'failed' })
    reply(xml + rss)
    expect(await controller.readInput(jsonFeed.id, 'F2', url)).toEqual({ status: 'failed' })
  })

  it('refuses a non-public address before requesting a feed', async () => {
    const controller = createController()
    const feed = controller.catalog().find(row => row.name === 'RSS / Atom 任意网站')!
    expect(await controller.readInput(feed.id, 'F2', 'https://127.0.0.1/feed.xml')).toEqual({ status: 'failed' })
  })

  it('passes bounded HTML to an explicit publication reader and rejects it as a generic feed', async () => {
    const site = 'https://writer.kit.com'
    const url = `${site}/profile/posts`
    const post = { id: 22, title: 'Public broadcast', url: `${site}/posts/broadcast`, status: 'published' }
    const props = { creatorProfileId: 9, poweredByUrl: 'https://kit.com/features/forms',
      canonicalUrl: site, currentPageType: 'posts', recentPosts: [post] }
    const fetch = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockResolvedValue({
      url, statusCode: 200, truncated: false, body: { kind: 'html',
        content: `<script>window.__PAGE__ = "creator-profile-v2/profile"; window.__PROPS__ = ${JSON.stringify(props)};</script>` },
    })
    const controller = createController()
    const catalog = controller.catalog()
    const kit = catalog.find(row => row.name === 'ConvertKit Kit')!
    const rss = catalog.find(row => row.name === 'RSS / Atom 任意网站')!
    expect(await controller.readInput(kit.id, 'F2', site)).toMatchObject({
      status: 'ok', items: [{ id: '22', title: post.title, url: post.url }],
    })
    expect(fetch).toHaveBeenCalledWith({ url }, expect.any(AbortSignal))
    expect(await controller.readInput(rss.id, 'F2', url)).toEqual({ status: 'failed' })
  })

  it('keeps channel input on the fixed provider origin and disallows redirects', async () => {
    const fetch = vi.fn(async () => new Response('<feed><entry><id>video</id><title>Video</title></entry></feed>'))
    vi.stubGlobal('fetch', fetch)
    const controller = createController()
    const source = controller.catalog().find(row => row.name === 'YouTube频道Atom')!
    expect(await controller.readInput(source.id, 'F5', 'https://127.0.0.1/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw')).toEqual({ status: 'failed' })
    expect(fetch).not.toHaveBeenCalled()
    expect(await controller.readInput(source.id, 'F5', 'UC_x5XG1OV2P6uZZ5FSM9Ttw')).toMatchObject({
      status: 'ok', items: [{ id: 'video', title: 'Video' }],
    })
    expect(fetch).toHaveBeenCalledWith('https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw', expect.objectContaining({ redirect: 'error' }))
  })

  it('paces shared PubMed requests across concurrent queries', async () => {
    const requestedAt: number[] = []
    vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
      requestedAt.push(performance.now())
      const content = url.includes('esearch.fcgi')
        ? { esearchresult: { idlist: ['1'] } }
        : { result: { uids: ['1'], '1': { title: 'Paper' } } }
      return { url, statusCode: 200, truncated: false, body: { kind: 'text', content: JSON.stringify(content) } }
    })
    const controller = createController(10000)
    const source = controller.catalog().find(row => row.name === 'PubMed')!
    const first = controller.readInput(source.id, 'F5', 'first query')
    const second = controller.readInput(source.id, 'F5', 'second query')
    expect(await first).toMatchObject({ status: 'ok', items: [{ title: 'Paper' }] })
    expect(await second).toMatchObject({ status: 'ok', items: [{ title: 'Paper' }] })
    expect(requestedAt).toHaveLength(4)
    for (let index = 1; index < requestedAt.length; index++) {
      expect(requestedAt[index]! - requestedAt[index - 1]!).toBeGreaterThanOrEqual(334)
    }
  })

  it('coalesces simultaneous reads and bounds the published snapshot', async () => {
    const fetch = vi.fn(async () => new Response('<rss version="2.0"><channel><item><guid>1</guid><title>First</title></item><item><guid>2</guid><title>Second</title></item></channel></rss>'))
    vi.stubGlobal('fetch', fetch)
    const controller = createController()
    const source = controller.catalog().find(source => source.name === 'BBC')!
    const result = await Promise.all([controller.read(source.id, 'F5'), controller.read(source.id, 'F5')])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('https://feeds.bbci.co.uk/news/rss.xml', expect.objectContaining({ redirect: 'error' }))
    expect(result[0]).toMatchObject({ status: 'ok', items: [{ id: '1', title: 'First' }] })
    expect(result[1]).toEqual(result[0])
  })

  it('distinguishes unimplemented flows and refuses oversized responses', async () => {
    const fetch = vi.fn(async () => new Response('x'.repeat(1025)))
    vi.stubGlobal('fetch', fetch)
    const controller = createController()
    const source = controller.catalog().find(source => source.name === 'BBC')!
    expect(await controller.read(source.id, 'F6')).toEqual({ status: 'unavailable' })
    expect(fetch).not.toHaveBeenCalled()
    expect(await controller.read(source.id, 'F5')).toEqual({ status: 'failed' })
  })
})
