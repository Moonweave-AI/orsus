/** Forum native queries retain a provider identity and enforce exact public detail reads. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'

function formBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a text form request body')
  return body
}

function requestAddress(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing provider request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

it('opens the exact native forum result using the original provider and public item identity', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const reset = 'https://www.resetera.com'
  const resetItem = `${reset}/threads/console.101/`
  const resetResult = `${reset}/search/123/?q=console`
  const stackItem = 'https://superuser.com/questions/123/console'
  const pojie = 'https://www.52pojie.cn/thread-101-1-1.html'
  const lob = 'https://lobste.rs/s/abc123/console'
  let resetRedirect = resetResult
  let stackDetail = stackItem
  const transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(requestAddress(input))
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBeNull()
    if (url.origin === 'https://api.stackexchange.com') {
      expect(url.searchParams.get('site')).toBe('superuser')
      if (url.pathname.endsWith('/advanced')) {
        expect(url.searchParams.get('q')).toBe('console')
        return Response.json({ items: [
          { question_id: 456, title: 'Other site', link: 'https://askubuntu.com/questions/456/console' },
          { question_id: 123, title: 'Console', link: stackItem },
        ] })
      }
      expect(url.pathname).toBe('/2.3/questions/123')
      return Response.json({ items: [{ question_id: 123, link: stackDetail, body: '<p>Stack answer context</p>' }] })
    }
    if (url.origin === 'https://cn.bing.com') {
      expect(url.searchParams.get('q')).toBe('console site:52pojie.cn')
      return new Response(`<rss version="2.0"><channel><title>Search</title>
        <item><title>Unrelated</title><link>https://example.org/thread-101-1-1.html</link></item>
        <item><title>Console</title><link>${pojie}</link></item></channel></rss>`)
    }
    if (url.href === pojie) {
      return new Response(new Uint8Array(Buffer.concat([
        Buffer.from(`<link rel="canonical" href="${pojie}"><a id="postnum11" href="thread-101-1-1.html">Original post</a>
          <div id="postmessage_11">`),
        Buffer.from([0xd5, 0xfd, 0xce, 0xc4]),
        Buffer.from('</div>'),
      ])))
    }
    if (url.origin === 'https://lobste.rs') {
      if (url.pathname === '/search') {
        expect(url.searchParams.get('q')).toBe('console')
        return new Response(`<div class="searchresults"><span class="heading">1 result for </span>
          <span class="searchq">console</span></div><ol class="stories"><li class="story" id="story_abc123" data-shortid="abc123">
          <h2 class="link"><a href="https://elsewhere.example">Console</a></h2>
          <a class="mobile_comments" href="/s/abc123/console">Comments</a></li></ol>`)
      }
      expect(url.pathname).toBe('/s/abc123.json')
      return Response.json({ short_id: 'abc123', comments_url: lob, description: '<p>Lobsters story</p>' })
    }
    if (url.href === `${reset}/search/`) {
      expect(headers.get('cookie')).toBeNull()
      return new Response('<html data-template="search_form"><form method="post" action="/search/search">' +
        '<input name="_xfToken" value="123,11111111111111111111111111111111"></form></html>',
      { headers: [['set-cookie', 'xf_csrf=guest-only; path=/'], ['set-cookie', 'xf_user=unrelated; path=/']] })
    }
    if (url.href === `${reset}/search/search`) {
      expect(headers.get('cookie')).toBe('xf_csrf=guest-only')
      expect(init?.method).toBe('POST')
      const form = new URLSearchParams(formBody(init?.body))
      expect(form.get('keywords')).toBe('console')
      expect(form.get('_xfResponseType')).toBe('json')
      return Response.json({ status: 'ok', redirect: resetRedirect })
    }
    if (url.href === resetResult) {
      expect(headers.get('cookie')).toBe('xf_csrf=guest-only')
      return new Response(`<html data-template="search_results"><h1 class="p-title-value"><a href="${resetResult}">console</a></h1>
        <ol class="block-body"><li><h3 class="contentRow-title"><a href="${resetItem}"><em>Console</em></a></h3></li></ol></html>`)
    }
    expect(url.href).toBe(resetItem)
    expect(headers.get('cookie')).toBeNull()
    return new Response(`<html data-template="thread_view" data-content-key="thread-101"><link rel="canonical" href="${resetItem}">
      <article class="message--post"><div class="bbWrapper">ResetEra original post</div></article></html>`)
  })
  vi.stubGlobal('fetch', transport)
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    for (const [name, query, url, content] of [
      ['Stack Exchange Network', 'site:superuser.com console', stackItem, 'Stack answer context'],
      ['52破解', 'console', pojie, '正文'],
      ['Lobsters', 'console', lob, 'Lobsters story'],
      ['ResetEra', 'console', resetItem, 'ResetEra original post'],
    ] as const) {
      const source = feeds.catalog().find(row => row.name === name)!
      expect(source.nativeSearchFlows).toContain('F5')
      const results = await feeds.search({ mode: 'native', source: source.id, flow: 'F5', query })
      expect(results).toMatchObject({ status: 'ok', items: [{ item: { url } }] })
      if (results.status !== 'ok' || !results.items[0]) throw new Error('Missing retained forum hit')
      const expectedContent: unknown = expect.stringContaining(content)
      await expect(feeds.readItem(results.items[0].ref)).resolves.toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: expectedContent },
      })
      if (name === 'Stack Exchange Network') {
        stackDetail = 'https://askubuntu.com/questions/123/console'
        const mismatch = await feeds.readItem(results.items[0].ref)
        expect(mismatch.status === 'ok' && mismatch.content.kind).not.toBe('full')
      }
      if (name === 'ResetEra') {
        resetRedirect = 'https://elsewhere.example/search/123/?q=console'
        await expect(feeds.search({ mode: 'native', source: source.id, flow: 'F5', query })).resolves.toEqual({ status: 'failed' })
      }
    }
    expect(transport.mock.calls.some(([url]) => requestAddress(url).startsWith('https://elsewhere.example'))).toBe(false)
  } finally {
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
  }
})
