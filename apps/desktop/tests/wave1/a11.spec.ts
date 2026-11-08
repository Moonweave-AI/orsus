import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a11.ts'

describe('Twitch desktop directory feeds', () => {
  it('reads top games and streams and drops malformed rows', async () => {
    const source = feeds[0]
    const games = source?.commands.F1
    const streams = source?.commands.F4
    if (!games || games.driver !== 'local' || !streams || streams.driver !== 'local') throw new Error('Missing Twitch reader')
    expect(Object.keys(source?.commands ?? {}).sort()).toEqual(['F1', 'F4'])
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: { games: { edges: [
        { node: { id: '18122', name: ' World of Warcraft ', slug: 'world-of-warcraft' } },
        { node: { id: '2', name: 'Bad', slug: '../escape' } },
      ] } } }))
      .mockResolvedValueOnce(Response.json({ data: { streams: { edges: [
        { node: { id: '9', title: ' Live ', broadcaster: { login: 'sodapoppin' } } },
        { node: { id: '10', title: 'No login' } },
      ] } } }))
      .mockResolvedValueOnce(new Response('no', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: {} }))
    expect(await games.read({ page: null, args: {}, fetch })).toEqual([{
      id: '18122', title: 'World of Warcraft', url: 'https://www.twitch.tv/directory/category/world-of-warcraft',
    }])
    expect(await streams.read({ page: null, args: {}, fetch })).toEqual([{ id: '9', title: 'Live', url: 'https://www.twitch.tv/sodapoppin' }])
    await expect(games.read({ page: null, args: {}, fetch })).rejects.toThrow('Twitch feed request failed')
    await expect(streams.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Twitch streams')
    const headers: unknown = expect.objectContaining({ 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko' })
    expect(fetch).toHaveBeenCalledWith('https://gql.twitch.tv/gql', expect.objectContaining({
      method: 'POST', headers,
    }))
  })
})
