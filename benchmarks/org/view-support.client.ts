/** Statistics and a seeded generator for the Client-face view benchmark; the Host-face copies live in `stats.ts`. */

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
 * Median of independent samples; the mean of the two middle values for an even count.
 * @param values - one value per sample.
 * @returns the middle value.
 */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] ?? 0 : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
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
