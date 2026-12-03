import { describe, expect, it } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'
import { wave4D11DetailRoutes, wave4D11Inputs, wave4D11Routes, wave4D11SearchRoutes, wave4D11YahooInputs } from '../../src/platform-batches/wave4/d11.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function rss(items: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel><title>Press</title><link>https://news.booking.com/</link><description>Press</description>
  ${items.join('')}
  </channel></rss>`
}

function article(url: string, title = 'Press release'): string {
  return `<item><guid>external-id</guid><title>${title}</title><link>${url}</link>
  <description><![CDATA[<p>Body of the press release.</p>]]></description></item>`
}

describe('d11 publisher feeds', () => {
  it('returns only ranked articles in the AP Most Read module', () => {
    const route = wave4D11Routes.find(route => route.sourceName === 'Associated Press AP' && route.flow === 'F4')
    if (!route?.parse) throw new Error('Missing AP Most Read reader')
    const first = 'a'.repeat(32)
    const second = 'b'.repeat(32)
    const rows = `<ol><li><h3><a href="/article/first-${first}?utm_source=home">First article</a></h3></li>
      <li><h3><a href="/article/second-${second}">Second article</a></h3></li></ol>`
    const page = `<h2>Most Commented Stories</h2><ol><li><h3><a href="/article/ignored-${'c'.repeat(32)}">Ignored</a></h3></li></ol>
      <h2>Most read</h2>${rows}<h2>Other articles</h2>`
    expect(route.parse(page)).toEqual([
      { id: first, title: 'First article', url: `https://apnews.com/article/first-${first}`, summary: 'AP Most Read · #1' },
      { id: second, title: 'Second article', url: `https://apnews.com/article/second-${second}`, summary: 'AP Most Read · #2' },
    ])
    expect(() => route.parse?.(page.replace('Most read', 'Latest headlines'))).toThrow('AP Most Read list is unavailable')
    expect(() => route.parse?.(page.replace('href="/article/second-', 'href="https://example.com/article/second-'))).toThrow('Invalid AP Most Read entry')
  })

  it('reads Expedia’s original island list and preserves the published descending order', () => {
    const route = wave4D11Routes.find(route => route.sourceName === 'Expedia' && route.flow === 'F4')
    if (!route?.parse) throw new Error('Missing Expedia Island Hot List reader')
    const list = '<ol>' + Array.from({ length: 10 }, (_, index) => `<li>Island ${index + 1} (+${120 - index * 10}%) – Sample description</li>`).join('') + '</ol>'
    const page = `<link rel="canonical" href="${route.url}"><article><h2>Expedia’s 2026 Island Hot List</h2>${list}<h2>Spotlight</h2><ol><li>Bonus island</li></ol></article>`
    const rows = route.parse(page)
    expect(rows).toHaveLength(10)
    expect(rows[0]).toMatchObject({ id: '2026:island 1', title: 'Island 1', url: route.url, summary: '#1 · +120% YoY flight searches · Sample description' })
    expect(() => route.parse?.(page.replace('(+110%)', '(+130%)'))).toThrow('Invalid Expedia Island Hot List entry')
    expect(() => route.parse?.(page.replace('Expedia’s 2026 Island Hot List', 'Spotlight destinations'))).toThrow('Incomplete Expedia Island Hot List ranking')
  })

  it('collects the Expedia Group channel and reads the matching publisher release', () => {
    const route = wave4D11Routes.find(route => route.sourceName === 'Expedia' && route.flow === 'F5')
    const detail = wave4D11DetailRoutes.find(route => route.sourceName === 'Expedia')
    if (!route?.parse || !detail?.parse) throw new Error('Missing Expedia Group press reader')
    const path = '/news-releases/travel-trends-302907800.html'
    const url = new URL(path, route.url).href
    const page = `<link rel="canonical" href="${route.url}">
      <main class="headline-listing"><h1>News from Expedia Group<small>About the channel</small></h1>
        <div class="card-list"><div class="newsCards">
          <a class="newsreleaseconsolidatelink" href="${path}">
            <h3><small>Oct 06, 2026, 08:59 ET</small>Travel trends</h3>
            <p class="remove-outline">Release teaser</p>
          </a>
        </div></div>
        <div class="newsCards"><a href="/news-releases/unrelated-302901234.html">Suggested article</a></div>
      </main>`
    const item = { id: '302907800', url, title: 'Travel trends', publishedAt: '2026-10-06', summary: 'Release teaser' }
    expect(route.parse(page)).toEqual([item])
    expect(() => route.parse?.(page.replace('News from Expedia Group', 'All News'))).toThrow('Invalid Expedia Group PR Newswire channel')
    expect(() => route.parse?.(page.replace(path, 'https://example.test' + path))).toThrow('Invalid Expedia Group press release card')
    expect(() => route.parse?.(page.replace('Oct 06', 'Feb 31'))).toThrow('Invalid Expedia Group press release card')
    expect(detail.resolve(item, 'F5')?.href).toBe(url)
    expect(detail.resolve(item, 'F4')).toBeUndefined()
    expect(detail.resolve({ ...item, id: '302901234' }, 'F5')).toBeUndefined()
    const articlePage = `<link rel="canonical" href="${url}">
      <div><h2 class="meta">News provided by</h2><a href="/news/expedia-group/"><strong>Expedia Group</strong></a></div>
      <section class="release-body"><div class="release-content"><p>Published text.</p>
        <div class="continue-reading">Continue reading</div><div class="inline-gallery-container">Gallery controls</div>
      </div></section>`
    expect(detail.parse(articlePage, item)).toEqual({ text: '<p>Published text.</p>', format: 'html' })
    expect(detail.parse(articlePage.replace('/news/expedia-group/', '/news/another/'), item)).toBeUndefined()
    expect(detail.parse(articlePage.replace(url, new URL('/news-releases/other-302907800.html', url).href), item)).toBeUndefined()
  })

  it('reads selected Yahoo Taiwan stock RSS for subscriptions and updates', async () => {
    const input = wave4D11YahooInputs.get('Yahoo Finance')
    expect(input?.resolve('2330.TW', 'F1')).toBeUndefined()
    for (const flow of ['F2', 'F5'] as const) {
      const target = input?.resolve('2330.tw', flow)
      if (!target || !input?.read) throw new Error('Missing Yahoo Taiwan RSS reader')
      expect(target.href).toBe('https://tw.stock.yahoo.com/rss?s=2330.TW')
      const items = await input.read(target, async () => rss([
        article('https://tw.stock.yahoo.com/news/selected-story.html', 'Selected Taiwan stock news'),
        article('https://example.org/news/unrelated.html'),
      ]))
      expect(items.map(item => item.title)).toEqual(['Selected Taiwan stock news'])
    }
  })

  it('retains only matching ticker stories from the native Latest News tab', async () => {
    const url = 'https://finance.yahoo.com/quote/0700.HK/latest-news/'
    const item = {
      id: 'df8ff203-a159-378e-9ddb-f70da41006e4',
      title: 'Selected Tencent news',
      url: 'https://finance.yahoo.com/technology/ai/articles/tencent-news-105600388.html',
    }
    const card = (ticker: string, href = item.url) => `<li data-testid="stream-card" data-yga='${JSON.stringify({
      yModuleName: 'qsp-news', ySubModuleName: 'news', yContentType: 'story', yDestinationContentUUID: item.id,
    })}'><a href="${href}"><h3>${item.title}</h3></a><a data-testid="ticker-container" href="/quote/${ticker}/"></a></li>`
    const page = `<link rel="canonical" href="${url}"><ul data-testid="news-stream">
      ${card('AAPL')}${card('0700.HK', 'https://example.test/news/other-105600388.html')}${card('0700.HK')}${card('0700.HK')}</ul>`
    const detail = wave4D11DetailRoutes.find(route => route.sourceName === 'Yahoo Finance')
    const lookup = { data: { assetLookup: { statusCode: 200, asset: { __typename: 'Story', uuid: item.id, isPremiumNews: false } } } }
    const articlePage = `<link rel="canonical" href="https://publisher.example/original-article">
      <meta property="og:url" content="${item.url}"><div data-testid="article-body"><p class="paragraph">Syndicated body</p></div>
      <script type="application/json" data-sveltekit-fetched data-url="https://nexus-finance-prod.media.yahoo.com/">${JSON.stringify({
        status: 200, body: JSON.stringify(lookup),
      })}</script>`
    for (const flow of ['F2', 'F5'] as const) {
      const input = getInputAdapter('Yahoo Finance', flow)
      const target = input?.resolve(' 0700.hk ', flow)
      if (!target || !input?.read || !detail) throw new Error('Missing Yahoo Finance ticker news reader')
      expect(target.href).toBe(url)
      expect(input.resolve('https://finance.yahoo.com/quote/0700.HK/', flow)?.href).toBe(url)
      expect(input.resolve('https://example.test/quote/0700.HK/', flow)).toBeUndefined()
      await expect(input.read(target, async () => page)).resolves.toEqual([item])
      await expect(input.read(target, async () => page.replace(url, 'https://finance.yahoo.com/quote/AAPL/latest-news/')))
        .rejects.toThrow('selected ticker news page unavailable')
      expect(detail.resolve(item, flow)?.pathname).toBe(new URL(item.url).pathname)
      expect(detail.parse(articlePage, item)).toEqual({ text: 'Syndicated body', format: 'text' })
      expect(detail.parse(articlePage.replace(item.url, 'https://finance.yahoo.com/news/other-105600388.html'), item)).toBeUndefined()
    }
  })

  it('reads the selected Yahoo Finance author stream and opens only matching non-premium articles', async () => {
    const input = wave4D11YahooInputs.get('Yahoo Finance')
    const target = input?.resolve('https://finance.yahoo.com/author/daniel-howley', 'F5')
    if (!target || !input?.read) throw new Error('Missing Yahoo Finance author reader')
    const detail = wave4D11DetailRoutes.find(route => route.sourceName === 'Yahoo Finance')
    if (!detail) throw new Error('Missing Yahoo Finance article reader')
    expect(target.href).toBe('https://finance-nimbus-production.finance.yahoo.com/author/daniel-howley/')
    expect(input.resolve('https://finance.yahoo.com/author/daniel-howley/', 'F2')).toBeUndefined()
    expect(input.resolve('https://other.test/author/daniel-howley/', 'F5')).toBeUndefined()
    const id = '51cb3ea1-51a9-4e8b-8445-9a9f23bfcce6'
    const url = 'https://finance.yahoo.com/technology/article/selected-192716198.html'
    const title = 'Selected article'
    const nexus = (data: object) => `<script type="application/json" data-sveltekit-fetched data-url="https://nexus-finance-prod.media.yahoo.com/">${JSON.stringify({
      status: 200, body: JSON.stringify({ data }),
    })}</script>`
    const row = {
      __typename: 'HydratedAsset', asset: {
        __typename: 'Story', id, title, contentAttributes: { isHosted: true, canonicalUrl: url, summary: 'Summary', pubDate: '2026-11-05T19:27:16Z' },
      },
    }
    const page = `<link rel="canonical" href="${target.href}"><div data-testid="author-feed"><h2>Most Recent</h2></div>
      ${nexus({ authorStream: { author: { __typename: 'Author', displayName: 'Daniel Howley' }, stream: [row, row] } })}`
    const items = await input.read(target, async () => page)
    expect(items).toEqual([{ id, title, url, summary: 'Summary', publishedAt: '2026-11-05T19:27:16.000Z' }])
    const analytics = JSON.stringify({ yModuleName: 'author-news', yContentType: 'story', yDestinationContentUUID: id })
    const cards = `<link rel="canonical" href="${target.href}"><div data-testid="author-feed"><h2>Most Recent</h2>
      <div data-testid="stream-card" data-yga='${analytics}'><a href="${url}"><h3>${title}</h3></a></div></div>`
    await expect(input.read(target, async () => cards)).resolves.toEqual([{ id, title, url }])
    await expect(input.read(target, async () => page.replace('Most Recent', 'Other authors'))).rejects.toThrow('author page unavailable')
    const item = items[0]!
    expect(detail.resolve(item, 'F5')?.href).toBe('https://finance-nimbus-production.finance.yahoo.com/technology/article/selected-192716198.html')
    const body = (premium: boolean) => `<link rel="canonical" href="${url}"><div data-testid="article-body"><p class="paragraph">Public body</p><p>Other module</p></div>
      ${nexus({ assetLookup: { statusCode: 200, asset: { __typename: 'Story', uuid: id, isPremiumNews: premium } } })}`
    expect(detail.parse(body(false), item)).toEqual({ text: 'Public body', format: 'text' })
    const watchlistItem = { ...item, id: new URL(url).pathname }
    expect(detail.resolve(watchlistItem, 'F2')?.pathname).toBe(watchlistItem.id)
    expect(detail.parse(body(false), watchlistItem)).toEqual({ text: 'Public body', format: 'text' })
    expect(detail.parse(body(true), item)).toBeUndefined()
    expect(detail.parse(body(false), { ...item, id: 'other-story' })).toBeUndefined()
  })

  it('reads Booking.com Press articles with stable URL identities and the publisher body', () => {
    const parse = wave4D11Routes[0]?.parse
    expect(parse?.(rss([
      article('https://news.booking.com/release/'),
      article('https://news.booking.com/release/?ref=rss'),
      article('https://www.booking.com/hotel/no.html'),
    ]))).toEqual([{
      id: 'https://news.booking.com/release/',
      title: 'Press release',
      url: 'https://news.booking.com/release/',
      mediaType: 'article',
      sourceName: 'Press',
      excerpt: 'Body of the press release.',
      content: { text: '<p>Body of the press release.</p>', format: 'html' },
    }])
    expect(() => parse?.('<html>Sign in</html>')).toThrow()
    expect(() => parse?.(rss([article('https://other.example/release/')]))).toThrow('no recognized articles')
  })
  it('uses the publisher search endpoint and keeps order, date, and preview', () => {
    const search = wave4D11SearchRoutes[0]
    if (!search) throw new Error('Missing Press search')
    expect(search.resolve('travel & food').href).toBe('https://news.booking.com/?q=travel+%26+food')
    const heading = '<h2 class="search_maintitle">Search within Booking.com: Press</h2>'
    const cell = (href: string, title: string) => `<td class="td_content">
      <div class="pp_date_day">05</div><div class="pp_date_month">Nov</div><div class="pp_date_year">2026</div>
      <div class="pp_search_result_title floatLeft"><a href="${href}">${title}
      <span class="pp_search_result_subtitle">Extra</span></a></div>
      <div class="searchresult_text">A <strong>relevant</strong> preview <a class="searchresult_readmore">Read more</a></div></td>`
    expect(search.parse(`${heading}<table class="table_search_releases">
      <tr class="table-search__result">${cell('/release/?ref=search', 'Food &amp; <strong>travel</strong>')}</tr>
      ${cell('/release/', 'Duplicate')}</tr>
      ${cell('https://other.example/wrong/', 'Wrong source')}</tr>
      ${cell('/second/', 'Second result')}</tr>
      </table>`)).toEqual([{
      id: 'https://news.booking.com/release/',
      title: 'Food & travel',
      url: 'https://news.booking.com/release/',
      publishedAt: '2026-11-05',
      summary: 'A relevant preview',
    }, {
      id: 'https://news.booking.com/second/',
      title: 'Second result',
      url: 'https://news.booking.com/second/',
      publishedAt: '2026-11-05',
      summary: 'A relevant preview',
    }])
    expect(search.parse(`${heading}<div class="div_resultmsg">Sorry, your search returned zero results (<b>no matches</b>)</div>`)).toEqual([])
    expect(() => search.parse('<h2>Service unavailable</h2>')).toThrow('Invalid Booking.com Press search')
    expect(() => search.parse(heading)).toThrow('Missing Booking.com Press search results')
  })

  it('returns the selected article blocks and rejects mismatched detail pages', () => {
    const detail = wave4D11DetailRoutes[0]
    if (!detail) throw new Error('Missing Press article detail')
    const url = 'https://news.booking.com/release/'
    const item = { id: url, title: 'Press release', url }
    const canonical = `<link rel="canonical" href="${url}">`
    const body = `${canonical}<article class="div_text_companyprofile">
      <div id="ppmodule_summary">Overview</div>
      <div class="text_companyprofile"><div><p>Press release body</p></div></div>
      <div class="text_companyprofile"><p>Second section</p></div>
      <div class="related">Other news</div>
      </article>`
    expect(detail.resolve(item, 'F5')?.href).toBe(url)
    expect(detail.resolve(item, 'F4')).toBeUndefined()
    expect(detail.resolve({ ...item, url: 'https://other.example/release/' }, 'F5')).toBeUndefined()
    expect(detail.parse(body, item)).toEqual({
      text: '<div><p>Press release body</p></div>\n<p>Second section</p>',
      format: 'html',
    })
    expect(detail.parse(body, { ...item, id: 'https://news.booking.com/different/' })).toBeUndefined()
    expect(detail.parse(`${canonical}<p>There is no article.</p>`, item)).toBeUndefined()
  })

  it('reads the requested Tripadvisor year and category in world ranking order', async () => {
    const adapter = wave4D11Inputs.get('Tripadvisor')
    if (!adapter?.readFixed) throw new Error('Missing Tripadvisor awards')
    const readFixed = adapter.readFixed
    const selected = adapter.resolve('2025/beaches', 'F4')
    if (!selected) throw new Error('Missing 2025 beach selector')
    expect(adapter.resolve('2025/hotels', 'F4')).toBeUndefined()
    expect(adapter.resolve('https://example.com/', 'F4')).toBeUndefined()
    const title = "Paradise Found: Tripadvisor Names World's Best Beaches in Travelers' Choice Awards"
    const release = 'https://tripadvisor.mediaroom.com/2025-02-18-Paradise-Found-Tripadvisor-Names-Worlds-Best-Beaches-in-Travelers-Choice-Awards'
    const requests: string[] = []
    const read = (count: number) => readFixed(selected, async (url) => {
      requests.push(requestUrl(url))
      const rows = Array.from({ length: count }, (_, index) => {
        const link = encodeURIComponent(`https://tripadvisor.com/${100 + index}`)
        return `<p>${index + 1}. <a href="https://c212.net/c/link/?u=${link}">Beach ${index + 1}</a></p>`
      })
      return new Response(`<div class="wd_title">${title}</div><div class="wd_news_body">
        <p>Top 10 Beaches in the World for 2025</p>${rows.join('')}
        <p>Top 10 Beaches in the United States for 2025</p>${Array.from({ length: 10 }, (_, index) =>
          `<p>${index + 1}. <a href="https://tripadvisor.com/${200 + index}">US Beach ${index + 1}</a></p>`).join('')}</div>`)
    })
    const items = await read(10)
    expect(requests).toEqual([release])
    expect(items.map(item => item.id)).toEqual(Array.from({ length: 10 }, (_, index) => `2025:beaches:${100 + index}`))
    const topRank: unknown = expect.stringContaining('#1')
    expect(items[0]).toMatchObject({ title: 'Beach 1', url: 'https://tripadvisor.com/100', summary: topRank })
    requests.length = 0
    await expect(read(0)).rejects.toThrow('Incomplete world ranking')
  })

  it('requires the requested Airbnb section and validates the published growth ordering', async () => {
    const adapter = wave4D11Inputs.get('Airbnb')
    if (!adapter?.readFixed) throw new Error('Missing Airbnb destination ranking')
    const url = adapter.resolve('2026/uk-city-fringe', 'F4')
    if (!url) throw new Error('Missing UK city-fringe selector')
    const rank = (heading: string, growth: readonly number[]) => new Response(`
      <link rel="canonical" href="https://news.airbnb.com/en-uk/summertraveltrends">
      <article><h2>${heading}</h2><figure><table><tr><th>Destination</th><th>YoY Search Growth (Summer 2026)</th></tr>
      ${growth.map((n, index) => `<tr><td>City ${index + 1}</td><td>+${n}%</td></tr>`).join('')}
      </table></figure></article>`)
    const heading = "The rise of 'City-Fringe' Summers"
    const items = await adapter.readFixed(url, async () => rank(heading, [100, 80, 70, 60, 50]))
    expect(items[0]).toMatchObject({ title: 'City 1', summary: '#1 · UK city-fringe destinations · Summer 2026 YoY search growth +100%' })
    await expect(adapter.readFixed(url, async () => rank('Other trending destinations', [100, 80, 70, 60, 50])))
      .rejects.toThrow('Missing Airbnb destination ranking')
    await expect(adapter.readFixed(url, async () => rank(heading, [50, 60, 70, 80, 100])))
      .rejects.toThrow('Invalid Airbnb destination rank')
  })

  it('keeps Skyscanner region and metric tied to the publisher’s data table', async () => {
    const adapter = wave4D11Inputs.get('Skyscanner')
    if (!adapter?.readFixed) throw new Error('Missing Skyscanner Horizons ranking')
    const url = adapter.resolve('2026/apac/growth', 'F4')
    if (!url) throw new Error('Missing APAC growth selector')
    expect(url.href).toBe('https://datawrapper.dwcdn.net/0Fm23/2/dataset.csv')
    expect(adapter.resolve('https://other.example/data.csv', 'F4')).toBeUndefined()
    const tsv = ['Destination\tRedirects\tYoY Redirects', ...Array.from({ length: 10 }, (_, index) => `:jp: City ${index + 1}\t2,000\t${100 - index}%`)].join('\n')
    const items = await adapter.readFixed(url, async () => new Response(tsv))
    expect(items[0]).toMatchObject({ title: 'City 1', summary: '#1 · Horizons 2026 · APAC · YoY Redirects 100%' })
    await expect(adapter.readFixed(url, async () => new Response(tsv.replace('YoY Redirects', 'Searches'))))
      .rejects.toThrow('Invalid Skyscanner Horizons dataset')
  })

  it('retains only Skyscanner Partner articles in native search and opens their matching body', () => {
    const search = wave4D11SearchRoutes.find(route => route.sourceName === 'Skyscanner')
    const detail = wave4D11DetailRoutes.find(route => route.sourceName === 'Skyscanner')
    if (!search || !detail) throw new Error('Missing Skyscanner Partner operations')
    const request = search.resolve('travel insights')
    expect(request.searchParams.get('type')).toBe('BLOG_POST')
    expect(request.searchParams.get('term')).toBe('travel insights')
    const url = 'https://www.partners.skyscanner.net/news-case-studies/one'
    const post = { type: 'BLOG_POST', url, title: 'Travel <span>insights</span>', description: 'Partner <strong>news</strong>' }
    const items = search.parse(JSON.stringify({ results: [post, post, { ...post, type: 'SITE_PAGE' }, { ...post, url: 'https://other.example/news-case-studies/other' }] }))
    expect(items).toEqual([{ id: url, url, title: 'Travel insights', summary: 'Partner news' }])
    expect(search.parse('{"results":[]}')).toEqual([])
    const item = items[0]
    if (!item) throw new Error('Missing search article')
    expect(detail.resolve(item, 'F5')?.href).toBe(url)
    expect(detail.resolve(item, 'F4')).toBeUndefined()
    const body = `<link rel="canonical" href="${url}"><article class="blog-post"><aside>Related post</aside><div id="hs_cos_wrapper_post_body"><p>Original story</p></div></article>`
    expect(detail.parse(body, item)).toEqual({ format: 'html', text: '<p>Original story</p>' })
    expect(detail.parse(body, { ...item, id: `${url}-other` })).toBeUndefined()
  })
})
