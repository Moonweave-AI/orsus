import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { describe, expect, it, vi } from 'vitest'
import type { FeedFlow } from '../../src/types.ts'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c14.ts'

function requestAddress(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing provider request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const published = '2026-11-05T09:47:27.977Z'
const topicTime = '2026-07-21T05:30:34.973Z'

function route(sourceName: string, flow: FeedFlow) {
  const found = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)
  if (!found?.parse) throw new Error(`missing parser ${sourceName} ${flow}`)
  return { ...found, parse: found.parse }
}

describe('c14 public parsers', () => {
  it('publishes the verified Kaggle route', () => {
    expect(publicRoutes.map(item => [item.sourceName, item.flow, item.url, item.userAgent])).toEqual([
      ['Kaggle', 'F4', 'https://www.kaggle.com/api/v1/datasets/list?sortBy=hottest&page=1', DEFAULT_USER_AGENT],
    ])
    for (const item of publicRoutes) expect(item.url).not.toContain('rsshub.app')
    expect(inputSources.size).toBe(1)
  })

  it('keeps Kaggle dataset order and drops malformed rows', () => {
    const parse = route('Kaggle', 'F4').parse
    expect(parse(JSON.stringify([
      {
        id: 12284543, title: ' CASMI26 PubChem Popularity Prior ', ref: 'dmitriigluzdov/casmi26-pubchem-popularity-prior',
        lastUpdated: published, urlNullable: 'https://www.kaggle.com/datasets/dmitriigluzdov/casmi26-pubchem-popularity-prior',
      },
      { id: 10, title: 'No link', ref: 'owner/slug', lastUpdated: '2026-11-05T05:46:17.91Z' },
      { id: 12284543, title: 'Duplicate', ref: 'owner/other', lastUpdated: published },
      { id: 11, title: 'Wrong link', ref: 'owner/slug', lastUpdated: published, urlNullable: 'https://example.com/datasets/owner/slug' },
      { id: 12, title: 'Bad ref', ref: 'owner/../slug', lastUpdated: published },
      { id: 0, title: 'Zero', ref: 'owner/slug', lastUpdated: published },
      { id: 1.5, title: 'Float', ref: 'owner/slug', lastUpdated: published },
      { id: 13, title: '   ', ref: 'owner/slug', lastUpdated: published },
      { id: 14, title: 'Bad time', ref: 'owner/slug', lastUpdated: 'yesterday' },
      null,
    ]))).toEqual([
      {
        id: '12284543', title: 'CASMI26 PubChem Popularity Prior', publishedAt: published,
        url: 'https://www.kaggle.com/datasets/dmitriigluzdov/casmi26-pubchem-popularity-prior',
      },
      {
        id: '10', title: 'No link', publishedAt: '2026-11-05T05:46:17.910Z',
        url: 'https://www.kaggle.com/datasets/owner/slug',
      },
    ])
    expect(() => parse('[]')).toThrow('Invalid Kaggle datasets')
    expect(() => parse('{}')).toThrow('Invalid Kaggle datasets')
    expect(() => parse('nope')).toThrow('Invalid Kaggle datasets')
    const original = JSON.parse
    JSON.parse = () => { throw new TypeError('boom') }
    try {
      expect(() => parse('{}')).toThrow(TypeError)
    } finally {
      JSON.parse = original
    }
  })

  it('keeps Kaggle discussion order and normalizes long timestamps', async () => {
    const source = inputSources.get('Kaggle')
    const read = source?.readFixed
    const url = source?.resolve('heptapod/titanic', 'F3')
    if (!read || !url) throw new Error('missing Kaggle topic reader')
    const parse = async (body: string) => read(url, async () => new Response(body, { status: 200 }))
    expect(await parse(JSON.stringify({
      totalCount: 2,
      topics: [
        { id: 727887, title: ' thanks    ', url: '/datasets/heptapod/titanic/discussion/727887', postDate: '2026-07-21T05:30:34.973000700Z' },
        { id: 8, title: 'Other dataset', url: '/datasets/zillow/zecon/discussion/8', postDate: topicTime },
        { id: 9, title: 'Mismatched', url: '/datasets/heptapod/titanic/discussion/10', postDate: topicTime },
        { id: 727887, title: 'Duplicate', url: '/datasets/heptapod/titanic/discussion/727887', postDate: topicTime },
        { id: 15, title: 'Absolute', url: 'https://www.kaggle.com/datasets/heptapod/titanic/discussion/15', postDate: topicTime },
        null,
      ],
    }))).toEqual([
      { id: '727887', title: 'thanks', url: 'https://www.kaggle.com/datasets/heptapod/titanic/discussion/727887', publishedAt: topicTime },
      { id: '8', title: 'Other dataset', url: 'https://www.kaggle.com/datasets/zillow/zecon/discussion/8', publishedAt: topicTime },
    ])
    await expect(parse(JSON.stringify({ topics: [] }))).rejects.toThrow('Invalid Kaggle dataset topics')
    await expect(parse(JSON.stringify({ error: 'not found' }))).rejects.toThrow('Invalid Kaggle dataset topics')
  })

})

describe('c14 Kaggle resource selection', () => {
  const source = inputSources.get('Kaggle')

  it('resolves an author and a dataset, and rejects other resources', () => {
    if (!source) throw new Error('missing Kaggle input')
    expect(source.input).toBe('query')
    expect(source.flows).toEqual(['F3', 'F5'])
    expect(source.fixedOrigin).toBe('https://www.kaggle.com')
    expect(source.resolve('dmitriigluzdov', 'F5')?.href).toBe('https://www.kaggle.com/api/v1/datasets/list?sortBy=updated&page=1&user=dmitriigluzdov')
    expect(source.resolve('heptapod/titanic', 'F3')?.href).toBe('https://www.kaggle.com/api/v1/discussions.DiscussionApiService/ListDatasetTopics?ownerSlug=heptapod&datasetSlug=titanic')
    for (const [input, flow] of [
      ['dmitriigluzdov', 'F4'],
      ['heptapod/titanic', 'F5'],
      ['heptapod/titanic/extra', 'F3'],
      ['../titanic', 'F3'],
      ['', 'F5'],
      ['user name', 'F5'],
    ] as const) {
      expect(source.resolve(input, flow)).toBeUndefined()
    }
  })

  it('posts the selected dataset topics and reads the selected author', async () => {
    const read = source?.readFixed
    if (!read || !source) throw new Error('missing Kaggle reader')
    const topics = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      topics: [{ id: 727887, title: 'thanks', url: '/datasets/heptapod/titanic/discussion/727887', postDate: '2026-07-21T05:30:34.973000700Z' }],
    })))
    const topicUrl = source.resolve('heptapod/titanic', 'F3')
    if (!topicUrl) throw new Error('missing topic url')
    await expect(read(topicUrl, topics)).resolves.toEqual([
      { id: '727887', title: 'thanks', url: 'https://www.kaggle.com/datasets/heptapod/titanic/discussion/727887', publishedAt: topicTime },
    ])
    const [endpoint, init] = topics.mock.calls[0] ?? []
    expect(requestAddress(endpoint)).toBe('https://www.kaggle.com/api/v1/discussions.DiscussionApiService/ListDatasetTopics')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe(JSON.stringify({
      ownerSlug: 'heptapod', datasetSlug: 'titanic', sortBy: 'TOPIC_LIST_SORT_BY_RECENT', pageSize: 20,
    }))
    const author = vi.fn<typeof fetch>(async () => new Response(JSON.stringify([
      { id: 12805185, title: 'VQCC FeMoCo Angle Words', ref: 'dmitriigluzdov/vqcc-femoco-public-factorization', lastUpdated: published },
    ])))
    const authorUrl = source.resolve('dmitriigluzdov', 'F5')
    if (!authorUrl) throw new Error('missing author url')
    await expect(read(authorUrl, author)).resolves.toEqual([
      {
        id: '12805185', title: 'VQCC FeMoCo Angle Words', publishedAt: published,
        url: 'https://www.kaggle.com/datasets/dmitriigluzdov/vqcc-femoco-public-factorization',
      },
    ])
    expect(requestAddress(author.mock.calls[0]?.[0])).toBe(authorUrl.href)
    await expect(read(new URL('https://example.com/api/v1/datasets/list'), author)).rejects.toThrow('Invalid Kaggle resource')
  })
})
