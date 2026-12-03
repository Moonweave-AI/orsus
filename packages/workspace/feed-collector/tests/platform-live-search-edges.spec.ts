/** Unit tests for platform live search responses that are refused, empty, or shaped differently from the happy path. */
import { describe, expect, it } from 'vitest'
import {
  queryApplePodcasts, queryAppleMusic, queryBangumi, queryCratesIo, queryCrossref, queryDblp,
  queryDockerHub, queryHuggingFace, queryMastodonPublic, queryMyAnimeList, queryNpm, queryOpenAlex,
  queryOpenReview, queryPackagist, queryRubyGems, querySteam, queryWeRead,
} from '../src/platform-live-search.ts'
import type { PlatformLiveRecord } from '../src/platform-live-search.ts'

type PlatformQuery = (
  fetchImpl: typeof fetch,
  query: string,
  limit: number,
  signal: AbortSignal,
) => Promise<PlatformLiveRecord | null>

const jsonQueries: ReadonlyArray<readonly [string, PlatformQuery]> = [
  ['Crates.io', (f, q, l, s) => queryCratesIo(f, q, l, s)],
  ['OpenReview', (f, q, l, s) => queryOpenReview(f, q, l, s)],
  ['OpenAlex', (f, q, l, s) => queryOpenAlex(f, q, l, s)],
  ['DBLP', (f, q, l, s) => queryDblp(f, q, l, s)],
  ['Docker Hub', (f, q, l, s) => queryDockerHub(f, q, l, s)],
  ['Steam', (f, q, l, s) => querySteam(f, q, l, s)],
  ['Apple Music', (f, q, l, s) => queryAppleMusic(f, q, l, s)],
  ['Mastodon', (f, q, l, s) => queryMastodonPublic(f, q, l, s)],
  ['npm', (f, q, l, s) => queryNpm(f, q, l, s)],
  ['RubyGems', (f, q, l, s) => queryRubyGems(f, q, l, s)],
  ['Packagist', (f, q, l, s) => queryPackagist(f, q, l, s)],
  ['Hugging Face', (f, q, l, s) => queryHuggingFace(f, q, l, s)],
  ['Crossref', (f, q, l, s) => queryCrossref(f, q, l, s)],
  ['Apple Podcasts', (f, q, l, s) => queryApplePodcasts(f, q, l, s)],
  ['Bangumi', (f, q, l, s) => queryBangumi(f, q, l, s)],
  ['MyAnimeList', (f, q, l, s) => queryMyAnimeList(f, q, l, s)],
]

function answering(status: number, body: unknown): typeof fetch {
  return async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('platform live search responses without usable results', () => {
  for (const [name, run] of jsonQueries) {
    it(`reports no ${name} record when the upstream refuses the request or returns no rows`, async () => {
      const signal = new AbortController().signal
      expect(await run(answering(503, { error: 'unavailable' }), 'agent', 5, signal)).toBeNull()
      expect(await run(answering(200, {}), 'agent', 5, signal)).toBeNull()
      expect(await run(answering(200, 'not an object'), 'agent', 5, signal)).toBeNull()
    })
  }

  it('reports no RubyGems or Hugging Face record when the body is not an array', async () => {
    const signal = new AbortController().signal
    expect(await queryRubyGems(answering(200, { gems: [] }), 'agent', 5, signal)).toBeNull()
    expect(await queryHuggingFace(answering(200, { models: [] }), 'agent', 5, signal)).toBeNull()
  })
})

describe('WeRead result grouping', () => {
  it('collects books from grouped results and falls back to the search URL', async () => {
    const record = await queryWeRead(answering(200, {
      results: [
        { books: [{ bookInfo: { bookId: 'b1', title: '<em>Rust</em> Book', author: 'Ann' } }] },
        { title: 'group without books' },
      ],
    }), 'rust', 5, new AbortController().signal)
    expect(record?.items).toHaveLength(1)
    expect(record?.items[0]).toMatchObject({
      id: 'weread:b1',
      title: 'Rust Book',
      author: 'Ann',
      url: `https://weread.qq.com/web/search/books?keyword=${encodeURIComponent('Rust Book')}`,
    })
  })

  it('reports no record when the response has neither books nor results', async () => {
    expect(await queryWeRead(answering(200, {}), 'rust', 5, new AbortController().signal)).toBeNull()
    expect(await queryWeRead(answering(500, {}), 'rust', 5, new AbortController().signal)).toBeNull()
  })
})

describe('Apple Podcasts genres', () => {
  it('uses the genres array of a show as its tags', async () => {
    const record = await queryApplePodcasts(answering(200, {
      results: [{
        collectionId: 7,
        collectionName: 'Agent Radio',
        collectionViewUrl: 'https://podcasts.apple.com/podcast/id7',
        primaryGenreName: 'Technology',
        genres: ['Technology', ' ', 'Podcasts', 4],
      }],
    }), 'agent', 5, new AbortController().signal)
    expect(record?.items[0]?.tags).toEqual(['Technology', 'Podcasts'])
  })
})
