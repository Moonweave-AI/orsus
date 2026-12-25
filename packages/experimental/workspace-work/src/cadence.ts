/**
 * Reads the schedule text members and agents write, in Chinese or English, into engine timing.
 * @module @moonweaveai/orsus-experimental-workspace-work/cadence
 */

/** Time of day used when the text names days but no time. */
const DEFAULT_MINUTE = 9 * 60

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]
const WEEKDAYS = [1, 2, 3, 4, 5]
const ENGLISH_DAY = /^(sun|mon|tue|wed|thu|fri|sat)(?:s|(?:day|sday|nesday|rsday|urday)s?)?$/
const ENGLISH_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const CHINESE_DAYS: Readonly<Record<string, number>> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

function weekly(days: readonly number[], minute: number): Record<string, unknown> {
  return { kind: 'schedule', weekly: { days: [...new Set(days)].toSorted((a, b) => a - b), minute } }
}

function namedDays(text: string): number[] | undefined {
  const chinese = /^每?(?:周|星期) ?([一二三四五六日天](?:(?:[、,和]| )*(?:周|星期)?[一二三四五六日天])*)$/u.exec(text)
  if (chinese !== null) {
    return Array.from(String(chinese[1])).flatMap(char => CHINESE_DAYS[char] ?? [])
  }
  const words = text.replace(/^(?:every |weekly on )/, '').split(/(?:,| and | )+/).filter(word => word !== '')
  const days = words.map(word => ENGLISH_DAYS.indexOf(ENGLISH_DAY.exec(word)?.[1] ?? ''))
  return days.length > 0 && days.every(day => day >= 0) ? days : undefined
}

function dayOfMonth(text: string): number | undefined {
  const match = /^每个?月 ?(\d{1,2}) ?[日号]$/u.exec(text)
    ?? /^(?:monthly|every month) on (?:the )?(?:day )?(\d{1,2})(?:st|nd|rd|th)?$/.exec(text)
    ?? /^(?:monthly on )?(?:the )?(\d{1,2})(?:st|nd|rd|th) (?:day )?of (?:the|every|each) month$/.exec(text)
  const day = match === null ? 0 : Number(match[1])
  return day >= 1 && day <= 31 ? day : undefined
}

/**
 * Parse schedule text: daily, weekdays, named weekdays, a day of the month (each with an optional `HH:MM`), an
 * interval in minutes or hours, or a five-field cron expression.
 * @param text - the schedule as written.
 * @returns the engine's `schedule` trigger, or undefined when the text is none of these forms.
 */
export function parseScheduleCadence(text: string): Record<string, unknown> | undefined {
  const normal = text.trim().toLowerCase().replaceAll('：', ':').replaceAll('，', ',').replace(/\s+/g, ' ')
  const cron = normal.replace(/^cron /, '')
  const fields = cron.split(' ')
  if (fields.length === 5 && fields.every(part => /^[\d*/,-]+$/.test(part))) {
    return { kind: 'schedule', cron }
  }
  const interval = /^every (\d+) ?(m|mins?|minutes?|h|hrs?|hours?)$/.exec(normal)
    ?? /^每隔? ?(\d+) ?个?(分钟|小时)$/u.exec(normal)
  if (interval !== null) {
    const unit = String(interval[2])
    const minutes = Number(interval[1]) * (unit.startsWith('h') || unit === '小时' ? 60 : 1)
    return minutes >= 1 && minutes <= 525_600 ? { kind: 'schedule', everyMinutes: minutes } : undefined
  }
  const time = /(?: at)? ?(\d{1,2}):(\d{2})$/.exec(normal)
  const hour = Number(time?.[1] ?? 0)
  const minuteOfHour = Number(time?.[2] ?? 0)
  if (hour > 23 || minuteOfHour > 59) return undefined
  const minute = time === null ? DEFAULT_MINUTE : hour * 60 + minuteOfHour
  const days = time === null ? normal : normal.slice(0, time.index).trim()
  if (/^(?:daily|every day|每天|每日)$/u.test(days)) return weekly(EVERY_DAY, minute)
  if (/^(?:(?:every )?weekdays?|(?:每个)?工作日)$/u.test(days)) return weekly(WEEKDAYS, minute)
  const monthly = dayOfMonth(days)
  if (monthly !== undefined) {
    return { kind: 'schedule', cron: `${String(minute % 60)} ${String(Math.floor(minute / 60))} ${String(monthly)} * *` }
  }
  const named = namedDays(days)
  return named === undefined ? undefined : weekly(named, minute)
}
