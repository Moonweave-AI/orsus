import { describe, expect, it } from 'vitest'
import { hackerNewsTopRoutes } from '../../src/platform-batches/wave4/d09-hn-top.ts'

const route = hackerNewsTopRoutes[0]!
const parse = route.parse!
const first = 'https://news.ycombinator.com/item?id=50390124'
const second = 'https://news.ycombinator.com/item?id=50389333'

function item(comments: string, title: string): string {
  return `<item><title>${title}</title><link>https://example.com/</link>
    <comments>${comments}</comments></item>`
}

function feed(items: string, title = 'Hacker News'): string {
  return `<rss version="2.0"><channel><title>${title}</title><link>https://news.ycombinator.com/</link>
    <description>Front-page stories ranked by readers.</description>${items}</channel></rss>`
}

describe('Hacker News Top RSS', () => {
  it('keeps the official order and uses distinct canonical discussion IDs even for the same outbound link', () => {
    expect(route.url).toBe('https://news.ycombinator.com/rss')
    expect(parse(feed(item(first, 'One &amp; two') + item(second, 'Three')))).toEqual([
      { id: '50390124', url: first, title: 'One & two' },
      { id: '50389333', url: second, title: 'Three' },
    ])
  })

  it('rejects another feed, an unrelated discussion origin, or duplicate items', () => {
    expect(() => parse(feed(item(first, 'One'), 'Different source'))).toThrow('Invalid Hacker News front page')
    expect(() => parse(feed(item(first.replace('news.ycombinator.com', 'elsewhere.test'), 'One')))).toThrow('Invalid Hacker News front-page item')
    expect(() => parse(feed(item(first, 'One') + item(first, 'Duplicate')))).toThrow('Invalid Hacker News front-page item')
  })
})
