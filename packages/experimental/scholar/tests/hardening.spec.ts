/** Failure paths: queued waiters, malformed responses, timer and TTL bounds, teardown ordering, and cache store failures. */

import { afterEach, describe, expect, it } from 'vitest'
import {
  Config,
  ScholarError,
  ScholarServiceImpl,
  createMemoryCacheStore,
  resolveScholarSpec,
  type ScholarCacheEntry,
  type ScholarCacheStore,
} from '../src/index.ts'
import { SpacingGate, sleep } from '../src/fetcher.ts'
import { AutoClock, BASE_CONFIG, bootScholar, recorded, rejectedWith, reply, scripted, specFor, type BootedScholar } from './support/harness.ts'

let booted: BootedScholar | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const aborted = (): Error => new ScholarError('wait aborted by the caller', 'SCHOLAR_ABORTED')

describe('sleep', () => {
  it('rejects at once for a signal that is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(sleep(new AutoClock(), 10, aborted, controller.signal)).rejects.toMatchObject({ code: 'SCHOLAR_ABORTED' })
  })

  it('rejects when the signal fires during the wait', async () => {
    const clock = new AutoClock()
    clock.hold = true
    const controller = new AbortController()
    const waiting = sleep(clock, 10, aborted, controller.signal)
    controller.abort()
    await expect(waiting).rejects.toMatchObject({ code: 'SCHOLAR_ABORTED' })
  })
})

describe('SpacingGate', () => {
  it('releases a queued caller at once when its signal fires, while earlier callers keep waiting', async () => {
    const clock = new AutoClock()
    clock.hold = true
    const gate = new SpacingGate(clock, 1500, aborted)
    await gate.acquire(undefined)
    const second = gate.acquire(undefined)
    const controller = new AbortController()
    const third = gate.acquire(controller.signal)
    await Promise.resolve()

    controller.abort()

    // The clock still holds the second caller's sleep, so this settles only if the third left the line by itself.
    await expect(third).rejects.toMatchObject({ code: 'SCHOLAR_ABORTED' })
    clock.release()
    await second
  })

  it('keeps the order of the callers that stay when one leaves the line', async () => {
    const clock = new AutoClock()
    clock.hold = true
    const gate = new SpacingGate(clock, 1000, aborted)
    await gate.acquire(undefined)
    const order: string[] = []
    const second = gate.acquire(undefined).then(() => { order.push('second') })
    const controller = new AbortController()
    const leaving = gate.acquire(controller.signal)
    const fourth = gate.acquire(undefined).then(() => { order.push('fourth') })
    await Promise.resolve()
    controller.abort()
    await expect(leaving).rejects.toMatchObject({ code: 'SCHOLAR_ABORTED' })
    await Promise.resolve()
    expect(order).toEqual([])

    clock.release()
    await Promise.all([second, fourth])

    expect(order).toEqual(['second', 'fourth'])
  })

  it('refuses a queued caller whose signal is already aborted, and removes its listener from a live signal', async () => {
    const clock = new AutoClock()
    clock.hold = true
    const gate = new SpacingGate(clock, 1000, aborted)
    await gate.acquire(undefined)
    const second = gate.acquire(undefined)

    await expect(gate.acquire(AbortSignal.abort())).rejects.toMatchObject({ code: 'SCHOLAR_ABORTED' })

    const controller = new AbortController()
    clock.release()
    await second
    await gate.acquire(controller.signal)
    controller.abort()
  })
})

describe('malformed responses', () => {
  it('maps markup the XML parser throws on to a typed error that holds no response text', async () => {
    const script = scripted(() => reply(200, '<<<secret-looking-text'))
    booted = await bootScholar({ transport: script.transport })

    const error = await rejectedWith(booted.scholar.search({ source: 'arxiv', query: 'x' }), 'SCHOLAR_RESPONSE_INVALID')

    expect(error.message).not.toContain('secret-looking-text')
    expect(error.cause).toBeUndefined()
  })

  it('leaves an OpenReview record undated when its timestamp is outside the Date range', async () => {
    const body = JSON.stringify({ notes: [
      { id: 'Aa1Bb2Cc3Dd', pdate: 1e20, content: { title: { value: 'Far future' } } },
      { id: 'Ee4Ff5Gg6Hh', cdate: -1e20, content: { title: { value: 'Far past' } } },
      { id: 'Ii7Jj8Kk9Ll', cdate: 1_700_000_000_000, content: { title: { value: 'Normal' } } },
    ] })
    const script = scripted(() => reply(200, body))
    booted = await bootScholar({ transport: script.transport })

    const result = await booted.scholar.search({ source: 'openreview', query: 'x' })

    expect(result.papers.map(paper => paper.publishedAt)).toEqual([undefined, undefined, '2023-11-14'])
  })
})

describe('timer and TTL bounds', () => {
  it('accepts the largest timer delay and cache lifetime and rejects anything beyond', () => {
    const largestTimeout = 2 ** 31 - 1
    const hundredYears = 100 * 365 * 24 * 60 * 60 * 1000
    const spec = resolveScholarSpec(Config({ ...BASE_CONFIG, requestTimeoutMs: largestTimeout, cacheTtlMs: hundredYears }))
    expect(spec).toMatchObject({ requestTimeoutMs: largestTimeout, cacheTtlMs: hundredYears })
    expect(() => Config({ ...BASE_CONFIG, requestTimeoutMs: largestTimeout + 1 })).toThrow()
    expect(() => Config({ ...BASE_CONFIG, requestTimeoutMs: 3_000_000_000 })).toThrow()
    expect(() => Config({ ...BASE_CONFIG, cacheTtlMs: hundredYears + 1 })).toThrow()
    expect(() => Config({ ...BASE_CONFIG, cacheTtlMs: 1e17 })).toThrow()
  })
})

/** A store that holds the first `put` until released, so a test can dispose while a load is between the network and the cache. */
function gatedStore() {
  const inner = createMemoryCacheStore()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  let reached: () => void = () => undefined
  const reachedPut = new Promise<void>((resolve) => { reached = resolve })
  const writes: string[] = []
  const store: ScholarCacheStore = {
    get: key => inner.get(key),
    put: async (key, entry) => {
      reached()
      await gate
      writes.push(key)
      await inner.put(key, entry)
    },
    delete: key => inner.delete(key),
    stored: () => inner.stored(),
  }
  return { store, release, reachedPut, writes }
}

describe('teardown order', () => {
  it('waits for a call that is writing its cache row before the service reports itself disposed', async () => {
    const { store, release, reachedPut, writes } = gatedStore()
    const script = scripted(() => recorded('openalex-search.json'))
    const service = new ScholarServiceImpl({ spec: specFor(), transport: script.transport, store, clock: new AutoClock() })
    const search = service.search({ source: 'openalex', query: 'x' })
    await reachedPut

    let disposed = false
    const disposing = service.dispose().then(() => { disposed = true })
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve()
    expect(disposed).toBe(false)

    release()
    await disposing

    // The write finished before the store could close, and the caller got its result rather than a store error.
    expect(writes).toHaveLength(1)
    expect((await search).papers.length).toBeGreaterThan(0)
    await rejectedWith(service.search({ source: 'openalex', query: 'y' }), 'SCHOLAR_CLOSED')
  })

  it('settles when an admitted call fails during disposal', async () => {
    const script = scripted(() => recorded('openalex-search.json'))
    const service = new ScholarServiceImpl({
      spec: specFor(),
      transport: (_request, signal) => new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => { reject(new ScholarError('aborted', 'SCHOLAR_ABORTED')) }) }),
      store: createMemoryCacheStore(),
      clock: new AutoClock(),
    })
    const search = rejectedWith(service.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_ABORTED')
    await Promise.resolve()

    await service.dispose()

    await search
    expect(script.seen).toHaveLength(0)
  })
})

describe('cache store failures', () => {
  const failing = (where: 'get' | 'put' | 'delete'): ScholarCacheStore => {
    const inner = createMemoryCacheStore()
    const boom = (): never => { throw new Error('commit-uncertain: row content that must not reach callers') }
    return {
      get: key => where === 'get' ? boom() : inner.get(key),
      put: (key, entry: ScholarCacheEntry) => where === 'put' ? Promise.reject(new Error('commit-uncertain')) : inner.put(key, entry),
      delete: key => where === 'delete' ? Promise.reject(new Error('commit-uncertain')) : inner.delete(key),
      stored: () => inner.stored(),
    }
  }

  it('reports a failed read or write of the cache as a typed error without the store message', async () => {
    const script = scripted(() => recorded('openalex-search.json'))
    for (const where of ['get', 'put'] as const) {
      const clock = new AutoClock()
      const service = new ScholarServiceImpl({ spec: specFor(), transport: script.transport, store: failing(where), clock })
      const error = await rejectedWith(service.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_CACHE_FAILED')
      expect(error.message).toBe('the response cache failed')
      expect(error.cause).toBeInstanceOf(Error)
    }
  })

  it('reports a failed deletion of a stale row as a typed error', async () => {
    const clock = new AutoClock()
    const store = failing('delete')
    const script = scripted(() => recorded('openalex-search.json'))
    const service = new ScholarServiceImpl({ spec: specFor({ cacheTtlMs: 1000 }), transport: script.transport, store, clock })
    await service.search({ source: 'openalex', query: 'x' })
    clock.advance(5000)

    await rejectedWith(service.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_CACHE_FAILED')
  })
})
