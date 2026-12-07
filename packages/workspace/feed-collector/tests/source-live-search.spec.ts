/** Unit tests for keyless per-source live search, URL normalization, placeholder excerpt filtering, and source-scoped mode: 'all'. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedCatalog } from '../src/catalog.ts'
import FeedController from '../src/index.ts'
import { buildExcerpt, enrichFeedItem, safeMediaUrl } from '../src/media-extract.ts'
import { PublicWebSearch } from '../src/public-web-search.ts'
import {
  decodeHexAndUnicodeEscapes, queryBilibili, queryBingRss, queryDuckDuckGoLite, queryReddit,
  queryWikipedia, queryYahooWeb, resolveSourceDomain, searchSiteLive, searchSourceLive,
} from '../src/source-live-search.ts'
import {
  queryAppleMusic, queryApplePodcasts, queryBangumi, queryCratesIo, queryCrossref, queryDblp,
  queryDockerHub, queryHuggingFace, queryJuejin, queryMastodonPublic, queryMyAnimeList, queryNpm,
  queryOpenAlex, queryOpenReview, queryPackagist, queryPyPiExact, queryRubyGems, querySteam,
  queryToutiao, queryWeRead, queryWeibo, queryYouTube,
} from '../src/platform-live-search.ts'
import type { FeedSourceId } from '../src/types.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('media URL normalization and placeholder excerpt filtering', () => {
  it('normalizes protocol-relative URLs and upgrades known media CDN HTTP thumbnails to HTTPS', () => {
    expect(safeMediaUrl('//i0.hdslb.com/bfs/archive/abc123.jpg')).toBe('https://i0.hdslb.com/bfs/archive/abc123.jpg')
    expect(safeMediaUrl('http://i0.hdslb.com/bfs/archive/abc123.jpg')).toBe('https://i0.hdslb.com/bfs/archive/abc123.jpg')
    expect(safeMediaUrl('http://wx1.sinaimg.cn/large/test.jpg')).toBe('https://wx1.sinaimg.cn/large/test.jpg')
    expect(safeMediaUrl('http://pic1.zhimg.com/v2-demo.png')).toBe('https://pic1.zhimg.com/v2-demo.png')
    expect(safeMediaUrl('http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')
  })

  it('strips meaningless placeholder excerpts such as "-" and "暂无简介"', () => {
    for (const placeholder of ['-', '---', '—', '·', 'null', 'undefined', 'N/A', '暂无简介', '无简介']) {
      expect(buildExcerpt(placeholder)).toBeUndefined()
    }
    const enriched = enrichFeedItem({
      id: 'bili-1',
      title: 'Bilibili Demo',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      coverUrl: '//i0.hdslb.com/bfs/archive/demo.jpg',
      summary: '-',
      excerpt: ' - ',
    }, { sourceName: 'Bilibili' })
    expect(enriched.coverUrl).toBe('https://i0.hdslb.com/bfs/archive/demo.jpg')
    expect(enriched.excerpt).toBeUndefined()
    expect(enriched.mediaType).toBe('video')
  })
})

describe('PublicWebSearch acceptedPage query parameter handling', () => {
  it('allows safe content query parameters like ?id= while rejecting credential-bearing ?token= URLs', async () => {
    const row = feedCatalog.find(entry => entry.name === 'BBC')!
    const source = brandString<FeedSourceId>(row.id)
    const search = vi.fn(async () => ({
      sources: [
        { url: 'https://www.bbc.com/news/articles/abc123?id=42&utm_source=feed', title: 'Climate update', snippet: 'Details on climate update.' },
        { url: 'https://www.bbc.com/news/articles/secret?token=abc', title: 'Climate update private', snippet: 'Should be rejected.' },
      ],
      truncated: false,
    }))
    const webSearch = new PublicWebSearch({ fetch: vi.fn() }, { maxBytes: 16_384, maxItems: 10, timeoutMs: 2_000 }, ['bing'])
    const result = await webSearch.search({ search }, 'BBC', { source, query: 'climate update', mode: 'web' }, new AbortController().signal)
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.item.url).toBe('https://www.bbc.com/news/articles/abc123?id=42')
  })
})

describe('keyless per-source live search adapters', () => {
  it('searches Bilibili with buvid3 retry, strips highlight tags, normalizes covers, and omits lone "-" descriptions', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('blocked', { status: 412 }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { b_3: 'buvid3-fixture-token' } }))
      .mockResolvedValueOnce(Response.json({
        code: 0,
        data: {
          result: [
            {
              bvid: 'BV1Ab411c7mD',
              title: '<em class="keyword">TypeScript</em> 实战教程',
              pic: '//i0.hdslb.com/bfs/archive/ts-cover.jpg',
              author: '技术UP主',
              duration: '12:34',
              play: 25400,
              pubdate: 1733011200,
              description: '-',
              tag: 'TypeScript,前端',
            },
          ],
        },
      }))
    const record = await queryBilibili(fetchMock, 'TypeScript', 10, new AbortController().signal)
    expect(record).not.toBeNull()
    expect(record?.sourceName).toBe('Bilibili')
    expect(record?.items).toHaveLength(1)
    const first = record?.items[0]
    expect(first?.title).toBe('TypeScript 实战教程')
    expect(first?.coverUrl).toBe('https://i0.hdslb.com/bfs/archive/ts-cover.jpg')
    expect(first?.url).toBe('https://www.bilibili.com/video/BV1Ab411c7mD')
    expect(first?.durationText).toBe('12:34')
    expect(first?.mediaType).toBe('video')
    expect(first?.excerpt).toBe('2.5万 播放')
    expect(first?.excerpt).not.toBe('-')
  })

  it('falls back cleanly to site-scoped search when Bilibili returns v_voucher risk challenge', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('api.bilibili.com/x/frontend/finger/spi')) {
        return Response.json({ code: 0, data: { b_3: 'b3-tok', b_4: 'b4-tok' } })
      }
      if (url.includes('api.bilibili.com/x/web-interface/search/type')) {
        return Response.json({ code: 0, data: { v_voucher: 'voucher_challenge_token', result: [] } })
      }
      return new Response('', { status: 404 })
    })
    const web = {
      search: vi.fn(async () => ({
        sources: [{
          url: 'https://www.bilibili.com/video/BV1AgentHarness',
          title: 'Agent Harness 架构深度解析',
          snippet: '全面讲解 Agent Harness 设计与落地实践',
        }],
        truncated: false,
      })),
    }
    const { record } = await searchSourceLive({
      sourceId: brandString<FeedSourceId>('bilibili'),
      sourceName: 'Bilibili',
      query: 'agent harness',
      limit: 5,
      signal: new AbortController().signal,
      timeoutMs: 5_000,
      web,
      fetchImpl: fetchMock,
    })
    expect(record).not.toBeNull()
    expect(record?.items).toHaveLength(1)
    expect(record?.items[0]?.url).toBe('https://www.bilibili.com/video/BV1AgentHarness')
    expect(web.search).toHaveBeenCalledWith(expect.objectContaining({ query: 'site:bilibili.com agent harness' }), expect.any(AbortSignal))
  })

  it('searches Reddit and Wikipedia keyless public JSON APIs', async () => {
    const redditFetch = vi.fn<typeof fetch>(async () => Response.json({
      data: {
        children: [{
          data: {
            id: 'abc123',
            title: 'Rust async internals',
            permalink: '/r/rust/comments/abc123/rust_async_internals/',
            author: 'ferris',
            subreddit_name_prefixed: 'r/rust',
            created_utc: 1733011200,
            selftext: 'Deep dive into Pin and Future polling.',
            thumbnail: 'https://b.thumbs.redditmedia.com/sample.jpg',
          },
        }],
      },
    }))
    const reddit = await queryReddit(redditFetch, 'rust async', 5, new AbortController().signal)
    expect(reddit?.items[0]).toMatchObject({
      title: 'Rust async internals',
      author: 'ferris',
      coverUrl: 'https://b.thumbs.redditmedia.com/sample.jpg',
      sourceName: 'Reddit',
    })

    const wikiFetch = vi.fn<typeof fetch>(async () => Response.json({
      query: {
        pages: {
          '101': {
            pageid: 101,
            title: '人工智能',
            fullurl: 'https://zh.wikipedia.org/wiki/%E4%BA%BA%E5%B7%A5%E6%99%BA%E8%83%BD',
            thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/ai.png' },
            extract: '人工智能是研究用于模拟和延伸人类智能的理论与技术。',
          },
        },
      },
    }))
    const wiki = await queryWikipedia(wikiFetch, '人工智能', 5, new AbortController().signal)
    expect(wiki?.items[0]).toMatchObject({
      title: '人工智能',
      coverUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/ai.png',
      sourceName: '维基百科',
    })
  })

  it('resolves catalog source domains and searches any source via Yahoo, 360Search, and Google News RSS while rejecting bare homepages', async () => {
    expect(resolveSourceDomain('知乎')).toBe('zhihu.com')
    expect(resolveSourceDomain('小红书')).toBe('xiaohongshu.com')
    expect(resolveSourceDomain('微信公众号订阅')).toBe('mp.weixin.qq.com')
    expect(resolveSourceDomain('YouTube')).toBe('youtube.com')
    expect(resolveSourceDomain('少数派')).toBe('sspai.com')
    expect(resolveSourceDomain('V2EX')).toBe('v2ex.com')

    const yahooHtml = `
      <div class="dd algo algo-sr">
        <a href="https://r.search.yahoo.com/_ylt=abc/RU=https%3A%2F%2Fwww.zhihu.com%2F/RK=2/RS=xyz"><h3>知乎首页</h3></a>
        <div class="compText">知乎主页</div>
      </div>
      <div class="dd algo algo-sr">
        <a href="https://r.search.yahoo.com/_ylt=abc/RU=https%3A%2F%2Fwww.zhihu.com%2Fquestion%2F12345678/RK=2/RS=xyz"><h3>如何构建高质量 Agent 架构 - 知乎</h3></a>
        <div class="compText">系统梳理多智能体编排与工具调用最佳实践。</div>
      </div>
      <div class="dd algo algo-sr">
        <a href="https://r.search.yahoo.com/_ylt=abc/RU=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FIntelligent_agent/RK=2/RS=xyz"><h3>Off-domain Wiki</h3></a>
      </div>
    `

    const so360Html = `
      <ul>
        <li class="res-list">
          <h3><a data-mdurl="https://zhuanlan.zhihu.com/p/998877" href="https://www.so.com/link?m=abc">多智能体 Agent 上下文架构实践 - 知乎专栏</a></h3>
          <p class="res-desc">知乎专栏深度拆解 Agent 架构与上下文工程。</p>
        </li>
        <li class="res-list">
          <h3><a data-mdurl="https://www.ibm.com/ai" href="https://www.ibm.com/ai">Off-domain IBM</a></h3>
        </li>
      </ul>
    `

    const googleNewsXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>Google News</title>
        <item>
          <title>What are AI agents? - IBM</title>
          <link>https://news.google.com/rss/articles/CBMiIbmOffDomain</link>
          <description>Off-domain Google News entry.</description>
          <pubDate>Mon, 01 Dec 2026 08:00:00 GMT</pubDate>
          <source url="https://www.ibm.com">IBM</source>
        </item>
      </channel></rss>`

    const fetchMock = vi.fn<typeof fetch>(async (target) => {
      const url = typeof target === 'string' ? target : target instanceof URL ? target.href : target.url
      if (url.startsWith('https://search.yahoo.com/search')) {
        return new Response(yahooHtml, { status: 200, headers: { 'content-type': 'text/html' } })
      }
      if (url.startsWith('https://www.so.com/s')) {
        return new Response(so360Html, { status: 200, headers: { 'content-type': 'text/html', 'set-cookie': 'QiHooGUID=abc123; Path=/' } })
      }
      if (url.startsWith('https://news.google.com/rss/search')) {
        return new Response(googleNewsXml, { status: 200, headers: { 'content-type': 'application/rss+xml' } })
      }
      return new Response('', { status: 404 })
    })

    const siteResult = await searchSiteLive({
      sourceName: '知乎',
      domain: 'zhihu.com',
      query: 'Agent 架构',
      limit: 10,
      signal: new AbortController().signal,
      timeoutMs: 3000,
      fetchImpl: fetchMock,
    })
    expect(siteResult.items).toHaveLength(2)
    expect(siteResult.items[0]).toMatchObject({
      title: '如何构建高质量 Agent 架构 - 知乎',
      url: 'https://www.zhihu.com/question/12345678',
      sourceName: '知乎',
    })
    expect(siteResult.items[1]).toMatchObject({
      title: '多智能体 Agent 上下文架构实践 - 知乎专栏',
      url: 'https://zhuanlan.zhihu.com/p/998877',
      sourceName: '知乎',
    })

    const sourceId = brandString<FeedSourceId>(feedCatalog.find(entry => entry.name === '知乎')!.id)
    const live = await searchSourceLive({
      sourceId,
      sourceName: '知乎',
      query: 'Agent 架构',
      limit: 10,
      signal: new AbortController().signal,
      timeoutMs: 3000,
      fetchImpl: fetchMock,
    })
    expect(live.record?.source).toBe(sourceId)
    expect(live.record?.items).toHaveLength(2)
  })

  it('follows Yahoo 4-hop YBV cookie jar redirects and decodes hex and unicode escapes in snippets', async () => {
    expect(decodeHexAndUnicodeEscapes('Hello\\x0a\\x26lt;em\\x26gt;AI\\x26lt;/em\\x26gt;\\u0020World')).toBe('Hello\n&lt;em&gt;AI&lt;/em&gt; World')

    const seenCookies: string[] = []
    let hop = 0
    const yahooFetch = vi.fn<typeof fetch>(async (_target, init) => {
      const headers = new Headers(init?.headers)
      seenCookies.push(headers.get('cookie') ?? '')
      hop++
      if (hop === 1) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://guce.yahoo.com/consent?step=1',
            'set-cookie': 'YBV=hop1token; Path=/; Domain=.yahoo.com',
          },
        })
      }
      if (hop === 2) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://consent.yahoo.com/v2/collectConsent?step=2',
            'set-cookie': 'B=bval2; Expires=Wed, 01 Dec 2027 00:00:00 GMT; Path=/',
          },
        })
      }
      if (hop === 3) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://search.yahoo.com/search?p=agent&fr2=hop3',
            'set-cookie': 'A3=a3val3; Path=/',
          },
        })
      }
      if (hop === 4) {
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://search.yahoo.com/search?p=agent&fr2=final',
            'set-cookie': 'GUC=guc4; Path=/',
          },
        })
      }
      return new Response(`
        <div class="dd algo algo-sr">
          <a href="https://r.search.yahoo.com/_ylt=1/RU=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2Fabc123/RK=2/RS=xyz">
            <h3>\\u5f00\\u6e90 Agent \\x26amp; \\u591a\\u667a\\u80fd\\u4f53\\u5b9e\\u6218</h3>
          </a>
          <div class="compText">\\x0a\\x26lt;b\\x26gt;Agent\\x26lt;/b\\x26gt; \\u67b6\\u6784\\u6df1\\u5ea6\\u89e3\\u6790\\u3002</div>
        </div>
      `, { status: 200, headers: { 'content-type': 'text/html' } })
    })

    const items = await queryYahooWeb(yahooFetch, 'site:mp.weixin.qq.com/s "Agent"', '微信公众号文章', 5, new AbortController().signal, 'mp.weixin.qq.com')
    expect(yahooFetch).toHaveBeenCalledTimes(5)
    expect(seenCookies[1]).toContain('YBV=hop1token')
    expect(seenCookies[2]).toContain('B=bval2')
    expect(seenCookies[3]).toContain('A3=a3val3')
    expect(seenCookies[4]).toContain('GUC=guc4')
    expect(items).toHaveLength(1)
    expect(items[0]?.title).toBe('开源 Agent & 多智能体实战')
    expect(items[0]?.excerpt).toBe('Agent 架构深度解析。')
    expect(items[0]?.excerpt).not.toContain('\\x0a')
    expect(items[0]?.excerpt).not.toContain('&lt;')
  })

  it('enforces WeChat /s article precision across SearXNG and direct engines (Yahoo, 360, Bing RSS, DuckDuckGo Lite)', async () => {
    const searxngCalls: Array<{ query: string; engines?: readonly string[] }> = []
    const web = {
      search: vi.fn(async (req: { query: string; engines?: readonly string[] }) => {
        searxngCalls.push(req.engines === undefined ? { query: req.query } : { query: req.query, engines: req.engines })
        return {
          sources: [
            { url: 'https://mp.weixin.qq.com/', title: '微信公众平台', snippet: '当前环境异常，请完成验证' },
            { url: 'https://mp.weixin.qq.com/cgi-bin/loginpage', title: '登录微信公众平台', snippet: '扫码登录' },
            { url: 'https://mp.weixin.qq.com/s/valid-searxng-1', title: '大模型 Agent 架构演进', snippet: '深度解读多智能体编排与工具链。' },
            { url: 'https://mp.weixin.qq.com/s/irrelevant-hot', title: '今天中午吃什么：美食推荐榜', snippet: '随机热榜推荐' },
          ],
          truncated: false,
        }
      }),
    }

    const fetchMock = vi.fn<typeof fetch>(async (target) => {
      const url = typeof target === 'string' ? target : target instanceof URL ? target.href : target.url
      if (url.startsWith('https://www.bing.com/search?format=rss')) {
        return new Response(`<?xml version="1.0" encoding="UTF-8"?>
          <rss version="2.0"><channel><title>Bing</title>
            <item>
              <title>大模型 Agent 内存优化指南</title>
              <link>https://mp.weixin.qq.com/s/bing-article-2</link>
              <description>聚焦大模型 Agent 架构实践。</description>
            </item>
          </channel></rss>`, { status: 200, headers: { 'content-type': 'application/rss+xml' } })
      }
      if (url.startsWith('https://lite.duckduckgo.com/lite/')) {
        return new Response(`
          <table>
            <tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fmp.weixin.qq.com%2Fs%2Fddg-article-3">Agent 工作流工程化实践</a></td></tr>
            <tr><td class="result-snippet">从零设计大模型 Agent 架构。</td></tr>
          </table>
        `, { status: 200, headers: { 'content-type': 'text/html' } })
      }
      return new Response('', { status: 404 })
    })

    const wechatEntry = feedCatalog.find(entry => entry.name === '微信公众号文章')!
    const res = await searchSourceLive({
      sourceId: brandString<FeedSourceId>(wechatEntry.id),
      sourceName: wechatEntry.name,
      query: '大模型 Agent 架构',
      limit: 10,
      signal: new AbortController().signal,
      timeoutMs: 3000,
      web,
      fetchImpl: fetchMock,
    })

    expect(searxngCalls.map(c => c.query)).toEqual([
      'site:mp.weixin.qq.com/s "大模型 Agent 架构"',
      '"大模型 Agent 架构" "mp.weixin.qq.com"',
    ])
    for (const call of searxngCalls) {
      expect(call.engines).toEqual(['yahoo', '360search', 'bing', 'brave'])
    }
    expect(res.record?.items.map(item => item.url)).toEqual([
      'https://mp.weixin.qq.com/s/valid-searxng-1',
      'https://mp.weixin.qq.com/s/bing-article-2',
      'https://mp.weixin.qq.com/s/ddg-article-3',
    ])

    // Direct Bing RSS and DDG Lite parser smoke checks
    const bingItems = await queryBingRss(fetchMock, 'site:mp.weixin.qq.com/s "Agent"', '微信公众号文章', 5, new AbortController().signal, 'mp.weixin.qq.com')
    expect(bingItems[0]?.url).toBe('https://mp.weixin.qq.com/s/bing-article-2')
    const ddgItems = await queryDuckDuckGoLite(fetchMock, 'site:mp.weixin.qq.com/s "Agent"', '微信公众号文章', 5, new AbortController().signal, 'mp.weixin.qq.com')
    expect(ddgItems[0]?.url).toBe('https://mp.weixin.qq.com/s/ddg-article-3')
  })

  it('supports 10 new keyless direct JSON API adapters (WeRead, Toutiao, npm, RubyGems, Packagist, Hugging Face, Crossref, Apple Podcasts, Bangumi, MyAnimeList)', async () => {
    const signal = new AbortController().signal

    const weread = await queryWeRead(vi.fn<typeof fetch>(async () => Response.json({
      books: [{
        bookInfo: {
          bookId: '33000123',
          title: '深入理解计算机系统',
          author: 'Randal E. Bryant',
          intro: '经典计算机系统教材。',
          cover: 'https://cdn.weread.qq.com/cover.jpg',
          category: '计算机',
        },
      }],
    })), '计算机系统', 5, signal)
    expect(weread?.items[0]).toMatchObject({
      id: 'weread:33000123',
      title: '深入理解计算机系统',
      author: 'Randal E. Bryant',
      coverUrl: 'https://cdn.weread.qq.com/cover.jpg',
      sourceName: '微信读书',
    })

    const toutiaoJson = await queryToutiao(vi.fn<typeof fetch>(async () => Response.json({
      data: [{
        display: {
          title: '<em>开源大模型</em>最新基准测试',
          article_url: 'https://www.toutiao.com/article/7400999888/',
          abstract: '全面对比开源模型推理吞吐量。',
          source: '科技观察',
          publish_time: 1733011200,
        },
      }],
    })), '开源大模型', 5, signal)
    expect(toutiaoJson?.items[0]).toMatchObject({
      title: '开源大模型最新基准测试',
      url: 'https://www.toutiao.com/article/7400999888/',
      author: '科技观察',
      sourceName: '今日头条',
    })

    const toutiaoBlocked = await queryToutiao(
      vi.fn<typeof fetch>(async () => new Response('<html><title>安全验证 captcha</title></html>', { status: 200 })),
      '开源大模型',
      5,
      signal,
    )
    expect(toutiaoBlocked).toBeNull()

    const npm = await queryNpm(vi.fn<typeof fetch>(async () => Response.json({
      objects: [{
        package: {
          name: 'vitest',
          version: '3.0.0',
          description: 'Next generation testing framework',
          links: { npm: 'https://www.npmjs.com/package/vitest' },
          publisher: { username: 'antfu' },
          keywords: ['test', 'vite'],
        },
      }],
    })), 'vitest', 5, signal)
    expect(npm?.items[0]).toMatchObject({
      title: 'vitest 3.0.0',
      url: 'https://www.npmjs.com/package/vitest',
      author: 'antfu',
      sourceName: 'npm',
    })

    const rubygems = await queryRubyGems(vi.fn<typeof fetch>(async () => Response.json([
      {
        name: 'rails',
        version: '8.0.0',
        info: 'Full-stack web application framework.',
        authors: 'David Heinemeier Hansson',
        project_uri: 'https://rubygems.org/gems/rails',
        downloads: 500000000,
      },
    ])), 'rails', 5, signal)
    expect(rubygems?.items[0]).toMatchObject({
      title: 'rails 8.0.0',
      url: 'https://rubygems.org/gems/rails',
      sourceName: 'RubyGems',
    })

    const packagist = await queryPackagist(vi.fn<typeof fetch>(async () => Response.json({
      results: [{
        name: 'laravel/framework',
        description: 'The Laravel Framework.',
        url: 'https://packagist.org/packages/laravel/framework',
        downloads: 400000000,
        favers: 32000,
      }],
    })), 'laravel', 5, signal)
    expect(packagist?.items[0]).toMatchObject({
      title: 'laravel/framework',
      url: 'https://packagist.org/packages/laravel/framework',
      author: 'laravel',
      sourceName: 'Packagist',
    })

    const hf = await queryHuggingFace(vi.fn<typeof fetch>(async () => Response.json([
      {
        id: 'Qwen/Qwen2.5-7B-Instruct',
        author: 'Qwen',
        pipeline_tag: 'text-generation',
        likes: 4200,
        downloads: 1200000,
        tags: ['transformers', 'qwen2'],
      },
    ])), 'Qwen', 5, signal)
    expect(hf?.items[0]).toMatchObject({
      title: 'Qwen/Qwen2.5-7B-Instruct',
      url: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct',
      author: 'Qwen',
      sourceName: 'Hugging Face',
    })

    const crossref = await queryCrossref(vi.fn<typeof fetch>(async () => Response.json({
      message: {
        items: [{
          DOI: '10.1145/1234567',
          title: ['Attention Mechanisms in Practice'],
          author: [{ given: 'Ada', family: 'Lovelace' }],
          'container-title': ['ACM Computing Surveys'],
          URL: 'https://doi.org/10.1145/1234567',
        }],
      },
    })), 'attention', 5, signal)
    expect(crossref?.items[0]).toMatchObject({
      title: 'Attention Mechanisms in Practice',
      url: 'https://doi.org/10.1145/1234567',
      author: 'Ada Lovelace',
      sourceName: 'Crossref',
    })

    const podcasts = await queryApplePodcasts(vi.fn<typeof fetch>(async () => Response.json({
      results: [{
        collectionId: 9001,
        collectionName: 'Syntax FM',
        artistName: 'Wes Bos & Scott Tolinski',
        collectionViewUrl: 'https://podcasts.apple.com/us/podcast/syntax/id9001',
        artworkUrl600: 'https://is1.mzstatic.com/podcast600.jpg',
        primaryGenreName: 'Technology',
        trackCount: 800,
      }],
    })), 'syntax', 5, signal)
    expect(podcasts?.items[0]).toMatchObject({
      title: 'Syntax FM',
      coverUrl: 'https://is1.mzstatic.com/podcast600.jpg',
      author: 'Wes Bos & Scott Tolinski',
      sourceName: 'Apple Podcasts',
    })

    const bgmFetch = vi.fn<typeof fetch>(async (_url, init) => {
      const headers = new Headers(init?.headers)
      expect(headers.get('user-agent')).toContain('Cantilune-Feed-Collector')
      return Response.json({
        list: [{
          id: 253,
          url: 'https://bgm.tv/subject/253',
          name: 'カウボーイビバップ',
          name_cn: '星际牛仔',
          summary: '经典的太空爵士科幻动画。',
          air_date: '1998-04-03',
          images: { common: 'https://lain.bgm.tv/pic/cover/c/253.jpg' },
        }],
      })
    })
    const bgm = await queryBangumi(bgmFetch, '星际牛仔', 5, signal)
    expect(bgm?.items[0]).toMatchObject({
      title: '星际牛仔',
      url: 'https://bgm.tv/subject/253',
      coverUrl: 'https://lain.bgm.tv/pic/cover/c/253.jpg',
      sourceName: 'Bangumi番组计划',
    })

    const mal = await queryMyAnimeList(vi.fn<typeof fetch>(async () => Response.json({
      data: [{
        mal_id: 5114,
        url: 'https://myanimelist.net/anime/5114/Fullmetal_Alchemist__Brotherhood',
        title: 'Fullmetal Alchemist: Brotherhood',
        synopsis: 'Two brothers search for a Philosopher Stone.',
        score: 9.1,
        episodes: 64,
        images: { webp: { large_image_url: 'https://cdn.myanimelist.net/images/anime/5114l.webp' } },
        genres: [{ name: 'Action' }, { name: 'Adventure' }],
      }],
    })), 'fullmetal', 5, signal)
    expect(mal?.items[0]).toMatchObject({
      title: 'Fullmetal Alchemist: Brotherhood',
      coverUrl: 'https://cdn.myanimelist.net/images/anime/5114l.webp',
      tags: ['Action', 'Adventure'],
      sourceName: 'MyAnimeList',
    })
  })

  it('supports direct keyless platform APIs (YouTube, Juejin, Weibo, Crates.io, OpenReview, OpenAlex, DBLP, Docker Hub, Steam, Apple Music, Mastodon, PyPI)', async () => {
    const signal = new AbortController().signal
    const yt = await queryYouTube(vi.fn<typeof fetch>(async () => Response.json({
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [{
                itemSectionRenderer: {
                  contents: [{
                    videoRenderer: {
                      videoId: 'dQw4w9WgXcQ',
                      title: { runs: [{ text: 'YouTube InnerTube Demo' }] },
                      lengthText: { simpleText: '10:25' },
                      ownerText: { runs: [{ text: 'Demo Channel' }] },
                      viewCountText: { simpleText: '120K views' },
                      detailedMetadataSnippets: [{ snippetText: { runs: [{ text: 'Direct search snippet' }] } }],
                    },
                  }],
                },
              }],
            },
          },
        },
      },
    })), 'demo', 5, signal)
    expect(yt?.items[0]).toMatchObject({
      title: 'YouTube InnerTube Demo',
      coverUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      durationText: '10:25',
      author: 'Demo Channel',
      mediaType: 'video',
    })

    const juejin = await queryJuejin(vi.fn<typeof fetch>(async () => Response.json({
      data: [{
        result_model: {
          article_info: { article_id: '7311001', title: '<em>TypeScript</em> 实战', brief_content: '掘金技术文章摘要', cover_image: 'https://p3-juejin.byteimg.com/a.png', ctime: '1733011200' },
          author_user_info: { user_name: '前端作者' },
          tags: [{ tag_name: 'TypeScript' }],
        },
      }],
    })), 'TypeScript', 5, signal)
    expect(juejin?.items[0]).toMatchObject({
      title: 'TypeScript 实战',
      url: 'https://juejin.cn/post/7311001',
      author: '前端作者',
      tags: ['TypeScript'],
    })

    const weiboFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('visitor_gray_callback({"retcode":20000000,"data":{"sub":"_2AkWeiboSub"}})', { status: 200 }))
      .mockResolvedValueOnce(new Response(`
        <div class="card-wrap" action-type="feed_list_item">
          <a class="name" nick-name="科技博主">科技博主</a>
          <p class="txt" node-type="feed_list_content">最新 AI 模型发布</p>
          <div class="from"><a href="//weibo.com/12345/AbCdEf">刚刚</a></div>
          <img src="http://wx1.sinaimg.cn/orj360/pic1.jpg" />
        </div>
      `, { status: 200 }))
    const weibo = await queryWeibo(weiboFetch, 'AI', 5, signal)
    expect(weibo?.items[0]).toMatchObject({
      author: '科技博主',
      url: 'https://weibo.com/12345/AbCdEf',
      coverUrl: 'https://wx1.sinaimg.cn/orj360/pic1.jpg',
      mediaType: 'image',
    })

    const crates = await queryCratesIo(vi.fn<typeof fetch>(async () => Response.json({
      crates: [{ id: 'tokio', name: 'tokio', description: 'Async runtime', max_version: '1.40.0', downloads: 5000000 }],
    })), 'tokio', 5, signal)
    expect(crates?.items[0]?.url).toBe('https://crates.io/crates/tokio')

    const openReview = await queryOpenReview(vi.fn<typeof fetch>(async () => Response.json({
      notes: [{ id: 'abc123', content: { title: { value: 'Attention Paper' }, abstract: { value: 'Abstract text' }, authors: { value: ['Alice'] } } }],
    })), 'attention', 5, signal)
    expect(openReview?.items[0]?.url).toBe('https://openreview.net/forum?id=abc123')

    const openAlex = await queryOpenAlex(vi.fn<typeof fetch>(async () => Response.json({
      results: [{ id: 'https://openalex.org/W1', display_name: 'Neural Scaling', primary_location: { landing_page_url: 'https://arxiv.org/abs/2401.00001' }, abstract_inverted_index: { Neural: [0], scaling: [1] } }],
    })), 'scaling', 5, signal)
    expect(openAlex?.items[0]?.excerpt).toBe('Neural scaling')

    const dblp = await queryDblp(vi.fn<typeof fetch>(async () => Response.json({
      result: { hits: { hit: [{ info: { key: 'conf/icml/2026', title: 'Fast Inference', ee: 'https://doi.org/10.1000/1', venue: 'ICML', year: '2026' } }] } },
    })), 'inference', 5, signal)
    expect(dblp?.items[0]?.title).toBe('Fast Inference')

    const docker = await queryDockerHub(vi.fn<typeof fetch>(async () => Response.json({
      results: [{ repo_name: 'nginx', short_description: 'Official nginx image', star_count: 20000 }],
    })), 'nginx', 5, signal)
    expect(docker?.items[0]?.url).toBe('https://hub.docker.com/_/nginx')

    const steam = await querySteam(vi.fn<typeof fetch>(async () => Response.json({
      items: [{ id: 1091500, name: 'Cyberpunk 2077', tiny_image: 'https://cdn.akamai.steamstatic.com/1.jpg', price: { final_formatted: '$29.99' } }],
    })), 'cyberpunk', 5, signal)
    expect(steam?.items[0]?.url).toBe('https://store.steampowered.com/app/1091500/')

    const appleMusic = await queryAppleMusic(vi.fn<typeof fetch>(async () => Response.json({
      results: [{ trackId: 42, trackName: 'Moonlight', artistName: 'Artist', trackViewUrl: 'https://music.apple.com/us/album/42', artworkUrl100: 'https://is1.mzstatic.com/100x100bb.jpg' }],
    })), 'moonlight', 5, signal)
    expect(appleMusic?.items[0]?.coverUrl).toBe('https://is1.mzstatic.com/600x600bb.jpg')

    const mastodon = await queryMastodonPublic(vi.fn<typeof fetch>(async () => Response.json({
      statuses: [{ id: '111', url: 'https://mastodon.social/@dev/111', content: '<p>Hello Fediverse</p>', account: { display_name: 'Dev' } }],
    })), 'fediverse', 5, signal)
    expect(mastodon?.items[0]?.title).toBe('Hello Fediverse')

    const pypiExact = await queryPyPiExact(vi.fn<typeof fetch>(async () => Response.json({
      info: { name: 'httpx', version: '0.28.0', summary: 'Next generation HTTP client.' },
    })), 'httpx', signal)
    expect(pypiExact?.items[0]?.url).toBe('https://pypi.org/project/httpx/')

    const pypiMultiWord = await queryPyPiExact(vi.fn<typeof fetch>(), 'async http client', signal)
    expect(pypiMultiWord).toBeNull()
  })

  it('supports source-scoped mode: "all" end-to-end in FeedController without SearXNG and retains items for readItem', async () => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer,
      request: { namespace: 'feeds', method: 'search', args: {} },
      service: 'feedController',
      signal: new AbortController().signal,
      uplink: async function* () {},
    }
    const fetchMock = vi.fn<typeof fetch>(async (target) => {
      const url = typeof target === 'string' ? target : target instanceof URL ? target.href : target.url
      if (url.includes('api.bilibili.com/x/web-interface/search/type')) {
        return Response.json({
          code: 0,
          data: {
            result: [{
              bvid: 'BV1TestVideo1',
              title: 'Cantilune <em>Bento</em> Board Walkthrough',
              pic: '//i0.hdslb.com/bfs/archive/bento.jpg',
              author: 'Moonweave',
              duration: '08:15',
              description: 'Compact multi-column layout demo.',
            }],
          },
        })
      }
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
      const bilibili = feeds.catalog().find(row => row.name === 'Bilibili')!
      const result = await feeds.search({
        mode: 'all',
        source: bilibili.id,
        query: 'bento',
        live: true,
      })
      expect(result.status).toBe('ok')
      if (result.status !== 'ok') return
      expect(result.items).toHaveLength(1)
      expect(result.items[0]?.source).toBe(bilibili.id)
      expect(result.items[0]?.item.coverUrl).toBe('https://i0.hdslb.com/bfs/archive/bento.jpg')
      expect(result.items[0]?.item.mediaType).toBe('video')

      const itemRead = await feeds.readItem(result.items[0]!.ref)
      expect(itemRead.status).toBe('ok')
    } finally {
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })
})
