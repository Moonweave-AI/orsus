/** Provider pacing admits requests only when they are able to start. */
import { describe, expect, it, vi } from 'vitest'
import { FeedRequestIntervals } from '../src/feed-request-intervals.ts'

const source = new URL('https://sourceforge.net/p/project/discussion/feed.rss')
const secondFeed = new URL('https://sourceforge.net/p/another/discussion/feed.rss')
const anotherOrigin = new URL('https://example.org/feed.xml')

describe('FeedRequestIntervals', () => {
  it('preserves the first deadline after cancelling a queued request', async () => {
    const interval = 30 * 60_000
    const now = vi.spyOn(performance, 'now').mockReturnValue(0)
    try {
      const limiter = new FeedRequestIntervals()
      const first = vi.fn(async () => 'first')
      await expect(limiter.run(source, interval, new AbortController().signal, first)).resolves.toBe('first')
      const waiting = new AbortController()
      const skipped = vi.fn(async () => 'skipped')
      const cancelled = limiter.run(source, interval, waiting.signal, skipped)
      waiting.abort()
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
      expect(skipped).not.toHaveBeenCalled()

      now.mockReturnValue(interval)
      const next = new AbortController()
      const admitted = vi.fn(async () => 'next')
      const pending = limiter.run(source, interval, next.signal, admitted)
      expect(admitted).toHaveBeenCalledOnce()
      next.abort()
      await expect(pending).resolves.toBe('next')
    } finally {
      now.mockRestore()
    }
  })

  it('paces resources separately and serializes activity per origin', async () => {
    const limiter = new FeedRequestIntervals()
    const active = Promise.withResolvers<string>()
    const signal = new AbortController().signal
    const first = limiter.run(source, 60_000, signal, () => active.promise, 'resource')
    const sameOrigin = vi.fn(async () => 'second feed')
    const second = limiter.run(secondFeed, 60_000, signal, sameOrigin, 'resource')
    const waiting = new AbortController()
    const skipped = vi.fn(async () => 'skipped')
    const stopped = limiter.run(secondFeed, 60_000, waiting.signal, skipped, 'resource')
    waiting.abort()
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' })
    await expect(limiter.run(anotherOrigin, 60_000, signal, async () => 'third', 'resource')).resolves.toBe('third')
    expect(sameOrigin).not.toHaveBeenCalled()

    active.reject(new Error('request failed'))
    await expect(first).rejects.toThrow('request failed')
    await expect(second).resolves.toBe('second feed')
    expect(skipped).not.toHaveBeenCalled()
  })

  it('does not start even an unpaced request after cancellation', async () => {
    const limiter = new FeedRequestIntervals()
    const operation = vi.fn(async () => 'unused')
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(limiter.run(source, undefined, cancelled.signal, operation)).rejects.toMatchObject({ name: 'AbortError' })
    expect(operation).not.toHaveBeenCalled()
    await expect(limiter.run(source, undefined, new AbortController().signal, operation)).resolves.toBe('unused')
  })
})
