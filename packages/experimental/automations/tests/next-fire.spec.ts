import { describe, expect, it } from 'vitest'
import { CronSyntaxError, cronProblem, firesBetween, nextFire, nextFires, parseCron } from '../src/index.ts'

const MINUTE = 60_000
/** Friday 2026-11-13 09:00 UTC. */
const FRIDAY_9 = Date.UTC(2026, 10, 13, 9, 0)

describe('nextFire', () => {
  it('aligns fixed intervals to the epoch', () => {
    expect(nextFire({ everyMinutes: 10 }, FRIDAY_9)).toBe(FRIDAY_9 + 10 * MINUTE)
    expect(nextFire({ everyMinutes: 10 }, FRIDAY_9 + 3 * MINUTE)).toBe(FRIDAY_9 + 10 * MINUTE)
  })

  it('finds the next weekly time in a fixed offset', () => {
    const monday = { weekly: { days: [1], minute: 9 * 60 }, utcOffsetMinutes: 480 }
    // Monday 09:00 at UTC+8 is Monday 01:00 UTC.
    expect(nextFire(monday, FRIDAY_9)).toBe(Date.UTC(2026, 10, 16, 1, 0))
    expect(nextFires(monday, FRIDAY_9, 2)).toEqual([Date.UTC(2026, 10, 16, 1, 0), Date.UTC(2026, 10, 23, 1, 0)])
  })

  it('moves to the next listed day when the time today has passed', () => {
    const weekdays = { weekly: { days: [1, 2, 3, 4, 5], minute: 8 * 60 }, utcOffsetMinutes: 0 }
    expect(nextFire(weekdays, FRIDAY_9)).toBe(Date.UTC(2026, 10, 16, 8, 0))
    expect(nextFire(weekdays, FRIDAY_9 - 2 * 60 * MINUTE)).toBe(Date.UTC(2026, 10, 13, 8, 0))
  })

  it('evaluates cron expressions with ranges, steps, and lists', () => {
    expect(nextFires({ cron: '*/20 9-10 * * 5', utcOffsetMinutes: 0 }, FRIDAY_9, 3)).toEqual([
      FRIDAY_9 + 20 * MINUTE, FRIDAY_9 + 40 * MINUTE, FRIDAY_9 + 60 * MINUTE,
    ])
    expect(nextFire({ cron: '0 0 1,15 * *', utcOffsetMinutes: 0 }, FRIDAY_9)).toBe(Date.UTC(2026, 10, 15, 0, 0))
  })

  it('matches either day field when both are restricted, and treats 7 as Sunday', () => {
    expect(nextFire({ cron: '0 12 20 * 0', utcOffsetMinutes: 0 }, FRIDAY_9)).toBe(Date.UTC(2026, 10, 15, 12, 0))
    expect(nextFire({ cron: '0 12 * * 7', utcOffsetMinutes: 0 }, FRIDAY_9)).toBe(Date.UTC(2026, 10, 15, 12, 0))
  })

  it('finds a leap day and gives up when none exists', () => {
    expect(nextFire({ cron: '0 0 29 2 *', utcOffsetMinutes: 0 }, FRIDAY_9)).toBe(Date.UTC(2028, 1, 29, 0, 0))
    expect(nextFire({ cron: '0 0 31 2 *', utcOffsetMinutes: 0 }, FRIDAY_9)).toBeUndefined()
    expect(nextFires({ cron: '0 0 31 2 *', utcOffsetMinutes: 0 }, FRIDAY_9, 3)).toEqual([])
  })

  it('lists fires in a window up to a limit', () => {
    const every = { everyMinutes: 1 }
    expect(firesBetween(every, FRIDAY_9, FRIDAY_9 + 3 * MINUTE, 10)).toHaveLength(3)
    expect(firesBetween(every, FRIDAY_9, FRIDAY_9 + 30 * MINUTE, 2)).toHaveLength(2)
    expect(firesBetween(every, FRIDAY_9, FRIDAY_9, 2)).toEqual([])
  })
})

describe('parseCron', () => {
  it('names the field that is wrong', () => {
    expect(cronProblem('* * * *')).toContain('five fields')
    expect(cronProblem('61 * * * *')).toContain('minute: 61 is outside 0-59')
    expect(cronProblem('x * * * *')).toContain("minute: 'x' is not a number")
    expect(cronProblem('* * * * 5-1')).toContain('runs backwards')
    expect(cronProblem('*/0 * * * *')).toContain('minute')
    expect(cronProblem('1/2/3 * * * *')).toContain('malformed')
    expect(cronProblem('1-2-3 * * * *')).toContain('malformed')
    expect(cronProblem(', * * * *')).toBeDefined()
    expect(cronProblem('*/15 * * * *')).toBeUndefined()
    expect(() => parseCron('1 2 3')).toThrow(CronSyntaxError)
  })

  it('rethrows an unexpected failure', () => {
    expect(() => cronProblem(undefined as never)).toThrow(TypeError)
  })

  it('expands a stepped range to its upper bound', () => {
    expect(parseCron('0-30/10 * * * *').minutes).toEqual([0, 10, 20, 30])
    expect(parseCron('5/20 * * * *').minutes).toEqual([5, 25, 45])
  })
})

describe('nextFire in a stored time zone', () => {
  const at = (stamp: string): number => Date.parse(stamp)
  const daily = (minute: number, timeZone: string) => ({ weekly: { days: [0, 1, 2, 3, 4, 5, 6], minute }, utcOffsetMinutes: 0, timeZone })

  it('reads 09:00 as the local time in Asia/Shanghai', () => {
    expect(nextFire(daily(540, 'Asia/Shanghai'), at('2026-12-21T02:00:00Z'))).toBe(at('2026-12-22T01:00:00Z'))
    expect(nextFire({ cron: '0 9 * * *', utcOffsetMinutes: 0, timeZone: 'Asia/Shanghai' }, at('2026-12-21T00:00:00Z'))).toBe(at('2026-12-21T01:00:00Z'))
  })

  it('keeps the local time across a daylight-saving change in America/New_York', () => {
    const timing = daily(540, 'America/New_York')
    expect(nextFires(timing, at('2026-03-07T00:00:00Z'), 2)).toEqual([at('2026-03-07T14:00:00Z'), at('2026-03-08T13:00:00Z')])
    expect(firesBetween(timing, at('2026-10-31T14:00:00Z'), at('2026-11-01T15:00:00Z'), 5)).toEqual([at('2026-11-01T14:00:00Z')])
  })

  it('fires once for a repeated local time and skips one that does not exist', () => {
    expect(nextFires(daily(90, 'America/New_York'), at('2026-11-01T00:00:00Z'), 2))
      .toEqual([at('2026-11-01T05:30:00Z'), at('2026-11-02T06:30:00Z')])
    expect(nextFire(daily(150, 'America/New_York'), at('2026-03-08T00:00:00Z'))).toBe(at('2026-03-09T06:30:00Z'))
  })
})
