/** Order statistics shared by the organization benchmark workers and their orchestrating cases. */

/** Percentiles and extremes of one latency series. */
export interface LatencySummary {
  readonly count: number
  readonly p50: number
  readonly p95: number
  readonly max: number
}

/**
 * Nearest-rank percentile of an ascending series.
 * @param sorted - non-empty ascending values.
 * @param fraction - rank fraction in (0, 1].
 * @returns the value at rank ceil(fraction * length).
 */
export function nearestRank(sorted: readonly number[], fraction: number): number {
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] as number
}

/**
 * Summarize a latency series.
 * @param values - non-empty durations in any order.
 * @returns count, nearest-rank 50th and 95th percentiles, and maximum.
 * @throws RangeError when the series is empty.
 */
export function summarizeLatencies(values: readonly number[]): LatencySummary {
  if (values.length === 0) throw new RangeError('cannot summarize an empty latency series')
  const sorted = [...values].sort((left, right) => left - right)
  return { count: sorted.length, p50: nearestRank(sorted, 0.5), p95: nearestRank(sorted, 0.95), max: sorted.at(-1) as number }
}

/**
 * Median of independent samples; the upper middle value for an even count.
 * @param values - non-empty samples.
 * @returns the middle sample.
 * @throws RangeError when no samples are given.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new RangeError('cannot take the median of no samples')
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)] as number
}

/**
 * Round to one decimal for reports.
 * @param value - measurement.
 * @returns the value rounded to tenths.
 */
export function tenths(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * Deterministic pseudo-random generator (mulberry32).
 * @param seed - 32-bit unsigned seed.
 * @returns a function returning uniform values in [0, 1).
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
