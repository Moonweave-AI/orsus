/** Small helpers that turn store timestamps into smooth chart series for Home. */

const DAY = 86400_000

/** Start of the local day containing `ts`. */
export const dayStart = (ts: number): number => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime() }

/** Count of `stamps` per local day for the `n` days ending today (oldest first). */
export function perDay(stamps: readonly number[], n: number, now = Date.now()): number[] {
  const end = dayStart(now)
  const out = Array.from({ length: n }, () => 0)
  for (const s of stamps) {
    const i = n - 1 - Math.round((end - dayStart(s)) / DAY)
    if (i >= 0 && i < n) out[i] = (out[i] ?? 0) + 1
  }
  return out
}

/** Three-point moving average so sparse counts draw as a curve instead of steps. */
export function smooth(data: readonly number[], passes = 1): number[] {
  let cur = [...data]
  for (let p = 0; p < passes; p++) cur = cur.map((_, i) => ((cur[i - 1] ?? cur[i] ?? 0) + (cur[i] ?? 0) * 2 + (cur[i + 1] ?? cur[i] ?? 0)) / 4)
  return cur
}

/** Deterministic hash to a unit float, for demo series that must not change between renders. */
export function unit(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619) }
  return ((h >>> 0) % 10000) / 10000
}

/** A smooth daily series of `n` points summing roughly to `total`, shaped by `seed`. */
export function spread(total: number, n: number, seed: string): number[] {
  const raw = Array.from({ length: n }, (_, i) => 0.6 + 0.5 * Math.sin(i * 0.9 + unit(seed) * 6) + 0.25 * unit(`${seed}${i}`) + i * 0.02)
  const sum = raw.reduce((a, b) => a + b, 0)
  return raw.map((v) => Math.round(((v / sum) * total) * 100) / 100)
}
