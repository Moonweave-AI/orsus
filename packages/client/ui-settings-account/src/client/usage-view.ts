/** Bucket local usage into the account page's charts. */

import type { UsageCall, UsageDay, UsageMessage, UsagePoint, UsageReport as ScannedUsage } from '@moonweaveai/orsus-api-session-controller/types'

export type { UsageCall, UsageDay, UsageMessage, UsagePoint }

/** Recorded activity used by the account usage charts. */
export type UsageReport = Pick<ScannedUsage, 'points' | 'calls' | 'messages'>
  & Partial<Pick<ScannedUsage, 'longestTaskMs' | 'days'>>

/** Totals, the busiest day, and the longest and current runs of active days.
 * @param days - local midnights that have token totals.
 * @param longestTaskMs - longest turn in the scanned sessions.
 * @param now - clock used for the current run.
 * @returns token totals, peak daily use, active-day streaks, and longest turn duration.
 */
export function lifetimeStats(days: readonly UsageDay[], longestTaskMs: number, now: number): {
  total: number
  peak: number
  longest: number
  current: number
  longestTaskMs: number
} {
  const total = days.reduce((sum, day) => sum + day.tokens, 0)
  const peak = days.reduce((max, day) => Math.max(max, day.tokens), 0)
  const active = [...days].filter(day => day.tokens > 0).map(day => day.time).sort((left, right) => left - right)
  let longest = 0
  let run = 0
  let previous = -1
  for (const time of active) {
    run = previous >= 0 && time - previous === 86_400_000 ? run + 1 : 1
    longest = Math.max(longest, run)
    previous = time
  }
  const today = new Date(now)
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  let cursor = active.includes(todayStart) ? todayStart : todayStart - 86_400_000
  let current = 0
  if (active.includes(cursor)) {
    while (active.includes(cursor)) {
      current += 1
      cursor -= 86_400_000
    }
  }
  return { total, peak, longest, current, longestTaskMs }
}

/** One named quantity inside a bucket. */
export interface UsagePart {
  readonly key: string
  readonly value: number
}

const OPAQUE_CHAT_TITLE_RE = new RegExp(
  '^(?:'
  + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  + '|[0-9a-f]{32}'
  + '|(?:resident|session|ses|sess|local-owner|account)-.+'
  + '|chat:.+'
  + '|default-workspace'
  + ')$',
  'iu',
)

function cleanUsageTitle(raw: string | undefined): string {
  if (raw === undefined) return ''
  const trimmed = raw.trim()
  return trimmed === '' || OPAQUE_CHAT_TITLE_RE.test(trimmed) ? '' : trimmed
}

/** One chat in the usage ranking. Subagent children sit under their parent. */
export interface UsageChat {
  readonly id: string
  /** Sanitized human-readable title, or empty string when UI renders a localized fallback. */
  readonly title: string
  readonly tokens: number
  readonly models: UsagePart[]
  readonly cacheHit: number
  readonly cacheMiss: number
  readonly children: UsageChat[]
}

/**
 * Rank parent conversations with their nested subagent usage.
 * @param report - folded usage.
 * @returns top-level chats ordered by token use, with subagent children nested.
 */
export function rankedChats(report: Pick<UsageReport, 'points'>): UsageChat[] {
  const chats = new Map<string, {
    id: string
    title: string
    parentId: string
    tokens: number
    models: Map<string, number>
    cacheHit: number
    cacheMiss: number
  }>()
  for (const point of report.points) {
    const cleanTitle = cleanUsageTitle(point.title)
    const chat = chats.get(point.sessionId) ?? {
      id: point.sessionId, title: cleanTitle, parentId: point.parentId,
      tokens: 0, models: new Map<string, number>(), cacheHit: 0, cacheMiss: 0,
    }
    if (chat.title === '' && cleanTitle !== '') chat.title = cleanTitle
    const tokens = point.output + point.plugin + point.skill + point.reasoning + point.cacheRead + point.cacheMiss
    chat.tokens += tokens
    chat.models.set(point.model, (chat.models.get(point.model) ?? 0) + tokens)
    chat.cacheHit += point.cacheRead
    chat.cacheMiss += point.cacheMiss
    chats.set(point.sessionId, chat)
  }
  const rows = new Map<string, UsageChat>()
  for (const chat of chats.values()) {
    rows.set(chat.id, {
      id: chat.id, title: chat.title, tokens: chat.tokens, cacheHit: chat.cacheHit, cacheMiss: chat.cacheMiss, children: [],
      models: [...chat.models].map(([key, value]) => ({ key, value })).sort((left, right) => right.value - left.value),
    })
  }
  const roots: UsageChat[] = []
  for (const chat of chats.values()) {
    const row = rows.get(chat.id) as UsageChat
    const parent = chat.parentId === '' ? undefined : rows.get(chat.parentId)
    if (parent !== undefined && parent !== row) parent.children.push(row)
    else roots.push(row)
  }
  const order = (list: UsageChat[]) => list.sort((left, right) => right.tokens - left.tokens)
  for (const row of rows.values()) order(row.children)
  return order(roots)
}

/** Group recorded daily totals into the five calendar weeks ending this week.
 * @param days - served daily totals.
 * @param now - end of the chart.
 * @returns weekly starts and their token totals.
 */
export function activityWeeks(days: readonly UsageDay[], now: number): UsageDay[] {
  const current = new Date(now)
  current.setHours(0, 0, 0, 0)
  current.setDate(current.getDate() - (current.getDay() + 6) % 7)
  const weeks = Array.from({ length: 6 }, (_, index) => {
    const start = new Date(current)
    start.setDate(start.getDate() + (index - 4) * 7)
    return start.getTime()
  })
  return weeks.slice(0, -1).map((time, index) => ({
    time,
    tokens: days.reduce((sum, day) => day.time >= time && day.time < (weeks[index + 1] as number) ? sum + day.tokens : sum, 0),
  }))
}

/** Aggregate model-attributed calls and preserve tokens that the report has only as daily totals.
 * @param report - Host usage report.
 * @returns model totals and the unattributed remainder among recorded sessions.
 */
export function activityTotals(report: UsageReport): { models: UsagePart[]; unattributed: number } {
  const models = totals(report.points.map(point => ({ key: point.model || 'unknown', value: pointTokens(point) }))).filter(row => row.value > 0)
  const recorded = (report.days ?? []).reduce((sum, day) => sum + day.tokens, 0)
  const attributed = models.reduce((sum, row) => sum + row.value, 0)
  return { models, unattributed: Math.max(0, recorded - attributed) }
}

/** Fixed drawing box. The side insets keep a centered date inside the box, so every date can share one anchor and one spacing. */
export const PLOT = { width: 640, height: 168, left: 44, right: 64, top: 10, bottom: 28 } as const

/**
 * Choose a readable upper limit for a chart axis.
 * @param peak - largest plotted value.
 * @returns a 1/2/5/10 ceiling at or above the peak.
 */
export function axisTop(peak: number): number {
  if (peak <= 1) return 1
  const power = 10 ** Math.floor(Math.log10(peak))
  const unit = peak / power
  const nice = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10
  return nice * power
}

/**
 * Choose the three horizontal chart grid values.
 * @param peak - largest plotted value.
 * @returns the top, middle, and zero grid values.
 */
export function axisTicks(peak: number): number[] {
  const top = axisTop(peak)
  return [top, top / 2, 0]
}

/**
 * Place a bucket along the horizontal plot axis.
 * @param index - bucket index.
 * @param count - bucket count.
 * @returns the horizontal position inside {@link PLOT}.
 */
export function plotX(index: number, count: number): number {
  const span = PLOT.width - PLOT.left - PLOT.right
  if (count <= 1) return PLOT.left + span / 2
  return PLOT.left + (index / (count - 1)) * span
}

/**
 * Place a quantity along the vertical plot axis.
 * @param value - plotted quantity.
 * @param top - {@link axisTop} of the series.
 * @returns the vertical position inside {@link PLOT}.
 */
export function plotY(value: number, top: number): number {
  const span = PLOT.height - PLOT.top - PLOT.bottom
  return PLOT.top + span - (value / top) * span
}

/** Kinds of tokens the usage board tells apart. */
export type UsagePurpose = 'cached' | 'input' | 'thinking' | 'written'

/** Recorded amounts of one local day. */
export interface UsageDaily {
  /** Local midnight in Unix milliseconds. */
  readonly day: number
  readonly tokens: number
  readonly answers: number
  readonly calls: number
  /** Tokens sent to the model, from the cache or new. */
  readonly input: number
  /** Part of `input` that was read from the cache. */
  readonly cached: number
}

/** Everything the usage board shows for one range of days. */
export interface UsageWindow extends Omit<UsageDaily, 'day'> {
  readonly days: readonly UsageDaily[]
  /** Records inside the range. */
  readonly report: Pick<UsageReport, 'points' | 'calls' | 'messages'>
  /** Tokens per model, largest first. */
  readonly models: readonly UsagePart[]
  /** Tokens per purpose in a fixed order. */
  readonly purposes: readonly { readonly key: UsagePurpose; readonly value: number }[]
  /** Calls per tool or skill, largest first. */
  readonly tools: readonly UsagePart[]
}

/**
 * Add up every token of one model call.
 * @param point - one model call.
 * @returns tokens sent and written.
 */
export function pointTokens(point: UsagePoint): number {
  return point.output + point.plugin + point.skill + point.reasoning + point.cacheRead + point.cacheMiss
}

const totals = (entries: readonly UsagePart[]): UsagePart[] => {
  const sums = new Map<string, number>()
  for (const entry of entries) sums.set(entry.key, (sums.get(entry.key) ?? 0) + entry.value)
  return [...sums].map(([key, value]) => ({ key, value })).filter(entry => entry.value > 0).sort((left, right) => right.value - left.value)
}

/**
 * Collect the records of one range of whole local days.
 * @param report - recorded usage.
 * @param now - present instant; the newest range ends with its day.
 * @param span - days in the range.
 * @param back - ranges to go back; 0 is the newest.
 * @returns amounts per day and for the whole range.
 */
export function usageWindow(report: UsageReport, now: number, span: number, back: number): UsageWindow {
  const today = new Date(now)
  const starts = Array.from({ length: span + 1 }, (_, index) => (
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - (back + 1) * span + 1 + index).getTime()
  ))
  const inside = <Item extends { readonly time: number }>(items: readonly Item[], from: number, to: number): Item[] => (
    items.filter(item => item.time >= from && item.time < to)
  )
  const measure = (part: UsageWindow['report']): Omit<UsageDaily, 'day'> => ({
    tokens: part.points.reduce((sum, point) => sum + pointTokens(point), 0),
    answers: part.messages.filter(message => message.role === 'assistant').length,
    calls: part.calls.length,
    input: part.points.reduce((sum, point) => sum + point.cacheRead + point.cacheMiss, 0),
    cached: part.points.reduce((sum, point) => sum + point.cacheRead, 0),
  })
  const between = (from: number, to: number): UsageWindow['report'] => ({
    points: inside(report.points, from, to), calls: inside(report.calls, from, to), messages: inside(report.messages, from, to),
  })
  const range = between(starts[0] ?? now, starts.at(-1) ?? now)
  const sum = (read: (point: UsagePoint) => number): number => range.points.reduce((total, point) => total + read(point), 0)
  return {
    ...measure(range),
    report: range,
    days: starts.slice(0, -1).map((day, index) => ({ day, ...measure(between(day, starts[index + 1] ?? now)) })),
    models: totals(range.points.map(point => ({ key: point.model || 'unknown', value: pointTokens(point) }))),
    purposes: [
      { key: 'cached', value: sum(point => point.cacheRead) },
      { key: 'input', value: sum(point => point.cacheMiss) },
      { key: 'thinking', value: sum(point => point.reasoning) },
      { key: 'written', value: sum(point => point.output + point.plugin + point.skill) },
    ],
    tools: totals(range.calls.map(call => ({ key: call.name, value: 1 }))),
  }
}

/**
 * Add up tokens per weekday and local hour.
 * @param report - records of one range.
 * @returns seven rows from Monday to Sunday with 24 amounts each.
 */
export function usageHours(report: Pick<UsageReport, 'points'>): number[][] {
  const rows = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
  for (const point of report.points) {
    const at = new Date(point.time)
    const row = rows[(at.getDay() + 6) % 7]
    if (row !== undefined) row[at.getHours()] = (row[at.getHours()] ?? 0) + pointTokens(point)
  }
  return rows
}
