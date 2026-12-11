/**
 * Thin JSON stdin/stdout evaluation bridge allowing the independent Python
 * high-precision oracle (`verify_math_oracles.py`) to execute functions from
 * `@moonweaveai/orsus-experimental-memory-math` directly without generating
 * expected values inside TypeScript.
 */

import { readFileSync } from 'node:fs'
import {
  BocpdDetector,
  MemoryMathError,
  RRF_PROFILE_HANDWRITTEN_BASELINE,
  RRF_PROFILE_PLASTMEM_PINNED,
  SECONDS_PER_DAY,
  applyFsrsActivationGate,
  authorizedSubgraphPpr,
  bayesianPosterior,
  bayesianSurpriseKl,
  betaBernoulliUpdate,
  binaryNll,
  bm25Idf,
  bm25Score,
  boundaryScore,
  brierScore,
  checkModelRequestBudget,
  compareChronologicalSupersession,
  compressionProxyLoss,
  computeMemoryTokenBudget,
  cosineSimilarity,
  createExpectedUtility,
  createGapCoverage,
  createNormalInverseGammaPredictiveModel,
  createProbability,
  createSimilarity,
  dcgAtK,
  denseVectorStorageBytes,
  discreteValueOfInformation,
  doublyRobustEstimate,
  errata,
  evaluateCoverageUtility,
  evaluateEvidenceGapCoverage,
  evaluateMemR3RoundProgress,
  evaluateMemR3Stop,
  exactShapleyValues,
  expectedCalibrationError,
  factPrecisionRecall,
  fuseMultiLayerRrf,
  fsrs6ApplyExperimentalSurpriseBoost,
  fsrs6CalibrationWeightedLogLoss,
  fsrs6Factor,
  fsrs6InitialState,
  fsrs6NextDifficulty,
  fsrs6ParameterFingerprint,
  fsrs6ReplayFromCheckpoint,
  fsrs6Retrievability,
  fsrs6RetrievabilityDerivatives,
  fsrs6StabilityAfterFailure,
  fsrs6StabilityAfterFailureRaw,
  fsrs6StabilityAfterSuccess,
  fsrs6StabilityShortTerm,
  fsrs6Step,
  fsrs6TargetInterval,
  fsrs6UnclippedInitDifficulty,
  fsrs7ForgettingCurve,
  fsrs7InitialState,
  fsrs7ParameterFingerprint,
  fsrs7ReplayHistory,
  fsrs7Step,
  fsrs7TargetInterval,
  gpuWeightMemoryLowerBound,
  ipsEstimate,
  isBitemporallyVisible,
  isRecordVisibleAtAsOf,
  jitteredExponentialBackoffMs,
  kvCacheMemoryBytes,
  lateInteractionScore,
  leaveOneOutContribution,
  lengthNormalizedNll,
  littlesLaw,
  logOddsUpdate,
  meanReciprocalRank,
  modelTaskAverageCost,
  mrlTruncateAndNormalize,
  multiFeatureRankScore,
  ndcgAtK,
  noveltyFromCosineSimilarity,
  orderChronologicalTimeline,
  pomdpBeliefUpdate,
  readCriticalPathLatencyMs,
  recallAtK,
  reciprocalRankFusion,
  replayPriorityScore,
  rerankerYesNoLogitDiff,
  resolveChronologicalOrderSpec,
  resolveChronologicalTimelineSpec,
  resolveMemR3ControllerSpec,
  resolveMultiLayerRrfSpec,
  resolveWritePolicySalienceSpec,
  scoreWriteSalience,
  selectBudgetedCoverageGreedy,
  selectMmr,
  selectOptimalModel,
  selectiveCoverageAndRisk,
  shannonSelfInformation,
  temperatureScaleLogit,
  topicDistance,
  updateUtilityEma,
} from '../../packages/experimental/memory-math/src/index.ts'

function captureErrorCode(fn: () => void): string | null {
  try {
    fn()
    return null
  } catch (err) {
    if (err instanceof MemoryMathError) return err.code
    return err instanceof Error ? err.message : String(err)
  }
}

const rawInput = readFileSync(0, 'utf8').trim()
const payload = rawInput.length > 0 ? JSON.parse(rawInput) as Record<string, unknown> : {}

const t0 = Date.UTC(2026, 11, 1, 0, 0, 0)
const dayMs = SECONDS_PER_DAY * 1000
const erratumGuard = { purpose: 'erratum_verification', productionRanking: false } as const
const histGuard = { purpose: 'historical_comparison', productionRanking: false } as const

// 1. FSRS-6 checks (including Section 8.7 & cross-library same-day & cap)
const fsrs6InitGood = fsrs6InitialState(3, t0)
const fsrs6Base = {
  stabilityDays: 7,
  difficulty: 5,
  lastReviewedAtMs: t0,
  version: 1,
  parameterFingerprint: fsrs6ParameterFingerprint(),
  reviewKind: 'probe_review' as const,
}
const fsrs6Good7 = fsrs6Step(fsrs6Base, 3, t0 + 7 * dayMs)
const fsrs6Again7 = fsrs6Step(fsrs6Base, 1, t0 + 7 * dayMs)
const fsrs6Hard7 = fsrs6Step(fsrs6Base, 2, t0 + 7 * dayMs)
const fsrs6Easy7 = fsrs6Step(fsrs6Base, 4, t0 + 7 * dayMs)
const fsrs6Derivs = fsrs6RetrievabilityDerivatives(5.5, 12.3)

// 2. FSRS-7 multi-step trace + bisection
const fsrs7Init = fsrs7InitialState(3, t0)
const fsrs7Curve0 = fsrs7ForgettingCurve(0, fsrs7Init)
const fsrs7Curve35 = fsrs7ForgettingCurve(3.5, fsrs7Init)
const fsrs7S2 = fsrs7Step(fsrs7Init, 3, 3.5, t0 + 3.5 * dayMs)
const fsrs7S3Lapse = fsrs7Step(fsrs7S2, 1, 10.25, t0 + 13.75 * dayMs)
const fsrs7S4Hard = fsrs7Step(fsrs7S3Lapse, 2, 1.5, t0 + 15.25 * dayMs)
const fsrs7Interval90 = fsrs7TargetInterval(0.9, fsrs7S2)
const fsrs7Interval80 = fsrs7TargetInterval(0.8, fsrs7S2)
const fsrs7Replayed = fsrs7ReplayHistory([
  { deltaDays: 0, rating: 3, reviewedAtMs: t0 },
  { deltaDays: 3.5, rating: 3, reviewedAtMs: t0 + 3.5 * dayMs },
  { deltaDays: 10.25, rating: 1, reviewedAtMs: t0 + 13.75 * dayMs },
  { deltaDays: 1.5, rating: 2, reviewedAtMs: t0 + 15.25 * dayMs },
])

// 3. BOCPD step-change trace
const bocpdSeq = Array.isArray(payload.bocpdSeq)
  ? payload.bocpdSeq.map(Number)
  : [
      0.05, -0.02, 0.03, -0.04, 0.01, -0.01, 0.02, -0.03, 0.04, -0.02,
      0.01, 0.0, -0.01, 0.03, -0.02,
      12.1, 11.9, 12.05, 11.95, 12.02,
    ]
const bocpdModel = createNormalInverseGammaPredictiveModel({
  mu0: [0],
  kappa0: 0.1,
  alpha0: 1.0,
  beta0: 1.0,
})
const bocpd = new BocpdDetector(bocpdModel, {
  hazard: () => 0.05,
  maxRunLength: 64,
  minPosteriorMass: 1e-12,
})
const bocpdTrace = bocpdSeq.map((x) => {
  const step = bocpd.step([x])
  return {
    stepIndex: step.stepIndex,
    cpProb: step.changepointProbability.value,
    mapRunLength: step.mapRunLength,
    expectedRunLength: step.expectedRunLength,
  }
})

// 4. Retrieval + Section 24.4 + PPR
const rrf60 = reciprocalRankFusion(
  [
    { channel: 'bm25', candidates: [{ id: 'A', rank: 1 }, { id: 'B', rank: 15 }] },
    { channel: 'dense', candidates: [{ id: 'A', rank: 1 }, { id: 'B', rank: 18 }] },
  ],
  RRF_PROFILE_HANDWRITTEN_BASELINE,
)
const rrf30 = reciprocalRankFusion(
  [
    { channel: 'bm25', candidates: [{ id: 'A', rank: 1 }, { id: 'B', rank: 15 }] },
    { channel: 'dense', candidates: [{ id: 'A', rank: 1 }, { id: 'B', rank: 18 }] },
  ],
  RRF_PROFILE_PLASTMEM_PINNED,
)
const exGateA = applyFsrsActivationGate(rrf60[0]!.score, 0.25, { epsilon: 0, gamma: 1 })
const exGateB = applyFsrsActivationGate(rrf60[1]!.score, 0.95, { epsilon: 0, gamma: 1 })
const exFloorA = applyFsrsActivationGate(rrf60[0]!.score, 0.25, { epsilon: 0.4, gamma: 0.25 })
const exFloorB = applyFsrsActivationGate(rrf60[1]!.score, 0.95, { epsilon: 0.4, gamma: 0.25 })

// 4-node graph with dangling node D returning mass to v_q
const pprNodes = [
  { id: 'n0', authorized: true },
  { id: 'n1', authorized: true },
  { id: 'n2', authorized: true },
  { id: 'n3', authorized: true },
]
const pprEdges = [
  { from: 'n0', to: 'n1', weight: 2, relation: 'supports' as const, authorized: true },
  { from: 'n0', to: 'n2', weight: 1, relation: 'mentions' as const, authorized: true },
  { from: 'n1', to: 'n2', weight: 1, relation: 'derived_from' as const, authorized: true },
  { from: 'n1', to: 'n3', weight: 3, relation: 'supports' as const, authorized: true },
  { from: 'n2', to: 'n0', weight: 1, relation: 'related_to' as const, authorized: true },
]
const pprConverged = authorizedSubgraphPpr(pprNodes, pprEdges, { n0: 0.7, n1: 0.3 }, {
  alpha: 0.65,
  mode: 'converged',
  toleranceL1: 1e-13,
  maxIterations: 1000,
})
const pprTruncated = authorizedSubgraphPpr(pprNodes, pprEdges, { n0: 0.7, n1: 0.3 }, {
  alpha: 0.65,
  mode: 'truncated_approx',
  maxIterations: 3,
})

// 5. Attribution, POMDP, VOI, IPS/DR, Eval, Ops
const shapleyGame = (subset: readonly string[]): number => {
  const s = new Set(subset)
  let val = 0
  if (s.has('m1') && s.has('m2')) val += 1.2
  if (s.has('m2') && s.has('m3')) val += 0.6
  if (s.has('m1')) val += 0.3
  if (s.has('m3')) val += 0.4
  if (s.has('m1') && s.has('m2') && s.has('m3')) val += 0.5
  return val
}
const shapleyExact = exactShapleyValues(['m1', 'm2', 'm3'], shapleyGame)

const pomdpRes = pomdpBeliefUpdate(
  [0.3, 0.5, 0.2],
  [
    [0.7, 0.2, 0.1],
    [0.1, 0.6, 0.3],
    [0.2, 0.3, 0.5],
  ],
  [0.8, 0.25, 0.4],
)

const voiRes = discreteValueOfInformation(
  [0.4, 0.6],
  [
    [12, -2],
    [-4, 10],
    [3, 3],
  ],
  [
    [0.85, 0.15],
    [0.15, 0.85],
  ],
  0.75,
)

const ipsRes = ipsEstimate([
  { targetPolicyProb: 0.7, behaviorPropensity: 0.35, reward: 1.2 },
  { targetPolicyProb: 0.2, behaviorPropensity: 0.5, reward: -0.4 },
  { targetPolicyProb: 0.9, behaviorPropensity: 0.45, reward: 0.8 },
])
const ipsClipped = ipsEstimate(
  [
    { targetPolicyProb: 0.9, behaviorPropensity: 0.1, reward: 2.0 },
    { targetPolicyProb: 0.5, behaviorPropensity: 0.5, reward: 1.0 },
  ],
  { clipMaxWeight: 4.0 },
)
const drRes = doublyRobustEstimate([
  { targetPolicyProb: 0.7, behaviorPropensity: 0.35, reward: 1.2, predictedRewardChosen: 1.0, directMethodValue: 0.85 },
  { targetPolicyProb: 0.2, behaviorPropensity: 0.5, reward: -0.4, predictedRewardChosen: 0.1, directMethodValue: 0.6 },
  { targetPolicyProb: 0.9, behaviorPropensity: 0.45, reward: 0.8, predictedRewardChosen: 0.75, directMethodValue: 0.7 },
])

const coverageSel = selectBudgetedCoverageGreedy(
  [
    { id: 'c1', renderedTokens: 120, slotCoverage: { s1: 0.9, s2: 0.2 }, extraRelevance: 0.5 },
    { id: 'c2', renderedTokens: 80, slotCoverage: { s1: 0.3, s2: 0.95 }, extraRelevance: 0.4 },
    { id: 'c3', renderedTokens: 150, slotCoverage: { s1: 0.8, s2: 0.8 }, extraRelevance: 0.6 },
  ],
  [{ slotId: 's1', weight: 2.0 }, { slotId: 's2', weight: 1.5 }],
  220,
  { relevanceWeightMu: 0.25 },
)

const mmrSel = selectMmr(
  [
    { id: 'd1', relevance: 0.92 },
    { id: 'd2', relevance: 0.89 },
    { id: 'd3', relevance: 0.74 },
  ],
  (a, b) => {
    const pair = [a, b].sort().join('|')
    if (pair === 'd1|d2') return 0.96
    if (pair === 'd1|d3') return 0.15
    if (pair === 'd2|d3') return 0.2
    return 1
  },
  { lambda: 0.6, maxItems: 2 },
)

// 6. Orsus Memory v2: WritePolicy salience, MemR3 gap coverage & Stop_k, Multi-layer RRF, Chronological timeline
const v2SalienceSpec = resolveWritePolicySalienceSpec({})
const v2SalienceNoveltyFromCos = noveltyFromCosineSimilarity(createSimilarity(0.28, 'cosine'))
const v2SalienceNoModel = scoreWriteSalience({
  novelty: 0.62,
  surprise: 0.48,
  structural: {
    explicitUserDirective: false,
    stateChangeIndicator: 0.7,
    toolOutcomeIndicator: 0.4,
    informationDensity: 0.6,
    speakerRole: 'user',
  },
}, v2SalienceSpec)
const v2SalienceWithModel = scoreWriteSalience({
  novelty: 0.74,
  surprise: 0.66,
  structural: {
    explicitUserDirective: false,
    stateChangeIndicator: 0.85,
    toolOutcomeIndicator: 0.5,
    informationDensity: 0.72,
    speakerRole: 'tool',
  },
  modelSalienceProbability: createProbability(0.88, 'write_worth_consolidating', false),
}, v2SalienceSpec)
const v2SalienceLow = scoreWriteSalience({
  novelty: 0.12,
  surprise: 0.08,
  structural: {
    explicitUserDirective: false,
    stateChangeIndicator: 0.05,
    toolOutcomeIndicator: 0.0,
    informationDensity: 0.15,
    speakerRole: 'assistant',
  },
}, v2SalienceSpec)
const v2SalienceDefer = scoreWriteSalience({
  novelty: 0.4,
  surprise: 0.4,
  structural: {
    explicitUserDirective: false,
    stateChangeIndicator: 0.4,
    toolOutcomeIndicator: 0.4,
    informationDensity: 0.4,
    speakerRole: 'user',
  },
}, v2SalienceSpec)
const v2SalienceDirective = scoreWriteSalience({
  novelty: 0.2,
  surprise: 0.1,
  structural: {
    explicitUserDirective: true,
    stateChangeIndicator: 0.1,
    toolOutcomeIndicator: 0.0,
    informationDensity: 0.2,
    speakerRole: 'user',
  },
}, v2SalienceSpec)
const v2SalienceIgnored = scoreWriteSalience({
  novelty: 0.9,
  surprise: 0.9,
  structural: {
    explicitUserDirective: true,
    stateChangeIndicator: 1.0,
    toolOutcomeIndicator: 1.0,
    informationDensity: 1.0,
    speakerRole: 'user',
  },
  policyFlags: { deferRequired: false, ignoreDerivedPolicy: true },
}, v2SalienceSpec)
const v2SalienceLocalOnly = scoreWriteSalience({
  novelty: 0.9,
  surprise: 0.9,
  structural: {
    explicitUserDirective: false,
    stateChangeIndicator: 0.9,
    toolOutcomeIndicator: 0.9,
    informationDensity: 0.9,
    speakerRole: 'user',
  },
}, resolveWritePolicySalienceSpec({ mode: 'local_only' }))

const v2MemR3Spec = resolveMemR3ControllerSpec({
  maxRounds: 3,
  maxStallRounds: 1,
  slotSatisfiedThreshold: 0.8,
  minCoverageGainForProgress: 0.05,
  expandSourceCoverageFloor: 0.25,
})
const v2MemR3Slots = [
  { slotId: 'target_entity', weight: 2.5, required: true },
  { slotId: 'time_constraint', weight: 1.5, required: true },
  { slotId: 'context_detail', weight: 1.0, required: false },
]
const v2MemR3CovRound1 = evaluateEvidenceGapCoverage(
  v2MemR3Slots,
  [{ evidenceId: 'ev1', slotScores: { target_entity: 0.9, time_constraint: 0.35 } }],
  v2MemR3Spec,
)
const v2MemR3CovRound2 = evaluateEvidenceGapCoverage(
  v2MemR3Slots,
  [
    { evidenceId: 'ev1', slotScores: { target_entity: 0.9, time_constraint: 0.35 } },
    { evidenceId: 'ev2', slotScores: { target_entity: 0.7, time_constraint: 0.85, context_detail: 0.6 } },
  ],
  v2MemR3Spec,
)
const v2MemR3CovEmpty = evaluateEvidenceGapCoverage([], [], v2MemR3Spec)
const v2MemR3Progress = evaluateMemR3RoundProgress(
  v2MemR3CovRound1.weightedCoverage,
  v2MemR3CovRound2.weightedCoverage,
  1,
  1,
  v2MemR3Spec,
)
const v2MemR3StopExpand = evaluateMemR3Stop({
  round: 1,
  stallRounds: 0,
  unresolvedGapCount: v2MemR3CovRound1.unresolvedRequiredSlotIds.length,
  budget: { remainingTokens: 1200, remainingSeconds: 4.5, remainingCalls: 2 },
  acquiredEvidenceCount: 1,
  unexpandedSourceCount: 1,
  currentCoverage: v2MemR3CovRound1.weightedCoverage,
}, v2MemR3Spec)
const v2MemR3StopAnswer = evaluateMemR3Stop({
  round: 2,
  stallRounds: 0,
  unresolvedGapCount: v2MemR3CovRound2.unresolvedRequiredSlotIds.length,
  budget: { remainingTokens: 900, remainingSeconds: 3.1, remainingCalls: 1 },
  acquiredEvidenceCount: 2,
  unexpandedSourceCount: 0,
  currentCoverage: v2MemR3CovRound2.weightedCoverage,
}, v2MemR3Spec)
const v2MemR3StopBudget = evaluateMemR3Stop({
  round: 1,
  stallRounds: 0,
  unresolvedGapCount: 1,
  budget: { remainingTokens: 500, remainingSeconds: 0, remainingCalls: 2 },
  acquiredEvidenceCount: 1,
  unexpandedSourceCount: 0,
  currentCoverage: v2MemR3CovRound1.weightedCoverage,
}, v2MemR3Spec)

const v2MultiLists = [
  {
    listId: 'l0_bm25',
    weight: 1.0,
    items: [
      { id: 'c1', rank: 1, layer: 'L0', payload: { parentId: 'obs_A' } },
      { id: 'c2', rank: 2, layer: 'L0', payload: { parentId: 'obs_A' } },
      { id: 'c3', rank: 3, layer: 'L0', payload: { parentId: 'obs_B' } },
    ],
  },
  {
    listId: 'l1_episode',
    weight: 0.75,
    items: [
      { id: 'epB', rank: 1, layer: 'L1', payload: { parentId: 'obs_B' } },
      { id: 'epA', rank: 4, layer: 'L1', payload: { parentId: 'obs_A' } },
    ],
  },
  {
    listId: 'l2_fact',
    weight: 1.35,
    items: [
      { id: 'fA', rank: 2, layer: 'L2', payload: { parentId: 'obs_A' } },
    ],
  },
]
const v2MultiPreserve = fuseMultiLayerRrf(
  v2MultiLists,
  resolveMultiLayerRrfSpec({ profile: 'evidence_balanced' }),
  item => item.payload.parentId,
)
const v2MultiCompact = fuseMultiLayerRrf(
  v2MultiLists,
  resolveMultiLayerRrfSpec({ profile: 'plastmem_pinned', rankNormalization: 'compact_after_dedup' }),
  item => item.payload.parentId,
)

const dec01 = Date.UTC(2026, 11, 1, 0, 0, 0)
const dec05_1500 = Date.UTC(2026, 11, 5, 15, 0, 0)
const dec05_1501 = Date.UTC(2026, 11, 5, 15, 1, 0)
const dec05_1502 = Date.UTC(2026, 11, 5, 15, 2, 0)
const dec05_1505 = Date.UTC(2026, 11, 5, 15, 5, 0)
const dec10 = Date.UTC(2026, 11, 10, 0, 0, 0)
const v2Ch24Rows = [
  { id: 'F2-r1', validFromMs: dec05_1500, validToMs: null, recordedFromMs: dec05_1502, recordedToMs: null, seq: 3 },
  { id: 'F1-r2', validFromMs: dec01, validToMs: dec05_1500, recordedFromMs: dec05_1502, recordedToMs: null, seq: 2 },
  { id: 'F1-r1', validFromMs: dec01, validToMs: null, recordedFromMs: dec01, recordedToMs: dec05_1502, seq: 1 },
]
const v2TimelineSpec = resolveChronologicalTimelineSpec({})
const v2TimelinePast1501 = orderChronologicalTimeline(
  v2Ch24Rows,
  { validAtMs: dec05_1501, recordedAtMs: dec05_1501 },
  v2TimelineSpec,
)
const v2TimelineCurrent1505 = orderChronologicalTimeline(
  v2Ch24Rows,
  { validAtMs: dec05_1505, recordedAtMs: dec05_1505 },
  v2TimelineSpec,
)
const v2TimelineWithFutureAndNull = orderChronologicalTimeline(
  [
    { id: 'future_plan', validFromMs: dec10, validToMs: null, recordedFromMs: dec05_1502, recordedToMs: null, seq: 4 },
    { id: 'undated', validFromMs: null, validToMs: null, recordedFromMs: dec01, recordedToMs: null, seq: 0 },
    ...v2Ch24Rows,
  ],
  { validAtMs: dec05_1505, recordedAtMs: dec05_1505 },
  v2TimelineSpec,
)
const v2NullsFirstCmp = compareChronologicalSupersession(
  { id: 'undated', validFromMs: null, validToMs: null, recordedFromMs: dec05_1502, recordedToMs: null, seq: 9 },
  { id: 'dated', validFromMs: dec01, validToMs: null, recordedFromMs: dec01, recordedToMs: null, seq: 1 },
  resolveChronologicalOrderSpec({ nullValidFromPolicy: 'nulls_first' }),
)
const v2FallbackCmp = compareChronologicalSupersession(
  { id: 'undated', validFromMs: null, validToMs: null, recordedFromMs: dec01, recordedToMs: null, seq: 9 },
  { id: 'dated', validFromMs: dec01, validToMs: null, recordedFromMs: dec01, recordedToMs: null, seq: 1 },
  resolveChronologicalOrderSpec({ nullValidFromPolicy: 'fallback_to_recorded_from' }),
)
const v2AsOfCurrentF2 = isRecordVisibleAtAsOf(
  v2Ch24Rows[0]!,
  { validAtMs: dec05_1501, recordedAtMs: dec05_1505 },
  false,
  true,
)

const result = {
  fsrs6: {
    fingerprint: fsrs6ParameterFingerprint(),
    factor: fsrs6Factor(),
    initGoodS0: fsrs6InitGood.stabilityDays,
    initGoodD0: fsrs6InitGood.difficulty,
    unclippedD0Easy: fsrs6UnclippedInitDifficulty(4),
    rAt7_7: fsrs6Retrievability(7, 7).value,
    rAt0_7: fsrs6Retrievability(0, 7).value,
    rAt12_7: fsrs6Retrievability(12, 7).value,
    derivs55_123: fsrs6Derivs,
    targetInterval85_10: fsrs6TargetInterval(0.85, 10),
    good7S: fsrs6Good7.state.stabilityDays,
    good7D: fsrs6Good7.state.difficulty,
    again7S: fsrs6Again7.state.stabilityDays,
    again7D: fsrs6Again7.state.difficulty,
    hard7S: fsrs6Hard7.state.stabilityDays,
    hard7D: fsrs6Hard7.state.difficulty,
    easy7S: fsrs6Easy7.state.stabilityDays,
    easy7D: fsrs6Easy7.state.difficulty,
    failRawCappedCase: fsrs6StabilityAfterFailureRaw(0.05, 1, 0.05),
    failCappedCase: fsrs6StabilityAfterFailure(0.05, 1, 0.05),
    shortTermHardRust: fsrs6StabilityShortTerm(10, 2, 'rust_fsrs_5_2_0'),
    shortTermHardPy: fsrs6StabilityShortTerm(10, 2, 'py_fsrs_main'),
    shortTermGoodRust: fsrs6StabilityShortTerm(10, 3, 'rust_fsrs_5_2_0'),
    shortTermAgainRust: fsrs6StabilityShortTerm(10, 1, 'rust_fsrs_5_2_0'),
    nextDiff5_3: fsrs6NextDifficulty(5, 3),
    successDirect: fsrs6StabilityAfterSuccess(7, 5, 0.9, 3),
    surpriseBoosted: fsrs6ApplyExperimentalSurpriseBoost(2.3065, 0.8, { enableExperimentalSurpriseBoost: true }),
    calibrationLoss: fsrs6CalibrationWeightedLogLoss([
      { targetOutcome: 1, predictedRetention: 0.9, weight: 2.5 },
      { targetOutcome: 0, predictedRetention: 0.15, weight: 1.5 },
    ]),
    replayResolvedS: fsrs6ReplayFromCheckpoint(null, [
      { reviewId: 'rv1', revision: 1, reviewedAtMs: t0, stableSeq: 1, rating: 3 },
      { reviewId: 'rv2', revision: 1, reviewedAtMs: t0 + 4 * dayMs, stableSeq: 2, rating: 1 },
      { reviewId: 'rv2', revision: 2, reviewedAtMs: t0 + 4 * dayMs, stableSeq: 2, rating: 3 },
    ]).finalState?.stabilityDays,
  },
  errata: {
    rNote7_7: errata.erratumManuscriptForgettingCurve(7, 7, erratumGuard),
    r4_7_7: errata.historicalFsrs4ForgettingCurve(7, 7, histGuard),
    r45_7_7: errata.historicalFsrs45ForgettingCurve(7, 7, histGuard),
    rNote14_7: errata.erratumManuscriptForgettingCurve(14, 7, erratumGuard),
  },
  fsrs7: {
    fingerprint: fsrs7ParameterFingerprint(),
    init: fsrs7Init,
    curve0: {
      rShort: fsrs7Curve0.rShort,
      rLong: fsrs7Curve0.rLong,
      rawMixture: fsrs7Curve0.rawMixture,
      retention: fsrs7Curve0.retention,
    },
    curve35: {
      rShort: fsrs7Curve35.rShort,
      rLong: fsrs7Curve35.rLong,
      weightShort: fsrs7Curve35.weightShort,
      weightLong: fsrs7Curve35.weightLong,
      rawMixture: fsrs7Curve35.rawMixture,
      retention: fsrs7Curve35.retention,
    },
    step2: fsrs7S2,
    step3Lapse: fsrs7S3Lapse,
    step4Hard: fsrs7S4Hard,
    replayedMatchesStep4: fsrs7Replayed?.stabilityLong === fsrs7S4Hard.stabilityLong
      && fsrs7Replayed.stabilityShort === fsrs7S4Hard.stabilityShort
      && fsrs7Replayed.difficulty === fsrs7S4Hard.difficulty,
    interval90: fsrs7Interval90,
    interval80: fsrs7Interval80,
  },
  segmentationAndBelief: {
    topicDist: topicDistance([1, 2, 3], [4, -1, 2]),
    boundary: boundaryScore(
      { topicDistance: 0.72, gapSeconds: 2400, goalChangeScore: 0.85, entityChangeScore: 0.4 },
      { intercept: -1.8, topicWeight: 2.1, gapWeight: 0.45, gapScaleSeconds: 600, goalWeight: 1.4, entityWeight: 0.6 },
    ),
    bocpdTrace,
    shannonBits: shannonSelfInformation(0.125, 'bits'),
    shannonNats: shannonSelfInformation(0.2, 'nats'),
    lengthNormNll: lengthNormalizedNll([0.5, 0.25, 0.125], 'probability', 'bits'),
    klNats: bayesianSurpriseKl([0.7, 0.2, 0.1], [0.4, 0.4, 0.2], 'nats'),
    bayesPost: bayesianPosterior(0.25, 0.85, 0.15).value,
    logOddsUpdated: logOddsUpdate(0.5, [
      { sourceGroupId: 's1', likelihoodRatio: 3.5, discountWeight: 0.8 },
      { sourceGroupId: 's2', likelihoodRatio: 0.5, discountWeight: 1.0 },
    ]),
    tempScaled: temperatureScaleLogit(2.4, 1.6).value,
    betaUpdated: betaBernoulliUpdate(2, 3, 5, 2),
    bitemporalCurrent: isBitemporallyVisible(
      { validFromMs: 100, validToMs: null, recordedFromMs: 120, recordedToMs: null },
      110,
      150,
    ),
    bitemporalPastKnowledge: isBitemporallyVisible(
      { validFromMs: 100, validToMs: null, recordedFromMs: 120, recordedToMs: null },
      110,
      115,
    ),
  },
  retrieval: {
    bm25Idf: bm25Idf(1000, 37),
    bm25: bm25Score(
      ['postgres', 'index'],
      { postgres: 3, index: 1 },
      42,
      50,
      1000,
      { postgres: 37, index: 120 },
      { k1: 1.2, b: 0.75 },
    ).value,
    cosine: cosineSimilarity([1, -2, 3, 4], [2, 1, -1, 5]).value,
    mrl2: mrlTruncateAndNormalize([3, 4, 12, -5], 2),
    rrf60A: rrf60[0]!.score.value,
    rrf60B: rrf60[1]!.score.value,
    rrf30A: rrf30[0]!.score.value,
    rrf30B: rrf30[1]!.score.value,
    exGateA: exGateA.gatedScore,
    exGateB: exGateB.gatedScore,
    exFloorA: exFloorA.gatedScore,
    exFloorB: exFloorB.gatedScore,
    yesNo: rerankerYesNoLogitDiff(3.7, -0.8),
    lateInteraction: lateInteractionScore([[1, 2], [-1, 3]], [[0.5, 0.5], [2, -1], [-2, 1]]).value,
    multiFeature: multiFeatureRankScore(
      { normalizedRerankScore: 0.82, utilityEstimate: -0.15, evidenceFeature: 0.9, normalizedCost: 0.3 },
      { rerankWeight: 1.1, utilityWeight: 0.5, evidenceWeight: 0.4, costWeight: 0.2 },
    ).value,
    pprConverged: Object.fromEntries(pprConverged.ranks.map(r => [r.id, r.probability])),
    pprConvergedStatus: pprConverged.convergenceStatus,
    pprTruncatedStatus: pprTruncated.convergenceStatus,
    budget: computeMemoryTokenBudget({
      contextLimitTokens: 8192,
      systemTokens: 600,
      userTokens: 250,
      toolTokens: 350,
      recentTokens: 900,
      outputReserveTokens: 2048,
      marginTokens: 128,
    }),
    reqBudget: checkModelRequestBudget({
      systemTokens: 800,
      inputTokens: 2200,
      priorTokens: 1500,
      schemaTokens: 200,
      reserveTokens: 2048,
      serveLimitTokens: 8192,
    }),
    compressionLoss: compressionProxyLoss(350, 2, 1, { tokenWeight: 0.005, omissionWeight: 4, unsupportedWeight: 9 }),
    mmrIds: mmrSel.map(m => m.id),
    mmrScores: mmrSel.map(m => m.mmrScore),
    coverageSelectedIds: coverageSel.selectedIds,
    coverageUtility: coverageSel.utility,
    coverageEmpty: evaluateCoverageUtility([], [{ slotId: 's1', weight: 2 }]).utility,
  },
  attributionAndEval: {
    utilityEma: updateUtilityEma(createExpectedUtility(0.3, 't', '[-1,1]'), -0.7, 0.2).value,
    loo: leaveOneOutContribution(0.87, 0.52),
    shapley: Object.fromEntries(shapleyExact.values.map(v => [v.id, v.shapleyValue])),
    shapleyEfficiencyResidual: shapleyExact.efficiencyResidual,
    pomdp: pomdpRes,
    voi: voiRes,
    ips: ipsRes,
    ipsClipped,
    dr: drRes,
    routing: selectOptimalModel(
      [
        { modelId: 'm_fast', estimatedCost: 1, estimatedLatency: 0.1, estimatedError: 0.12 },
        { modelId: 'm_mid', estimatedCost: 2.5, estimatedLatency: 0.4, estimatedError: 0.04 },
        { modelId: 'm_strong', estimatedCost: 7, estimatedLatency: 1.2, estimatedError: 0.01 },
      ],
      0.05,
      { latencyWeight: 1.5, errorWeight: 10 },
    ),
    replayPriority: replayPriorityScore(
      { importance: 0.9, gap: 0.7, conflictValue: 0.8, drift: 0.5, cost: 2.4 },
      { importanceWeight: 1.2, gapWeight: 0.8, conflictWeight: 1.5, driftWeight: 0.6 },
      0.1,
    ),
    brier: brierScore([0.9, 0.7, 0.3, 0.1], [1, 0, 0, 1]),
    nll: binaryNll([0.9, 0.7, 0.3, 0.1], [1, 0, 0, 1]),
    eceUniform: expectedCalibrationError([0.9, 0.7, 0.3, 0.1], [1, 0, 0, 1], 5, 'uniform').ece,
    recallDefined: recallAtK(['e1', 'e2', 'e3'], ['e4', 'e2', 'e1', 'e5'], 3),
    recallEmptyGold: recallAtK([], ['e1'], 3),
    mrr: meanReciprocalRank([
      { relevantIds: ['a'], retrievedIds: ['x', 'y', 'a'] },
      { relevantIds: ['b'], retrievedIds: ['b', 'z'] },
      { relevantIds: ['c'], retrievedIds: ['x', 'y'] },
    ]),
    dcg3: dcgAtK([3, 2, 1, 0], 3),
    ndcg3: ndcgAtK([1, 3, 2], [3, 2, 1, 0], 3),
    factPRZero: factPrecisionRecall({ supportedAccepted: 0, acceptedTotal: 0, requiredRecovered: 0, requiredTotal: 0 }),
    factPRDefined: factPrecisionRecall({ supportedAccepted: 7, acceptedTotal: 10, requiredRecovered: 7, requiredTotal: 8 }),
    selectiveZeroCov: selectiveCoverageAndRisk([{ adequacyScore: 0.2, errorLoss: 1 }], 0.8),
    selectivePartial: selectiveCoverageAndRisk(
      [
        { adequacyScore: 0.95, errorLoss: 0 },
        { adequacyScore: 0.85, errorLoss: 1 },
        { adequacyScore: 0.8, errorLoss: 0 },
        { adequacyScore: 0.4, errorLoss: 1 },
      ],
      0.8,
    ),
  },
  operations: {
    dense1M1024: denseVectorStorageBytes(1_000_000, 1024, 4),
    gpu06B_bf16: gpuWeightMemoryLowerBound(0.6e9, 16).gibibytesBinary,
    gpu4B_bf16: gpuWeightMemoryLowerBound(4e9, 16).gibibytesBinary,
    gpu9B_bf16: gpuWeightMemoryLowerBound(9e9, 16).gibibytesBinary,
    gpu27B_bf16: gpuWeightMemoryLowerBound(27e9, 16).gibibytesBinary,
    gpu27B_4bit: gpuWeightMemoryLowerBound(27e9, 4).gibibytesBinary,
    kvBytes: kvCacheMemoryBytes({
      fullAttentionLayers: 24,
      batchSize: 2,
      uniformSeqLength: 8192,
      kvHeads: 8,
      headDim: 128,
      cacheBytesPerElement: 2,
    }).bytes,
    taskAvgCost: modelTaskAverageCost(
      [
        { role: 'router', callsPerTask: 1, avgInputTokens: 400, avgOutputTokens: 100, inputTokenCost: 1e-6, outputTokenCost: 2e-6 },
        { role: 'writer', callsPerTask: 2, avgInputTokens: 1500, avgOutputTokens: 300, inputTokenCost: 2e-6, outputTokenCost: 6e-6 },
      ],
      0.005,
      0.001,
    ).totalCost,
    littles: littlesLaw(3.5, 1.8),
    criticalPathMs: readCriticalPathLatencyMs({
      routeMs: 18,
      embedMs: 12,
      bm25Ms: 25,
      denseMs: 41,
      rerankMs: 55,
      packMs: 9,
    }),
    backoff: jitteredExponentialBackoffMs(4, 100, 1200, 1.25),
  },
  v2: {
    salience: {
      noveltyFromCos028: v2SalienceNoveltyFromCos,
      noModel: v2SalienceNoModel,
      withModel: v2SalienceWithModel,
      low: v2SalienceLow,
      defer: v2SalienceDefer,
      directive: v2SalienceDirective,
      ignored: v2SalienceIgnored,
      localOnly: v2SalienceLocalOnly,
    },
    memr3: {
      covRound1: v2MemR3CovRound1,
      covRound2: v2MemR3CovRound2,
      covEmpty: v2MemR3CovEmpty,
      progress: v2MemR3Progress,
      stopExpand: v2MemR3StopExpand,
      stopAnswer: v2MemR3StopAnswer,
      stopBudget: v2MemR3StopBudget,
    },
    multiLayerRrf: {
      preserve: v2MultiPreserve.map(e => ({
        dedupKey: e.dedupKey,
        score: e.score.value,
        representativeId: e.representative.id,
        listRanks: e.listRanks,
        contributingLayers: e.contributingLayers,
      })),
      compact: v2MultiCompact.map(e => ({
        dedupKey: e.dedupKey,
        score: e.score.value,
        representativeId: e.representative.id,
        listRanks: e.listRanks,
        contributingLayers: e.contributingLayers,
      })),
    },
    temporal: {
      past1501: v2TimelinePast1501.entries.map(e => ({ id: e.record.id, status: e.status, visible: e.visibleAtAsOf })),
      current1505: v2TimelineCurrent1505.entries.map(e => ({ id: e.record.id, status: e.status, visible: e.visibleAtAsOf })),
      withFutureAndNull: v2TimelineWithFutureAndNull.entries.map(e => ({ id: e.record.id, status: e.status })),
      nullsFirstCmp: v2NullsFirstCmp,
      fallbackCmp: v2FallbackCmp,
      asOfCurrentF2: v2AsOfCurrentF2,
    },
  },
  guards: {
    erratumBlockedProduction: captureErrorCode(() => {
      Reflect.apply(errata.erratumManuscriptForgettingCurve, undefined, [7, 7, { purpose: 'erratum_verification', productionRanking: true }])
    }),
    negativeActivationGate: captureErrorCode(() => {
      applyFsrsActivationGate(-0.5, 0.8, { epsilon: 0.2, gamma: 1 })
    }),
    klInvalidSupport: captureErrorCode(() => {
      bayesianSurpriseKl([0.5, 0.5], [1.0, 0.0])
    }),
    ipsZeroPropensity: captureErrorCode(() => {
      ipsEstimate([{ targetPolicyProb: 0.5, behaviorPropensity: 0, reward: 1 }])
    }),
    negativeFsrsInterval: captureErrorCode(() => {
      fsrs6Step(fsrs6InitGood, 3, t0 - 1000)
    }),
    surpriseBoostDisabled: captureErrorCode(() => {
      fsrs6ApplyExperimentalSurpriseBoost(2.3065, 0.5, { enableExperimentalSurpriseBoost: false })
    }),
    unauthorizedPprNode: captureErrorCode(() => {
      authorizedSubgraphPpr(
        [{ id: 'a', authorized: true }, { id: 'b', authorized: false }],
        [],
        { a: 1 },
        { alpha: 0.5, mode: 'converged', maxIterations: 10 },
      )
    }),
    contradictsPprEdge: captureErrorCode(() => {
      authorizedSubgraphPpr(
        [{ id: 'a', authorized: true }, { id: 'b', authorized: true }],
        [{ from: 'a', to: 'b', weight: 1, relation: 'contradicts', authorized: true }],
        { a: 1 },
        { alpha: 0.5, mode: 'converged', maxIterations: 10 },
      )
    }),
    salienceZeroBaseWeights: captureErrorCode(() => {
      resolveWritePolicySalienceSpec({
        weights: { noveltyWeight: 0, surpriseWeight: 0, structuralWeight: 0 },
      })
    }),
    salienceInvertedThresholds: captureErrorCode(() => {
      resolveWritePolicySalienceSpec({
        thresholds: { encodeEpisodeThreshold: 0.8, proposeFactThreshold: 0.6 },
      })
    }),
    salienceLateInteractionNovelty: captureErrorCode(() => {
      noveltyFromCosineSimilarity(createSimilarity(4.2, 'late_interaction'))
    }),
    memr3UnexpandedExceedsAcquired: captureErrorCode(() => {
      evaluateMemR3Stop({
        round: 0,
        stallRounds: 0,
        unresolvedGapCount: 1,
        budget: { remainingTokens: 100, remainingSeconds: 5, remainingCalls: 1 },
        acquiredEvidenceCount: 1,
        unexpandedSourceCount: 2,
        currentCoverage: createGapCoverage(0.5, 1),
      }, v2MemR3Spec)
    }),
    multiLayerRrfEmptyDedupKey: captureErrorCode(() => {
      fuseMultiLayerRrf(
        [{ listId: 'l0', weight: 1, items: [{ id: 'i1', rank: 1, layer: 'L0', payload: '' }] }],
        resolveMultiLayerRrfSpec({ profile: 'evidence_balanced' }),
        item => item.payload,
      )
    }),
    temporalInvertedValidInterval: captureErrorCode(() => {
      compareChronologicalSupersession(
        { id: 'bad', validFromMs: 500, validToMs: 100, recordedFromMs: 500, recordedToMs: null, seq: 1 },
        { id: 'ok', validFromMs: 100, validToMs: null, recordedFromMs: 100, recordedToMs: null, seq: 0 },
        resolveChronologicalOrderSpec({}),
      )
    }),
  },
}

process.stdout.write(`${JSON.stringify(result)}\n`)
