import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a07.ts'

const parse = (name: string, flow: string) => publicRoutes.find(route => route.sourceName === name && route.flow === flow)!.parse!

describe('a07 public parsers', () => {
  it('reads Yahoo symbols and drops malformed quotes', () => {
    const quotes = parse('Yahoo Finance', 'F1')
    expect(quotes(JSON.stringify({ finance: { result: [{ quotes: [{ symbol: '^KS11' }, { symbol: 'AAPL', shortName: ' Apple ' }, { symbol: 'AAPL/MSFT' }, { symbol: '' }] }] } }))).toEqual([
      { id: '^KS11', title: '^KS11', url: 'https://finance.yahoo.com/quote/%5EKS11' },
      { id: 'AAPL', title: 'Apple', url: 'https://finance.yahoo.com/quote/AAPL' },
    ])
    expect(() => quotes('{}')).toThrow('Invalid Yahoo Finance list')
    expect(() => quotes(JSON.stringify({ finance: { result: [{}] } }))).toThrow('Invalid Yahoo Finance list')
  })

  it('keeps the order of the official Yahoo Finance Most Active Stocks table', () => {
    const parseMostActive = parse('Yahoo Finance', 'F4')
    const row = (symbol: string, title: string, href: string) => `<tr data-testid="data-table-v2-row"><td data-testid-cell="ticker">
      <a data-testid="table-cell-ticker" href="${href}" aria-label="${title}"><span class="symbol">${symbol}</span></a>
      </td></tr>`
    const body = `<div data-testid="screener-header"><h2>Most Active Stocks</h2></div>
      <table><thead><tr><th data-testid-header="dayvolume">Volume</th></tr></thead><tbody>
      ${row('NVDA', 'NVIDIA Corporation', '/quote/NVDA/')}
      ${row('TEST', 'Unrelated link', 'https://example.com/quote/TEST/')}
      ${row('TSLA', 'Tesla, Inc.', '/quote/TSLA/')}
      </tbody></table>`
    expect(parseMostActive(body)).toEqual([
      { id: 'NVDA', title: 'NVIDIA Corporation', url: 'https://finance.yahoo.com/quote/NVDA/' },
      { id: 'TSLA', title: 'Tesla, Inc.', url: 'https://finance.yahoo.com/quote/TSLA/' },
    ])
    expect(() => parseMostActive(body.replace('Most Active Stocks', 'Top Gainers'))).toThrow('Invalid Yahoo Finance most active screen')
  })

  it('reads only the editorial recommendation section', () => {
    const recommend = parse('Hatena Bookmark', 'F1')
    const body = `<section id="btop-recommended-issue-1-commercial"><h3 class="entrylist-contents-title"><a data-entry-id="1" href="https://ad.example/">Ad</a></h3></section>
      <section id="btop-recommended-issue-1"><h2><a class="entrylist-title">おすすめ特集 - Topic</a></h2>
      <h3 class="entrylist-contents-title"><a data-entry-id="42" href="https://example.com/article"> Article </a></h3></section>`
    expect(recommend(body)).toEqual([{ id: '42', title: 'Article', url: 'https://example.com/article' }])
    expect(() => recommend(body.replace('おすすめ特集', '新着'))).toThrow('Invalid Hatena recommendations')
  })

  it('reads Shopify best sellers and blog articles', () => {
    const sellers = parse('Shopify商店生态', 'F4')
    const blog = parse('Shopify商店生态', 'F5')
    expect(sellers(JSON.stringify({ data: { products: { nodes: [{ id: 'gid://shopify/Product/12', title: ' Slides ', handle: 'slides' }, { id: 'bad', title: 'Nope' }] } } }))).toEqual([{ id: 'gid://shopify/Product/12', title: 'Slides' }])
    expect(blog(JSON.stringify({ data: { blogs: { nodes: [{ articles: { nodes: [{ id: 'gid://shopify/Article/7', title: ' Making ', publishedAt: '2023-02-07T15:45:04Z' }, { id: 'gid://shopify/Product/1', title: 'Wrong' }] } }, { title: 'skip' }] } } }))).toEqual([{ id: 'gid://shopify/Article/7', title: 'Making', publishedAt: '2023-02-07T15:45:04Z' }])
    expect(() => sellers('[]')).toThrow('Invalid Shopify best sellers')
    expect(() => blog(JSON.stringify({ data: {} }))).toThrow('Invalid Shopify blog')
  })

  it('reads Pocket Casts charts and Bandcamp best sellers', () => {
    const featured = parse('Pocket Casts', 'F1')
    const popular = parse('Pocket Casts', 'F4')
    const sellers = parse('Bandcamp', 'F4')
    const id = '4eb5b260-c933-0134-10da-25324e2a541d'
    expect(featured(JSON.stringify({ status: 'ok', result: { podcasts: [{ uuid: id, title: ' Formula ', url: 'https://audioboom.com/show' }, { uuid: 'nope', title: 'Bad' }] } }))).toEqual([{ id, title: 'Formula', url: 'https://audioboom.com/show' }])
    expect(popular(JSON.stringify({ podcasts: [{ uuid: id, title: 'Daily', slug: 'the-daily' }, { uuid: id, title: ' ' }] }))).toEqual([{ id, title: 'Daily', url: `https://pocketcasts.com/podcast/the-daily/${id}` }])
    expect(sellers(JSON.stringify({ results: [{ itemId: 1022, itemType: 'a', title: ' Electronic ', itemUrl: 'https://artist.bandcamp.com/album/record?from=discover_page', releaseDate: '2026-10-30 00:00:00 UTC' }, { itemId: 1, itemType: 'a', title: 'Bad', itemUrl: 'https://example.com/' }] }))).toEqual([{ id: 'a:1022', title: 'Electronic', url: 'https://artist.bandcamp.com/album/record', publishedAt: '2026-10-30 00:00:00 UTC' }])
    expect(() => featured('{"status":"error"}')).toThrow('Invalid Pocket Casts featured list')
    expect(() => popular('{}')).toThrow('Invalid Pocket Casts chart')
    expect(() => sellers('{}')).toThrow('Invalid Bandcamp best sellers')
  })
})

describe('a07 input resolvers', () => {
  it('accepts bounded public ids and rejects other flows', () => {
    expect(inputSources.get('Seeking Alpha')!.resolve('BRK.B', 'F2')?.href).toBe('https://seekingalpha.com/api/sa/combined/BRK.B.xml')
    expect(inputSources.get('Yahoo Finance')!.resolve('AAPL', 'F5')?.href).toBe('https://feeds.finance.yahoo.com/rss/2.0/headline?s=AAPL&region=US&lang=en-US')
    expect(inputSources.get('Letterboxd')!.resolve('dave', 'F5')?.href).toBe('https://letterboxd.com/dave/rss/')
    expect(inputSources.get('Hatena Bookmark')!.resolve('jkondo', 'F5')?.href).toBe('https://b.hatena.ne.jp/jkondo/bookmark.rss')
    expect(inputSources.get('Hatena Blog')!.resolve('staff', 'F5')?.href).toBe('https://staff.hatenablog.com/feed')
    expect(inputSources.get('Bandcamp')!.resolve('84112965', 'F5')?.href).toBe('https://bandcamp.com/api/mobile/22/band_details?band_id=84112965')
    for (const [name, flow, input] of [
      ['Seeking Alpha', 'F2', 'AAPL.xml'],
      ['Seeking Alpha', 'F5', 'AAPL'],
      ['Yahoo Finance', 'F1', 'AAPL'],
      ['Yahoo Finance', 'F5', '^GSPC'],
      ['Letterboxd', 'F5', 'Dave'],
      ['Letterboxd', 'F1', 'dave'],
      ['Hatena Bookmark', 'F5', '../jkondo'],
      ['Hatena Bookmark', 'F1', 'jkondo'],
      ['Hatena Blog', 'F5', 'staff.example'],
      ['Hatena Blog', 'F4', 'staff'],
      ['Bandcamp', 'F5', '0'],
      ['Bandcamp', 'F4', '84112965'],
    ] as const) expect(inputSources.get(name)!.resolve(input, flow)).toBeUndefined()
  })

  it('reads a Bandcamp discography and rejects a bad band response', async () => {
    const adapter = inputSources.get('Bandcamp')!
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ discography: [{ item_id: 12, title: ' Handling ', release_date: '19 Sep 2025 00:00:00 GMT' }, { item_id: 0, title: 'Zero' }] }))
      .mockResolvedValueOnce(new Response('no', { status: 503 }))
      .mockResolvedValueOnce(Response.json({}))
    const url = new URL('https://bandcamp.com/api/mobile/22/band_details?band_id=84112965')
    expect(await adapter.readFixed!(url, fetch)).toEqual([{ id: '12', title: 'Handling', publishedAt: '19 Sep 2025 00:00:00 GMT' }])
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Bandcamp returned HTTP 503')
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Invalid Bandcamp discography')
    await expect(adapter.readFixed!(new URL('https://bandcamp.com/api/mobile/22/band_details?band_id=0'), fetch)).rejects.toThrow('Invalid Bandcamp band')
  })
})
