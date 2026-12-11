import { describe, expect, it } from 'vitest'
import {
  BocpdDetector,
  FSRS7_DEFAULT_PARAMETERS,
  MemoryMathError,
  RRF_PROFILE_HANDWRITTEN_BASELINE,
  authorizedSubgraphPpr,
  bayesianSurpriseKl,
  binaryNll,
  bm25Score,
  brierScore,
  cosineSimilarity,
  createNormalInverseGammaPredictiveModel,
  doublyRobustEstimate,
  evaluateCandidateAcceptance,
  evaluateCoverageUtility,
  evaluateRetrievalStop,
  exactShapleyValues,
  factPrecisionRecall,
  fsrs6CalibrationWeightedLogLoss,
  fsrs6ReplayFromCheckpoint,
  fsrs6StabilityAfterSuccess,
  fsrs6TargetInterval,
  fsrs6UnclippedInitDifficulty,
  fsrs7InitialState,
  fsrs7Step,
  fsrs7TargetInterval,
  fsrs7UnclippedInitDifficulty,
  ipsEstimate,
  isBitemporallyVisible,
  jitteredExponentialBackoffMs,
  kvCacheMemoryBytes,
  l2Norm,
  lateInteractionScore,
  leaveOneOutExpectedContribution,
  lengthNormalizedNll,
  logGamma,
  meanReciprocalRank,
  monteCarloShapleyValues,
  mrlTruncateAndNormalize,
  optimizeConstrainedSegmentation,
  pomdpBeliefUpdate,
  reciprocalRankFusion,
  segmentationObjective,
  selectBudgetedCoverageGreedy,
  selectMmr,
  selectiveCoverageAndRisk,
  topicDistance,
  unitDotAndSquaredDistance,
  validateFsrs7Parameters,
  discreteValueOfInformation,
} from '../src/index.ts'

describe('exhaustive boundary, guard, and degenerate-input coverage', () => {
  it('covers FSRS-6 and FSRS-7 invalid ratings, intervals, replays, and parameter bounds', () => {
    expect(() => { Reflect.apply(fsrs6UnclippedInitDifficulty, undefined, [5]) }).toThrow(MemoryMathError)
    expect(() => { Reflect.apply(fsrs6StabilityAfterSuccess, undefined, [5, 5, 0.9, 1]) }).toThrow(MemoryMathError)
    expect(() => {
      Reflect.apply(fsrs6CalibrationWeightedLogLoss, undefined, [[{ targetOutcome: 2, predictedRetention: 0.5, weight: 1 }]])
    }).toThrow(MemoryMathError)
    expect(() => fsrs6CalibrationWeightedLogLoss([{ targetOutcome: 1, predictedRetention: 0.5, weight: 1 }], 0.5))
      .toThrow(MemoryMathError)
    expect(() => fsrs6TargetInterval(0.9, 10, undefined, { minIntervalDays: 10, maxIntervalDays: 5 }))
      .toThrow(MemoryMathError)

    const t0 = Date.UTC(2026, 11, 1)
    expect(() => fsrs6ReplayFromCheckpoint(null, [
      { reviewId: 'r1', revision: 0, reviewedAtMs: t0, stableSeq: 1, rating: 3 },
    ])).toThrow(MemoryMathError)
    expect(() => fsrs6ReplayFromCheckpoint(null, [
      { reviewId: 'r1', revision: 1, reviewedAtMs: t0, stableSeq: 1, rating: 3 },
      { reviewId: 'r1', revision: 1, reviewedAtMs: t0, stableSeq: 1, rating: 3 },
    ])).toThrow(MemoryMathError)

    // Simultaneous timestamps ordered deterministically by stableSeq and reviewId
    const simReplay = fsrs6ReplayFromCheckpoint(null, [
      { reviewId: 'b', revision: 1, reviewedAtMs: t0, stableSeq: 1, rating: 3 },
      { reviewId: 'a', revision: 1, reviewedAtMs: t0, stableSeq: 1, rating: 3 },
      { reviewId: 'c', revision: 1, reviewedAtMs: t0, stableSeq: 2, rating: 4 },
    ], { sameDayMode: 'apply_short_term' })
    expect(simReplay.appliedReviews.map(r => r.reviewId)).toEqual(['a', 'b', 'c'])

    // FSRS-7 parameter domain bounds (w25, w26, w27, w28) and invalid rating/timestamp/maxIterations
    const badW25 = [...FSRS7_DEFAULT_PARAMETERS]
    badW25[25] = 0
    expect(() => validateFsrs7Parameters(badW25)).toThrow(MemoryMathError)
    const badW26 = [...FSRS7_DEFAULT_PARAMETERS]
    badW26[26] = 1
    expect(() => validateFsrs7Parameters(badW26)).toThrow(MemoryMathError)
    const badW27 = [...FSRS7_DEFAULT_PARAMETERS]
    badW27[27] = 0
    expect(() => validateFsrs7Parameters(badW27)).toThrow(MemoryMathError)
    const badW28 = [...FSRS7_DEFAULT_PARAMETERS]
    badW28[28] = -0.1
    expect(() => validateFsrs7Parameters(badW28)).toThrow(MemoryMathError)
    expect(() => { Reflect.apply(fsrs7UnclippedInitDifficulty, undefined, [0]) }).toThrow(MemoryMathError)

    const s7 = fsrs7InitialState(3, t0)
    expect(() => fsrs7Step(s7, 3, 1, t0 - 100)).toThrow(MemoryMathError)
    expect(() => fsrs7TargetInterval(0.9, s7, undefined, { maxIterations: 0 })).toThrow(MemoryMathError)
  })

  it('covers segmentation, BOCPD, information, bitemporal, and acceptance-gate boundaries', () => {
    expect(() => topicDistance([], [1])).toThrow(MemoryMathError)
    expect(() => segmentationObjective([], [], { segmentPenaltyLambda: 1, boundaryWeightMu: 1 })).toThrow(MemoryMathError)
    expect(() => segmentationObjective([1, 2], [], { segmentPenaltyLambda: 1, boundaryWeightMu: 1 })).toThrow(MemoryMathError)
    expect(() => optimizeConstrainedSegmentation(
      3,
      () => 1,
      [0.5, 0.5],
      {},
      { segmentPenaltyLambda: 1, boundaryWeightMu: 1 },
    )).toThrow(MemoryMathError)
    expect(() => optimizeConstrainedSegmentation(
      3,
      () => 1,
      [0.5, 0.5, 0.5],
      { atomicSpans: [{ start: 2, end: 2 }] },
      { segmentPenaltyLambda: 1, boundaryWeightMu: 1 },
    )).toThrow(MemoryMathError)
    // Infeasible constraints: minSegmentLength=4 on 3 messages
    expect(() => optimizeConstrainedSegmentation(
      3,
      () => 1,
      [0.5, 0.5, 0.5],
      { minSegmentLength: 4, maxSegmentLength: 4 },
      { segmentPenaltyLambda: 1, boundaryWeightMu: 1 },
    )).toThrow(MemoryMathError)

    // Reflection branch of logGamma for z < 0.5: Gamma(0.25)
    expect(logGamma(0.25)).toBeCloseTo(Math.log(3.6256099082219083), 10)

    expect(() => createNormalInverseGammaPredictiveModel({ mu0: [], kappa0: 1, alpha0: 1, beta0: 1 }))
      .toThrow(MemoryMathError)
    const nig = createNormalInverseGammaPredictiveModel({ mu0: [0, 0], kappa0: 1, alpha0: 1, beta0: 1 })
    const st = nig.createPriorState()
    expect(() => nig.logPredictiveDensity(st, [1])).toThrow(MemoryMathError)
    expect(() => nig.updateState(st, [1])).toThrow(MemoryMathError)

    // BOCPD normalization collapse when H=0 and maxRunLength=1 prevents both switch and growth
    const collapsing = new BocpdDetector(
      createNormalInverseGammaPredictiveModel({ mu0: [0], kappa0: 1, alpha0: 1, beta0: 1 }),
      { hazard: () => 0, maxRunLength: 1 },
    )
    collapsing.step([0])
    expect(() => collapsing.step([0])).toThrow(MemoryMathError)

    expect(() => lengthNormalizedNll([0.1], 'log_probability')).toThrow(MemoryMathError)
    expect(() => bayesianSurpriseKl([1], [0.5, 0.5])).toThrow(MemoryMathError)

    expect(() => isBitemporallyVisible(
      { validFromMs: 100, validToMs: 100, recordedFromMs: 0, recordedToMs: null },
      50,
      50,
    )).toThrow(MemoryMathError)
    expect(() => isBitemporallyVisible(
      { validFromMs: 0, validToMs: null, recordedFromMs: 100, recordedToMs: 90 },
      50,
      50,
    )).toThrow(MemoryMathError)

    expect(evaluateCandidateAcceptance({
      schemaValid: false,
      evidenceValid: true,
      scopeValid: false,
      temporalValid: false,
      versionValid: true,
    }).failedGates).toEqual(['schema', 'scope', 'temporal'])
  })

  it('covers retrieval, PPR, MMR, and coverage optimization boundary paths', () => {
    // BM25 zero tf term skipped
    expect(bm25Score(['missing'], {}, 10, 10, 10, { missing: 1 }).value).toBe(0)
    expect(() => l2Norm([])).toThrow(MemoryMathError)
    expect(() => cosineSimilarity([], [1])).toThrow(MemoryMathError)
    expect(() => cosineSimilarity([1], [1, 2])).toThrow(MemoryMathError)
    expect(() => cosineSimilarity([0, 0], [1, 0])).toThrow(MemoryMathError)
    expect(() => unitDotAndSquaredDistance([1], [1, 0])).toThrow(MemoryMathError)
    expect(() => mrlTruncateAndNormalize([1, 2], 3)).toThrow(MemoryMathError)
    expect(() => reciprocalRankFusion(
      [
        { channel: 'bm25', candidates: [] },
        { channel: 'bm25', candidates: [] },
      ],
      RRF_PROFILE_HANDWRITTEN_BASELINE,
    )).toThrow(MemoryMathError)

    expect(() => lateInteractionScore([], [[1]])).toThrow(MemoryMathError)
    expect(() => lateInteractionScore([[]], [[1]])).toThrow(MemoryMathError)
    expect(() => lateInteractionScore([[1], [1, 2]], [[1]])).toThrow(MemoryMathError)
    expect(() => lateInteractionScore([[1]], [[1, 2]])).toThrow(MemoryMathError)

    expect(() => authorizedSubgraphPpr([], [], {}, { alpha: 0.5, mode: 'converged', maxIterations: 10 }))
      .toThrow(MemoryMathError)
    expect(() => authorizedSubgraphPpr(
      [{ id: 'a', authorized: true }],
      [],
      { a: 1 },
      { alpha: 1.0, mode: 'converged', maxIterations: 10 },
    )).toThrow(MemoryMathError)
    expect(() => authorizedSubgraphPpr(
      [{ id: 'a', authorized: true }, { id: 'a', authorized: true }],
      [],
      { a: 1 },
      { alpha: 0.5, mode: 'converged', maxIterations: 10 },
    )).toThrow(MemoryMathError)
    expect(() => authorizedSubgraphPpr(
      [{ id: 'a', authorized: true }],
      [],
      { missing: 1 },
      { alpha: 0.5, mode: 'converged', maxIterations: 10 },
    )).toThrow(MemoryMathError)
    expect(() => authorizedSubgraphPpr(
      [{ id: 'a', authorized: true }, { id: 'b', authorized: true }],
      [{ from: 'a', to: 'b', weight: 1, relation: 'supports', authorized: false }],
      { a: 1 },
      { alpha: 0.5, mode: 'converged', maxIterations: 10 },
    )).toThrow(MemoryMathError)
    expect(() => authorizedSubgraphPpr(
      [{ id: 'a', authorized: true }],
      [{ from: 'a', to: 'ghost', weight: 1, relation: 'supports', authorized: true }],
      { a: 1 },
      { alpha: 0.5, mode: 'converged', maxIterations: 10 },
    )).toThrow(MemoryMathError)

    expect(evaluateRetrievalStop({
      unresolvedGapCount: 1,
      remainingTokens: 100,
      remainingSeconds: 0,
      remainingCalls: 0,
      round: 0,
      maxRounds: 3,
      stallRounds: 0,
      maxStallRounds: 2,
    }).reasons).toEqual(['seconds_exhausted', 'calls_exhausted'])

    expect(() => selectMmr(
      [{ id: 'a', relevance: 1 }, { id: 'a', relevance: 1 }],
      () => 0,
      { lambda: 0.5, maxItems: 2 },
    )).toThrow(MemoryMathError)
    // Candidate exceeds maxTokens -> skipped and stops cleanly
    expect(selectMmr(
      [{ id: 'tooBig', relevance: 1, renderedTokens: 500 }],
      () => 0,
      { lambda: 0.5, maxItems: 2, maxTokens: 100 },
    )).toEqual([])

    expect(() => evaluateCoverageUtility([], [], { redundancyWeightLambda: 0.5 })).toThrow(MemoryMathError)
    expect(() => selectBudgetedCoverageGreedy([], [], 100, { redundancyWeightLambda: 0.5 })).toThrow(MemoryMathError)
    expect(() => selectBudgetedCoverageGreedy(
      [
        { id: 'dup', renderedTokens: 10, slotCoverage: {} },
        { id: 'dup', renderedTokens: 10, slotCoverage: {} },
      ],
      [],
      100,
    )).toThrow(MemoryMathError)

    // Non-uniform cost without best-of-two => auditable_heuristic_no_submodular_guarantee; plus skipping oversized single in best-of-two
    const heur = selectBudgetedCoverageGreedy(
      [
        { id: 'a', renderedTokens: 10, slotCoverage: { s: 0.5 }, extraRelevance: 0.2 },
        { id: 'b', renderedTokens: 20, slotCoverage: { s: 1.0 }, extraRelevance: 0.1 },
      ],
      [{ slotId: 's', weight: 1 }],
      100,
    )
    expect(heur.theoreticalGuarantee).toBe('auditable_heuristic_no_submodular_guarantee')

    const skipBigSingle = selectBudgetedCoverageGreedy(
      [
        { id: 'small', renderedTokens: 10, slotCoverage: { s: 0.5 } },
        { id: 'huge', renderedTokens: 500, slotCoverage: { s: 1.0 } },
      ],
      [{ slotId: 's', weight: 1 }],
      50,
      { useBestOfSingleAndGreedy: true },
    )
    expect(skipBigSingle.selectedIds).toEqual(['small'])
  })

  it('covers attribution, decision, off-policy, calibration, eval, and ops error paths', () => {
    expect(() => leaveOneOutExpectedContribution([])).toThrow(MemoryMathError)
    expect(leaveOneOutExpectedContribution([{ fullScore: 1, ablatedScore: 0.4 }])).toEqual({
      meanContribution: 0.6,
      standardError: 0,
      sampleCount: 1,
    })

    const seventeen = Array.from({ length: 17 }, (_, i) => `m${i}`)
    expect(() => exactShapleyValues(seventeen, () => 0)).toThrow(MemoryMathError)
    expect(() => exactShapleyValues(['a', 'a'], () => 0)).toThrow(MemoryMathError)
    expect(exactShapleyValues([], () => 1.5)).toEqual({ values: [], fullValue: 1.5, emptyValue: 1.5, efficiencyResidual: 0 })
    expect(() => monteCarloShapleyValues(['a', 'a'], () => 0, 5)).toThrow(MemoryMathError)
    expect(monteCarloShapleyValues([], () => 0, 5, 7)).toEqual({ values: [], numPermutations: 5, seed: 7 })

    expect(() => pomdpBeliefUpdate([0.5, 0.5], [[1]], [1, 1])).toThrow(MemoryMathError)
    expect(() => pomdpBeliefUpdate([0.5, 0.5], [[1], [1]], [1, 1])).toThrow(MemoryMathError)
    expect(() => pomdpBeliefUpdate([0.5, 0.5], [[1, 0], [0, 1]], [0, 0])).toThrow(MemoryMathError)

    expect(() => discreteValueOfInformation([0.5, 0.5], [], [[1, 1]], 0)).toThrow(MemoryMathError)
    expect(() => discreteValueOfInformation([0.5, 0.5], [[1, 1]], [], 0)).toThrow(MemoryMathError)
    expect(() => discreteValueOfInformation([0.5, 0.5], [[1]], [[1, 1]], 0)).toThrow(MemoryMathError)
    expect(() => discreteValueOfInformation([0.5, 0.5], [[1, 1]], [[1]], 0)).toThrow(MemoryMathError)
    // Observation with pz === 0 skipped cleanly
    expect(discreteValueOfInformation([1, 0], [[5, 0], [0, 5]], [[1, 0], [0, 1]], 0).grossInformationValue)
      .toBeCloseTo(0, 12)

    expect(() => ipsEstimate([])).toThrow(MemoryMathError)
    expect(() => doublyRobustEstimate([])).toThrow(MemoryMathError)
    const drClipped = doublyRobustEstimate(
      [{ targetPolicyProb: 1, behaviorPropensity: 0.1, reward: 2, predictedRewardChosen: 1, directMethodValue: 1 }],
      { clipMaxWeight: 3 },
    )
    expect(drClipped.clippedCount).toBe(1)
    expect(drClipped.estimate).toBeCloseTo(4, 12)

    expect(() => brierScore([], [])).toThrow(MemoryMathError)
    expect(() => brierScore([0.5], [1, 0])).toThrow(MemoryMathError)
    expect(() => { Reflect.apply(brierScore, undefined, [[0.5], [2]]) }).toThrow(MemoryMathError)
    expect(() => binaryNll([0.5], [1], 0)).toThrow(MemoryMathError)

    expect(() => meanReciprocalRank([])).toThrow(MemoryMathError)
    expect(meanReciprocalRank([{ relevantIds: [], retrievedIds: ['a'] }])).toBe(0)

    expect(() => factPrecisionRecall({ supportedAccepted: 5, acceptedTotal: 4, requiredRecovered: 0, requiredTotal: 0 }))
      .toThrow(MemoryMathError)
    expect(() => factPrecisionRecall({ supportedAccepted: 0, acceptedTotal: 0, requiredRecovered: 5, requiredTotal: 4 }))
      .toThrow(MemoryMathError)
    expect(() => selectiveCoverageAndRisk([], 0.5)).toThrow(MemoryMathError)

    expect(() => kvCacheMemoryBytes({
      fullAttentionLayers: 8,
      kvHeads: 4,
      headDim: 64,
      cacheBytesPerElement: 2,
    })).toThrow(MemoryMathError)
    expect(() => jitteredExponentialBackoffMs(0, 500, 100, 1.0)).toThrow(MemoryMathError)
    expect(() => jitteredExponentialBackoffMs(0, 100, 500, 1.0, 1.5, 0.5)).toThrow(MemoryMathError)
  })
})
