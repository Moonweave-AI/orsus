/** Shared millisecond latency rounding and nearest-rank percentile helpers for benchmarks. */

/** Percentile summary over one series of millisecond latencies. */
export interface LatencySummary {
  readonly count: number
  readonly p50: number
  readonly p95: number
  readonly max: number
}

/**
 * Round a numeric measurement to three decimal places for readable sub-millisecond reporting.
 * @param value - raw floating-point number.
 * @returns value rounded to 0.001 precision.
 */
export function thousandths(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * Nearest-rank percentile on a non-empty ascending numeric array.
 * @param sorted - non-empty array sorted in ascending order.
 * @param fraction - percentile rank in `(0, 1]`.
 * @returns element at the nearest rank.
 */
export function nearestRank(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) throw new RangeError('nearestRank requires a non-empty series')
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))
  return sorted[index] as number
}

/**
 * Compute median (50th nearest-rank percentile) of a non-empty numeric series.
 * @param values - non-empty numeric series.
 * @returns median value.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError('median requires a non-empty series')
  const sorted = [...values].sort((a, b) => a - b)
  return nearestRank(sorted, 0.5)
}

/**
 * Summarize a non-empty series of latency measurements into `count`, `p50`, `p95`, and `max`.
 * @param values - non-empty millisecond latency series.
 * @returns rounded {@link LatencySummary}.
 */
export function summarizeLatencies(values: readonly number[]): LatencySummary {
  if (values.length === 0) throw new RangeError('summarizeLatencies requires a non-empty series')
  const sorted = [...values].sort((a, b) => a - b)
  return {
    count: sorted.length,
    p50: thousandths(nearestRank(sorted, 0.5)),
    p95: thousandths(nearestRank(sorted, 0.95)),
    max: thousandths(sorted[sorted.length - 1] as number),
  }
}
