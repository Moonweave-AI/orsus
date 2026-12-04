/** Per-source spacing and 429/503 backoff, driven by a deterministic clock that records every wait. */

import { afterEach, describe, expect, it } from 'vitest'
import { parseRetryAfter } from '../src/index.ts'
import { AutoClock, bootScholar, recorded, rejectedWith, reply, scripted, type BootedScholar } from './support/harness.ts'

let booted: BootedScholar | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

const OK = () => recorded('openalex-search.json')

describe('request spacing', () => {
  it('waits the source interval between two requests and not before the first', async () => {
    const script = scripted(OK)
    booted = await bootScholar({ transport: script.transport })

    await booted.scholar.search({ source: 'openalex', query: 'one' })
    await booted.scholar.search({ source: 'openalex', query: 'two' })

    expect(booted.clock.sleeps).toEqual([100])
    expect(script.seen).toHaveLength(2)
  })

  it('keeps the sources independent of each other', async () => {
    const script = scripted((_request, url) => url.hostname === 'export.arxiv.org' ? recorded('arxiv-search.xml') : OK())
    booted = await bootScholar({ transport: script.transport })

    await booted.scholar.search({ source: 'arxiv', query: 'one' })
    await booted.scholar.search({ source: 'openalex', query: 'one' })

    expect(booted.clock.sleeps).toEqual([])
  })

  it('queues concurrent callers in arrival order, one interval apart', async () => {
    const script = scripted((_request, url) => url.hostname === 'export.arxiv.org' ? recorded('arxiv-search.xml') : OK())
    booted = await bootScholar({ transport: script.transport })

    await Promise.all(['a', 'b', 'c'].map(query => booted!.scholar.search({ source: 'arxiv', query })))

    expect(booted.clock.sleeps).toEqual([3000, 3000])
    expect(script.seen.map(entry => entry.url.searchParams.get('search_query'))).toEqual(['all:a', 'all:b', 'all:c'])
  })

  it('honors configured intervals, including zero', async () => {
    const script = scripted(OK)
    booted = await bootScholar({ transport: script.transport, config: { contact: 'x@example.invalid', minIntervalMs: { openalex: 250, crossref: 0 } } })

    await booted.scholar.search({ source: 'openalex', query: 'one' })
    await booted.scholar.search({ source: 'openalex', query: 'two' })
    expect(booted.clock.sleeps).toEqual([250])
  })

  it('does not space requests that never reach the network', async () => {
    const script = scripted(OK)
    booted = await bootScholar({ transport: script.transport })

    await booted.scholar.search({ source: 'openalex', query: 'same' })
    await booted.scholar.search({ source: 'openalex', query: 'same' })

    expect(booted.clock.sleeps).toEqual([])
    expect(script.seen).toHaveLength(1)
  })
})

describe('backoff', () => {
  it('waits the Retry-After seconds, then succeeds', async () => {
    const script = scripted((_request, _url, call) => call === 0 ? reply(429, '', { 'retry-after': '2' }) : OK())
    booted = await bootScholar({ transport: script.transport })

    const result = await booted.scholar.search({ source: 'openalex', query: 'x' })

    expect(booted.clock.sleeps).toEqual([2000])
    expect(script.seen).toHaveLength(2)
    expect(result.papers).toHaveLength(2)
  })

  it('reads an HTTP-date Retry-After against the clock', async () => {
    const clock = new AutoClock()
    const date = new Date(clock.now().getTime() + 5000).toUTCString()
    const script = scripted((_request, _url, call) => call === 0 ? reply(503, '', { 'retry-after': date }) : OK())
    booted = await bootScholar({ transport: script.transport, clock })

    await booted.scholar.search({ source: 'openalex', query: 'x' })

    expect(clock.sleeps).toEqual([5000])
  })

  it('doubles the base backoff when the source names no wait, and ignores an unreadable header', async () => {
    const script = scripted((_request, _url, call) => call === 0 ? reply(503, '', { 'retry-after': 'soon' }) : call === 1 ? reply(429) : OK())
    booted = await bootScholar({ transport: script.transport })

    await booted.scholar.search({ source: 'openalex', query: 'x' })

    expect(booted.clock.sleeps).toEqual([1000, 2000])
  })

  it('fails with SCHOLAR_RATE_LIMITED once the retry budget is spent', async () => {
    const script = scripted(() => reply(429))
    booted = await bootScholar({ transport: script.transport })

    const error = await rejectedWith(booted.scholar.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_RATE_LIMITED')

    expect(script.seen).toHaveLength(4)
    expect(booted.clock.sleeps).toEqual([1000, 2000, 4000])
    expect(error).toMatchObject({ source: 'openalex', status: 429, retryAfterMs: 8000 })
    expect(error.message).not.toContain('example.invalid')
    expect(error.message).not.toContain('https://')
  })

  it('does not wait longer than maxBackoffMs', async () => {
    const script = scripted(() => reply(429, '', { 'retry-after': '3600' }))
    booted = await bootScholar({ transport: script.transport })

    const error = await rejectedWith(booted.scholar.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_RATE_LIMITED')

    expect(script.seen).toHaveLength(1)
    expect(booted.clock.sleeps).toEqual([])
    expect(error.retryAfterMs).toBe(3_600_000)
  })

  it('holds callers already waiting behind a backoff another caller triggered', async () => {
    const clock = new AutoClock()
    const times: number[] = []
    const script = scripted((_request, _url, call) => {
      times.push(clock.now().getTime())
      return call === 0 ? reply(429, '', { 'retry-after': '4' }) : OK()
    })
    booted = await bootScholar({ transport: script.transport, clock })

    await Promise.all([
      booted.scholar.search({ source: 'openalex', query: 'a' }),
      booted.scholar.search({ source: 'openalex', query: 'b' }),
    ])

    expect(script.seen).toHaveLength(3)
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(4000)
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(100)
  })

  it('maps other error statuses without retrying', async () => {
    const script = scripted(() => reply(500))
    booted = await bootScholar({ transport: script.transport })

    const error = await rejectedWith(booted.scholar.search({ source: 'openalex', query: 'x' }), 'SCHOLAR_HTTP_ERROR')

    expect(error.status).toBe(500)
    expect(script.seen).toHaveLength(1)
  })
})

describe('cancellation', () => {
  it('aborts a wait for the next slot and lets later callers proceed', async () => {
    const script = scripted(OK)
    booted = await bootScholar({ transport: script.transport })
    await booted.scholar.search({ source: 'openalex', query: 'first' })
    booted.clock.hold = true
    const controller = new AbortController()

    const waiting = booted.scholar.search({ source: 'openalex', query: 'second' }, controller.signal)
    const assertion = rejectedWith(waiting, 'SCHOLAR_ABORTED')
    await Promise.resolve()
    await Promise.resolve()
    controller.abort()
    await assertion
    booted.clock.release()

    await booted.scholar.search({ source: 'openalex', query: 'third' })
    expect(script.seen.map(entry => entry.url.searchParams.get('search'))).toEqual(['first', 'third'])
  })

  it('refuses to wait when the signal is already aborted', async () => {
    const script = scripted(OK)
    booted = await bootScholar({ transport: script.transport })
    await booted.scholar.search({ source: 'openalex', query: 'first' })

    await rejectedWith(booted.scholar.search({ source: 'openalex', query: 'second' }, AbortSignal.abort()), 'SCHOLAR_ABORTED')
    expect(script.seen).toHaveLength(1)
  })

  it('removes its abort listener once the wait ends', async () => {
    const script = scripted(OK)
    booted = await bootScholar({ transport: script.transport })
    const controller = new AbortController()
    await booted.scholar.search({ source: 'openalex', query: 'first' }, controller.signal)

    await booted.scholar.search({ source: 'openalex', query: 'second' }, controller.signal)
    controller.abort()

    expect(script.seen).toHaveLength(2)
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds and dates, clamps past dates to zero, and ignores the rest', () => {
    expect(parseRetryAfter('7', 0)).toBe(7000)
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4000)).toBe(6000)
    expect(parseRetryAfter(new Date(1000).toUTCString(), 4000)).toBe(0)
    expect(parseRetryAfter('later', 0)).toBeUndefined()
    expect(parseRetryAfter(undefined, 0)).toBeUndefined()
  })
})
