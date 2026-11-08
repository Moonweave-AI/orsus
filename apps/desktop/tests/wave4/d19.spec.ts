import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { wave4D19Feeds } from '../../src/feed-sources/wave4/d19.ts'

function rssPage(): IPage {
  vi.stubGlobal('DOMParser', new JSDOM('').window.DOMParser)
  function evaluate<T>(code: string): Promise<T>
  function evaluate<Args extends unknown[], T>(callback: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(callback: string | ((...args: Args) => T | Promise<T>),
    ...args: Args): Promise<Awaited<T>> {
    if (typeof callback !== 'function') throw new Error('Expected page callback')
    return await callback(...args)
  }
  return { evaluate } as IPage
}

function article(title: string, link: string, date = 'Nov 04, 2026 13:30 GMT'): string {
  return `<item><title>${title}</title><pubDate>${date}</pubDate><link>${link}</link></item>`
}

function fixture(origin: string, title: string, items: string): Response {
  return new Response(`<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>${title}</title><link>${origin}</link>${items}</channel></rss>`, {
    headers: { 'content-type': 'application/rss+xml' },
  })
}

function read(sourceName: string, flow: 'F4' | 'F5') {
  const command = wave4D19Feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing Investing.com reader')
  expect(command).toMatchObject({ browser: true, authentication: 'anonymous', maxRequests: 1 })
  return command.read
}

const noNetwork: typeof fetch = () => { throw new Error('Unexpected Host transport') }

afterEach(() => vi.unstubAllGlobals())

it('preserves the publisher order of the native Most Popular Analysis feed', async () => {
  const origin = 'https://www.investing.com'
  const first = `${origin}/analysis/sp-500-what-does-democrats-victory-mean-for-markets-200690857`
  const second = `${origin}/analysis/a-democratic-midterm-win-could-leave-america-with-a-40-trillion-hangover-200690760`
  const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(fixture(origin, 'Most Popular Analysis\n',
    article('Election &amp; markets', first) + article('Market update', second) + article('Duplicate', first)
    + article('External', 'https://third-party.test/analysis/invalid-12') + article('News', `${origin}/news/unrelated-12`)))
  await expect(read('Investing.com', 'F4')({ page: rssPage(), args: {}, fetch: noNetwork, sessionFetch })).resolves.toEqual([
    { id: '200690857', title: 'Election & markets', url: first, publishedAt: '2026-11-04T13:30:00.000Z' },
    { id: '200690760', title: 'Market update', url: second, publishedAt: '2026-11-04T13:30:00.000Z' },
  ])
  expect(sessionFetch.mock.calls[0]?.[0]).toBe(`${origin}/rss/286.rss`)
})

it('reads Chinese all-news metadata and rejects another edition, an access page, or a DTD', async () => {
  const origin = 'https://cn.investing.com'
  const link = `${origin}/news/insider-trading-news/article-93CH-3653266`
  const items = article('最新资讯', link, '2026-11-06 02:49:16')
  const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(fixture(origin, '所有资讯', items))
    .mockResolvedValueOnce(fixture(origin, 'All News', items)).mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
    .mockResolvedValueOnce(new Response(`<!DOCTYPE rss><rss><channel><title>所有资讯</title><link>${origin}</link>${items}</channel></rss>`, {
      headers: { 'content-type': 'application/rss+xml' },
    }))
  const context = { page: rssPage(), args: {}, fetch: noNetwork, sessionFetch }
  const load = read('英为财情Investing.com', 'F5')
  await expect(load(context)).resolves.toEqual([{ id: '3653266', title: '最新资讯', url: link, publishedAt: '2026-11-06 02:49:16' }])
  await expect(load(context)).rejects.toThrow('Unrecognized Investing.com RSS response')
  await expect(load(context)).rejects.toThrow('Investing.com RSS unavailable')
  await expect(load(context)).rejects.toThrow('Unrecognized Investing.com RSS response')
  expect(sessionFetch.mock.calls[0]?.[0]).toBe(`${origin}/rss/news.rss`)
})
