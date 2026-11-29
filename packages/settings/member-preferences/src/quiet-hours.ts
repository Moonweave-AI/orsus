/**
 * Quiet-hours evaluation shared by every surface that would notify a member.
 * @module @moonweaveai/dsh-member-preferences/quiet-hours
 */

import type { QuietHours } from './types.ts'

const toMinutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))

/**
 * Minutes since local midnight in a time zone.
 * @param at - instant.
 * @param timeZone - IANA zone; absent uses the process zone.
 * @returns minutes in 0..1439.
 */
export function minutesOfDay(at: Date, timeZone?: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...timeZone === undefined ? {} : { timeZone } }).formatToParts(at)
  const get = (type: string): number => Number(parts.find(part => part.type === type)?.value ?? '0')
  return get('hour') * 60 + get('minute')
}

/**
 * Whether an instant falls inside the member's quiet hours. A window whose end is before its start wraps
 * past midnight; equal bounds are empty.
 * @param quiet - the member's window.
 * @param at - instant to test.
 * @param timeZone - the member's zone; absent uses the process zone.
 * @returns true while notifications should be held.
 */
export function isQuietNow(quiet: QuietHours, at: Date, timeZone?: string): boolean {
  if (!quiet.enabled) return false
  const from = toMinutes(quiet.from)
  const to = toMinutes(quiet.to)
  if (from === to) return false
  const now = minutesOfDay(at, timeZone)
  return from < to ? now >= from && now < to : now >= from || now < to
}
