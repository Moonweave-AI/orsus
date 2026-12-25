/**
 * Pure next-fire computation for `schedule` triggers: fixed intervals, weekly times, and five-field cron
 * expressions evaluated in an IANA time zone or at a fixed UTC offset. Browser-safe, so an editor can preview upcoming runs with the
 * same function the engine uses.
 * @module @moonweaveai/orsus-experimental-automations/next-fire
 */

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000
/** Longest forward search, in days. Covers a leap-day expression such as `0 0 29 2 *`. */
const MAX_SEARCH_DAYS = 366 * 8

/** Fire every `everyMinutes` minutes, aligned to the epoch. */
export interface IntervalSchedule {
  readonly everyMinutes: number
}

/** Fire at one minute of the local day on the listed weekdays. */
export interface WeeklySchedule {
  /** Weekdays, `0` for Sunday through `6` for Saturday. */
  readonly weekly: {
    readonly days: readonly number[]
    /** Minute of the local day, `0` through `1439`. */
    readonly minute: number
  }
  /** Offset of the local clock from UTC, in minutes. */
  readonly utcOffsetMinutes: number
  /** IANA zone the local time is read in; when absent the fixed offset applies. */
  readonly timeZone?: string | undefined
}

/** Fire when a five-field cron expression matches the local clock. */
export interface CronSchedule {
  /** `minute hour day-of-month month day-of-week`; see {@link parseCron}. */
  readonly cron: string
  /** Offset of the local clock from UTC, in minutes. */
  readonly utcOffsetMinutes: number
  /** IANA zone the local time is read in; when absent the fixed offset applies. */
  readonly timeZone?: string | undefined
}

/** The timing part of a `schedule` trigger. */
export type ScheduleTiming = IntervalSchedule | WeeklySchedule | CronSchedule

/** A cron expression that cannot be parsed. */
export class CronSyntaxError extends Error {
  /** @param message - which field is wrong and why. */
  constructor(message: string) {
    super(message)
    this.name = 'CronSyntaxError'
  }
}

/** A parsed cron expression: the allowed values of each field and whether day fields were restricted. */
export interface ParsedCron {
  readonly minutes: readonly number[]
  readonly hours: readonly number[]
  readonly daysOfMonth: ReadonlySet<number>
  readonly months: ReadonlySet<number>
  readonly daysOfWeek: ReadonlySet<number>
  /** True when the day-of-month field was `*`. */
  readonly domAny: boolean
  /** True when the day-of-week field was `*`. */
  readonly dowAny: boolean
}

interface FieldSpec {
  readonly name: string
  readonly min: number
  readonly max: number
}

const FIELDS: readonly FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day-of-week', min: 0, max: 7 },
]

function integer(text: string, spec: FieldSpec): number {
  if (!/^\d+$/.test(text)) throw new CronSyntaxError(`${spec.name}: '${text}' is not a number`)
  const value = Number(text)
  if (value < spec.min || value > spec.max) throw new CronSyntaxError(`${spec.name}: ${text} is outside ${String(spec.min)}-${String(spec.max)}`)
  return value
}

function parseField(raw: string, spec: FieldSpec): Set<number> {
  const values = new Set<number>()
  for (const part of raw.split(',')) {
    const [range = '', stepText, extra] = part.split('/')
    if (extra !== undefined || range === '') throw new CronSyntaxError(`${spec.name}: '${part}' is malformed`)
    let step = 1
    if (stepText !== undefined) {
      step = integer(stepText, { name: spec.name, min: 1, max: spec.max })
    }
    let from = spec.min
    let to = spec.max
    if (range !== '*') {
      const [lo = '', hi, more] = range.split('-')
      if (more !== undefined) throw new CronSyntaxError(`${spec.name}: '${range}' is malformed`)
      from = integer(lo, spec)
      to = hi === undefined ? (stepText === undefined ? from : spec.max) : integer(hi, spec)
      if (from > to) throw new CronSyntaxError(`${spec.name}: range ${range} runs backwards`)
    }
    for (let value = from; value <= to; value += step) values.add(value)
  }
  return values
}

/**
 * Parse a five-field cron expression. Each field accepts `*`, a value, an `a-b` range, step suffixes (`/n`),
 * and comma lists. Day-of-week `0` and `7` both mean Sunday. When both day fields are restricted, a day
 * matches when either does.
 * @param expression - `minute hour day-of-month month day-of-week`.
 * @returns the allowed values of each field.
 * @throws CronSyntaxError when the expression does not have five valid fields.
 */
export function parseCron(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) throw new CronSyntaxError('a cron expression has five fields: minute hour day-of-month month day-of-week')
  const [minutes, hours, dom, months, dow] = fields.map((field, index) => parseField(field, FIELDS[index] as FieldSpec)) as [
    Set<number>, Set<number>, Set<number>, Set<number>, Set<number>,
  ]
  if (dow.has(7)) {
    dow.delete(7)
    dow.add(0)
  }
  return {
    minutes: [...minutes].sort((a, b) => a - b),
    hours: [...hours].sort((a, b) => a - b),
    daysOfMonth: dom,
    months,
    daysOfWeek: dow,
    domAny: fields[2] === '*',
    dowAny: fields[4] === '*',
  }
}

/**
 * Describe why a cron expression is invalid.
 * @param expression - candidate expression.
 * @returns the reason, or undefined when the expression parses.
 */
export function cronProblem(expression: string): string | undefined {
  try {
    parseCron(expression)
    return undefined
  } catch (error) {
    if (error instanceof CronSyntaxError) return error.message
    throw error
  }
}

interface DayPlan {
  readonly dayMatches: (date: Date) => boolean
  readonly minutesOfDay: readonly number[]
}

function planOf(timing: WeeklySchedule | CronSchedule): DayPlan {
  if ('weekly' in timing) {
    const days = new Set(timing.weekly.days)
    return { dayMatches: date => days.has(date.getUTCDay()), minutesOfDay: [timing.weekly.minute] }
  }
  const parsed = parseCron(timing.cron)
  const minutesOfDay = parsed.hours.flatMap(hour => parsed.minutes.map(minute => hour * 60 + minute))
  return {
    minutesOfDay,
    dayMatches: (date) => {
      if (!parsed.months.has(date.getUTCMonth() + 1)) return false
      const domOk = parsed.daysOfMonth.has(date.getUTCDate())
      const dowOk = parsed.daysOfWeek.has(date.getUTCDay())
      return parsed.domAny || parsed.dowAny ? domOk && dowOk : domOk || dowOk
    },
  }
}

/**
 * Whether the runtime knows a time zone identifier.
 * @param zone - candidate IANA identifier.
 * @returns true when dates can be formatted in it.
 */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch (_rangeError) {
    // Intl reports an unknown zone only by throwing.
    return false
  }
}

/**
 * First fire strictly after a moment.
 * @param timing - interval, weekly, or cron timing.
 * @param after - epoch milliseconds.
 * @returns the fire time in epoch milliseconds, or undefined when none occurs within eight years.
 * @throws CronSyntaxError when a cron expression is invalid.
 */
export function nextFire(timing: ScheduleTiming, after: number): number | undefined {
  if ('everyMinutes' in timing) {
    const step = timing.everyMinutes * MINUTE_MS
    return (Math.floor(after / step) + 1) * step
  }
  if (timing.timeZone !== undefined) return nextFireInTimeZone(timing, after, timing.timeZone)
  const plan = planOf(timing)
  const offset = timing.utcOffsetMinutes * MINUTE_MS
  const firstMinute = Math.floor((after + offset) / MINUTE_MS) * MINUTE_MS + MINUTE_MS
  const firstDay = Math.floor(firstMinute / DAY_MS) * DAY_MS
  for (let index = 0; index < MAX_SEARCH_DAYS; index += 1) {
    const dayStart = firstDay + index * DAY_MS
    if (!plan.dayMatches(new Date(dayStart))) continue
    const floor = index === 0 ? (firstMinute - dayStart) / MINUTE_MS : 0
    const minute = plan.minutesOfDay.find(candidate => candidate >= floor)
    if (minute !== undefined) return dayStart + minute * MINUTE_MS - offset
  }
  return undefined
}

/**
 * The next several fires, for a preview such as "next three runs".
 * @param timing - interval, weekly, or cron timing.
 * @param after - epoch milliseconds.
 * @param count - how many fires to return.
 * @returns up to `count` ascending fire times.
 * @throws CronSyntaxError when a cron expression is invalid.
 */
export function nextFires(timing: ScheduleTiming, after: number, count: number): number[] {
  const fires: number[] = []
  let cursor = after
  while (fires.length < count) {
    const fire = nextFire(timing, cursor)
    if (fire === undefined) break
    fires.push(fire)
    cursor = fire
  }
  return fires
}

/**
 * Every fire in a half-open window, for the engine's tick.
 * @param timing - interval, weekly, or cron timing.
 * @param after - exclusive lower bound, epoch milliseconds.
 * @param until - inclusive upper bound, epoch milliseconds.
 * @param limit - most fires returned, so a long gap cannot flood the engine.
 * @returns ascending fire times in `(after, until]`.
 * @throws CronSyntaxError when a cron expression is invalid.
 */
export function firesBetween(timing: ScheduleTiming, after: number, until: number, limit: number): number[] {
  const fires: number[] = []
  for (let fire = nextFire(timing, after); fire !== undefined && fire <= until && fires.length < limit; fire = nextFire(timing, fire)) {
    fires.push(fire)
  }
  return fires
}

interface LocalWallClock {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly weekday: number
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

function readLocalWallClock(formatter: Intl.DateTimeFormat, epochMs: number): LocalWallClock {
  const parts = formatter.formatToParts(new Date(epochMs))
  let year = 0
  let month = 1
  let day = 1
  let hour = 0
  let minute = 0
  let weekday = 0
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value)
    else if (part.type === 'month') month = Number(part.value)
    else if (part.type === 'day') day = Number(part.value)
    else if (part.type === 'hour') hour = Number(part.value) === 24 ? 0 : Number(part.value)
    else if (part.type === 'minute') minute = Number(part.value)
    else if (part.type === 'weekday') weekday = WEEKDAY_INDEX[part.value] ?? 0
  }
  return { year, month, day, hour, minute, weekday }
}

function utcOffsetMinutesAt(formatter: Intl.DateTimeFormat, epochMs: number): number {
  const local = readLocalWallClock(formatter, epochMs)
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, 0, 0)
  return Math.round((asUtc - Math.floor(epochMs / MINUTE_MS) * MINUTE_MS) / MINUTE_MS)
}

function localWallKey(local: LocalWallClock): string {
  return `${local.year}-${local.month}-${local.day}T${local.hour}:${local.minute}`
}

function resolveFirstUtcMatch(
  formatter: Intl.DateTimeFormat,
  year: number,
  month: number,
  day: number,
  minuteOfDay: number,
): number | undefined {
  const hour = Math.floor(minuteOfDay / 60)
  const minute = minuteOfDay % 60
  const naiveUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  // Sample offsets across a +/-14h window to bracket any IANA DST transition unambiguously.
  const offsets = new Set<number>()
  for (const deltaHours of [-14, -2, 0, 2, 14]) {
    offsets.add(utcOffsetMinutesAt(formatter, naiveUtc + deltaHours * 60 * MINUTE_MS))
  }
  const candidates: number[] = []
  for (const offsetMin of offsets) {
    const candidate = naiveUtc - offsetMin * MINUTE_MS
    const check = readLocalWallClock(formatter, candidate)
    if (check.year === year && check.month === month && check.day === day && check.hour === hour && check.minute === minute) {
      candidates.push(candidate)
    }
  }
  candidates.sort((a, b) => a - b)
  return candidates[0]
}

/**
 * First fire strictly after `after` evaluated in an IANA timezone with DST awareness.
 * Nonexistent spring-forward local times are skipped; ambiguous fall-back local times fire
 * once on their first (earlier UTC) occurrence and never repeat on the second pass.
 * @param timing - interval, weekly, or cron timing (fixed `utcOffsetMinutes` ignored for weekly/cron).
 * @param after - exclusive lower bound, epoch milliseconds.
 * @param timeZone - valid IANA timezone identifier (e.g. `'America/New_York'`, `'Asia/Shanghai'`).
 * @returns first valid fire instant in epoch milliseconds, or undefined within eight years.
 * @throws RangeError when `timeZone` is not recognized by `Intl.DateTimeFormat`.
 */
export function nextFireInTimeZone(
  timing: IntervalSchedule | WeeklySchedule | CronSchedule,
  after: number,
  timeZone: string,
): number | undefined {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  })
  if ('everyMinutes' in timing) return nextFire(timing, after)
  const plan = planOf(timing)
  const afterLocal = readLocalWallClock(formatter, after)
  const afterKey = localWallKey(afterLocal)
  const startDayUtc = Date.UTC(afterLocal.year, afterLocal.month - 1, afterLocal.day, 0, 0, 0, 0)
  for (let index = 0; index < MAX_SEARCH_DAYS; index += 1) {
    const calendarDate = new Date(startDayUtc + index * DAY_MS)
    if (!plan.dayMatches(calendarDate)) continue
    const year = calendarDate.getUTCFullYear()
    const month = calendarDate.getUTCMonth() + 1
    const day = calendarDate.getUTCDate()
    for (const minuteOfDay of plan.minutesOfDay) {
      // Earlier wall times of the current day are already past; resolving each one is costly.
      if (index === 0 && minuteOfDay < afterLocal.hour * 60 + afterLocal.minute) continue
      const hour = Math.floor(minuteOfDay / 60)
      const minute = minuteOfDay % 60
      const key = `${year}-${month}-${day}T${hour}:${minute}`
      // Skip the ambiguous fall-back second occurrence when `after` already matched that wall time.
      if (key === afterKey) continue
      const candidate = resolveFirstUtcMatch(formatter, year, month, day, minuteOfDay)
      if (candidate !== undefined && candidate > after) return candidate
    }
  }
  return undefined
}

/**
 * Compute up to `count` ascending DST-aware fire instants in an IANA timezone (e.g. next-3 preview).
 * @param timing - interval, weekly, or cron timing.
 * @param after - exclusive lower bound, epoch milliseconds.
 * @param count - maximum number of fires to return.
 * @param timeZone - valid IANA timezone identifier.
 * @returns up to `count` ascending fire times in epoch milliseconds.
 */
export function nextFiresInTimeZone(
  timing: IntervalSchedule | WeeklySchedule | CronSchedule,
  after: number,
  count: number,
  timeZone: string,
): number[] {
  const fires: number[] = []
  let cursor = after
  while (fires.length < count) {
    const fire = nextFireInTimeZone(timing, cursor, timeZone)
    if (fire === undefined) break
    fires.push(fire)
    cursor = fire
  }
  return fires
}
