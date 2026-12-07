/** Selected forum streams retain items from the requested node, tag, author, board or instance. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'

const nodebbSite = 'https://forum.example/boards'
const nodebbItem = nodebbSite + '/topic/45'
const futabaSite = 'https://dat.2chan.net/v/'
const futabaItem = futabaSite + 'res/45.htm'
const devArticle = 'https://dev.to/author/post-1'
const v2Topic = 'https://www.v2ex.com/t/123'

it('collects the selected public stream and opens its retained item', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'readInput', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const transport = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL((input instanceof Request ? input.url : input.toString()))
    if (url.href === 'https://www.v2ex.com/feed/python.xml') return new Response(
      `<feed xmlns="http://www.w3.org/2005/Atom"><title>Python</title><entry><title>V2 example</title><id>${v2Topic}</id>
        <link rel="alternate" href="${v2Topic}"/><content type="html">&lt;p&gt;Topic body&lt;/p&gt;</content></entry></feed>`,
    )
    if (url.href === 'https://dev.to/feed/tag/rust' || url.href === 'https://dev.to/feed/author') {
      return new Response(`<rss version="2.0"><channel><title>DEV</title><item>
        <title>DEV example</title><link>${devArticle}</link><guid>${devArticle}</guid></item></channel></rss>`)
    }
    expect(url.href).toBe('https://dev.to/api/articles/author/post-1')
    return Response.json({ id: 123, url: devArticle, path: '/author/post-1', type_of: 'article', body_html: '<p>Article body</p>' })
  })
  const pinned = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
    if (url === nodebbSite + '/api/recent') return { url, statusCode: 200, truncated: false, body: { kind: 'text',
      content: JSON.stringify({ template: { recent: true }, topics: [{ tid: 99, title: 'Deleted', deleted: 1 }, { tid: 45, title: 'NodeBB example' }] }),
    } }
    if (url === nodebbSite + '/api/topic/45') return { url, statusCode: 200, truncated: false, body: { kind: 'text',
      content: JSON.stringify({ tid: 45, mainPid: 6, posts: [{ pid: 6, tid: 45, content: '<p>Opening post</p>' }] }),
    } }
    expect(url).toBe(futabaSite + 'futaba.htm')
    return { url, statusCode: 200, truncated: false, body: { kind: 'html', content: `
      <form action="/v/futaba.php?guid=on"></form>
      <div class="thre" data-res="45"><span class="csb">無題</span><a class="hsbn" href="res/45.htm">返信</a>
        <blockquote>Futaba example<br>Opening post</blockquote><table><tr><td><blockquote>Excluded reply</blockquote></td></tr></table></div>
      <div class="thre" data-res="55"><a class="hsbn" href="https://elsewhere.example/v/res/55.htm">返信</a></div>`,
    } }
  })
  vi.stubGlobal('fetch', transport)
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    for (const [name, flow, resource, url, query, body] of [
      ['V2EX', 'F3', 'python', v2Topic, 'V2 example', 'Topic body'],
      ['Dev.to', 'F3', 'rust', devArticle, 'DEV example', 'Article body'],
      ['Dev.to', 'F5', 'author', devArticle, 'DEV example', 'Article body'],
      ['NodeBB论坛通用', 'F3', nodebbSite, nodebbItem, 'NodeBB example', 'Opening post'],
      ['2chan Futaba', 'F3', futabaSite, futabaItem, 'Futaba example', 'Opening post'],
    ] as const) {
      const source = feeds.catalog().find(row => row.name === name)!
      expect(source.inputFlows).toContain(flow)
      const snapshot = await feeds.readInput(source.id, flow, resource)
      expect(snapshot).toMatchObject({ status: 'ok', items: [{ url }] })
      const result = await feeds.search({ mode: 'collected', source: source.id, flow, query })
      expect(result).toMatchObject({ status: 'ok', items: [{ item: { url } }] })
      if (result.status !== 'ok' || !result.items[0]) throw new Error('Expected retained forum item')
      const detail = await feeds.readItem(result.items[0].ref)
      const bodyMatcher: unknown = expect.stringContaining(body)
      expect(detail).toMatchObject({ status: 'ok', content: { kind: 'full', text: bodyMatcher } })
      if (detail.status === 'ok' && detail.content.kind === 'full') expect(detail.content.text).not.toContain('Excluded reply')
    }
    for (const name of ['V2EX', 'NodeBB论坛通用']) {
      const source = feeds.catalog().find(row => row.name === name)!
      await expect(feeds.read(source.id, 'F3')).resolves.toEqual({ status: 'unavailable' })
    }
    const futaba = feeds.catalog().find(row => row.name === '2chan Futaba')!
    await expect(feeds.readInput(futaba.id, 'F3', 'https://dat.2chan.net.evil.test/v/')).resolves.toEqual({ status: 'failed' })
    expect(pinned).toHaveBeenCalledTimes(3)
  } finally {
    pinned.mockRestore()
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
  }
})
