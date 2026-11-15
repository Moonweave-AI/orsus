/**
 * Calibrated baselines and candidate budgets of the organization view benchmark, in milliseconds.
 * Browser timings are reported on every run and enforced only when {@link VIEW_BUDGETS_ENFORCED} is true.
 */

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
 * Baselines: the median over five whole-benchmark runs (each run is itself a median over three fresh browsers)
 * on one arm64 laptop whose load average was 3 to 13 while the runs executed. Frame intervals are quantized by the
 * 60 Hz display, so their baselines are whole frames. The README records the runs and the recalibration procedure.
 */
export const VIEW_BASELINES_MS: Readonly<Record<ViewMetricName, number>> = {
  inboxFrameP95: 18.6,
  inboxFrameMax: 18.8,
  inboxTaskPerStep: 13.7,
  inboxDecisionCommit: 48.1,
  chartFrameP95: 18.3,
  chartFrameMax: 18.7,
  chartTaskPerStep: 7.8,
}

/**
 * Browser-specific allowance over the baseline. It is independent of the Host CI time scale because frame intervals
 * are paced by the display and Chromium's compositor, not by the Node CPU ratio. It is an estimate until the
 * `node 24 / benchmarks` runner has produced its own baseline.
 */
export const VIEW_RUNNER_SCALE = 3
/** Variance headroom applied after the runner scale. */
export const VIEW_HEADROOM = 1.5

/**
 * Whether the view metrics fail the case when over budget. Off by default because the baselines have no CI-runner
 * measurement; set `ORG_VIEWS_ENFORCE_BUDGETS=1` on a runner whose baselines were recalibrated.
 */
export const VIEW_BUDGETS_ENFORCED = process.env['ORG_VIEWS_ENFORCE_BUDGETS'] === '1'

/**
 * Derive candidate budgets from baselines.
 * @param baselines - measured medians.
 * @returns each baseline times {@link VIEW_RUNNER_SCALE} and {@link VIEW_HEADROOM}, rounded up to whole milliseconds.
 * @throws ViewBudgetError when a baseline is not a positive finite number.
 */
export function deriveViewBudgets(baselines: Readonly<Record<ViewMetricName, number>>): Readonly<Record<ViewMetricName, number>> {
  for (const name of VIEW_METRICS) {
    const value = baselines[name]
    if (!Number.isFinite(value) || value <= 0) throw new ViewBudgetError(`${name} must be a positive finite number, got ${String(value)}`)
  }
  return Object.fromEntries(VIEW_METRICS.map(name => [name, Math.ceil(baselines[name] * VIEW_RUNNER_SCALE * VIEW_HEADROOM)])) as Record<ViewMetricName, number>
}

/** Candidate budgets; they gate the case only when {@link VIEW_BUDGETS_ENFORCED} is true. */
export const VIEW_BUDGETS_MS: Readonly<Record<ViewMetricName, number>> = deriveViewBudgets(VIEW_BASELINES_MS)

/**
 * Name the metrics whose value is above its budget.
 * @param medians - measured per-metric medians.
 * @returns metric names over budget, in metric order.
 */
export function overBudget(medians: Readonly<Record<ViewMetricName, number>>): ViewMetricName[] {
  return VIEW_METRICS.filter(name => medians[name] > VIEW_BUDGETS_MS[name])
}
