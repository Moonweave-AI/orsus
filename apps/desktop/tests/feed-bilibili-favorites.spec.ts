/** Bilibili F6 collects the connected account's own favorite folders. */
import { describe, expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { batch01Feeds } from '../src/feed-sources/batch-01.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const anyFunction: unknown = expect.any(Function)

const command = batch01Feeds.find(source => source.sourceName === 'Bilibili')?.commands.F6
if (command?.driver !== 'local') throw new Error('Bilibili favorites reader is missing')

const nav = (mid: number) => Response.json({ code: 0, data: { isLogin: true, mid } })
const folder = (id: number, media_count: number, mid = 505) => ({ id, mid, media_count })
const roster = (folders: ReturnType<typeof folder>[]) => Response.json({ code: 0, data: { count: folders.length, list: folders } })
const favorite = (bvid: string, title: string, fav_time: number) => ({ bvid, type: 2, attr: 0, title, fav_time, pubtime: 1_700_000_000 })
const page = (id: number, medias: unknown[], has_more = false, mid = 505) =>
  Response.json({ code: 0, data: { info: { id, mid, media_count: medias.length }, medias, has_more } })
const read = (sessionFetch: typeof fetch) => command.read({ page: null, args: { limit: 10 }, fetch: vi.fn(), sessionFetch })

describe('Bilibili favorites', () => {
  it('uses favorites by default and sends a selected history read through the same saved browser', async () => {
    const source = openCliFeedDescriptors.find(source => source.sourceName === 'Bilibili')!
    const selected = source.commands.F6!
    const responses = [
      nav(505), roster([folder(10505, 1)]), page(10505, [favorite('BV1xx411c7mD', 'Saved video', 1_700_000_000)]), nav(505),
      nav(505), Response.json({ code: 0, data: { list: [{ title: 'Viewed video', history: { business: 'archive', oid: 45 } }] } }), nav(505),
    ]
    const evaluate = vi.fn(async (_script: unknown, _data: { url: string }) => {
      const response = responses.shift()
      if (!response) throw new Error('Unexpected feed request')
      return { status: 200, headers: [], bytes: [...new Uint8Array(await response.arrayBuffer())] }
    })
    const browser = feedPageFixture({ goto: vi.fn(), evaluate })
    const timing = { signal: new AbortController().signal, timeoutMs: 1000 }
    await expect(runFeedCommand(source, selected, browser, 10, 4096, undefined, timing))
      .resolves.toMatchObject([{ id: 'BV1xx411c7mD', title: 'Saved video' }])
    await expect(runFeedCommand(source, selected, browser, 10, 4096, 'history', timing))
      .resolves.toMatchObject([{ id: 'https://www.bilibili.com/video/av45', title: 'Viewed video' }])
    await expect(runFeedCommand(source, selected, browser, 10, 4096, 'another account', timing)).rejects.toThrow('Invalid feed view')
    await expect(runFeedCommand(source, selected, browser, 10, 4096, 'favorites', timing)).rejects.toThrow('Invalid feed view')
    expect(evaluate.mock.calls.map(([, value]) => new URL(value.url).pathname)).toEqual([
      '/x/web-interface/nav', '/x/v3/fav/folder/created/list-all', '/x/v3/fav/resource/list', '/x/web-interface/nav',
      '/x/web-interface/nav', '/x/web-interface/history/cursor', '/x/web-interface/nav',
    ])
  })

  it('merges recent videos from the connected account’s folders and ranks by favorite time', async () => {
    const a = favorite('BV1xx411c7mD', 'First', 1_700_000_300)
    const b = favorite('BV1xx411c7mE', 'Private folder video', 1_700_000_500)
    const c = favorite('BV1xx411c7mF', 'Second page video', 1_700_000_200)
    const privateFolder = { ...folder(20505, 1), attr: 1 }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(nav(505))
      .mockResolvedValueOnce(roster([folder(10505, 3), privateFolder, folder(30505, 0)]))
      .mockResolvedValueOnce(page(10505, [a, { type: 2, attr: 9, title: '已失效视频' }, { type: 12, title: 'Audio' }], true))
      .mockResolvedValueOnce(page(20505, [b, { ...a, fav_time: 1_700_000_100 }]))
      .mockResolvedValueOnce(page(10505, [c]))
      .mockResolvedValueOnce(nav(505))
    await expect(read(sessionFetch)).resolves.toEqual([b, a, c].map(item => ({
      id: item.bvid, title: item.title, url: 'https://www.bilibili.com/video/' + item.bvid, publishedAt: '2023-11-14T22:13:20.000Z',
    })))
    expect(sessionFetch.mock.calls.map(([url]) => new Request(url).url)).toEqual([
      'https://api.bilibili.com/x/web-interface/nav',
      'https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=505',
      'https://api.bilibili.com/x/v3/fav/resource/list?media_id=10505&pn=1&ps=20&order=mtime&type=0&platform=web',
      'https://api.bilibili.com/x/v3/fav/resource/list?media_id=20505&pn=1&ps=20&order=mtime&type=0&platform=web',
      'https://api.bilibili.com/x/v3/fav/resource/list?media_id=10505&pn=2&ps=20&order=mtime&type=0&platform=web',
      'https://api.bilibili.com/x/web-interface/nav',
    ])
    expect(command.authCookies).toMatchObject({
      url: 'https://api.bilibili.com/x/web-interface/nav', names: ['SESSDATA', 'DedeUserID'], verifyActor: anyFunction,
    })
  })

  it('distinguishes a verified empty collection from unreadable or stale favorite data', async () => {
    const empty = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(nav(505)).mockResolvedValueOnce(roster([folder(10505, 0)])).mockResolvedValueOnce(nav(505))
    await expect(read(empty)).resolves.toEqual([])
    expect(empty).toHaveBeenCalledTimes(3)

    const deleted = vi.fn<typeof fetch>().mockResolvedValueOnce(nav(505)).mockResolvedValueOnce(roster([folder(10505, 1)]))
      .mockResolvedValueOnce(page(10505, [{ type: 2, attr: 9, title: '已失效视频' }]))
    await expect(read(deleted)).rejects.toThrow('no readable videos')

    const malformed = vi.fn<typeof fetch>().mockResolvedValueOnce(nav(505)).mockResolvedValueOnce(roster([folder(10505, 1)]))
      .mockResolvedValueOnce(Response.json({ code: 0, data: {} }))
    await expect(read(malformed)).rejects.toThrow('selected favorite folder')
  })

  it('rejects a signed-out actor, a mismatched folder owner, and an account change before retention', async () => {
    const guest = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: -101, data: { isLogin: false } }))
    await expect(read(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(guest).toHaveBeenCalledOnce()

    const wrongFolder = vi.fn<typeof fetch>().mockResolvedValueOnce(nav(505)).mockResolvedValueOnce(roster([folder(10505, 1)]))
      .mockResolvedValueOnce(page(10505, [favorite('BV1xx411c7mD', 'Other actor', 1_700_000_000)], false, 608))
    await expect(read(wrongFolder)).rejects.toThrow('selected favorite folder')

    const switched = vi.fn<typeof fetch>().mockResolvedValueOnce(nav(505)).mockResolvedValueOnce(roster([folder(10505, 1)]))
      .mockResolvedValueOnce(page(10505, [favorite('BV1xx411c7mD', 'Original actor', 1_700_000_000)]))
      .mockResolvedValueOnce(nav(608))
    await expect(read(switched)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})
