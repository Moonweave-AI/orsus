/**
 * Ritual schedule validation and occurrence calculation in an explicit IANA zone.
 * A local time inside a daylight-saving gap runs at the next valid instant; an ambiguous local time uses the earlier instant.
 * @module @moonweaveai/dsh-experimental-rituals/schedule
 */

import { Temporal } from '@js-temporal/polyfill'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { RitualInvalid } from './errors.ts'
import type { RitualSchedule } from './types.ts'

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** Search horizon in days for the next occurrence of a calendar rule. */
const HORIZON_DAYS = 62

function checkedZone(zone: string): void {
  try {
    Temporal.Now.zonedDateTimeISO(zone)
  } catch (error) {
    throw new RitualInvalid(`timeZone '${zone}' is not an IANA zone: ${String(error)}`)
  }
}

function checkedTime(time: string): { hour: number; minute: number } {
  const match = TIME.exec(time)
  if (match === null) throw new RitualInvalid(`time '${time}' is not HH:mm`)
  return { hour: Number(match[1]), minute: Number(match[2]) }
}

function checkedWeekday(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 1 || value > 7) throw new RitualInvalid(`${field} must be an ISO weekday from 1 to 7`)
}

/**
 * Validate a schedule.
 * @param schedule - the schedule to check.
 * @throws RitualInvalid when a field breaks its rule.
 */
export function validateSchedule(schedule: RitualSchedule): void {
  switch (schedule.kind) {
    case 'manual':
      return
    case 'weekly': {
      checkedTime(schedule.time)
      checkedZone(schedule.timeZone)
      if (schedule.weekdays.length === 0) throw new RitualInvalid('weekdays is empty')
      let previous = 0
      for (const day of schedule.weekdays) {
        checkedWeekday(day, 'weekdays')
        if (day <= previous) throw new RitualInvalid('weekdays must ascend without repeats')
        previous = day
      }
      return
    }
    case 'every-weeks': {
      checkedTime(schedule.time)
      checkedZone(schedule.timeZone)
      checkedWeekday(schedule.weekday, 'weekday')
      if (!Number.isInteger(schedule.intervalWeeks) || schedule.intervalWeeks < 1 || schedule.intervalWeeks > 52) {
        throw new RitualInvalid('intervalWeeks must be an integer from 1 to 52')
      }
      anchor(schedule.anchorDate)
      return
    }
    case 'monthly': {
      checkedTime(schedule.time)
      checkedZone(schedule.timeZone)
      if (!Number.isInteger(schedule.dayOfMonth) || schedule.dayOfMonth < 1 || schedule.dayOfMonth > 28) {
        throw new RitualInvalid('dayOfMonth must be an integer from 1 to 28')
      }
      return
    }
    default:
      assertNever(schedule, 'ritual schedule')
  }
}

function anchor(value: string): Temporal.PlainDate {
  if (!DATE.test(value)) throw new RitualInvalid(`anchorDate '${value}' is not YYYY-MM-DD`)
  try {
    return Temporal.PlainDate.from(value, { overflow: 'reject' })
  } catch (error) {
    throw new RitualInvalid(`anchorDate '${value}' is not a calendar date: ${String(error)}`)
  }
}

/**
 * Local date `YYYY-MM-DD` of an instant in a zone.
 * @param epochMs - instant.
 * @param timeZone - IANA zone.
 * @returns the local date.
 */
export function localDate(epochMs: number, timeZone: string): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timeZone).toPlainDate().toString()
}

function at(date: Temporal.PlainDate, time: string, timeZone: string): number {
  const { hour, minute } = checkedTime(time)
  return date.toZonedDateTime({ timeZone, plainTime: { hour, minute } }).epochMilliseconds
}

/**
 * First occurrence of a validated schedule strictly after an instant.
 * @param schedule - a schedule that passed {@link validateSchedule}.
 * @param after - epoch milliseconds.
 * @returns epoch milliseconds, or `undefined` for a manual schedule.
 */
export function nextOccurrence(schedule: RitualSchedule, after: number): number | undefined {
  if (schedule.kind === 'manual') return undefined
  let start = Temporal.Instant.fromEpochMilliseconds(after).toZonedDateTimeISO(schedule.timeZone).toPlainDate()
  if (schedule.kind === 'every-weeks') {
    const origin = anchor(schedule.anchorDate)
    if (Temporal.PlainDate.compare(start, origin) < 0) start = origin
  }
  for (let offset = 0; offset <= HORIZON_DAYS + 7 * (schedule.kind === 'every-weeks' ? schedule.intervalWeeks : 0); offset += 1) {
    const date = start.add({ days: offset })
    if (!matches(schedule, date)) continue
    const instant = at(date, schedule.time, schedule.timeZone)
    if (instant > after) return instant
  }
  /* v8 ignore next -- every validated schedule matches inside the horizon. */
  throw new RitualInvalid('the schedule has no occurrence inside the search horizon')
}

function matches(schedule: Exclude<RitualSchedule, { kind: 'manual' }>, date: Temporal.PlainDate): boolean {
  switch (schedule.kind) {
    case 'weekly':
      return schedule.weekdays.includes(date.dayOfWeek)
    case 'monthly':
      return date.day === schedule.dayOfMonth
    case 'every-weeks': {
      const origin = anchor(schedule.anchorDate)
      if (date.dayOfWeek !== schedule.weekday) return false
      const weeks = Math.floor(origin.subtract({ days: origin.dayOfWeek - 1 }).until(date, { largestUnit: 'days' }).days / 7)
      return weeks % schedule.intervalWeeks === 0
    }
    default:
      return assertNever(schedule, 'ritual schedule')
  }
}

/**
 * Occurrences of a validated schedule in the half-open range `(after, upTo]`, ascending.
 * @param schedule - a schedule that passed {@link validateSchedule}.
 * @param after - exclusive lower bound, epoch milliseconds.
 * @param upTo - inclusive upper bound, epoch milliseconds.
 * @returns the occurrence instants.
 */
export function occurrencesBetween(schedule: RitualSchedule, after: number, upTo: number): readonly number[] {
  const found: number[] = []
  for (let cursor = nextOccurrence(schedule, after); cursor !== undefined && cursor <= upTo; cursor = nextOccurrence(schedule, cursor)) {
    found.push(cursor)
  }
  return found
}
