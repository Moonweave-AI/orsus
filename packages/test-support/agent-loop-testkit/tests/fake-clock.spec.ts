import { describe, expect, it } from 'vitest'
import { createFakeClock, FakeClockError, MAX_FAKE_TIMER_DELAY_MS } from '../src/index.ts'
import type { FakeClock } from '../src/index.ts'

const START = new Date('2026-11-08T09:00:00.000Z')

/** Record `label@elapsedMs` whenever a timer fires. */
function recorder(clock: FakeClock): { fired: string[]; mark: (label: string) => () => void } {
  const fired: string[] = []
  return { fired, mark: label => () => { fired.push(`${label}@${clock.now().getTime() - START.getTime()}`) } }
}

describe('createFakeClock time', () => {
  it('starts at the given instant, returns detached dates, and only moves on advance', async () => {
    const start = new Date(START)
    const clock = createFakeClock(start)
    start.setUTCFullYear(1999)

    expect(clock.now()).toEqual(START)
    clock.now().setUTCFullYear(1999)
    expect(clock.now()).toEqual(START)
    await clock.advance(1_500)
    expect(clock.now().getTime()).toBe(START.getTime() + 1_500)
    await clock.advance(0)
    expect(clock.now().getTime()).toBe(START.getTime() + 1_500)
  })

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 1e300])('rejects advance(%s) without moving time', async (ms) => {
    const clock = createFakeClock(START)

    await expect(clock.advance(ms)).rejects.toMatchObject({ name: 'FakeClockError', code: 'invalid-duration' })
    expect(clock.now()).toEqual(START)
  })
})

describe('createFakeClock start and advanceTo', () => {
  it('rejects an Invalid Date start', () => {
    expect(() => createFakeClock(new Date(Number.NaN))).toThrow(expect.objectContaining({ code: 'invalid-time' }) as Error)
  })

  it('moves to an absolute instant, firing due timers on the way', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(mark('a'), 100)
    clock.setTimeout(mark('b'), 900)

    await clock.advanceTo(new Date(START.getTime() + 500))
    expect(fired).toEqual(['a@100'])
    expect(clock.now().getTime()).toBe(START.getTime() + 500)

    await clock.advanceTo(clock.now())
    expect(clock.now().getTime()).toBe(START.getTime() + 500)
  })

  it('rejects a past or invalid instant without moving time', async () => {
    const clock = createFakeClock(START)
    await clock.advance(10)

    await expect(clock.advanceTo(START)).rejects.toMatchObject({ code: 'invalid-time' })
    await expect(clock.advanceTo(new Date(Number.NaN))).rejects.toMatchObject({ code: 'invalid-time' })
    expect(clock.now().getTime()).toBe(START.getTime() + 10)
  })

  it('applies the firing budget to advance and advanceTo', async () => {
    const clock = createFakeClock(START, { idleLimit: 3 })
    let ticks = 0
    clock.setInterval(() => { ticks += 1 }, 1)

    await expect(clock.advance(100)).rejects.toMatchObject({ code: 'idle-limit' })
    expect(ticks).toBe(3)
    expect(clock.now().getTime()).toBe(START.getTime() + 3)
    await expect(clock.advanceTo(new Date(START.getTime() + 100))).rejects.toMatchObject({ code: 'idle-limit' })
    expect(ticks).toBe(6)
  })
})

describe('createFakeClock timers', () => {
  it('rejects a delay Node would collapse to 1 ms and keeps the maximum', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)

    expect(() => clock.setTimeout(mark('x'), MAX_FAKE_TIMER_DELAY_MS + 1)).toThrow(expect.objectContaining({ code: 'invalid-duration' }) as Error)
    expect(() => clock.setInterval(mark('x'), Number.POSITIVE_INFINITY)).toThrow(expect.objectContaining({ code: 'invalid-duration' }) as Error)
    expect(clock.pendingTimers).toBe(0)
    clock.setTimeout(mark('max'), MAX_FAKE_TIMER_DELAY_MS)
    await clock.advance(MAX_FAKE_TIMER_DELAY_MS)
    expect(fired).toEqual([`max@${MAX_FAKE_TIMER_DELAY_MS}`])
  })

  it('hands out distinct opaque handles', () => {
    const clock = createFakeClock(START)
    const first = clock.setTimeout(() => {}, 5)
    const second = clock.setTimeout(() => {}, 5)

    expect(first).not.toBe(second)
    expect(Object.isFrozen(first)).toBe(true)
  })

  it('fires due timers in due-time order, ties in creation order, observing the due instant', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(mark('c'), 300)
    clock.setTimeout(mark('b1'), 200)
    clock.setTimeout(mark('late'), 1_001)
    clock.setTimeout(mark('b2'), 200)
    clock.setTimeout(mark('a'), 100)

    await clock.advance(1_000)

    expect(fired).toEqual(['a@100', 'b1@200', 'b2@200', 'c@300'])
    expect(clock.now().getTime()).toBe(START.getTime() + 1_000)
    expect(clock.pendingTimers).toBe(1)
    await clock.advance(1)
    expect(fired.at(-1)).toBe('late@1001')
    expect(clock.pendingTimers).toBe(0)
  })

  it('fires a timer exactly at its due instant and not one millisecond earlier', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(mark('t'), 50)

    await clock.advance(49)
    expect(fired).toEqual([])
    await clock.advance(1)
    expect(fired).toEqual(['t@50'])
  })

  it('fires timers scheduled by a callback inside the same window at the right instants', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(() => {
      mark('outer')()
      clock.setTimeout(mark('inner'), 30)
      clock.setTimeout(mark('beyond'), 500)
    }, 100)

    await clock.advance(200)

    expect(fired).toEqual(['outer@100', 'inner@130'])
    expect(clock.pendingTimers).toBe(1)
  })

  it('cancels timeouts and ignores unknown or repeated handles', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    const handle = clock.setTimeout(mark('gone'), 10)
    clock.clearTimeout(handle)
    clock.clearTimeout(handle)
    clock.clearInterval(handle)

    await clock.advance(100)

    expect(fired).toEqual([])
    expect(clock.pendingTimers).toBe(0)
  })

  it('repeats an interval every period and lets the callback clear its own handle', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    const every = clock.setInterval(mark('tick'), 100)
    let own = 0
    const self = clock.setInterval(() => {
      own += 1
      if (own === 2) clock.clearInterval(self)
    }, 150)

    await clock.advance(350)

    expect(fired).toEqual(['tick@100', 'tick@200', 'tick@300'])
    expect(own).toBe(2)
    expect(clock.pendingTimers).toBe(1)
    clock.clearInterval(every)
    expect(clock.pendingTimers).toBe(0)
  })

  it.each([[0], [-5], [Number.NaN], [0.4]])('treats delay %s as 1 ms like Node', async (delay) => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(mark('t'), delay)

    await clock.advance(0)
    expect(fired).toEqual([])
    await clock.advance(1)
    expect(fired).toEqual(['t@1'])
  })

  it('truncates a fractional delay', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(mark('t'), 2.9)

    await clock.advance(2)

    expect(fired).toEqual(['t@2'])
  })

  it('awaits an async callback and lets its continuations settle before the next timer', async () => {
    const clock = createFakeClock(START)
    const order: string[] = []
    clock.setTimeout(async () => {
      await Promise.resolve()
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      order.push('first done')
    }, 10)
    clock.setTimeout(() => { order.push('second') }, 20)
    let background = false
    clock.setTimeout(() => { void Promise.resolve().then(() => { background = true }) }, 5)
    clock.setTimeout(() => { order.push(`background=${background}`) }, 6)

    await clock.advance(30)

    expect(order).toEqual(['background=true', 'first done', 'second'])
  })

  it('rejects with the callback failure, stops at that instant, and keeps later timers pending', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(() => { throw new Error('boom') }, 10)
    clock.setTimeout(mark('later'), 20)

    await expect(clock.advance(100)).rejects.toThrow('boom')
    expect(clock.now().getTime()).toBe(START.getTime() + 10)
    expect(clock.pendingTimers).toBe(1)

    await clock.advance(100)
    expect(fired).toEqual(['later@20'])
  })

  it('rejects an async callback failure the same way', async () => {
    const clock = createFakeClock(START)
    clock.setTimeout(async () => { throw new Error('async boom') }, 10)

    await expect(clock.advance(10)).rejects.toThrow('async boom')
  })

  it('refuses a callback that drives its own clock and recovers afterwards', async () => {
    const clock = createFakeClock(START)
    clock.setTimeout(() => clock.advance(1), 1)
    clock.setTimeout(() => clock.runUntilIdle(), 2)

    await expect(clock.advance(1)).rejects.toMatchObject({ code: 'reentrant' })
    await expect(clock.advance(1)).rejects.toMatchObject({ code: 'reentrant' })
    await expect(clock.advance(1)).resolves.toBeUndefined()
  })

  it('refuses a second call started before the first one was awaited', async () => {
    const clock = createFakeClock(START)
    clock.setTimeout(() => {}, 5)

    const first = clock.advance(10)
    await expect(clock.advanceTo(new Date(START.getTime() + 20))).rejects.toMatchObject({ code: 'reentrant', message: expect.stringContaining('not awaited') as string })
    await first
    expect(clock.now().getTime()).toBe(START.getTime() + 10)
  })
})

describe('createFakeClock runUntilIdle', () => {
  it('fires every pending timer including chained ones and ends at the last due instant', async () => {
    const clock = createFakeClock(START)
    const { fired, mark } = recorder(clock)
    clock.setTimeout(() => {
      mark('first')()
      clock.setTimeout(mark('chained'), 400)
    }, 100)
    clock.setTimeout(mark('second'), 250)

    await clock.runUntilIdle()

    expect(fired).toEqual(['first@100', 'second@250', 'chained@500'])
    expect(clock.now().getTime()).toBe(START.getTime() + 500)
    expect(clock.pendingTimers).toBe(0)
  })

  it('resolves immediately when nothing is pending', async () => {
    const clock = createFakeClock(START)

    await clock.runUntilIdle()

    expect(clock.now()).toEqual(START)
  })

  it('rejects once the firing budget is spent by an interval, naming the remaining timers', async () => {
    const clock = createFakeClock(START, { idleLimit: 3 })
    let ticks = 0
    clock.setInterval(() => { ticks += 1 }, 10)

    const failure = await clock.runUntilIdle().catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(FakeClockError)
    expect(failure).toMatchObject({ code: 'idle-limit', message: expect.stringContaining('1 remain') as string })
    expect(ticks).toBe(3)
  })

  it('uses the default budget of ten thousand firings', async () => {
    const clock = createFakeClock(START)
    let ticks = 0
    clock.setInterval(() => { ticks += 1 }, 1)

    await expect(clock.runUntilIdle()).rejects.toMatchObject({ code: 'idle-limit' })
    expect(ticks).toBe(10_000)
  })
})
