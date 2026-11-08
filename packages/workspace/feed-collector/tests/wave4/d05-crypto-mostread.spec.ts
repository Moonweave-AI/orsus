import { describe, expect, it } from 'vitest'
import { cointelegraphMostReadRoute } from '../../src/platform-batches/wave4/d05-crypto-mostread.ts'

const parse = cointelegraphMostReadRoute.parse
if (!parse) throw new Error('Expected Cointelegraph Most read parser')

function article(slug: string, title: string, href = `/news/${slug}`) {
  return `<article data-testid="article-card" data-card-slug="${slug}" data-card-href="${href}">
    <a href="${href}"><h3 data-testid="article-card__title">${title}</h3></a>
  </article>`
}

function homepage(cards: string, period = '24h') {
  return `<main>
    <section><h2>Most read</h2>${article('commissioned-story', 'Commissioned story')}</section>
    <section>
      <div><div><h2>Most read</h2></div><span>${period}</span></div>
      <div data-testid="post-most-read" data-card-source="home_most_read">${cards}</div>
    </section>
    <section><h2>Latest</h2>${article('latest-story', 'Latest story')}</section>
  </main>`
}

describe('Cointelegraph 24-hour Most read', () => {
  it('preserves native article order from the publisher’s exact 24-hour module', () => {
    expect(parse(homepage(article('what-happened-in-crypto-today', 'Crypto today')
      + article('paraguay-president-resigns-after-collapse-ueno-digital-bank', 'Paraguay president resigns')))).toEqual([
      {
        id: '/news/what-happened-in-crypto-today', title: 'Crypto today',
        url: 'https://cointelegraph.com/news/what-happened-in-crypto-today', summary: 'Most read · 24h · #1',
      },
      {
        id: '/news/paraguay-president-resigns-after-collapse-ueno-digital-bank', title: 'Paraguay president resigns',
        url: 'https://cointelegraph.com/news/paraguay-president-resigns-after-collapse-ueno-digital-bank', summary: 'Most read · 24h · #2',
      },
    ])
  })

  it('rejects a different period, source identity or malformed ranked article', () => {
    const row = article('what-happened-in-crypto-today', 'Crypto today')
    expect(() => parse(homepage(row, '7d'))).toThrow('24-hour')
    expect(() => parse(homepage(row).replace('home_most_read', 'home_latest'))).toThrow('24-hour')
    expect(() => parse(homepage(article('wrong-site', 'Wrong source', 'https://wrong.example/news/wrong-site')))).toThrow('entry')
    expect(() => parse(homepage(row + row))).toThrow('entry')
  })
})
