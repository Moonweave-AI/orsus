/** Key-result movement feed and quick check-in candidates for the Goals Overview bottom sections. */
import type { GoalFields, GoalKeyResultEntity } from './entity.ts'
import {
  fmtNumber, goalDate, goalStageOf, isLive, normalizeKeyResultDisplay,
  type GoalsTranslate,
} from './model.ts'

/** One recorded key result value movement across live goals. */
export interface GoalMovement {
  readonly key: string
  readonly goalId: string
  readonly goalTitle: string
  readonly krId: string
  readonly krName: string
  readonly unit: string
  readonly at: number
  readonly from: number
  readonly to: number
  readonly delta: number
  readonly deltaText: string
  readonly improved: boolean
  readonly withinWeek: boolean
  readonly by?: string | undefined
  /** A tool wrote the entry under a human principal without a bound resident. */
  readonly agentAuthored?: true | undefined
  /** Human member on whose behalf an agent recorded the change. */
  readonly forMember?: string | undefined
  readonly note?: string | undefined
}

/** One manual key result eligible for quick in-place check-in on the overview. */
export interface DueKeyResultItem {
  readonly goalId: string
  readonly goalTitle: string
  readonly kr: GoalKeyResultEntity
  readonly overdue: boolean
}

const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS

/**
 * Format a key result's metric for compact overview cards and quick check-in (`9 of 12`, or `11 min, goal 8 min`).
 * @param t - translator.
 * @param kr - key result fields.
 * @param currentOverride - optional draft display value for the quick check-in stepper.
 * @returns localized compact metric string.
 */
export function formatCardKrMetric(
  t: GoalsTranslate,
  kr: Pick<GoalKeyResultEntity, 'start' | 'current' | 'target' | 'unit'>,
  currentOverride?: number,
): string {
  const display = normalizeKeyResultDisplay(kr)
  const current = currentOverride ?? display.current
  if (display.isPercentScale || display.unit === '%') {
    return t('card.goalMetric', { current: `${fmtNumber(current)}%`, target: `${fmtNumber(display.target)}%` })
  }
  if (display.unit === '' && display.start === 0 && display.target > 0) {
    return t('card.ofMetric', { current: fmtNumber(current), target: fmtNumber(display.target) })
  }
  const suffix = display.unit === '' ? '' : ` ${display.unit.trim()}`
  return t('card.goalMetric', { current: `${fmtNumber(current)}${suffix}`, target: `${fmtNumber(display.target)}${suffix}` })
}

/**
 * Natural increment step for a manual key result stepper (`1` for integer scales, `0.5` otherwise).
 * @param kr - key result fields.
 * @returns positive step increment.
 */
export function krStepOf(kr: Pick<GoalKeyResultEntity, 'start' | 'current' | 'target' | 'unit'>): number {
  const d = normalizeKeyResultDisplay(kr)
  return Number.isInteger(d.start) && Number.isInteger(d.target) && Number.isInteger(d.current) ? 1 : 0.5
}

/**
 * Format a movement date as Today, Yesterday, or short calendar date.
 * @param t - translator.
 * @param at - movement timestamp.
 * @param now - current timestamp.
 * @returns localized day label.
 */
export function movementDayText(t: GoalsTranslate, at: number, now: number): string {
  // UTC midnight of the local calendar date, which is what goalDate formats.
  const localDate = (ms: number, back = 0): number => {
    const date = new Date(ms)
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() - back)
  }
  const day = localDate(at)
  if (day === localDate(now)) return t('moved.today')
  if (day === localDate(now, 1)) return t('moved.yesterday')
  return goalDate(t, day)
}

/**
 * Extract chronological key-result value movements across live goals, newest first.
 * @param goals - live goals with id.
 * @param now - current epoch milliseconds.
 * @returns value movement items with signed delta and 7-day flag.
 */
export function movementsOf(
  goals: readonly (Pick<GoalFields, 'title' | 'krs' | 'archived' | 'trashedAt'> & { readonly id: string })[],
  now: number,
): readonly GoalMovement[] {
  const out: GoalMovement[] = []
  for (const goal of goals) {
    if (!isLive(goal)) continue
    for (const kr of goal.krs) {
      const display = normalizeKeyResultDisplay(kr)
      const scale = display.isPercentScale && kr.target === 1 ? 100 : 1
      const points = kr.history ?? []
      if (points.length > 0) {
        let prev = display.start
        for (const [idx, point] of points.entries()) {
          const val = Math.round(point.value * scale * 10) / 10
          const delta = Math.round((val - prev) * 10) / 10
          prev = val
          if (delta === 0 && point.note === undefined) continue
          const sign = delta > 0 ? '+' : ''
          const suffix = display.unit === '%' ? '%' : ''
          const improved = display.target >= display.start ? delta >= 0 : delta <= 0
          out.push({
            key: `${goal.id}:${kr.id}:${point.at}:${idx}`,
            goalId: goal.id,
            goalTitle: goal.title,
            krId: kr.id,
            krName: kr.name,
            unit: display.unit,
            at: point.at,
            from: Math.round((val - delta) * 10) / 10,
            to: val,
            delta,
            deltaText: `${sign}${fmtNumber(delta)}${suffix}`,
            improved,
            withinWeek: now - point.at <= WEEK_MS,
            by: point.by, agentAuthored: point.agentAuthored, forMember: point.forMember,
            note: point.note,
          })
        }
      } else if (display.current !== display.start) {
        const delta = Math.round((display.current - display.start) * 10) / 10
        const sign = delta > 0 ? '+' : ''
        const suffix = display.unit === '%' ? '%' : ''
        const improved = display.target >= display.start ? delta >= 0 : delta <= 0
        out.push({
          key: `${goal.id}:${kr.id}:init:${kr.updatedAt}`,
          goalId: goal.id,
          goalTitle: goal.title,
          krId: kr.id,
          krName: kr.name,
          unit: display.unit,
          at: kr.updatedAt,
          from: display.start,
          to: display.current,
          delta,
          deltaText: `${sign}${fmtNumber(delta)}${suffix}`,
          improved,
          withinWeek: now - kr.updatedAt <= WEEK_MS,
          by: kr.auto === true ? undefined : kr.updatedBy,
        })
      }
    }
  }
  return out.sort((a, b) => b.at - a.at)
}

/**
 * Find manual key results on active goals eligible for quick in-place check-in, ordered overdue first.
 * @param goals - live goals with id.
 * @param now - current epoch milliseconds.
 * @returns ordered due key result items.
 */
export function dueKeyResultsOf(
  goals: readonly (Pick<GoalFields, 'title' | 'state' | 'startsAt' | 'krs' | 'archived' | 'trashedAt'> & { readonly id: string })[],
  now: number,
): readonly DueKeyResultItem[] {
  const items: (DueKeyResultItem & { readonly updatedAt: number })[] = []
  for (const goal of goals) {
    if (!isLive(goal) || goalStageOf(goal, now) !== 'now') continue
    for (const kr of goal.krs) {
      if (kr.auto === true || kr.progress >= 1) continue
      const overdue = now - kr.updatedAt >= WEEK_MS || ((kr.history?.length ?? 0) === 0 && kr.current === kr.start)
      items.push({ goalId: goal.id, goalTitle: goal.title, kr, overdue, updatedAt: kr.updatedAt })
    }
  }
  return items.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.updatedAt - b.updatedAt)
}
