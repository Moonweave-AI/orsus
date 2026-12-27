/** Pure TrendChart series builder for goals: recorded history curve, linear plan, 3-point pace forecast and ticks. */
import { trendValueAt, type TrendPoint, type TrendTick } from '@moonweaveai/orsus-client-ui-primitives'
import type { GoalFields, GoalKeyResultEntity } from './entity.ts'
import { goalDate, type GoalsTranslate } from './model.ts'

/** Complete chart projection for one goal on the Overview or Goal detail page. */
export interface GoalTrendSeries {
  /** Curve points from goal start to latest reading, oldest first. */
  readonly points: readonly TrendPoint[]
  /** Linear plan running from `(0, 0)` at `startsAt` to `(1, 1)` at `endsAt`. */
  readonly plan: readonly [TrendPoint, TrendPoint]
  /** Linear pace forecast endpoint; omitted whenever there are fewer than 3 recorded points. */
  readonly forecast?: TrendPoint | undefined
  /** Forecast completion percentage (0..100) when `forecast` is present. */
  readonly forecastPct?: number | undefined
  /** Epoch milliseconds corresponding to `forecast.x` when `forecast` is present. */
  readonly forecastAt?: number | undefined
  /** Number of actual recorded key-result history points backing this goal. */
  readonly recordedCount: number
  /** Date ticks along the horizontal axis. */
  readonly ticks: readonly TrendTick[]
  /** Percentage points gained in the last seven days; omitted for a goal that is younger or has no recorded history. */
  readonly weekPoints?: number | undefined
}

/** Options controlling chart detail between compact cards and full charts. */
export interface GoalTrendOptions {
  readonly readCheckIns?: boolean | undefined
  readonly detailedTicks?: boolean | undefined
}

const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS
const MIN_FORECAST_POINTS = 3
/** Values recorded closer together than this share of the period count as one step of the curve. */
const SAME_STEP = 0.012
function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

function krShareAt(kr: GoalKeyResultEntity, value: number): number {
  if (kr.target === kr.start) return value >= kr.target ? 1 : 0
  return clamp01((value - kr.start) / (kr.target - kr.start))
}

function weightedShareAt(krs: readonly GoalKeyResultEntity[], at: number): number {
  if (krs.length === 0) return 0
  let weighted = 0
  let totalWeight = 0
  for (const kr of krs) {
    const weight = kr.weight !== undefined && kr.weight > 0 ? kr.weight : 1
    const points = kr.history ?? []
    let val = kr.start
    for (const point of points) {
      if (point.at <= at) val = point.value
      else break
    }
    weighted += weight * krShareAt(kr, val)
    totalWeight += weight
  }
  return totalWeight > 0 ? clamp01(weighted / totalWeight) : 0
}

function trimCallout(text: string): string {
  const clean = text.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').replace(/\s+/gu, ' ').trim()
  if (clean.length <= 26) return clean
  const clause = clean.split(/[.;:—–-]/u)[0]?.trim() ?? clean
  if (clause.length > 0 && clause.length <= 26) return clause
  return `${clean.slice(0, 24).trimEnd()}…`
}

function linearSlope(points: readonly { readonly x: number; readonly y: number }[]): number | undefined {
  if (points.length < MIN_FORECAST_POINTS) return undefined
  let sumX = 0
  let sumY = 0
  for (const p of points) {
    sumX += p.x
    sumY += p.y
  }
  const meanX = sumX / points.length
  const meanY = sumY / points.length
  let num = 0
  let den = 0
  for (const p of points) {
    const dx = p.x - meanX
    num += dx * (p.y - meanY)
    den += dx * dx
  }
  if (den <= 1e-9) return undefined
  return num / den
}

/**
 * Build the `TrendChart` curve, plan line, pace forecast, event readings, and date ticks for a goal.
 * The plan line runs from start to end (`(0, 0)` to `(1, 1)`).
 * The forecast continues at the linear pace of the recorded history points and is omitted when fewer than 3 separate steps were recorded.
 * @param goal - goal record with key results and check-ins.
 * @param now - current epoch milliseconds.
 * @param t - translator for hover tooltips and axis labels.
 * @param options - check-in readings and tick density options.
 * @returns complete chart data ready for `<TrendChart>`.
 */
export function buildGoalTrend(
  goal: Pick<GoalFields, 'startsAt' | 'endsAt' | 'progress' | 'state' | 'krs' | 'checkins'>,
  now: number,
  t: GoalsTranslate,
  options: GoalTrendOptions = {},
): GoalTrendSeries {
  const span = Math.max(DAY_MS, goal.endsAt - goal.startsAt)
  const xOf = (ms: number): number => clamp01((ms - goal.startsAt) / span)
  const plan: readonly [TrendPoint, TrendPoint] = [{ x: 0, y: 0 }, { x: 1, y: 1 }]

  const noteByTime = new Map<number, string>()
  const rawTimestamps: number[] = []
  let totalHistoryEntries = 0
  for (const kr of goal.krs) {
    for (const point of kr.history ?? []) {
      totalHistoryEntries += 1
      rawTimestamps.push(point.at)
      if (point.note !== undefined && point.note.trim() !== '') {
        noteByTime.set(point.at, point.note.trim())
      }
    }
  }

  const distinctTimes = [...new Set(rawTimestamps)].sort((a, b) => a - b)
  const recordedSamples: { at: number; x: number; y: number; note: string | undefined }[] = []
  for (const at of distinctTimes) {
    const sample = { at, x: xOf(at), y: weightedShareAt(goal.krs, at), note: noteByTime.get(at) }
    const before = recordedSamples.at(-1)
    if (before !== undefined && sample.x - before.x < SAME_STEP) {
      recordedSamples[recordedSamples.length - 1] = { ...sample, note: sample.note ?? before.note }
    } else recordedSamples.push(sample)
  }

  const pointText = (at: number, share: number, note?: string): string => {
    const date = goalDate(t, at)
    const pct = Math.round(share * 100)
    return note === undefined
      ? t('chart.point', { date, pct })
      : t('chart.pointNote', { date, pct, note: trimCallout(note) })
  }

  const points: TrendPoint[] = []
  const firstSample = recordedSamples[0]
  if (now >= goal.startsAt && (firstSample === undefined || firstSample.x > 0.01)) {
    points.push({ x: 0, y: 0, text: pointText(goal.startsAt, 0) })
  }
  for (const sample of recordedSamples) {
    points.push({ x: sample.x, y: sample.y, text: pointText(sample.at, sample.y, sample.note) })
  }

  const todayX = xOf(Math.min(now, goal.endsAt))
  const lastPoint = points.at(-1)
  if (now >= goal.startsAt && (
    recordedSamples.length === 0
    || (lastPoint !== undefined && (todayX > lastPoint.x + 0.01 || Math.abs(goal.progress - lastPoint.y) > 0.005))
  )) {
    const anchorAt = Math.min(now, goal.endsAt)
    if (lastPoint !== undefined && lastPoint.x > 0 && todayX - lastPoint.x < SAME_STEP) points.pop()
    points.push({ x: todayX, y: clamp01(goal.progress), text: pointText(anchorAt, clamp01(goal.progress)) })
  }

  // Forecast requires at least 3 separate recorded steps and an unfinished goal before its deadline.
  let forecast: TrendPoint | undefined
  let forecastPct: number | undefined
  let forecastAt: number | undefined
  const curveEnd = points.at(-1)

  if (
    recordedSamples.length >= MIN_FORECAST_POINTS
    && goal.state !== 'achieved'
    && goal.state !== 'dropped'
    && curveEnd !== undefined
    && curveEnd.x < 0.995
  ) {
    const slope = linearSlope(recordedSamples)
    if (slope !== undefined) {
      if (slope <= 0) {
        forecast = { x: 1, y: curveEnd.y }
        forecastPct = Math.round(curveEnd.y * 100)
        forecastAt = goal.endsAt
      } else {
        const projectedEnd = curveEnd.y + slope * (1 - curveEnd.x)
        if (projectedEnd >= 1 && curveEnd.y < 1) {
          const hitX = Math.min(1, Math.max(curveEnd.x, curveEnd.x + (1 - curveEnd.y) / slope))
          forecast = { x: hitX, y: 1 }
          forecastPct = 100
          forecastAt = Math.round(goal.startsAt + hitX * span)
        } else {
          const clampedEnd = clamp01(projectedEnd)
          forecast = { x: 1, y: clampedEnd }
          forecastPct = Math.round(clampedEnd * 100)
          forecastAt = goal.endsAt
        }
      }
    }
  }

  // Only recorded values determine the forecast. A check-in can be read at its place on that curve.
  if (options.readCheckIns === true && points.length > 0) {
    const byPosition = new Map(points.map(point => [point.x, point]))
    for (const ci of goal.checkins) {
      if (ci.draft === true || (ci.health !== 'risk' && ci.health !== 'off')) continue
      if (ci.at < goal.startsAt || ci.at > Math.min(now, goal.endsAt)) continue
      const x = xOf(ci.at)
      if (byPosition.has(x)) continue
      const y = trendValueAt(points, x)
      byPosition.set(x, { x, y, text: pointText(ci.at, y, ci.text) })
    }
    points.splice(0, points.length, ...[...byPosition.values()].sort((a, b) => a.x - b.x))
  }

  const ticks: TrendTick[] = [{ at: 0, label: goalDate(t, goal.startsAt) }]
  const showToday = now > goal.startsAt && now < goal.endsAt && todayX >= 0.12 && todayX <= 0.88
  if (options.detailedTicks === true) {
    for (const mid of [0.25, 0.75]) {
      if (!showToday || Math.abs(mid - todayX) >= 0.16) {
        ticks.push({ at: mid, label: goalDate(t, Math.round(goal.startsAt + mid * span)) })
      }
    }
  }
  if (showToday) {
    ticks.push({ at: todayX, label: t('chart.today'), current: true })
  }
  ticks.push({ at: 1, label: goalDate(t, goal.endsAt) })
  ticks.sort((a, b) => a.at - b.at)

  const weekAgo = now - WEEK_MS
  const weekPoints = totalHistoryEntries === 0 || goal.startsAt > weekAgo || goal.state === 'achieved' || goal.state === 'dropped'
    ? undefined
    : Math.round(goal.progress * 100) - Math.round(weightedShareAt(goal.krs, weekAgo) * 100)

  return {
    points,
    plan,
    weekPoints,
    ...(forecast === undefined ? {} : { forecast, forecastPct, forecastAt }),
    recordedCount: totalHistoryEntries,
    ticks,
  }
}
