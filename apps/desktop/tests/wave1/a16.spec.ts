import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a16.ts'

function hydration(id: string): string {
  return `<script>window.__sc_hydration = [{"hydratable":"anonymousId","data":{}},{"hydratable":"apiClient","data":{"id":"${id}"}}];</script>`
}

describe('SoundCloud trending charts', () => {
  const source = feeds.find(entry => entry.sourceName === 'SoundCloud')
  const command = source?.commands.F4
  if (!command || command.driver !== 'local') throw new Error('Missing SoundCloud reader')
  const read = command.read

  it('reads the expiring client id and returns trending tracks', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(hydration('QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k')))
      .mockResolvedValueOnce(new Response(JSON.stringify({ collection: [
        { track: { id: 2320209185, title: ' GOOSE COAT ', permalink_url: 'https://soundcloud.com/user/track', created_at: '2026-05-14T02:26:46Z' } },
        { track: { id: 'abc', title: 'No date', permalink_url: 'https://soundcloud.com/user/other', created_at: '' } },
        { track: { id: 3, title: 'Http', permalink_url: 'http://soundcloud.com/user/http' } },
        { track: { title: 'Missing id', permalink_url: 'https://soundcloud.com/user/missing' } },
        { track: { id: 4, title: '   ', permalink_url: 'https://soundcloud.com/user/blank' } },
        'skip',
      ] })))
    expect(await read({ page: null, args: {}, fetch })).toEqual([
      { id: 2320209185, title: 'GOOSE COAT', permalink_url: 'https://soundcloud.com/user/track', created_at: '2026-05-14T02:26:46Z' },
      { id: 'abc', title: 'No date', permalink_url: 'https://soundcloud.com/user/other' },
    ])
    expect(fetch).toHaveBeenNthCalledWith(2, 'https://api-v2.soundcloud.com/charts?kind=trending&genre=soundcloud%3Agenres%3Aall-music&limit=20&client_id=QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k')
  })

  it('rejects a discover page without a usable client id and a charts document without tracks', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<html>discover</html>'))
      .mockResolvedValueOnce(new Response('window.__sc_hydration = {;</script>'))
      .mockResolvedValueOnce(new Response('window.__sc_hydration = {"id":1};</script>'))
      .mockResolvedValueOnce(new Response(hydration('short')))
      .mockResolvedValueOnce(new Response(hydration('QhVEWrrJKvW4uSU5u5EoI0FTXYUGzy5k')))
      .mockResolvedValueOnce(new Response('{}'))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid SoundCloud discover page')
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid SoundCloud discover page')
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid SoundCloud discover page')
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Missing SoundCloud client id')
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid SoundCloud charts')
  })
})
