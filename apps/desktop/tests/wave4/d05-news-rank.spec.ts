import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { benzingaTrendingFeed, economistMostReadFeed, marketWatchNewsOperations } from '../../src/feed-sources/wave4/d05-news-rank.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const home = 'https://www.benzinga.com/'
const articlePath = '/news/politics/26/11/62967606/elizabeth-warren-trump-veto'
const marketWatchHome = 'https://www.marketwatch.com/'
const marketWatchPath = '/story/is-it-the-end-of-the-cybertruck-3e33cafd'
const rank = benzingaTrendingFeed.commands.F4
const benzingaDetail = benzingaTrendingFeed.detail?.command
const marketWatchDetail = marketWatchNewsOperations.detail?.command
const marketWatchSearch = marketWatchNewsOperations.search?.command
const economistRank = economistMostReadFeed.commands.F4
if (rank?.driver !== 'local' || benzingaDetail?.driver !== 'local' || marketWatchDetail?.driver !== 'local'
  || marketWatchSearch?.driver !== 'local' || economistRank?.driver !== 'local') throw new Error('Expected finance publisher readers')
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct publisher request') }

function fixture(html: string, url: string) {
  const dom = new JSDOM(html, { url })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('DOMParser', dom.window.DOMParser)
  function evaluate<T>(fn: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
    if (typeof fn !== 'function') throw new Error('Expected publisher document evaluator')
    return await fn(...args)
  }
  const goto = vi.fn(async (_url: string) => {})
  return { page: feedPageFixture({ evaluate, goto }), goto }
}

afterEach(() => vi.unstubAllGlobals())

describe('Benzinga Trending Stories', () => {
  it('reads only the publisher Trending Stories lead and sidebar headlines', async () => {
    const html = `
      <div class="uppercase"><h2>Latest News</h2></div>
      <div><a href="/markets/26/11/123456/latest-story"><h3>Latest article</h3></a></div>
      <div class="flex uppercase"><div><h2>Trending Stories</h2></div></div>
      <div>
        <a href="${articlePath}"><img alt="Photo"></a><a href="${articlePath}"><h3>Trending lead</h3></a>
        <a href="/crypto/26/11/62967571/peter-schiff-bitcoin"><h4>Trending story</h4></a>
      </div>`
    const { page } = fixture(html, home)
    await expect(rank.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
      { id: '62967606', title: 'Trending lead', url: home.slice(0, -1) + articlePath, summary: 'Trending Stories · #1' },
      { id: '62967571', title: 'Trending story', url: home + 'crypto/26/11/62967571/peter-schiff-bitcoin', summary: 'Trending Stories · #2' },
    ])
    await expect(rank.read({ ...fixture(html.replace('Trending Stories', 'Top Stories'), home), args: {}, fetch: noFetch }))
      .rejects.toThrow('module unavailable')
    await expect(rank.read({ ...fixture('<title>Just a moment...</title>', home), args: {}, fetch: noFetch }))
      .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  })
})

it('reads the Economist subscriber ranking only from its five-story ordered module', async () => {
  const url = 'https://www.economist.com/'
  const rows = Array.from({ length: 5 }, (_, index) => `<li><a href="/finance-and-economics/2026/11/06/ranked-story-${index + 1}">
    <span>${index + 1}</span><h3>Ranked story ${index + 1}</h3></a></li>`).join('')
  const html = `<main><section><h2>Latest</h2><ol>${rows}</ol></section>
    <section><div><h2>Stories most read by subscribers</h2></div><ol>${rows}</ol></section></main>`
  const context = { args: {}, fetch: noFetch }
  await expect(economistRank.read({ ...context, ...fixture(html, url) })).resolves.toMatchObject(
    Array.from({ length: 5 }, (_, index) => ({ summary: `Most read by subscribers · #${index + 1}` })),
  )
  await expect(economistRank.read({ ...context, ...fixture(html.replace('Stories most read by subscribers', 'Leaders'), url) }))
    .rejects.toThrow('subscriber reading ranking unavailable')
  await expect(economistRank.read({ ...context, ...fixture('<title>Just a moment...</title>', url) }))
    .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
})

describe('Native financial publisher article operations', () => {
  function articleHtml(url: string, fields: object) {
    return `<link rel="canonical" href="${url}"><meta name="description" content="Publisher public abstract">
      <script type="application/ld+json">${JSON.stringify([{ '@type': 'NewsArticle', url, headline: 'Article', ...fields }])}</script>`
  }

  it('opens an exact free Benzinga story and a public MarketWatch abstract for a paid story', async () => {
    const url = home.slice(0, -1) + articlePath
    const free = fixture(articleHtml(url, { isAccessibleForFree: true, articleBody: 'Public <b>article</b>.' }), url)
    await expect(benzingaDetail.read({ ...free, args: { url }, fetch: noFetch })).resolves.toEqual([
      { id: '62967606', title: 'Article', url, content: 'Public article.' },
    ])
    expect(free.goto).toHaveBeenCalledWith(url)
    const paidUrl = marketWatchHome.slice(0, -1) + marketWatchPath
    const gated = fixture(articleHtml(paidUrl, { isAccessibleForFree: false, articleBody: 'Private content', description: '' }), paidUrl)
    await expect(marketWatchDetail.read({ ...gated, args: { url: paidUrl }, fetch: noFetch })).resolves.toEqual([
      { id: marketWatchPath, title: 'Article', url: paidUrl, summary: 'Publisher public abstract' },
    ])
  })

  it('uses MarketWatch native article search and ignores other-site cards', async () => {
    const { page } = fixture('', marketWatchHome)
    const result = {
      $type: 'News.StoryCard', headline: 'Bitcoin Edges Higher', url: marketWatchHome.slice(0, -1) + marketWatchPath,
      timestampUtc: { value: '2026-11-06T10:45:00Z' },
    }
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [result, { ...result, url: 'https://unrelated.example/story/another-story' }],
    }))
    vi.stubGlobal('fetch', request)
    await expect(marketWatchSearch.read({ page, args: { query: 'bitcoin' }, fetch: noFetch })).resolves.toEqual([
      { id: marketWatchPath, title: result.headline, url: result.url, publishedAt: '2026-11-06T10:45:00.000Z' },
    ])
    expect(request.mock.calls[0]?.[0]).toBe('/frontend-api/search?searchTerm=bitcoin&tab=All+News&pageNumber=0')
  })
})
