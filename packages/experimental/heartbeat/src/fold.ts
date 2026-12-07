/**
 * Projection that collapses consecutive silent ticks for conversation views.
 * @module @moonweaveai/cantilune-experimental-heartbeat/fold
 */

import type { HeartbeatTickData } from './types.ts'

/** A run of consecutive ticks that produced nothing to report. */
export interface SilentRun {
  readonly kind: 'silent-run'
  /** Number of ticks in the run. */
  readonly count: number
  /** Beat instant of the first tick (epoch milliseconds). */
  readonly from: number
  /** Beat instant of the last tick (epoch milliseconds). */
  readonly to: number
}

/** One entry of a folded tick list: a run of silent ticks or any other single tick. */
export type FoldedTick = SilentRun | { readonly kind: 'tick'; readonly tick: HeartbeatTickData }

/**
 * Collapse consecutive `nothing-to-report` ticks into one entry each; every other tick stays an entry of its own.
 * @param ticks - ticks in the order they happened.
 * @returns the folded list in the same order.
 */
export function foldHeartbeatTicks(ticks: readonly HeartbeatTickData[]): readonly FoldedTick[] {
  const folded: FoldedTick[] = []
  for (const tick of ticks) {
    const last = folded.at(-1)
    if (tick.outcome !== 'nothing-to-report') {
      folded.push({ kind: 'tick', tick })
    } else if (last?.kind === 'silent-run') {
      folded[folded.length - 1] = { ...last, count: last.count + 1, to: tick.at }
    } else {
      folded.push({ kind: 'silent-run', count: 1, from: tick.at, to: tick.at })
    }
  }
  return folded
}
