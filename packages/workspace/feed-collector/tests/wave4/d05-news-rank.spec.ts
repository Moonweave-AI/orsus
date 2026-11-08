import { expect, it } from 'vitest'
import { marketWatchMostPopularRoute } from '../../src/platform-batches/wave4/d05-news-rank.ts'

const parse = marketWatchMostPopularRoute.parse
if (!parse) throw new Error('Expected MarketWatch Most Popular parser')

const first = {
  id: 'WP-MKTW-0005333470', headline: 'Factory will shift production',
  source: 'marketwatch', type: 'article', timestampUtc: '2026-11-06T10:51:00Z',
  url: 'https://www.marketwatch.com/story/is-it-the-end-of-the-cybertruck-3e33cafd?mod=MostPopular',
}
const second = {
  ...first, id: 'WP-MKTW-0005331042', headline: 'Tech stocks log worst day since 2020',
  url: 'https://www.marketwatch.com/story/tech-stocks-log-worst-day-since-2020-56109845', timestampUtc: '2026-11-05T22:49:00Z',
}

it('uses the order and publication timestamps of the provider Most Popular stream', () => {
  expect(parse(JSON.stringify({ mostPopular: [second, first] }))).toEqual([
    {
      id: '/story/tech-stocks-log-worst-day-since-2020-56109845', title: second.headline, url: second.url,
      publishedAt: '2026-11-05T22:49:00.000Z', summary: 'Most Popular · #1',
    },
    {
      id: '/story/is-it-the-end-of-the-cybertruck-3e33cafd', title: first.headline, url: first.url.split('?')[0],
      publishedAt: '2026-11-06T10:51:00.000Z', summary: 'Most Popular · #2',
    },
  ])
})

it('rejects latest, market quote, and non-MarketWatch content', () => {
  expect(() => parse(JSON.stringify({ latest: [first] }))).toThrow('Most Popular response')
  expect(() => parse(JSON.stringify({ mostPopular: [{ ...first, url: 'https://www.marketwatch.com/investing/stock/tsla' }] }))).toThrow('entry')
  expect(() => parse(JSON.stringify({ mostPopular: [{ ...first, source: 'barrons' }] }))).toThrow('entry')
})
