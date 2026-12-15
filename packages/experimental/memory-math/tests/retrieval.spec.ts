import { describe, expect, it } from 'vitest'
import {
  MemoryMathError,
  RRF_PROFILE_EVIDENCE_BALANCED,
  RRF_PROFILE_HANDWRITTEN_BASELINE,
  RRF_PROFILE_PLASTMEM_PINNED,
  applyFsrsActivationGate,
  authorizedSubgraphPpr,
  bm25Idf,
  bm25Score,
  checkModelRequestBudget,
  compressionProxyLoss,
  computeMemoryTokenBudget,
  cosineSimilarity,
  createActivationWeight,
  createRetrievalRelevance,
  evaluateCoverageUtility,
  evaluateRetrievalStop,
  l2Norm,
  lateInteractionScore,
  mrlTruncateAndNormalize,
  multiFeatureRankScore,
  normalizeVector,
  reciprocalRankFusion,
  rerankerSigmoid,
  rerankerYesNoLogitDiff,
  scoreReciprocalRanks,
  selectBudgetedCoverageGreedy,
  selectMmr,
  unitDotAndSquaredDistance,
} from '../src/index.ts'

describe('retrieval scoring, RRF, and FSRS activation gate (B-06, MATH-050..053, EX-01..02)', () => {
  it('computes positive-IDF BM25 and vector operations with degenerate guards', () => {
    expect(bm25Idf(100, 10)).toBeCloseTo(Math.log(1 + (100 - 10 + 0.5) / 10.5), 12)
    expect(() => bm25Idf(10, 11)).toThrow(MemoryMathError)

    const score = bm25Score(
      ['postgres', 'migration', 'postgres'],
      { postgres: 2, migration: 1 },
      20,
      25,
      100,
      { postgres: 10, migration: 5 },
      { k1: 1.2, b: 0.75 },
    )
    expect(score.kind).toBe('retrieval_relevance')
    expect(score.scale).toBe('bm25_nonnegative')
    expect(score.value).toBeGreaterThan(0)

    const u = normalizeVector([3, 4])
    expect(l2Norm(u)).toBeCloseTo(1, 12)
    expect(cosineSimilarity([3, 4], [6, 8]).value).toBeCloseTo(1, 12)
    expect(() => normalizeVector([0, 0, 0])).toThrow(MemoryMathError)
    expect(() => cosineSimilarity([1, Number.NaN], [1, 0])).toThrow(MemoryMathError)

    const v = normalizeVector([0, 1])
    const unitRes = unitDotAndSquaredDistance(u, v)
    expect(unitRes.similarity.value).toBeCloseTo(0.8, 12)
    expect(unitRes.squaredL2Distance).toBeCloseTo(2 - 2 * 0.8, 12)
    expect(() => unitDotAndSquaredDistance([3, 4], v)).toThrow(MemoryMathError)

    const mrl = mrlTruncateAndNormalize([3, 4, 10, 20], 2)
    expect(mrl).toHaveLength(2)
    expect(mrl[0]).toBeCloseTo(0.6, 12)
    expect(mrl[1]).toBeCloseTo(0.8, 12)
    expect(() => mrlTruncateAndNormalize([0, 0, 5], 2)).toThrow(MemoryMathError)
  })

  it('reproduces Section 24.4 exact RRF and FSRS rank-reversal numbers (EX-01, EX-02)', () => {
    const fused60 = reciprocalRankFusion(
      [
        { channel: 'bm25', candidates: [{ id: 'A', rank: 1 }, { id: 'B', rank: 15 }] },
        { channel: 'dense', candidates: [{ id: 'A', rank: 1 }, { id: 'B', rank: 18 }] },
      ],
      RRF_PROFILE_HANDWRITTEN_BASELINE,
    )
    expect(fused60[0]?.id).toBe('A')
    expect(fused60[0]?.score.value).toBeCloseTo(2 / 61, 12)
    expect(fused60[0]?.score.value).toBeCloseTo(0.032787, 6)
    expect(fused60[1]?.id).toBe('B')
    expect(fused60[1]?.score.value).toBeCloseTo(1 / 75 + 1 / 78, 12)
    expect(fused60[1]?.score.value).toBeCloseTo(0.026154, 6)
    expect(scoreReciprocalRanks([
      { rank: 15, weight: 1 }, { rank: 18, weight: 1 },
    ], RRF_PROFILE_HANDWRITTEN_BASELINE.k)).toBe(fused60[1]?.score.value)

    // Raw FSRS multiplication (epsilon=0, gamma=1) reverses A and B
    const gatedA = applyFsrsActivationGate(fused60[0]!.score, createActivationWeight(0.25, 'fsrs-6'), { epsilon: 0, gamma: 1 })
    const gatedB = applyFsrsActivationGate(fused60[1]!.score, createActivationWeight(0.95, 'fsrs-6'), { epsilon: 0, gamma: 1 })
    expect(gatedA.gatedScore).toBeCloseTo(0.008197, 6)
    expect(gatedB.gatedScore).toBeCloseTo(0.024846, 6)
    expect(gatedA.gatedScore).toBeLessThan(gatedB.gatedScore)

    // Floored gate (epsilon=0.4, gamma=0.25) preserves A > B
    const flooredA = applyFsrsActivationGate(fused60[0]!.score, 0.25, { epsilon: 0.4, gamma: 0.25 })
    const flooredB = applyFsrsActivationGate(fused60[1]!.score, 0.95, { epsilon: 0.4, gamma: 0.25 })
    expect(flooredA.gatedScore).toBeGreaterThan(flooredB.gatedScore)

    // Explicit k=30 Plast-Mem profile differs numerically from k=60
    const fused30 = reciprocalRankFusion(
      [
        { channel: 'bm25', candidates: [{ id: 'A', rank: 1 }] },
        { channel: 'dense', candidates: [{ id: 'A', rank: 1 }] },
      ],
      RRF_PROFILE_PLASTMEM_PINNED,
    )
    expect(RRF_PROFILE_EVIDENCE_BALANCED.k).toBe(60)
    expect(fused30[0]?.score.value).toBeCloseTo(2 / 31, 12)

    // Deterministic ID tie-breaking on equal scores
    const tied = reciprocalRankFusion(
      [
        { channel: 'bm25', candidates: [{ id: 'z_id', rank: 1 }, { id: 'a_id', rank: 2 }] },
        { channel: 'dense', candidates: [{ id: 'a_id', rank: 1 }, { id: 'z_id', rank: 2 }] },
      ],
      RRF_PROFILE_HANDWRITTEN_BASELINE,
    )
    expect(tied.map(c => c.id)).toEqual(['a_id', 'z_id'])

    // Rejects 0-based rank and duplicate candidate within same channel
    expect(() => reciprocalRankFusion(
      [{ channel: 'bm25', candidates: [{ id: 'A', rank: 0 }] }],
      RRF_PROFILE_HANDWRITTEN_BASELINE,
    )).toThrow(MemoryMathError)
    expect(() => reciprocalRankFusion(
      [{ channel: 'bm25', candidates: [{ id: 'A', rank: 1 }, { id: 'A', rank: 2 }] }],
      RRF_PROFILE_HANDWRITTEN_BASELINE,
    )).toThrow(MemoryMathError)
  })

  it('guards activation gate against negative scores, signed logits, and 0^0 ambiguity', () => {
    // gamma === 0 defines multiplier = 1 even when epsilon === 0 and R === 0
    expect(applyFsrsActivationGate(0.5, 0, { epsilon: 0, gamma: 0 })).toEqual({
      gatedScore: 0.5,
      gateMultiplier: 1,
    })

    // Reject negative raw scores
    try {
      applyFsrsActivationGate(-1.5, 0.5, { epsilon: 0.2, gamma: 1 })
      expect.unreachable('should reject negative base score')
    } catch (error) {
      expect(error).toBeInstanceOf(MemoryMathError)
      expect((error as MemoryMathError).code).toBe('NEGATIVE_SCORE_FOR_ACTIVATION_GATE')
    }

    // Reject signed reranker logit scale even if positive
    const signedLogit = createRetrievalRelevance(2.3, 'qwen3_reranker', 'reranker_signed_logit')
    expect(() => applyFsrsActivationGate(signedLogit, 0.8, { epsilon: 0.2, gamma: 1 })).toThrow(MemoryMathError)
  })

  it('computes cross-encoder sigmoid, yes/no logit diff, late interaction, and multi-feature rank score', () => {
    const sig = rerankerSigmoid(1.5)
    expect(sig.proxyRelevance.value).toBeCloseTo(1 / (1 + Math.exp(-1.5)), 12)

    const yn = rerankerYesNoLogitDiff(4.2, 1.2)
    expect(yn.logitDiff.value).toBeCloseTo(3.0, 12)
    expect(yn.proxyRelevance.value).toBeCloseTo(1 / (1 + Math.exp(-3.0)), 12)

    const late = lateInteractionScore(
      [[1, 0], [0, 1]],
      [[0.5, 0.5], [0.9, 0.1], [0.2, 0.8]],
    )
    expect(late.metric).toBe('late_interaction')
    expect(late.value).toBeCloseTo(0.9 + 0.8, 12)

    const mf = multiFeatureRankScore(
      { normalizedRerankScore: 0.8, utilityEstimate: 0.5, evidenceFeature: 0.9, normalizedCost: 0.2 },
      { rerankWeight: 1.0, utilityWeight: 0.4, evidenceWeight: 0.3, costWeight: 0.5 },
    )
    expect(mf.value).toBeCloseTo(0.8 + 0.2 + 0.27 - 0.1, 12)
  })
})

describe('Authorized Subgraph PPR, stopping, budgets, MMR, and coverage (MATH-055..061, CTX-01..02)', () => {
  it('converges to exact steady-state PPR with dangling-node return and enforces auth/contradicts guards', () => {
    // 3-node graph: A -> B (1), B -> C (1), C is dangling (returns mass to v_q = [1, 0, 0])
    // Exact fixed point for alpha = 0.5, v_q = [1, 0, 0]:
    // r_B = 0.5 * r_A, r_C = 0.5 * r_B = 0.25 * r_A
    // r_A + r_B + r_C = 1 => 1.75 * r_A = 1 => r_A = 4/7, r_B = 2/7, r_C = 1/7
    const nodes = [
      { id: 'A', authorized: true },
      { id: 'B', authorized: true },
      { id: 'C', authorized: true },
    ]
    const edges = [
      { from: 'A', to: 'B', weight: 2, relation: 'supports' as const, authorized: true },
      { from: 'B', to: 'C', weight: 3, relation: 'derived_from' as const, authorized: true },
    ]
    const res = authorizedSubgraphPpr(nodes, edges, { A: 1 }, {
      alpha: 0.5,
      mode: 'converged',
      toleranceL1: 1e-12,
      maxIterations: 500,
    })

    expect(res.convergenceStatus).toBe('converged')
    expect(res.totalMass).toBeCloseTo(1, 12)
    const byId = new Map(res.ranks.map(r => [r.id, r.probability]))
    expect(byId.get('A')).toBeCloseTo(4 / 7, 10)
    expect(byId.get('B')).toBeCloseTo(2 / 7, 10)
    expect(byId.get('C')).toBeCloseTo(1 / 7, 10)

    // Truncated approx mode explicitly tags truncated_approx
    const approx = authorizedSubgraphPpr(nodes, edges, { A: 1 }, {
      alpha: 0.5,
      mode: 'truncated_approx',
      maxIterations: 2,
    })
    expect(approx.convergenceStatus).toBe('truncated_approx')
    expect(approx.iterations).toBe(2)
    expect(approx.totalMass).toBeCloseTo(1, 12)

    // Rejects unauthorized node, unauthorized edge, and contradicts edge
    expect(() => authorizedSubgraphPpr(
      [{ id: 'A', authorized: true }, { id: 'B', authorized: false }],
      [],
      { A: 1 },
      { alpha: 0.5, mode: 'converged', maxIterations: 10 },
    )).toThrow(MemoryMathError)
    expect(() => authorizedSubgraphPpr(
      nodes,
      [{ from: 'A', to: 'B', weight: 1, relation: 'contradicts', authorized: true }],
      { A: 1 },
      { alpha: 0.5, mode: 'converged', maxIterations: 10 },
    )).toThrow(MemoryMathError)
  })

  it.each([Number.MIN_VALUE, 1, Number.MAX_VALUE])('preserves the same walk for edge weights scaled by %s', (weight) => {
    const result = authorizedSubgraphPpr(
      [{ id: 'A', authorized: true }, { id: 'B', authorized: true }],
      [
        { from: 'A', to: 'A', weight, relation: 'supports', authorized: true },
        { from: 'A', to: 'B', weight, relation: 'supports', authorized: true },
      ],
      { A: 0.9999995 },
      { alpha: 0.75, mode: 'converged', toleranceL1: 1e-13, maxIterations: 100 },
    )

    // B returns to the seed, so p(B) = (0.75 / 2) * (1 - p(B)).
    expect(result.convergenceStatus).toBe('converged')
    expect(result.totalMass).toBeCloseTo(1, 12)
    expect(result.ranks.map(rank => rank.id)).toEqual(['A', 'B'])
    expect(result.ranks[0]?.probability).toBeCloseTo(8 / 11, 12)
    expect(result.ranks[1]?.probability).toBeCloseTo(3 / 11, 12)
  })

  it('evaluates multi-dimensional retrieval stopping and token budgets without conflating units', () => {
    expect(evaluateRetrievalStop({
      unresolvedGapCount: 2,
      remainingTokens: 500,
      remainingSeconds: 1.2,
      remainingCalls: 2,
      round: 1,
      maxRounds: 3,
      stallRounds: 0,
      maxStallRounds: 2,
    })).toEqual({ stop: false, reasons: [] })

    expect(evaluateRetrievalStop({
      unresolvedGapCount: 0,
      remainingTokens: 0,
      remainingSeconds: 1.0,
      remainingCalls: 1,
      round: 3,
      maxRounds: 3,
      stallRounds: 2,
      maxStallRounds: 2,
    })).toEqual({
      stop: true,
      reasons: ['gaps_resolved', 'tokens_exhausted', 'max_rounds_reached', 'stall_limit_reached'],
    })

    const budgetOk = computeMemoryTokenBudget({
      contextLimitTokens: 8192,
      systemTokens: 500,
      userTokens: 300,
      toolTokens: 400,
      recentTokens: 800,
      outputReserveTokens: 2048,
      marginTokens: 144,
    })
    expect(budgetOk).toEqual({ memoryBudgetTokens: 4000, deficitTokens: 0, feasible: true })

    const budgetNeg = computeMemoryTokenBudget({
      contextLimitTokens: 4096,
      systemTokens: 2000,
      userTokens: 1000,
      toolTokens: 500,
      recentTokens: 500,
      outputReserveTokens: 1000,
      marginTokens: 0,
    })
    expect(budgetNeg).toEqual({ memoryBudgetTokens: -904, deficitTokens: 904, feasible: false })

    // Spec Section 9.5.4 example: L_serve=8192, reserve=2048 => max input sum 6144
    expect(checkModelRequestBudget({
      systemTokens: 1000,
      inputTokens: 3000,
      priorTokens: 2000,
      schemaTokens: 144,
      reserveTokens: 2048,
      serveLimitTokens: 8192,
    })).toEqual({ totalRequiredTokens: 8192, remainingHeadroomTokens: 0, fits: true })

    expect(compressionProxyLoss(200, 1, 2, { tokenWeight: 0.01, omissionWeight: 5, unsupportedWeight: 10 })).toBeCloseTo(27, 12)
  })

  it('selects diverse items via MMR and annotates coverage submodular guarantees accurately', () => {
    const simTable: Record<string, number> = {
      'd1|d2': 0.95,
      'd2|d1': 0.95,
      'd1|d3': 0.1,
      'd3|d1': 0.1,
      'd2|d3': 0.1,
      'd3|d2': 0.1,
    }
    const mmr = selectMmr(
      [
        { id: 'd1', relevance: 0.9, renderedTokens: 100 },
        { id: 'd2', relevance: 0.88, renderedTokens: 100 },
        { id: 'd3', relevance: 0.75, renderedTokens: 100 },
      ],
      (a, b) => simTable[`${a}|${b}`] ?? 0,
      { lambda: 0.5, maxItems: 2, maxTokens: 250 },
    )
    expect(mmr.map(m => m.id)).toEqual(['d1', 'd3'])
    expect(mmr[0]?.maxRedundancy).toBe(0)

    const reqs = [
      { slotId: 'db', weight: 2 },
      { slotId: 'reason', weight: 1 },
    ]
    expect(evaluateCoverageUtility([], reqs).utility).toBe(0)

    const uniformRes = selectBudgetedCoverageGreedy(
      [
        { id: 'c1', renderedTokens: 100, slotCoverage: { db: 1.0, reason: 0.0 } },
        { id: 'c2', renderedTokens: 100, slotCoverage: { db: 0.9, reason: 0.0 } },
        { id: 'c3', renderedTokens: 100, slotCoverage: { db: 0.0, reason: 1.0 } },
      ],
      reqs,
      200,
    )
    expect(uniformRes.selectedIds).toEqual(['c1', 'c3'])
    expect(uniformRes.utility).toBeCloseTo(3.0, 12)
    expect(uniformRes.theoreticalGuarantee).toBe('monotone_submodular_cardinality_1_minus_1_over_e')

    // Non-uniform knapsack where single big item beats greedy density pick via best-of-two safeguard
    const knapsackRes = selectBudgetedCoverageGreedy(
      [
        { id: 'small', renderedTokens: 10, slotCoverage: { db: 0.15 } },
        { id: 'big', renderedTokens: 100, slotCoverage: { db: 1.0 } },
      ],
      [{ slotId: 'db', weight: 1 }],
      100,
      { useBestOfSingleAndGreedy: true },
    )
    expect(knapsackRes.selectedIds).toEqual(['big'])
    expect(knapsackRes.theoreticalGuarantee).toBe('monotone_submodular_knapsack_best_of_two')

    // Redundancy penalty removes classic submodular guarantee
    const redRes = selectBudgetedCoverageGreedy(
      [
        { id: 'm1', renderedTokens: 50, slotCoverage: { db: 1.0 }, mandatory: true },
        { id: 'm_too_big', renderedTokens: 200, slotCoverage: { reason: 1.0 }, mandatory: true },
        { id: 'o1', renderedTokens: 40, slotCoverage: { reason: 0.8 } },
      ],
      reqs,
      100,
      { redundancyWeightLambda: 0.2, redundancyFn: ids => Math.max(0, ids.length - 1) },
    )
    expect(redRes.selectedIds).toEqual(['m1', 'o1'])
    expect(redRes.unplacedMandatoryIds).toEqual(['m_too_big'])
    expect(redRes.theoreticalGuarantee).toBe('auditable_heuristic_no_submodular_guarantee')
  })
})
