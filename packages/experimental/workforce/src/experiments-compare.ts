/**
 * Combine scorecard windows for each trial version and decide which version to keep.
 * @module @moonweaveai/dsh-experimental-workforce/experiments-compare
 */

import { SCORECARD_METRICS } from './scorecard-types.ts'
import type { MetricResult, ScorecardMetric } from './scorecard-types.ts'
import type { ExperimentMetricScore, ExperimentOutcome } from './experiments-types.ts'

/** One version's combined value and observation count for one metric. Absent when that version had no usable reading. */
export interface SideScore {
  readonly metric: ScorecardMetric
  /** Combined metric value. Absent when the version had no usable reading. */
  readonly value?: number | undefined
  /** Observations combined into `value`. Zero is a real count. Absent when `value` is absent. */
  readonly sample?: number | undefined
}

const HIGHER_WINS: Readonly<Record<ScorecardMetric, boolean>> = {
  firstPassAcceptance: true,
  costPerAcceptedTask: false,
  deadlineAdherence: true,
  usefulProactive: true,
  peerFeedback: true,
  safetyEvents: false,
  utilization: true,
}

/**
 * Reject a reading a scorecard source is not allowed to return.
 * @param results - one window's metrics.
 * @throws Error when a measured reading has a non-finite value or a fractional sample.
 */
export function assertWindow(results: readonly MetricResult[]): void {
  for (const result of results) {
    if (result.status !== 'met' && result.status !== 'missed') continue
    if (result.value === undefined || !Number.isFinite(result.value) || result.value < 0) {
      throw new Error(`metric '${result.metric}' needs a non-negative finite value`)
    }
    if (!Number.isInteger(result.sample) || result.sample < 0) {
      throw new Error(`metric '${result.metric}' needs a non-negative whole sample`)
    }
  }
}

/**
 * Combine every window of one version into one value per metric.
 * Rates, cost, and utilization are averages weighted by `sample`. Safety events are a sum.
 * A utilization reading whose sample is 0 counts as 0. A rate with no positive sample is unmeasured.
 * The returned `sample` is the observation count combined into `value`.
 * @param windows - each window's metric results. A window may omit a metric.
 * @returns one score per metric, in scorecard order.
 */
export function scoreWindows(windows: readonly (readonly MetricResult[])[]): SideScore[] {
  return SCORECARD_METRICS.map((metric) => {
    const combined = combine(metric, windows.flatMap((window) => {
      const found = window.find(item => item.metric === metric)
      return found === undefined ? [] : [found]
    }))
    return {
      metric,
      ...(combined.value === undefined ? {} : { value: combined.value }),
      ...(combined.sample === undefined ? {} : { sample: combined.sample }),
    }
  })
}

/**
 * Keep the version that wins more metrics whose samples both reach `minSample`.
 * A metric measured on both versions still records its values and samples when it does not reach `minSample`.
 * Equal wins, an empty comparison, and a comparison with no sufficient metric keep the starting charter.
 * @param left - version A's combined scores.
 * @param right - version B's combined scores.
 * @param minSample - fewest observations each version needs before a metric can decide the winner.
 * @returns the frozen outcome, without a decision id.
 */
export function compareSides(
  left: readonly SideScore[],
  right: readonly SideScore[],
  minSample: number,
): ExperimentOutcome {
  const metrics: ExperimentMetricScore[] = []
  let aWins = 0
  let bWins = 0
  let compared = 0
  let measured = 0
  for (const metric of SCORECARD_METRICS) {
    const aScore = left.find(item => item.metric === metric)
    const bScore = right.find(item => item.metric === metric)
    const a = aScore?.value
    const b = bScore?.value
    const aSample = aScore?.sample
    const bSample = bScore?.sample
    metrics.push({
      metric,
      ...(a === undefined ? {} : { a }),
      ...(b === undefined ? {} : { b }),
      ...(aSample === undefined ? {} : { aSample }),
      ...(bSample === undefined ? {} : { bSample }),
    })
    if (a === undefined || b === undefined) continue
    measured += 1
    if (aSample === undefined || bSample === undefined || aSample < minSample || bSample < minSample) continue
    compared += 1
    if (a === b) continue
    if (HIGHER_WINS[metric] ? a > b : a < b) aWins += 1
    else bWins += 1
  }
  if (compared === 0) {
    const reason = measured === 0
      ? 'no metric was measured for both versions'
      : `no metric reached ${String(minSample)} observations on both versions`
    return { comparison: 'inconclusive', kept: 'baseline', reason, metrics }
  }
  if (aWins > bWins) return { comparison: 'winner', kept: 'a', reason: `version A won ${String(aWins)} metrics to ${String(bWins)}`, metrics }
  if (bWins > aWins) return { comparison: 'winner', kept: 'b', reason: `version B won ${String(bWins)} metrics to ${String(aWins)}`, metrics }
  return { comparison: 'tie', kept: 'baseline', reason: `the versions each won ${String(aWins)} metrics`, metrics }
}

function combine(metric: ScorecardMetric, parts: readonly MetricResult[]): { value?: number; sample?: number } {
  const valued = parts.filter(hasValue)
  if (valued.length === 0) return {}
  if (metric === 'safetyEvents') {
    return {
      value: valued.reduce((sum, part) => sum + part.value, 0),
      sample: valued.reduce((sum, part) => sum + part.sample, 0),
    }
  }
  const weighted = valued.filter(part => part.sample > 0)
  if (weighted.length === 0) return metric === 'utilization' ? { value: 0, sample: 0 } : {}
  const sample = weighted.reduce((sum, part) => sum + part.sample, 0)
  return { value: weighted.reduce((sum, part) => sum + part.value * part.sample, 0) / sample, sample }
}

function hasValue(part: MetricResult): part is MetricResult & { readonly value: number } {
  return (part.status === 'met' || part.status === 'missed') && part.value !== undefined
}
