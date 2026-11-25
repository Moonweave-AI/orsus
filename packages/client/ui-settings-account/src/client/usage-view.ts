/** Bucket local usage into the account page's charts. */

/** One model call's tokens. */
export interface UsagePoint {
  readonly time: number
  readonly sessionId: string
  /** Parent session when this session is a subagent child; empty for a top-level session. */
  readonly parentId: string
  readonly title: string
  readonly model: string
  readonly output: number
  readonly plugin: number
  readonly skill: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheMiss: number
}

/** One tool or skill invocation. */
export interface UsageCall {
  readonly time: number
  readonly name: string
  readonly kind: 'plugin' | 'skill'
}

/** One user or assistant message. */
export interface UsageMessage {
  readonly time: number
  readonly model: string
  readonly cache: 'hit' | 'miss'
  readonly role: 'user' | 'assistant'
}

/** Usage the account page charts. */
export interface UsageDay {
  readonly time: number
  readonly tokens: number
}

/** Recorded activity used by the account usage charts. */
export interface UsageReport {
  readonly points: readonly UsagePoint[]
  readonly calls: readonly UsageCall[]
  readonly messages: readonly UsageMessage[]
  readonly longestTaskMs?: number
  readonly days?: readonly UsageDay[]
}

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

/** Dimension used to group token quantities. */
export type UsageMode = 'model' | 'cache' | 'purpose'
/** Time resolution of each chart bucket. */
export type UsageGrain = 'day' | 'hour' | 'minute'

/** One named quantity inside a bucket. */
export interface UsagePart {
  readonly key: string
  readonly value: number
}

const DAY = 24 * 60 * 60 * 1000

/**
 * Resolve a chart bucket duration.
 * @param grain - bucket width.
 * @returns the width in milliseconds.
 */
export function slotWidth(grain: UsageGrain): number {
  if (grain === 'day') return DAY
  if (grain === 'hour') return 60 * 60 * 1000
  return 60_000
}

/**
 * Round an instant to its local calendar bucket.
 * @param time - Unix milliseconds.
 * @param grain - bucket width.
 * @returns the local bucket start.
 */
export function bucketStart(time: number, grain: UsageGrain): number {
  const date = new Date(time)
  const minute = grain === 'minute' ? date.getMinutes() : 0
  const hour = grain === 'day' ? 0 : date.getHours()
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute).getTime()
}

/**
 * List bucket start times within the displayed window.
 * @param end - last instant included.
 * @param spanDays - day and hour windows. Minute view is the latest day.
 * @param grain - bucket width.
 * @returns bucket starts, oldest first.
 */
export function slots(end: number, spanDays: number, grain: UsageGrain): number[] {
  const width = grain === 'day' ? DAY : grain === 'hour' ? 60 * 60 * 1000 : 60_000
  const start = grain === 'minute' ? end - DAY : bucketStart(end, 'day') - (spanDays - 1) * DAY
  const first = bucketStart(start, grain)
  const last = bucketStart(end, grain)
  const out: number[] = []
  for (let time = first; time <= last; time += width) out.push(time)
  return out
}

/**
 * Compute each positive quantity as a percentage of the bucket total.
 * @param parts - quantities sharing one bucket.
 * @returns shares rounded to one decimal place, or an empty list for a nonpositive total.
 */
export function percents(parts: readonly UsagePart[]): { key: string; percent: number }[] {
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  if (total <= 0) return []
  return parts.filter(part => part.value > 0).map(part => ({ key: part.key, percent: Math.round(part.value / total * 1000) / 10 }))
}

/**
 * Group one model call by the selected chart dimension.
 * @param point - one model call.
 * @param mode - how the bar is colored.
 * @returns that call's parts.
 */
export function pointParts(point: UsagePoint, mode: UsageMode): UsagePart[] {
  if (mode === 'cache') return [{ key: 'hit', value: point.cacheRead }, { key: 'miss', value: point.cacheMiss }]
  if (mode === 'purpose') return [
    { key: 'output', value: point.output },
    { key: 'plugin', value: point.plugin },
    { key: 'skill', value: point.skill },
    { key: 'thinking', value: point.reasoning },
  ]
  const total = point.output + point.plugin + point.skill + point.reasoning + point.cacheRead + point.cacheMiss
  return [{ key: point.model || 'unknown', value: total }]
}

/**
 * Sum token groups inside a half-open time interval.
 * @param report - folded usage.
 * @param start - inclusive bucket start.
 * @param end - exclusive next start.
 * @param mode - coloring.
 * @returns summed parts.
 */
export function stacked(report: UsageReport, start: number, end: number, mode: UsageMode): UsagePart[] {
  const totals = new Map<string, number>()
  for (const point of report.points) {
    if (point.time < start || point.time >= end) continue
    for (const part of pointParts(point, mode)) totals.set(part.key, (totals.get(part.key) ?? 0) + part.value)
  }
  return [...totals].map(([key, value]) => ({ key, value })).sort((left, right) => right.value - left.value)
}

/**
 * Sum matching groups across the displayed buckets.
 * @param columns - one part list per visible bucket.
 * @returns the same keys summed across buckets.
 */
export function combined(columns: readonly (readonly UsagePart[])[]): UsagePart[] {
  const totals = new Map<string, number>()
  for (const column of columns) for (const part of column) totals.set(part.key, (totals.get(part.key) ?? 0) + part.value)
  return [...totals].map(([key, value]) => ({ key, value })).sort((left, right) => right.value - left.value)
}

/** One chat in the usage ranking. Subagent children sit under their parent. */
export interface UsageChat {
  readonly id: string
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
export function rankedChats(report: UsageReport): UsageChat[] {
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
    const chat = chats.get(point.sessionId) ?? {
      id: point.sessionId, title: point.title, parentId: point.parentId,
      tokens: 0, models: new Map<string, number>(), cacheHit: 0, cacheMiss: 0,
    }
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
  const models = combined(report.points.map(point => pointParts(point, 'model'))).filter(row => row.value > 0)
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

/**
 * Choose localized labels without crowding the time axis.
 * @param times - bucket starts.
 * @param grain - how the label is written.
 * @returns a few labels, including both ends.
 */
export function axisLabels(times: readonly number[], grain: UsageGrain): { index: number; text: string }[] {
  if (times.length === 0) return []
  const picks = grain === 'day' && times.length <= 8
    ? times.map((_, index) => index)
    : [0, Math.floor((times.length - 1) / 2), times.length - 1]
  const seen = new Set<number>()
  return picks.filter((index) => {
    if (seen.has(index)) return false
    seen.add(index)
    return true
  }).map(index => ({ index, text: axisText(times[index] as number, grain) }))
}

function axisText(time: number, grain: UsageGrain): string {
  const date = new Date(time)
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (grain === 'day') return day
  return `${day} ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
}

/**
 * Group invocation counts by name and time bucket.
 * @param calls - tool and skill invocations.
 * @param slots - bucket starts.
 * @param width - bucket width.
 * @returns one series per name.
 */
export function callSeries(calls: readonly UsageCall[], slots: readonly number[], width: number): { name: string; kind: UsageCall['kind']; values: number[] }[] {
  const series = new Map<string, { name: string; kind: UsageCall['kind']; values: number[] }>()
  for (const call of calls) {
    const index = slots.findIndex((start, position) => call.time >= start
      && call.time < start + (position === slots.length - 1 ? Number.POSITIVE_INFINITY : width))
    if (index < 0) continue
    const row = series.get(call.name) ?? { name: call.name, kind: call.kind, values: slots.map(() => 0) }
    row.values[index] = (row.values[index] as number) + 1
    series.set(call.name, row)
  }
  return [...series.values()].sort((left, right) => sum(right.values) - sum(left.values))
}

/**
 * Group message counts by model or cache status and time bucket.
 * @param messages - user and assistant messages.
 * @param slots - bucket starts.
 * @param width - bucket width.
 * @param mode - model or cache coloring.
 * @returns one series per key.
 */
export function messageSeries(messages: readonly UsageMessage[], slots: readonly number[], width: number, mode: 'model' | 'cache'): { name: string; values: number[] }[] {
  const series = new Map<string, number[]>()
  for (const message of messages) {
    if (mode === 'model' && message.role !== 'assistant') continue
    const key = mode === 'cache' ? message.cache : (message.model || 'user')
    const index = slots.findIndex((start, position) => message.time >= start
      && message.time < start + (position === slots.length - 1 ? Number.POSITIVE_INFINITY : width))
    if (index < 0) continue
    const values = series.get(key) ?? slots.map(() => 0)
    values[index] = (values[index] as number) + 1
    series.set(key, values)
  }
  return [...series].map(([name, values]) => ({ name, values })).sort((left, right) => sum(right.values) - sum(left.values))
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}
