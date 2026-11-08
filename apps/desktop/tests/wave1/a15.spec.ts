import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a15.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function cookies(...values: string[]): Headers {
  const headers = new Headers()
  for (const value of values) headers.append('set-cookie', value)
  return headers
}

function command(sourceName: string, flow: 'F1' | 'F4' | 'F5') {
  const source = feeds.find(item => item.sourceName === sourceName)
  const selected = source?.commands[flow]
  if (!selected || selected.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow}`)
  return selected
}

describe('wave 1 group a15 desktop readers', () => {
  it('reads eBay featured and trending deals after the deals cookie', async () => {
    const featured = command('Ebay', 'F1')
    const trending = command('Ebay', 'F4')
    const html = 'data-listing-id=227585921100 class=ebayui-ellipsis-2> Tablet <data-listing-id=12 class=ebayui-ellipsis-2>Short<data-listing-id=187694112110 plain'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('home', { status: 200, headers: cookies('dp1=bbl/US1^; Path=/', 'ebay=1') }))
      .mockResolvedValueOnce(Response.json({ fulfillmentValue: { listingsHtml: html } }))
      .mockResolvedValueOnce(new Response('home', { status: 200, headers: cookies('dp1=bbl/US2^') }))
      .mockResolvedValueOnce(Response.json({ fulfillmentValue: { listingsHtml: html } }))
    expect(await featured.read({ page: null, args: {}, fetch })).toEqual([
      { id: '227585921100', title: 'Tablet', url: 'https://www.ebay.com/itm/227585921100' },
    ])
    expect(requestUrl(fetch.mock.calls[1]?.[0])).toContain('deal_type=featured')
    const init = fetch.mock.calls[1]?.[1]
    expect(String(init && typeof init === 'object' && 'headers' in init ? new Headers(init.headers).get('cookie') : '')).toContain('dp1=bbl/US1^')
    expect(await trending.read({ page: null, args: {}, fetch })).toEqual([
      { id: '227585921100', title: 'Tablet', url: 'https://www.ebay.com/itm/227585921100' },
    ])
    expect(requestUrl(fetch.mock.calls[3]?.[0])).toContain('deal_type=trending')
    fetch.mockResolvedValueOnce(new Response('no', { status: 503 }))
    await expect(featured.read({ page: null, args: {}, fetch })).rejects.toThrow('eBay deals returned HTTP 503')
    fetch.mockResolvedValueOnce(new Response('home', { status: 200, headers: cookies('ebay=1') }))
    await expect(featured.read({ page: null, args: {}, fetch })).rejects.toThrow('Missing eBay deals cookie')
    fetch.mockResolvedValueOnce(new Response('home', { status: 200, headers: cookies('dp1=bbl/US1^') }))
    fetch.mockResolvedValueOnce(new Response('no', { status: 502 }))
    await expect(trending.read({ page: null, args: {}, fetch })).rejects.toThrow('eBay deals returned HTTP 502')
    fetch.mockResolvedValueOnce(new Response('home', { status: 200, headers: cookies('dp1=bbl/US1^') }))
    fetch.mockResolvedValueOnce(Response.json({ message: 'Error' }))
    await expect(featured.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid eBay deals')
  })

  it('ranks recently listed DefiLlama protocols', async () => {
    const recent = command('DefiLlama', 'F5')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json([
        { slug: 'older', name: ' Older ', listedAt: 10 },
        { slug: 'liq.fun-predictions', name: 'Newer', listedAt: 30 },
        { slug: '../bad', name: 'Bad', listedAt: 40 },
        { slug: 'blank', name: ' ', listedAt: 40 },
        { slug: 'fraction', name: 'Fraction', listedAt: 1.5 },
        { slug: 'negative', name: 'Negative', listedAt: -1 },
        { slug: 'huge', name: 'Huge', listedAt: 4_000_000_001 },
        { slug: 'middle', name: 'Middle', listedAt: 20 },
      ]))
    expect(await recent.read({ page: null, args: {}, fetch })).toEqual([
      { slug: 'liq.fun-predictions', name: 'Newer', url: 'https://defillama.com/protocol/liq.fun-predictions', publishedAt: new Date(30_000).toISOString() },
      { slug: 'middle', name: 'Middle', url: 'https://defillama.com/protocol/middle', publishedAt: new Date(20_000).toISOString() },
      { slug: 'older', name: 'Older', url: 'https://defillama.com/protocol/older', publishedAt: new Date(10_000).toISOString() },
    ])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe('https://api.llama.fi/protocols')
    fetch.mockResolvedValueOnce(new Response('no', { status: 402 }))
    await expect(recent.read({ page: null, args: {}, fetch })).rejects.toThrow('DefiLlama returned HTTP 402')
    fetch.mockResolvedValueOnce(Response.json({ protocols: [] }))
    await expect(recent.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid DefiLlama protocols')
  })
})
