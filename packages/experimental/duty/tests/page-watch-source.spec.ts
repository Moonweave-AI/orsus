import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  createDutyPageWatchSource, diffLines, pageLines, resolvePageWatchConfig, type FetchedPage, type PageWatchConfigInput,
} from '../src/sources/page-watch.ts'
import type { TriggerEvent } from '../src/types.ts'

const T0 = new Date('2026-12-03T10:00:00.000Z')
const resident = ResidentId('resident-1')
const input: PageWatchConfigInput = {
  instance: 'pages', watches: [{ id: 'pricing', resident: 'resident-1', url: 'https://shop.example/pricing', intervalSeconds: 60 }],
  ignorePatterns: ['\\d{2}:\\d{2}'],
}

function html(body: string): FetchedPage {
  return { status: 200, contentType: 'text/html; charset=utf-8', body }
}

function setup(overrides: Partial<PageWatchConfigInput> = {}) {
  const clock = createFakeClock(T0)
  let page: FetchedPage = html('<h1>Plans</h1><script>track()</script><p>Pro: 10 USD</p><p>Updated 09:00</p>')
  const fetchPage = vi.fn((_resident: ResidentId, _url: string, _signal: AbortSignal) => Promise.resolve(page))
  const emit = vi.fn<(event: TriggerEvent) => void>()
  const errors: unknown[] = []
  let residents = [resident]
  const source = createDutyPageWatchSource({
    config: resolvePageWatchConfig({ ...input, ...overrides }), clock, fetchPage,
    residents: () => residents, onError: (error) => { errors.push(error) },
  })
  return {
    clock, fetchPage, emit, errors, source,
    setPage(next: FetchedPage) { page = next },
    setResidents(next: ResidentId[]) { residents = next },
  }
}

function change(event: TriggerEvent) {
  const block = event.payload[0]
  if (block?.type !== 'text') throw new Error('expected a text block')
  return z.object({ data: z.object({
    added: z.array(z.string()), removed: z.array(z.string()), addedCount: z.number(), removedCount: z.number(),
    previousHash: z.string(), hash: z.string(),
  }) }).parse(JSON.parse(block.text)).data
}

describe('duty page watcher', () => {
  it('records a baseline, ignores noise, and admits a change with the changed lines', async () => {
    const t = setup()
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.fetchPage).toHaveBeenCalledWith(resident, 'https://shop.example/pricing', expect.any(AbortSignal))
    expect(t.emit).not.toHaveBeenCalled()
    t.setPage(html('<h1>Plans</h1><p>Pro: 10 USD</p><p>Updated 11:45</p>'))
    await t.clock.advance(60_000)
    expect(t.emit).not.toHaveBeenCalled()
    t.setPage(html('<h1>Plans</h1><p>Pro: 12 USD &amp; tax</p><p>Updated 11:45</p>'))
    await t.clock.advance(60_000)
    expect(t.emit).toHaveBeenCalledOnce()
    const [event] = t.emit.mock.calls[0] ?? []
    expect(event).toMatchObject({ kind: 'page', trust: 'untrusted', targets: [resident], origin: { source: 'pages' } })
    expect(change(event as TriggerEvent)).toMatchObject({ added: ['Pro: 12 USD & tax'], removed: ['Pro: 10 USD'], addedCount: 1, removedCount: 1 })
    expect(t.errors).toEqual([])
    stop()
  })

  it('reports failed responses and keeps the last content', async () => {
    const t = setup({ maxPageBytes: 200 })
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    t.setPage({ status: 503, body: 'down' })
    await t.clock.advance(60_000)
    t.setPage(html(`<p>${'x'.repeat(300)}</p>`))
    await t.clock.advance(60_000)
    expect(t.errors).toHaveLength(2)
    expect(t.errors[0]).toMatchObject({ code: 'DUTY_PAGE_FETCH' })
    expect(t.emit).not.toHaveBeenCalled()
    stop()
  })

  it('refuses a resident that is not active without fetching', async () => {
    const t = setup()
    t.setResidents([])
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    expect(t.fetchPage).not.toHaveBeenCalled()
    expect(t.errors[0]).toMatchObject({ code: 'DUTY_FEED_OWNERSHIP' })
    stop()
  })

  it('aborts a fetch that exceeds the timeout', async () => {
    const t = setup({ fetchTimeoutSeconds: 5 })
    const timers = vi.spyOn(t.clock, 'setTimeout')
    t.fetchPage.mockImplementationOnce((_resident, _url, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('aborted')) })
    }))
    const stop = t.source.start(t.emit)
    const advancing = t.clock.advance(60_000)
    await vi.waitFor(() => { expect(t.fetchPage).toHaveBeenCalledOnce() })
    const timeout = timers.mock.calls.find(([, delay]) => delay === 5000)
    expect(timeout).toBeDefined()
    await timeout?.[0]()
    await advancing
    expect(t.errors).toHaveLength(1)
    stop()
  })

  it('stops every timer and aborts the fetch on disposal', async () => {
    const t = setup()
    let aborted = false
    t.fetchPage.mockImplementationOnce((_resident, _url, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
    }))
    const stop = t.source.start(t.emit)
    const advancing = t.clock.advance(60_000)
    await vi.waitFor(() => { expect(t.fetchPage).toHaveBeenCalledOnce() })
    stop()
    await advancing
    expect(aborted).toBe(true)
    expect(t.clock.pendingTimers).toBe(0)
    expect(t.errors).toEqual([])
    await t.clock.advance(600_000)
    expect(t.fetchPage).toHaveBeenCalledOnce()
  })

  it('swallows a throwing error sink', async () => {
    const clock = createFakeClock(T0)
    const sink = vi.fn(() => { throw new Error('sink failed') })
    const source = createDutyPageWatchSource({
      config: resolvePageWatchConfig(input), clock, fetchPage: () => Promise.reject(new Error('offline')),
      residents: () => [resident], onError: sink,
    })
    const stop = source.start(vi.fn())
    await clock.advance(120_000)
    expect(sink).toHaveBeenCalledTimes(2)
    stop()
    expect(source.describe()).toContain('"pages"')
  })

  it('carries bounded changed lines', async () => {
    const t = setup({ maxChangedLines: 1, maxLineChars: 4 })
    t.setPage({ status: 200, contentType: 'text/plain', body: 'keep\n' })
    const stop = t.source.start(t.emit)
    await t.clock.advance(60_000)
    t.setPage({ status: 200, contentType: 'text/plain', body: 'keep\nalpha beta\ngamma\n' })
    await t.clock.advance(60_000)
    expect(change(t.emit.mock.calls[0]?.[0] as TriggerEvent)).toMatchObject({ added: ['alph'], addedCount: 2 })
    stop()
  })
})

describe('page text helpers', () => {
  it('normalizes HTML, entities, and plain text', () => {
    expect(pageLines(html('<div>A&nbsp;&#66;&#x43;&bogus;</div><!-- c --><style>x{}</style><br>d &#0; &#xZZ;'), [])).toEqual(['A BC&bogus;', 'd &#0; &#xZZ;'])
    expect(pageLines({ status: 200, body: '<p>one</p>' }, [])).toEqual(['one'])
    expect(pageLines({ status: 200, body: 'plain  text\r\nmore' }, [])).toEqual(['plain text', 'more'])
  })

  it('diffs as multisets', () => {
    expect(diffLines(['a', 'a', 'b'], ['a', 'c'])).toEqual({ added: ['c'], removed: ['a', 'b'] })
  })
})

describe('page watcher configuration', () => {
  it('fills tunables only through resolve and fails loud on bad settings', () => {
    const watch = { id: 'w', resident: 'r', url: 'https://a.example/' }
    expect(resolvePageWatchConfig({ instance: 'p', watches: [watch] })).toMatchObject({
      fetchTimeoutSeconds: 30, maxPageBytes: 1_048_576, maxChangedLines: 20, maxLineChars: 200, maxDataBytes: 65_536,
      watches: [{ intervalSeconds: 3600 }], ignorePatterns: [],
    })
    const bad = (extra: Partial<PageWatchConfigInput>) => () => resolvePageWatchConfig({ instance: 'p', watches: [watch], ...extra })
    expect(bad({ instance: '' })).toThrow('instance')
    expect(bad({ watches: [] })).toThrow('at least one')
    expect(bad({ watches: [watch, watch] })).toThrow('unique')
    expect(bad({ watches: [{ ...watch, id: '' }] })).toThrow('id and a resident')
    expect(bad({ watches: [{ ...watch, url: 'ftp://a.example' }] })).toThrow('http or https')
    expect(bad({ watches: [{ ...watch, url: 'not a url' }] })).toThrow('http or https')
    expect(bad({ watches: [{ ...watch, url: 'https://u:p@a.example' }] })).toThrow('credentials')
    expect(bad({ ignorePatterns: ['('] })).toThrow('regular expressions')
    expect(bad({ fetchTimeoutSeconds: 0 })).toThrow('fetchTimeoutSeconds')
  })
})
