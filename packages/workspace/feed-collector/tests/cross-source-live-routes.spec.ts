/** Tests how FeedController reports cross-source live search when fixed public routes fail or no live query runs. */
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
import type { FeedSourceId } from '../src/types.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function withFeeds(
  fetchImpl: typeof fetch,
  run: (feeds: FeedController, hackerNewsId: FeedSourceId) => Promise<void>,
): Promise<void> {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  vi.stubGlobal('fetch', vi.fn(fetchImpl))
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
    const hackerNews = feeds.catalog().find(row => row.name === 'Hacker News')
    if (!hackerNews) throw new Error('Expected the Hacker News catalog source')
    await run(feeds, brandString<FeedSourceId>(hackerNews.id))
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
}

describe('cross-source live search for a selected source', () => {
  it('marks the result partial when the fixed public route answers with an error and nothing else is found', async () => {
    await withFeeds(async () => new Response('down', { status: 503 }), async (feeds, source) => {
      const result = await feeds.search({ mode: 'all', source, query: 'agents', live: true })
      expect(result).toMatchObject({ status: 'ok', mode: 'all', items: [], partial: true })
    })
  })

  it('retains the items of a fixed public route that answers', async () => {
    await withFeeds(async () => Response.json({
      hits: [{ objectID: '31', title: 'Agents from the route', url: 'https://news.example.org/route' }],
    }), async (feeds, source) => {
      const result = await feeds.search({ mode: 'all', source, query: 'agents', live: true })
      expect(result.status).toBe('ok')
      if (result.status !== 'ok') return
      expect(result.items.map(hit => hit.item.title)).toContain('Agents from the route')
      expect(result.partial).not.toBe(true)
    })
  })

  it('keeps the result complete when other live hits exist although the fixed route failed', async () => {
    await withFeeds(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('hitsPerPage=30')) return new Response('down', { status: 503 })
      return Response.json({ hits: [{ objectID: '77', title: 'Agents in production', url: 'https://news.example.org/agents' }] })
    }, async (feeds, source) => {
      const result = await feeds.search({ mode: 'all', source, query: 'agents', live: true, limit: 7 })
      expect(result.status).toBe('ok')
      if (result.status !== 'ok') return
      expect(result.items.map(hit => hit.item.title)).toEqual(['Agents in production'])
      expect(result.partial).not.toBe(true)
    })
  })

  it('marks the result partial when the fixed public route cannot build its URL', async () => {
    await withFeeds(async () => new Response('', { status: 404 }), async (feeds) => {
      const tumblr = feeds.catalog().find(row => row.name === 'Tumblr博客')
      if (!tumblr) throw new Error('Expected the Tumblr catalog source')
      // A lone surrogate makes encodeURIComponent throw while the route resolves its URL.
      const result = await feeds.search({ mode: 'all', source: brandString<FeedSourceId>(tumblr.id), query: '\ud800', live: true })
      expect(result).toMatchObject({ status: 'ok', mode: 'all', partial: true })
    })
  })

  it('does not mark a source-less live search partial when every live route answers', async () => {
    await withFeeds(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('hn.algolia.com')) {
        return Response.json({ hits: [{ objectID: '5', title: 'Agents weekly', url: 'https://news.example.org/weekly' }] })
      }
      return new Response('', { status: 404 })
    }, async (feeds) => {
      const result = await feeds.search({ mode: 'all', query: 'agents', live: true })
      expect(result.status).toBe('ok')
      if (result.status !== 'ok') return
      expect(result.items.map(hit => hit.item.title)).toContain('Agents weekly')
      expect(result.partial).not.toBe(true)
    })
  })

  it('skips live search when the query is blank', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }))
    await withFeeds(fetchImpl, async (feeds, source) => {
      const result = await feeds.search({ mode: 'all', source, query: '   ', live: true })
      expect(result).toMatchObject({ status: 'ok', mode: 'all', items: [] })
      expect(fetchImpl).not.toHaveBeenCalled()
    })
  })
})
