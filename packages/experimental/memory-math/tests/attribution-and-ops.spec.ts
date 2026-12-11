import { describe, expect, it } from 'vitest'
import {
  MemoryMathError,
  binaryNll,
  brierScore,
  computeDirectMethodValue,
  createExpectedUtility,
  dcgAtK,
  decomposeQueryCost,
  denseVectorStorageBytes,
  discountedControlObjective,
  discreteValueOfInformation,
  doublyRobustEstimate,
  evaluateQueueStability,
  exactShapleyValues,
  expectedCalibrationError,
  factPrecisionRecall,
  gpuTotalMemoryEstimate,
  gpuWeightMemoryLowerBound,
  ipsEstimate,
  jitteredExponentialBackoffMs,
  kvCacheMemoryBytes,
  leaveOneOutContribution,
  leaveOneOutExpectedContribution,
  littlesLaw,
  meanReciprocalRank,
  modelTaskAverageCost,
  monteCarloShapleyValues,
  ndcgAtK,
  pomdpBeliefUpdate,
  readCriticalPathLatencyMs,
  recallAtK,
  replayPriorityScore,
  selectOptimalModel,
  selectiveCoverageAndRisk,
  totalStorageEstimateBytes,
  updateUtilityEma,
  verifyFeedbackStageContainment,
} from '../src/index.ts'

describe('attribution, decision theory, off-policy eval, and metrics (MATH-015, MATH-062..073, EVAL-01..06)', () => {
  it('updates signed utility EMA and checks feedback stage containment', () => {
    const u0 = createExpectedUtility(0.2, 'debug_sql', '[-1,1]')
    const u1 = updateUtilityEma(u0, -1.0, 0.25)
    expect(u1.value).toBeCloseTo(0.75 * 0.2 + 0.25 * (-1.0), 12)
    expect(u1.value).toBeLessThan(0)
    expect(() => updateUtilityEma(u0, 1, 0)).toThrow(MemoryMathError)

    expect(verifyFeedbackStageContainment({
      retrievedIds: ['a', 'b', 'c'],
      presentedIds: ['a', 'b'],
      usedIds: ['a'],
      beneficialIds: ['a'],
    }).valid).toBe(true)

    const broken = verifyFeedbackStageContainment({
      retrievedIds: ['a'],
      presentedIds: ['a', 'b'],
      usedIds: ['c'],
      beneficialIds: ['a'],
    })
    expect(broken.valid).toBe(false)
    expect(broken.presentedNotRetrieved).toEqual(['b'])
    expect(broken.usedNotPresented).toEqual(['c'])
    expect(broken.beneficialNotUsed).toEqual(['a'])
  })

  it('computes LOO, exact Shapley, and seeded Monte-Carlo Shapley with efficiency', () => {
    expect(leaveOneOutContribution(0.9, 0.4)).toBeCloseTo(0.5, 12)
    const loo = leaveOneOutExpectedContribution([
      { fullScore: 1, ablatedScore: 0.4 },
      { fullScore: 0.8, ablatedScore: 0.4 },
    ])
    expect(loo.meanContribution).toBeCloseTo(0.5, 12)
    expect(loo.standardError).toBeCloseTo(0.1, 12)

    // Complementary game: A and B together unlock value 1.0; C adds 0.2 independently
    const game = (subset: readonly string[]): number => {
      const s = new Set(subset)
      let v = 0
      if (s.has('A') && s.has('B')) v += 1.0
      if (s.has('C')) v += 0.2
      return v
    }
    const exact = exactShapleyValues(['A', 'B', 'C'], game)
    expect(exact.values.find(v => v.id === 'A')?.shapleyValue).toBeCloseTo(0.5, 12)
    expect(exact.values.find(v => v.id === 'B')?.shapleyValue).toBeCloseTo(0.5, 12)
    expect(exact.values.find(v => v.id === 'C')?.shapleyValue).toBeCloseTo(0.2, 12)
    expect(exact.efficiencyResidual).toBeCloseTo(0, 12)

    const mc1 = monteCarloShapleyValues(['A', 'B', 'C'], game, 2000, 12345)
    const mc2 = monteCarloShapleyValues(['A', 'B', 'C'], game, 2000, 12345)
    expect(mc1).toEqual(mc2) // deterministic across runs
    expect(mc1.values.find(v => v.id === 'A')?.shapleyValue).toBeCloseTo(0.5, 1)
    expect(mc1.values.find(v => v.id === 'C')?.shapleyValue).toBeCloseTo(0.2, 10)
  })

  it('computes POMDP belief filtering, discounted control objective, and exact VOI', () => {
    const filtered = pomdpBeliefUpdate(
      [0.5, 0.5],
      [
        [0.8, 0.2],
        [0.1, 0.9],
      ],
      [0.9, 0.2],
    )
    // Predicted: [0.45, 0.55], weighted: [0.405, 0.11], sum = 0.515
    expect(filtered.observationProbability).toBeCloseTo(0.515, 12)
    expect(filtered.posterior[0]).toBeCloseTo(0.405 / 0.515, 12)
    expect(filtered.posterior[1]).toBeCloseTo(0.11 / 0.515, 12)

    const ctrl = discountedControlObjective(
      [
        { taskUtility: 10, resourceCost: 1, latency: 2, errorLoss: 0 },
        { taskUtility: 10, resourceCost: 2, latency: 1, errorLoss: 1 },
      ],
      0.9,
      { costWeight: 1, latencyWeight: 0.5, errorWeight: 2 },
    )
    expect(ctrl).toBeCloseTo((10 - 1 - 1) + 0.9 * (10 - 2 - 0.5 - 2), 12)

    // Perfect observation of a 50/50 state with matching actions (payoff 10 if right, 0 if wrong)
    const voiPerfect = discreteValueOfInformation(
      [0.5, 0.5],
      [
        [10, 0],
        [0, 10],
      ],
      [
        [1, 0],
        [0, 1],
      ],
      1.5,
    )
    expect(voiPerfect.baselineExpectedUtility).toBeCloseTo(5, 12)
    expect(voiPerfect.expectedPosteriorUtility).toBeCloseTo(10, 12)
    expect(voiPerfect.grossInformationValue).toBeCloseTo(5, 12)
    expect(voiPerfect.voi).toBeCloseTo(3.5, 12)

    // Uninformative observation gives grossInformationValue = 0 and negative net VOI when cost > 0
    const voiNoise = discreteValueOfInformation(
      [0.5, 0.5],
      [
        [10, 0],
        [0, 10],
      ],
      [
        [0.5, 0.5],
        [0.5, 0.5],
      ],
      1.0,
    )
    expect(voiNoise.grossInformationValue).toBeCloseTo(0, 12)
    expect(voiNoise.voi).toBeCloseTo(-1.0, 12)
  })

  it('enforces logged propensity support and clipping disclosure in IPS and Doubly Robust (MATH-068..070)', () => {
    const samples = [
      { targetPolicyProb: 0.8, behaviorPropensity: 0.4, reward: 1.0 },
      { targetPolicyProb: 0.2, behaviorPropensity: 0.5, reward: 0.5 },
    ]
    const ips = ipsEstimate(samples)
    expect(ips.estimate).toBeCloseTo(0.5 * ((0.8 / 0.4) * 1.0 + (0.2 / 0.5) * 0.5), 12)
    expect(ips.unclipped).toBe(true)
    expect(ips.clippingThreshold).toBeNull()

    const ipsClipped = ipsEstimate(samples, { clipMaxWeight: 1.5 })
    expect(ipsClipped.clippedCount).toBe(1)
    expect(ipsClipped.clippingThreshold).toBe(1.5)
    expect(ipsClipped.unclipped).toBe(false)
    expect(ipsClipped.estimate).toBeCloseTo(0.5 * (1.5 * 1.0 + 0.4 * 0.5), 12)

    // Zero propensity MUST throw INVALID_SUPPORT
    try {
      ipsEstimate([{ targetPolicyProb: 1.0, behaviorPropensity: 0, reward: 1.0 }])
      expect.unreachable('should reject mu_i === 0')
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryMathError)
      expect((error as MemoryMathError).code).toBe('INVALID_SUPPORT')
    }

    const dm = computeDirectMethodValue([
      { targetPolicyProb: 0.8, estimatedReward: 0.9 },
      { targetPolicyProb: 0.2, estimatedReward: 0.4 },
    ])
    expect(dm).toBeCloseTo(0.8, 12)

    const dr = doublyRobustEstimate([
      { targetPolicyProb: 0.8, behaviorPropensity: 0.4, reward: 1.0, predictedRewardChosen: 0.9, directMethodValue: dm },
      { targetPolicyProb: 0.2, behaviorPropensity: 0.5, reward: 0.5, predictedRewardChosen: 0.4, directMethodValue: dm },
    ])
    expect(dr.estimate).toBeCloseTo(0.5 * ((0.8 + 2 * 0.1) + (0.8 + 0.4 * 0.1)), 12)
  })

  it('enforces error ceiling in model routing and computes replay priority, calibration, and EVAL metrics', () => {
    const feasible = selectOptimalModel(
      [
        { modelId: 'small', estimatedCost: 1, estimatedLatency: 0.2, estimatedError: 0.15 },
        { modelId: 'medium', estimatedCost: 3, estimatedLatency: 0.5, estimatedError: 0.04 },
        { modelId: 'large', estimatedCost: 8, estimatedLatency: 1.5, estimatedError: 0.02 },
      ],
      0.05,
      { latencyWeight: 2, errorWeight: 10 },
    )
    expect(feasible.feasible).toBe(true)
    expect(feasible.selected?.modelId).toBe('medium')

    const infeasible = selectOptimalModel(
      [{ modelId: 'small', estimatedCost: 1, estimatedLatency: 0.2, estimatedError: 0.2 }],
      0.05,
      { latencyWeight: 1, errorWeight: 1 },
    )
    expect(infeasible.feasible).toBe(false)
    expect(infeasible.selected).toBeNull()
    expect(infeasible.fallbackAction).toBe('defer_or_clarify')

    expect(replayPriorityScore(
      { importance: 2, gap: 1, conflictValue: 3, drift: 0.5, cost: 4 },
      { importanceWeight: 1, gapWeight: 2, conflictWeight: 1, driftWeight: 2 },
      0.5,
    )).toBeCloseTo((2 + 2 + 3 + 1) / 4.5, 12)

    // Calibration metrics
    expect(brierScore([0.9, 0.1], [1, 0])).toBeCloseTo(0.01, 12)
    expect(binaryNll([0.9, 0.1], [1, 0])).toBeCloseTo(-Math.log(0.9), 12)
    const ece = expectedCalibrationError([0.9, 0.85, 0.1, 0.15], [1, 1, 0, 0], 5, 'uniform')
    expect(ece.ece).toBeCloseTo(0.125, 12)
    const eceQuantile = expectedCalibrationError([0.9, 0.85, 0.1, 0.15], [1, 1, 0, 0], 2, 'quantile')
    expect(eceQuantile.ece).toBeCloseTo(0.125, 12)

    // EVAL-01: Recall@K with |R_q| === 0 MUST be NA/abstention, NEVER 1!
    expect(recallAtK([], ['a', 'b'], 5)).toEqual({
      status: 'not_applicable_abstention',
      value: null,
      hits: 0,
      relevantCount: 0,
      k: 5,
    })
    expect(recallAtK(['a', 'b'], ['c', 'a', 'd'], 2).value).toBeCloseTo(0.5, 12)

    // EVAL-02: MRR
    expect(meanReciprocalRank([
      { relevantIds: ['a'], retrievedIds: ['x', 'a'] },
      { relevantIds: ['b'], retrievedIds: ['x', 'y'] },
    ])).toBeCloseTo(0.25, 12)

    // EVAL-03: DCG / nDCG
    expect(dcgAtK([3, 2, 0], 3)).toBeCloseTo(7 / Math.log2(2) + 3 / Math.log2(3), 12)
    expect(ndcgAtK([0, 3], [3, 0], 2).value).toBeCloseTo((7 / Math.log2(3)) / 7, 12)
    expect(ndcgAtK([0, 0], [0, 0], 2).status).toBe('not_applicable_no_positives')

    // EVAL-04: Fact P/R with 0/0 => NA, NEVER 0 or 1!
    const zeroFacts = factPrecisionRecall({
      supportedAccepted: 0,
      acceptedTotal: 0,
      requiredRecovered: 0,
      requiredTotal: 0,
    })
    expect(zeroFacts.precision).toEqual({ status: 'na', value: null })
    expect(zeroFacts.recall).toEqual({ status: 'na', value: null })
    expect(zeroFacts.f1).toEqual({ status: 'na', value: null })

    const someFacts = factPrecisionRecall({
      supportedAccepted: 3,
      acceptedTotal: 4,
      requiredRecovered: 3,
      requiredTotal: 5,
    })
    expect(someFacts.precision.value).toBeCloseTo(0.75, 12)
    expect(someFacts.recall.value).toBeCloseTo(0.6, 12)
    expect(someFacts.f1.value).toBeCloseTo((2 * 0.75 * 0.6) / 1.35, 12)

    // EVAL-05 / EVAL-06: Selective risk undefined at zero coverage!
    const zeroCov = selectiveCoverageAndRisk(
      [{ adequacyScore: 0.3, errorLoss: 1 }, { adequacyScore: 0.4, errorLoss: 0 }],
      0.8,
    )
    expect(zeroCov.coverage).toBe(0)
    expect(zeroCov.selectiveRisk).toEqual({ status: 'na', value: null })

    const partialCov = selectiveCoverageAndRisk(
      [{ adequacyScore: 0.9, errorLoss: 0 }, { adequacyScore: 0.8, errorLoss: 1 }, { adequacyScore: 0.2, errorLoss: 1 }],
      0.8,
    )
    expect(partialCov.coverage).toBeCloseTo(2 / 3, 12)
    expect(partialCov.selectiveRisk.value).toBeCloseTo(0.5, 12)
  })
})

describe('operational capacity, GPU, KV cache, cost, queueing, and backoff (MATH-014, MATH-080..084, OPS-01..03)', () => {
  it('reproduces Section 9.6.3 storage and Table 9.8.1 GPU weight lower bounds', () => {
    const dense = denseVectorStorageBytes(1_000_000, 1024, 4)
    expect(dense.bytes).toBe(4_096_000_000)
    expect(dense.gigabytesDecimal).toBeCloseTo(4.096, 6)
    expect(dense.gibibytesBinary).toBeCloseTo(3.814697, 5)

    // Table 9.8.1 nominal weight lower bounds (BF16 = 16 bits, 4-bit = 4 bits)
    expect(gpuWeightMemoryLowerBound(0.6e9, 16).gibibytesBinary).toBeCloseTo(1.12, 2)
    expect(gpuWeightMemoryLowerBound(0.6e9, 4).gibibytesBinary).toBeCloseTo(0.28, 2)
    expect(gpuWeightMemoryLowerBound(4e9, 16).gibibytesBinary).toBeCloseTo(7.45, 2)
    expect(gpuWeightMemoryLowerBound(9e9, 16).gibibytesBinary).toBeCloseTo(16.76, 2)
    expect(gpuWeightMemoryLowerBound(27e9, 16).gibibytesBinary).toBeCloseTo(50.29, 2)
    expect(gpuWeightMemoryLowerBound(27e9, 4).gibibytesBinary).toBeCloseTo(12.57, 2)

    const totalStore = totalStorageEstimateBytes({
      rawBytes: 100,
      recordsBytes: 200,
      denseVectorBytes: 300,
      annIndexBytes: 400,
      textIndexBytes: 500,
      logsBytes: 600,
    })
    expect(totalStore.bytes).toBe(2100)

    const totalGpu = gpuTotalMemoryEstimate({
      weightBytes: 1000,
      kvCacheBytes: 200,
      linearStateBytes: 50,
      activationBytes: 100,
      runtimeBytes: 150,
      reserveBytes: 500,
    })
    expect(totalGpu.bytes).toBe(2000)
  })

  it('computes KV cache, cost decompositions, Little law, critical path, and backoff', () => {
    const kvUniform = kvCacheMemoryBytes({
      fullAttentionLayers: 16,
      batchSize: 2,
      uniformSeqLength: 4096,
      kvHeads: 8,
      headDim: 128,
      cacheBytesPerElement: 2,
    })
    expect(kvUniform.bytes).toBe(2 * 16 * 2 * 4096 * 8 * 128 * 2)

    const kvVar = kvCacheMemoryBytes({
      fullAttentionLayers: 16,
      sequenceLengths: [1000, 3000],
      kvHeads: 8,
      headDim: 128,
      cacheBytesPerElement: 2,
    })
    expect(kvVar.bytes).toBe(2 * 16 * 4000 * 8 * 128 * 2)

    const qCost = decomposeQueryCost({
      route: { usd: 0.001, tokens: 100, calls: 1, latencyMs: 50 },
      retrieve: { usd: 0.0005, tokens: 200, calls: 2, latencyMs: 80 },
      expand: { usd: 0, tokens: 0, calls: 0, latencyMs: 0 },
      reason: { usd: 0.01, tokens: 1500, calls: 1, latencyMs: 600 },
      verify: { usd: 0.002, tokens: 300, calls: 1, latencyMs: 120 },
    })
    expect(qCost.totalUsd).toBeCloseTo(0.0135, 12)
    expect(qCost.totalTokens).toBe(2100)
    expect(qCost.totalCalls).toBe(5)
    expect(qCost.sequentialLatencyMs).toBe(850)

    const avgCost = modelTaskAverageCost(
      [{ role: 'writer', callsPerTask: 2, avgInputTokens: 1000, avgOutputTokens: 200, inputTokenCost: 1e-6, outputTokenCost: 2e-6 }],
      0.01,
      0.002,
    )
    expect(avgCost.totalCost).toBeCloseTo(2 * (0.001 + 0.0004) + 0.012, 12)

    expect(littlesLaw(5, 2.5)).toBeCloseTo(12.5, 12)
    expect(evaluateQueueStability(4, 5)).toEqual({ stable: true, utilization: 0.8, spareCapacityPerSec: 1 })
    expect(evaluateQueueStability(5, 5).stable).toBe(false)

    expect(readCriticalPathLatencyMs({
      routeMs: 20,
      embedMs: 15,
      bm25Ms: 30,
      denseMs: 45,
      rerankMs: 60,
      packMs: 10,
    })).toBe(20 + 15 + 45 + 60 + 10)

    expect(jitteredExponentialBackoffMs(0, 100, 1000, 1.0)).toBe(100)
    expect(jitteredExponentialBackoffMs(3, 100, 1000, 1.2)).toBeCloseTo(960, 12)
    expect(jitteredExponentialBackoffMs(100, 100, 1000, 0.5)).toBe(500)
    expect(() => jitteredExponentialBackoffMs(1, 100, 1000, 2.0)).toThrow(MemoryMathError)
  })
})
