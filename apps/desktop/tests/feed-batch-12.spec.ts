import { describe, expect, it, vi } from 'vitest'
import { batch12Feeds } from '../src/feed-sources/batch-12.ts'

describe('Apple Podcasts feed readers', () => {
  it('reads Chinese charts and filters lookup results to episodes', async () => {
    const source = batch12Feeds[0]
    const chart = source?.commands.F4
    const episodes = source?.commands.F5
    if (!chart || chart.driver !== 'local' || !episodes || episodes.driver !== 'local') throw new Error('Missing reader')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ feed: { results: [{ id: '1', name: 'Show' }] } }))
      .mockResolvedValueOnce(Response.json({ results: [{ kind: 'podcast' }, { kind: 'podcast-episode', trackId: 42, trackName: 'Episode' }] }))
    expect(await chart.read({ page: null, args: {}, fetch })).toEqual([{ id: '1', name: 'Show' }])
    expect(await episodes.read({ page: null, args: { id: '123' }, fetch })).toEqual([{ kind: 'podcast-episode', trackId: 42, trackName: 'Episode' }])
    await expect(episodes.read({ page: null, args: { id: '../x' }, fetch })).rejects.toThrow('Invalid podcast ID')
  })
})
