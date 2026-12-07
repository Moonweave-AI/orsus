/** Live no-key Desktop search against the already running bundled SearXNG service. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import WebRuntime from '@moonweaveai/cantilune-web'
import { SearxngSearchProvider } from '@moonweaveai/cantilune-web-search-searxng'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'

it.skipIf(process.env.DSH_FEED_PUBLIC_WEB_E2E !== '1').each([
  { name: 'Ars Technica', origin: 'https://arstechnica.com', query: 'linux', text: /linux/i },
  { name: 'Hatena Blog', origin: 'https://staff.hatenablog.com', resource: 'https://staff.hatenablog.com',
    query: 'はてなブログ', text: /はてなブログ/u },
  { name: '澎湃湃客', origin: 'https://www.thepaper.cn', query: '数据', text: /数据/u,
    indexSnippet: true, title: /_澎湃号·湃客_澎湃新闻/u },
])('finds real $name pages and reads public text from a retained hit', async ({ name, origin, resource, query, text, indexSnippet, title }) => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    await ctx.plugin(WebRuntime)
    const provider = new SearxngSearchProvider(() => ({ baseURL: 'http://127.0.0.1:8080' }))
    const upstream = vi.spyOn(provider, 'search')
    ctx.web.registerSearchProvider(provider)
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: AbortSignal.timeout(30_000), uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === name)!
    const request = { mode: 'web' as const, source: source.id, limit: 8, ...(resource && { resource }) }
    const result = await feeds.search({ ...request, query })
    if (result.status !== 'ok') {
      await upstream.mock.results[0]?.value
      throw new Error(`Public index unavailable: ${JSON.stringify(result)}`)
    }
    expect(result.mode).toBe('web')
    expect(result.items.length).toBeGreaterThan(0)
    for (const hit of result.items) {
      expect(new URL(hit.item.url!).origin).toBe(origin)
      expect(hit.origin).toBe('web')
      expect(hit.flow).toBeUndefined()
      if (title) expect(hit.item.title).toMatch(title)
    }
    const read = await Promise.all(result.items.slice(0, 3).map(hit => feeds.readItem(hit.ref)))
    expect(read.some(value => value.status === 'ok' && value.content.kind === 'summary'
      && (value.content.origin === 'public-article' || (indexSnippet && value.content.origin === 'web-index'))
      && text.test(value.content.text))).toBe(true)
    const noMatches = await feeds.search({ ...request, query: 'xqzvbnm192837' })
    expect(noMatches).toEqual({ status: 'ok', mode: 'web', items: [], truncated: false })
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
}, 35_000)
