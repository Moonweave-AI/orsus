import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, type OpenCliFeedDescriptor } from '../../src/feed-descriptor.ts'
import { miyousheAccountFeed } from '../../src/feed-sources/wave4/d07-miyoushe.ts'
import { neteaseAccountFeed } from '../../src/feed-sources/wave4/d07-netease.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestUrl(input: Parameters<typeof globalThis.fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a recorded request URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function accountCommand(source: OpenCliFeedDescriptor, flow: 'F2' | 'F6') {
  const command = source.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing account command')
  return command
}

function context(sessionFetch: typeof globalThis.fetch) {
  return { page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>(), sessionFetch }
}

describe('NetEase signed-in library', () => {
  const profile = { code: 200, account: { id: 42 }, profile: { userId: 42 } }
  it('uses the account endpoint to reject anonymous and inconsistent actors', async () => {
    const command = accountCommand(neteaseAccountFeed, 'F2')
    const verify = command.authCookies?.verifyActor
    if (!verify) throw new Error('Missing NetEase actor check')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 200, account: null, profile: null }))
      .mockResolvedValueOnce(Response.json({ code: 200, account: { id: 42 }, profile: { userId: 42 } }))
      .mockResolvedValueOnce(Response.json({ code: 200, account: { id: 42 }, profile: { userId: 43 } }))
    expect(command.authCookies?.names).toEqual(['MUSIC_U'])
    await expect(verify(fetch, 'https://music.163.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verify(fetch, 'https://music.163.com')).resolves.toBe('42')
    await expect(verify(fetch, 'https://music.163.com')).rejects.toThrow('invalid account')
  })

  it('uses the retained session to read followed artists and their releases', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 200, data: [{ id: 1, name: '关注歌手' }] }))
      .mockResolvedValueOnce(Response.json({ code: 200, artist: { id: 1 }, hotAlbums: [
        { id: 42, name: '最新专辑', publishTime: 1700000000000 },
      ] }))
      .mockResolvedValueOnce(Response.json({ code: 301, message: '未登录' }))
    const args = context(sessionFetch)
    const { read } = accountCommand(neteaseAccountFeed, 'F2')
    await expect(read(args)).resolves.toMatchObject([
      { id: 'album:42', title: '最新专辑', url: 'https://music.163.com/album?id=42' },
      { id: '1', title: '关注歌手', url: 'https://music.163.com/artist?id=1' },
    ])
    await expect(read(args)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(args.fetch).not.toHaveBeenCalled()
  })

  it('preserves liked order and recent plays as distinct entries with their actual play times', async () => {
    const likes = { code: 200, ids: [2, 1] }
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json(likes))
      .mockResolvedValueOnce(Response.json({ code: 200, songs: [{ id: 1, name: '第一首' }, { id: 2, name: '第二首' }] }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { total: 1, list: [
        { resourceId: '1', resourceType: 'SONG', playTime: 1700000000000, data: { id: 1, name: '第一首' } },
      ] } }))
      .mockResolvedValueOnce(Response.json(profile))
    const { read } = accountCommand(neteaseAccountFeed, 'F6')
    await expect(read(context(sessionFetch))).resolves.toMatchObject([
      { id: '2' }, { id: '1' },
      { id: 'play:1:1700000000000', title: '第一首', url: 'https://music.163.com/song?id=1',
        publishedAt: '2023-11-14T22:13:20.000Z', summary: '最近播放' },
    ])
    expect(new URL(requestUrl(sessionFetch.mock.calls[2]?.[0])).searchParams.get('ids')).toBe('[2,1]')
    expect(requestUrl(sessionFetch.mock.calls[3]?.[0])).toBe('https://music.163.com/api/play-record/song/list?limit=10')
  })

  it('rejects unrelated liked song details', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json({ code: 200, ids: [2, 1] }))
      .mockResolvedValueOnce(Response.json({ code: 200, songs: [{ id: 3, name: '其他歌曲' }] }))
    await expect(accountCommand(neteaseAccountFeed, 'F6').read(context(sessionFetch))).rejects.toThrow('outside the requested likes')
  })

  it('rejects guest success and an actor change during the read', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 200, account: null, profile: null }))
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json({ code: 200, ids: [] }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { total: 0, list: [] } }))
      .mockResolvedValueOnce(Response.json({ code: 200, account: { id: 43 }, profile: { userId: 43 } }))
    const { read } = accountCommand(neteaseAccountFeed, 'F6')
    await expect(read(context(sessionFetch))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(1)
    await expect(read(context(sessionFetch))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('rejects play metadata from a different song', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json({ code: 200, ids: [] }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { total: 1, list: [
        { resourceId: '2', resourceType: 'SONG', playTime: 1700000000000, data: { id: 1, name: '第一首' } },
      ] } }))
    await expect(accountCommand(neteaseAccountFeed, 'F6').read(context(sessionFetch))).rejects.toThrow('different played track')
  })

  it('searches songs and opens metadata for the exact result URL', async () => {
    const search = neteaseAccountFeed.search?.command
    const detail = neteaseAccountFeed.detail?.command
    if (search?.driver !== 'local' || detail?.driver !== 'local') throw new Error('Missing NetEase song reader')
    const song = { id: 1, name: '第一首', artists: [{ name: '歌手' }], album: { name: '专辑' } }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 200, result: { songs: [song] } }))
      .mockResolvedValueOnce(Response.json({ code: 200, songs: [song] }))
      .mockResolvedValueOnce(Response.json({ code: 200, songs: [{ ...song, id: 2 }] }))
    const args = { page: null, fetch }
    const item = { id: '1', title: '第一首', url: 'https://music.163.com/song?id=1', summary: '歌手 · 专辑' }
    await expect(search.read({ ...args, args: { input: '第一首' } })).resolves.toEqual([item])
    expect(new URL(requestUrl(fetch.mock.calls[0]?.[0])).searchParams.get('s')).toBe('第一首')
    await expect(detail.read({ ...args, args: { input: item.url } })).resolves.toEqual([{ ...item, content: '第一首\n歌手 · 专辑' }])
    await expect(detail.read({ ...args, args: { input: item.url } })).rejects.toThrow('different track')
  })
})

describe('Miyoushe signed-in web community', () => {
  const profile = { retcode: 0, data: { user_info: { uid: '123' } } }
  const posts = { retcode: 0, data: { list: [{ post: {
    post_id: '42', subject: '关注内容', game_id: 10, created_at: 1700000000,
  } }] } }

  it('uses the current account’s followed timeline and rejects anonymous responses', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(posts))
      .mockResolvedValueOnce(Response.json({ retcode: -100, data: null }))
    const { read } = accountCommand(miyousheAccountFeed, 'F2')
    await expect(read(context(sessionFetch))).resolves.toMatchObject([
      { id: '42', title: '关注内容', url: 'https://www.miyoushe.com/planet/article/42' },
    ])
    expect(sessionFetch.mock.calls[0]?.[0]).toBe('https://bbs-api.miyoushe.com/painter/wapi/timeline/list?gids=2&size=20&offset=')
    await expect(read(context(sessionFetch))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads the signed-in actor’s favorites and app browsing history with independent event IDs', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(profile)).mockResolvedValueOnce(Response.json(posts))
      .mockResolvedValueOnce(Response.json({ retcode: 0, data: { status: true, list: [
        { id: { item_id: '42', item_type: 'post' }, post: posts.data.list[0], view_at: 1700000005 },
        { id: { item_id: '43', item_type: 'instant' }, instant: { instant: { id: '43', content: '一条动态' } }, view_at: 1700000000000 },
      ] } }))
      .mockResolvedValueOnce(Response.json(profile))
    const command = accountCommand(miyousheAccountFeed, 'F6')
    const verify = command.authPage?.verifyActor
    if (!verify) throw new Error('Missing Miyoushe actor check')
    const evaluate = vi.fn().mockResolvedValueOnce({ code: -100 }).mockResolvedValueOnce({ code: 0, uid: '123' })
    await expect(verify(feedPageFixture({ evaluate }))).resolves.toBeNull()
    await expect(verify(feedPageFixture({ evaluate }))).resolves.toBe('123')
    await expect(command.read(context(sessionFetch))).resolves.toMatchObject([
      { id: '42' },
      { id: 'view:post:42:1700000005', url: 'https://www.miyoushe.com/planet/article/42', publishedAt: '2023-11-14T22:13:25.000Z' },
      { id: 'view:instant:43:1700000000000', content: '一条动态', publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url))).toEqual([
      'https://bbs-api.miyoushe.com/user/wapi/getUserFullInfo',
      'https://bbs-api.miyoushe.com/post/wapi/userFavouritePost?size=20&uid=123&offset=',
      'https://bbs-api.miyoushe.com/painter/api/history/list?offset=',
      'https://bbs-api.miyoushe.com/user/wapi/getUserFullInfo',
    ])
  })

  it('rejects an account change even when both lists report success', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(profile)).mockResolvedValueOnce(Response.json(posts))
      .mockResolvedValueOnce(Response.json({ retcode: 0, data: { status: false, list: [] } }))
      .mockResolvedValueOnce(Response.json({ retcode: 0, data: { user_info: { uid: '456' } } }))
    await expect(accountCommand(miyousheAccountFeed, 'F6').read(context(sessionFetch))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('opens the exact official public article returned by native search', async () => {
    const search = miyousheAccountFeed.search?.command
    const detail = miyousheAccountFeed.detail?.command
    if (search?.driver !== 'local' || detail?.driver !== 'local') throw new Error('Missing Miyoushe post reader')
    const article = { ...posts.data.list[0]?.post, post_id: '42', game_id: 10, subject: '社区帖子', content: '<p>完整正文</p>' }
    const url = 'https://www.miyoushe.com/planet/article/42'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ retcode: 0, data: { list: [{ post: article }] } }))
      .mockResolvedValueOnce(Response.json({ retcode: 0, data: { post: { post: article } } }))
      .mockResolvedValueOnce(Response.json({ retcode: 0, data: { post: { post: { ...article, game_id: 2 } } } }))
    await expect(search.read({ page: null, fetch, args: { input: '社区' } })).resolves.toMatchObject([{ id: '42', url }])
    await expect(detail.read({ page: null, fetch, args: { input: url } })).resolves.toMatchObject([{ id: '42', url, content: '<p>完整正文</p>' }])
    expect(new URL(requestUrl(fetch.mock.calls[1]?.[0])).searchParams.get('gids')).toBe('10')
    await expect(detail.read({ page: null, fetch, args: { input: url } })).rejects.toThrow('different article')
  })
})
