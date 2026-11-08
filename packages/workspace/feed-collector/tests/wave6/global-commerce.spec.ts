/** Identity and complete-text checks for public Tripadvisor recommendations. */
import { describe, expect, it } from 'vitest'
import { parseTripadvisorArticle, parseTripadvisorRecommendations, resolveTripadvisorArticle } from '../../src/platform-batches/wave6/global-commerce.ts'

const home = 'https://www.tripadvisor.com/'
const url = home + 'Articles-laCWrxKhXLOc-8_geothermal_wonders_worth_planning_a_trip_around.html'
const identity = { id: 'article:aCWrxKhXLOc', url }
const card = `<li><a aria-hidden="true" href="${url}"><img></a><a href="${url}">8 geothermal wonders</a></li>`
const homepage = (cards = card, heading = 'Inspiration to get you going') => `<link rel="canonical" href="${home}">
  <div data-curated-shelf-id="12785"><h2>${heading}</h2><ul>${cards}</ul></div>`
const article = (canonical = url, structuredUrl = url) => `<link rel="canonical" href="${canonical}">
  <script type="application/ld+json">${JSON.stringify({ '@type': 'Article', headline: '8 geothermal wonders', url: structuredUrl,
    mainEntityOfPage: { '@id': structuredUrl }, datePublished: '2026-10-02T20:10:53.465Z' })}</script>
  <article><h1>8 geothermal wonders</h1><p>Introduction.</p><h2>Colorado</h2><p>Full first section.</p>
    <h2>British Columbia</h2><p>Final destination section.</p><aside><p>Suggested other article.</p></aside><footer><p>Share this article.</p></footer></article>`

describe('public Tripadvisor editorial recommendations', () => {
  it('uses the provider article key and only the named homepage shelf', () => {
    expect(resolveTripadvisorArticle(url)).toEqual(identity)
    expect(parseTripadvisorRecommendations(homepage())).toEqual([{ ...identity, title: '8 geothermal wonders', summary: 'Public homepage · Inspiration to get you going' }])
    expect(() => parseTripadvisorRecommendations(homepage('', 'Featured'))).toThrow('shelf unavailable')
    expect(() => parseTripadvisorRecommendations(homepage(''))).toThrow('no article cards')
    expect(() => parseTripadvisorRecommendations(homepage(card).replace(home, 'https://other.example/'))).toThrow('another homepage')
    expect(() => parseTripadvisorRecommendations(homepage(card + card))).toThrow('Invalid Tripadvisor inspiration card')
    expect(() => parseTripadvisorRecommendations(homepage(card.replaceAll(url, 'https://other.example/' + new URL(url).pathname)))).toThrow('Invalid Tripadvisor inspiration card')
  })

  it('retains every editorial section and rejects a different article before reading text', () => {
    expect(parseTripadvisorArticle(article(), identity)).toEqual({ ...identity, title: '8 geothermal wonders',
      publishedAt: '2026-10-02T20:10:53.465Z', content: { format: 'text', text: '8 geothermal wonders\n\nIntroduction.\n\nColorado\n\nFull first section.\n\nBritish Columbia\n\nFinal destination section.' } })
    expect(() => parseTripadvisorArticle(article(url.replace('aCWrxKhXLOc', 'bCWrxKhXLOc')), identity)).toThrow('another article')
    expect(() => parseTripadvisorArticle(article(url, url.replace('aCWrxKhXLOc', 'bCWrxKhXLOc')), identity)).toThrow('selected editorial article')
    expect(() => parseTripadvisorArticle(article().replace('<p>Introduction.</p>', '').replace('<p>Full first section.</p>', '').replace('<p>Final destination section.</p>', '').replace(/<h2>.*?<\/h2>/g, ''), identity)).toThrow('no editorial paragraphs')
    expect(() => parseTripadvisorArticle(article(), { ...identity, id: 'article:other' })).toThrow('Invalid Tripadvisor article identity')
  })
})
