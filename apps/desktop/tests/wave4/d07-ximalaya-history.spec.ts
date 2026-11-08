import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { ximalayaHistoryCommand } from '../../src/feed-sources/wave4/d07-ximalaya-history.ts'
import { wave4D07Feeds } from '../../src/feed-sources/wave4/d07.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestHref(input: RequestInfo | URL | undefined): string | undefined {
  return typeof input === 'string' || input === undefined ? input : input instanceof URL ? input.href : input.url
}

function context(sessionFetch: typeof fetch, view?: string, cookies = vi.fn().mockResolvedValue([{ name: '1&_token', value: 'fixture' }])) {
  return { args: view ? { view } : {}, fetch: vi.fn<typeof fetch>(), sessionFetch, page: feedPageFixture({ getCookies: cookies }) }
}

describe('Ximalaya listening history', () => {
  it('registers both library views on the Ximalaya source', () => {
    const source = wave4D07Feeds.find(item => item.sourceName === '喜马拉雅')
    expect(source?.commands.F6?.inputChoices?.values).toEqual(['favorites', 'history'])
  })

  it('keeps favorites as the default view and reads history independently', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ret: 200, data: { tracksList: [{ trackId: 12, trackTitle: '收藏' }], hasMore: false } }))
      .mockResolvedValueOnce(Response.json({ ret: 200, data: {
        today: [{ childId: 12, childTitle: '收藏', startedAt: 1700000000000 }],
        yesterday: [{ childId: 13, childTitle: '节目' }], earlier: [],
      } }))
    await expect(ximalayaHistoryCommand.read(context(sessionFetch))).resolves.toEqual([
      { id: '12', title: '收藏', url: 'https://www.ximalaya.com/sound/12' },
    ])
    await expect(ximalayaHistoryCommand.read(context(sessionFetch, 'history'))).resolves.toEqual([
      { id: '12', title: '收藏', url: 'https://www.ximalaya.com/sound/12', summary: '收听历史', publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: '13', title: '节目', url: 'https://www.ximalaya.com/sound/13', summary: '收听历史' },
    ])
    expect(requestHref(sessionFetch.mock.calls[1]?.[0])).toBe('https://www.ximalaya.com/revision/track/history/listen?includeChannel=false&includeRadio=false')
  })

  it('rejects expired sessions and account changes', async () => {
    const cookies = vi.fn().mockResolvedValueOnce([{ name: '1&_token', value: 'first' }]).mockResolvedValueOnce([{ name: '1&_token', value: 'second' }])
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ ret: 200, data: { today: [] } }))
      .mockResolvedValueOnce(Response.json({ ret: 401, isNeedLogin: true }))
    await expect(ximalayaHistoryCommand.read(context(fetch, 'history', cookies))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(ximalayaHistoryCommand.read(context(fetch, 'history'))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('rejects malformed history rather than accepting it as an empty list', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ ret: 200, data: { today: [{ childId: 0 }] } }))
    await expect(ximalayaHistoryCommand.read(context(fetch, 'history'))).rejects.toThrow('Invalid Ximalaya history entry')
  })
})
