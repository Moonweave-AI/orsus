/** Catalog tests for verified wave 5 batch e05 search. */
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it } from 'vitest'
import FeedController from '../../src/index.ts'
import { nativeFeedSearchRoutes, type NativeFeedSearchRoute } from '../../src/public-api.ts'
import { routes } from '../../src/routes.ts'
import {
  wave5E05DetailRoutes,
  wave5E05Inputs,
  wave5E05Routes,
  wave5E05SearchRoutes,
} from '../../src/platform-batches/wave5/e05.ts'

const hackerOneFixture = JSON.stringify({
  data: [{
    id: 510152,
    type: 'hacktivity_item',
    attributes: {
      title: 'Stored input on a public sign-in page',
      url: 'https://hackerone.com/reports/510152',
      disclosed: true,
      votes: 3,
      vulnerability_information: 'The public report describes a stored input issue.',
    },
  }],
})

const stocktwitsFixture = JSON.stringify({
  results: [
    { type: 'symbol', title: 'NVIDIA Corp', symbol: 'NVDA', exchange: 'NASDAQ', id: 2925 },
    { type: 'user', title: 'Ignored', symbol: 'someone', id: 1 },
  ],
})

function search(sourceName: string): NativeFeedSearchRoute {
  const route = wave5E05SearchRoutes.find(candidate => candidate.sourceName === sourceName)
  if (!route || route.instance === true) throw new Error(`Missing search route: ${sourceName}`)
  return route
}

describe('wave 5 e05 host search', () => {
  it('keeps fixed collections and detail routes empty', () => {
    expect(wave5E05Inputs).toEqual([])
    expect(wave5E05Routes).toEqual([])
    expect(wave5E05DetailRoutes).toEqual([])
    expect(routes.some(route => route.url === 'https://www.reuters.com/authors/')).toBe(false)
    expect(routes.some(route => route.url === 'https://venturebeat.com/trending/')).toBe(false)
    expect(routes.some(route => route.url === 'https://www.yelp.com/collections/featured')).toBe(false)
    expect(routes.some(route => route.url === 'https://www.tripadvisor.com/Articles')).toBe(false)
    expect(routes.some(route => route.url === 'https://www.expedia.com/stories/')).toBe(false)
  })

  it('parses disclosed HackerOne reports in vote order', () => {
    const route = search('HackerOne公开披露')
    expect(nativeFeedSearchRoutes).toContain(route)
    expect(route.flow).toBe('F4')
    const url = route.resolve('stored xss')
    expect(url.origin).toBe('https://api.hackerone.com')
    expect(url.pathname).toBe('/v1/hackers/hacktivity')
    expect(url.searchParams.get('queryString')).toBe('disclosed:true AND stored xss')
    expect(url.searchParams.get('sort')).toBe('-votes')
    expect(url.searchParams.get('page[size]')).toBe('20')
    expect(() => route.resolve('xss OR private')).toThrow('Invalid HackerOne search query')
    expect(route.parse(hackerOneFixture, 'stored xss')).toEqual([{
      id: '510152',
      title: 'Stored input on a public sign-in page',
      url: 'https://hackerone.com/reports/510152',
      summary: 'Votes · 3',
      content: { text: 'The public report describes a stored input issue.', format: 'text' },
    }])
    const hidden = JSON.stringify({
      data: [{ id: 1, type: 'hacktivity_item', attributes: { title: 'Hidden', url: 'https://hackerone.com/reports/1', disclosed: false } }],
    })
    expect(() => route.parse(hidden, 'stored xss')).toThrow('Invalid HackerOne search results')
    expect(() => route.parse('{"data":{}}', 'stored xss')).toThrow('Invalid HackerOne search response')
  })

  it('parses Stocktwits symbol matches', () => {
    const route = search('Stocktwits')
    expect(nativeFeedSearchRoutes).toContain(route)
    expect(route.flow).toBe('F4')
    expect(route.resolve('nvidia').href).toBe('https://api.stocktwits.com/api/2/search/symbols.json?q=nvidia')
    expect(() => route.resolve('   ')).toThrow('Invalid Stocktwits search query')
    expect(route.parse(stocktwitsFixture, 'nvidia')).toEqual([{
      id: 'NVDA',
      title: 'NVIDIA Corp',
      url: 'https://stocktwits.com/symbol/NVDA',
      summary: 'NASDAQ',
    }])
    expect(route.parse('{"results":[]}', 'nvidia')).toEqual([])
    expect(() => route.parse('{"results":[{"type":"symbol","title":"","symbol":"NVDA"}]}', 'nvidia'))
      .toThrow('Invalid Stocktwits symbol search results')
  })

  it('exposes the verified searches in the host catalog', () => {
    const ctx = new Context()
    ctx.provide('credentials', {})
    const owner = ctx.extend({ invocation: { peer: { principal: { kind: 'owner' } } } })
    const controller = new FeedController(owner, FeedController.Config({}))
    const byName = new Map(controller.catalog().map(source => [source.name, source]))
    expect(byName.get('HackerOne公开披露')?.capabilities?.nativeSearch).toBe(true)
    expect(byName.get('HackerOne公开披露')?.nativeSearchFlows).toContain('F4')
    expect(byName.get('Stocktwits')?.nativeSearchFlows).toContain('F4')
    expect(routes.some(route => route.sourceName === 'Stocktwits' && route.flow === 'F4')).toBe(false)
  })
})
