import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClockError, MAX_CLOCK_DELAY_MS, normalizeTimerDelay, systemClock } from '@moonweaveai/cantilune-util-time'
import type { Clock } from '@moonweaveai/cantilune-util-time'

const START = new Date('2026-11-08T09:00:00.000Z')

describe('normalizeTimerDelay', () => {
  it.each([
    [0, 1], [-5, 1], [Number.NaN, 1], [0.4, 1], [1, 1], [2.9, 2], [Number.NEGATIVE_INFINITY, 1],
    [MAX_CLOCK_DELAY_MS, MAX_CLOCK_DELAY_MS],
  ])(
    'maps %s ms to %s ms',
    (delay, expected) => {
      expect(normalizeTimerDelay(delay)).toBe(expected)
    },
  )

  it.each([MAX_CLOCK_DELAY_MS + 1, Number.POSITIVE_INFINITY])('rejects %s ms as invalid-duration', (delay) => {
    expect(() => normalizeTimerDelay(delay)).toThrow(ClockError)
    expect(() => normalizeTimerDelay(delay)).toThrow(expect.objectContaining({ name: 'ClockError', code: 'invalid-duration' }) as Error)
  })
})

describe('systemClock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads the platform time and returns detached dates', async () => {
    const clock: Clock = systemClock
    expect(clock.now()).toEqual(START)
    clock.now().setUTCFullYear(1999)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(clock.now().getTime()).toBe(START.getTime() + 1_500)
  })

  it('fires a timeout once through the platform timers and cancels it before it fires', async () => {
    let fired = 0
    systemClock.setTimeout(() => { fired += 1 }, 50)
    const cancelled = systemClock.setTimeout(() => { fired += 10 }, 50)
    systemClock.clearTimeout(cancelled)

    await vi.advanceTimersByTimeAsync(49)
    expect(fired).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(fired).toBe(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(fired).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('repeats an interval until it is cleared, including from its own callback', async () => {
    let ticks = 0
    const handle = systemClock.setInterval(() => {
      ticks += 1
      if (ticks === 3) systemClock.clearInterval(handle)
    }, 10)

    await vi.advanceTimersByTimeAsync(100)

    expect(ticks).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('hands out distinct frozen handles and lets either clear method cancel either kind', () => {
    const timeout = systemClock.setTimeout(() => {}, 5)
    const interval = systemClock.setInterval(() => {}, 5)

    expect(timeout).not.toBe(interval)
    expect(Object.isFrozen(timeout)).toBe(true)
    expect(vi.getTimerCount()).toBe(2)
    systemClock.clearInterval(timeout)
    systemClock.clearTimeout(interval)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores handles it did not issue and repeated clears', () => {
    const handle = systemClock.setTimeout(() => {}, 5)
    systemClock.clearTimeout(handle)
    systemClock.clearTimeout(handle)
    systemClock.clearTimeout({ id: 1 })
    systemClock.clearInterval({})

    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects a delay above the maximum without scheduling anything', () => {
    expect(() => systemClock.setTimeout(() => {}, MAX_CLOCK_DELAY_MS + 1)).toThrow(expect.objectContaining({ code: 'invalid-duration' }) as Error)
    expect(() => systemClock.setInterval(() => {}, Number.POSITIVE_INFINITY)).toThrow(expect.objectContaining({ code: 'invalid-duration' }) as Error)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('normalizes the delay before reaching the platform timers', async () => {
    let fired = 0
    systemClock.setTimeout(() => { fired += 1 }, Number.NaN)
    systemClock.setTimeout(() => { fired += 10 }, 2.9)

    await vi.advanceTimersByTimeAsync(1)
    expect(fired).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fired).toBe(11)
  })
})
