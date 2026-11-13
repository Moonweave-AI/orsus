import { describe, expect, it } from 'vitest'
import { RitualInvalid } from '../src/errors.ts'
import { localDate, nextOccurrence, occurrencesBetween, validateSchedule } from '../src/schedule.ts'
import type { RitualSchedule } from '../src/types.ts'

const weekly = (overrides: Partial<Extract<RitualSchedule, { kind: 'weekly' }>> = {}): RitualSchedule => ({
  kind: 'weekly', time: '09:30', timeZone: 'UTC', weekdays: [1, 2, 3, 4, 5], ...overrides,
})
const every = (overrides: Partial<Extract<RitualSchedule, { kind: 'every-weeks' }>> = {}): RitualSchedule => ({
  kind: 'every-weeks', time: '10:00', timeZone: 'UTC', weekday: 1, intervalWeeks: 2, anchorDate: '2026-11-09', ...overrides,
})
const monthly = (overrides: Partial<Extract<RitualSchedule, { kind: 'monthly' }>> = {}): RitualSchedule => ({
  kind: 'monthly', time: '10:00', timeZone: 'UTC', dayOfMonth: 1, ...overrides,
})
const at = (iso: string): number => Date.parse(iso)

describe('validateSchedule', () => {
  it('accepts every schedule kind', () => {
    for (const schedule of [weekly(), every(), monthly(), { kind: 'manual' } as const]) expect(() => validateSchedule(schedule)).not.toThrow()
  })

  it('rejects a malformed time, zone, or weekday set', () => {
    expect(() => validateSchedule(weekly({ time: '9:30' }))).toThrow(/not HH:mm/)
    expect(() => validateSchedule(weekly({ time: '24:00' }))).toThrow(RitualInvalid)
    expect(() => validateSchedule(weekly({ timeZone: 'Mars/Base' }))).toThrow(/not an IANA zone/)
    expect(() => validateSchedule(weekly({ weekdays: [] }))).toThrow(/empty/)
    expect(() => validateSchedule(weekly({ weekdays: [0] }))).toThrow(/ISO weekday/)
    expect(() => validateSchedule(weekly({ weekdays: [1.5] }))).toThrow(/ISO weekday/)
    expect(() => validateSchedule(weekly({ weekdays: [2, 2] }))).toThrow(/ascend/)
    expect(() => validateSchedule(weekly({ weekdays: [3, 1] }))).toThrow(/ascend/)
  })

  it('rejects a malformed every-weeks or monthly rule', () => {
    expect(() => validateSchedule(every({ weekday: 8 }))).toThrow(/weekday/)
    expect(() => validateSchedule(every({ intervalWeeks: 53 }))).toThrow(/intervalWeeks/)
    expect(() => validateSchedule(every({ intervalWeeks: 100000 }))).toThrow(/intervalWeeks/)
    expect(() => validateSchedule(every({ intervalWeeks: 0 }))).toThrow(/intervalWeeks/)
    expect(() => validateSchedule(every({ intervalWeeks: 1.5 }))).toThrow(/intervalWeeks/)
    expect(() => validateSchedule(every({ anchorDate: '2026-1-9' }))).toThrow(/YYYY-MM-DD/)
    expect(() => validateSchedule(every({ anchorDate: '2026-02-30' }))).toThrow(/calendar date/)
    expect(() => validateSchedule(monthly({ dayOfMonth: 0 }))).toThrow(/dayOfMonth/)
    expect(() => validateSchedule(monthly({ dayOfMonth: 29 }))).toThrow(/dayOfMonth/)
    expect(() => validateSchedule(monthly({ dayOfMonth: 1.5 }))).toThrow(/dayOfMonth/)
  })

  it('rejects a schedule of an unknown kind', () => {
    expect(() => validateSchedule({ kind: 'nope' } as never)).toThrow(/unreachable variant/)
  })
})

describe('nextOccurrence', () => {
  it('has none for a manual schedule', () => {
    expect(nextOccurrence({ kind: 'manual' }, 0)).toBeUndefined()
  })

  it('skips weekends for working-day stand-ups and is strictly after the instant', () => {
    expect(nextOccurrence(weekly(), at('2026-11-09T08:00:00Z'))).toBe(at('2026-11-09T09:30:00Z'))
    expect(nextOccurrence(weekly(), at('2026-11-09T09:30:00Z'))).toBe(at('2026-11-10T09:30:00Z'))
    expect(nextOccurrence(weekly(), at('2026-11-13T10:00:00Z'))).toBe(at('2026-11-16T09:30:00Z'))
  })

  it('reads the time in the schedule zone', () => {
    expect(nextOccurrence(weekly({ timeZone: 'Asia/Shanghai' }), at('2026-11-09T00:00:00Z'))).toBe(at('2026-11-09T01:30:00Z'))
  })

  it('moves a time inside a daylight-saving gap to the next valid instant and uses the earlier of an overlap', () => {
    const gap = weekly({ time: '02:30', timeZone: 'America/New_York', weekdays: [7] })
    expect(nextOccurrence(gap, at('2026-03-08T00:00:00Z'))).toBe(at('2026-03-08T07:30:00Z'))
    const overlap = weekly({ time: '01:30', timeZone: 'America/New_York', weekdays: [7] })
    expect(nextOccurrence(overlap, at('2026-11-01T00:00:00Z'))).toBe(at('2026-11-01T05:30:00Z'))
  })

  it('finds the first day of the next month and wraps the year', () => {
    expect(nextOccurrence(monthly(), at('2026-11-12T00:00:00Z'))).toBe(at('2026-12-01T10:00:00Z'))
    expect(nextOccurrence(monthly({ dayOfMonth: 28 }), at('2026-12-28T10:00:00Z'))).toBe(at('2027-01-28T10:00:00Z'))
  })

  it('starts at a distant future anchor and bounds the largest interval', () => {
    const future = every({ anchorDate: '2027-06-01', weekday: 2, intervalWeeks: 52 })
    validateSchedule(future)
    expect(nextOccurrence(future, at('2026-11-13T00:00:00Z'))).toBe(at('2027-06-01T10:00:00Z'))
    expect(nextOccurrence(future, at('2027-06-01T10:00:00Z'))).toBe(at('2028-05-30T10:00:00Z'))
    const monday = every({ anchorDate: '2027-06-01', intervalWeeks: 2 })
    expect(nextOccurrence(monday, at('2026-11-13T00:00:00Z'))).toBe(at('2027-06-14T10:00:00Z'))
  })

  it('counts every-weeks from the anchor week and never runs before the anchor', () => {
    const sprint = every()
    expect(nextOccurrence(sprint, at('2026-11-01T00:00:00Z'))).toBe(at('2026-11-09T10:00:00Z'))
    expect(nextOccurrence(sprint, at('2026-11-09T10:00:00Z'))).toBe(at('2026-11-23T10:00:00Z'))
    const friday = every({ weekday: 5, anchorDate: '2026-11-11' })
    expect(nextOccurrence(friday, at('2026-11-09T00:00:00Z'))).toBe(at('2026-11-13T10:00:00Z'))
    expect(nextOccurrence(friday, at('2026-11-13T10:00:00Z'))).toBe(at('2026-11-27T10:00:00Z'))
    expect(nextOccurrence(every({ intervalWeeks: 1 }), at('2026-11-09T10:00:00Z'))).toBe(at('2026-11-16T10:00:00Z'))
  })
})

describe('occurrencesBetween', () => {
  it('lists occurrences in a half-open range', () => {
    expect(occurrencesBetween(weekly(), at('2026-11-09T09:30:00Z'), at('2026-11-11T09:30:00Z')))
      .toEqual([at('2026-11-10T09:30:00Z'), at('2026-11-11T09:30:00Z')])
    expect(occurrencesBetween({ kind: 'manual' }, 0, 10_000)).toEqual([])
  })
})

describe('localDate', () => {
  it('reads the date in the zone', () => {
    expect(localDate(at('2026-11-09T23:00:00Z'), 'Asia/Shanghai')).toBe('2026-11-10')
  })
})

describe('nextOccurrence with a corrupt kind', () => {
  it('rejects a calendar rule of an unknown kind', () => {
    expect(() => nextOccurrence({ kind: 'nope', time: '09:30', timeZone: 'UTC' } as never, 0)).toThrow(/unreachable variant/)
  })
})
