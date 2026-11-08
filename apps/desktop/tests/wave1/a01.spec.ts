import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a01.ts'

describe('Huxiu hot articles', () => {
  it('reads the hot list and drops rows whose URL does not match the article id', async () => {
    const command = feeds.find(source => source.sourceName === '虎嗅')?.commands.F4
    if (!command || command.driver !== 'local') throw new Error('Missing Huxiu reader')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      success: true,
      data: [
        { aid: 4899986, title: ' Hot ', url: 'https://www.huxiu.com/article/4899986.html', publish_time: 1793660828 },
        { aid: 12, title: 'Moved', url: 'https://evil.test/article/12.html', publish_time: 1 },
        { aid: 13, title: ' ', url: 'https://www.huxiu.com/article/13.html' },
      ],
    }))
    expect(await command.read({ page: null, args: {}, fetch })).toEqual([{
      id: '4899986', title: 'Hot', url: 'https://www.huxiu.com/article/4899986.html', publishedAt: '2026-11-02T23:07:08.000Z',
    }])
    fetch.mockResolvedValueOnce(Response.json({ success: false, data: [] }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Huxiu hot articles')
    fetch.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Huxiu hot articles')
  })
})
