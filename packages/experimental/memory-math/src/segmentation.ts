/**
 * Segmentation, Bayesian Online Changepoint Detection (BOCPD), information
 * theory, Bayesian belief updates, bitemporal visibility, and canonical keys.
 *
 * Covers MATH-018 through MATH-024, MATH-027 through MATH-029, MATH-031,
 * SEG-01, SEM-02, SEM-03, DATA-01, IN-01, DB-01, DB-02, MATH-085, and COMM-01.
 */

import {
  type LogOddsQuantity,
  type LogitQuantity,
  MemoryMathError,
  type ProbabilityQuantity,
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
  createLogOdds,
  createLogit,
  createProbability,
  logSumExp,
  sha256Hex,
  sigmoid,
} from './quantities.ts'

/** Input features for logistic event boundary prediction (MATH-019). */
export interface BoundaryFeatures {
  /** Topic distance d_i^topic in [0, 1]. */
  readonly topicDistance: number
  /** Elapsed time gap g_i >= 0 in seconds since previous message. */
  readonly gapSeconds: number
  /** Goal-change classification score c_i in [0, 1]. */
  readonly goalChangeScore: number
  /** Entity-set change score u_i in [0, 1]. */
  readonly entityChangeScore: number
}

/** Learned or configured weights for logistic boundary prediction (MATH-019). */
export interface BoundaryWeights {
  /** Intercept term b. */
  readonly intercept: number
  /** Weight beta_z for topic distance. */
  readonly topicWeight: number
  /** Weight beta_g for log(1 + g_i / g_0). */
  readonly gapWeight: number
  /** Positive scale parameter g_0 > 0 in seconds making g_i / g_0 dimensionless. */
  readonly gapScaleSeconds: number
  /** Weight beta_c for goal-change score. */
  readonly goalWeight: number
  /** Weight beta_u for entity-change score. */
  readonly entityWeight: number
  /** Whether output has been empirically calibrated as a probability. */
  readonly calibrated?: boolean
}

/** Output of logistic boundary scoring (MATH-019). */
export interface BoundaryScoreResult {
  /** Pre-sigmoid linear combination logit. */
  readonly logit: LogitQuantity
  /** Sigmoid-mapped boundary score tagged with calibration status. */
  readonly probability: ProbabilityQuantity
}

/** Half-open message index interval [start, end) representing one candidate event segment. */
export interface MessageInterval {
  /** Inclusive 0-based start index. */
  readonly start: number
  /** Exclusive 0-based end index (end > start). */
  readonly end: number
}

/** Constraints defining the feasible segmentation set C (MATH-020). */
export interface SegmentationConstraints {
  /** Minimum segment length in messages (default 1). */
  readonly minSegmentLength?: number
  /** Maximum segment length in messages (default messageCount). */
  readonly maxSegmentLength?: number
  /** Atomic non-splittable [start, end) spans such as tool call/result pairs. */
  readonly atomicSpans?: readonly MessageInterval[]
}

/** Hyperparameters for the constrained segmentation objective (MATH-020). */
export interface SegmentationObjectiveParams {
  /** Over-segmentation penalty lambda >= 0 per segment. */
  readonly segmentPenaltyLambda: number
  /** Boundary logit reward weight mu >= 0. */
  readonly boundaryWeightMu: number
  /** Boundary probability clipping margin eps in (0, 0.5), default 1e-6. */
  readonly logitClipEps?: number
}

/** Result of exact constrained segmentation DP optimization (MATH-020). */
export interface SegmentationOptimizationResult {
  /** Globally optimal partition Pi* within feasible set C. */
  readonly segments: readonly MessageInterval[]
  /** Minimum objective value achieved by Pi*. */
  readonly objective: number
}

/** Segment interval cost weights (SEG-01). */
export interface SegmentIntervalCostWeights {
  /** Weight lambda_c >= 0 for incoherence cost. */
  readonly incoherenceWeight: number
  /** Weight lambda_l >= 0 for length cost. */
  readonly lengthWeight: number
  /** Weight lambda_g >= 0 for multi-goal cost. */
  readonly goalWeight: number
}

/** Predictive model interface for pre-observation-switch BOCPD (MATH-021). */
export interface BocpdPredictiveModel<TState, TObs> {
  /** Create initial prior sufficient-statistics state for a brand-new segment. */
  readonly createPriorState: () => TState
  /** Evaluate log predictive density log p(v_t | state) for an observation. */
  readonly logPredictiveDensity: (state: TState, obs: TObs) => number
  /** Return a new state updated with observation v_t without mutating prior state. */
  readonly updateState: (state: TState, obs: TObs) => TState
}

/** Configuration for pre-observation-switch BOCPD (MATH-021). */
export interface BocpdConfig {
  /** Prior hazard function H(r) in [0, 1] given current run length r >= 1. */
  readonly hazard: (runLength: number) => number
  /** Maximum tracked run length for pruning (default 512). */
  readonly maxRunLength?: number
  /** Drop states whose posterior mass falls below this threshold (default 1e-12). */
  readonly minPosteriorMass?: number
}

/** Snapshot produced by one BOCPD online step (MATH-021). */
export interface BocpdStepResult {
  /** 1-based observation index t. */
  readonly stepIndex: number
  /** Posterior probability P(r_t = 1 | v_{1:t}) that v_t starts a new segment. */
  readonly changepointProbability: ProbabilityQuantity
  /** Most probable run length argmax_r P(r_t = r | v_{1:t}). */
  readonly mapRunLength: number
  /** Expected run length E[r_t | v_{1:t}]. */
  readonly expectedRunLength: number
  /** Full normalized posterior distribution over surviving run lengths r >= 1. */
  readonly runLengthPosteriors: readonly { readonly runLength: number; readonly probability: number }[]
}

/** Conjugate Normal-Inverse-Gamma prior hyperparameters for diagonal-Gaussian BOCPD. */
export interface NormalInverseGammaPrior {
  /** Prior mean mu_0 per dimension. */
  readonly mu0: readonly number[]
  /** Prior precision weight kappa_0 > 0. */
  readonly kappa0: number
  /** Inverse-Gamma shape alpha_0 > 0. */
  readonly alpha0: number
  /** Inverse-Gamma scale beta_0 > 0 (provides explicit variance regularization). */
  readonly beta0: number
}

/** Immutable sufficient statistics for one diagonal Normal-Inverse-Gamma run-length hypothesis. */
export interface NormalInverseGammaState {
  /** Observation count in this segment hypothesis. */
  readonly count: number
  /** Current posterior mean per dimension. */
  readonly mean: readonly number[]
  /** Current posterior kappa_n. */
  readonly kappa: number
  /** Current posterior alpha_n. */
  readonly alpha: number
  /** Current posterior beta_n per dimension. */
  readonly beta: readonly number[]
}

/** Information unit for Shannon self-information, NLL, and KL divergence. */
export type InformationUnit = 'nats' | 'bits'

/** Independent evidence group for discounted log-odds belief update (MATH-028, SEM-03). */
export interface EvidenceGroupUpdate {
  /** Unique independent source-family identifier; duplicates in one batch are rejected. */
  readonly sourceGroupId: string
  /** Evidence likelihood ratio Lambda_g = P(E_g | H) / P(E_g | not H) > 0. */
  readonly likelihoodRatio: number
  /** Dependency/reliability discount omega_g in [0, 1] (default 1). */
  readonly discountWeight?: number
}

/** Result of Beta-Bernoulli conjugate update (MATH-029). */
export interface BetaBernoulliResult {
  /** Updated alpha pseudo-count (> 0). */
  readonly alpha: number
  /** Updated beta pseudo-count (> 0). */
  readonly beta: number
  /** Posterior mean E[theta] = alpha / (alpha + beta). */
  readonly mean: number
  /** Posterior variance alpha * beta / ((alpha + beta)^2 * (alpha + beta + 1)). */
  readonly variance: number
}

/** Bitemporal intervals [validFrom, validTo) and [recordedFrom, recordedTo) (MATH-031, DATA-01). */
export interface BitemporalIntervals {
  /** Inclusive reality valid-time start (UTC ms). */
  readonly validFromMs: number
  /** Exclusive reality valid-time end (UTC ms), or null for +Infinity. */
  readonly validToMs: number | null
  /** Inclusive system transaction-time start (UTC ms). */
  readonly recordedFromMs: number
  /** Exclusive system transaction-time end (UTC ms), or null for +Infinity. */
  readonly recordedToMs: number | null
}

/** Five binary deterministic acceptance gates for semantic candidate actions (SEM-02). */
export interface CandidateAcceptanceGates {
  /** Schema syntax and field type gate V_schema. */
  readonly schemaValid: boolean
  /** Grounded source evidence gate V_evidence. */
  readonly evidenceValid: boolean
  /** Authorization and subject scope gate V_scope. */
  readonly scopeValid: boolean
  /** Temporal interval consistency gate V_temporal. */
  readonly temporalValid: boolean
  /** Optimistic concurrency / expected revision gate V_version. */
  readonly versionValid: boolean
}

/** Deterministic acceptance product evaluation (SEM-02). */
export interface CandidateAcceptanceResult {
  /** True iff all five gates passed (product === 1). */
  readonly accepted: boolean
  /** Binary indicator product V_schema * V_evidence * V_scope * V_temporal * V_version. */
  readonly product: 0 | 1
  /** List of gate names that failed (empty when accepted). */
  readonly failedGates: readonly string[]
}

/** Fields forming the model task cache key (MATH-085, COMM-01). */
export interface ModelCacheKeyFields {
  /** Tenant scope identifier. */
  readonly tenantId: string
  /** Model role or task type. */
  readonly taskType: string
  /** Exact pinned model revision commit or digest. */
  readonly modelRevision: string
  /** Prompt / chat template version or hash. */
  readonly templateHash: string
  /** Canonical input payload digest. */
  readonly inputHash: string
  /** Output JSON schema version (optional for embedding tasks). */
  readonly schemaVersion?: string
  /** Prior knowledge snapshot version (omit for stateless embedding tasks). */
  readonly snapshotVersion?: string
  /** Decision policy version. */
  readonly policyVersion?: string
  /** Authorization / ACL epoch. */
  readonly aclEpoch?: number
  /** Generation or embedding protocol config (temperature, dimensions, pooling, role). */
  readonly protocolConfig: Readonly<Record<string, unknown>>
}

/**
 * Compute topic distance d_i^topic = (1 - cos(z_i, z_bar)) / 2 in [0, 1] (MATH-018).
 * Rejects non-finite components, dimension mismatches, and near-zero norms.
 * @param currentVector - current window embedding vector z_i.
 * @param centroidVector - historical running centroid vector z_bar_{i-1}.
 * @param minNormEps - minimum acceptable L2 norm (default 1e-12).
 * @returns topic distance in [0, 1].
 */
export function topicDistance(
  currentVector: readonly number[],
  centroidVector: readonly number[],
  minNormEps = 1e-12,
): number {
  assertPositive(minNormEps, 'minNormEps')
  if (currentVector.length === 0 || centroidVector.length === 0) {
    throw new MemoryMathError('ZERO_NORM', 'Vectors for topicDistance must be non-empty')
  }
  if (currentVector.length !== centroidVector.length) {
    throw new MemoryMathError(
      'DIMENSION_MISMATCH',
      `topicDistance dimension mismatch: ${currentVector.length} vs ${centroidVector.length}`,
    )
  }
  let dot = 0
  let normSqA = 0
  let normSqB = 0
  for (const [i, a] of currentVector.entries()) {
    const b = centroidVector[i] ?? Number.NaN
    assertFinite(a, `currentVector[${i}]`)
    assertFinite(b, `centroidVector[${i}]`)
    dot += a * b
    normSqA += a * a
    normSqB += b * b
  }
  const normA = Math.sqrt(normSqA)
  const normB = Math.sqrt(normSqB)
  if (normA <= minNormEps || normB <= minNormEps) {
    throw new MemoryMathError(
      'ZERO_NORM',
      `Zero or near-zero vector norm in topicDistance (normA=${normA}, normB=${normB})`,
    )
  }
  const cos = clip(dot / (normA * normB), -1, 1)
  return (1 - cos) / 2
}

/**
 * Evaluate logistic event boundary proxy/probability p_i (MATH-019).
 * @param features - topic distance, gap seconds, goal change, and entity change scores.
 * @param weights - intercept, feature weights, positive time scale g_0, and calibration flag.
 * @returns pre-sigmoid logit and tagged probability/proxy score.
 */
export function boundaryScore(
  features: BoundaryFeatures,
  weights: BoundaryWeights,
): BoundaryScoreResult {
  assertInRange(features.topicDistance, 0, 1, 'features.topicDistance')
  assertNonNegative(features.gapSeconds, 'features.gapSeconds')
  assertInRange(features.goalChangeScore, 0, 1, 'features.goalChangeScore')
  assertInRange(features.entityChangeScore, 0, 1, 'features.entityChangeScore')

  assertFinite(weights.intercept, 'weights.intercept')
  assertFinite(weights.topicWeight, 'weights.topicWeight')
  assertFinite(weights.gapWeight, 'weights.gapWeight')
  assertPositive(weights.gapScaleSeconds, 'weights.gapScaleSeconds')
  assertFinite(weights.goalWeight, 'weights.goalWeight')
  assertFinite(weights.entityWeight, 'weights.entityWeight')

  const linear = weights.intercept
    + weights.topicWeight * features.topicDistance
    + weights.gapWeight * Math.log(1 + features.gapSeconds / weights.gapScaleSeconds)
    + weights.goalWeight * features.goalChangeScore
    + weights.entityWeight * features.entityChangeScore

  const calibrated = weights.calibrated ?? false
  return {
    logit: createLogit(linear, 'event_boundary_logistic'),
    probability: createProbability(sigmoid(linear), 'event_boundary_before_message', calibrated),
  }
}

/**
 * Evaluate constrained segmentation objective for a candidate partition Pi (MATH-020).
 * Objective = sum(L_coh(B)) + lambda * K - mu * sum_{i in boundary(Pi)} logit(clip(p_i, eps, 1 - eps)).
 * @param incoherenceCosts - per-segment incoherence losses L_coh(B_k) for k = 0..K-1.
 * @param boundaryProbabilities - predicted boundary probabilities p_i at internal split boundaries (length K - 1).
 * @param params - segment penalty lambda >= 0, boundary weight mu >= 0, and clip eps.
 * @returns scalar segmentation objective value.
 */
export function segmentationObjective(
  incoherenceCosts: readonly number[],
  boundaryProbabilities: readonly number[],
  params: SegmentationObjectiveParams,
): number {
  if (incoherenceCosts.length === 0) {
    throw new MemoryMathError('INVALID_PARAMETERS', 'Segmentation partition must contain at least one segment')
  }
  if (boundaryProbabilities.length !== incoherenceCosts.length - 1) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      `Expected ${incoherenceCosts.length - 1} internal boundary probabilities, received ${boundaryProbabilities.length}`,
    )
  }
  assertNonNegative(params.segmentPenaltyLambda, 'segmentPenaltyLambda')
  assertNonNegative(params.boundaryWeightMu, 'boundaryWeightMu')
  const eps = params.logitClipEps ?? 1e-6

  let totalIncoherence = 0
  for (const [i, cost] of incoherenceCosts.entries()) {
    assertFinite(cost, `incoherenceCosts[${i}]`)
    totalIncoherence += cost
  }

  let boundaryLogitSum = 0
  for (const p of boundaryProbabilities) {
    boundaryLogitSum += clippedLogit(p, eps)
  }

  return totalIncoherence
    + params.segmentPenaltyLambda * incoherenceCosts.length
    - params.boundaryWeightMu * boundaryLogitSum
}

/**
 * Compute globally optimal partition Pi* minimizing MATH-020 over feasible set C via dynamic programming.
 * Enforces min/max segment length and atomic non-splittable spans (e.g. tool call/result pairs).
 * @param messageCount - total number of messages N >= 1.
 * @param intervalIncoherence - callback returning L_coh([start, end)) for 0 <= start < end <= N.
 * @param boundaryProbabilities - array of length N where index i (for 1 <= i < N) is p_i for splitting before message i.
 * @param constraints - feasibility constraints C (min/max length, atomic spans).
 * @param params - objective hyperparameters (lambda, mu, logitClipEps).
 * @returns globally optimal segments and achieved objective value.
 */
export function optimizeConstrainedSegmentation(
  messageCount: number,
  intervalIncoherence: (start: number, end: number) => number,
  boundaryProbabilities: readonly number[],
  constraints: SegmentationConstraints,
  params: SegmentationObjectiveParams,
): SegmentationOptimizationResult {
  assertIntegerAtLeast(messageCount, 1, 'messageCount')
  if (boundaryProbabilities.length !== messageCount) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      `boundaryProbabilities length (${boundaryProbabilities.length}) must equal messageCount (${messageCount})`,
    )
  }
  assertNonNegative(params.segmentPenaltyLambda, 'segmentPenaltyLambda')
  assertNonNegative(params.boundaryWeightMu, 'boundaryWeightMu')
  const eps = params.logitClipEps ?? 1e-6

  const minLen = constraints.minSegmentLength ?? 1
  const maxLen = constraints.maxSegmentLength ?? messageCount
  assertIntegerAtLeast(minLen, 1, 'minSegmentLength')
  assertIntegerAtLeast(maxLen, minLen, 'maxSegmentLength')

  // Mark internal split indices forbidden by atomic spans: an atomic [a, b) forbids splitting at any i in (a, b).
  const forbiddenSplits = new Set<number>()
  for (const span of constraints.atomicSpans ?? []) {
    const validBounds = Number.isInteger(span.start)
      && Number.isInteger(span.end)
      && span.start >= 0
      && span.end > span.start
      && span.end <= messageCount
    if (!validBounds) {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        `Invalid atomic span [${span.start}, ${span.end}) for messageCount=${messageCount}`,
      )
    }
    for (let split = span.start + 1; split < span.end; split += 1) {
      forbiddenSplits.add(split)
    }
  }

  const boundaryLogits = new Array<number>(messageCount).fill(0)
  for (const [i, p] of boundaryProbabilities.entries()) {
    if (i === 0) continue
    boundaryLogits[i] = clippedLogit(p, eps)
  }

  const dp = new Array<number>(messageCount + 1).fill(Number.POSITIVE_INFINITY)
  const prevSplit = new Array<number>(messageCount + 1).fill(-1)
  dp[0] = 0

  for (let end = 1; end <= messageCount; end += 1) {
    if (end < messageCount && forbiddenSplits.has(end)) continue
    const minStart = Math.max(0, end - maxLen)
    const maxStart = end - minLen
    for (let start = minStart; start <= maxStart; start += 1) {
      const prevCost = dp[start]
      if (prevCost === undefined || !Number.isFinite(prevCost)) continue
      const coh = assertFinite(intervalIncoherence(start, end), `intervalIncoherence(${start}, ${end})`)
      const boundaryReward = start > 0 ? params.boundaryWeightMu * (boundaryLogits[start] ?? 0) : 0
      const candidateCost = prevCost + coh + params.segmentPenaltyLambda - boundaryReward
      const currentBest = dp[end] ?? Number.POSITIVE_INFINITY
      if (candidateCost < currentBest) {
        dp[end] = candidateCost
        prevSplit[end] = start
      }
    }
  }

  const finalObj = dp[messageCount]
  if (finalObj === undefined || !Number.isFinite(finalObj)) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      'No feasible segmentation exists under the supplied length and atomic-span constraints',
    )
  }

  const segments: MessageInterval[] = []
  let cursor = messageCount
  while (cursor > 0) {
    const start = prevSplit[cursor] ?? 0
    segments.push({ start, end: cursor })
    cursor = start
  }
  segments.reverse()

  return { segments, objective: finalObj }
}

/**
 * Compute segment interval proxy cost C(a, b) = lambda_c C_inc + lambda_l C_len + lambda_g C_goal (SEG-01).
 * @param incoherenceCost - interval incoherence proxy C_incoherence(a, b).
 * @param lengthCost - interval length penalty C_length(a, b).
 * @param goalCost - multi-goal penalty C_goal(a, b).
 * @param weights - non-negative weights (lambda_c, lambda_l, lambda_g).
 * @returns combined scalar interval cost.
 */
export function segmentIntervalCost(
  incoherenceCost: number,
  lengthCost: number,
  goalCost: number,
  weights: SegmentIntervalCostWeights,
): number {
  assertFinite(incoherenceCost, 'incoherenceCost')
  assertFinite(lengthCost, 'lengthCost')
  assertFinite(goalCost, 'goalCost')
  assertNonNegative(weights.incoherenceWeight, 'weights.incoherenceWeight')
  assertNonNegative(weights.lengthWeight, 'weights.lengthWeight')
  assertNonNegative(weights.goalWeight, 'weights.goalWeight')
  return weights.incoherenceWeight * incoherenceCost
    + weights.lengthWeight * lengthCost
    + weights.goalWeight * goalCost
}

/**
 * High-accuracy Lanczos approximation of log Gamma(z) for real z > 0.
 * Used for exact Student-t log predictive density in conjugate Normal-Inverse-Gamma BOCPD.
 * @param z - strictly positive real argument.
 * @returns natural logarithm of Gamma(z).
 */
export function logGamma(z: number): number {
  assertPositive(z, 'z')
  const coeffs = [
    676.5203681218851,
    -1259.1392167224028,
    771.3234287776531,
    -176.6150291621406,
    12.507343278686905,
    -0.13857109526572012,
    9.984369578019572e-6,
    1.5056327351493116e-7,
  ]
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z)
  }
  const shifted = z - 1
  let x = 0.9999999999998099
  for (let i = 0; i < coeffs.length; i += 1) {
    const c = coeffs[i]
    if (c !== undefined) {
      x += c / (shifted + i + 1)
    }
  }
  const t = shifted + coeffs.length - 0.5
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x)
}

/**
 * Create a conjugate diagonal Normal-Inverse-Gamma predictive model for BOCPD (MATH-021).
 * Evaluates exact multivariate independent Student-t log predictive density with explicit
 * variance regularization via `prior.beta0`.
 * @param prior - conjugate prior parameters (mu0, kappa0, alpha0, beta0).
 * @returns pluggable BocpdPredictiveModel over numeric observation vectors.
 */
export function createNormalInverseGammaPredictiveModel(
  prior: NormalInverseGammaPrior,
): BocpdPredictiveModel<NormalInverseGammaState, readonly number[]> {
  if (prior.mu0.length === 0) {
    throw new MemoryMathError('INVALID_PARAMETERS', 'NormalInverseGammaPrior.mu0 must be non-empty')
  }
  for (const [i, m] of prior.mu0.entries()) {
    assertFinite(m, `mu0[${i}]`)
  }
  assertPositive(prior.kappa0, 'prior.kappa0')
  assertPositive(prior.alpha0, 'prior.alpha0')
  assertPositive(prior.beta0, 'prior.beta0')
  const dim = prior.mu0.length
  const initialMu = [...prior.mu0]
  const initialBeta = new Array<number>(dim).fill(prior.beta0)

  return {
    createPriorState: (): NormalInverseGammaState => ({
      count: 0,
      mean: initialMu,
      kappa: prior.kappa0,
      alpha: prior.alpha0,
      beta: initialBeta,
    }),
    logPredictiveDensity: (state: NormalInverseGammaState, obs: readonly number[]): number => {
      if (obs.length !== dim) {
        throw new MemoryMathError('DIMENSION_MISMATCH', `Expected observation dim ${dim}, received ${obs.length}`)
      }
      const df = 2 * state.alpha
      const logConst = logGamma(0.5 * (df + 1)) - logGamma(0.5 * df) - 0.5 * Math.log(Math.PI * df)
      const scaleFactor = (state.kappa + 1) / (state.kappa * state.alpha)
      let totalLogPdf = 0
      for (const [i, x] of obs.entries()) {
        const mu = state.mean[i] ?? 0
        const beta = state.beta[i] ?? 1
        assertFinite(x, `obs[${i}]`)
        const scaleSq = beta * scaleFactor
        const diff = x - mu
        totalLogPdf += logConst - 0.5 * Math.log(scaleSq) - 0.5 * (df + 1) * Math.log(1 + (diff * diff) / (df * scaleSq))
      }
      return totalLogPdf
    },
    updateState: (state: NormalInverseGammaState, obs: readonly number[]): NormalInverseGammaState => {
      if (obs.length !== dim) {
        throw new MemoryMathError('DIMENSION_MISMATCH', `Expected observation dim ${dim}, received ${obs.length}`)
      }
      const nextKappa = state.kappa + 1
      const nextAlpha = state.alpha + 0.5
      const nextMean = new Array<number>(dim)
      const nextBeta = new Array<number>(dim)
      for (const [i, x] of obs.entries()) {
        const mu = state.mean[i] ?? 0
        const beta = state.beta[i] ?? 1
        assertFinite(x, `obs[${i}]`)
        const diff = x - mu
        nextMean[i] = (state.kappa * mu + x) / nextKappa
        nextBeta[i] = beta + 0.5 * (state.kappa / nextKappa) * diff * diff
      }
      return {
        count: state.count + 1,
        mean: nextMean,
        kappa: nextKappa,
        alpha: nextAlpha,
        beta: nextBeta,
      }
    },
  }
}

interface BocpdHypothesis<TState> {
  readonly runLength: number
  readonly logPosterior: number
  readonly sufficientStats: TState
}

/**
 * Bayesian Online Changepoint Detection under the pre-observation switch convention (MATH-021).
 *
 * Uses `r_t = 1` to mean observation `v_t` begins a new segment, initialized with `P(r_1 = 1) = 1`.
 * All recursions execute in log-space with log-sum-exp stabilization and configurable pruning.
 */
export class BocpdDetector<TState, TObs> {
  private readonly model: BocpdPredictiveModel<TState, TObs>
  private readonly hazard: (runLength: number) => number
  private readonly maxRunLength: number
  private readonly minPosteriorMass: number
  private stepCount = 0
  private hypotheses: BocpdHypothesis<TState>[] = []

  constructor(model: BocpdPredictiveModel<TState, TObs>, config: BocpdConfig) {
    this.model = model
    this.hazard = config.hazard
    this.maxRunLength = config.maxRunLength ?? 512
    this.minPosteriorMass = config.minPosteriorMass ?? 1e-12
    assertIntegerAtLeast(this.maxRunLength, 1, 'maxRunLength')
    assertNonNegative(this.minPosteriorMass, 'minPosteriorMass')
  }

  /**
   * Process the next observation v_t and compute the normalized run-length posterior P(r_t | v_{1:t}).
   * @param obs - observation v_t at the next step.
   * @returns changepoint probability P(r_t = 1 | v_{1:t}), MAP/expected run length, and surviving posteriors.
   */
  public step(obs: TObs): BocpdStepResult {
    this.stepCount += 1
    const priorState = this.model.createPriorState()

    if (this.stepCount === 1) {
      const updatedFirst = this.model.updateState(priorState, obs)
      this.hypotheses = [{ runLength: 1, logPosterior: 0, sufficientStats: updatedFirst }]
      return {
        stepIndex: 1,
        changepointProbability: createProbability(1, 'bocpd_new_segment_at_t', false),
        mapRunLength: 1,
        expectedRunLength: 1,
        runLengthPosteriors: [{ runLength: 1, probability: 1 }],
      }
    }

    const logP0 = assertFinite(this.model.logPredictiveDensity(priorState, obs), 'log p_0(v_t)')
    const switchTerms: number[] = []
    const nextUnnormalized: { runLength: number; logMass: number; sufficientStats: TState }[] = []

    for (const hyp of this.hypotheses) {
      const h = assertInRange(this.hazard(hyp.runLength), 0, 1, `H(${hyp.runLength})`)
      if (h > 0) {
        switchTerms.push(Math.log(h) + hyp.logPosterior)
      }
      if (h < 1 && hyp.runLength + 1 <= this.maxRunLength) {
        const logPred = assertFinite(
          this.model.logPredictiveDensity(hyp.sufficientStats, obs),
          `log p(v_t | r=${hyp.runLength})`,
        )
        const logGrowMass = logPred + Math.log(1 - h) + hyp.logPosterior
        nextUnnormalized.push({
          runLength: hyp.runLength + 1,
          logMass: logGrowMass,
          sufficientStats: this.model.updateState(hyp.sufficientStats, obs),
        })
      }
    }

    const logSwitchMass = switchTerms.length > 0 ? logP0 + logSumExp(switchTerms) : -Infinity
    const candidates: { runLength: number; logMass: number; sufficientStats: TState }[] = [
      {
        runLength: 1,
        logMass: logSwitchMass,
        sufficientStats: this.model.updateState(priorState, obs),
      },
      ...nextUnnormalized,
    ]

    const logZ = logSumExp(candidates.map(c => c.logMass))
    if (!Number.isFinite(logZ)) {
      throw new MemoryMathError('EMPTY_DENOMINATOR', 'BOCPD normalization mass collapsed to zero')
    }

    let bestIndex = 0
    let bestLogPost = -Infinity
    const normalized = candidates.map((c, idx) => {
      const logPosterior = c.logMass - logZ
      if (logPosterior > bestLogPost) {
        bestLogPost = logPosterior
        bestIndex = idx
      }
      return {
        runLength: c.runLength,
        logPosterior,
        sufficientStats: c.sufficientStats,
      }
    })

    const logThreshold = this.minPosteriorMass > 0 ? Math.log(this.minPosteriorMass) : -Infinity
    const pruned = normalized.filter(
      (h, idx) => h.runLength === 1 || idx === bestIndex || h.logPosterior >= logThreshold,
    )
    const prunedLogZ = logSumExp(pruned.map(h => h.logPosterior))
    this.hypotheses = pruned.map(h => ({
      runLength: h.runLength,
      logPosterior: h.logPosterior - prunedLogZ,
      sufficientStats: h.sufficientStats,
    }))

    let cpProb = 0
    let mapRunLength = 1
    let mapProb = -1
    let expectedRunLength = 0
    const runLengthPosteriors: { readonly runLength: number; readonly probability: number }[] = []

    for (const h of this.hypotheses) {
      const prob = Math.exp(h.logPosterior)
      if (h.runLength === 1) cpProb = prob
      if (prob > mapProb) {
        mapProb = prob
        mapRunLength = h.runLength
      }
      expectedRunLength += h.runLength * prob
      runLengthPosteriors.push({ runLength: h.runLength, probability: prob })
    }

    return {
      stepIndex: this.stepCount,
      changepointProbability: createProbability(clip(cpProb, 0, 1), 'bocpd_new_segment_at_t', false),
      mapRunLength,
      expectedRunLength,
      runLengthPosteriors,
    }
  }
}

/**
 * Compute Shannon self-information I(x | c) = -log p(x | c) (MATH-022).
 * @param probability - strictly positive probability p in (0, 1].
 * @param unit - 'nats' (natural log) or 'bits' (base-2 log).
 * @returns non-negative self-information.
 */
export function shannonSelfInformation(
  probability: number,
  unit: InformationUnit = 'nats',
): number {
  assertFinite(probability, 'probability')
  if (probability <= 0 || probability > 1) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `probability must be in (0, 1], received ${probability}`)
  }
  const nats = -Math.log(probability)
  return unit === 'bits' ? nats / Math.LN2 : nats
}

/**
 * Compute length-normalized negative log-likelihood -(1/L) sum log p(x_l | x_{<l}, c) (MATH-023).
 * Rejects empty token sequences (L === 0).
 * @param tokenValues - non-empty array of token probabilities in (0, 1] or natural log-probabilities <= 0.
 * @param inputKind - 'probability' (default) or 'log_probability' (natural log).
 * @param unit - output unit 'nats' (default) or 'bits'.
 * @returns non-negative length-normalized NLL.
 */
export function lengthNormalizedNll(
  tokenValues: readonly number[],
  inputKind: 'probability' | 'log_probability' = 'probability',
  unit: InformationUnit = 'nats',
): number {
  if (tokenValues.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'lengthNormalizedNll requires at least one token (L > 0)')
  }
  let nllSumNats = 0
  for (const [i, val] of tokenValues.entries()) {
    if (inputKind === 'probability') {
      nllSumNats += shannonSelfInformation(val, 'nats')
    } else {
      assertFinite(val, `tokenLogProb[${i}]`)
      if (val > 0) {
        throw new MemoryMathError('OUT_OF_DOMAIN', `tokenLogProb[${i}] must be <= 0, received ${val}`)
      }
      nllSumNats += -val
    }
  }
  const meanNats = nllSumNats / tokenValues.length
  return unit === 'bits' ? meanNats / Math.LN2 : meanNats
}

/**
 * Compute discrete Bayesian surprise D_KL(posterior || prior) = sum_i q_i log(q_i / p_i) (MATH-024).
 * Strictly enforces support containment: if q_i > 0 and p_i === 0, throws INVALID_SUPPORT.
 * @param posterior - discrete posterior distribution q over outcomes.
 * @param prior - discrete prior distribution p over the same outcome support.
 * @param unit - 'nats' (default) or 'bits'.
 * @param tolerance - sum-to-one validation tolerance (default 1e-6).
 * @returns non-negative KL divergence.
 */
export function bayesianSurpriseKl(
  posterior: readonly number[],
  prior: readonly number[],
  unit: InformationUnit = 'nats',
  tolerance = 1e-6,
): number {
  if (posterior.length !== prior.length) {
    throw new MemoryMathError(
      'DIMENSION_MISMATCH',
      `KL distribution lengths differ: posterior=${posterior.length}, prior=${prior.length}`,
    )
  }
  assertProbabilityDistribution(posterior, 'posterior', tolerance)
  assertProbabilityDistribution(prior, 'prior', tolerance)
  let klNats = 0
  for (let i = 0; i < posterior.length; i += 1) {
    const q = posterior[i] ?? 0
    const p = prior[i] ?? 0
    if (q === 0) continue
    if (p === 0) {
      throw new MemoryMathError(
        'INVALID_SUPPORT',
        `KL divergence diverges: posterior[${i}]=${q} > 0 while prior[${i}]=0`,
      )
    }
    klNats += q * Math.log(q / p)
  }
  const clampedNats = klNats < 0 && klNats > -1e-15 ? 0 : klNats
  return unit === 'bits' ? clampedNats / Math.LN2 : clampedNats
}

/**
 * Compute exact binary Bayesian posterior P(H | e) (MATH-027).
 * @param priorH - prior probability P(H) in [0, 1].
 * @param likelihoodGivenH - P(e | H) >= 0.
 * @param likelihoodGivenNotH - P(e | not H) >= 0.
 * @param hypothesis - event label for the returned ProbabilityQuantity.
 * @returns normalized posterior ProbabilityQuantity.
 */
export function bayesianPosterior(
  priorH: number,
  likelihoodGivenH: number,
  likelihoodGivenNotH: number,
  hypothesis = 'proposition_true',
): ProbabilityQuantity {
  assertInRange(priorH, 0, 1, 'priorH')
  assertNonNegative(likelihoodGivenH, 'likelihoodGivenH')
  assertNonNegative(likelihoodGivenNotH, 'likelihoodGivenNotH')
  const num = likelihoodGivenH * priorH
  const denom = num + likelihoodGivenNotH * (1 - priorH)
  if (denom <= 0) {
    throw new MemoryMathError(
      'EMPTY_DENOMINATOR',
      'Bayesian posterior denominator P(e) is zero; evidence has zero likelihood under both H and not-H',
    )
  }
  return createProbability(clip(num / denom, 0, 1), hypothesis, true)
}

/**
 * Update hypothesis log-odds with source-group discounted likelihood ratios (MATH-028, SEM-03).
 * L_new = L_old + sum_{g in G_new} omega_g * log(Lambda_g), p_new = sigma(L_new).
 * Rejects duplicate `sourceGroupId` within the same batch so repeated restatements are not double-counted.
 * @param priorLogOdds - finite prior log-odds L_old.
 * @param evidenceGroups - independent evidence group updates.
 * @param hypothesis - scoped hypothesis identifier.
 * @param calibrated - whether likelihood ratios come from a calibrated model (default false).
 * @returns updated LogOddsQuantity and ProbabilityQuantity.
 */
export function logOddsUpdate(
  priorLogOdds: number,
  evidenceGroups: readonly EvidenceGroupUpdate[],
  hypothesis = 'proposition_true',
  calibrated = false,
): { readonly logOdds: LogOddsQuantity; readonly probability: ProbabilityQuantity } {
  assertFinite(priorLogOdds, 'priorLogOdds')
  const seenGroups = new Set<string>()
  let nextL = priorLogOdds
  for (const [i, group] of evidenceGroups.entries()) {
    if (seenGroups.has(group.sourceGroupId)) {
      throw new MemoryMathError(
        'DUPLICATE_SOURCE_GROUP',
        `Duplicate sourceGroupId '${group.sourceGroupId}' in logOddsUpdate; deduplicate dependent evidence first`,
      )
    }
    seenGroups.add(group.sourceGroupId)
    assertPositive(group.likelihoodRatio, `evidenceGroups[${i}].likelihoodRatio`)
    const omega = group.discountWeight ?? 1
    assertInRange(omega, 0, 1, `evidenceGroups[${i}].discountWeight`)
    nextL += omega * Math.log(group.likelihoodRatio)
  }
  return {
    logOdds: createLogOdds(nextL, hypothesis),
    probability: createProbability(sigmoid(nextL), hypothesis, calibrated),
  }
}

/**
 * Apply temperature scaling sigma(a / T) to a raw logit (Section 5.5, [T19]).
 * @param logit - finite raw model logit a.
 * @param temperature - strictly positive temperature T > 0 fitted on validation data.
 * @param event - predicted event name.
 * @param calibrated - whether T was fitted on a held-out calibration set (default true).
 * @returns scaled ProbabilityQuantity.
 */
export function temperatureScaleLogit(
  logit: number,
  temperature: number,
  event = 'calibrated_binary_outcome',
  calibrated = true,
): ProbabilityQuantity {
  assertFinite(logit, 'logit')
  assertPositive(temperature, 'temperature')
  return createProbability(sigmoid(logit / temperature), event, calibrated)
}

/**
 * Update a Beta-Bernoulli conjugate model for repeatable stochastic choices (MATH-029).
 * @param priorAlpha - prior pseudo-count alpha > 0.
 * @param priorBeta - prior pseudo-count beta > 0.
 * @param independentSuccesses - non-negative integer count of independent successes.
 * @param independentFailures - non-negative integer count of independent failures.
 * @returns updated (alpha, beta), posterior mean, and posterior variance.
 */
export function betaBernoulliUpdate(
  priorAlpha: number,
  priorBeta: number,
  independentSuccesses: number,
  independentFailures: number,
): BetaBernoulliResult {
  assertPositive(priorAlpha, 'priorAlpha')
  assertPositive(priorBeta, 'priorBeta')
  assertIntegerAtLeast(independentSuccesses, 0, 'independentSuccesses')
  assertIntegerAtLeast(independentFailures, 0, 'independentFailures')
  const alpha = priorAlpha + independentSuccesses
  const beta = priorBeta + independentFailures
  const total = alpha + beta
  const mean = alpha / total
  const variance = (alpha * beta) / (total * total * (total + 1))
  return { alpha, beta, mean, variance }
}

/**
 * Evaluate bitemporal visibility indicator Visible(f; tau_v, tau_b) (MATH-031, DATA-01).
 * Uses half-open intervals [validFrom, validTo) and [recordedFrom, recordedTo) where null upper bound = +Infinity.
 * @param intervals - fact version's valid-time and recorded-time bounds.
 * @param validAtMs - queried reality timestamp tau_v (UTC ms).
 * @param recordedAtMs - queried system knowledge cutoff tau_b (UTC ms).
 * @param scopeMatch - whether ScopeMatch(q_j) holds (default true).
 * @returns true iff valid-time, recorded-time, and scope conditions all hold.
 */
export function isBitemporallyVisible(
  intervals: BitemporalIntervals,
  validAtMs: number,
  recordedAtMs: number,
  scopeMatch = true,
): boolean {
  assertFinite(intervals.validFromMs, 'validFromMs')
  assertFinite(intervals.recordedFromMs, 'recordedFromMs')
  assertFinite(validAtMs, 'validAtMs')
  assertFinite(recordedAtMs, 'recordedAtMs')
  if (intervals.validToMs !== null) {
    assertFinite(intervals.validToMs, 'validToMs')
    if (intervals.validToMs <= intervals.validFromMs) {
      throw new MemoryMathError('INVALID_INTERVAL', `validToMs (${intervals.validToMs}) must be > validFromMs (${intervals.validFromMs})`)
    }
  }
  if (intervals.recordedToMs !== null) {
    assertFinite(intervals.recordedToMs, 'recordedToMs')
    if (intervals.recordedToMs <= intervals.recordedFromMs) {
      throw new MemoryMathError(
        'INVALID_INTERVAL',
        `recordedToMs (${intervals.recordedToMs}) must be > recordedFromMs (${intervals.recordedFromMs})`,
      )
    }
  }
  if (!scopeMatch) return false
  const validOk = intervals.validFromMs <= validAtMs && (intervals.validToMs === null || validAtMs < intervals.validToMs)
  const recordedOk = intervals.recordedFromMs <= recordedAtMs
    && (intervals.recordedToMs === null || recordedAtMs < intervals.recordedToMs)
  return validOk && recordedOk
}

/**
 * Evaluate the 5-gate deterministic candidate acceptance product Accept(k) (SEM-02).
 * @param gates - five boolean validation gates (schema, evidence, scope, temporal, version).
 * @returns acceptance boolean, binary product 0 or 1, and list of failed gates.
 */
export function evaluateCandidateAcceptance(gates: CandidateAcceptanceGates): CandidateAcceptanceResult {
  const failedGates: string[] = []
  if (!gates.schemaValid) failedGates.push('schema')
  if (!gates.evidenceValid) failedGates.push('evidence')
  if (!gates.scopeValid) failedGates.push('scope')
  if (!gates.temporalValid) failedGates.push('temporal')
  if (!gates.versionValid) failedGates.push('version')
  const accepted = failedGates.length === 0
  return {
    accepted,
    product: accepted ? 1 : 0,
    failedGates,
  }
}

/**
 * Compute ingestion source-event deduplication identity key k_dedup (IN-01).
 * @param tenantId - tenant identifier.
 * @param sourceId - upstream source identifier.
 * @param sourceEventId - upstream event identifier within sourceId.
 * @returns 64-char SHA-256 hex digest.
 */
export function computeDedupKey(tenantId: string, sourceId: string, sourceEventId: string): string {
  return sha256Hex(canonicalJsonStringify({ tenantId, sourceId, sourceEventId }))
}

/**
 * Compute fact slot concurrency key k_slot excluding value so conflicting writes serialize on one lock (DB-01).
 * @param tenantId - tenant identifier.
 * @param namespace - memory namespace.
 * @param subjectId - canonical subject ID.
 * @param predicate - canonical predicate name.
 * @param canonicalQualifiers - canonical qualifier object.
 * @returns 64-char SHA-256 hex digest.
 */
export function computeSlotKey(
  tenantId: string,
  namespace: string,
  subjectId: string,
  predicate: string,
  canonicalQualifiers: Readonly<Record<string, unknown>>,
): string {
  return sha256Hex(canonicalJsonStringify({
    tenantId,
    namespace,
    subjectId,
    predicate,
    qualifiers: canonicalQualifiers,
  }))
}

/**
 * Compute exact proposition key k_prop extending k_slot with canonical value, polarity, and modality (DB-02).
 * @param slotKey - precomputed k_slot from `computeSlotKey`.
 * @param canonicalValue - canonical proposition value.
 * @param polarity - 'positive' or 'negative'.
 * @param modality - proposition modality string.
 * @returns 64-char SHA-256 hex digest.
 */
export function computePropositionKey(
  slotKey: string,
  canonicalValue: unknown,
  polarity: 'positive' | 'negative',
  modality: string,
): string {
  return sha256Hex(canonicalJsonStringify({
    slotKey,
    value: canonicalValue,
    polarity,
    modality,
  }))
}

/**
 * Compute deterministic cryptographic cache key for a model invocation (MATH-085, COMM-01).
 * @param fields - full scope, role, revision, template, input, snapshot, policy, ACL, and protocol fields.
 * @returns 64-char SHA-256 hex digest.
 */
export function computeModelCacheKey(fields: ModelCacheKeyFields): string {
  return sha256Hex(canonicalJsonStringify(fields))
}

/**
 * Sort strings deterministically with locale-independent UTF-16 code-unit order.
 * @param items - input string array.
 * @returns new sorted array.
 */
export function sortIdsDeterministic(items: readonly string[]): string[] {
  return [...items].sort(compareStringsDeterministic)
}
