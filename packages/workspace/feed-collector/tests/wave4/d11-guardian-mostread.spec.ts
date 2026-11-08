import { describe, expect, it } from 'vitest'
import { guardianMostReadRoutes } from '../../src/platform-batches/wave4/d11-guardian-mostread.ts'

const route = guardianMostReadRoutes[0]!
const parse = route.parse!
const article = 'https://www.theguardian.com/us-news/2026/nov/05/trump-oval-office-design-proclamation'
const liveblog = 'https://www.theguardian.com/business/live/2026/nov/06/global-stocks-tumble'

function item(rank: number, url: string, title: string): string {
  return `<li class="headline-list__item"><div class="headline-list__link" data-link-name="${rank} | text">
    <a class="fc-item__link" href="${url}"><span class="js-headline-text">${title}</span></a>
  </div></li>`
}

function body(entries: string, scope = 'most-read/'): string {
  return JSON.stringify({ html: `<div id="popular-trails"><div id="tabs-popular-1" data-link-context="${scope}">
    <ul class="headline-list">${entries}</ul></div><div data-link-context="most-read/uk">
    <ul class="headline-list">${item(1, article, 'UK alternate pane')}</ul></div></div>` })
}

describe('The Guardian Most Read', () => {
  it('keeps the cross-edition tab and its displayed ranking', () => {
    expect(route.url).toBe('https://api.nextgen.guardianapps.co.uk/most-read.json')
    const ranked = item(1, article, 'Oval Office') + item(2, liveblog, 'Stocks &amp; markets')
    expect(parse(body(ranked))).toEqual([
      { id: article, url: article, title: 'Oval Office', summary: 'Most Read · Across the Guardian · #1' },
      { id: liveblog, url: liveblog, title: 'Stocks & markets', summary: 'Most Read · Across the Guardian · #2' },
    ])
  })

  it('rejects a different edition, duplicate identity, or broken ranking', () => {
    expect(() => parse(body(item(1, article, 'Different edition'), 'most-read/uk'))).toThrow('Missing Guardian Most Read list')
    expect(() => parse(body(item(1, article, 'First') + item(2, article, 'Duplicate')))).toThrow('Duplicate Guardian Most Read article')
    expect(() => parse(body(item(2, article, 'Second')))).toThrow('Invalid Guardian Most Read entry')
    expect(() => parse(body(item(1, 'https://elsewhere.test/us-news/2026/nov/05/stocks', 'External')))).toThrow('Invalid Guardian Most Read entry')
  })
})
