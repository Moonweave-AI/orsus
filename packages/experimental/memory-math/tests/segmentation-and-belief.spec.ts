import { describe, expect, it } from 'vitest'
import {
  BocpdDetector,
  MemoryMathError,
  bayesianPosterior,
  bayesianSurpriseKl,
  betaBernoulliUpdate,
  boundaryScore,
  computeDedupKey,
  computeModelCacheKey,
  computePropositionKey,
  computeSlotKey,
  createNormalInverseGammaPredictiveModel,
  evaluateCandidateAcceptance,
  isBitemporallyVisible,
  lengthNormalizedNll,
  logGamma,
  logOddsUpdate,
  optimizeConstrainedSegmentation,
  segmentIntervalCost,
  segmentationObjective,
  shannonSelfInformation,
  sortIdsDeterministic,
  temperatureScaleLogit,
  topicDistance,
} from '../src/index.ts'

describe('segmentation and BOCPD (MATH-018..MATH-021, SEG-01)', () => {
  it('computes topicDistance with zero-norm and dimension guards (MATH-018)', () => {
    expect(topicDistance([1, 0], [1, 0])).toBeCloseTo(0, 12)
    expect(topicDistance([1, 0], [0, 1])).toBeCloseTo(0.5, 12)
    expect(topicDistance([1, 0], [-1, 0])).toBeCloseTo(1, 12)
    expect(() => topicDistance([0, 0], [1, 0])).toThrow(MemoryMathError)
    expect(() => topicDistance([1, 0], [1, 0, 0])).toThrow(MemoryMathError)
  })

  it('computes logistic boundary score and interval cost (MATH-019, SEG-01)', () => {
    const res = boundaryScore(
      { topicDistance: 0.8, gapSeconds: 1800, goalChangeScore: 0.9, entityChangeScore: 0.5 },
      {
        intercept: -2,
        topicWeight: 2,
        gapWeight: 0.5,
        gapScaleSeconds: 600,
        goalWeight: 1.5,
        entityWeight: 0.5,
      },
    )
    const expectedLinear = -2 + 2 * 0.8 + 0.5 * Math.log(1 + 1800 / 600) + 1.5 * 0.9 + 0.5 * 0.5
    expect(res.logit.value).toBeCloseTo(expectedLinear, 12)
    expect(res.probability.calibrated).toBe(false)
    expect(res.probability.value).toBeCloseTo(1 / (1 + Math.exp(-expectedLinear)), 12)

    expect(segmentIntervalCost(2, 1.5, 3, { incoherenceWeight: 0.5, lengthWeight: 0.2, goalWeight: 1 })).toBeCloseTo(4.3, 12)
  })

  it('optimizes constrained segmentation without ever splitting atomic spans (MATH-020)', () => {
    // 6 messages: strong boundary signal at index 3, AND also strong signal at index 2 inside atomic span [1, 3)
    const probs = [0.5, 0.1, 0.999, 0.99, 0.05, 0.1]
    const coh = (start: number, end: number): number => {
      // Messages 0..2 are topic A, messages 3..5 are topic B
      const hasA = start < 3
      const hasB = end > 3
      return hasA && hasB ? 10 : 0.2 * (end - start)
    }

    const opt = optimizeConstrainedSegmentation(
      6,
      coh,
      probs,
      { minSegmentLength: 1, maxSegmentLength: 5, atomicSpans: [{ start: 1, end: 3 }] },
      { segmentPenaltyLambda: 1.0, boundaryWeightMu: 1.0 },
    )

    // Must split at 3 (not at 2, which would violate atomic tool call/result span [1, 3))
    expect(opt.segments).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: 6 },
    ])
    const directObj = segmentationObjective([coh(0, 3), coh(3, 6)], [0.99], {
      segmentPenaltyLambda: 1.0,
      boundaryWeightMu: 1.0,
    })
    expect(opt.objective).toBeCloseTo(directObj, 12)
  })

  it('detects an abrupt step-change via pre-observation-switch BOCPD without constant-h bug (MATH-021)', () => {
    const model = createNormalInverseGammaPredictiveModel({
      mu0: [0],
      kappa0: 0.1,
      alpha0: 1.0,
      beta0: 1.0,
    })
    const h = 0.05
    const detector = new BocpdDetector(model, {
      hazard: () => h,
      maxRunLength: 64,
      minPosteriorMass: 1e-12,
    })

    // 15 observations clustered tightly around 0.0, then abrupt shift to 12.0
    const seq = [
      0.05, -0.02, 0.03, -0.04, 0.01, -0.01, 0.02, -0.03, 0.04, -0.02,
      0.01, 0.0, -0.01, 0.03, -0.02,
      12.1, 11.9, 12.05, 11.95, 12.02,
    ]
    const results = seq.map(v => detector.step([v]))

    // Convention: P(r_1 = 1 | v_1) = 1
    expect(results[0]?.changepointProbability.value).toBe(1)
    expect(results[0]?.mapRunLength).toBe(1)

    // Before shift (step 15), changepoint probability is strictly below constant hazard h or very small
    const preShift = results[14]
    expect(preShift?.changepointProbability.value).toBeLessThan(0.1)
    expect(preShift?.mapRunLength).toBe(15)

    // At shift (index 15 -> step 16), P(r_16 = 1 | v_{1:16}) spikes strongly above 0.90!
    const atShift = results[15]
    expect(atShift?.changepointProbability.value).toBeGreaterThan(0.9)
    expect(atShift?.mapRunLength).toBe(1)

    // After shift stabilizes (step 20), MAP run length tracks new segment length (~5)
    expect(results[19]?.mapRunLength).toBe(5)

    // Every step posterior sums to 1
    for (const r of results) {
      const sum = r.runLengthPosteriors.reduce((acc, item) => acc + item.probability, 0)
      expect(sum).toBeCloseTo(1, 10)
    }

    // Verify logGamma reference identities: Gamma(1)=1, Gamma(0.5)=sqrt(pi), Gamma(5)=24
    expect(logGamma(1)).toBeCloseTo(0, 12)
    expect(logGamma(0.5)).toBeCloseTo(0.5 * Math.log(Math.PI), 12)
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 12)
  })
})

describe('information theory, belief updating, bitemporal visibility, and keys', () => {
  it('computes Shannon self-info, length-normalized NLL, and support-checked KL (MATH-022..024)', () => {
    expect(shannonSelfInformation(0.25, 'bits')).toBeCloseTo(2, 12)
    expect(shannonSelfInformation(Math.exp(-3), 'nats')).toBeCloseTo(3, 12)
    expect(() => shannonSelfInformation(0)).toThrow(MemoryMathError)

    expect(lengthNormalizedNll([0.5, 0.25], 'probability', 'bits')).toBeCloseTo(1.5, 12)
    expect(lengthNormalizedNll([-1, -3], 'log_probability', 'nats')).toBeCloseTo(2, 12)
    expect(() => lengthNormalizedNll([])).toThrow(MemoryMathError)

    expect(bayesianSurpriseKl([0.5, 0.5], [0.5, 0.5])).toBeCloseTo(0, 12)
    expect(bayesianSurpriseKl([0.75, 0.25], [0.5, 0.5], 'bits')).toBeCloseTo(
      0.75 * Math.log2(1.5) + 0.25 * Math.log2(0.5),
      12,
    )
    // Support containment violation: posterior[1] > 0 while prior[1] === 0 MUST throw INVALID_SUPPORT
    try {
      bayesianSurpriseKl([0.5, 0.5], [1, 0])
      expect.unreachable('should have thrown INVALID_SUPPORT')
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryMathError)
      expect((error as MemoryMathError).code).toBe('INVALID_SUPPORT')
    }
    // Zero posterior mass where prior is 0 is valid (0 * log(0/0) = 0)
    expect(bayesianSurpriseKl([1, 0], [1, 0])).toBe(0)
  })

  it('computes Bayesian posterior, discounted log-odds, temperature scaling, and Beta-Bernoulli', () => {
    const post = bayesianPosterior(0.2, 0.9, 0.1)
    expect(post.value).toBeCloseTo((0.9 * 0.2) / (0.9 * 0.2 + 0.1 * 0.8), 12)
    expect(() => bayesianPosterior(0.5, 0, 0)).toThrow(MemoryMathError)

    const lo = logOddsUpdate(0, [
      { sourceGroupId: 'grp_tool', likelihoodRatio: 4, discountWeight: 1.0 },
      { sourceGroupId: 'grp_user', likelihoodRatio: 2, discountWeight: 0.5 },
    ])
    const expectedL = Math.log(4) + 0.5 * Math.log(2)
    expect(lo.logOdds.value).toBeCloseTo(expectedL, 12)
    expect(lo.probability.value).toBeCloseTo(1 / (1 + Math.exp(-expectedL)), 12)

    // Duplicate sourceGroupId must be rejected
    expect(() => logOddsUpdate(0, [
      { sourceGroupId: 'dup', likelihoodRatio: 2 },
      { sourceGroupId: 'dup', likelihoodRatio: 2 },
    ])).toThrow(MemoryMathError)

    const scaled = temperatureScaleLogit(2, 2)
    expect(scaled.value).toBeCloseTo(1 / (1 + Math.exp(-1)), 12)

    const beta = betaBernoulliUpdate(1, 1, 3, 1)
    expect(beta.alpha).toBe(4)
    expect(beta.beta).toBe(2)
    expect(beta.mean).toBeCloseTo(4 / 6, 12)
    expect(beta.variance).toBeCloseTo((4 * 2) / (36 * 7), 12)
  })

  it('matches Section 24.3 bitemporal table visibility and SEM-02 acceptance gate', () => {
    const dec1 = Date.UTC(2026, 11, 1, 0, 0)
    const dec5_1500 = Date.UTC(2026, 11, 5, 15, 0)
    const dec5_1501 = Date.UTC(2026, 11, 5, 15, 1)
    const dec5_1502 = Date.UTC(2026, 11, 5, 15, 2)
    const dec6 = Date.UTC(2026, 11, 6, 0, 0)

    const f1r1 = { validFromMs: dec1, validToMs: null, recordedFromMs: dec1, recordedToMs: dec5_1502 }
    const f1r2 = { validFromMs: dec1, validToMs: dec5_1500, recordedFromMs: dec5_1502, recordedToMs: null }
    const f2r1 = { validFromMs: dec5_1500, validToMs: null, recordedFromMs: dec5_1502, recordedToMs: null }

    // Query "what was true at 15:01 under current knowledge (dec6)" -> F2-r1 only!
    expect(isBitemporallyVisible(f1r1, dec5_1501, dec6)).toBe(false)
    expect(isBitemporallyVisible(f1r2, dec5_1501, dec6)).toBe(false)
    expect(isBitemporallyVisible(f2r1, dec5_1501, dec6)).toBe(true)

    // Query "what did the system know at 15:01" -> F1-r1 only! F2-r1 is NOT visible yet!
    expect(isBitemporallyVisible(f1r1, dec5_1501, dec5_1501)).toBe(true)
    expect(isBitemporallyVisible(f1r2, dec5_1501, dec5_1501)).toBe(false)
    expect(isBitemporallyVisible(f2r1, dec5_1501, dec5_1501)).toBe(false)
    expect(isBitemporallyVisible(f2r1, dec5_1501, dec6, false)).toBe(false)

    expect(evaluateCandidateAcceptance({
      schemaValid: true,
      evidenceValid: true,
      scopeValid: true,
      temporalValid: true,
      versionValid: true,
    })).toEqual({ accepted: true, product: 1, failedGates: [] })

    expect(evaluateCandidateAcceptance({
      schemaValid: true,
      evidenceValid: false,
      scopeValid: true,
      temporalValid: true,
      versionValid: false,
    })).toEqual({ accepted: false, product: 0, failedGates: ['evidence', 'version'] })

    const dedup = computeDedupKey('t1', 'slack', 'evt_1')
    const slotA = computeSlotKey('t1', 'project:a', 'proj', 'primary_db', { env: 'staging', tier: 1 })
    const slotB = computeSlotKey('t1', 'project:a', 'proj', 'primary_db', { tier: 1, env: 'staging' })
    expect(slotA).toBe(slotB)
    expect(dedup.length).toBe(64)
    const propPg = computePropositionKey(slotA, 'postgresql', 'positive', 'declared_policy')
    const propSqlite = computePropositionKey(slotA, 'sqlite', 'positive', 'declared_policy')
    expect(propPg).not.toBe(propSqlite)

    const cacheKey = computeModelCacheKey({
      tenantId: 't1',
      taskType: 'fact_calibration',
      modelRevision: 'rev1',
      templateHash: 'tpl1',
      inputHash: 'in1',
      protocolConfig: { temperature: 0.2 },
    })
    expect(cacheKey.length).toBe(64)
    expect(sortIdsDeterministic(['z', 'a', 'B'])).toEqual(['B', 'a', 'z'])
  })
})
