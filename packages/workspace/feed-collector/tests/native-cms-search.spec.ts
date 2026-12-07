/** Anonymous CMS search on an exact selected WordPress installation. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'

it('requires a site and binds WordPress search results and bodies to the selected installation', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const sites = ['https://wordpress.org/news/', 'https://catalog.example/wp/']
  let protectedPost = false
  let actualId = 101
  const transport = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
    const target = new URL(url)
    const site = target.origin + target.pathname
    expect(sites).toContain(site)
    const link = site + 'release/'
    const record = { id: 101, title: { rendered: 'Release' }, status: 'publish', date_gmt: '2026-11-05T15:00:00', link }
    const route = target.searchParams.get('rest_route')
    let body: object
    if (route === '/wp/v2/posts') {
      expect(target.searchParams.get('search')).toBe('astronomy')
      body = [record, { ...record, id: 102, link: new URL('/unrelated/', site).href }]
    } else {
      expect(route).toBe('/wp/v2/posts/101')
      body = { ...record, id: actualId, content: { protected: protectedPost, rendered: `<p>${site} published post.</p>` } }
    }
    return { url, statusCode: 200, truncated: false, body: { kind: 'text', content: JSON.stringify(body) } }
  })
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === '博客CMS公开API')!
    expect(source.nativeSearchInputByFlow?.F5).toBe('site')
    const request = { mode: 'native', source: source.id, flow: 'F5', query: 'astronomy' } as const
    await expect(feeds.search(request)).resolves.toEqual({ status: 'unavailable' })
    expect(transport).not.toHaveBeenCalled()
    const refs = []
    for (const site of sites) {
      const found = await feeds.search({ ...request, resource: site })
      if (found.status !== 'ok' || !found.items[0]) throw new Error('Missing selected CMS search result')
      expect(found.items).toHaveLength(1)
      const ref = found.items[0].ref
      refs.push(ref)
      await expect(feeds.readItem(ref)).resolves.toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: `<p>${site} published post.</p>` },
      })
    }
    expect(refs[0]).not.toBe(refs[1])
    const ref = refs[0]
    if (!ref) throw new Error('Missing retained CMS reference')
    protectedPost = true
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
    protectedPost = false
    actualId = 102
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
  } finally {
    transport.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
