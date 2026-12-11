import { describe, expect, it } from 'vitest'
import {
  MemoryMathError,
  assertFinite,
  assertInRange,
  assertIntegerAtLeast,
  assertNonNegative,
  assertPositive,
  assertProbabilityDistribution,
  canonicalJsonStringify,
  clip,
  clippedLogit,
  compareStringsDeterministic,
  createActivationWeight,
  createExpectedUtility,
  createFactConfidence,
  createLogOdds,
  createLogit,
  createProbability,
  createRetrievalRelevance,
  createSimilarity,
  createSourceTrust,
  errata,
  logSumExp,
  sha256Hex,
  sigmoid,
} from '../src/index.ts'

describe('quantities and numerical guards', () => {
  it('constructs distinct tagged quantities without conflating scales', () => {
    const prob = createProbability(0.75, 'recall_success', true)
    const logit = createLogit(-4.2, 'reranker')
    const sim = createSimilarity(-0.25, 'cosine')
    const lateSim = createSimilarity(18.5, 'late_interaction')
    const act = createActivationWeight(0.9, 'fsrs-6-rust-5.2.0')
    const trust = createSourceTrust(0.8, 'tool_observation')
    const util = createExpectedUtility(-0.4, 'deploy_service', '[-1,1]')
    const relBm25 = createRetrievalRelevance(12.3, 'bm25', 'bm25_nonnegative')
    const relSig = createRetrievalRelevance(0.65, 'reranker', 'reranker_sigmoid_proxy')
    const relLogit = createRetrievalRelevance(-2.1, 'reranker', 'reranker_signed_logit')
    const uncalConf = createFactConfidence(null, false)
    const calConf = createFactConfidence(0.88, true, 'temp_scaling_v1')
    const lo = createLogOdds(1.2, 'fact_db_02')

    expect(prob.kind).toBe('probability')
    expect(logit.kind).toBe('logit')
    expect(sim.kind).toBe('similarity')
    expect(lateSim.value).toBe(18.5)
    expect(act.kind).toBe('activation_weight')
    expect(trust.kind).toBe('source_trust')
    expect(util.kind).toBe('expected_utility')
    expect(util.value).toBeLessThan(0)
    expect(relBm25.scale).toBe('bm25_nonnegative')
    expect(relSig.scale).toBe('reranker_sigmoid_proxy')
    expect(relLogit.value).toBe(-2.1)
    expect(uncalConf.value).toBeNull()
    expect(calConf.calibrationProtocol).toBe('temp_scaling_v1')
    expect(lo.kind).toBe('log_odds')
  })

  it('rejects NaN, Infinity, and out-of-domain values across constructors and validators', () => {
    expect(() => assertFinite(Number.NaN, 'x')).toThrow(MemoryMathError)
    expect(() => assertFinite(Number.POSITIVE_INFINITY, 'x')).toThrow(MemoryMathError)
    expect(() => assertInRange(1.1, 0, 1, 'p')).toThrow(MemoryMathError)
    expect(() => assertPositive(0, 's')).toThrow(MemoryMathError)
    expect(() => assertNonNegative(-0.01, 'd')).toThrow(MemoryMathError)
    expect(() => assertIntegerAtLeast(1.5, 1, 'k')).toThrow(MemoryMathError)
    expect(() => createProbability(1.2, 'e', false)).toThrow(MemoryMathError)
    expect(() => createSimilarity(1.01, 'cosine')).toThrow(MemoryMathError)
    expect(() => createRetrievalRelevance(-1, 'bm25', 'bm25_nonnegative')).toThrow(MemoryMathError)
    expect(() => createFactConfidence(null, true)).toThrow(MemoryMathError)
    expect(() => clip(0.5, 2, 1)).toThrow(MemoryMathError)
    expect(() => clippedLogit(0.5, 0)).toThrow(MemoryMathError)
    expect(() => clippedLogit(0.5, 0.5)).toThrow(MemoryMathError)
    expect(() => assertProbabilityDistribution([], 'empty')).toThrow(MemoryMathError)
    expect(() => assertProbabilityDistribution([0.4, 0.4], 'badSum')).toThrow(MemoryMathError)
  })

  it('computes stable sigmoid, clippedLogit, logSumExp, canonicalJson, and sha256', () => {
    expect(sigmoid(0)).toBe(0.5)
    expect(sigmoid(1000)).toBe(1)
    expect(sigmoid(-1000)).toBe(0)
    expect(clippedLogit(0.5)).toBeCloseTo(0, 12)
    expect(clippedLogit(1, 1e-6)).toBeCloseTo(Math.log((1 - 1e-6) / 1e-6), 10)
    expect(clippedLogit(0, 1e-6)).toBeCloseTo(-Math.log((1 - 1e-6) / 1e-6), 10)

    expect(logSumExp([-1000, -1000])).toBeCloseTo(-1000 + Math.LN2, 12)
    expect(logSumExp([-Infinity, -Infinity])).toBe(-Infinity)
    expect(logSumExp([-Infinity, 0])).toBeCloseTo(0, 12)
    expect(() => logSumExp([])).toThrow(MemoryMathError)
    expect(() => logSumExp([Number.POSITIVE_INFINITY])).toThrow(MemoryMathError)
    expect(() => logSumExp([Number.NaN])).toThrow(MemoryMathError)

    expect(compareStringsDeterministic('a', 'b')).toBe(-1)
    expect(compareStringsDeterministic('b', 'a')).toBe(1)
    expect(compareStringsDeterministic('a', 'a')).toBe(0)

    expect(canonicalJsonStringify({ b: 1, a: [true, false, null, -0, 'x'], u: undefined })).toBe('{"a":[true,false,null,0,"x"],"b":1}')
    expect(() => canonicalJsonStringify(Symbol('bad'))).toThrow(MemoryMathError)
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('errata and historical FSRS curves (MATH-033, MATH-034)', () => {
  const erratumGuard = { purpose: 'erratum_verification', productionRanking: false } as const
  const histGuard = { purpose: 'historical_comparison', productionRanking: false } as const

  it('demonstrates R_note(S, S) ~= 0.948683 != 0.9 while R_4(S, S) = R_4.5(S, S) = 0.9', () => {
    const rNote = errata.erratumManuscriptForgettingCurve(7, 7, erratumGuard)
    expect(rNote).toBeCloseTo(Math.sqrt(0.9), 12)
    expect(rNote).toBeCloseTo(0.9486832980505138, 12)
    expect(Math.abs(rNote - 0.9)).toBeGreaterThan(0.048)

    expect(errata.historicalFsrs4ForgettingCurve(7, 7, histGuard)).toBeCloseTo(0.9, 12)
    expect(errata.historicalFsrs45ForgettingCurve(7, 7, histGuard)).toBeCloseTo(0.9, 12)
    expect(errata.historicalFsrs4ForgettingCurve(0, 7, histGuard)).toBe(1)
    expect(errata.historicalFsrs45ForgettingCurve(0, 7, histGuard)).toBe(1)
  })

  it('blocks erratum and historical curves from entering production ranking at runtime', () => {
    const blockedArgs: readonly object[] = [
      { purpose: 'erratum_verification', productionRanking: true },
      { purpose: 'production_ranking', productionRanking: false },
    ]
    for (const badGuard of blockedArgs) {
      expect(() => {
        Reflect.apply(errata.erratumManuscriptForgettingCurve, undefined, [7, 7, badGuard])
      }).toThrow(MemoryMathError)
      try {
        Reflect.apply(errata.historicalFsrs4ForgettingCurve, undefined, [7, 7, badGuard])
        expect.unreachable('should have thrown ERRATUM_BLOCKED_IN_PRODUCTION')
      } catch (error) {
        expect(error).toBeInstanceOf(MemoryMathError)
        if (error instanceof MemoryMathError) {
          expect(error.code).toBe('ERRATUM_BLOCKED_IN_PRODUCTION')
        }
      }
      expect(() => {
        Reflect.apply(errata.historicalFsrs45ForgettingCurve, undefined, [7, 7, badGuard])
      }).toThrow(MemoryMathError)
    }
    expect(() => {
      Reflect.apply(errata.erratumManuscriptForgettingCurve, undefined, [7, 7])
    }).toThrow(MemoryMathError)
  })
})
