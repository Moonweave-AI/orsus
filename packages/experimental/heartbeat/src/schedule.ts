/**
 * Time-zone arithmetic for heartbeat windows and the daily budget day. Everything is pure and takes the instant as input.
 * @module @moonweaveai/cantilune-experimental-heartbeat/schedule
 */

import type { HeartbeatSpec, HeartbeatWindow } from './types.ts'

/** A wall-clock reading in one time zone. */
export interface LocalTime {
  /** Calendar day as `YYYY-MM-DD`. */
  readonly day: string
  /** Minutes since local midnight, with seconds as the fraction. */
  readonly minutes: number
}

const MINUTES_PER_DAY = 1440
/** Smallest retry: one second, so a retry never lands before the boundary it waits for. */
const MIN_RETRY_MINUTES = 1 / 60

/**
 * Read the wall clock of an instant in a time zone.
 * @param instant - the instant.
 * @param timeZone - IANA time zone.
 * @returns the local day and minute of day.
 */
export function localTime(instant: Date, timeZone: string): LocalTime {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant)
  const part = Object.fromEntries(parts.map(({ type, value }) => [type, value])) as Record<Intl.DateTimeFormatPartTypes, string>
  const read = (type: Intl.DateTimeFormatPartTypes): string => part[type]
  return {
    day: `${read('year')}-${read('month')}-${read('day')}`,
    minutes: Number(read('hour')) * 60 + Number(read('minute')) + Number(read('second')) / 60,
  }
}

/**
 * Convert `HH:MM` to minutes since midnight.
 * @param clock - a time already validated as `HH:MM`.
 * @returns minutes since midnight.
 */
export function clockMinutes(clock: string): number {
  const [hours = '0', minutes = '0'] = clock.split(':')
  return Number(hours) * 60 + Number(minutes)
}

/**
 * Test whether a minute of day lies inside a window.
 * @param window - window from `start` (inclusive) to `end` (exclusive); `start` after `end` crosses midnight.
 * @param minutes - minutes since local midnight.
 * @returns true inside the window.
 */
export function windowContains(window: HeartbeatWindow, minutes: number): boolean {
  const start = clockMinutes(window.start)
  const end = clockMinutes(window.end)
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end
}

/**
 * Minutes from a minute of day until the next occurrence of a boundary.
 * @param minutes - minutes since local midnight.
 * @param boundary - `HH:MM` boundary.
 * @returns the wait in minutes, at least one second.
 */
export function minutesUntil(minutes: number, boundary: string): number {
  const wait = (clockMinutes(boundary) - minutes + MINUTES_PER_DAY) % MINUTES_PER_DAY
  return Math.max(wait, MIN_RETRY_MINUTES)
}

/** Result of testing the windows of a spec. */
export type WindowVerdict =
  | { readonly open: true }
  | { readonly open: false; readonly reason: 'outside-active-hours' | 'quiet-hours'; readonly retryInMinutes: number }

/**
 * Test whether a tick may run now.
 * @param spec - resolved heartbeat spec.
 * @param now - the instant.
 * @returns open, or the rule that closes the windows with the wait until that rule's boundary.
 */
export function evaluateWindows(spec: HeartbeatSpec, now: Date): WindowVerdict {
  const { minutes } = localTime(now, spec.timeZone)
  if (spec.activeHours !== undefined && !windowContains(spec.activeHours, minutes)) {
    return { open: false, reason: 'outside-active-hours', retryInMinutes: minutesUntil(minutes, spec.activeHours.start) }
  }
  const quiet = spec.quietHours.find(window => windowContains(window, minutes))
  if (quiet !== undefined) return { open: false, reason: 'quiet-hours', retryInMinutes: minutesUntil(minutes, quiet.end) }
  return { open: true }
}

/**
 * Minutes until the next local midnight.
 * @param now - the instant.
 * @param timeZone - IANA time zone.
 * @returns the wait in minutes, at least one second.
 */
export function minutesUntilNextDay(now: Date, timeZone: string): number {
  return Math.max(MINUTES_PER_DAY - localTime(now, timeZone).minutes, MIN_RETRY_MINUTES)
}

/**
 * Find the instant of the last local midnight, from the local clock reading.
 * @param now - the instant.
 * @param timeZone - IANA time zone.
 * @returns epoch milliseconds of local midnight; a day with a clock change is off by the change.
 */
export function localDayStart(now: Date, timeZone: string): number {
  return now.getTime() - localTime(now, timeZone).minutes * 60_000
}
