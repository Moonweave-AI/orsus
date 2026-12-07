import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClockError, MAX_CLOCK_DELAY_MS, systemClock } from '@moonweaveai/cantilune-util-time'
import type { Clock, TimerHandle } from '@moonweaveai/cantilune-util-time'
import { createFakeClock } from '../src/index.ts'

const START = new Date('2026-11-08T09:00:00.000Z')

/** One clock under test plus the way a test moves its time and counts its timers. */
interface Subject {
  readonly clock: Clock
  readonly elapse: (ms: number) => Promise<void>
  readonly pending: () => number
}

const subjects: Record<string, () => Subject> = {
  createFakeClock: () => {
    const clock = createFakeClock(START)
    return { clock, elapse: ms => clock.advance(ms), pending: () => clock.pendingTimers }
  },
  // systemClock reads the platform timers on every call, so the test moves them with vitest's fake timers.
  systemClock: () => {
    vi.useFakeTimers({ now: START })
    return { clock: systemClock, elapse: async (ms) => { await vi.advanceTimersByTimeAsync(ms) }, pending: () => vi.getTimerCount() }
  },
}

afterEach(() => {
  vi.useRealTimers()
})

describe.each(Object.entries(subjects))('Clock contract: %s', (_name, make) => {
  it('reads a detached instant that moves with elapsed time', async () => {
    const { clock, elapse } = make()

    expect(clock.now()).toEqual(START)
    clock.now().setUTCFullYear(1999)
    await elapse(1_500)
    expect(clock.now().getTime()).toBe(START.getTime() + 1_500)
  })

  it('fires a timeout once, exactly at its due instant', async () => {
    const { clock, elapse, pending } = make()
    const fired: number[] = []
    clock.setTimeout(() => { fired.push(clock.now().getTime() - START.getTime()) }, 50)

    await elapse(49)
    expect(fired).toEqual([])
    await elapse(1)
    expect(fired).toEqual([50])
    await elapse(500)
    expect(fired).toEqual([50])
    expect(pending()).toBe(0)
  })

  it('fires in due-time order with creation order breaking ties', async () => {
    const { clock, elapse } = make()
    const fired: string[] = []
    clock.setTimeout(() => { fired.push('c') }, 300)
    clock.setTimeout(() => { fired.push('b1') }, 200)
    clock.setTimeout(() => { fired.push('b2') }, 200)
    clock.setTimeout(() => { fired.push('a') }, 100)

    await elapse(1_000)

    expect(fired).toEqual(['a', 'b1', 'b2', 'c'])
  })

  it('repeats an interval every period and lets the callback clear its own handle', async () => {
    const { clock, elapse, pending } = make()
    const fired: number[] = []
    const handle = clock.setInterval(() => {
      fired.push(clock.now().getTime() - START.getTime())
      if (fired.length === 3) clock.clearInterval(handle)
    }, 100)

    await elapse(1_000)

    expect(fired).toEqual([100, 200, 300])
    expect(pending()).toBe(0)
  })

  it('hands out distinct object handles and lets either clear method cancel either kind', () => {
    const { clock, pending } = make()
    const timeout = clock.setTimeout(() => {}, 5)
    const interval = clock.setInterval(() => {}, 5)

    expect(typeof timeout).toBe('object')
    expect(timeout).not.toBe(interval)
    expect(pending()).toBe(2)
    clock.clearInterval(timeout)
    clock.clearTimeout(interval)
    expect(pending()).toBe(0)
  })

  it('ignores unknown, foreign, repeated, and already fired handles', async () => {
    const { clock, elapse, pending } = make()
    const fired: string[] = []
    const gone = clock.setTimeout(() => { fired.push('gone') }, 10)
    clock.clearTimeout(gone)
    clock.clearTimeout(gone)
    clock.clearTimeout({ id: 999 })
    const once = clock.setTimeout(() => { fired.push('once') }, 10)
    const live = clock.setTimeout(() => { fired.push('live') }, 20)

    await elapse(10)
    clock.clearTimeout(once)
    await elapse(10)

    expect(fired).toEqual(['once', 'live'])
    clock.clearInterval(live)
    expect(pending()).toBe(0)
  })

  it.each([[0], [-5], [Number.NaN], [0.4]])('treats delay %s as 1 ms', async (delay) => {
    const { clock, elapse } = make()
    let fired = 0
    clock.setTimeout(() => { fired += 1 }, delay)

    await elapse(0)
    expect(fired).toBe(0)
    await elapse(1)
    expect(fired).toBe(1)
  })

  it('truncates a fractional delay', async () => {
    const { clock, elapse } = make()
    let fired = 0
    clock.setTimeout(() => { fired += 1 }, 2.9)

    await elapse(2)

    expect(fired).toBe(1)
  })

  it('accepts the maximum delay and rejects anything above it without scheduling', async () => {
    const { clock, elapse, pending } = make()
    let fired = 0

    for (const call of [
      () => clock.setTimeout(() => {}, MAX_CLOCK_DELAY_MS + 1),
      () => clock.setInterval(() => {}, Number.POSITIVE_INFINITY),
    ]) {
      const failure = (() => { try { call() } catch (error) { return error } })()
      expect(failure).toBeInstanceOf(ClockError)
      expect(failure).toMatchObject({ name: 'ClockError', code: 'invalid-duration' })
    }
    expect(pending()).toBe(0)
    clock.setTimeout(() => { fired += 1 }, MAX_CLOCK_DELAY_MS)
    await elapse(MAX_CLOCK_DELAY_MS)
    expect(fired).toBe(1)
  })
})

describe('Clock consumers', () => {
  /** Minimal consumer: closes after a quiet period that every touch restarts. */
  function idleCloser(clock: Clock, quietMs: number, close: () => void): { touch(): void } {
    let timer: TimerHandle | undefined
    return {
      touch() {
        if (timer !== undefined) clock.clearTimeout(timer)
        timer = clock.setTimeout(close, quietMs)
      },
    }
  }

  it('is testable with createFakeClock without patching globals', async () => {
    const clock = createFakeClock(START) satisfies Clock
    const globalSetTimeout = globalThis.setTimeout
    let closes = 0
    const closer = idleCloser(clock, 120 * 60_000, () => { closes += 1 })
    closer.touch()

    await clock.advance(100 * 60_000)
    closer.touch()
    await clock.advance(100 * 60_000)
    expect(closes).toBe(0)
    await clock.advance(20 * 60_000)

    expect(closes).toBe(1)
    expect(globalThis.setTimeout).toBe(globalSetTimeout)
  })
})
