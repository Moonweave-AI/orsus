/**
 * Real adapter binding {@link MemoryMathPort} directly to `@moonweaveai/orsus-experimental-memory-math`.
 * Ensures every pipeline stage executes the exact oracle-verified FSRS-6, BOCPD, RRF, activation gate,
 * Authorized Subgraph PPR, Utility EMA, and replay priority formulas.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/math-adapter
 */

import {
  applyFsrsActivationGate,
  authorizedSubgraphPpr,
  BocpdDetector,
  cosineSimilarity,
  createExpectedUtility,
  createNormalInverseGammaPredictiveModel,
  createSimilarity,
  evaluateEvidenceGapCoverage,
  evaluateMemR3RoundProgress,
  evaluateMemR3Stop,
  FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
  fsrs6ParameterFingerprint,
  fsrs6Retrievability,
  fsrs6Step,
  fuseMultiLayerRrf,
  noveltyFromCosineSimilarity,
  orderChronologicalTimeline,
  reciprocalRankFusion,
  replayPriorityScore,
  updateUtilityEma,
  type Fsrs6State,
} from '@moonweaveai/orsus-experimental-memory-math'
import type { MemoryMathPort } from '../ports.ts'
import type { FsrsMemoryState } from '../types.ts'

/**
 * Create a {@link MemoryMathPort} backed directly by `@moonweaveai/orsus-experimental-memory-math`.
 * @returns verified cross-platform math port instance.
 */
export function createMemoryMathAdapter(): MemoryMathPort {
  const defaultParamHash = fsrs6ParameterFingerprint(FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS)

  return {
    computeRrf(ranks, k) {
      if (ranks.length === 0) return 0
      const channels = ranks.map((entry, idx) => ({
        channel: `ch_${idx}`,
        weight: entry.weight,
        candidates: [{ id: 'target', rank: entry.rank }],
      }))
      const fused = reciprocalRankFusion(channels, { profile: 'custom', k })
      return fused[0]?.score.value ?? 0
    },

    cosineSimilarity(a, b) {
      return cosineSimilarity(a, b).value
    },

    fsrsRetrievability(deltaDays, stabilityDays) {
      return fsrs6Retrievability(deltaDays, stabilityDays).value
    },

    fsrsStep(input) {
      const nowMs = Date.now()
      const elapsedMs = Math.max(0, input.elapsed_days) * 86_400_000
      const priorState: Fsrs6State | null = input.state === null
        ? null
        : {
          stabilityDays: input.state.stability_days,
          difficulty: input.state.difficulty,
          lastReviewedAtMs: nowMs - elapsedMs,
          version: input.state.state_version,
          parameterFingerprint: input.state.parameter_hash || defaultParamHash,
          reviewKind: input.state.last_reviewed_at === null ? 'synthetic_initialization' : 'probe_review',
        }

      const result = fsrs6Step(priorState, input.rating, nowMs, {
        timeMode: input.same_day_enabled ? 'fractional_days' : 'integer_days',
        sameDayMode: input.same_day_enabled ? 'apply_short_term' : 'skip_below_cooldown',
        cooldownDays: input.same_day_enabled ? 0 : 1,
      })

      return {
        stability_days: result.state.stabilityDays,
        difficulty: result.state.difficulty,
        retrievability: result.priorActivation?.value ?? 1,
        parameter_hash: result.state.parameterFingerprint,
      }
    },

    applyFsrsActivationGate(baseScore, retrievability, epsilon, gamma) {
      return applyFsrsActivationGate(baseScore, retrievability, { epsilon, gamma }).gatedScore
    },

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

    updateUtilityEma(currentEstimate, reward, learningRate) {
      const qty = createExpectedUtility(currentEstimate, 'pipeline', '[-1,1]')
      return updateUtilityEma(qty, reward, learningRate).value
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

    detectChangepointIndices(topicDistances, threshold = 0.45) {
      if (topicDistances.length < 2) return []
      const model = createNormalInverseGammaPredictiveModel({
        mu0: [0.35],
        kappa0: 0.5,
        alpha0: 1.5,
        beta0: 0.08,
      })
      const detector = new BocpdDetector(model, {
        hazard: () => 0.1,
        maxRunLength: 128,
        minPosteriorMass: 1e-10,
      })
      const changepoints: number[] = []
      for (let i = 0; i < topicDistances.length; i += 1) {
        const dist = topicDistances[i]
        if (dist === undefined || !Number.isFinite(dist)) continue
        const step = detector.step([dist])
        if (i > 0 && step.changepointProbability.value >= threshold) {
          changepoints.push(i)
        }
      }
      return changepoints
    },

    noveltyFromCosine(cosine) {
      return noveltyFromCosineSimilarity(createSimilarity(Math.max(-1, Math.min(1, cosine)), 'cosine'))
    },

    fuseMultiLayerRrf(lists, spec, getDedupKey) {
      return fuseMultiLayerRrf(lists, spec, getDedupKey)
    },

    evaluateEvidenceGapCoverage(slots, evidenceItems, spec) {
      return evaluateEvidenceGapCoverage(slots, evidenceItems, spec)
    },

    evaluateMemR3RoundProgress(previousCoverage, currentCoverage, newlyAcceptedEvidenceCount, previousStallRounds, spec) {
      return evaluateMemR3RoundProgress(
        previousCoverage,
        currentCoverage,
        newlyAcceptedEvidenceCount,
        previousStallRounds,
        spec,
      )
    },

    evaluateMemR3Stop(state, spec) {
      return evaluateMemR3Stop(state, spec)
    },

    orderChronologicalTimeline(records, asOf, spec) {
      return orderChronologicalTimeline(records, asOf, spec)
    },
  }
}

/**
 * Helper to create a default initial FSRS-6 state using exact Rust `fsrs` 5.2.0 defaults.
 * @param rating - initial FSRS grade (`3` = Good default).
 * @returns initialized {@link FsrsMemoryState}.
 */
export function createInitialFsrs6State(rating: 1 | 2 | 3 | 4 = 3): FsrsMemoryState {
  const adapter = createMemoryMathAdapter()
  const stepped = adapter.fsrsStep({
    state: null,
    rating,
    elapsed_days: 0,
    same_day_enabled: false,
  })
  return {
    algorithm: 'FSRS-6',
    stability_days: stepped.stability_days,
    difficulty: stepped.difficulty,
    last_reviewed_at: null,
    state_version: 1,
    parameter_hash: stepped.parameter_hash,
  }
}
