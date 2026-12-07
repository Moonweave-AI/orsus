/**
 * Quiet hours evaluation over cron recurring windows.
 * @module @moonweaveai/cantilune-experimental-duty/quiet-hours
 */

import type { CronWindow } from '@moonweaveai/cantilune-experimental-resident/types'

/** Parsed single cron field representation (set of allowed integer values). */
export interface CronFieldSpec {
  readonly matchesAll: boolean
  readonly values: ReadonlySet<number>
}

/** Parsed 5-field cron representation. */
export interface ParsedCron {
  readonly minutes: CronFieldSpec
  readonly hours: CronFieldSpec
  readonly daysOfMonth: CronFieldSpec
  readonly months: CronFieldSpec
  readonly daysOfWeek: CronFieldSpec
}

/**
 * Parse one cron field into a set of admitted values.
 * @param expr - field expression string.
 * @param min - minimum allowed value.
 * @param max - maximum allowed value.
 * @param SundayAlias7 - whether 7 should be aliased to 0 (for days of week).
 * @returns field spec.
 */
export function parseCronField(
  expr: string,
  min: number,
  max: number,
  SundayAlias7 = false,
): CronFieldSpec {
  const trimmed = expr.trim()
  if (trimmed === '*') {
    const all = new Set<number>()
    for (let i = min; i <= max; i++) all.add(SundayAlias7 && i === 7 ? 0 : i)
    return { matchesAll: true, values: all }
  }

  const values = new Set<number>()
  const parts = trimmed.split(',')
  for (const part of parts) {
    const slash = part.split('/')
    const base = slash[0] as string
    const step = slash[1] !== undefined ? parseInt(slash[1], 10) : 1
    if (Number.isNaN(step) || step <= 0) continue

    if (base === '*' || base === '') {
      for (let i = min; i <= max; i += step) {
        values.add(SundayAlias7 && i === 7 ? 0 : i)
      }
    } else if (base.includes('-')) {
      const [startStr, endStr] = base.split('-')
      const start = parseInt(startStr as string, 10)
      const end = parseInt(endStr as string, 10)
      if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end) {
        for (let i = Math.max(min, start); i <= Math.min(max, end); i += step) {
          values.add(SundayAlias7 && i === 7 ? 0 : i)
        }
      }
    } else {
      const num = parseInt(base, 10)
      if (!Number.isNaN(num) && num >= min && num <= max) {
        values.add(SundayAlias7 && num === 7 ? 0 : num)
      }
    }
  }

  return { matchesAll: values.size >= max - min + 1, values }
}

/**
 * Parse a standard 5-field cron expression (`minute hour dom month dow`).
 * @param expression - 5-field cron string.
 * @returns parsed cron structure.
 */
export function parseCronExpression(expression: string): ParsedCron {
  const [m = '*', h = '*', dom = '*', mon = '*', dow = '*'] = expression.trim().split(/\s+/)

  return {
    minutes: parseCronField(m, 0, 59),
    hours: parseCronField(h, 0, 23),
    daysOfMonth: parseCronField(dom, 1, 31),
    months: parseCronField(mon, 1, 12),
    daysOfWeek: parseCronField(dow, 0, 7, true),
  }
}

interface LocalTimeParts {
  year: number
  month: number // 1-12
  day: number // 1-31
  hour: number // 0-23
  minute: number // 0-59
  dayOfWeek: number // 0-6 (0 is Sunday)
}

function getLocalParts(date: Date, timeZone?: string): LocalTimeParts {
  const tz = timeZone || 'UTC'
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'narrow',
      hour12: false,
    })
    const parts = formatter.formatToParts(date)
    let year = 1970
    let month = 1
    let day = 1
    let hour = 0
    let minute = 0
    for (const p of parts) {
      switch (p.type) {
        case 'year': year = parseInt(p.value, 10); break
        case 'month': month = parseInt(p.value, 10); break
        case 'day': day = parseInt(p.value, 10); break
        case 'hour': hour = parseInt(p.value, 10) % 24; break
        case 'minute': minute = parseInt(p.value, 10); break
        default: break
      }
    }
    // Formatter weekday
    const dayOfWeek = new Date(Date.UTC(year, month - 1, day, hour, minute)).getUTCDay()
    return { year, month, day, hour, minute, dayOfWeek }
  } catch {
    // Fallback to UTC if timezone is invalid
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      dayOfWeek: date.getUTCDay(),
    }
  }
}

/** Check if a given Date matches the parsed cron fields in its time zone. */
function matchesCron(date: Date, cron: ParsedCron, timeZone?: string): boolean {
  const parts = getLocalParts(date, timeZone)
  if (!cron.minutes.values.has(parts.minute)) return false
  if (!cron.hours.values.has(parts.hour)) return false
  if (!cron.months.values.has(parts.month)) return false

  const domMatch = cron.daysOfMonth.values.has(parts.day)
  const dowMatch = cron.daysOfWeek.values.has(parts.dayOfWeek)

  if (cron.daysOfMonth.matchesAll && cron.daysOfWeek.matchesAll) return true
  if (!cron.daysOfMonth.matchesAll && cron.daysOfWeek.matchesAll) return domMatch
  if (cron.daysOfMonth.matchesAll && !cron.daysOfWeek.matchesAll) return dowMatch
  return domMatch || dowMatch
}

/** Result of checking quiet hours for a specific instant. */
export interface QuietHoursResult {
  readonly inQuietHours: boolean
  readonly until?: Date | undefined
}

/**
 * Determine whether `now` falls inside any configured quiet hours window.
 * If active, returns `until` as the instant the quiet hours window ends.
 *
 * @param now - current time instant to evaluate.
 * @param windows - list of recurring quiet hours windows from the resident charter.
 * @returns whether quiet hours are active, and if so, when the window closes.
 */
export function checkQuietHours(now: Date, windows: readonly CronWindow[]): QuietHoursResult {
  if (windows.length === 0) return { inQuietHours: false }

  const nowMs = now.getTime()
  let maxUntilMs = 0
  let matched = false

  for (const win of windows) {
    if (win.durationMinutes <= 0) continue
    const cron = parseCronExpression(win.cron)
    const durationMs = win.durationMinutes * 60_000

    // Check candidate starts within the lookback window [now - durationMs, now]
    // Scan candidate start minutes: to be fast, start at now rounded down to nearest minute
    const nowFlooredMinMs = Math.floor(nowMs / 60_000) * 60_000
    const minStartMs = nowFlooredMinMs - durationMs

    // Scan backwards from nowFloored down to minStartMs
    for (let tMs = nowFlooredMinMs; tMs >= minStartMs; tMs -= 60_000) {
      const candidateDate = new Date(tMs)
      if (matchesCron(candidateDate, cron, win.timeZone)) {
        const windowEndMs = tMs + durationMs
        if (nowMs < windowEndMs) {
          matched = true
          if (windowEndMs > maxUntilMs) {
            maxUntilMs = windowEndMs
          }
        }
      }
    }
  }

  if (!matched) return { inQuietHours: false }
  return {
    inQuietHours: true,
    until: new Date(maxUntilMs),
  }
}
