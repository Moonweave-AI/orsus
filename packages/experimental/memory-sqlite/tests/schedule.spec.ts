/** Cron occurrence lookup, the cron timer, and the system clock. */
import { describe, expect, it, vi } from 'vitest'
import { ConsolidationSchedule, MAX_TIMER_DELAY_MS, nextOccurrence, systemClock } from '../src/schedule.ts'
import { FakeClock, day, deferred } from './support.ts'

describe('nextOccurrence', () => {
  it('finds the first occurrence strictly after the instant in the rule zone', () => {
    expect(nextOccurrence({ expression: '0 3 * * *', timeZone: 'UTC' }, day(10, 3))).toEqual(day(11, 3))
    expect(nextOccurrence({ expression: '0 3 * * *', timeZone: 'UTC' }, day(10, 2))).toEqual(day(10, 3))
    expect(nextOccurrence({ expression: '0 3 * * *', timeZone: 'Asia/Shanghai' }, day(10, 0))).toEqual(day(10, 19))
  })

  it('rejects an invalid rule or zone', () => {
    expect(() => nextOccurrence({ expression: 'soon', timeZone: 'UTC' }, day(10))).toThrow()
    expect(() => nextOccurrence({ expression: '0 3 * * *', timeZone: 'Mars/Base' }, day(10))).toThrow()
  })
})

describe('ConsolidationSchedule', () => {
  const rule = { expression: '0 3 * * *', timeZone: 'UTC' }

  it('runs the job at each occurrence and re-arms the next one', () => {
    const clock = new FakeClock(day(10))
    const runs: Date[] = []
    const schedule = new ConsolidationSchedule(clock, rule, async (at) => { runs.push(at) }, () => undefined)
    schedule.start()
    clock.advance(2 * 3_600_000)
    expect(runs).toEqual([])
    clock.advance(3_600_000)
    expect(runs).toEqual([day(10, 3)])
  })

  it('keeps running after a failed job and reports the failure', async () => {
    const clock = new FakeClock(day(10))
    const reported = deferred<unknown>()
    const job = vi.fn().mockRejectedValueOnce(new Error('night one')).mockResolvedValue(undefined)
    const schedule = new ConsolidationSchedule(clock, rule, job, (error) => { reported.resolve(error) })
    schedule.start()
    clock.advance(3 * 3_600_000)
    expect(String(await reported.promise)).toBe('Error: night one')
    expect(clock.pendingTimers()).toBe(1)
    clock.advance(24 * 3_600_000)
    expect(job).toHaveBeenCalledTimes(2)
    await schedule.stop()
  })

  it('waits for a run in progress on stop and does not arm another timer', async () => {
    const clock = new FakeClock(day(10))
    const started = deferred()
    const release = deferred()
    const schedule = new ConsolidationSchedule(clock, rule, async () => { started.resolve(); await release.promise }, () => undefined)
    schedule.start()
    clock.advance(3 * 3_600_000)
    await started.promise
    let stopped = false
    const stopping = schedule.stop().then(() => { stopped = true })
    await Promise.resolve()
    expect(stopped).toBe(false)
    release.resolve()
    await stopping
    expect(clock.pendingTimers()).toBe(0)
  })

  it('cancels the pending timer on stop', async () => {
    const clock = new FakeClock(day(10))
    const job = vi.fn()
    const schedule = new ConsolidationSchedule(clock, rule, job, () => undefined)
    schedule.start()
    await schedule.stop()
    clock.advance(48 * 3_600_000)
    expect(job).not.toHaveBeenCalled()
  })

  it('re-arms when a wait longer than the timer limit fires early', () => {
    const clock = new FakeClock(day(10))
    const job = vi.fn().mockResolvedValue(undefined)
    const yearly = { expression: '0 0 1 1 *', timeZone: 'UTC' }
    const schedule = new ConsolidationSchedule(clock, yearly, job, () => undefined)
    schedule.start()
    clock.advance(MAX_TIMER_DELAY_MS)
    expect(job).not.toHaveBeenCalled()
    expect(clock.pendingTimers()).toBe(1)
    clock.advance(Date.UTC(2027, 0, 1) - clock.now().getTime())
    expect(job).toHaveBeenCalledTimes(1)
  })
})

describe('systemClock', () => {
  it('reads the wall clock and arms a timer that does not keep the process alive and can be cancelled', () => {
    const before = Date.now()
    expect(systemClock.now().getTime()).toBeGreaterThanOrEqual(before)
    const callback = vi.fn()
    const handle = systemClock.setTimeout(callback, 60_000)
    expect((handle as { hasRef(): boolean }).hasRef()).toBe(false)
    systemClock.clearTimeout(handle)
    expect(callback).not.toHaveBeenCalled()
  })
})
