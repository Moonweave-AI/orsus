/**
 * Real adapter binding {@link MemoryMathPort} directly to `@moonweaveai/orsus-experimental-memory-math`.
 * Supplies RRF, authorized subgraph PageRank, and replay priority.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/math-adapter
 */

import {
  authorizedSubgraphPpr,
  replayPriorityScore,
  scoreReciprocalRanks,
} from '@moonweaveai/orsus-experimental-memory-math'
import type { MemoryMathPort } from '../ports.ts'

/**
 * Create a {@link MemoryMathPort} backed directly by `@moonweaveai/orsus-experimental-memory-math`.
 * @returns verified cross-platform math port instance.
 */
export function createMemoryMathAdapter(): MemoryMathPort {
  return {
    computeRrf: scoreReciprocalRanks,

    runAuthorizedPpr(input) {
      const nodes = input.node_ids.map(id => ({ id, authorized: true as const }))
      const edges = input.edges.map(e => ({
        from: e.from,
        to: e.to,
        weight: e.weight > 0 ? e.weight : 1,
        relation: 'related_to' as const,
        authorized: true as const,
      }))
      const seedDist: Record<string, number> = {}
      let sum = 0
      for (const [, w] of input.seed_weights.entries()) sum += w
      const norm = sum > 0 ? sum : 1
      for (const [id, w] of input.seed_weights.entries()) {
        seedDist[id] = w / norm
      }
      const res = authorizedSubgraphPpr(nodes, edges, seedDist, {
        alpha: input.damping,
        mode: 'converged',
        toleranceL1: input.tolerance,
        maxIterations: input.max_iterations,
      })
      const scores = new Map<string, number>()
      for (const entry of res.ranks) scores.set(entry.id, entry.probability)
      return {
        scores,
        converged: res.convergenceStatus === 'converged',
        iterations: res.iterations,
      }
    },

    computeReplayPriority(input) {
      return replayPriorityScore(
        {
          importance: Math.max(0, input.importance),
          gap: Math.max(0, input.gap_value),
          conflictValue: Math.max(0, input.conflict_value),
          drift: Math.max(0, input.drift_value),
          cost: Math.max(0, input.cost_estimate),
        },
        {
          importanceWeight: 1,
          gapWeight: 1,
          conflictWeight: 1.5,
          driftWeight: 1,
        },
      )
    },
  }
}
