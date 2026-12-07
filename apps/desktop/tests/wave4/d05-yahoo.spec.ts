import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { yahooFinancePortfolioNews } from '../../src/feed-sources/wave4/d05-yahoo.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const pageUrl = 'https://finance.yahoo.com/'
const article = '/news/want-daughter-her-husband-50-120000119.html'
const title = 'I Want to Give My Daughter and Her Husband $50,000 For a Down Payment. Do I Have to Pay Gift Tax?'
const command = yahooFinancePortfolioNews.commands.F1
if (command?.driver !== 'local' || !command.authPage) throw new Error('Expected the Yahoo Finance homepage recommendation reader')
const watchlists = yahooFinancePortfolioNews.commands.F2
if (watchlists?.driver !== 'local' || !watchlists.authPage) throw new Error('Expected the Yahoo Finance Watchlist News reader')
const saved = yahooFinancePortfolioNews.commands.F6
if (saved?.driver !== 'local' || !saved.authPage) throw new Error('Expected the Yahoo Finance saved watchlist reader')
const watchlistUrl = 'https://finance.yahoo.com/watchlists'
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct Yahoo Finance request') }

function fixture(state: { authed: string; user?: { guid: string } }, html: string, onEvaluate?: (readNews: boolean) => void,
  url = pageUrl) {
  const dom = new JSDOM(html, { url })
  Reflect.set(dom.window, 'YAHOO', { context: state })
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('DOMParser', dom.window.DOMParser)
  function evaluate<T>(fn: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
    if (typeof fn !== 'function') throw new Error('Expected Yahoo Finance document evaluator')
    if (typeof args[0] === 'boolean') onEvaluate?.(args[0])
    return await fn(...args)
  }
  return feedPageFixture({ evaluate, goto: async (target: string) => { expect(target).toBe(url) } })
}

afterEach(() => vi.unstubAllGlobals())

const homeConfiguration = (name = 'polaris-home-news-stream') => `<script data-sveltekit-fetched type="application/json" data-url="/xhr/config?name=pages">${JSON.stringify({
  status: 200, body: JSON.stringify({ moduleConfigs: { newsStream: { listName: name, listId: '75ed4335-522c-47af-ac54-353b3c334e6c' } } }),
})}</script>`
const homeResponse: typeof fetch = async () => new Response(homeConfiguration(), { headers: { 'content-type': 'text/html' } })
const story = (path: string, heading: string, position: number) => `<div data-testid="stream-card" data-yga='${JSON.stringify({
  yModuleName: 'happening-now', yContentType: 'story', yModulePosition: position,
})}'><a href="${path}"><h3>${heading}</h3></a></div>`

describe('Yahoo Finance native account news', () => {
  it('reads the provider-ranked homepage stream in native order and excludes other panels and injected cards', async () => {
    const page = fixture({ authed: '1', user: { guid: 'FIXTUREOWNER1' } }, `
      <aside><h3><a href="/news/unrelated-1234567.html">Unrelated homepage article</a></h3></aside>
      <section data-testid="port-news"><h2>Portfolio News</h2><h3><a href="/news/portfolio-1234567.html">Portfolio-only news</a></h3></section>
      <section data-testid="module-news-stream"><h2>More News</h2>
        ${story(article + '?guccounter=1', title, 1)}
        <div data-testid="stream-injection-slot"><h3><a href="https://ads.example">Sponsored</a></h3></div>
        ${story('/news/next-ranked-story-1234567.html', 'Second ranked article', 3)}
      </section>`)
    await expect(command.authPage?.verifyActor(page)).resolves.toBe('FIXTUREOWNER1')
    const sessionFetch = vi.fn(homeResponse)
    await expect(command.read({ page, args: {}, fetch: noFetch, sessionFetch })).resolves.toEqual([
      { id: article, title, url: 'https://finance.yahoo.com' + article },
      { id: '/news/next-ranked-story-1234567.html', title: 'Second ranked article', url: 'https://finance.yahoo.com/news/next-ranked-story-1234567.html' },
    ])
    expect(sessionFetch).toHaveBeenCalledExactlyOnceWith(pageUrl)
  })

  it('rejects a guest, changed account, unrelated producer, invalid order, and portfolio-only news', async () => {
    const context = { args: {}, fetch: noFetch, sessionFetch: homeResponse }
    await expect(command.read({ ...context, page: fixture({ authed: '0' }, '') })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const state = { authed: '1', user: { guid: 'FIXTUREOWNER1' } }
    const section = `<section data-testid="module-news-stream"><h2>More News</h2>${story(article, title, 1)}</section>`
    const changed = fixture(state, section, (reading) => { if (reading) state.user.guid = 'FIXTUREOWNER2' })
    await expect(command.read({ ...context, page: changed })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const fallback = fixture(state, section)
    await expect(command.read({ ...context, page: fallback, sessionFetch: async () => new Response(homeConfiguration('home-news-stream'), { headers: { 'content-type': 'text/html' } }) }))
      .rejects.toThrow('personalized homepage stream unavailable')
    await expect(command.read({ ...context, page: fixture(state, section.replace('More News', 'Portfolio News')) }))
      .rejects.toThrow('homepage news panel unavailable')
    const order = fixture(state, section.replace('</section>', story('/news/other-1234567.html', 'Other', 1) + '</section>'))
    await expect(command.read({ ...context, page: order })).rejects.toThrow('homepage stream order')
    const invalid = fixture(state, section.replace(article, 'https://foreign.example' + article))
    await expect(command.read({ ...context, page: invalid })).rejects.toThrow('homepage story')
  })

  it('reads the native Watchlist News panel under the same current owner', async () => {
    const state = { authed: '1', user: { guid: 'FIXTUREOWNER1' } }
    const url = watchlistUrl
    const canonical = '/technology/articles/watchlist-story-1234567.html'
    const html = `<section data-testid="port-news"><h2>Watchlist News</h2><a href="${canonical}"><h3>Watchlist update</h3></a></section>`
    const context = { args: {}, fetch: noFetch }
    const page = fixture(state, html, undefined, url)
    await expect(watchlists.authPage?.verifyActor(page)).resolves.toBe('FIXTUREOWNER1')
    await expect(watchlists.read({ ...context, page })).resolves.toEqual([{
      id: canonical, title: 'Watchlist update', url: 'https://finance.yahoo.com' + canonical,
    }])
    await expect(watchlists.read({ ...context, page: fixture(state, html.replace('Watchlist News', 'Portfolio News'), undefined, url) }))
      .rejects.toThrow('Watchlist News panel unavailable')
    await expect(watchlists.read({ ...context, page: fixture({ authed: '0' }, '', undefined, url) })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const changed = fixture(state, html, (reading) => { if (!reading) state.user.guid = 'FIXTUREOWNER2' }, url)
    await expect(watchlists.read({ ...context, page: changed })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Yahoo Finance saved watchlists', () => {
  const html = `<div data-testid="watchlist-cards"><section data-testid="watchlist-card">
    <a href="/watchlist/WL-1/view/v1"><h2>Long term</h2><p>6 tickers</p></a><a href="/quote/AAPL/">Apple</a>
    </section></div>`
  const exportUrl = 'https://query1.finance.yahoo.com/v6/finance/portfolio/download?pfId=WL-1'
  const csv = 'Symbol,Notes\r\nAAPL,"private note, ""example""\r\nsecond line"\r\nNVDA,\r\nAMD,\r\n0700.HK,\r\nVOD.L,\r\n^GSPC,\r\nAAPL,\r\n'
  const content = 'Long term\nAAPL\nNVDA\nAMD\n0700.HK\nVOD.L\n^GSPC'

  it('collects a full native member roster and retains it only for the selected account', async () => {
    const state = { authed: '1', user: { guid: 'FIXTUREOWNER1' } }
    const page = fixture(state, html, undefined, watchlistUrl)
    if (!saved.authPage) throw new Error('Missing Yahoo watchlist actor')
    const accountKey = await feedPageActorKey(yahooFinancePortfolioNews.id, saved.authPage, page)
    if (!accountKey) throw new Error('Missing fixture account')
    const sessionFetch = vi.fn(async () => new Response(csv))
    vi.stubGlobal('fetch', sessionFetch)
    const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
    const items = await runFeedCommand(yahooFinancePortfolioNews, saved, page, 20, 16_384, undefined, timing)
    expect(sessionFetch).toHaveBeenCalledExactlyOnceWith(exportUrl, expect.objectContaining({ credentials: 'include', redirect: 'error' }))
    expect(items).toEqual([{ id: 'WL-1', title: 'Long term', url: 'https://finance.yahoo.com/watchlist/WL-1/view/v1',
      content: { format: 'text', text: content } }])
    const collection = new FeedCollection(16_384)
    const retained = collection.retain(yahooFinancePortfolioNews.id, 'F6', undefined,
      { status: 'ok', fetchedAt: '2026-11-06T12:00:00.000Z', items: [...items] }, accountKey)
    const ref = retained.items[0]?.ref
    if (!ref) throw new Error('Missing Yahoo watchlist reference')
    const query = { mode: 'collected' as const, source: yahooFinancePortfolioNews.id, flow: 'F6' as const, query: '^GSPC' }
    const visible = collection.snapshots().filter(entry => entry.accountKey === accountKey)
    expect(collection.search(query, visible)).toMatchObject({ items: [{ ref, item: { id: 'WL-1' } }] })
    expect(collection.readItem(ref, visible)).toMatchObject({ content: { kind: 'full', text: content } })
    state.user.guid = 'FIXTUREOWNER2'
    const nextActor = await feedPageActorKey(yahooFinancePortfolioNews.id, saved.authPage, page)
    const hidden = collection.snapshots().filter(entry => entry.accountKey === nextActor)
    expect(collection.search(query, hidden)).toMatchObject({ items: [] })
    expect(collection.readItem(ref, hidden)).toEqual({ status: 'unavailable' })
    sessionFetch.mockClear()
    await expect(runFeedCommand(yahooFinancePortfolioNews, saved, page, 20, 16_384, undefined, timing)).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('rejects foreign links, a guest redirect and an account change during the export', async () => {
    const state = { authed: '1', user: { guid: 'FIXTUREOWNER1' } }
    const sessionFetch = vi.fn(async () => {
      state.user.guid = 'FIXTUREOWNER2'
      return new Response(csv)
    })
    const context = { args: {}, fetch: noFetch, sessionFetch }
    const foreign = fixture(state, html.replace('/watchlist/', 'https://example.net/watchlist/'), undefined, watchlistUrl)
    await expect(saved.read({ ...context, page: foreign })).rejects.toThrow('Invalid Yahoo Finance watchlist card')
    const guest = fixture({ authed: '0' }, '', undefined, 'https://finance.yahoo.com/research-hub/screener/')
    await expect(saved.read({ ...context, page: guest })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).not.toHaveBeenCalled()
    const malformed = fixture(state, html, undefined, watchlistUrl)
    await expect(saved.read({ ...context, page: malformed,
      sessionFetch: async () => new Response('Symbol,Notes\nUnexpected symbol,\n') })).rejects.toThrow('Invalid Yahoo Finance watchlist symbol')
    await expect(saved.read({ ...context, page: fixture(state, html, undefined, watchlistUrl) })).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
  })
})
