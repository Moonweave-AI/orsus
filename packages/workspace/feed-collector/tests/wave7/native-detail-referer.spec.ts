/** Retained native detail reads carry an optional item-specific referring page in the same request. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'

vi.mock('../../src/public-api.ts', async (original) => {
  const api = await original<typeof import('../../src/public-api.ts')>()
  return { ...api, nativeFeedDetailRoutes: api.nativeFeedDetailRoutes.map(route => route.sourceName === 'Hacker News'
    ? { ...route, referer: (item: { id: string }) => item.id === '123'
      ? `https://news.ycombinator.com/item?id=${item.id}` : new URL(`https://news.ycombinator.com/item?id=${item.id}`) }
    : route) }
})

it('sends string and URL referring pages for retained items and leaves existing routes without one unchanged', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const requests: string[] = []
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    requests.push(request.url)
    expect(request.method).toBe('GET')
    expect(request.headers.get('authorization')).toBeNull()
    expect(request.headers.get('cookie')).toBeNull()
    if (request.url.startsWith('https://hn.algolia.com/api/v1/search?')) {
      expect(request.headers.get('referer')).toBeNull()
      return Response.json({ hits: ['123', '124'].map(objectID => ({ objectID, title: `Story ${objectID}` })) })
    }
    const id = /^https:\/\/hacker-news\.firebaseio\.com\/v0\/item\/(123|124)\.json$/.exec(request.url)?.[1]
    if (id) {
      expect(request.headers.get('referer')).toBe(`https://news.ycombinator.com/item?id=${id}`)
      return Response.json({ id: Number(id), text: `<p>Full story ${id}.</p>` })
    }
    expect(request.headers.get('referer')).toBeNull()
    if (request.url.startsWith('https://api.modrinth.com/v2/search?')) {
      return Response.json({ hits: [{ project_id: 'AANobbMI', project_type: 'mod', slug: 'sodium', title: 'Sodium' }] })
    }
    expect(request.url).toBe('https://api.modrinth.com/v2/project/AANobbMI')
    return Response.json({ id: 'AANobbMI', project_type: 'mod', slug: 'sodium', title: 'Sodium',
      status: 'approved', body: 'Existing native detail body.' })
  })
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const news = feeds.catalog().find(source => source.name === 'Hacker News')
    const mods = feeds.catalog().find(source => source.name === 'Modrinth')
    if (!news || !mods) throw new Error('Missing native detail test sources')
    const collected = await feeds.search({ mode: 'native', source: news.id, flow: 'F4', query: 'Story' })
    if (collected.status !== 'ok') throw new Error('Missing native retained stories')
    expect(collected.items.map(hit => hit.item.id)).toEqual(['123', '124'])
    for (const { ref, item } of collected.items) {
      await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', hit: { ref, item: { id: item.id } },
        content: { kind: 'full', origin: 'native', text: `<p>Full story ${item.id}.</p>` } })
    }
    const found = await feeds.search({ mode: 'native', source: mods.id, flow: 'F4', query: 'Sodium' })
    if (found.status !== 'ok' || !found.items[0]) throw new Error('Missing existing native search result')
    await expect(feeds.readItem(found.items[0].ref)).resolves.toMatchObject({ status: 'ok',
      content: { kind: 'full', origin: 'native', text: 'Existing native detail body.' } })
    expect(requests).toHaveLength(5)
    expect(requests.filter(url => url.startsWith('https://hacker-news.firebaseio.com/'))).toHaveLength(2)
    expect(fetcher).toHaveBeenCalledTimes(5)
  } finally {
    fetcher.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
