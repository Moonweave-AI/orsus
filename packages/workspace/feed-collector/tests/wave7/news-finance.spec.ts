import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { newsFinanceDetailRoutes, newsFinanceInputs, newsFinanceRoutes } from '../../src/platform-batches/wave7/news-finance.ts'

// Public native page captured 2026-11-07; only its title, chart metadata and ten event cards are retained.
// https://www.jiqizhixin.com/awards/2021/events?source=rss
const body = readFileSync(new URL('./fixtures/jiqizhixin-2021-events.html', import.meta.url), 'utf8')
const canonical = 'https://www.jiqizhixin.com/awards/2021/events'
const adapter = newsFinanceInputs[0]?.[1]
if (!adapter?.readFixed) throw new Error('Missing Machine Intelligence native chart reader')
const read = adapter.readFixed
const url = adapter.resolve(canonical, 'F4')
if (!url) throw new Error('Missing selected native event chart')

describe('Machine Intelligence explicitly selected annual event chart', () => {
  it('reads all ten provider-selected events in their declared date order with complete native text', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(body))
    const items = await read(url, fetcher)
    expect(items).toHaveLength(10)
    expect(items[0]).toMatchObject({ id: 'awards:2021:events:1', url: canonical,
      title: '事件一：华为联合鹏城实验室开源2000亿参数中文预训练模型盘古α',
      summary: '2021 · 年度开源事件 TOP 10 · 2021年4月26日 · 按发生日期排列' })
    expect(items[0]?.content?.text).toContain('形成了国产自主可控的通用超大规模分布式训练基座及相关核心技术。')
    expect(items[9]?.content?.text).toContain('第二阶段使用回译的思想，通过大量的单语语料学习，增强模型的跨语言理解能力。')
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(url, expect.any(Object))
    const init = fetcher.mock.calls[0]?.[1]
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('referer')).toBe('https://www.jiqizhixin.com/')
    await expect(JSON.stringify(items.map(({ content: _content, ...item }) => item), null, 2) + '\n')
      .toMatchFileSnapshot('./expected/jiqizhixin-2021-chart.json')
  })

  it('requires the exact selected event chart and rejects another year, entity, host or flow', () => {
    expect(adapter.resolve(canonical + '?source=rss', 'F4')?.href).toBe(url.href)
    for (const input of ['', 'https://www.jiqizhixin.com/', canonical.replace('2021', '2026'),
      canonical.replace('events', 'institutions'), canonical + '#1', canonical + '?sort=hot',
      canonical.replace('www.jiqizhixin.com', 'www.jiqizhixin.com@outside.example')]) {
      expect(adapter.resolve(input, 'F4')).toBeUndefined()
    }
    expect(adapter.resolve(canonical, 'F1')).toBeUndefined()
  })

  it('rejects challenge pages, changed chart semantics, missing entries, malformed titles and network errors', async () => {
    for (const invalid of ['<title>请验证</title>', body.replace('以下十大事件以发生日期顺序排列', '最新消息'),
      body.replace('event-card-area__card', 'unrelated'), body.replace('事件十：', '最新消息：')]) {
      await expect(read(url, async () => new Response(invalid))).rejects.toThrow()
    }
    await expect(read(url, async () => new Response('', { status: 403 }))).rejects.toThrow('HTTP 403')
  })
})

describe('Tonghuashun native recommendations and exact article reader', () => {
  const feed = readFileSync(new URL('./fixtures/ths-recommendations.json', import.meta.url), 'utf8')
  const article = readFileSync(new URL('./fixtures/ths-article.json', import.meta.url), 'utf8')
  const route = newsFinanceRoutes[0]
  const detail = newsFinanceDetailRoutes[0]
  if (!route?.read || !detail) throw new Error('Missing Tonghuashun native readers')
  const nativeRead = route.read
  const collect = (fetcher: typeof fetch) => nativeRead.collect(fetcher)

  it('reads the actual native 推荐 page anonymously and preserves provider order and article identity', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(feed, { headers: { 'content-type': 'application/json' } }))
    const items = await collect(fetcher)
    expect(items).toHaveLength(8)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const input = fetcher.mock.calls[0]?.[0]
    if (input === undefined) throw new Error('Missing Tonghuashun native request')
    const target = new URL(input instanceof Request ? input.url : input)
    expect(target.origin).toBe('https://recommend.10jqka.com.cn')
    expect(target.pathname).toBe('/feed/api/v3/index')
    expect(target.searchParams.has('userid')).toBe(false)
    expect(fetcher.mock.calls[0]?.[1]?.credentials).toBeUndefined()
    await expect(JSON.stringify(items, null, 2) + '\n').toMatchFileSnapshot('./expected/ths-recommendations.json')
    const first = items[0]
    if (!first) throw new Error('Missing recommended article')
    expect(detail.resolve(first, 'F1')?.href).toBe('https://news.10jqka.com.cn/mobile_api/news/article/v1/encoded/e53651775604048964f')
    expect(detail.parse(article, first)).toEqual({ format: 'html', text: `<p>${first.summary?.split(' · ')[1]}</p>` })
    expect(detail.resolve({ ...first, url: 'https://outside.example/m681579184/' }, 'F1')).toBeUndefined()
    expect(detail.resolve({ ...first, id: '681579185' }, 'F1')).toBeUndefined()
    expect(() => detail.parse(article.replace('"seq":"681579184"', '"seq":"681579185"'), first)).toThrow('different')
    expect(() => detail.parse(article, { ...first, title: 'Different article' })).toThrow('different')
  })

  it('refuses provider errors, missing recommendations and mismatched article identities', async () => {
    for (const value of ['{"errorCode":1,"pageItems":[]}', '{"errorCode":0,"pageItems":[]}',
      feed.replace('"webrsid":"seq_681579184"', '"webrsid":"seq_681579185"')]) {
      await expect(collect(async () => Response.json(JSON.parse(value)))).rejects.toThrow()
    }
    await expect(collect(async () => new Response('<title>验证</title>'))).rejects.toThrow('Unreadable')
    await expect(collect(async () => new Response('', { status: 403 }))).rejects.toThrow('HTTP 403')
  })
})

describe('Tiger native curated homepage posts', () => {
  const feed = readFileSync(new URL('./fixtures/tiger-picked.json', import.meta.url), 'utf8')
  const body = readFileSync(new URL('./fixtures/tiger-post.json', import.meta.url), 'utf8')
  const route = newsFinanceRoutes.find(route => route.sourceName === '老虎社区')
  const detail = newsFinanceDetailRoutes.find(route => route.sourceName === '老虎社区')
  if (!route?.read || !detail) throw new Error('Missing Tiger native selected readers')
  const nativeRead = route.read
  const collect = (fetcher: typeof fetch) => nativeRead.collect(fetcher)

  it('reads native 精选 posts, deduplicates the native repeated page entries and preserves provider order', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(feed, { headers: { 'content-type': 'application/json' } }))
    const items = await collect(fetcher)
    expect(items).toHaveLength(15)
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://frontend-community.laohu8.com/v1/feed/picked?pageSize=20&pageCount=1&startFromId=0', expect.any(Object))
    expect(items.map(item => item.id).slice(0, 3)).toEqual(['608055382135952', '601481139393624', '603248898834600'])
    const post = items[1]
    if (!post) throw new Error('Missing native selected post')
    expect(detail.resolve(post, 'F1')?.href).toBe('https://frontend-community.laohu8.com/v3/tweet/info')
    expect(detail.postJson?.(post)).toBe('{"tweetId":"601481139393624"}')
    const content = detail.parse(body, post)
    expect(content?.format).toBe('html')
    expect(content?.text).toContain('They should not be interpreted as confirmed deployment data')
    expect(content?.text.length).toBeGreaterThan(post.summary?.length ?? 0)
    await expect(JSON.stringify({ items: items.map(({ summary: _summary, ...item }) => item),
      selected: { item: post, content } }, null, 2) + '\n').toMatchFileSnapshot('./expected/tiger-native-picked.json')
    expect(detail.resolve({ ...post, url: 'https://laohu8.com.evil.example/post/601481139393624' }, 'F1')).toBeUndefined()
    expect(() => detail.parse(body, { ...post, id: '603248898834600', url: 'https://laohu8.com/post/603248898834600' })).toThrow('different')
    for (const flow of ['F2', 'F6'] as const) {
      const previous = { ...post, title: post.title.slice(0, 25), url: 'https://www.laohu8.com/post/601481139393624' }
      expect(detail.resolve(previous, flow)?.href).toBe('https://frontend-community.laohu8.com/v3/tweet/info')
      expect(detail.postJson?.(previous)).toBe('{"tweetId":"601481139393624"}')
      expect(detail.parse(body, previous)).toEqual(content)
    }
  })

  it('rejects wrong cards, inaccessible posts and upstream failure without substituting hot or latest', async () => {
    await expect(collect(async () => Response.json({ status: '200', success: true, data: { list: [], bottom: false } }))).rejects.toThrow('no readable')
    await expect(collect(async () => Response.json(JSON.parse(feed.replace('"cardId":"TWEET.608055382135952"',
      '"cardId":"TWEET.601481139393624"'))))).rejects.toThrow('identity')
    const post = { id: '601481139393624', title: 'HIT-1 Beyond Product Description: What Deployment Evidence Matters?',
      url: 'https://laohu8.com/post/601481139393624' }
    expect(() => detail.parse(body.replace('"readableState":1', '"readableState":0'), post)).toThrow('inaccessible')
    expect(() => detail.parse(body.replace('"subscribersOnly":false', '"subscribersOnly":true'), post)).toThrow('inaccessible')
    await expect(collect(async () => new Response('', { status: 401 }))).rejects.toThrow('HTTP 401')
  })
})
