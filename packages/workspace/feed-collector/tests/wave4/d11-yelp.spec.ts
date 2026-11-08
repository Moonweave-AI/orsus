import { describe, expect, it } from 'vitest'
import { inputSources } from '../../src/input-routes.ts'

const url = 'https://www.yelp.com/article/top-100-us-restaurants-2026'
const headings = Array.from({ length: 10 }, (_, index) =>
  `<h2>${index + 1}. <a href="/biz/restaurant-${index + 1}">Restaurant ${index + 1}</a>, Example City</h2>`).join('')
const document = `<meta property="og:url" content="${url}"><h1>Top 100 US Restaurants 2026</h1>${headings}`
const remainder = Array.from({ length: 90 }, (_, index) =>
  `<p>${index + 11}. <a href="http://www.yelp.com/biz/restaurant-${index + 11}">Restaurant ${index + 11}</a>, Example City</p>`).join('')

describe('Yelp restaurant awards', () => {
  it('only resolves published award editions', () => {
    const input = inputSources.get('Yelp')
    expect(input?.resolve('2026', 'F4')?.href).toBe(url)
    expect(input?.resolve('2025', 'F4')?.href).toBe(url.replace('2026', '2025'))
    expect(input?.resolve('2026/1', 'F4')?.href).toBe(url)
    expect(input?.resolve('2026/10', 'F4')?.href).toBe(`${url}#page=10`)
    expect(input?.resolve('2026/11', 'F4')).toBeUndefined()
    expect(input?.resolve('https://example.com', 'F4')).toBeUndefined()
    expect(input?.resolve('2026', 'F3')).toBeUndefined()
  })

  it('retains the exact edition and consecutive publisher order', async () => {
    const input = inputSources.get('Yelp')
    const target = input?.resolve('2026', 'F4')
    if (!target || !input?.readFixed) throw new Error('Missing Yelp reader')
    const items = await input.readFixed(target, async (request) => {
      const target = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url
      expect(target).toBe(url)
      return new Response(document)
    })
    expect(items).toHaveLength(10)
    expect(items[0]).toEqual({
      id: 'restaurant-1', title: 'Restaurant 1', url: 'https://www.yelp.com/biz/restaurant-1',
      summary: '#1 · Yelp Top 100 US Restaurants 2026',
    })
    await expect(input.readFixed(target, async () => new Response(document.replace('/biz/restaurant-2', 'https://example.com/biz/other')))).rejects.toThrow('Invalid Yelp award entry')
    await expect(input.readFixed(target, async () => new Response(document.replace(url, url.replace('2026', '2025'))))).rejects.toThrow('Invalid Yelp award edition')
  })

  it('reads all ranks by page, rejecting an incomplete or repeated rank', async () => {
    const input = inputSources.get('Yelp')
    const target = input?.resolve('2026/10', 'F4')
    if (!target || !input?.readFixed) throw new Error('Missing Yelp reader')
    const items = await input.readFixed(target, async (request) => {
      const target = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url
      expect(target).toBe(url)
      return new Response(document + remainder.replace('restaurant-91', 'ch%C3%BCyz-taco-shop'))
    })
    expect(items).toHaveLength(10)
    expect(items[0]).toMatchObject({
      url: 'https://www.yelp.com/biz/ch%C3%BCyz-taco-shop', summary: '#91 · Yelp Top 100 US Restaurants 2026',
    })
    expect(items.at(-1)).toMatchObject({
      title: 'Restaurant 100', url: 'https://www.yelp.com/biz/restaurant-100', summary: '#100 · Yelp Top 100 US Restaurants 2026',
    })
    await expect(input.readFixed(target, async () => new Response(document))).rejects.toThrow('Incomplete Yelp award list')
    await expect(input.readFixed(target, async () => new Response(document + remainder.replace('42.', '41.')))).rejects.toThrow('Invalid Yelp award entry')
    await expect(input.readFixed(target, async () => new Response(document + remainder.replace('restaurant-91', 'restaurant%2F91')))).rejects.toThrow('Invalid Yelp award entry')
  })
})
