/** `scholar_cache`: hits, cutoff filtering after the cache, freshness, eviction, durability, and the row schema. */

import { afterEach, describe, expect, it } from 'vitest'
import {
  ScholarServiceImpl,
  cacheEntrySchema,
  createMemoryCacheStore,
  scholarCacheKey,
  type ScholarCacheEntry,
} from '../src/index.ts'
import { AutoClock, bootScholar, recorded, rejectedWith, reply, scripted, specFor, type BootedScholar } from './support/harness.ts'
import { MemoryStorageMedia } from '@moonweaveai/cantilune-agent-loop-testkit'

let booted: BootedScholar | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const SEARCH = () => recorded('openalex-search.json')

describe('cache hits', () => {
  it('answers a repeated search from the cache without a request or a wait', async () => {
    const script = scripted(SEARCH)
    booted = await bootScholar({ transport: script.transport })

    const first = await booted.scholar.search({ source: 'openalex', query: 'attention', limit: 5 })
    const second = await booted.scholar.search({ source: 'openalex', query: '  attention ', limit: 5 })

    expect(first.cached).toBe(false)
    expect(second.cached).toBe(true)
    expect(second.papers).toEqual(first.papers)
    expect(script.seen).toHaveLength(1)
    expect(booted.clock.sleeps).toEqual([])
  })

  it('keys by source, operation, query, and limit', async () => {
    const script = scripted(SEARCH)
    booted = await bootScholar({ transport: script.transport })

    await booted.scholar.search({ source: 'openalex', query: 'attention', limit: 5 })
    await booted.scholar.search({ source: 'openalex', query: 'attention', limit: 6 })
    await booted.scholar.search({ source: 'openalex', query: 'other', limit: 5 })

    expect(script.seen).toHaveLength(3)
    const a = scholarCacheKey('openalex', 'search', { query: 'q', limit: 1 })
    expect(scholarCacheKey('openalex', 'search', { limit: 1, query: 'q' })).toBe(a)
    expect(scholarCacheKey('crossref', 'search', { query: 'q', limit: 1 })).not.toBe(a)
    expect(scholarCacheKey('openalex', 'lookup', { query: 'q', limit: 1 })).not.toBe(a)
  })

  it('applies publishedBefore after the cache and counts what it removed', async () => {
    const script = scripted(SEARCH)
    booted = await bootScholar({ transport: script.transport })
    const request = { source: 'openalex', query: 'attention' } as const

    await booted.scholar.search(request)
    const sameDay = await booted.scholar.search({ ...request, publishedBefore: '2017-06-12' })
    const dayBefore = await booted.scholar.search({ ...request, publishedBefore: '2017-06-11' })

    expect(script.seen).toHaveLength(1)
    expect(sameDay).toMatchObject({ cached: true, excluded: 1 })
    expect(sameDay.papers.map(paper => paper.id)).toEqual(['W2963403868'])
    expect(dayBefore).toMatchObject({ excluded: 2, papers: [] })
  })

  it('treats a year or month as ending on its last day', async () => {
    const script = scripted(() => recorded('crossref-search.json'))
    booted = await bootScholar({ transport: script.transport })
    const request = { source: 'crossref', query: 'x' } as const

    expect((await booted.scholar.search({ ...request, publishedBefore: '2017-12-30' })).papers.map(paper => paper.publishedAt)).toEqual(['2015-05-28'])
    expect((await booted.scholar.search({ ...request, publishedBefore: '2017-12-31' })).papers.map(paper => paper.publishedAt)).toEqual(['2015-05-28', '2017'])
    const lookup = scripted(() => recorded('crossref-work.json'))
    await booted.dispose()
    booted = await bootScholar({ transport: lookup.transport })
    await rejectedWith(booted.scholar.lookup({ source: 'crossref', id: '10.1038/nature14539', publishedBefore: '2015-05-30' }), 'SCHOLAR_NOT_FOUND')
    expect((await booted.scholar.lookup({ source: 'crossref', id: '10.1038/nature14539', publishedBefore: '2015-05-31' })).cached).toBe(true)
  })

  it('caches lookups, open-access statuses, and daily listings', async () => {
    const script = scripted((_request, url) => url.hostname === 'api.unpaywall.org' ? recorded('unpaywall.json') : url.pathname.includes('daily') ? recorded('huggingface-daily.json') : recorded('openalex-work.json'))
    booted = await bootScholar({ transport: script.transport })

    await booted.scholar.lookup({ source: 'openalex', id: 'W2963403868' })
    const lookup = await booted.scholar.lookup({ source: 'openalex', id: 'W2963403868' })
    await booted.scholar.openAccess({ doi: '10.1038/nature14539' })
    const access = await booted.scholar.openAccess({ doi: '10.1038/NATURE14539' })
    await booted.scholar.dailyPapers({ date: '2024-12-02' })
    const daily = await booted.scholar.dailyPapers({ date: '2024-12-02' })
    await booted.scholar.dailyPapers({ date: '2024-12-03' })

    expect([lookup.cached, access.cached, daily.cached]).toEqual([true, true, true])
    expect(script.seen).toHaveLength(4)
  })
})

describe('freshness and eviction', () => {
  it('refetches after cacheTtlMs and replaces the stale row', async () => {
    const script = scripted(SEARCH)
    booted = await bootScholar({ transport: script.transport, config: { contact: 'x@example.invalid', cacheTtlMs: 60_000 } })
    const request = { source: 'openalex', query: 'attention' } as const

    await booted.scholar.search(request)
    booted.clock.advance(59_999)
    expect((await booted.scholar.search(request)).cached).toBe(true)
    booted.clock.advance(1)
    expect((await booted.scholar.search(request)).cached).toBe(false)
    expect((await booted.scholar.search(request)).cached).toBe(true)
    expect(script.seen).toHaveLength(2)
  })

  it('stores nothing when cacheTtlMs is zero', async () => {
    const script = scripted(SEARCH)
    booted = await bootScholar({ transport: script.transport, config: { contact: 'x@example.invalid', cacheTtlMs: 0 } })

    await booted.scholar.search({ source: 'openalex', query: 'attention' })
    const again = await booted.scholar.search({ source: 'openalex', query: 'attention' })

    expect(again.cached).toBe(false)
    expect(script.seen).toHaveLength(2)
  })

  it('evicts the oldest rows beyond cacheMaxEntries', async () => {
    const script = scripted(SEARCH)
    booted = await bootScholar({ transport: script.transport, config: { contact: 'x@example.invalid', cacheMaxEntries: 2 } })
    for (const query of ['one', 'two', 'three']) {
      await booted.scholar.search({ source: 'openalex', query })
      booted.clock.advance(1)
    }

    expect((await booted.scholar.search({ source: 'openalex', query: 'three' })).cached).toBe(true)
    expect((await booted.scholar.search({ source: 'openalex', query: 'two' })).cached).toBe(true)
    expect((await booted.scholar.search({ source: 'openalex', query: 'one' })).cached).toBe(false)
  })

  it('breaks eviction ties between rows stored in the same millisecond by key', async () => {
    const store = createMemoryCacheStore()
    const script = scripted(SEARCH)
    const spec = specFor({ cacheMaxEntries: 1, minIntervalMs: { openalex: 0 } })
    const service = new ScholarServiceImpl({ spec, transport: script.transport, store, clock: new AutoClock() })

    await service.search({ source: 'openalex', query: 'one' })
    await service.search({ source: 'openalex', query: 'two' })

    const keys = [scholarCacheKey('openalex', 'search', { query: 'one', limit: 10 }), scholarCacheKey('openalex', 'search', { query: 'two', limit: 10 })]
    expect(store.stored().map(row => row.key)).toEqual([keys.sort()[1]])
  })

  it('replaces a row that holds another payload kind under the same key', async () => {
    const store = createMemoryCacheStore()
    const clock = new AutoClock()
    const key = scholarCacheKey('openalex', 'search', { query: 'x', limit: 10 })
    await store.put(key, { source: 'openalex', operation: 'search', storedAt: 0, expiresAt: clock.now().getTime() + 1000, payload: { kind: 'open-access', openAccess: { doi: '10.1/x', isOpenAccess: false, locations: [] } } })
    const script = scripted(SEARCH)
    const service = new ScholarServiceImpl({ spec: specFor(), transport: script.transport, store, clock })

    const result = await service.search({ source: 'openalex', query: 'x' })

    expect(result.cached).toBe(false)
    expect(store.get(key)?.payload.kind).toBe('papers')
  })
})

describe('durability', () => {
  it('serves cached results after a restart without a request', async () => {
    const media = new MemoryStorageMedia()
    const clock = new AutoClock()
    const first = scripted(SEARCH)
    booted = await bootScholar({ media, clock, transport: first.transport })
    const written = await booted.scholar.search({ source: 'openalex', query: 'attention' })
    await booted.dispose()

    const second = scripted(() => reply(500))
    booted = await bootScholar({ media, clock, transport: second.transport })
    const read = await booted.scholar.search({ source: 'openalex', query: 'attention' })

    expect(read.cached).toBe(true)
    expect(read.papers).toEqual(written.papers)
    expect(second.seen).toHaveLength(0)
  })
})

describe('row schema', () => {
  const entry: ScholarCacheEntry = {
    source: 'openalex',
    operation: 'search',
    storedAt: 1,
    expiresAt: 2,
    payload: { kind: 'papers', papers: [{ source: 'openalex', id: 'W1', title: 't', authors: ['a'] }] },
  }

  it('round-trips an entry and rejects an unknown source or negative time', () => {
    expect(cacheEntrySchema.parse(entry)).toEqual(entry)
    expect(cacheEntrySchema.safeParse({ ...entry, source: 'google-scholar' }).success).toBe(false)
    expect(cacheEntrySchema.safeParse({ ...entry, storedAt: -1 }).success).toBe(false)
    expect(cacheEntrySchema.safeParse({ ...entry, payload: { kind: 'unknown' } }).success).toBe(false)
  })

  it('deletes rows from the memory store', async () => {
    const store = createMemoryCacheStore()
    const key = scholarCacheKey('openalex', 'search', { query: 'x' })
    await store.put(key, entry)
    await store.delete(key)
    expect(store.get(key)).toBeUndefined()
    expect(store.stored()).toEqual([])
  })
})
