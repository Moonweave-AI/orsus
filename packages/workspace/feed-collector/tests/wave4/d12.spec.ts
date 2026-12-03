import { describe, expect, it, vi } from 'vitest'
import { wave4D12DetailRoutes, wave4D12Inputs, wave4D12Routes, wave4D12SearchRoutes } from '../../src/platform-batches/wave4/d12.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

describe('Daum News', () => {
  it('reads the mobile news tab’s site-wide Most Viewed News ranks and rejects another section', () => {
    const route = wave4D12Routes.find(entry => entry.sourceName === 'Daum News' && entry.flow === 'F4')
    if (!route?.parse) throw new Error('Missing Daum site-wide ranking')
    const parse = route.parse
    expect(route.url).toBe('https://m.daum.net/api/tiller/v2/m')
    expect(JSON.parse(route.postJson ?? '')).toEqual({
      boxes: ['news'], slotCodes: [7844], dataSetOptions: { useCache: 'false' },
    })
    const story = (id: string, index: number) => ({
      title: `Headline ${index}`, mobileLink: `https://v.daum.net/v/${id}?f=m`, contentUniqueKey: `hamny-${id}`,
      combineAdditionalInfo: { index },
    })
    const first = story('20261106192618342', 1)
    const second = story('20261106201807445', 2)
    const slot = (rows: unknown[], override = {}) => JSON.stringify({ status: { code: 200 }, body: { boxes: { news: [{
      code: 7844, type: 'MANY_VISIT_NEWS_TEXT', hidden: false, items: { op: { slotTitle: '많이 본 뉴스' } },
      feeds: { many_visit_news: JSON.stringify(rows) }, ...override,
    }] } } })
    expect(parse(slot([first, second]))).toEqual([
      { id: '20261106192618342', title: first.title, url: 'https://v.daum.net/v/20261106192618342', summary: 'Most Viewed News #1' },
      { id: '20261106201807445', title: second.title, url: 'https://v.daum.net/v/20261106201807445', summary: 'Most Viewed News #2' },
    ])
    expect(parse(slot([]))).toEqual([])
    expect(() => parse(slot([first], { type: 'ALGORITHM_TESLA' }))).toThrow('Invalid Daum Most Viewed News section')
    for (const invalid of [
      [second, first],
      [first, story('20261106192618342', 2)],
      [{ ...first, contentUniqueKey: second.contentUniqueKey }],
      [{ ...first, mobileLink: first.mobileLink.replace('v.daum.net', 'v.daum.net.example') }],
    ]) {
      expect(() => parse(slot(invalid))).toThrow('Invalid Daum Most Viewed News article or rank')
    }
  })

  it('selects the channel using a numeric ID and normalizes its canonical article', () => {
    const channel = wave4D12Inputs.get('Daum News')
    expect(channel?.resolve('21', 'F5')?.href).toBe('https://hades-cerberus.v.daum.net/charon/media_home_news_all/data?cpId=21&size=30')
    expect(channel?.resolve('21&cpId=22', 'F5')).toBeUndefined()
    expect(channel?.parse?.(JSON.stringify({ items: [
      { contentId: 'GrCfQbQ9Xz', pcLink: 'https://v.daum.net/v/20261106112124332', title: 'Publisher story', createDt: 1793931684300 },
    ], hasNext: true }))).toEqual([
      { id: '20261106112124332', title: 'Publisher story', url: 'https://v.daum.net/v/20261106112124332', publishedAt: '2026-11-06T02:21:24.300Z' },
    ])
    expect(() => channel?.parse?.('{"items":[{"pcLink":"https://elsewhere.test/v/20261106112124332","title":"Other"}]}')).toThrow()
  })

  it('preserves the selected publisher’s native article rank', async () => {
    const adapter = wave4D12Inputs.get('Daum News')
    const url = adapter?.resolve('21', 'F4')
    if (!url || !adapter?.readFixed) throw new Error('Missing Daum publisher ranking')
    expect(url.href).toBe('https://hades-cerberus.v.daum.net/charon/channel_home_ranking_latest/data?cpId=21&consumerId=media&size=5&hours=1')
    const article = { cpId: 21, index: 1, pv: 35298, pcLink: 'https://v.daum.net/v/20261106093928090', title: 'Most viewed' }
    const fetcher = vi.fn(async () => Response.json([article]))
    await expect(adapter.readFixed(url, fetcher)).resolves.toEqual([{
      id: '20261106093928090', url: article.pcLink, title: article.title, summary: 'Publisher ranking #1 · 35298 views',
    }])
    expect(fetcher).toHaveBeenCalledWith(url)
    for (const override of [{ cpId: 327 }, { index: 2 }, { pv: -1 }]) {
      await expect(adapter.readFixed(url, async () => Response.json([{ ...article, ...override }]))).rejects.toThrow('Invalid Daum publisher rank or identity')
    }
    await expect(adapter.readFixed(url, async () => Response.json([]))).resolves.toEqual([])
  })
})

function mobileRss(forum: string): string {
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Mobile01</title>
    <link>https://www.mobile01.com/</link><description>Topics</description><item>
    <title>標題</title><guid>legacy</guid><link>http://www.mobile01.com/topicdetail.php?f=${forum}&amp;t=7304979&amp;p=2</link>
    </item></channel></rss>`
}

describe('itch.io project developer logs', () => {
  it('reads the selected project feed and checks its entry paths', async () => {
    const adapter = wave4D12Inputs.get('itch.io')
    const project = 'https://tann.itch.io/slice-dice/'
    const url = adapter?.resolve(project, 'F2')
    expect(url?.href).toBe('https://tann.itch.io/slice-dice/devlog.rss')
    expect(adapter?.resolve(project, 'F5')).toBeUndefined()
    expect(adapter?.resolve(project.replace('itch.io', 'itch.io.evil.test'), 'F2')).toBeUndefined()
    expect(adapter?.resolve(`${project}?token=private`, 'F2')).toBeUndefined()
    if (!url || !adapter?.read) throw new Error('Missing itch.io developer log reader')
    const link = `${project}devlog/1755841/3312`
    const rss = `<rss version="2.0"><channel><title>Slice &amp; Dice</title><link>${project}</link>
      <description>Project developer logs</description><item><title>3.3.12</title><link>${link}</link>
      <description>Fixes and changes</description></item></channel></rss>`
    const get = vi.fn(async () => rss)
    await expect(adapter.read(url, get)).resolves.toEqual([
      { id: link, title: '3.3.12', url: link, summary: 'Fixes and changes', mediaType: 'article', sourceName: 'Slice & Dice' },
    ])
    expect(get).toHaveBeenCalledWith(url)
    await expect(adapter.read(url, async () => rss.replaceAll('/slice-dice/devlog/', '/different-game/devlog/')))
      .rejects.toThrow('Invalid itch.io developer log identity')
  })

  it('reads the matching developer post and excludes community replies', async () => {
    const detail = wave4D12DetailRoutes.find(route => route.sourceName === 'itch.io')
    const project = new URL('https://tann.itch.io/slice-dice/')
    const link = new URL('devlog/1755841/3312', project).href
    const item = { id: link, title: '3.3.12', url: link }
    if (!detail?.instance || !detail.read) throw new Error('Missing itch.io developer post reader')
    const url = detail.resolve(item, 'F2', project)
    if (!url) throw new Error('Missing itch.io developer post URL')
    expect(detail.resolve(item, 'F2', new URL('/another-project', project))).toBeUndefined()
    expect(detail.resolve(item, 'F2', new URL('https://kenney.itch.io/kenney-game-assets'))).toBeUndefined()
    expect(detail.resolve(item, 'F5', project)).toBeUndefined()
    const html = `<html><head><link rel="amphtml" href="https://itch.io/devlog/1755841/3312.amp"></head><body>
      <div class="game_devlog_post_page"><div class="primary_column"><div class="post_body">Project update<p hidden>Hidden</p></div>
      <div class="post_content"><div class="post_body">Reply from another user</div></div></div></div></body></html>`
    await expect(detail.read(url, async () => html, item)).resolves.toEqual({ text: 'Project update', format: 'text' })
    await expect(detail.read(url, async () => html.replace('1755841', '1755842'), item)).resolves.toBeUndefined()
  })
})

describe('Brunchstory writer RSS', () => {
  it('uses the selected profile’s advertised feed and keeps the writer identity', async () => {
    const reader = wave4D12Inputs.get('Kakao Brunchstory')
    const profile = 'https://brunch.co.kr/@essaytowin'
    const url = reader?.resolve(profile, 'F2')
    if (!url || !reader?.readFixed) throw new Error('Missing Brunchstory writer reader')
    expect(reader.resolve(profile.replace('brunch.co.kr', 'example.com'), 'F2')).toBeUndefined()
    const feed = 'https://brunch.co.kr/rss/@@7HEL'
    expect(reader.resolve('https://brunch.co.kr/@@7HEL', 'F2')?.href).toBe(feed)
    const article = 'https://brunch.co.kr/@@7HEL/561'
    const html = `<link rel="canonical" href="${profile}"><link rel="alternate" type="application/rss+xml" href="${feed}">`
    const rss = `<rss version="2.0"><channel><title>Writer</title><link>${profile}</link><description>Writer RSS</description>
      <item><title>Article</title><link>${article}</link></item></channel></rss>`
    const fetcher = vi.fn<typeof globalThis.fetch>(async input => new Response(requestUrl(input) === profile ? html : rss))
    await expect(reader.readFixed(url, fetcher)).resolves.toEqual([
      { id: article, title: 'Article', url: article, mediaType: 'article', sourceName: 'Writer' },
    ])
    expect(fetcher.mock.calls.map(([target]) => requestUrl(target))).toEqual([profile, feed])
    await expect(reader.readFixed(url, async input => new Response(requestUrl(input) === profile ? html : rss.replace('@@7HEL', '@@ecZ8'))))
      .rejects.toThrow('Invalid Brunchstory article identity')
    await expect(reader.readFixed(url, async () => new Response(html.replace(feed, 'https://example.com/rss/@@7HEL'))))
      .rejects.toThrow('Missing Brunchstory writer RSS')
  })
})

describe('Steam game announcements', () => {
  it('uses the selected store game and rejects announcements from a different app', async () => {
    const adapter = wave4D12Inputs.get('Steam')
    const url = adapter?.resolve('https://store.steampowered.com/app/730/CounterStrike_2/', 'F2')
    expect(url?.href).toBe('https://store.steampowered.com/feeds/news/app/730/')
    expect(adapter?.resolve('https://store.steampowered.com/app/730/', 'F3')).toBeUndefined()
    expect(adapter?.resolve('https://store.steampowered.com.evil.test/app/730/', 'F2')).toBeUndefined()
    if (!url || !adapter?.readFixed) throw new Error('Missing Steam announcement reader')
    const link = 'https://store.steampowered.com/news/app/730/view/694277000588690211'
    const rss = `<rss version="2.0"><channel><title>730 RSS Feed</title><link>https://store.steampowered.com/</link>
      <description>Game announcements</description><item><title>Counter-Strike 2 Update</title>
      <description>&lt;p&gt;Update notes&lt;/p&gt;</description><link>${link}</link><guid>${link}</guid>
      </item></channel></rss>`
    const fetcher = vi.fn(async () => new Response(rss))
    await expect(adapter.readFixed(url, fetcher)).resolves.toEqual([
      { id: link, title: 'Counter-Strike 2 Update', url: link, summary: 'Update notes', excerpt: 'Update notes', mediaType: 'article', sourceName: '730 RSS Feed' },
    ])
    expect(fetcher).toHaveBeenCalledWith(url)
    await expect(adapter.readFixed(url, async () => new Response(rss.replaceAll('/app/730/view', '/app/570/view'))))
      .rejects.toThrow('Invalid Steam announcement identity')
  })
})

describe('Mobile01 publisher RSS', () => {
  it('reads native hot topics and rejects unrelated links', () => {
    const hot = wave4D12Routes.find(route => route.sourceName === 'Mobile01')
    expect(hot?.url).toBe('https://www.mobile01.com/rss/hottopics.xml')
    expect(hot?.parse?.(mobileRss('37'))).toEqual([
      { id: '7304979', title: '標題', url: 'https://www.mobile01.com/topicdetail.php?f=37&t=7304979', mediaType: 'article', sourceName: 'Mobile01' },
    ])
    expect(() => hot?.parse?.(mobileRss('37').replaceAll('www.mobile01.com', 'evil.test'))).toThrow()
  })

  it('keeps the requested board separate from other forums', async () => {
    const adapter = wave4D12Inputs.get('Mobile01')
    const board = adapter?.resolve('37', 'F3')
    expect(board?.href).toBe('https://www.mobile01.com/rss/topiclist37.xml')
    expect(adapter?.resolve('037', 'F3')).toBeUndefined()
    if (!board || !adapter?.readFixed) throw new Error('Missing Mobile01 board reader')
    const fetcher = vi.fn(async () => new Response(mobileRss('37')))
    await expect(adapter.readFixed(board, fetcher)).resolves.toHaveLength(1)
    expect(fetcher).toHaveBeenCalledWith(board)
    await expect(adapter.readFixed(board, async () => new Response(mobileRss('38')))).rejects.toThrow('Invalid Mobile01 forum')
  })
})

describe('Kaskus public threads', () => {
  it('uses the platform’s site-wide search and retains genuine empty results', () => {
    const search = wave4D12SearchRoutes.find(route => route.sourceName === 'Kaskus')
    if (!search) throw new Error('Missing Kaskus search')
    const url = search.resolve('Ferrari & Scuderia')
    expect(url.origin + url.pathname).toBe('https://www.kaskus.co.id/api/search/threads')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      page: '1', searchterm: 'Ferrari & Scuderia', limit: '5', order: 'desc', content_safety: 'safe',
    })
    expect(search.parse('{"data":[],"meta":{"pagination":{"page":1,"limit":5,"total":0}}}')).toEqual([])
    expect(() => search.parse('{"data":[],"meta":{"page":1}}')).toThrow('Invalid Kaskus thread page')
  })

  it('reads the provider’s Hot Thread tab and rejects unranked pages', () => {
    const hot = wave4D12Routes.find(route => route.sourceName === 'Kaskus')
    expect(hot?.url).toBe('https://www.kaskus.co.id/api/hot-threads?limit=5')
    const row = { id: '6aade8a17ccc3ee4930b5fd3', title: 'Hot thread', slug: 'hot-thread' }
    const meta = { cursor: 'first-page-cursor' }
    expect(hot?.parse?.(JSON.stringify({ data: [{ ...row, hot_thread_data: { description: '' } }], meta }))).toEqual([
      { id: row.id, title: row.title, url: 'https://www.kaskus.co.id/thread/6aade8a17ccc3ee4930b5fd3/hot-thread' },
    ])
    expect(() => hot?.parse?.(JSON.stringify({ data: [row], meta }))).toThrow('Invalid Kaskus thread or selection')
  })

  it('keeps selected communities and original authors separate', async () => {
    const adapter = wave4D12Inputs.get('Kaskus')
    const forum = adapter?.resolve('21', 'F3')
    const author = adapter?.resolve('11885550', 'F5')
    expect(forum?.href).toBe('https://www.kaskus.co.id/api/communities/21/threads?limit=20&page=1')
    expect(author?.href).toBe('https://www.kaskus.co.id/api/users/11885550/threads?limit=5&page=1')
    expect(adapter?.resolve('21?limit=1000', 'F3')).toBeUndefined()
    if (!forum || !author || !adapter?.readFixed) throw new Error('Missing Kaskus reader')
    const page = {
      data: [{
        id: '6aade8a17ccc3ee4930b5fd3', title: 'Original thread', slug: 'original-thread', dateline: 1789782177,
        community: { id: '21' }, thread_starter: { id: '11885550' }, last_post: { user: { id: '9999' } },
        content: 'Thread body outside collection scope',
      }],
      meta: { page: 1 },
    }
    const expected = [{
      id: '6aade8a17ccc3ee4930b5fd3', title: 'Original thread',
      url: 'https://www.kaskus.co.id/thread/6aade8a17ccc3ee4930b5fd3/original-thread', publishedAt: '2026-09-19T01:42:57.000Z',
    }]
    const fetcher = vi.fn(async () => Response.json(page))
    await expect(adapter.readFixed(forum, fetcher)).resolves.toEqual(expected)
    await expect(adapter.readFixed(author, fetcher)).resolves.toEqual(expected)
    expect(fetcher.mock.calls).toEqual([[forum], [author]])
    const anotherAuthor = adapter.resolve('9999', 'F5')
    if (!anotherAuthor) throw new Error('Missing second author URL')
    await expect(adapter.readFixed(anotherAuthor, fetcher)).rejects.toThrow('Invalid Kaskus thread or selection')
  })
})
