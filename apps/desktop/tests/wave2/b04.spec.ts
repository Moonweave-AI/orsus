import { describe, expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { feeds } from '../../src/feed-sources/wave2/b04.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function local(sourceName: string, flow: FeedFlow) {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing local reader ${sourceName}/${flow}`)
  return command
}

function page(methods: Partial<Pick<IPage, 'fetchJson'>>): IPage {
  return { fetchJson: async () => ({}), ...methods } as IPage
}

const home = '<html>"typesenseProxy":"/api_proxy/search","typesenseApiKey":"aaaaaaaaaaaaaaaaaaaa"</html>'
const project = {
  hits: [{ document: { id: 'EKI47M6G1QVZ354', title: ' Snowflake ', urlString: 'How-to-Make-Snowflakes', publishDate: 1257872185000 } }, { document: { id: 'short', title: 'Skip' } }],
}

describe('wave 2 group b04 desktop feeds', () => {
  it('registers session flows without repeating host flows', () => {
    expect(feeds.map(source => source.sourceName)).toEqual(['喜马拉雅', '网易云音乐', '游民星空', 'Niconico', 'AUR', 'Instructables'])
    expect(local('喜马拉雅', 'F2').browser).toBe(true)
    expect(local('网易云音乐', 'F2').networkOrigins).toEqual(['https://music.163.com'])
    expect(local('网易云音乐', 'F6').maxRequests).toBe(2)
    expect(local('游民星空', 'F4').networkOrigins).toEqual(['https://www.gamersky.com'])
    expect(local('Niconico', 'F4').browser).toBe(false)
    expect(local('Niconico', 'F5').input).toMatchObject({ argument: 'id' })
    expect(local('Niconico', 'F6').browser).toBe(true)
    expect(local('AUR', 'F4').networkOrigins).toEqual(['https://aur.archlinux.org'])
    expect(local('Instructables', 'F4').args).toEqual({ sort: 'views:desc', filter: '' })
    expect(local('Instructables', 'F3').args).toEqual({ sort: 'publishDate:desc', filter: 'primaryClassification:=circuits' })
    expect(feeds.find(source => source.sourceName === 'Niconico')?.commands.F3).toBeUndefined()
    expect(feeds.find(source => source.sourceName === 'AUR')?.commands.F5).toBeUndefined()
  })

  it('reads signed-in Ximalaya subscriptions and Netease follows', async () => {
    const subscriptions = local('喜马拉雅', 'F2')
    await expect(subscriptions.read({ page: null, args: {}, fetch: vi.fn() })).rejects.toThrow('Ximalaya subscriptions require a signed-in page')
    const ximalaya = vi.fn(async () => ({ ret: 0, data: { list: [
      { albumId: 12891461, title: ' 故事 ', lastUptrackAt: 1722376800000 },
      { albumId: 1 },
    ] } }))
    expect(await subscriptions.read({ page: page({ fetchJson: ximalaya }), args: {}, fetch: vi.fn() })).toEqual([
      { id: '12891461', title: '故事', url: 'https://www.ximalaya.com/album/12891461', publishedAt: new Date(1722376800000).toISOString() },
    ])
    await expect(subscriptions.read({ page: page({ fetchJson: vi.fn(async () => ({ ret: 50, msg: '请登录' })) }), args: {}, fetch: vi.fn() })).rejects.toThrow('Ximalaya returned ret 50')
    await expect(subscriptions.read({ page: page({ fetchJson: vi.fn(async () => ({ ret: 0, data: {} })) }), args: {}, fetch: vi.fn() })).rejects.toThrow('Invalid Ximalaya subscriptions')

    const follows = local('网易云音乐', 'F2')
    await expect(follows.read({ page: null, args: {}, fetch: vi.fn() })).rejects.toThrow('Netease followed artists require a signed-in page')
    const artists = vi.fn(async (_url: string) => ({ code: 200, data: [{ id: 6452, name: ' 周杰伦 ' }, { name: 'Missing' }] }))
    expect(await follows.read({ page: page({ fetchJson: artists }), args: {}, fetch: vi.fn() })).toEqual([
      { id: '6452', title: '周杰伦', url: 'https://music.163.com/artist?id=6452' },
    ])
    expect(requestUrl(artists.mock.calls[0]![0])).toContain('/api/artist/sublist')
    await expect(follows.read({ page: page({ fetchJson: vi.fn(async () => ({ code: 301, message: '未登录' })) }), args: {}, fetch: vi.fn() })).rejects.toThrow('Netease returned code 301')
    await expect(follows.read({ page: page({ fetchJson: vi.fn(async () => ({ code: 200 })) }), args: {}, fetch: vi.fn() })).rejects.toThrow('Invalid Netease followed artists')

    const likes = local('网易云音乐', 'F6')
    await expect(likes.read({ page: null, args: {}, fetch: vi.fn() })).rejects.toThrow('Netease liked songs require a signed-in page')
    const empty = vi.fn(async () => ({ code: 200, ids: [] }))
    expect(await likes.read({ page: page({ fetchJson: empty }), args: {}, fetch: vi.fn() })).toEqual([])
    const fetchJson = vi.fn(async (_url: string) => ({ code: 200, ids: [3456047164, 'bad'] }))
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ songs: [
      { id: 3456047164, name: ' Song ', publishTime: 1792137810070 },
      { id: 2 },
    ] }))
    expect(await likes.read({ page: page({ fetchJson }), args: {}, fetch })).toEqual([
      { id: '3456047164', title: 'Song', url: 'https://music.163.com/song?id=3456047164', publishedAt: new Date(1792137810070).toISOString() },
    ])
    expect(requestUrl(fetch.mock.calls[0]![0])).toContain('ids=%5B3456047164%5D')
    await expect(likes.read({ page: page({ fetchJson: vi.fn(async () => ({ code: 301 })) }), args: {}, fetch: vi.fn() })).rejects.toThrow('Netease returned code 301')
    await expect(likes.read({ page: page({ fetchJson: vi.fn(async () => ({ code: 200, ids: [1] })) }), args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({})) })).rejects.toThrow('Invalid Netease songs')
  })

  it('reads Gamersky hot topics and drops off-site links', async () => {
    const html = '前缀<div class="tit">热门话题</div><ul><li><a href="https://www.gamersky.com/news/202611/2240367.shtml" title=" GTA "></a><a href="https://evil.test/a.shtml" title="Off"></a><a href="https://www.gamersky.com/news/202611/2240367.shtml" title="Dup"></a></li></ul><div class="MidRtit">下一段'
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(html))
    expect(await local('游民星空', 'F4').read({ page: null, args: {}, fetch })).toEqual([
      { id: '2240367', title: 'GTA', url: 'https://www.gamersky.com/news/202611/2240367.shtml' },
    ])
    await expect(local('游民星空', 'F4').read({ page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('<html></html>')) })).rejects.toThrow('Invalid Gamersky hot topics')
    await expect(local('游民星空', 'F4').read({ page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('no', { status: 503 })) })).rejects.toThrow('Gamersky returned HTTP 503')
  })

  it('reads the AUR vote ranking and drops malformed rows', async () => {
    const html = '<table><tbody><tr><td><a href="/packages/yay"> yay </a></td><td>13.1.0-1</td><td>2648</td></tr><tr><td><a href="/packages/Bad_Name">Bad</a></td></tr><tr><td><a href="/packages/google-chrome">google-chrome</a></td><td>../x</td></tr></tbody>'
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(html))
    expect(await local('AUR', 'F4').read({ page: null, args: {}, fetch })).toEqual([
      { id: 'yay', title: 'yay 13.1.0-1', url: 'https://aur.archlinux.org/packages/yay' },
      { id: 'google-chrome', title: 'google-chrome', url: 'https://aur.archlinux.org/packages/google-chrome' },
    ])
    await expect(local('AUR', 'F4').read({ page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('<html></html>')) })).rejects.toThrow('Invalid AUR package ranking')
  })

  it('reads the Niconico ranking and a user video list', async () => {
    const ranking = { meta: { status: 200 }, data: { items: [{ id: 'sm47006807', title: ' 选举 ', registeredAt: '2026-11-04T18:00:00+09:00' }, { id: 'nope', title: 'Skip' }] } }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(ranking))
    expect(await local('Niconico', 'F4').read({ page: null, args: {}, fetch })).toEqual([
      { id: 'sm47006807', title: '选举', url: 'https://www.nicovideo.jp/watch/sm47006807', publishedAt: '2026-11-04T18:00:00+09:00' },
    ])
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { 'X-Frontend-Id': '6' } })
    const user = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ meta: { status: 200 }, data: { items: [{ essential: { id: 'sm10', title: 'Video' } }, { essential: { id: 'bad', title: 'Skip' } }] } }))
    expect(await local('Niconico', 'F5').read({ page: null, args: { id: '93842515' }, fetch: user })).toEqual([
      { id: 'sm10', title: 'Video', url: 'https://www.nicovideo.jp/watch/sm10' },
    ])
    expect(requestUrl(user.mock.calls[0]![0])).toContain('/v2/users/93842515/videos')
    await expect(local('Niconico', 'F5').read({ page: null, args: { id: 'abc' }, fetch: user })).rejects.toThrow('Invalid Niconico user')
    await expect(local('Niconico', 'F4').read({
      page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ meta: { status: 400 } })),
    })).rejects.toThrow('Niconico returned HTTP 400')
    await expect(local('Niconico', 'F4').read({
      page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ meta: { status: 200 }, data: {} })),
    })).rejects.toThrow('Invalid Niconico ranking')
    await expect(local('Niconico', 'F4').read({
      page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('no', { status: 503 })),
    })).rejects.toThrow('Niconico returned HTTP 503')
  })

  it('reads the signed-in Niconico Watch Later videos', async () => {
    const saved = local('Niconico', 'F6')
    await expect(saved.read({ page: null, args: {}, fetch: vi.fn() })).rejects.toThrow('Niconico Watch Later requires a signed-in page')
    const fetchJson = vi.fn(async (_url: string) => ({ meta: { status: 200 }, data: { watchLater: { items: [
      { watchId: 'sm123', video: { id: 'sm123', title: ' 稍后 ' } },
      { watchId: 'sm999', video: { id: 'sm888', title: 'Wrong video' } },
    ] } } }))
    expect(await saved.read({ page: page({ fetchJson }), args: {}, fetch: vi.fn() })).toEqual([
      { id: 'sm123', title: '稍后', url: 'https://www.nicovideo.jp/watch/sm123' },
    ])
    expect(fetchJson.mock.calls[0]?.[0]).toContain('/v1/users/me/watch-later?')
    await expect(saved.read({ page: page({ fetchJson: vi.fn(async () => ({ meta: { status: 401 } })) }), args: {}, fetch: vi.fn() })).rejects.toThrow('Niconico returned HTTP 401')
    await expect(saved.read({ page: page({ fetchJson: vi.fn(async () => ({ meta: { status: 200 }, data: {} })) }), args: {}, fetch: vi.fn() })).rejects.toThrow('Invalid Niconico Watch Later')
  })

  it('reads Instructables project search', async () => {
    const publishedAt = new Date(1257872185000).toISOString()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(home))
      .mockResolvedValueOnce(Response.json(project))
    expect(await local('Instructables', 'F4').read({ page: null, args: { sort: 'views:desc', filter: '' }, fetch })).toEqual([
      { id: 'EKI47M6G1QVZ354', title: 'Snowflake', url: 'https://www.instructables.com/How-to-Make-Snowflakes/', publishedAt },
    ])
    expect(requestUrl(fetch.mock.calls[1]![0])).toContain('sort_by=views%3Adesc')
    expect(requestUrl(fetch.mock.calls[1]![0])).not.toContain('aaaaaaaaaaaaaaaaaaaa')
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({ headers: { 'x-typesense-api-key': 'aaaaaaaaaaaaaaaaaaaa' } })
    const section = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(home))
      .mockResolvedValueOnce(Response.json({ hits: [] }))
    await local('Instructables', 'F3').read({ page: null, args: { sort: 'publishDate:desc', filter: 'primaryClassification:=circuits' }, fetch: section })
    expect(requestUrl(section.mock.calls[1]![0])).toContain('filter_by=primaryClassification')
    await expect(local('Instructables', 'F5').read({ page: null, args: { sort: 'cited', filter: '' }, fetch })).rejects.toThrow('Invalid Instructables sort')
    await expect(local('Instructables', 'F5').read({ page: null, args: { sort: 'views:desc', filter: 'nope' }, fetch })).rejects.toThrow('Invalid Instructables section')
    await expect(local('Instructables', 'F5').read({
      page: null, args: { sort: 'publishDate:desc', filter: '' },
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('<html></html>')),
    })).rejects.toThrow('Invalid Instructables search configuration')
    await expect(local('Instructables', 'F5').read({
      page: null, args: { sort: 'publishDate:desc', filter: '' },
      fetch: vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response(home))
        .mockResolvedValueOnce(Response.json({})),
    })).rejects.toThrow('Invalid Instructables projects')
    await expect(local('Instructables', 'F5').read({
      page: null, args: { sort: 'publishDate:desc', filter: '' },
      fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('no', { status: 503 })),
    })).rejects.toThrow('Instructables returned HTTP 503')

  })
})
