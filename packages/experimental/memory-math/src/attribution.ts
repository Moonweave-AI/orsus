/**
 * Feedback attribution, counterfactual Shapley values, POMDP belief filtering,
 * Value of Information (VOI), off-policy evaluation (IPS / Doubly Robust),
 * constrained model routing, replay priority, probability calibration, and
 * retrieval/fact/selective-prediction evaluation metrics.
 *
 * Covers MATH-015, MATH-062 through MATH-073, FB-02, FB-03, LIFE-01, and
 * EVAL-01 through EVAL-06.
 */

import {
  type ExpectedUtilityQuantity,
  MemoryMathError,
  assertFinite,
  assertInRange,
  assertIntegerAtLeast,
  assertNonNegative,
  assertPositive,
  assertProbabilityDistribution,
  clip,
  compareStringsDeterministic,
  createExpectedUtility,
} from './quantities.ts'

/** Exposure and usage sets for checking feedback stage containment (MATH-062). */
export interface FeedbackStageSets {
  /** Retrieved candidate memory IDs. */
  readonly retrievedIds: readonly string[]
  /** Actually presented memory IDs inside Context Pack. */
  readonly presentedIds: readonly string[]
  /** Memory IDs evidenced as used during generation/action. */
  readonly usedIds: readonly string[]
  /** Memory IDs verified as beneficial by task criteria. */
  readonly beneficialIds: readonly string[]
}

/** Result of verifying retrieved >= presented >= used >= beneficial (MATH-062). */
export interface FeedbackContainmentResult {
  /** True iff all subset containment invariants hold. */
  readonly valid: boolean
  /** Presented IDs missing from retrievedIds. */
  readonly presentedNotRetrieved: readonly string[]
  /** Used IDs missing from presentedIds. */
  readonly usedNotPresented: readonly string[]
  /** Beneficial IDs missing from usedIds. */
  readonly beneficialNotUsed: readonly string[]
}

/** Paired evaluation scores under identical seed/environment for LOO estimation (MATH-063, FB-03). */
export interface PairedLooObservation {
  /** Task score J(A; xi) with the target memory included. */
  readonly fullScore: number
  /** Task score J(A \ {m_k}; xi) with the target memory ablated. */
  readonly ablatedScore: number
}

/** Summary of paired leave-one-out contribution estimation (MATH-063). */
export interface LeaveOneOutSummary {
  /** Sample mean Delta_k = mean(J(A) - J(A \ {m_k})). */
  readonly meanContribution: number
  /** Sample standard error (0 when n === 1). */
  readonly standardError: number
  /** Number of paired rollouts evaluated. */
  readonly sampleCount: number
}

/** Result of exact cooperative-game Shapley attribution (MATH-064). */
export interface ExactShapleyResult {
  /** Exact Shapley values phi_k keyed by item ID in input order. */
  readonly values: readonly { readonly id: string; readonly shapleyValue: number }[]
  /** Full coalition value J(A). */
  readonly fullValue: number
  /** Empty coalition value J(empty). */
  readonly emptyValue: number
  /** Efficiency check residual |sum(phi_k) - (J(A) - J(empty))|. */
  readonly efficiencyResidual: number
}

/** Result of seeded Monte-Carlo permutation Shapley estimation (MATH-064). */
export interface MonteCarloShapleyResult {
  /** Estimated Shapley values and per-item standard errors. */
  readonly values: readonly {
    readonly id: string
    readonly shapleyValue: number
    readonly standardError: number
  }[]
  /** Number of random permutations sampled. */
  readonly numPermutations: number
  /** Deterministic PRNG seed used. */
  readonly seed: number
}

/** Result of discrete POMDP Bayesian belief filtering (MATH-065). */
export interface PomdpBeliefUpdateResult {
  /** Normalized posterior belief b_{t+1}(s'). */
  readonly posterior: readonly number[]
  /** Marginal observation probability P(o_{t+1} | b_t, a_t) = 1 / eta. */
  readonly observationProbability: number
  /** Normalization constant eta > 0. */
  readonly normalizerEta: number
}

/** One trajectory step for discounted memory control objective evaluation (MATH-066). */
export interface ControlTrajectoryStep {
  /** Task utility u_t. */
  readonly taskUtility: number
  /** Model and storage cost c_t >= 0. */
  readonly resourceCost: number
  /** Latency l_t >= 0. */
  readonly latency: number
  /** Grounded memory error loss e_t >= 0. */
  readonly errorLoss: number
}

/** Non-negative unit conversion weights for MATH-066. */
export interface ControlObjectiveWeights {
  /** Cost weight lambda_c >= 0. */
  readonly costWeight: number
  /** Latency weight lambda_l >= 0. */
  readonly latencyWeight: number
  /** Error loss weight lambda_e >= 0. */
  readonly errorWeight: number
}

/** Result of discrete Value of Information computation (MATH-067). */
export interface ValueOfInformationResult {
  /** Net VOI(R) = E_z[max_a E_{s~b_z} U(a,s)] - max_a E_{s~b} U(a,s) - C(R). */
  readonly voi: number
  /** Gross value of information before subtracting query cost (>= 0 theoretically). */
  readonly grossInformationValue: number
  /** Baseline optimal expected utility max_a E_{s~b} U(a,s). */
  readonly baselineExpectedUtility: number
  /** Expected posterior optimal utility E_z[max_a E_{s~b_z} U(a,s)]. */
  readonly expectedPosteriorUtility: number
  /** Query cost C(R) subtracted. */
  readonly queryCost: number
}

/** Logged contextual bandit observation (x_i, a_i, r_i, mu_i) for IPS (MATH-068, MATH-069). */
export interface LoggedBanditSample {
  /** Target policy probability pi(a_i | x_i) in [0, 1]. */
  readonly targetPolicyProb: number
  /** Logged behavior policy propensity mu_i = mu(a_i | x_i) in (0, 1] (must be > 0). */
  readonly behaviorPropensity: number
  /** Observed scalar reward r_i. */
  readonly reward: number
}

/** Logged sample augmented with reward model predictions for Doubly Robust evaluation (MATH-070). */
export interface DoublyRobustSample extends LoggedBanditSample {
  /** Reward model prediction r_hat(x_i, a_i) for the logged action a_i. */
  readonly predictedRewardChosen: number
  /** Direct-method expected reward sum_a pi(a | x_i) * r_hat(x_i, a). */
  readonly directMethodValue: number
}

/** Options for IPS and Doubly Robust off-policy estimators (MATH-069, MATH-070). */
export interface OffPolicyEstimateOptions {
  /** Optional upper weight clipping threshold (> 0); always reported when used. */
  readonly clipMaxWeight?: number
}

/** Output of IPS or Doubly Robust off-policy estimator with explicit clipping transparency. */
export interface OffPolicyEstimateResult {
  /** Estimated policy value V_hat(pi). */
  readonly estimate: number
  /** Sample size N. */
  readonly sampleCount: number
  /** Kish effective sample size (sum w_i)^2 / (sum w_i^2). */
  readonly effectiveSampleSize: number
  /** Count of samples whose importance weight was clipped. */
  readonly clippedCount: number
  /** Active weight clipping threshold, or null when unclipped. */
  readonly clippingThreshold: number | null
  /** True iff unclipped (clipping introduces bias to reduce variance). */
  readonly unclipped: boolean
}

/** Candidate model risk/cost/latency profile for constrained routing (MATH-073). */
export interface ModelRoutingCandidate {
  /** Unique model or profile identifier. */
  readonly modelId: string
  /** Estimated monetary/resource cost C_hat_m(x) >= 0. */
  readonly estimatedCost: number
  /** Estimated latency L_hat_m(x) >= 0. */
  readonly estimatedLatency: number
  /** Independently estimated task error risk E_hat_m(x) in [0, 1]. */
  readonly estimatedError: number
}

/** Unit-conversion weights for constrained model routing (MATH-073). */
export interface ModelRoutingWeights {
  /** Latency trade-off weight lambda_L >= 0. */
  readonly latencyWeight: number
  /** Error risk trade-off weight lambda_E >= 0. */
  readonly errorWeight: number
}

/** Result of MATH-073 constrained model routing. */
export interface ModelRoutingResult {
  /** True iff at least one candidate satisfied E_hat_m(x) <= errorCeiling. */
  readonly feasible: boolean
  /** Selected optimal model when feasible, or null when no model meets the error ceiling. */
  readonly selected: ModelRoutingCandidate | null
  /** Achieved combined loss C + lambda_L * L + lambda_E * E, or null when infeasible. */
  readonly loss: number | null
  /** Explicit fallback action when no model meets the error ceiling (never forces an unsafe pick). */
  readonly fallbackAction: 'none' | 'defer_or_clarify'
}

/** Maintenance replay priority signals (LIFE-01). */
export interface ReplayPrioritySignals {
  /** Task importance I(m) >= 0. */
  readonly importance: number
  /** Unresolved knowledge gap G(m) >= 0. */
  readonly gap: number
  /** Conflict resolution value C(m) >= 0. */
  readonly conflictValue: number
  /** Environment/source drift D_drift(m) >= 0 (distinct from FSRS difficulty D!). */
  readonly drift: number
  /** Unified-unit replay cost >= 0. */
  readonly cost: number
}

/** Non-negative weights for maintenance replay priority (LIFE-01). */
export interface ReplayPriorityWeights {
  /** Weight alpha_i >= 0 for importance. */
  readonly importanceWeight: number
  /** Weight alpha_g >= 0 for knowledge gap. */
  readonly gapWeight: number
  /** Weight alpha_c >= 0 for conflict value. */
  readonly conflictWeight: number
  /** Weight alpha_d >= 0 for drift. */
  readonly driftWeight: number
}

/** One bin entry in Expected Calibration Error decomposition (MATH-072). */
export interface EceBinSummary {
  /** 0-based bin index. */
  readonly binIndex: number
  /** Inclusive lower probability bound. */
  readonly lowerBound: number
  /** Upper probability bound. */
  readonly upperBound: number
  /** Number of samples |I_b| in this bin. */
  readonly count: number
  /** Empirical accuracy acc(I_b) (null when count === 0). */
  readonly accuracy: number | null
  /** Mean predicted confidence conf(I_b) (null when count === 0). */
  readonly confidence: number | null
}

/** Result of Expected Calibration Error computation (MATH-072). */
export interface EceResult {
  /** Weighted absolute calibration gap sum_b (|I_b|/n) |acc(I_b) - conf(I_b)|. */
  readonly ece: number
  /** Number of bins B. */
  readonly numBins: number
  /** Binning strategy used ('uniform' or 'quantile'). */
  readonly strategy: 'uniform' | 'quantile'
  /** Per-bin statistics. */
  readonly bins: readonly EceBinSummary[]
}

/** Result of Recall@K evaluation explicitly separating |R_q| === 0 abstention cases (EVAL-01). */
export interface RecallAtKResult {
  /** 'defined' when |R_q| > 0; 'not_applicable_abstention' when |R_q| === 0 (NEVER 1!). */
  readonly status: 'defined' | 'not_applicable_abstention'
  /** Recall@K in [0, 1], or null when |R_q| === 0. */
  readonly value: number | null
  /** Count of gold relevant IDs recovered within Top-K. */
  readonly hits: number
  /** Gold relevant count |R_q|. */
  readonly relevantCount: number
  /** Evaluated cutoff K. */
  readonly k: number
}

/** One query evaluation input for MRR (EVAL-02). */
export interface MrrQueryInput {
  /** Gold relevant evidence IDs for this query. */
  readonly relevantIds: readonly string[]
  /** Ranked retrieved IDs in descending score order. */
  readonly retrievedIds: readonly string[]
}

/** Result of nDCG@K evaluation explicitly separating zero-positive queries (EVAL-03). */
export interface NdcgAtKResult {
  /** 'defined' when IDCG@K > 0; 'not_applicable_no_positives' otherwise. */
  readonly status: 'defined' | 'not_applicable_no_positives'
  /** nDCG@K in [0, 1], or null when IDCG@K === 0. */
  readonly value: number | null
  /** Achieved DCG@K. */
  readonly dcg: number
  /** Ideal IDCG@K. */
  readonly idcg: number
  /** Cutoff K. */
  readonly k: number
}

/** Counts for factual precision and recall evaluation (EVAL-04). */
export interface FactQualityCounts {
  /** Number of accepted facts genuinely supported by evidence N_{supported accepted}. */
  readonly supportedAccepted: number
  /** Total accepted facts N_accepted. */
  readonly acceptedTotal: number
  /** Number of required task-critical facts recovered N_{required recovered}. */
  readonly requiredRecovered: number
  /** Total required task-critical facts N_required. */
  readonly requiredTotal: number
}

/** Nullable metric value with explicit NA status (EVAL-04, EVAL-06). */
export interface DefinedOrNaMetric {
  /** 'defined' when denominator > 0; 'na' when 0/0 or zero coverage. */
  readonly status: 'defined' | 'na'
  /** Metric value when defined, or null when undefined. */
  readonly value: number | null
}

/** Result of factual precision, recall, and F1 evaluation (EVAL-04). */
export interface FactPrecisionRecallResult {
  /** Precision_fact (NA when acceptedTotal === 0, NEVER 0 or 1). */
  readonly precision: DefinedOrNaMetric
  /** Recall_fact (NA when requiredTotal === 0, NEVER 0 or 1). */
  readonly recall: DefinedOrNaMetric
  /** Harmonic mean F1 when both precision and recall are defined and sum > 0. */
  readonly f1: DefinedOrNaMetric
}

/** One selective-prediction sample (c_i, loss_i) (EVAL-05, EVAL-06). */
export interface SelectivePredictionSample {
  /** Answer adequacy/confidence score c_i. */
  readonly adequacyScore: number
  /** Non-negative error loss l_i >= 0 if answered. */
  readonly errorLoss: number
}

/** Result of selective prediction Coverage(theta) and SelectiveRisk(theta) (EVAL-05, EVAL-06). */
export interface SelectiveRiskResult {
  /** Coverage(theta) = |{i : c_i >= theta}| / N in [0, 1]. */
  readonly coverage: number
  /** Number of answered samples with c_i >= theta. */
  readonly coveredCount: number
  /** Total sample count N. */
  readonly totalCount: number
  /** Conditional error risk (NA when coveredCount === 0, NEVER 0!). */
  readonly selectiveRisk: DefinedOrNaMetric
  /** Applied threshold theta. */
  readonly threshold: number
}

/**
 * Update experience task-family utility estimate via EMA (MATH-015, FB-02).
 * u_{n+1} = (1 - eta_n) * u_n + eta_n * r_n, allowing negative rewards and estimates.
 * @param currentEstimate - prior ExpectedUtilityQuantity.
 * @param attributedReward - observed/attributed task reward r_{j,n} (finite, may be negative).
 * @param learningRate - step size eta_n in (0, 1].
 * @returns updated ExpectedUtilityQuantity under the same task family and reward scale.
 */
export function updateUtilityEma(
  currentEstimate: ExpectedUtilityQuantity,
  attributedReward: number,
  learningRate: number,
): ExpectedUtilityQuantity {
  assertFinite(currentEstimate.value, 'currentEstimate.value')
  assertFinite(attributedReward, 'attributedReward')
  assertFinite(learningRate, 'learningRate')
  if (learningRate <= 0 || learningRate > 1) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `learningRate eta must be in (0, 1], received ${learningRate}`)
  }
  const nextVal = (1 - learningRate) * currentEstimate.value + learningRate * attributedReward
  return createExpectedUtility(nextVal, currentEstimate.taskFamily, currentEstimate.rewardScale)
}

/**
 * Verify the feedback logging stage containment invariant retrieved >= presented >= used >= beneficial (MATH-062).
 * @param sets - memory IDs recorded at each feedback stage.
 * @returns validity boolean and any out-of-order IDs per stage boundary.
 */
export function verifyFeedbackStageContainment(sets: FeedbackStageSets): FeedbackContainmentResult {
  const retrieved = new Set(sets.retrievedIds)
  const presented = new Set(sets.presentedIds)
  const used = new Set(sets.usedIds)

  const presentedNotRetrieved = sets.presentedIds.filter(id => !retrieved.has(id))
  const usedNotPresented = sets.usedIds.filter(id => !presented.has(id))
  const beneficialNotUsed = sets.beneficialIds.filter(id => !used.has(id))

  return {
    valid: presentedNotRetrieved.length === 0 && usedNotPresented.length === 0 && beneficialNotUsed.length === 0,
    presentedNotRetrieved,
    usedNotPresented,
    beneficialNotUsed,
  }
}

/**
 * Compute single-run counterfactual leave-one-out contribution Delta U_i = J(A) - J(A \ {i}) (FB-03).
 * @param fullScore - task score J(A; omega) with the target memory present.
 * @param ablatedScore - task score J(A \ {i}; omega) with the target memory removed.
 * @returns signed marginal contribution.
 */
export function leaveOneOutContribution(fullScore: number, ablatedScore: number): number {
  assertFinite(fullScore, 'fullScore')
  assertFinite(ablatedScore, 'ablatedScore')
  return fullScore - ablatedScore
}

/**
 * Estimate expected leave-one-out contribution E_xi[J(A; xi) - J(A \ {m_k}; xi)] over paired runs (MATH-063).
 * @param pairedObservations - non-empty array of paired (fullScore, ablatedScore) rollouts.
 * @returns mean contribution, standard error, and sample count.
 */
export function leaveOneOutExpectedContribution(
  pairedObservations: readonly PairedLooObservation[],
): LeaveOneOutSummary {
  if (pairedObservations.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'leaveOneOutExpectedContribution requires at least one paired rollout')
  }
  const diffs = pairedObservations.map((obs, idx) => {
    assertFinite(obs.fullScore, `paired[${idx}].fullScore`)
    assertFinite(obs.ablatedScore, `paired[${idx}].ablatedScore`)
    return obs.fullScore - obs.ablatedScore
  })
  const n = diffs.length
  const mean = diffs.reduce((acc, d) => acc + d, 0) / n
  if (n === 1) {
    return { meanContribution: mean, standardError: 0, sampleCount: 1 }
  }
  let sumSq = 0
  for (const d of diffs) {
    const dev = d - mean
    sumSq += dev * dev
  }
  const sampleVariance = sumSq / (n - 1)
  return {
    meanContribution: mean,
    standardError: Math.sqrt(sampleVariance / n),
    sampleCount: n,
  }
}

function factorial(n: number): number {
  let result = 1
  for (let i = 2; i <= n; i += 1) result *= i
  return result
}

/**
 * Compute exact cooperative-game Shapley values phi_k over all 2^|A| subsets (MATH-064).
 * Capped at |A| <= 16 to avoid exponential blowup; use `monteCarloShapleyValues` for larger sets.
 * @param itemIds - unique memory IDs in coalition A (0 <= |A| <= 16).
 * @param valueFn - deterministic characteristic function J(subsetIds).
 * @returns exact Shapley values, full/empty coalition values, and efficiency check residual.
 */
export function exactShapleyValues(
  itemIds: readonly string[],
  valueFn: (subsetIds: readonly string[]) => number,
): ExactShapleyResult {
  const n = itemIds.length
  if (n > 16) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `exactShapleyValues supports at most 16 items (received ${n}); use monteCarloShapleyValues for larger coalitions`,
    )
  }
  const seen = new Set<string>()
  for (const id of itemIds) {
    if (seen.has(id)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate item ID '${id}' in exactShapleyValues`)
    }
    seen.add(id)
  }

  if (n === 0) {
    const emptyValue = assertFinite(valueFn([]), 'J(empty)')
    return { values: [], fullValue: emptyValue, emptyValue, efficiencyResidual: 0 }
  }

  const subsetCount = 1 << n
  const subsetValues = new Array<number>(subsetCount)
  const popcount = new Array<number>(subsetCount).fill(0)

  for (let mask = 0; mask < subsetCount; mask += 1) {
    if (mask > 0) {
      popcount[mask] = (popcount[mask >> 1] ?? 0) + (mask & 1)
    }
    const subset: string[] = []
    for (let i = 0; i < n; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        const id = itemIds[i]
        if (id !== undefined) subset.push(id)
      }
    }
    subsetValues[mask] = assertFinite(valueFn(subset), `J(mask=${mask})`)
  }

  const fact = Array.from({ length: n + 1 }, (_, k) => factorial(k))
  const nFact = fact[n] ?? 1
  const weightsBySize = Array.from({ length: n }, (_, bSize) => ((fact[bSize] ?? 1) * (fact[n - bSize - 1] ?? 1)) / nFact)

  const values: { readonly id: string; readonly shapleyValue: number }[] = []
  let sumPhi = 0
  for (let k = 0; k < n; k += 1) {
    const bit = 1 << k
    let phi = 0
    for (let mask = 0; mask < subsetCount; mask += 1) {
      if ((mask & bit) !== 0) continue
      const bSize = popcount[mask] ?? 0
      const weight = weightsBySize[bSize] ?? 0
      const marginal = (subsetValues[mask | bit] ?? 0) - (subsetValues[mask] ?? 0)
      phi += weight * marginal
    }
    sumPhi += phi
    const id = itemIds[k]
    if (id !== undefined) {
      values.push({ id, shapleyValue: phi })
    }
  }

  const emptyValue = subsetValues[0] ?? 0
  const fullValue = subsetValues[subsetCount - 1] ?? 0
  return {
    values,
    fullValue,
    emptyValue,
    efficiencyResidual: Math.abs(sumPhi - (fullValue - emptyValue)),
  }
}

/** Deterministic SplitMix32 PRNG producing uniform floats in [0, 1) identically across platforms. */
function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0
  return (): number => {
    state = (state + 0x9e3779b9) >>> 0
    let z = state
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0
    return ((z ^ (z >>> 16)) >>> 0) / 4294967296
  }
}

/**
 * Estimate Shapley values via deterministic seeded Monte-Carlo permutation sampling (MATH-064).
 * @param itemIds - unique memory IDs in coalition A.
 * @param valueFn - characteristic function J(subsetIds).
 * @param numPermutations - number of random orderings >= 1.
 * @param seed - deterministic unsigned 32-bit integer PRNG seed.
 * @returns per-item Shapley estimates, standard errors, permutation count, and seed.
 */
export function monteCarloShapleyValues(
  itemIds: readonly string[],
  valueFn: (subsetIds: readonly string[]) => number,
  numPermutations: number,
  seed = 42,
): MonteCarloShapleyResult {
  assertIntegerAtLeast(numPermutations, 1, 'numPermutations')
  assertFinite(seed, 'seed')
  const n = itemIds.length
  const seen = new Set<string>()
  for (const id of itemIds) {
    if (seen.has(id)) {
      throw new MemoryMathError('INVALID_PARAMETERS', `Duplicate item ID '${id}' in monteCarloShapleyValues`)
    }
    seen.add(id)
  }
  if (n === 0) {
    return { values: [], numPermutations, seed }
  }

  const rng = createSeededPrng(seed)
  const indexById = new Map(itemIds.map((id, i) => [id, i]))
  const means = new Array<number>(n).fill(0)
  const m2 = new Array<number>(n).fill(0)
  const baseValue = assertFinite(valueFn([]), 'J(empty)')

  for (let p = 1; p <= numPermutations; p += 1) {
    const perm = [...itemIds]
    for (let i = n - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1))
      const tmp = perm[i]
      const swap = perm[j]
      if (tmp !== undefined && swap !== undefined) {
        perm[i] = swap
        perm[j] = tmp
      }
    }

    let prevVal = baseValue
    const prefix: string[] = []
    for (const [step, id] of perm.entries()) {
      prefix.push(id)
      const currVal = assertFinite(valueFn(prefix), `J(perm=${p}, step=${step})`)
      const marginal = currVal - prevVal
      prevVal = currVal

      const idx = indexById.get(id)
      if (idx !== undefined) {
        const oldMean = means[idx] ?? 0
        const delta = marginal - oldMean
        const newMean = oldMean + delta / p
        means[idx] = newMean
        m2[idx] = (m2[idx] ?? 0) + delta * (marginal - newMean)
      }
    }
  }

  const values = itemIds.map((id, idx) => {
    const mean = means[idx] ?? 0
    const se = numPermutations > 1 ? Math.sqrt((m2[idx] ?? 0) / ((numPermutations - 1) * numPermutations)) : 0
    return { id, shapleyValue: mean, standardError: se }
  })

  return { values, numPermutations, seed }
}

/**
 * Execute one discrete POMDP Bayesian belief filter update (MATH-065).
 * b_{t+1}(s') = eta * O(o_{t+1} | s', a_t) * sum_s T(s' | s, a_t) * b_t(s).
 * @param priorBelief - prior state distribution b_t(s) of length S summing to 1.
 * @param transitionMatrix - row-stochastic S x S matrix where entry [s][s'] = T(s' | s, a_t).
 * @param observationLikelihoods - non-negative observation likelihoods O(o_{t+1} | s', a_t) of length S.
 * @returns normalized posterior belief, marginal observation probability, and normalizer eta.
 */
export function pomdpBeliefUpdate(
  priorBelief: readonly number[],
  transitionMatrix: readonly (readonly number[])[],
  observationLikelihoods: readonly number[],
): PomdpBeliefUpdateResult {
  assertProbabilityDistribution(priorBelief, 'priorBelief', 1e-6)
  const sCount = priorBelief.length
  if (transitionMatrix.length !== sCount || observationLikelihoods.length !== sCount) {
    throw new MemoryMathError(
      'DIMENSION_MISMATCH',
      `POMDP dimensions mismatch: S=${sCount}, T rows=${transitionMatrix.length}, O len=${observationLikelihoods.length}`,
    )
  }
  for (const [s, row] of transitionMatrix.entries()) {
    if (row.length !== sCount) {
      throw new MemoryMathError('DIMENSION_MISMATCH', `transitionMatrix[${s}] must have length ${sCount}`)
    }
    assertProbabilityDistribution(row, `transitionMatrix[${s}]`, 1e-6)
    const obsL = observationLikelihoods[s] ?? Number.NaN
    assertNonNegative(obsL, `observationLikelihoods[${s}]`)
  }

  const unnormalized = new Array<number>(sCount).fill(0)
  let obsProb = 0
  for (let sNext = 0; sNext < sCount; sNext += 1) {
    let predicted = 0
    for (let s = 0; s < sCount; s += 1) {
      predicted += (transitionMatrix[s]?.[sNext] ?? 0) * (priorBelief[s] ?? 0)
    }
    const mass = (observationLikelihoods[sNext] ?? 0) * predicted
    unnormalized[sNext] = mass
    obsProb += mass
  }

  if (obsProb <= 0) {
    throw new MemoryMathError(
      'EMPTY_DENOMINATOR',
      'POMDP observation has zero marginal likelihood under predicted belief; posterior undefined',
    )
  }
  const eta = 1 / obsProb
  return {
    posterior: unnormalized.map(m => m * eta),
    observationProbability: obsProb,
    normalizerEta: eta,
  }
}

/**
 * Evaluate finite-horizon discounted memory control objective (MATH-066).
 * sum_{t=0}^{T} gamma^t (u_t - lambda_c c_t - lambda_l l_t - lambda_e e_t).
 * @param steps - ordered trajectory steps t = 0..T.
 * @param discountGamma - discount factor gamma in [0, 1].
 * @param weights - non-negative unit conversion weights.
 * @returns discounted cumulative objective value.
 */
export function discountedControlObjective(
  steps: readonly ControlTrajectoryStep[],
  discountGamma: number,
  weights: ControlObjectiveWeights,
): number {
  assertInRange(discountGamma, 0, 1, 'discountGamma')
  assertNonNegative(weights.costWeight, 'weights.costWeight')
  assertNonNegative(weights.latencyWeight, 'weights.latencyWeight')
  assertNonNegative(weights.errorWeight, 'weights.errorWeight')
  let total = 0
  let factor = 1
  for (const [t, step] of steps.entries()) {
    assertFinite(step.taskUtility, `steps[${t}].taskUtility`)
    assertNonNegative(step.resourceCost, `steps[${t}].resourceCost`)
    assertNonNegative(step.latency, `steps[${t}].latency`)
    assertNonNegative(step.errorLoss, `steps[${t}].errorLoss`)
    const net = step.taskUtility
      - weights.costWeight * step.resourceCost
      - weights.latencyWeight * step.latency
      - weights.errorWeight * step.errorLoss
    total += factor * net
    factor *= discountGamma
  }
  return total
}

/**
 * Compute exact discrete Value of Information VOI(R) for a candidate retrieval operation (MATH-067).
 * VOI(R) = E_{z ~ p(z|b,R)}[max_a E_{s ~ b_z} U(a, s)] - max_a E_{s ~ b} U(a, s) - C(R).
 * @param priorBelief - prior state distribution b(s) of length S summing to 1.
 * @param utilityMatrix - A x S matrix where entry [a][s] = U(a, s).
 * @param observationModel - Z x S matrix where entry [z][s] = P(z | s, R); each column s must sum to 1 over z.
 * @param queryCost - non-negative retrieval cost C(R) >= 0.
 * @returns net VOI, gross information value, baseline utility, expected posterior utility, and cost.
 */
export function discreteValueOfInformation(
  priorBelief: readonly number[],
  utilityMatrix: readonly (readonly number[])[],
  observationModel: readonly (readonly number[])[],
  queryCost: number,
): ValueOfInformationResult {
  assertProbabilityDistribution(priorBelief, 'priorBelief', 1e-6)
  assertNonNegative(queryCost, 'queryCost')
  const sCount = priorBelief.length
  if (utilityMatrix.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'utilityMatrix must contain at least one action')
  }
  if (observationModel.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'observationModel must contain at least one observation outcome')
  }

  for (let a = 0; a < utilityMatrix.length; a += 1) {
    const row = utilityMatrix[a]
    if (row === undefined || row.length !== sCount) {
      throw new MemoryMathError('DIMENSION_MISMATCH', `utilityMatrix[${a}] must have length ${sCount}`)
    }
    for (let s = 0; s < sCount; s += 1) {
      assertFinite(row[s] ?? Number.NaN, `utilityMatrix[${a}][${s}]`)
    }
  }

  const zCount = observationModel.length
  for (let z = 0; z < zCount; z += 1) {
    const row = observationModel[z]
    if (row === undefined || row.length !== sCount) {
      throw new MemoryMathError('DIMENSION_MISMATCH', `observationModel[${z}] must have length ${sCount}`)
    }
    for (let s = 0; s < sCount; s += 1) {
      assertInRange(row[s] ?? Number.NaN, 0, 1, `observationModel[${z}][${s}]`)
    }
  }
  // Verify each column s sums to 1 across observations z: sum_z P(z | s, R) = 1.
  for (let s = 0; s < sCount; s += 1) {
    const col = observationModel.map(row => row[s] ?? 0)
    assertProbabilityDistribution(col, `observationModel[:][${s}]`, 1e-6)
  }

  const bestExpectedUtility = (belief: readonly number[]): number => {
    let best = -Infinity
    for (const row of utilityMatrix) {
      let eu = 0
      for (let s = 0; s < sCount; s += 1) {
        eu += (belief[s] ?? 0) * (row[s] ?? 0)
      }
      if (eu > best) best = eu
    }
    return best
  }

  const baselineExpectedUtility = bestExpectedUtility(priorBelief)
  let expectedPosteriorUtility = 0

  for (const obsRow of observationModel) {
    let pz = 0
    const joint = new Array<number>(sCount)
    for (let s = 0; s < sCount; s += 1) {
      const val = (priorBelief[s] ?? 0) * (obsRow[s] ?? 0)
      joint[s] = val
      pz += val
    }
    if (pz <= 0) continue
    const posterior = joint.map(v => v / pz)
    expectedPosteriorUtility += pz * bestExpectedUtility(posterior)
  }

  const grossInformationValue = expectedPosteriorUtility - baselineExpectedUtility
  return {
    voi: grossInformationValue - queryCost,
    grossInformationValue,
    baselineExpectedUtility,
    expectedPosteriorUtility,
    queryCost,
  }
}

function resolveImportanceWeight(
  sample: LoggedBanditSample,
  idx: number,
  clipMaxWeight: number | null,
): { readonly weight: number; readonly clipped: boolean } {
  assertInRange(sample.targetPolicyProb, 0, 1, `samples[${idx}].targetPolicyProb`)
  assertFinite(sample.behaviorPropensity, `samples[${idx}].behaviorPropensity`)
  assertFinite(sample.reward, `samples[${idx}].reward`)
  if (sample.behaviorPropensity <= 0 || sample.behaviorPropensity > 1) {
    throw new MemoryMathError(
      'INVALID_SUPPORT',
      `Logged propensity samples[${idx}].behaviorPropensity must lie in (0, 1] (support condition), received ${sample.behaviorPropensity}`,
    )
  }
  const rawWeight = sample.targetPolicyProb / sample.behaviorPropensity
  if (clipMaxWeight !== null && rawWeight > clipMaxWeight) {
    return { weight: clipMaxWeight, clipped: true }
  }
  return { weight: rawWeight, clipped: false }
}

/**
 * Compute Inverse Propensity Scoring (IPS) off-policy value estimate (MATH-068, MATH-069).
 * Strictly enforces logged propensity support mu_i > 0 and explicitly reports any clipping threshold.
 * @param samples - non-empty array of logged (pi, mu > 0, reward) samples.
 * @param options - optional upper importance-weight clipping threshold.
 * @returns IPS estimate, effective sample size, and clipping diagnostics.
 */
export function ipsEstimate(
  samples: readonly LoggedBanditSample[],
  options: OffPolicyEstimateOptions = {},
): OffPolicyEstimateResult {
  if (samples.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'ipsEstimate requires at least one logged sample')
  }
  const clipMax = options.clipMaxWeight ?? null
  if (clipMax !== null) assertPositive(clipMax, 'clipMaxWeight')

  let sumWeightedReward = 0
  let sumWeights = 0
  let sumWeightsSq = 0
  let clippedCount = 0

  for (const [i, sample] of samples.entries()) {
    const { weight, clipped } = resolveImportanceWeight(sample, i, clipMax)
    if (clipped) clippedCount += 1
    sumWeightedReward += weight * sample.reward
    sumWeights += weight
    sumWeightsSq += weight * weight
  }

  return {
    estimate: sumWeightedReward / samples.length,
    sampleCount: samples.length,
    effectiveSampleSize: sumWeightsSq > 0 ? (sumWeights * sumWeights) / sumWeightsSq : 0,
    clippedCount,
    clippingThreshold: clipMax,
    unclipped: clipMax === null,
  }
}

/**
 * Compute direct-method expected reward sum_a pi(a | x) * r_hat(x, a) for Doubly Robust evaluation.
 * @param actionPredictions - action target probabilities (summing to 1) paired with reward predictions.
 * @returns scalar direct-method expectation.
 */
export function computeDirectMethodValue(
  actionPredictions: readonly { readonly targetPolicyProb: number; readonly estimatedReward: number }[],
): number {
  assertProbabilityDistribution(
    actionPredictions.map(a => a.targetPolicyProb),
    'actionPredictions.targetPolicyProb',
    1e-6,
  )
  let total = 0
  for (const [i, entry] of actionPredictions.entries()) {
    assertFinite(entry.estimatedReward, `actionPredictions[${i}].estimatedReward`)
    total += entry.targetPolicyProb * entry.estimatedReward
  }
  return total
}

/**
 * Compute Doubly Robust (DR) off-policy value estimate (MATH-070, [T18]).
 * V_DR(pi) = (1/N) sum_i [ DM_i + (pi(a_i|x_i) / mu_i) * (r_i - r_hat(x_i, a_i)) ].
 * Strictly enforces logged support mu_i > 0 and reports any importance-weight clipping threshold.
 * @param samples - non-empty array of DR-augmented logged samples.
 * @param options - optional upper importance-weight clipping threshold.
 * @returns DR estimate, effective sample size, and clipping diagnostics.
 */
export function doublyRobustEstimate(
  samples: readonly DoublyRobustSample[],
  options: OffPolicyEstimateOptions = {},
): OffPolicyEstimateResult {
  if (samples.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'doublyRobustEstimate requires at least one logged sample')
  }
  const clipMax = options.clipMaxWeight ?? null
  if (clipMax !== null) assertPositive(clipMax, 'clipMaxWeight')

  let sumTerms = 0
  let sumWeights = 0
  let sumWeightsSq = 0
  let clippedCount = 0

  for (const [i, sample] of samples.entries()) {
    const { weight, clipped } = resolveImportanceWeight(sample, i, clipMax)
    assertFinite(sample.predictedRewardChosen, `samples[${i}].predictedRewardChosen`)
    assertFinite(sample.directMethodValue, `samples[${i}].directMethodValue`)
    if (clipped) clippedCount += 1
    sumTerms += sample.directMethodValue + weight * (sample.reward - sample.predictedRewardChosen)
    sumWeights += weight
    sumWeightsSq += weight * weight
  }

  return {
    estimate: sumTerms / samples.length,
    sampleCount: samples.length,
    effectiveSampleSize: sumWeightsSq > 0 ? (sumWeights * sumWeights) / sumWeightsSq : 0,
    clippedCount,
    clippingThreshold: clipMax,
    unclipped: clipMax === null,
  }
}

/**
 * Select the minimum-loss model satisfying the task error ceiling E_hat_m(x) <= epsilon_x (MATH-073).
 * Never picks an infeasible model; returns explicit `defer_or_clarify` when no model qualifies.
 * @param candidates - available model candidates with independent cost, latency, and error estimates.
 * @param errorCeiling - maximum tolerable error risk epsilon_x in [0, 1].
 * @param weights - non-negative latency and error loss conversion weights.
 * @returns optimal feasible selection or explicit infeasible deferral result.
 */
export function selectOptimalModel(
  candidates: readonly ModelRoutingCandidate[],
  errorCeiling: number,
  weights: ModelRoutingWeights,
): ModelRoutingResult {
  assertInRange(errorCeiling, 0, 1, 'errorCeiling')
  assertNonNegative(weights.latencyWeight, 'weights.latencyWeight')
  assertNonNegative(weights.errorWeight, 'weights.errorWeight')

  let best: ModelRoutingCandidate | null = null
  let bestLoss = Number.POSITIVE_INFINITY

  for (const [i, cand] of candidates.entries()) {
    assertNonNegative(cand.estimatedCost, `candidates[${i}].estimatedCost`)
    assertNonNegative(cand.estimatedLatency, `candidates[${i}].estimatedLatency`)
    assertInRange(cand.estimatedError, 0, 1, `candidates[${i}].estimatedError`)
    if (cand.estimatedError > errorCeiling) continue

    const loss = cand.estimatedCost
      + weights.latencyWeight * cand.estimatedLatency
      + weights.errorWeight * cand.estimatedError
    if (
      best === null
      || loss < bestLoss
      || (loss === bestLoss && compareStringsDeterministic(cand.modelId, best.modelId) < 0)
    ) {
      best = cand
      bestLoss = loss
    }
  }

  if (best === null) {
    return {
      feasible: false,
      selected: null,
      loss: null,
      fallbackAction: 'defer_or_clarify',
    }
  }

  return {
    feasible: true,
    selected: best,
    loss: bestLoss,
    fallbackAction: 'none',
  }
}

/**
 * Compute maintenance replay priority s_replay(m) (LIFE-01).
 * s_replay = (alpha_i I + alpha_g G + alpha_c C + alpha_d D_drift) / (cost + eps).
 * @param signals - non-negative importance, gap, conflict, drift, and cost values.
 * @param weights - non-negative signal weights.
 * @param eps - positive denominator guard > 0 (default 1e-6).
 * @returns non-negative replay priority score.
 */
export function replayPriorityScore(
  signals: ReplayPrioritySignals,
  weights: ReplayPriorityWeights,
  eps = 1e-6,
): number {
  assertNonNegative(signals.importance, 'signals.importance')
  assertNonNegative(signals.gap, 'signals.gap')
  assertNonNegative(signals.conflictValue, 'signals.conflictValue')
  assertNonNegative(signals.drift, 'signals.drift')
  assertNonNegative(signals.cost, 'signals.cost')
  assertNonNegative(weights.importanceWeight, 'weights.importanceWeight')
  assertNonNegative(weights.gapWeight, 'weights.gapWeight')
  assertNonNegative(weights.conflictWeight, 'weights.conflictWeight')
  assertNonNegative(weights.driftWeight, 'weights.driftWeight')
  assertPositive(eps, 'eps')

  const numerator = weights.importanceWeight * signals.importance
    + weights.gapWeight * signals.gap
    + weights.conflictWeight * signals.conflictValue
    + weights.driftWeight * signals.drift
  return numerator / (signals.cost + eps)
}

function validateBinaryPredictionsAndLabels(
  predictions: readonly number[],
  labels: readonly (0 | 1)[],
  fnName: string,
): void {
  if (predictions.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', `${fnName} requires at least one labeled sample`)
  }
  if (predictions.length !== labels.length) {
    throw new MemoryMathError(
      'DIMENSION_MISMATCH',
      `${fnName}: predictions (${predictions.length}) and labels (${labels.length}) lengths differ`,
    )
  }
  for (const [i, p] of predictions.entries()) {
    const y: number = labels[i] ?? Number.NaN
    assertInRange(p, 0, 1, `predictions[${i}]`)
    if (y !== 0 && y !== 1) {
      throw new MemoryMathError('OUT_OF_DOMAIN', `labels[${i}] must be 0 or 1, received ${String(y)}`)
    }
  }
}

/**
 * Compute Brier score (1/n) sum_i (p_i - y_i)^2 for binary probabilistic predictions (MATH-071).
 * @param predictions - predicted probabilities p_i in [0, 1].
 * @param labels - binary ground-truth labels y_i in {0, 1}.
 * @returns Brier score in [0, 1].
 */
export function brierScore(predictions: readonly number[], labels: readonly (0 | 1)[]): number {
  validateBinaryPredictionsAndLabels(predictions, labels, 'brierScore')
  let sumSq = 0
  for (let i = 0; i < predictions.length; i += 1) {
    const diff = (predictions[i] ?? 0) - (labels[i] ?? 0)
    sumSq += diff * diff
  }
  return sumSq / predictions.length
}

/**
 * Compute mean binary negative log-likelihood with numerical probability clamping (MATH-071).
 * @param predictions - predicted probabilities p_i in [0, 1].
 * @param labels - binary ground-truth labels y_i in {0, 1}.
 * @param eps - clamping margin in (0, 0.5), defaults to 1e-12.
 * @returns non-negative mean NLL in nats.
 */
export function binaryNll(
  predictions: readonly number[],
  labels: readonly (0 | 1)[],
  eps = 1e-12,
): number {
  validateBinaryPredictionsAndLabels(predictions, labels, 'binaryNll')
  assertFinite(eps, 'eps')
  if (eps <= 0 || eps >= 0.5) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `eps must be in (0, 0.5), received ${eps}`)
  }
  let total = 0
  for (let i = 0; i < predictions.length; i += 1) {
    const p = clip(predictions[i] ?? 0, eps, 1 - eps)
    const y = labels[i] ?? 0
    total -= y === 1 ? Math.log(p) : Math.log(1 - p)
  }
  return total / predictions.length
}

/**
 * Compute Expected Calibration Error ECE = sum_{b=1}^B (|I_b|/n) |acc(I_b) - conf(I_b)| (MATH-072, [T19]).
 * @param predictions - predicted probabilities p_i in [0, 1].
 * @param labels - binary ground-truth labels y_i in {0, 1}.
 * @param numBins - positive bin count B >= 1 (default 10).
 * @param strategy - 'uniform' equal-width bins on [0, 1] (default) or 'quantile' equal-mass bins.
 * @returns ECE value and per-bin accuracy/confidence breakdown.
 */
export function expectedCalibrationError(
  predictions: readonly number[],
  labels: readonly (0 | 1)[],
  numBins = 10,
  strategy: 'uniform' | 'quantile' = 'uniform',
): EceResult {
  validateBinaryPredictionsAndLabels(predictions, labels, 'expectedCalibrationError')
  assertIntegerAtLeast(numBins, 1, 'numBins')
  const n = predictions.length

  const binSamples: { p: number; y: number }[][] = Array.from({ length: numBins }, () => [])
  const bounds: { lo: number; hi: number }[] = []

  if (strategy === 'uniform') {
    for (let b = 0; b < numBins; b += 1) {
      bounds.push({ lo: b / numBins, hi: (b + 1) / numBins })
    }
    for (let i = 0; i < n; i += 1) {
      const p = predictions[i] ?? 0
      const y = labels[i] ?? 0
      const idx = Math.min(numBins - 1, Math.floor(p * numBins))
      binSamples[idx]?.push({ p, y })
    }
  } else {
    const pairs = predictions.map((p, i) => ({ p, y: labels[i] ?? 0 }))
      .sort((a, b) => a.p - b.p)
    for (let b = 0; b < numBins; b += 1) {
      const start = Math.floor((b * n) / numBins)
      const end = Math.floor(((b + 1) * n) / numBins)
      const slice = pairs.slice(start, end)
      binSamples[b] = slice
      const lo = slice[0]?.p ?? 0
      const hi = slice[slice.length - 1]?.p ?? 0
      bounds.push({ lo, hi })
    }
  }

  let ece = 0
  const bins: EceBinSummary[] = []
  for (let b = 0; b < numBins; b += 1) {
    const list = binSamples[b] ?? []
    const bound = bounds[b] ?? { lo: 0, hi: 0 }
    if (list.length === 0) {
      bins.push({
        binIndex: b,
        lowerBound: bound.lo,
        upperBound: bound.hi,
        count: 0,
        accuracy: null,
        confidence: null,
      })
      continue
    }
    let accSum = 0
    let confSum = 0
    for (const item of list) {
      accSum += item.y
      confSum += item.p
    }
    const accuracy = accSum / list.length
    const confidence = confSum / list.length
    ece += (list.length / n) * Math.abs(accuracy - confidence)
    bins.push({
      binIndex: b,
      lowerBound: bound.lo,
      upperBound: bound.hi,
      count: list.length,
      accuracy,
      confidence,
    })
  }

  return { ece, numBins, strategy, bins }
}

/**
 * Compute Recall@K = |R_q intersect TopK(q)| / |R_q| (EVAL-01).
 * When |R_q| === 0, explicitly returns `status: 'not_applicable_abstention'` and `value: null`
 * rather than fabricating 1.0 on division by zero.
 * @param relevantIds - gold required evidence IDs R_q.
 * @param retrievedIds - ranked retrieved IDs (deduplicated within top K).
 * @param k - positive cutoff K >= 1.
 * @returns Recall@K result with explicit abstention handling.
 */
export function recallAtK(
  relevantIds: readonly string[],
  retrievedIds: readonly string[],
  k: number,
): RecallAtKResult {
  assertIntegerAtLeast(k, 1, 'k')
  const gold = new Set(relevantIds)
  if (gold.size === 0) {
    return {
      status: 'not_applicable_abstention',
      value: null,
      hits: 0,
      relevantCount: 0,
      k,
    }
  }
  const topK = new Set(retrievedIds.slice(0, k))
  let hits = 0
  for (const id of gold) {
    if (topK.has(id)) hits += 1
  }
  return {
    status: 'defined',
    value: hits / gold.size,
    hits,
    relevantCount: gold.size,
    k,
  }
}

/**
 * Compute Mean Reciprocal Rank MRR = (1/|Q|) sum_{q in Q} (1/r_q) with 1-based ranks (EVAL-02).
 * Queries with no relevant item in `retrievedIds` contribute 0.
 * @param queries - non-empty array of query relevance/retrieval pairs.
 * @returns MRR in [0, 1].
 */
export function meanReciprocalRank(queries: readonly MrrQueryInput[]): number {
  if (queries.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'meanReciprocalRank requires at least one query')
  }
  let sumRr = 0
  for (const q of queries) {
    const gold = new Set(q.relevantIds)
    if (gold.size === 0) continue
    for (let i = 0; i < q.retrievedIds.length; i += 1) {
      const id = q.retrievedIds[i]
      if (id !== undefined && gold.has(id)) {
        sumRr += 1 / (i + 1)
        break
      }
    }
  }
  return sumRr / queries.length
}

/**
 * Compute Discounted Cumulative Gain DCG@K = sum_{i=1}^K (2^{rel_i} - 1) / log2(i + 1) (EVAL-03).
 * @param gradedRelevances - non-negative gold relevance labels ordered by rank position (1-based i = index + 1).
 * @param k - positive cutoff K >= 1.
 * @returns non-negative DCG@K value.
 */
export function dcgAtK(gradedRelevances: readonly number[], k: number): number {
  assertIntegerAtLeast(k, 1, 'k')
  const limit = Math.min(k, gradedRelevances.length)
  let sum = 0
  for (let i = 0; i < limit; i += 1) {
    const rel = gradedRelevances[i] ?? 0
    assertNonNegative(rel, `gradedRelevances[${i}]`)
    const gain = (2 ** rel) - 1
    const discount = Math.log2(i + 2)
    sum += gain / discount
  }
  return sum
}

/**
 * Compute Normalized Discounted Cumulative Gain nDCG@K = DCG@K / IDCG@K (EVAL-03).
 * Returns `status: 'not_applicable_no_positives'` and `value: null` when IDCG@K === 0.
 * @param rankedRelevances - gold relevance labels in system-ranked order.
 * @param allCandidateRelevances - all gold relevance labels for the query (used to compute ideal IDCG@K).
 * @param k - positive cutoff K >= 1.
 * @returns nDCG@K, DCG@K, IDCG@K, and status.
 */
export function ndcgAtK(
  rankedRelevances: readonly number[],
  allCandidateRelevances: readonly number[],
  k: number,
): NdcgAtKResult {
  assertIntegerAtLeast(k, 1, 'k')
  for (const [i, r] of allCandidateRelevances.entries()) {
    assertNonNegative(r, `allCandidateRelevances[${i}]`)
  }
  const dcg = dcgAtK(rankedRelevances, k)
  const ideal = [...allCandidateRelevances].sort((a, b) => b - a)
  const idcg = dcgAtK(ideal, k)
  if (idcg === 0) {
    return {
      status: 'not_applicable_no_positives',
      value: null,
      dcg,
      idcg,
      k,
    }
  }
  return {
    status: 'defined',
    value: dcg / idcg,
    dcg,
    idcg,
    k,
  }
}

/**
 * Compute factual extraction Precision, Recall, and F1 with strict 0/0 -> NA semantics (EVAL-04).
 * Never substitutes 0 or 1 when N_accepted === 0 or N_required === 0.
 * @param counts - supported/accepted and recovered/required fact counts.
 * @returns precision, recall, and F1 each explicitly tagged `'defined' | 'na'`.
 */
export function factPrecisionRecall(counts: FactQualityCounts): FactPrecisionRecallResult {
  assertIntegerAtLeast(counts.supportedAccepted, 0, 'supportedAccepted')
  assertIntegerAtLeast(counts.acceptedTotal, 0, 'acceptedTotal')
  assertIntegerAtLeast(counts.requiredRecovered, 0, 'requiredRecovered')
  assertIntegerAtLeast(counts.requiredTotal, 0, 'requiredTotal')
  if (counts.supportedAccepted > counts.acceptedTotal) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `supportedAccepted (${counts.supportedAccepted}) cannot exceed acceptedTotal (${counts.acceptedTotal})`,
    )
  }
  if (counts.requiredRecovered > counts.requiredTotal) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `requiredRecovered (${counts.requiredRecovered}) cannot exceed requiredTotal (${counts.requiredTotal})`,
    )
  }

  const precision: DefinedOrNaMetric = counts.acceptedTotal === 0
    ? { status: 'na', value: null }
    : { status: 'defined', value: counts.supportedAccepted / counts.acceptedTotal }
  const recall: DefinedOrNaMetric = counts.requiredTotal === 0
    ? { status: 'na', value: null }
    : { status: 'defined', value: counts.requiredRecovered / counts.requiredTotal }

  let f1: DefinedOrNaMetric
  if (precision.value !== null && recall.value !== null && precision.value + recall.value > 0) {
    f1 = { status: 'defined', value: (2 * precision.value * recall.value) / (precision.value + recall.value) }
  } else {
    f1 = { status: 'na', value: null }
  }

  return { precision, recall, f1 }
}

/**
 * Compute selective prediction Coverage(theta) and SelectiveRisk(theta) (EVAL-05, EVAL-06).
 * Explicitly returns `selectiveRisk: { status: 'na', value: null }` when Coverage(theta) === 0
 * instead of falsely reporting zero risk.
 * @param samples - non-empty array of (adequacyScore, errorLoss) entries.
 * @param threshold - decision threshold theta.
 * @returns coverage, covered count, total count, and conditional selective risk.
 */
export function selectiveCoverageAndRisk(
  samples: readonly SelectivePredictionSample[],
  threshold: number,
): SelectiveRiskResult {
  if (samples.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'selectiveCoverageAndRisk requires at least one sample')
  }
  assertFinite(threshold, 'threshold')

  let coveredCount = 0
  let lossSum = 0
  for (const [i, s] of samples.entries()) {
    assertFinite(s.adequacyScore, `samples[${i}].adequacyScore`)
    assertNonNegative(s.errorLoss, `samples[${i}].errorLoss`)
    if (s.adequacyScore >= threshold) {
      coveredCount += 1
      lossSum += s.errorLoss
    }
  }

  const coverage = coveredCount / samples.length
  const selectiveRisk: DefinedOrNaMetric = coveredCount === 0
    ? { status: 'na', value: null }
    : { status: 'defined', value: lossSum / coveredCount }

  return {
    coverage,
    coveredCount,
    totalCount: samples.length,
    selectiveRisk,
    threshold,
  }
}
