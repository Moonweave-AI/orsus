/**
 * Prototype activity series for the resident profile (heatmap, cost curve, run tracker). The Host exposes no per-day
 * activity yet, so the series is generated deterministically from the resident id and its totals: daily task counts sum to
 * `stats.tasksDone`, daily cost sums to `stats.cost`, and the run tracker follows `stats.accept`. Needs a Remote before landing.
 */
import type { Resident } from '../../store/index.ts'

function rng(seed: string): () => number {
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619)
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296 }
}

const iso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export interface Activity {
  /** Tasks per day for the last 91 days, oldest first. */
  heat: { date: string; value: number }[]
  /** Daily cost for the last 30 days, oldest first, with day timestamps. */
  cost: { at: number; value: number }[]
  /** Tasks per day for the last 14 days (sparkline). */
  tasks14: number[]
  /** Recent runs, oldest first. */
  runs: { status: 'ok' | 'warn' | 'down' | 'none'; at: number }[]
}

/** Deterministic activity for one resident; empty-ish for residents that have not started work. */
export function activityFor(r: Resident, now = Date.now()): Activity {
  const rand = rng(r.id)
  const day = 864e5
  const started = Math.min(91, Math.max(1, Math.round((now - r.createdAt) / day)))
  const weights: number[] = []
  for (let i = 90; i >= 0; i--) {
    const d = new Date(now - i * day)
    const weekend = d.getDay() === 0 || d.getDay() === 6
    const live = 90 - i >= 91 - started
    weights.push(live ? (weekend ? 0.25 : 1) * (0.5 + rand() * 1.0) * (0.7 + (90 - i) / 300) : 0)
  }
  const totalW = weights.reduce((a, b) => a + b, 0) || 1
  const total = r.stats.tasksDone
  const counts = weights.map((w) => Math.round((w / totalW) * total))
  const heat = counts.map((value, k) => ({ date: iso(new Date(now - (90 - k) * day)), value }))
  const raw30 = weights.slice(-30)
  const last30 = raw30.map((_, k) => { const win = raw30.slice(Math.max(0, k - 2), k + 1); return win.reduce((a, b) => a + b, 0) / win.length })
  const w30 = last30.reduce((a, b) => a + b, 0) || 1
  const cost = last30.map((w, k) => ({ at: now - (29 - k) * day, value: Math.round(((w / w30) * r.stats.cost) * 100) / 100 }))
  const runs = Array.from({ length: 30 }, (_, k): Activity['runs'][number] => {
    const x = rand() * 100
    const status = x < 100 - r.stats.accept - 2 ? 'down' : x < 100 - r.stats.accept + 8 ? 'warn' : 'ok'
    return { status: weights[61 + k] === 0 ? 'none' : status, at: now - (29 - k) * day }
  })
  return { heat, cost, tasks14: counts.slice(-14), runs }
}
