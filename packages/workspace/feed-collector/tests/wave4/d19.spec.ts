import { expect, it, vi } from 'vitest'
import { wave4D19Inputs } from '../../src/platform-batches/wave4/d19.ts'

const ORIGIN = 'https://cn.investing.com'
const source = wave4D19Inputs.get('英为财情Investing.com')
if (!source?.readFixed) throw new Error('Missing Chinese Investing.com selected RSS reader')
const read = source.readFixed

function feed(title: string, links: string[]): Response {
  const items = links.map(link => `<item><title>财经资讯</title><link>${link}</link><pubDate>2026-11-06 06:16:46</pubDate></item>`)
  return new Response(`<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>${title}</title><link>${ORIGIN}</link>${items.join('')}</channel></rss>`,
    { headers: { 'content-type': 'application/rss+xml; charset=UTF-8' } })
}

it('selects the publisher section by exact supported alias or Chinese name', () => {
  expect(source.resolve(' Forex ', 'F2')?.href).toBe(`${ORIGIN}/rss/news_1.rss`)
  expect(source.resolve('宏观与市场资讯', 'F2')?.href).toBe(`${ORIGIN}/rss/news_14.rss`)
  expect(source.resolve('stocks', 'F5')).toBeUndefined()
  expect(source.resolve(`${ORIGIN}/rss/news_1.rss`, 'F2')).toBeUndefined()
})

it('requires the selected native feed and retains distinct same-edition news links', async () => {
  const url = source.resolve('forex', 'F2')!
  const item = `${ORIGIN}/news/forex-news/article-93CH-3653569`
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(feed('所有资讯', [item]))
    .mockResolvedValueOnce(feed('外汇资讯', [item, item, 'https://evil.example/news/forex-news/article-82', `${ORIGIN}/analysis/article-12`]))
  await expect(read(url, fetch)).rejects.toThrow('Unexpected Investing.com RSS section')
  await expect(read(url, fetch)).resolves.toEqual([{ id: '3653569', title: '财经资讯', url: item, publishedAt: '2026-11-06 06:16:46' }])
  expect(fetch).toHaveBeenLastCalledWith(url, { headers: { accept: 'application/rss+xml' } })
  await expect(read(new URL('https://example.com/rss/news_1.rss'), fetch)).rejects.toThrow('Invalid Investing.com RSS section')
  expect(fetch).toHaveBeenCalledTimes(2)
})
