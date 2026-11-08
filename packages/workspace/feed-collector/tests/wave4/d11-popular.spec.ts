/** Publisher ranking identity, order, and exclusion of ordinary headlines. */
import { expect, it } from 'vitest'
import {
  caixinHotNewsDetails, caixinNewsSearch, nikkeiPopularDetails, wave4D11PopularRoutes,
} from '../../src/platform-batches/wave4/d11-popular.ts'

const title = ['Older popular headline', 'Newer popular headline']
const paths = {
  TechCrunch: ['/2026/09/20/older-story/', '/2026/11/04/newer-story/'],
  'The Verge': ['/tech/1023000/older-story', '/news/1026000/newer-story'],
  Wired: ['/story/older-story/', '/story/newer-story/'],
  'MIT Technology Review': ['/2026/09/20/1140123/older-story/', '/2026/11/04/1146123/newer-story/'],
} satisfies Record<string, [string, string]>

function sample(name: keyof typeof paths, origin: string): string {
  const article = paths[name].map(path => `<a href="${origin}${path}?tracking=card#marker"`)
  switch (name) {
    case 'TechCrunch':
      return `<div class="wp-block-techcrunch-most-popular-posts">
        <h2 id="h-most-popular">Most Popular</h2><ul class="wp-block-post-template">
        ${article.map((anchor, i) => `<li><h3>${anchor} class="loop-card__title-link">${title[i]}</a></h3>
          <a href="/author/writer/">By the writer</a></li>`).join('')}</ul></div>`
    case 'The Verge':
      return `<section class="duet--homepage--most-popular"><h2>Most Popular</h2><ol>
        ${article.map((anchor, i) => `<li><div>${i + 1}</div><div>${anchor}>${title[i]}</a></div></li>`).join('')}</ol></section>`
    case 'Wired':
      return `<div class="recirc-most-popular-sparrow-tracking"><div class="SectionTitleHed-example">Most Popular</div><ul>
        ${article.map((anchor, i) => `<li>${anchor}>Image link</a>${anchor} class="summary-item__hed-link right_rail-${i + 1}">${title[i]}</a></li>`).join('')}</ul></div>`
    case 'MIT Technology Review':
      return `<div class="gallerySection__wrapper--example"><h2 class="gallerySection__title--example">Most Popular</h2>
        ${article.map((anchor, i) => `<div class="homepageStoryCard__cardContent--example">
          <a href="/topic/science/">Topic</a>${anchor}>${title[i]}</a></div>`).join('')}</div>`
  }
}

it.each(Object.keys(paths) as (keyof typeof paths)[])('keeps the %s Most Popular module in source order', (name) => {
  const route = wave4D11PopularRoutes.find(candidate => candidate.sourceName === name)
  if (!route?.parse) throw new Error('Missing publisher ranking reader')
  const origin = new URL(route.url).origin
  const markup = `<link rel="canonical" href="${route.url}">
    <main><section><h2>Latest</h2><a href="${origin}/new">Unranked article</a></section>${sample(name, origin)}</main>`
  expect(route.parse(markup)).toEqual(paths[name].map((path, i) => ({
    id: origin + path, url: origin + path, title: title[i], summary: 'Most Popular',
  })))
  expect(() => route.parse?.(markup.replace('>Most Popular<', '>Latest<'))).toThrow('Most Popular section is unavailable')
  expect(() => route.parse?.(markup.replaceAll(origin + paths[name][0], 'https://other.example' + paths[name][0])))
    .toThrow('Most Popular')
})

it('rejects lists with rank numbers out of sequence', () => {
  const verge = wave4D11PopularRoutes.find(route => route.sourceName === 'The Verge')
  const wired = wave4D11PopularRoutes.find(route => route.sourceName === 'Wired')
  if (!verge?.parse || !wired?.parse) throw new Error('Missing numbered publisher rankings')
  expect(() => verge.parse?.(`<link rel="canonical" href="${verge.url}">${sample('The Verge', new URL(verge.url).origin).replace('<div>1</div>', '<div>3</div>')}`))
    .toThrow('Invalid The Verge Most Popular rank')
  expect(() => wired.parse?.(`<link rel="canonical" href="${wired.url}">${sample('Wired', new URL(wired.url).origin).replace('right_rail-1', 'right_rail-3')}`))
    .toThrow('Invalid WIRED Most Popular rank')
})

it('reads CNN’s English popular model and rejects another tenant or score order', async () => {
  const route = wave4D11PopularRoutes.find(candidate => candidate.sourceName === 'CNN')
  if (!route?.read) throw new Error('Missing CNN Popular reader')
  const recommendations = [
    { headline: 'First story', url: 'https://www.cnn.com/2026/11/05/tech/first-story', content_type: 'NewsArticle', _score: 1 },
    { headline: 'Second story', url: 'https://www.cnn.com/2026/11/06/tech/second-story', content_type: 'NewsArticle', _score: 0.7 },
  ]
  const response = (tenant_id: string, rows = recommendations) => Response.json({ tenant_id, recommendations: rows })
  const results = await route.read.collect(async (url, init) => {
    expect(url).toBe('https://prod.di.api.cnn.io/recommendations')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(requestBody(init?.body))).toMatchObject({
      tenant_id: 'popular.en', requested_recommendation_count: 10, content_types: ['article'], user: { zaid: null },
    })
    return response('popular.en')
  })
  expect(results.map(row => [row.title, row.summary])).toEqual([
    ['First story', 'CNN Popular · #1'], ['Second story', 'CNN Popular · #2'],
  ])
  await expect(route.read.collect(async () => response('homepage-module.web'))).rejects.toThrow('another recommendation list')
  await expect(route.read.collect(async () => response('popular.en', [...recommendations].reverse()))).rejects.toThrow('score order')
})

it('preserves the 极客公园 weekly popularity order and rejects a recent-feed response', () => {
  const route = wave4D11PopularRoutes.find(candidate => candidate.sourceName === '极客公园')
  if (!route?.parse) throw new Error('Missing 极客公园 weekly reader')
  expect(route.url).toBe('https://mainssl.geekpark.net/api/v1/posts/hot_in_week?per=7')
  const posts = [
    { id: 300001, title: 'First weekly article', views: 500, published_timestamp: 1793527070 },
    { id: 300002, title: 'Second weekly article', views: 700, published_timestamp: 1793527000 },
  ]
  expect(route.parse(JSON.stringify({ posts })).map(item => [item.id, item.summary])).toEqual([
    ['300001', '七日热门 · #1'], ['300002', '七日热门 · #2'],
  ])
  expect(() => route.parse?.(JSON.stringify({ homepage_posts: posts }))).toThrow('Invalid 极客公园 七日热门 list')
})

it('reads only the 界面新闻 news sidebar and preserves its order', () => {
  const route = wave4D11PopularRoutes.find(candidate => candidate.sourceName === '界面新闻')
  if (!route?.parse) throw new Error('Missing 界面新闻 reader')
  expect(route.url).toBe('https://www.jiemian.com/lists/801.html')
  const entry = (id: string, headline: string) => `<li class="left-small-img__item">
    <a href="https://www.jiemian.com/article/301007.html"><img alt="图像"></a>
    <div class="left-small-img__header"><a href="https://www.jiemian.com/article/${id}.html">${headline}</a></div></li>`
  const markup = `<title>新闻_界面新闻</title><main><a href="/article/300007.html">界面快报</a></main>
    <div class="right-module__container"><div class="right-module__title">最热</div>
    <ul class="left-small-img__list">${entry('300004', '第一条')}${entry('300009', '第二条')}</ul></div>`
  expect(route.parse(markup)).toEqual([
    { id: '300004', url: 'https://www.jiemian.com/article/300004.html', title: '第一条', summary: '最热 · #1' },
    { id: '300009', url: 'https://www.jiemian.com/article/300009.html', title: '第二条', summary: '最热 · #2' },
  ])
  expect(() => route.parse?.(markup.replace('>最热<', '>快讯<'))).toThrow('界面新闻最热榜不可用')
  expect(() => route.parse?.(markup.replace('新闻_界面新闻', '中国_界面新闻'))).toThrow('界面新闻最热榜不可用')
  expect(() => route.parse?.(markup.replace('300009', '300004'))).toThrow('界面新闻最热榜的文章无效')
})

it('keeps Nikkei Asia Most Read positions and reads the selected public synopsis', () => {
  const route = wave4D11PopularRoutes.find(candidate => candidate.sourceName === 'Nikkei Asia')
  if (!route?.parse) throw new Error('Missing Nikkei Asia reader')
  const markup = `<meta property="og:url" content="https://asia.nikkei.com">
    <a href="/business/markets/some-other-item">Newest</a>
    <div data-test="popular-headlines-listing"><h1>Most Read</h1>
      <a href="/business/markets/first-ranked" data-test="slot-1">First</a>
      <a href="/business/markets/second-ranked" data-test="slot-2">Second</a>
    </div>`
  const rows = route.parse(markup)
  expect(rows.map(row => [row.title, row.summary])).toEqual([['First', 'Most Read · #1'], ['Second', 'Most Read · #2']])
  expect(() => route.parse?.(markup.replace('slot-2', 'slot-3'))).toThrow('Invalid Nikkei Asia Most Read article')
  expect(() => route.parse?.(markup.replace('Most Read', 'Latest'))).toThrow('Most Read section is unavailable')
  const item = rows[0]!
  expect(nikkeiPopularDetails.resolve(item, 'F4')?.href).toBe(item.id)
  const article = `<meta property="og:url" content="${item.id}"><meta property="og:type" content="article">
    <meta property="og:site_name" content="Nikkei Asia"><meta property="og:description" content="Publisher synopsis">
    <main>Member access only</main>`
  expect(nikkeiPopularDetails.parse(article, item)).toEqual({ text: 'Publisher synopsis', format: 'text' })
  expect(nikkeiPopularDetails.parse(article.replace(item.id, rows[1]!.id), item)).toBeUndefined()
})

it('keeps 财新 hot-news order across sections and reads only the matching public synopsis', () => {
  const route = wave4D11PopularRoutes.find(candidate => candidate.sourceName === '财新')
  if (!route?.parse) throw new Error('Missing 财新热点新闻 reader')
  expect(route.url).toBe('https://gateway.caixin.com/api/app-api/search/getkeyword')
  const [first, second] = [
    { sourceId: 102501634, article_type: 1, web_url: 'https://china.caixin.com/2026-11-06/102501634.html',
      time: 1793932462, title: '第一条热点新闻', summary: '文章摘要' },
    { sourceId: 102501662, article_type: 1, web_url: 'https://international.caixin.com/2026-11-06/102501662.html',
      time: 1793934629, title: '发布时间较晚的第二条热点新闻' },
  ] as const
  const payload = (hot_news: object[]) => JSON.stringify({ code: 0, data: { hot_news, keys: ['热门搜索词'] } })
  const [item, another] = route.parse(payload([first, second]))
  expect([item?.id, another?.id]).toEqual(['102501634', '102501662'])
  expect(item?.summary).toBe('文章摘要')
  expect(() => route.parse?.(JSON.stringify({ code: 0, data: { articleList: [first, second] } })))
    .toThrow('财新热点新闻榜不可用')
  expect(() => route.parse?.(payload([{ ...first, sourceId: second.sourceId }]))).toThrow('财新热点新闻榜的文章无效')
  expect(() => route.parse?.(payload([{ ...first, web_url: first.web_url.replace('caixin.com', 'caixin.com.example') }])))
    .toThrow('财新热点新闻榜的文章无效')
  expect(() => route.parse?.(payload([first, first]))).toThrow('财新热点新闻榜的文章无效')

  if (!item) throw new Error('Missing selected 财新 article')
  const article = `<meta property="og:url" content="${first.web_url}"><meta property="og:type" content="article">
    <meta property="og:description" content="财新文章公开分享摘要"><article>订阅会员后阅读全文</article>`
  expect(caixinHotNewsDetails.resolve(item, 'F4')?.href).toBe(first.web_url)
  expect(caixinHotNewsDetails.resolve({ ...item, id: String(second.sourceId) }, 'F4')).toBeUndefined()
  expect(caixinHotNewsDetails.resolve(item, 'F1')).toBeUndefined()
  expect(caixinHotNewsDetails.parse(article, item)).toEqual({ text: '财新文章公开分享摘要', format: 'text' })
  expect(caixinHotNewsDetails.parse(article.replace(first.web_url, second.web_url), item)).toBeUndefined()
})

it('retains only public Caixin search metadata for canonical articles', () => {
  const id = '102500735'
  const url = 'https://china.caixin.com/2026-11-04/102500735.html'
  const row = { articleId: id, contentId: id, source: '100', type: '2', status: '2', appArticleType: '1',
    url, titleNoFont: '中国将加快推进人工智能基础性综合性立法',
    summary: "中国尚无全国统一的<font color='red'><b>人工智能</b></font>专门立法",
    time: 1793763067000, text: 'Subscription body', title: 'Highlighted title' }
  const payload = (articleList: object[]) => JSON.stringify({ code: 0, data: { currentPage: 1, pageSize: 20, articleList } })
  expect(caixinNewsSearch.resolve('人工智能').href).toBe('https://gateway.caixin.com/api/dataplatform/common/search')
  expect(JSON.parse(caixinNewsSearch.postJson!('人工智能'))).toMatchObject({
    categoryId: 119, categoryCode: '20', currentPage: 1, pageSize: 20, keyword: '人工智能',
  })
  expect(caixinNewsSearch.parse(payload([row, { ...row, articleId: '102500734' }]))).toEqual([
    { id, url, title: row.titleNoFont, summary: '中国尚无全国统一的人工智能专门立法', publishedAt: '2026-11-04T03:31:07.000Z' },
  ])
  expect(caixinNewsSearch.parse(payload([]))).toEqual([])
})

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a text request body')
  return body
}
