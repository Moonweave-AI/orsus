import { describe, expect, it } from 'vitest'
import { routes } from '../../src/routes.ts'
import { wave4D16DetailRoutes, wave4D16SearchRoutes } from '../../src/platform-batches/wave4/d16.ts'

const [search] = wave4D16SearchRoutes
const [detail] = wave4D16DetailRoutes
if (!search || !detail) throw new Error('Missing Appinn native operations')
const url = 'https://meta.appinn.net/t/8126/2'

describe('Appinn native topic search', () => {
  it('encodes the query and preserves Discourse result order and the matching reply', () => {
    expect(search.resolve('安卓 & #软件')).toEqual(new URL('https://meta.appinn.net/search.json?q=%E5%AE%89%E5%8D%93+%26+%23%E8%BD%AF%E4%BB%B6'))
    const result = search.parse(JSON.stringify({
      topics: [{ id: 8126, title: 'Android apps' }, { id: 8127, title: 'More apps' }],
      posts: [
        { id: 20745, topic_id: 8126, post_number: 1, blurb: 'Topic' },
        { id: 20746, topic_id: 8126, post_number: 2, blurb: 'Matching reply' },
        { id: 20747, topic_id: 8127, post_number: 1 },
      ],
      grouped_search_result: { post_ids: [20746, 20747, 20745] },
    }))
    expect(result).toEqual([
      { id: '8126', title: 'Android apps', url, summary: 'Matching reply' },
      { id: '8127', title: 'More apps', url: 'https://meta.appinn.net/t/8127' },
    ])
  })

  it('distinguishes empty results from search errors', () => {
    expect(search.parse('{"posts":[],"grouped_search_result":{"post_ids":[]}}')).toEqual([])
    expect(() => search.parse('{"posts":[],"grouped_search_result":{"post_ids":[],"error":"unavailable"}}')).toThrow()
    expect(() => search.parse('{"posts":[],"grouped_search_result":{"post_ids":[2]}}')).toThrow()
  })
})

describe('Appinn native post reads', () => {
  const item = { id: '8126', title: 'Android apps', url }
  const response = JSON.stringify({ id: 8126, post_stream: { posts: [
    { topic_id: 8126, post_number: 1, cooked: '<p>Topic</p>' },
    { topic_id: 8126, post_number: 2, cooked: '<p>Matching reply</p>' },
  ] } })

  it('reads the specified reply instead of the root post', () => {
    const rss = { ...item, url: 'https://meta.appinn.net/t/topic/8126?page=2#post_2' }
    expect(detail.resolve(item, 'F3')?.href).toBe('https://meta.appinn.net/t/8126/2.json')
    expect(detail.resolve(rss, 'F5')?.href).toBe('https://meta.appinn.net/t/8126/2.json')
    expect(detail.parse(response, item)).toEqual({ text: '<p>Matching reply</p>', format: 'html' })
    expect(detail.parse(response, { ...item, url: 'https://meta.appinn.net/t/8126' })).toEqual({ text: '<p>Topic</p>', format: 'html' })
    expect(detail.parse(response.replace('"id":8126', '"id":8888'), item)).toBeUndefined()
    expect(detail.parse(response.replace('"post_number":2', '"post_number":3'), item)).toBeUndefined()
  })

  it('rejects external URLs, credentials, and conflicting reply identities', () => {
    for (const url of [
      'https://elsewhere.test/t/8126/2',
      'https://secret@meta.appinn.net/t/8126/2',
      'https://meta.appinn.net/t/8126/2#post_3',
      'https://meta.appinn.net/t/8126/2?token=secret',
    ]) expect(detail.resolve({ ...item, url }, 'F3')).toBeUndefined()
  })
})

describe('Appinn public topics', () => {
  it('registers the forum RSS and retains topic identities', () => {
    const feeds = routes.filter(route => route.sourceName === '小众软件社区' && route.flow === 'F3')
    expect(feeds).toHaveLength(1)
    const [feed] = feeds
    expect(feed?.url).toBe('https://meta.appinn.net/latest.rss')
    if (!feed?.parse) throw new Error('Missing Appinn topic parser')
    const rss = (origin: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>最新話題</title>
      <link>${origin}/latest</link><description>Topics</description>
      <item><title>New topic</title><link>${origin}/t/topic/95307</link></item>
      </channel></rss>`
    expect(feed.parse(rss('https://meta.appinn.net'))).toEqual([
      { id: '95307', title: 'New topic', url: 'https://meta.appinn.net/t/topic/95307', mediaType: 'article', sourceName: '最新話題' },
    ])
    expect(() => feed.parse?.(rss('https://www.appinn.com'))).toThrow('Invalid Appinn topic feed')
  })
})
