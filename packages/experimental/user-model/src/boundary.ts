/**
 * Pure boundary matching: topic and hours rules, with quiet-hour windows that may cross midnight.
 * @module @moonweaveai/cantilune-experimental-user-model/boundary
 */

import { UserModelError } from './errors.ts'
import type { BoundaryRule, HoursWindow, Weekday } from './types.ts'

/** Weekdays in `Intl` week order starting Monday. */
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u

/**
 * Normalize a topic for comparison.
 * @param topic - topic text.
 * @returns the trimmed, lower-cased topic.
 */
export function normalizeTopic(topic: string): string {
  return topic.trim().toLowerCase()
}

function minutesOf(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))
}

/**
 * Check that a time zone name is an IANA zone the runtime knows.
 * @param timeZone - zone name.
 * @throws {UserModelError} `USER_MODEL_INVALID_REQUEST` for an unknown zone.
 */
export function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
  } catch (error: unknown) {
    throw new UserModelError(`user model: '${timeZone}' is not an IANA time zone`, 'USER_MODEL_INVALID_REQUEST', { cause: error })
  }
}

/**
 * Check a boundary rule's own fields.
 * @param rule - the rule to check.
 * @throws {UserModelError} `USER_MODEL_INVALID_REQUEST` for no topics, a blank topic, no windows, a malformed or empty
 * window, or an unknown time zone.
 */
export function assertRule(rule: BoundaryRule): void {
  if (rule.kind === 'topics') {
    if (rule.topics.length === 0 || rule.topics.some(topic => normalizeTopic(topic) === '')) {
      throw new UserModelError('user model: a topics boundary needs at least one non-blank topic', 'USER_MODEL_INVALID_REQUEST')
    }
    return
  }
  assertTimeZone(rule.timeZone)
  if (rule.windows.length === 0) throw new UserModelError('user model: an hours boundary needs at least one window', 'USER_MODEL_INVALID_REQUEST')
  for (const window of rule.windows) {
    if (!CLOCK_TIME.test(window.start) || !CLOCK_TIME.test(window.end) || window.start === window.end) {
      throw new UserModelError(`user model: window ${window.start}-${window.end} must use distinct HH:MM times`, 'USER_MODEL_INVALID_REQUEST')
    }
    if (window.days?.length === 0) throw new UserModelError('user model: a window with an empty day list never applies', 'USER_MODEL_INVALID_REQUEST')
  }
}

/**
 * Test whether a topic falls under a topics rule.
 * @param rule - boundary topics.
 * @param topic - topic of the interruption.
 * @returns true when the topic equals a boundary topic or is a `/`-separated child of one, ignoring case.
 */
export function topicMatches(rule: readonly string[], topic: string): boolean {
  const wanted = normalizeTopic(topic)
  return rule.some((entry) => {
    const own = normalizeTopic(entry)
    return wanted === own || wanted.startsWith(`${own}/`)
  })
}

/**
 * Test whether free text mentions a boundary topic as a whole word or phrase.
 * @param topics - boundary topics.
 * @param text - text of the interruption.
 * @returns true when a topic occurs in the text, ignoring case and punctuation.
 */
export function topicMentioned(topics: readonly string[], text: string): boolean {
  const squash = (value: string): string => ` ${value.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
  const haystack = squash(text)
  return topics.some(topic => haystack.includes(squash(topic)))
}

interface LocalTime {
  /** Index into {@link WEEKDAYS}. */
  readonly day: number
  readonly minutes: number
}

function localTime(at: Date, timeZone: string): LocalTime {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(at)
  const fields = new Map(parts.map(part => [part.type, part.value]))
  return {
    day: WEEKDAYS.indexOf(`${fields.get('weekday')}`.toLowerCase().slice(0, 3) as Weekday),
    minutes: Number(fields.get('hour')) * 60 + Number(fields.get('minute')),
  }
}

function windowHolds(window: HoursWindow, local: LocalTime): boolean {
  const days = (window.days ?? WEEKDAYS).map(day => WEEKDAYS.indexOf(day))
  const start = minutesOf(window.start)
  const end = minutesOf(window.end)
  if (start < end) return days.includes(local.day) && local.minutes >= start && local.minutes < end
  if (local.minutes >= start) return days.includes(local.day)
  return local.minutes < end && days.includes((local.day + 6) % 7)
}

/**
 * Test whether an instant falls inside any window of an hours rule.
 * @param windows - the rule's windows.
 * @param timeZone - zone in which the windows are written.
 * @param at - the instant.
 * @returns true when a window holds at `at`; a window that crosses midnight belongs to its starting day.
 */
export function hoursMatch(windows: readonly HoursWindow[], timeZone: string, at: Date): boolean {
  const local = localTime(at, timeZone)
  return windows.some(window => windowHolds(window, local))
}
