/** Reference expectations and CI budgets of the organization view benchmark, in milliseconds. */

import { ciTimeBudget } from '../support/calibration.ts'

/** A view budget table is malformed. */
export class ViewBudgetError extends Error {
  /** @param message - the offending metric and value. */
  constructor(message: string) {
    super(message)
    this.name = 'ViewBudgetError'
  }
}

/** Every budgeted view metric. */
export const VIEW_METRICS = [
  'inboxFrameP95', 'inboxFrameMax', 'inboxTaskPerStep', 'inboxDecisionCommit',
  'chartFrameP95', 'chartFrameMax', 'chartTaskPerStep',
] as const

/** Name of one budgeted view metric. */
export type ViewMetricName = (typeof VIEW_METRICS)[number]

/**
 * Reference-machine expectations. Frame intervals are quantized by the 60 Hz display (16.7 ms), so their
 * expectations are whole frames.
 */
export const VIEW_EXPECTATIONS_MS: Readonly<Record<ViewMetricName, number>> = {
  inboxFrameP95: 18,
  inboxFrameMax: 100,
  inboxTaskPerStep: 25,
  inboxDecisionCommit: 60,
  chartFrameP95: 18,
  chartFrameMax: 35,
  chartTaskPerStep: 9,
}

/**
 * Derive CI budgets from expectations.
 * @param expectations - reference-machine values.
 * @returns each expectation times the shared CI time scale and variance headroom.
 * @throws ViewBudgetError when an expectation is not a positive finite number.
 */
export function deriveViewBudgets(expectations: Readonly<Record<ViewMetricName, number>>): Readonly<Record<ViewMetricName, number>> {
  for (const name of VIEW_METRICS) {
    const value = expectations[name]
    if (!Number.isFinite(value) || value <= 0) throw new ViewBudgetError(`${name} must be a positive finite number, got ${String(value)}`)
  }
  return Object.fromEntries(VIEW_METRICS.map(name => [name, ciTimeBudget(expectations[name])])) as Record<ViewMetricName, number>
}

/** CI budgets enforced by the cases. */
export const VIEW_BUDGETS_MS: Readonly<Record<ViewMetricName, number>> = deriveViewBudgets(VIEW_EXPECTATIONS_MS)

/**
 * Name the metrics whose value is above its budget.
 * @param medians - measured per-metric medians.
 * @returns metric names over budget, in metric order.
 */
export function overBudget(medians: Readonly<Record<ViewMetricName, number>>): ViewMetricName[] {
  return VIEW_METRICS.filter(name => medians[name] > VIEW_BUDGETS_MS[name])
}
