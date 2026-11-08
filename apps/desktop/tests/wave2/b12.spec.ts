import { feedPageFixture } from '../feed-page-fixture.ts'
import type { IPage } from '@jackwener/opencli/types'
import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b12.ts'

const publishedAt = '2023-11-14T22:13:20.000Z'

function local(sourceName: string, flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow}`)
  return command
}

function page(fetchJson: IPage['fetchJson']): IPage {
  return feedPageFixture({ goto: vi.fn(async () => undefined), fetchJson })
}

describe('wave 2 group b12 desktop feeds', () => {
  it('registers the session commands', () => {
    expect(feeds.map(source => `${source.sourceName}:${Object.keys(source.commands).join(',')}`)).toEqual([
      '前程无忧51job:F1,F5',
      '幕布:F5',
      '1688:F1',
      '大众点评:F1,F3',
      'Booking.com:F1',
      '酷安:F1,F2,F3,F4,F5',
      '米游社:F2,F6',
    ])
  })

  it('reads Coolapk posts and drops cards', async () => {
    const command = local('酷安', 'F4')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ data: [
      { id: 74847021, entityType: 'feed', message: ' <b>白菜价</b> ', url: '/feed/74847021', dateline: 1_700_000_000 },
      { id: 2, entityType: 'card', title: '卡片', url: '/feed/2' },
      { id: 3, entityType: 'feed', title: '外链', url: 'https://example.com/feed/3' },
      { title: 'Missing id', url: '/feed/4' },
    ] }))
    expect(await command.read({ page: null, args: {}, fetch })).toEqual([
      { id: '74847021', title: '白菜价', url: 'https://www.coolapk.com/feed/74847021', publishedAt },
    ])
    const request = new Request(fetch.mock.calls[0]![0], fetch.mock.calls[0]![1])
    expect(request.url).toContain('/v6/page/dataList')
    expect(request.headers.get('x-app-token')).toBeTruthy()
    await expect(command.read({ page: null, args: {}, fetch: async () => new Response('', { status: 503 }) })).rejects.toThrow('Coolapk feed returned HTTP 503')
    await expect(command.read({ page: null, args: {}, fetch: async () => new Response('nope', { status: 200 }) })).rejects.toThrow('Invalid Coolapk feed')
    await expect(command.read({ page: null, args: {}, fetch: async () => Response.json({ data: {} }) })).rejects.toThrow('Invalid Coolapk feed')
    await expect(command.read({ page: null, args: {}, fetch: async () => Response.json({ data: [] }) })).rejects.toThrow('Invalid Coolapk feed')
  })

  it('reads a Coolapk follow list for a selected account', async () => {
    const command = local('酷安', 'F2')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ data: [
      { fuid: 20957877, fusername: ' 大橙子 ', dateline: 1_700_000_000 },
      { fuid: 1, fusername: ' ' },
      { fusername: '缺少编号' },
    ] }))
    expect(await command.read({ page: null, args: { uid: '11373382' }, fetch })).toEqual([
      { id: '20957877', title: '大橙子', url: 'https://www.coolapk.com/u/20957877', publishedAt },
    ])
    const input = fetch.mock.calls[0]![0]
    expect(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).toContain('uid=11373382')
    expect(await command.read({ page: null, args: { uid: '11373382' }, fetch: async () => Response.json({ data: [] }) })).toEqual([])
    await expect(command.read({ page: null, args: { uid: '../x' }, fetch })).rejects.toThrow('Invalid Coolapk account')
    await expect(command.read({ page: null, args: { uid: '8' }, fetch: async () => Response.json({}) })).rejects.toThrow('Invalid Coolapk follows')
  })

  it('reads signed-in Miyoushe follows and favourites', async () => {
    const timeline = local('米游社', 'F2')
    const favourites = local('米游社', 'F6')
    const posts = { retcode: 0, data: { list: [
      { post: { post_id: '79328881', subject: '关注动态', game_id: 2, created_at: 1_700_000_000 } },
      { post: { post_id: '1', subject: '', game_id: 2 } },
    ] } }
    const fetchJson = vi.fn(async () => posts)
    expect(await timeline.read({ page: page(fetchJson), args: {}, fetch: globalThis.fetch })).toEqual([
      { id: '79328881', title: '关注动态', url: 'https://www.miyoushe.com/ys/article/79328881', publishedAt },
    ])
    await expect(timeline.read({ page: null, args: {}, fetch: globalThis.fetch })).rejects.toThrow('Miyoushe login is required')
    await expect(timeline.read({
      page: page(async () => ({ retcode: -100, message: '未登录' })), args: {}, fetch: globalThis.fetch,
    })).rejects.toThrow('Miyoushe login is required')
    await expect(timeline.read({
      page: page(async () => ({ retcode: -1, message: '系统异常' })), args: {}, fetch: globalThis.fetch,
    })).rejects.toThrow('Invalid Miyoushe feed')

    const favouriteJson = vi.fn(async (url: string) => url.includes('getUserFullInfo')
      ? { retcode: 0, data: { user_info: { uid: '75276550' } } }
      : posts)
    expect(await favourites.read({ page: page(favouriteJson), args: {}, fetch: globalThis.fetch })).toEqual([
      { id: '79328881', title: '关注动态', url: 'https://www.miyoushe.com/ys/article/79328881', publishedAt },
    ])
    expect(favouriteJson.mock.calls[1]?.[0]).toContain('uid=75276550')
    await expect(favourites.read({
      page: page(async () => ({ retcode: -100, message: '请重新登录' })), args: {}, fetch: globalThis.fetch,
    })).rejects.toThrow('Miyoushe login is required')
  })
})
