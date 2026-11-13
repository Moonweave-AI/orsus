/**
 * Award score: skill match times acceptance rate, divided by estimate, scaled by spare load.
 * @module @moonweaveai/dsh-experimental-task-market/score
 */

import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { TaskBid } from './types.ts'

/** Smallest estimate used in the denominator so a zero estimate cannot divide by zero. */
export const ESTIMATE_FLOOR_MICROS = 1

/**
 * Fraction of required skills the bidder offered. An empty requirement matches completely.
 * @param required - skills listed on the call.
 * @param offered - skills listed on the bid or resident accountabilities.
 * @returns a value in `[0, 1]`.
 */
export function skillMatch(required: readonly string[], offered: readonly string[]): number {
  if (required.length === 0) return 1
  const have = new Set(offered)
  let hit = 0
  for (const skill of required) if (have.has(skill)) hit++
  return hit / required.length
}

/**
 * Award score for one bid.
 * @param match - {@link skillMatch} against the call.
 * @param bid - recorded bid.
 * @returns `skillMatch * acceptanceRate / max(estimate, floor) * (1 - load)`.
 */
export function awardScore(match: number, bid: TaskBid): number {
  return match * bid.acceptanceRate / Math.max(bid.estimateMicros, ESTIMATE_FLOOR_MICROS) * (1 - bid.load)
}

/** Bid with its score, used only while selecting an awardee. */
export interface ScoredBid {
  readonly bid: TaskBid
  readonly score: number
}

/**
 * Highest score, then lower load, then resident id.
 * @param bids - scored bids.
 * @returns the winner, or `undefined` when `bids` is empty.
 */
export function pickAwardee(bids: readonly ScoredBid[]): ScoredBid | undefined {
  if (bids.length === 0) return undefined
  const ranked = [...bids].sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    if (left.bid.load !== right.bid.load) return left.bid.load - right.bid.load
    return String(left.bid.resident).localeCompare(String(right.bid.resident))
  })
  return ranked[0]
}

/**
 * Score every bid on a call.
 * @param skills - call skill tags.
 * @param bids - recorded bids.
 * @param extraSkills - extra offered skills keyed by resident, such as charter accountabilities.
 * @returns scored bids in input order.
 */
export function scoreBids(
  skills: readonly string[],
  bids: readonly TaskBid[],
  extraSkills: ReadonlyMap<ResidentId, readonly string[]>,
): ScoredBid[] {
  return bids.map((bid) => {
    const extra = extraSkills.get(bid.resident) ?? []
    return { bid, score: awardScore(skillMatch(skills, [...bid.skills, ...extra]), bid) }
  })
}
