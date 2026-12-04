import { describe, expect, it } from 'vitest'
import { clockMinutes, evaluateWindows, localDayStart, localTime, minutesUntil, minutesUntilNextDay, windowContains } from '../src/schedule.ts'
import type { HeartbeatSpec } from '../src/types.ts'

const spec = (overrides: Partial<HeartbeatSpec>): HeartbeatSpec => ({
  intervalMinutes: 30, jitterMinutes: 5, timeZone: 'UTC', quietHours: [], checklist: [], idleBudgetShare: 0.2, ...overrides,
})

describe('local time', () => {
  it('reads the wall clock of a zone, with seconds as a fraction', () => {
    expect(localTime(new Date('2026-12-03T23:30:30Z'), 'UTC')).toEqual({ day: '2026-12-03', minutes: 23 * 60 + 30.5 })
    expect(localTime(new Date('2026-12-03T23:30:00Z'), 'Asia/Shanghai')).toEqual({ day: '2026-12-04', minutes: 7 * 60 + 30 })
  })

  it('finds local midnight and the wait for the next day', () => {
    const now = new Date('2026-12-03T10:15:00Z')
    expect(localDayStart(now, 'UTC')).toBe(Date.parse('2026-12-03T00:00:00Z'))
    expect(minutesUntilNextDay(now, 'UTC')).toBe(24 * 60 - 615)
    expect(minutesUntilNextDay(new Date('2026-12-03T23:59:59.999Z'), 'UTC')).toBeCloseTo(1 / 60, 5)
  })
})

describe('windows', () => {
  it('parses clock times', () => {
    expect(clockMinutes('07:05')).toBe(425)
  })

  it('contains minutes of a same-day window with an exclusive end', () => {
    const window = { start: '09:00', end: '17:00' }
    expect(windowContains(window, 9 * 60)).toBe(true)
    expect(windowContains(window, 17 * 60 - 1)).toBe(true)
    expect(windowContains(window, 17 * 60)).toBe(false)
    expect(windowContains(window, 3 * 60)).toBe(false)
  })

  it('contains minutes of a window that crosses midnight', () => {
    const window = { start: '22:00', end: '06:00' }
    expect(windowContains(window, 23 * 60)).toBe(true)
    expect(windowContains(window, 5 * 60)).toBe(true)
    expect(windowContains(window, 6 * 60)).toBe(false)
    expect(windowContains(window, 12 * 60)).toBe(false)
  })

  it('waits for a boundary, wrapping past midnight and never less than a second', () => {
    expect(minutesUntil(8 * 60, '09:30')).toBe(90)
    expect(minutesUntil(23 * 60, '01:00')).toBe(120)
    expect(minutesUntil(9 * 60, '09:00')).toBeCloseTo(1 / 60, 5)
  })
})

describe('evaluateWindows', () => {
  const active = { start: '08:00', end: '22:00' }

  it('opens inside the active hours', () => {
    expect(evaluateWindows(spec({ activeHours: active }), new Date('2026-12-03T12:00:00Z'))).toEqual({ open: true })
    expect(evaluateWindows(spec({}), new Date('2026-12-03T03:00:00Z'))).toEqual({ open: true })
  })

  it('waits for the start of the active hours outside them, in the spec zone', () => {
    expect(evaluateWindows(spec({ activeHours: active }), new Date('2026-12-03T06:30:00Z')))
      .toEqual({ open: false, reason: 'outside-active-hours', retryInMinutes: 90 })
    expect(evaluateWindows(spec({ activeHours: active, timeZone: 'Asia/Shanghai' }), new Date('2026-12-03T15:00:00Z')))
      .toEqual({ open: false, reason: 'outside-active-hours', retryInMinutes: 9 * 60 })
  })

  it('waits for the end of the quiet window that holds the instant', () => {
    const quietHours = [{ start: '12:00', end: '13:00' }, { start: '18:00', end: '19:30' }]
    expect(evaluateWindows(spec({ activeHours: active, quietHours }), new Date('2026-12-03T18:30:00Z')))
      .toEqual({ open: false, reason: 'quiet-hours', retryInMinutes: 60 })
    expect(evaluateWindows(spec({ activeHours: active, quietHours }), new Date('2026-12-03T14:00:00Z'))).toEqual({ open: true })
  })
})
