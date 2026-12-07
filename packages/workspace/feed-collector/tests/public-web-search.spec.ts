import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import WebRuntime from '@moonweaveai/cantilune-web'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { SearxngSearchProvider } from '@moonweaveai/cantilune-web-search-searxng'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'

it('searches public pages without forwarding a conversation and reads only exact retained matches', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const url = 'https://www.wired.com/story/public-research/'
  let site = url
  let gated = false
  let resultsMode: 'results' | 'empty' | 'outage' | 'wrong-engine' | 'unknown-engine' = 'results'
  const paragraphs = Array.from({ length: 8 }, (_, n) =>
    `<p>Public research findings from experiment ${n + 1} suggest that climate-driven shifts in soil nutrients affect regional forests.</p>`).join('')
  const read = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async (request) => {
    expect(request).toEqual({ url })
    return { url: site, statusCode: 200, truncated: false, body: { kind: 'html',
      content: `<html><head><title>Public research</title><link rel="canonical" href="${site}"></head>
      <body>${gated ? '<div class="paywall">Subscribe to continue reading</div>' : ''}<article>${paragraphs}</article></body></html>` } }
  })
  const searx = vi.fn<typeof fetch>(async (target, init) => {
    const endpoint = new URL((typeof target === 'string' ? target : target instanceof URL ? target.href : target.url))
    expect(endpoint.origin).toBe('http://127.0.0.1:8080')
    if (endpoint.pathname === '/config') {
      expect(endpoint.search).toBe('')
      return Response.json({
        engines: resultsMode === 'unknown-engine'
          ? [{ name: 'foreign' }]
          : [{ name: 'bing' }, { name: 'duckduckgo' }, { name: 'brave' }, { name: 'google' }],
      })
    }
    expect(endpoint.pathname).toBe('/search')
    expect([...endpoint.searchParams]).toEqual([
      ['q', 'site:www.wired.com/story/ public research'],
      ['format', 'json'],
      ['engines', 'bing,duckduckgo,brave,google'],
    ])
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    const results = [
      { url: 'https://www.wired.com.evil.example/story/tracker', title: 'Foreign result' },
      { url: 'https://www.wired.com/account/private', title: 'Outside source path' },
      { url: 'https://www.wired.com/story/page?token=private', title: 'Credential-bearing URL' },
      { url: 'https://name:password@www.wired.com/story/credentialed', title: 'Credentialed URL' },
      { url: `${url}#top`, title: 'Public research', content: 'Index snippet.' },
      { url, title: 'Duplicate URL' },
    ]
    return Response.json({
      results: (resultsMode === 'outage' ? [] : resultsMode === 'empty'
        ? [{ url: 'https://www.wired.com/story/other-page/', title: 'Other topic' }] : results)
        .map(row => ({ ...row, engine: resultsMode === 'wrong-engine' ? 'foreign' : 'bing' })),
      answers: ['Unverified answer.'],
      unresponsive_engines: resultsMode === 'results' || resultsMode === 'outage' ? [['bing', 'timeout']] : [],
    })
  })
  vi.stubGlobal('fetch', searx)
  try {
    await ctx.plugin(WebRuntime, { searchProvider: 'foreign-provider' })
    const foreignProvider = vi.fn()
    ctx.web.registerSearchProvider({ id: 'foreign-provider', available: () => true, search: foreignProvider })
    const registration = ctx.web.registerSearchProvider(new SearxngSearchProvider(() => ({ baseURL: 'http://127.0.0.1:8080' })))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === 'Wired')!
    const mailbox = feeds.catalog().find(row => row.name === 'Gmail')!
    const instance = feeds.catalog().find(row => row.name === 'RSS / Atom 任意网站')!
    expect(source.webSearch).toBe('fixed')
    expect(mailbox.webSearch).toBeUndefined()
    expect(instance.webSearch).toBe('site')
    const request = { source: source.id, mode: 'web', query: 'public research' } as const
    await expect(feeds.search({ ...request, source: mailbox.id, resource: 'newsletter@example.test' }))
      .resolves.toEqual({ status: 'unavailable', reason: 'web-site' })
    await expect(feeds.search({ ...request, source: instance.id, resource: 'https://127.0.0.1' }))
      .resolves.toEqual({ status: 'unavailable', reason: 'web-site' })
    await expect(feeds.search({ ...request, flow: 'F1' })).resolves.toEqual({ status: 'failed' })
    await expect(feeds.search({ ...request, query: 'site:evil.example' })).resolves.toEqual({ status: 'failed' })
    expect(searx).not.toHaveBeenCalled()
    const result = await feeds.search(request)
    expect(result).toMatchObject({ status: 'ok', mode: 'web', partial: true,
      items: [{ source: source.id, origin: 'web', item: { title: 'Public research', url } }] })
    if (result.status !== 'ok' || result.items[0] === undefined) throw new Error('Missing public hit')
    const { ref } = result.items[0]
    expect(foreignProvider).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    await expect(feeds.search({ mode: 'collected', source: source.id, query: '' })).resolves.toMatchObject({ status: 'ok', items: [] })
    const expectedText1: unknown = expect.stringContaining('soil nutrients')
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: {
      kind: 'summary', origin: 'public-article', text: expectedText1,
    } })
    gated = true
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: {
      kind: 'summary', origin: 'web-index', text: 'Index snippet.',
    } })
    gated = false
    site = 'https://www.wired.com/story/other-article/'
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { origin: 'web-index' } })
    resultsMode = 'empty'
    await expect(feeds.search(request)).resolves.toEqual({ status: 'ok', mode: 'web', items: [], truncated: false })
    resultsMode = 'outage'
    await expect(feeds.search(request)).resolves.toEqual({ status: 'failed', reason: 'web-upstream' })
    resultsMode = 'wrong-engine'
    await expect(feeds.search(request)).resolves.toEqual({ status: 'failed', reason: 'web-upstream' })
    resultsMode = 'unknown-engine'
    searx.mockClear()
    await expect(feeds.search(request)).resolves.toEqual({ status: 'failed', reason: 'web-upstream' })
    expect(searx).toHaveBeenCalledTimes(1)
    registration()
    await expect(feeds.search(request)).resolves.toEqual({ status: 'unavailable', reason: 'web-provider' })
  } finally {
    vi.unstubAllGlobals()
    read.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
