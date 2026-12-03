import { describe, expect, it, vi } from 'vitest'
import { normalizeOpenCliRows } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { batch01Feeds } from '../src/feed-sources/batch-01.ts'

const command = batch01Feeds.find(source => source.sourceName === 'Bilibili')?.commands.F6
if (command?.driver !== 'local') throw new Error('Bilibili history reader is missing')

const account = (mid: number) => Response.json({ code: 0, data: { isLogin: true, mid } })
const history = (rows: unknown[]) => Response.json({ code: 0, data: { list: rows } })
const read = (sessionFetch: typeof fetch) => command.read({ page: null, args: { view: 'history', limit: 10 }, fetch: vi.fn(), sessionFetch })

describe('Bilibili watch history', () => {
  it('keeps videos with no BVID alongside existing BVID URLs', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(account(5))
      .mockResolvedValueOnce(history([
        { title: 'Current upload', view_at: 1_700_000_000, history: { business: 'archive', oid: 44, bvid: 'BV1xx411c7mD' } },
        { title: 'Legacy upload', history: { business: 'archive', oid: 45, bvid: '' } },
        { title: 'Unidentifiable', history: { business: 'archive' } },
        { title: 'Non-archive', history: { business: 'article', oid: 10 } },
      ]))
      .mockResolvedValueOnce(account(5))
    const items = normalizeOpenCliRows(await read(sessionFetch), 10, 4096)
    expect(items).toEqual([
      { id: 'BV1xx411c7mD', title: 'Current upload',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD', publishedAt: '2023-11-14T22:13:20.000Z',
        mediaType: 'video', videoUrl: 'https://www.bilibili.com/video/BV1xx411c7mD' },
      { id: 'https://www.bilibili.com/video/av45', title: 'Legacy upload', url: 'https://www.bilibili.com/video/av45',
        mediaType: 'video', videoUrl: 'https://www.bilibili.com/video/av45' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => typeof url === 'string' ? url : url instanceof URL ? url.href : url.url)).toEqual([
      'https://api.bilibili.com/x/web-interface/nav',
      'https://api.bilibili.com/x/web-interface/history/cursor?ps=10&type=archive',
      'https://api.bilibili.com/x/web-interface/nav',
    ])
    expect(command.authCookies?.names).toEqual(['SESSDATA', 'DedeUserID'])
  })

  it('refuses to collect while signed out or publish across an account change', async () => {
    const absent = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: -101 }))
    await expect(read(absent)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(absent).toHaveBeenCalledOnce()

    const switched = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(account(5))
      .mockResolvedValueOnce(history([{ title: 'Another account', history: { business: 'archive', oid: 45 } }]))
      .mockResolvedValueOnce(account(8))
    await expect(read(switched)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('keeps verified empty history distinct from unreadable history records', async () => {
    const empty = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5)).mockResolvedValueOnce(history([]))
      .mockResolvedValueOnce(account(5))
    await expect(read(empty)).resolves.toEqual([])
    const invalid = vi.fn<typeof fetch>().mockResolvedValueOnce(account(5)).mockResolvedValueOnce(history([{ title: 'No identity' }]))
    await expect(read(invalid)).rejects.toThrow('did not contain identifiable videos')
  })
})
