import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'
import { canonicalItemUrl, mergeAndRankCrossSourceHits } from '../src/cross-source-search.ts'
import type { FeedItemRef, FeedSearchHit, FeedSourceId } from '../src/types.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('free cross-source search', () => {
  it('deduplicates canonical URLs, filters mediaType, and ranks title matches highest', () => {
    expect(canonicalItemUrl('https://Example.com/post/42/?utm_source=x&ref=hn#top'))
      .toBe('https://example.com/post/42')

    const hits: FeedSearchHit[] = [
      {
        ref: brandString<FeedItemRef>('a'.repeat(64)),
        source: brandString<FeedSourceId>('src-1'),
        fetchedAt: '2026-12-01T10:00:00Z',
        item: {
          id: 'vid-1',
          title: 'Rust Async Walkthrough',
          url: 'https://www.youtube.com/watch?v=abc12345678',
          mediaType: 'video',
          durationText: '14:20',
          coverUrl: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
          author: 'Dev Channel',
        },
      },
      {
        ref: brandString<FeedItemRef>('b'.repeat(64)),
        source: brandString<FeedSourceId>('src-2'),
        origin: 'discovery',
        fetchedAt: '2026-12-01T09:00:00Z',
        item: {
          id: 'art-1',
          title: 'Rust Compiler Notes',
          url: 'https://blog.example.org/rust-notes?utm_campaign=rss',
          mediaType: 'article',
          excerpt: 'Shallow discovery copy.',
        },
      },
      {
        ref: brandString<FeedItemRef>('c'.repeat(64)),
        source: brandString<FeedSourceId>('src-1'),
        fetchedAt: '2026-12-01T11:00:00Z',
        item: {
          id: 'art-1-rich',
          title: 'Rust Compiler Notes',
          url: 'https://blog.example.org/rust-notes/',
          mediaType: 'article',
          author: 'Mara',
          coverUrl: 'https://blog.example.org/cover.png',
          excerpt: 'Richer retained article excerpt.',
        },
      },
    ]

    const all = mergeAndRankCrossSourceHits(hits, 'rust', undefined, 10)
    expect(all.items).toHaveLength(2)
    expect(all.items.find(h => h.item.title === 'Rust Compiler Notes')?.item.author).toBe('Mara')

    const videosOnly = mergeAndRankCrossSourceHits(hits, 'rust', 'video', 10)
    expect(videosOnly.items).toHaveLength(1)
    expect(videosOnly.items[0]?.item.mediaType).toBe('video')
  })

  it('searches across collected sources and live public discovery without specifying source, degrading gracefully on upstream failure', async () => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('hn.algolia.com')) {
        return new Response(JSON.stringify({
          hits: [{
            objectID: '991',
            title: 'Agentic Feed Reader Architecture',
            url: 'https://news.example.org/agentic-feed',
            author: 'pg',
            created_at: '2026-12-01T12:00:00Z',
            points: 320,
            num_comments: 88,
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('api.github.com')) {
        return new Response(JSON.stringify({
          items: [{
            full_name: 'moonweave/agentic-feeds',
            html_url: 'https://github.com/moonweave/agentic-feeds',
            description: 'Cross-source agentic feed tooling',
            owner: { login: 'moonweave', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
            updated_at: '2026-12-01T11:00:00Z',
            language: 'TypeScript',
            topics: ['feeds', 'agents'],
            stargazers_count: 420,
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('export.arxiv.org')) {
        throw new Error('arXiv upstream timeout')
      }
      return new Response('not found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    try {
      await ctx.plugin(Storage)
      ctx.storage.backend.register('memory', new MemoryStorageBackend())
      const facility = new DomainFacility(ctx, { backend: 'memory' })
      ctx.storage.mount('domain', facility)
      ctx.provide('storageDomain', facility)
      await ctx.plugin(TypertRegistry)
      await ctx.plugin(MemoryCredentials)
      await ctx.plugin(FeedController, FeedController.Config({}))

      const invocation: RemoteInvocation = {
        peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
        signal: new AbortController().signal, uplink: async function* () {},
      }
      const feeds = ctx.extend({ invocation }).feedController

      const result = await feeds.search({ query: 'agentic', mode: 'all', limit: 20, live: true })
      expect(result.status).toBe('ok')
      if (result.status !== 'ok') throw new Error('Expected ok cross-source result')
      expect(result.mode).toBe('all')
      expect(result.partial).toBe(true)
      expect(result.items.map(hit => hit.item.title)).toEqual(expect.arrayContaining([
        'Agentic Feed Reader Architecture',
        'moonweave/agentic-feeds',
      ]))
      const hnHit = result.items.find(hit => hit.item.title === 'Agentic Feed Reader Architecture')
      expect(hnHit?.item).toMatchObject({
        sourceName: 'Hacker News',
        author: 'pg',
        mediaType: 'article',
      })
      const ghHit = result.items.find(hit => hit.item.title === 'moonweave/agentic-feeds')
      expect(ghHit?.item).toMatchObject({
        sourceName: 'GitHub',
        author: 'moonweave',
        tags: ['TypeScript', 'feeds', 'agents'],
      })
    } finally {
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })
})
