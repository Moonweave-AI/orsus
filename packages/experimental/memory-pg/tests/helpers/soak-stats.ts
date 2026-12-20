/** Shared latency summary helper for PostgreSQL soak and dual-index tests. */

/** Summary statistics computed over latency samples in milliseconds. */
export interface LatencyStats {
  readonly count: number
  readonly minMs: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
  readonly maxMs: number
  readonly meanMs: number
}

/**
 * Compute min, percentile, max, and mean latency metrics over millisecond samples.
 * @param samples - Raw latency measurements in milliseconds.
 * @returns Rounded latency summary statistics.
 */
export function summarizeLatencies(samples: readonly number[]): LatencyStats {
  if (samples.length === 0) {
    return { count: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, meanMs: 0 }
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const pct = (q: number): number => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))
    return Number((sorted[idx] ?? 0).toFixed(3))
  }
  const sum = sorted.reduce((acc, v) => acc + v, 0)
  return {
    count: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(3)),
    p50Ms: pct(0.5),
    p95Ms: pct(0.95),
    p99Ms: pct(0.99),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
    meanMs: Number((sum / sorted.length).toFixed(3)),
  }
}
