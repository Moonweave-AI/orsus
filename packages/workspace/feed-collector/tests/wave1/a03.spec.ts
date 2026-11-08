import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a03.ts'

function routeParse(sourceName: string, flow: string) {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parse) throw new Error(`Missing parser: ${sourceName}/${flow}`)
  return parse
}

describe('wave 1 group a03 parsers', () => {
  it('keeps ranked Steam apps and rejects a document without top sellers', () => {
    const parse = routeParse('Steam', 'F4')
    expect(parse(JSON.stringify({ top_sellers: { items: [{ id: 10, name: ' Game ' }, { id: 'x', name: 'Bad' }, { name: 'Missing' }] } }))).toEqual([
      { id: '10', title: 'Game', url: 'https://store.steampowered.com/app/10' },
    ])
    expect(() => parse('{}')).toThrow('Invalid Steam top sellers')
    expect(() => parse(JSON.stringify({ top_sellers: {} }))).toThrow('Invalid Steam top sellers')
  })

  it('keeps public Discourse categories and rejects a document without a category list', () => {
    const parse = routeParse('Discourse站点集群', 'F2')
    expect(parse(JSON.stringify({ category_list: { categories: [
      { id: 6, name: ' Support ', slug: 'support', read_restricted: false },
      { id: 7, name: 'Hidden', slug: 'hidden', read_restricted: true },
      { id: 8, name: 'Bad', slug: 'Not Slug', read_restricted: false },
    ] } }))).toEqual([{ id: '6', title: 'Support', url: 'https://meta.discourse.org/c/support/6.rss' }])
    expect(() => parse('{}')).toThrow('Invalid Discourse categories')
  })

  it('keeps WordPress posts and rejects a document that is not a post list', () => {
    const parse = routeParse('博客CMS公开API', 'F5')
    expect(parse(JSON.stringify([
      { id: 3, title: { rendered: ' <em>Beta</em> ' }, link: 'https://wordpress.org/news/beta/', date: '2026-11-03T15:45:29' },
      { id: 4, title: { rendered: 'Plain' }, link: 'http://wordpress.org/news/plain/' },
      { id: 5, title: { rendered: '<em></em>' }, link: 'https://wordpress.org/news/empty/' },
    ]))).toEqual([{ id: '3', title: 'Beta', url: 'https://wordpress.org/news/beta/', publishedAt: '2026-11-03T15:45:29' }])
    expect(() => parse('{}')).toThrow('Invalid WordPress posts')
  })
})

describe('wave 1 group a03 resource selectors', () => {
  const apple = inputSources.get('Apple Podcasts')!
  const substack = inputSources.get('Substack邮件订阅')!
  const cnblogs = inputSources.get('博客园')!

  it('reads a selected Apple Podcast show separately from its episodes', () => {
    const parse = apple.parse!
    expect(apple.resolve(' 1465334342 ', 'F2')?.href).toBe('https://itunes.apple.com/lookup?id=1465334342&entity=podcast')
    expect(apple.resolve('1465334342', 'F5')?.href).toBe('https://itunes.apple.com/lookup?id=1465334342&entity=podcastEpisode&limit=50')
    expect(apple.resolve('12a', 'F5')).toBeUndefined()
    expect(apple.resolve('1465334342', 'F4')).toBeUndefined()
    expect(parse(JSON.stringify({ results: [
      { kind: 'podcast', trackId: 1, trackName: 'Show', trackViewUrl: 'https://podcasts.apple.com/show' },
      { kind: 'podcast-episode', trackId: 2, trackName: ' Episode ', trackViewUrl: 'https://podcasts.apple.com/episode', releaseDate: '2026-01-02T00:00:00Z' },
      { kind: 'podcast-episode', trackId: 3, trackName: 'Dropped', trackViewUrl: 'http://podcasts.apple.com/bad' },
    ] }))).toEqual([{ id: '2', title: 'Episode', url: 'https://podcasts.apple.com/episode', publishedAt: '2026-01-02T00:00:00Z' }])
    expect(parse(JSON.stringify({ results: [{ kind: 'podcast', trackId: 1, trackName: ' Show ', trackViewUrl: 'https://podcasts.apple.com/show' }] }))).toEqual([
      { id: '1', title: 'Show', url: 'https://podcasts.apple.com/show' },
    ])
    expect(() => parse('{}')).toThrow('Invalid Apple Podcasts lookup')
  })

  it('accepts a Substack publication slug and a 博客园 blog id', () => {
    expect(substack.resolve(' On ', 'F5')?.href).toBe('https://on.substack.com/feed')
    expect(substack.resolve('on.substack.com', 'F5')).toBeUndefined()
    expect(substack.resolve('on', 'F2')).toBeUndefined()
    expect(cnblogs.resolve(' 22886 ', 'F5')?.href).toBe('https://feed.cnblogs.com/blog/u/22886/rss/')
    expect(cnblogs.resolve('0', 'F5')).toBeUndefined()
    expect(cnblogs.resolve('22886', 'F4')).toBeUndefined()
  })
})
