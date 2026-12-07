/** Official Pocket Casts MCP response validation and Host transport. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { describe, expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { pocketCastsDetail, pocketCastsEpisodes, pocketCastsSearch } from '../../src/platform-batches/wave4/d12-pocket-casts.ts'

const uuid = 'f5b97290-0422-012e-f9a0-00163e1b201c'
const link = `https://pocketcasts.com/podcast/radiolab/${uuid}`
const podcast = { uuid, title: 'Radiolab', pocketcasts_url: { web: link }, description: 'The official show description.', is_private: false }

function reply(structuredContent: object, id = 1) {
  return { jsonrpc: '2.0', id, result: { structuredContent } }
}

describe('Pocket Casts public catalog', () => {
  it('retains official podcast identities and accepts an empty result', () => {
    expect(pocketCastsSearch.parse(JSON.stringify(reply({ podcasts: [podcast] })))).toEqual([{ id: uuid, title: 'Radiolab', url: link }])
    expect(pocketCastsSearch.parse(JSON.stringify(reply({ podcasts: [] })))).toEqual([])
    expect(() => pocketCastsSearch.parse(JSON.stringify(reply({ podcasts: [] }, 2)))).toThrow('Public MCP tool call failed')
    const foreign = { ...podcast, pocketcasts_url: { web: link.replace('pocketcasts.com', 'example.com') } }
    expect(() => pocketCastsSearch.parse(JSON.stringify(reply({ podcasts: [foreign] })))).toThrow('Invalid Pocket Casts podcast')
  })

  it('reads only the retained public podcast description', () => {
    const item = { id: uuid, title: 'Radiolab' }
    expect(pocketCastsDetail.resolve(item, 'F6')).toBeUndefined()
    expect(pocketCastsDetail.resolve({ ...item, id: 'https://example.com' }, 'F4')).toBeUndefined()
    expect(pocketCastsDetail.parse(JSON.stringify(reply({ podcast })), item)).toEqual({ text: podcast.description, format: 'text' })
    expect(pocketCastsDetail.parse(JSON.stringify(reply({ podcast: { ...podcast, is_private: true } })), item)).toBeUndefined()
    expect(pocketCastsDetail.parse(JSON.stringify(reply({ podcast: { ...podcast, uuid: 'other' } })), item)).toBeUndefined()
  })

  it('reads recent episodes belonging to the selected public podcast', async () => {
    const selected = pocketCastsEpisodes.resolve(link, 'F5')
    expect(pocketCastsEpisodes.resolve(link, 'F2')).toBeUndefined()
    expect(pocketCastsEpisodes.resolve(link.replace('pocketcasts.com', 'example.com'), 'F5')).toBeUndefined()
    expect(pocketCastsEpisodes.resolve(`${link}?token=private`, 'F5')).toBeUndefined()
    if (!selected || !pocketCastsEpisodes.readFixed) throw new Error('Missing Pocket Casts episode reader')
    const episodeId = 'c80f39fd-c36b-4313-8a17-262f4867a08e'
    const episodeLink = `https://pocketcasts.com/podcasts/${uuid}/${episodeId}`
    const episode = { uuid: episodeId, title: 'Recent episode', published: '2026-10-30T14:00:00Z',
      pocketcasts_url: { episode: { share: episodeLink } } }
    const fetcher = vi.fn<typeof globalThis.fetch>(async () => Response.json(reply({ podcast, offset: 0, episodes: [episode] })))
    await expect(pocketCastsEpisodes.readFixed(selected, fetcher)).resolves.toEqual([
      { id: episodeId, title: 'Recent episode', url: episodeLink, publishedAt: episode.published },
    ])
    expect(fetcher).toHaveBeenCalledWith('https://mcp.pocketcasts.com/', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'get_podcast_episodes', arguments: { uuid, limit: 20, offset: 0 } } }),
    })
    await expect(pocketCastsEpisodes.readFixed(selected, async () => Response.json(reply({
      podcast, offset: 0, episodes: [{ ...episode, pocketcasts_url: { episode: { share: episodeLink.replace(uuid, episodeId) } } }],
    })))).rejects.toThrow('Invalid Pocket Casts episode')
  })

  it('negotiates both MCP media types on fixed public search and detail requests', async () => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const owner = ctx.extend({ invocation: {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    } })
    const controller = new FeedController(owner, FeedController.Config({}))
    const requests: unknown[] = []
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      expect(request.url).toBe('https://mcp.pocketcasts.com/')
      expect(request.method).toBe('POST')
      expect(request.headers.get('accept')).toBe('application/json, text/event-stream')
      expect(request.headers.get('authorization')).toBeNull()
      expect(request.headers.get('cookie')).toBeNull()
      requests.push(await request.json())
      return Response.json(reply(requests.length === 1 ? { podcasts: [podcast] } : { podcast }))
    })
    try {
      const source = controller.catalog().find(entry => entry.name === 'Pocket Casts')
      if (!source) throw new Error('Missing Pocket Casts catalog source')
      const search = await controller.search({ mode: 'native', source: source.id, query: 'Radiolab', flow: 'F4' })
      const hit = search.status === 'ok' ? search.items[0] : undefined
      if (!hit) throw new Error('Missing Pocket Casts search hit')
      expect(await controller.readItem(hit.ref)).toMatchObject({
        status: 'ok', content: { kind: 'full', origin: 'native', text: podcast.description, format: 'text' },
      })
      expect(requests).toEqual([
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_podcasts', arguments: { query: 'Radiolab', limit: 10 } } },
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_podcast', arguments: { uuid } } },
      ])
    } finally {
      fetch.mockRestore()
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })
})
