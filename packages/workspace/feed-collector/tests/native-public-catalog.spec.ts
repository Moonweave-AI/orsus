/** Public catalog queries and exact retained detail through the Host. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { HttpFetchProvider } from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'

it('submits provider terms and reads only the matching public catalog records', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const term = 'public project'
  const datasetId = 'a095804b-20c0-4b75-bf24-a2c0b9b95e57'
  const dataset = { id: datasetId, title: 'Dataset', name: 'open-data',
    resources: [{ url: 'https://downloads.example/file?password=fixture' }] }
  const mod = { project_id: 'AANobbMI', project_type: 'mod', slug: 'sodium', title: 'Sodium' }
  const game = { id: '1453375253', title: 'Game', storeLink: 'https://www.gog.com/en/game/stardew_valley' }
  let detailId = mod.project_id
  let privateDataset = false
  const getDataset = (url: URL) => {
    if (url.pathname.endsWith('/package_search')) {
      expect(url.searchParams.get('q')).toBe(term)
      return { success: true, result: { results: [dataset] } }
    }
    expect(url.pathname).toMatch(/\/api\/3\/action\/package_show$/)
    expect(url.searchParams.get('id')).toBe(datasetId)
    return { success: true, result: { ...dataset, private: privateDataset, state: 'active', notes: 'Catalog summary.' } }
  }
  const fetcher = vi.fn<typeof fetch>(async (target, init) => {
    const url = new URL(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url)
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    if (url.origin === 'https://api.modrinth.com') {
      if (url.pathname === '/v2/search') {
        expect(url.searchParams.get('query')).toBe(term)
        return Response.json({ hits: [mod] })
      }
      expect(url.pathname).toBe('/v2/project/AANobbMI')
      return Response.json({ ...mod, id: detailId, status: 'approved', body: 'Public project body.' })
    }
    if (url.origin === 'https://catalog.gog.com') {
      expect(url.searchParams.get('query')).toBe(term)
      return Response.json({ products: [game] })
    }
    if (url.origin === 'https://api.gog.com') {
      expect(url.pathname).toBe('/products/1453375253')
      return Response.json({ id: 1453375253, slug: 'stardew_valley', links: { product_card: game.storeLink },
        description: { full: '<p>Game synopsis.</p>' } })
    }
    if (url.origin === 'https://graphql.anilist.co') {
      expect(init?.method).toBe('POST')
      if (typeof init?.body !== 'string') throw new Error('Expected an AniList JSON request body')
      const body: unknown = JSON.parse(init.body)
      if (!body || typeof body !== 'object' || !('query' in body) || typeof body.query !== 'string' || !('variables' in body)) {
        throw new Error('Expected AniList query and variables')
      }
      const { query, variables } = body
      if (query.includes('media(search:')) {
        expect(variables).toEqual({ term })
        return Response.json({ data: { Page: { media: [{ id: 1, title: { romaji: 'Anime' }, isAdult: false }] } } })
      }
      expect(variables).toEqual({ id: 1 })
      return Response.json({ data: { Media: { id: 1, siteUrl: 'https://anilist.co/anime/1', isAdult: false, description: 'Anime synopsis.' } } })
    }
    expect(url.origin).toBe('https://ckan.publishing.service.gov.uk')
    return Response.json(getDataset(url))
  })
  vi.stubGlobal('fetch', fetcher)
  const instance = vi.spyOn(HttpFetchProvider.prototype, 'fetch').mockImplementation(async ({ url }) => {
    expect(new URL(url).origin).toBe('https://catalog.example')
    return { url, statusCode: 200, truncated: false, body: { kind: 'text', content: JSON.stringify(getDataset(new URL(url))) } }
  })
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    for (const [name, flow, kind, text, resource] of [
      ['Modrinth', 'F4', 'full', 'Public project body.'],
      ['GOG', 'F4', 'summary', 'Game synopsis.'],
      ['AniList', 'F4', 'summary', 'Anime synopsis.'],
      ['政府公开数据公告', 'F4', 'summary', 'Catalog summary.'],
      ['政府公开数据公告', 'F5', 'summary', 'Catalog summary.', 'https://catalog.example/data/'],
    ] as const) {
      const source = feeds.catalog().find(value => value.name === name)!
      expect(source.nativeSearchFlows).toContain(flow)
      if (resource) expect(source.nativeSearchInputByFlow?.[flow]).toBe('site')
      const result = await feeds.search({ mode: 'native', source: source.id, flow, query: term, ...(resource && { resource }) })
      if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing public catalog result for ' + name)
      const { ref, item } = result.items[0]
      if (name === '政府公开数据公告') expect(item.url).toBe(resource
        ? resource + 'dataset/open-data' : `https://www.data.gov.uk/dataset/${datasetId}/open-data`)
      await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind, origin: 'native', text } })
      if (name === 'Modrinth') {
        detailId = 'OtherMod'
        await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
      }
      if (resource) {
        privateDataset = true
        await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
      }
    }
  } finally {
    instance.mockRestore()
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
