import { describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { feedPageFixture } from '../feed-page-fixture.ts'

import { wave4D12Feeds } from '../../src/feed-sources/wave4/d12.ts'
import type { FeedCommand } from '../../src/feed-descriptor.ts'

function reader(command: FeedCommand | undefined) {
  if (command?.driver !== 'local') throw new Error('Missing d12 feed reader')
  return command.read
}

const pixiv = wave4D12Feeds.find(source => source.sourceName === 'Pixiv')
const record = { id: '131785493', title: 'Illustration', createDate: '2025-06-20T15:17:00+00:00' }

describe('Pixiv', () => {
  it('reads overlapping followed illustration pages through the saved session', async () => {
    const read = reader(pixiv?.commands.F2)
    const newer = { ...record, id: '131785494', title: 'Another illustration' }
    const page = (isLastPage: boolean, illust: unknown[]) => Response.json({ error: false, body: {
      page: { isLastPage }, thumbnails: { illust },
    } })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(page(false, [record]))
      .mockResolvedValueOnce(page(false, [{ ...record, title: 'Duplicate' }, { isAdContainer: true }, newer]))
    const fetch = vi.fn()
    await expect(read({ args: {}, page: null, sessionFetch, fetch })).resolves.toEqual([
      { id: record.id, title: record.title, url: 'https://www.pixiv.net/artworks/131785493', publishedAt: record.createDate },
      { id: newer.id, title: newer.title, url: 'https://www.pixiv.net/artworks/131785494', publishedAt: newer.createDate },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://www.pixiv.net/ajax/follow_latest/illust?mode=all&p=1',
      'https://www.pixiv.net/ajax/follow_latest/illust?mode=all&p=2',
    ])
    expect(fetch).not.toHaveBeenCalled()
    await expect(read({ args: {}, page: null, sessionFetch: null, fetch })).rejects.toThrow('Platform sign-in required')
    sessionFetch.mockResolvedValueOnce(page(false, [record])).mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(read({ args: {}, page: null, sessionFetch, fetch })).rejects.toThrow('Platform sign-in required')
    sessionFetch.mockClear().mockResolvedValueOnce(page(true, []))
    await expect(read({ args: {}, page: null, sessionFetch, fetch })).resolves.toEqual([])
    expect(sessionFetch).toHaveBeenCalledTimes(1)
  })

  it('encodes native search input and rejects a mismatched detail ID', async () => {
    const search = reader(pixiv?.search?.command)
    const detail = reader(pixiv?.detail?.command)
    const fetch = vi.fn(async () => Response.json({ error: false, body: { illustManga: { data: [record, { isAdContainer: true }] } } }))
    await expect(search({ args: { query: '花/空' }, page: null, sessionFetch: null, fetch })).resolves.toHaveLength(1)
    expect(fetch).toHaveBeenCalledWith(
      new URL('https://www.pixiv.net/ajax/search/artworks/%E8%8A%B1%2F%E7%A9%BA?word=%E8%8A%B1%2F%E7%A9%BA&p=1&mode=safe'),
      { headers: { accept: 'application/json' } },
    )
    const article = async () => Response.json({ error: false, body: { ...record, description: 'Artist caption' } })
    await expect(detail({ args: { id: record.id }, page: null, sessionFetch: null, fetch: article })).resolves.toMatchObject([
      { id: record.id, content: 'Artist caption' },
    ])
    await expect(detail({ args: { id: '2' }, page: null, sessionFetch: null, fetch: article })).rejects.toThrow('different artwork')
  })

  it('uses the signed-in Pixiv page actor for the exact owner bookmark list', async () => {
    const command = pixiv?.commands.F6
    if (!command?.authPage) throw new Error('Missing Pixiv bookmark actor')
    expect(command.inputChoices?.values).toEqual(['favorites', 'history'])
    const probe = command.authPage
    const read = reader(command)
    const dom = new JSDOM('<script id="__NEXT_DATA__" type="application/json"></script>', {
      url: probe.url, runScripts: 'outside-only',
    })
    const state = dom.window.document.querySelector('#__NEXT_DATA__')
    if (!state) throw new Error('Missing Pixiv document fixture')
    const setActor = (isLoggedIn: boolean, id?: string) => {
      state.textContent = JSON.stringify({ props: { pageProps: {
        isLoggedIn, serverSerializedPreloadedState: JSON.stringify({ userData: { self: id ? { id } : null } }),
      } } })
    }
    let active = dom
    let historyHtml = ''
    const page = feedPageFixture({
      async goto(url: string) {
        if (active !== dom) active.window.close()
        active = url === probe.url ? dom : new JSDOM(historyHtml, { url, runScripts: 'outside-only' })
      },
      evaluate: vi.fn((fn: (...args: never[]) => unknown, ...args: unknown[]) =>
        active.window.eval(`(${fn.toString()})(...${JSON.stringify(args)})`)),
    })
    const fetch = vi.fn()
    const sessionFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ error: false, body: { works: [record] } }))
    try {
      setActor(false)
      await expect(probe.verifyActor(page)).resolves.toBeNull()
      await expect(read({ args: {}, page, sessionFetch, fetch })).rejects.toThrow('Platform sign-in required')
      expect(sessionFetch).not.toHaveBeenCalled()
      setActor(true, '8123456')
      const privateArtwork = { ...record, id: '394' }
      sessionFetch.mockResolvedValueOnce(Response.json({ error: false, body: { works: [record, privateArtwork] } }))
      await expect(read({ args: { view: 'favorites' }, page, sessionFetch, fetch })).resolves.toMatchObject([
        { id: record.id }, { id: privateArtwork.id },
      ])
      expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
        'https://www.pixiv.net/ajax/user/8123456/illusts/bookmarks?tag=&offset=0&limit=20&rest=show',
        'https://www.pixiv.net/ajax/user/8123456/illusts/bookmarks?tag=&offset=0&limit=20&rest=hide',
      ])
      sessionFetch.mockImplementationOnce(async () => {
        setActor(true, '8123457')
        return Response.json({ error: false, body: { works: [record] } })
      })
      await expect(read({ args: {}, page, sessionFetch, fetch })).rejects.toThrow('Platform sign-in required')
      expect(requestUrl(sessionFetch.mock.lastCall?.[0])).toMatch(/&rest=show$/)
      setActor(true, '8123456')
      sessionFetch.mockResolvedValueOnce(Response.json({ error: false, body: { works: [record] } }))
      await expect(read({ args: { view: 'private' }, page, sessionFetch, fetch })).resolves.toMatchObject([{ id: record.id }])
      expect(requestUrl(sessionFetch.mock.lastCall?.[0])).toMatch(/&rest=hide$/)
      historyHtml = '<title>Browsing History</title><div class="_history-items">'
        + '<a href="/en/artworks/391"><img alt="Viewed artwork"></a>'
        + '<a href="/artworks/394"></a>'
        + '<a aria-disabled="true" href="/artworks/392"><img alt="Unavailable artwork"></a>'
        + '<a href="https://example.test/artworks/393"><img alt="Foreign artwork"></a></div>'
      sessionFetch.mockResolvedValueOnce(Response.json({ error: false, body: { id: '394', title: 'Artwork with no visible caption' } }))
      await expect(read({ args: { view: 'history' }, page, sessionFetch, fetch })).resolves.toEqual([
        { id: '391', title: 'Viewed artwork', url: 'https://www.pixiv.net/artworks/391' },
        { id: '394', title: 'Artwork with no visible caption', url: 'https://www.pixiv.net/artworks/394' },
      ])
      expect(requestUrl(sessionFetch.mock.lastCall?.[0])).toBe('https://www.pixiv.net/ajax/illust/394')
      historyHtml = '<title>Browsing History</title><div class="_history-items"><span class="_history-item trial"></span></div>'
      await expect(read({ args: { view: 'history' }, page, sessionFetch, fetch })).rejects.toThrow('Premium browsing history is unavailable')
      await page.goto(probe.url)
      setActor(true)
      await expect(probe.verifyActor(page)).rejects.toThrow('Invalid Pixiv account identity')
    } finally {
      if (active !== dom) active.window.close()
      dom.window.close()
    }
  })
})

describe('Bahamut creator', () => {
  it('reads one account and refuses works attributed to another account', async () => {
    const read = reader(wave4D12Feeds.find(source => source.sourceName === 'Bahamut巴哈姆特')?.commands.F5)
    const fetch = vi.fn(async () => Response.json({ data: { list: [
      { userid: 'author1', csn: '100', title: 'Public artwork', ctime: '2026-08-29' },
    ] } }))
    await expect(read({ args: { account: 'Author1' }, page: null, sessionFetch: null, fetch })).resolves.toEqual([
      { id: '100', title: 'Public artwork', publishedAt: '2026-08-29', url: 'https://home.gamer.com.tw/artwork.php?sn=100' },
    ])
    expect(fetch).toHaveBeenCalledWith(new URL('https://api.gamer.com.tw/home/v2/creation_list.php?owner=author1&page=1&row=30'),
      { headers: { accept: 'application/json' } })
    await expect(read({ args: { account: 'author2' }, page: null, sessionFetch: null, fetch })).rejects.toThrow('Invalid Bahamut creation')
  })
})

describe('Hatena native subscriptions', () => {
  it('rejects off-origin or mislabeled alternate URLs before requesting them', async () => {
    for (const sourceName of ['Hatena Bookmark', 'Hatena Blog']) {
      const descriptor = wave4D12Feeds.find(source => source.sourceName === sourceName)
      const read = reader(descriptor?.commands.F2)
      const sessionFetch = vi.fn()
      const evaluate = vi.fn().mockResolvedValue({ location: descriptor?.origin, links: [
        'https://elsewhere.test/account/favorite.rss?key=secret',
        `${descriptor?.origin}/other?key=secret`,
      ] })
      const page = feedPageFixture({ evaluate })
      await expect(read({ args: {}, page, sessionFetch, fetch: vi.fn() })).rejects.toThrow('Hatena following feed unavailable')
      expect(sessionFetch).not.toHaveBeenCalled()
    }
  })

  it('follows only the native subscription feed discovered in the signed-in page', async () => {
    const descriptor = wave4D12Feeds.find(source => source.sourceName === 'Hatena Blog')
    const read = reader(descriptor?.commands.F2)
    const feedUrl = new URL('https://blog.hatena.ne.jp/-/antenna/account/feed?token=secret')
    const evaluate = vi.fn().mockResolvedValueOnce({
      location: 'https://blog.hatena.ne.jp/-/antenna', links: [feedUrl.href],
    })
    const page = feedPageFixture({ evaluate })
    const sessionFetch = vi.fn(async () => new Response('expired', { status: 401 }))
    await expect(read({ args: {}, page, sessionFetch, fetch: vi.fn() })).rejects.toThrow('Platform sign-in required')
    expect(sessionFetch).toHaveBeenCalledWith(feedUrl, { headers: { accept: 'application/atom+xml' } })
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
