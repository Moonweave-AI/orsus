/**
 * Strict domain-separated mathematical quantities, numerical guards, and
 * cross-platform deterministic primitives for Agent Memory.
 *
 * Distinct mathematical concepts (probability, logit, similarity, activation
 * weight, source trust, expected utility, retrieval relevance, fact confidence)
 * carry explicit discriminant tags so incompatible scales are never conflated
 * into a single untyped score.
 */

import { createHash } from 'node:crypto'

/** Machine-readable error codes emitted by memory-math guards. */
export type MemoryMathErrorCode =
  | 'NON_FINITE'
  | 'OUT_OF_DOMAIN'
  | 'ZERO_NORM'
  | 'DIMENSION_MISMATCH'
  | 'INVALID_SUPPORT'
  | 'INVALID_PROBABILITY_DISTRIBUTION'
  | 'NEGATIVE_SCORE_FOR_ACTIVATION_GATE'
  | 'ERRATUM_BLOCKED_IN_PRODUCTION'
  | 'EMPTY_DENOMINATOR'
  | 'INVALID_INTERVAL'
  | 'INVALID_PARAMETERS'
  | 'DUPLICATE_SOURCE_GROUP'
  | 'EXPERIMENTAL_FLAG_DISABLED'
  | 'NO_FEASIBLE_MODEL'

/** Structured error thrown when a mathematical domain or invariant check fails. */
export class MemoryMathError extends Error {
  /** Machine-readable failure classification. */
  readonly code: MemoryMathErrorCode

  constructor(code: MemoryMathErrorCode, message: string) {
    super(`[${code}] ${message}`)
    this.name = 'MemoryMathError'
    this.code = code
  }
}

/**
 * Calibrated or proxy probability tied to an explicit predicted event.
 * Per Section 5.1, probabilities over different sample spaces are never interchangeable.
 */
export interface ProbabilityQuantity {
  /** Discriminant separating probabilities from logits, weights, and utilities. */
  readonly kind: 'probability'
  /** Probability value in [0, 1]. */
  readonly value: number
  /** Explicit name of the event whose probability is represented. */
  readonly event: string
  /** Whether the probability has been empirically calibrated against labeled outcomes. */
  readonly calibrated: boolean
}

/** Unbounded real-valued log-odds or raw cross-encoder logit. */
export interface LogitQuantity {
  /** Discriminant separating signed logits from bounded probabilities and non-negative scores. */
  readonly kind: 'logit'
  /** Finite real logit value in (-Infinity, +Infinity). */
  readonly value: number
  /** Identifier of the model or source that produced this logit. */
  readonly source: string
}

/** Vector or token-level similarity value with an explicit metric definition. */
export interface SimilarityQuantity {
  /** Discriminant separating geometric similarity from calibrated probability or truth. */
  readonly kind: 'similarity'
  /** Finite similarity value ([-1, 1] for cosine). */
  readonly value: number
  /** Similarity metric definition. */
  readonly metric: 'cosine' | 'unit_dot' | 'late_interaction'
}

/** Heuristic FSRS or decay activation multiplier; never interpreted as a calibrated truth or recall probability. */
export interface ActivationWeightQuantity {
  /** Discriminant separating activation multipliers from probabilities and utilities. */
  readonly kind: 'activation_weight'
  /** Activation multiplier in [0, 1]. */
  readonly value: number
  /** Algorithm identifier that produced this weight (e.g. fsrs-6-rust-5.2.0 or fsrs-7-34p). */
  readonly algorithm: string
}

/** Reliability rating for an information source under a specific domain condition. */
export interface SourceTrustQuantity {
  /** Discriminant separating source reliability from fact truth and relevance. */
  readonly kind: 'source_trust'
  /** Reliability value in [0, 1]. */
  readonly value: number
  /** Source class or domain identifier. */
  readonly sourceKind: string
}

/** Expected task reward estimate; may legitimately take negative values and is never a probability. */
export interface ExpectedUtilityQuantity {
  /** Discriminant separating signed task utility from bounded probabilities. */
  readonly kind: 'expected_utility'
  /** Finite real utility value in (-Infinity, +Infinity). */
  readonly value: number
  /** Task family or environment scope under which the estimate applies. */
  readonly taskFamily: string
  /** Reward scale description (e.g. '[-1,1]'). */
  readonly rewardScale: string
}

/** Scale metadata for retrieval channel relevance scores. */
export type RetrievalScoreScale =
  | 'bm25_nonnegative'
  | 'rrf_nonnegative'
  | 'reranker_sigmoid_proxy'
  | 'reranker_signed_logit'
  | 'multi_feature_signed'

/** Query-conditioned retrieval relevance score; high relevance does not imply factual truth. */
export interface RetrievalRelevanceQuantity {
  /** Discriminant separating query relevance from factual confidence and activation. */
  readonly kind: 'retrieval_relevance'
  /** Finite score value on the declared scale. */
  readonly value: number
  /** Retrieval channel or ranker identifier. */
  readonly channel: string
  /** Scale semantics determining whether multiplicative gating is valid. */
  readonly scale: RetrievalScoreScale
}

/** Explicit proposition confidence record; null when uncalibrated rather than fabricating a number. */
export interface FactConfidenceQuantity {
  /** Discriminant separating proposition belief from retrieval relevance. */
  readonly kind: 'fact_confidence'
  /** Calibrated probability in [0, 1], or null when uncalibrated. */
  readonly value: number | null
  /** Whether the value is backed by an empirical calibration protocol. */
  readonly calibrated: boolean
  /** Name of the calibration protocol when calibrated is true. */
  readonly calibrationProtocol?: string
}

/** Log-odds representation L = log(p / (1 - p)). */
export interface LogOddsQuantity {
  /** Discriminant for real-valued log-odds. */
  readonly kind: 'log_odds'
  /** Finite log-odds value. */
  readonly value: number
  /** Hypothesis identifier to prevent cross-hypothesis mixing. */
  readonly hypothesis: string
}

/** Write-control salience score on [0, 1], strictly separated from truth probability and retrieval relevance (Ch. 4.4.1 / MATH-009). */
export interface SalienceScoreQuantity {
  /** Discriminant separating write salience from probabilities, logits, and retrieval relevance. */
  readonly kind: 'salience_score'
  /** Normalized salience value in [0, 1]. */
  readonly value: number
  /** Active extraction mode under which the salience score was evaluated. */
  readonly mode: 'local_only' | 'salience' | 'comprehensive'
  /** Explicit scale label preventing conflation with calibrated probability. */
  readonly scale: 'write_salience_unit'
}

/** Weighted evidence-slot coverage fraction on [0, 1], or null when total requirement weight is 0 (Ch. 4.4.3 / Ch. 15.9). */
export interface GapCoverageQuantity {
  /** Discriminant separating evidence-gap coverage from probability and retrieval relevance. */
  readonly kind: 'gap_coverage'
  /** Weighted coverage ratio coveredWeight / totalWeight in [0, 1], or null when totalWeight === 0 (never fabricated as 0 or 1). */
  readonly value: number | null
  /** Explicit scale label. */
  readonly scale: 'weighted_slot_coverage'
  /** Non-negative sum of achieved weighted slot coverages. */
  readonly coveredWeight: number
  /** Non-negative total weight across evaluated slots. */
  readonly totalWeight: number
}

/**
 * Assert that a number is finite (neither NaN nor ±Infinity).
 * @param value - candidate numeric value.
 * @param name - parameter name for diagnostics.
 * @returns the validated finite number.
 */
export function assertFinite(value: number, name: string): number {
  if (!Number.isFinite(value)) {
    throw new MemoryMathError('NON_FINITE', `${name} must be finite, received ${String(value)}`)
  }
  return value
}

/**
 * Assert that a finite number lies in the closed interval [min, max].
 * @param value - candidate numeric value.
 * @param min - inclusive lower bound.
 * @param max - inclusive upper bound.
 * @param name - parameter name for diagnostics.
 * @returns the validated number.
 */
export function assertInRange(value: number, min: number, max: number, name: string): number {
  assertFinite(value, name)
  if (value < min || value > max) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `${name} must be in [${min}, ${max}], received ${value}`)
  }
  return value
}

/**
 * Assert that a finite number is strictly positive (> 0).
 * @param value - candidate numeric value.
 * @param name - parameter name for diagnostics.
 * @returns the validated strictly positive number.
 */
export function assertPositive(value: number, name: string): number {
  assertFinite(value, name)
  if (value <= 0) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `${name} must be > 0, received ${value}`)
  }
  return value
}

/**
 * Assert that a finite number is non-negative (>= 0).
 * @param value - candidate numeric value.
 * @param name - parameter name for diagnostics.
 * @returns the validated non-negative number.
 */
export function assertNonNegative(value: number, name: string): number {
  assertFinite(value, name)
  if (value < 0) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `${name} must be >= 0, received ${value}`)
  }
  return value
}

/**
 * Assert that a finite value is an integer >= min.
 * @param value - candidate numeric value.
 * @param min - inclusive minimum integer.
 * @param name - parameter name for diagnostics.
 * @returns the validated integer.
 */
export function assertIntegerAtLeast(value: number, min: number, name: string): number {
  assertFinite(value, name)
  if (!Number.isInteger(value) || value < min) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `${name} must be an integer >= ${min}, received ${value}`)
  }
  return value
}

/**
 * Construct a validated ProbabilityQuantity in [0, 1].
 * @param value - probability value in [0, 1].
 * @param event - explicit description of the predicted event.
 * @param calibrated - whether the probability is empirically calibrated.
 * @returns tagged probability quantity.
 */
export function createProbability(value: number, event: string, calibrated: boolean): ProbabilityQuantity {
  assertInRange(value, 0, 1, 'probability')
  return { kind: 'probability', value, event, calibrated }
}

/**
 * Construct a validated LogitQuantity.
 * @param value - finite real logit.
 * @param source - producing model or estimator name.
 * @returns tagged logit quantity.
 */
export function createLogit(value: number, source: string): LogitQuantity {
  assertFinite(value, 'logit')
  return { kind: 'logit', value, source }
}

/**
 * Construct a validated SimilarityQuantity.
 * @param value - finite similarity score; must lie in [-1, 1] for cosine/unit_dot.
 * @param metric - metric definition.
 * @returns tagged similarity quantity.
 */
export function createSimilarity(
  value: number,
  metric: 'cosine' | 'unit_dot' | 'late_interaction',
): SimilarityQuantity {
  if (metric === 'cosine' || metric === 'unit_dot') {
    assertInRange(value, -1, 1, `${metric} similarity`)
  } else {
    assertFinite(value, 'late_interaction similarity')
  }
  return { kind: 'similarity', value, metric }
}

/**
 * Construct a validated ActivationWeightQuantity in [0, 1].
 * @param value - activation weight in [0, 1].
 * @param algorithm - algorithm version identifier.
 * @returns tagged activation weight quantity.
 */
export function createActivationWeight(value: number, algorithm: string): ActivationWeightQuantity {
  assertInRange(value, 0, 1, 'activationWeight')
  return { kind: 'activation_weight', value, algorithm }
}

/**
 * Construct a validated SourceTrustQuantity in [0, 1].
 * @param value - source reliability in [0, 1].
 * @param sourceKind - source class label.
 * @returns tagged source trust quantity.
 */
export function createSourceTrust(value: number, sourceKind: string): SourceTrustQuantity {
  assertInRange(value, 0, 1, 'sourceTrust')
  return { kind: 'source_trust', value, sourceKind }
}

/**
 * Construct a validated ExpectedUtilityQuantity (signed real value).
 * @param value - finite expected utility (may be negative).
 * @param taskFamily - task family or environment scope.
 * @param rewardScale - reward scale specification.
 * @returns tagged expected utility quantity.
 */
export function createExpectedUtility(
  value: number,
  taskFamily: string,
  rewardScale: string,
): ExpectedUtilityQuantity {
  assertFinite(value, 'expectedUtility')
  return { kind: 'expected_utility', value, taskFamily, rewardScale }
}

/**
 * Construct a validated RetrievalRelevanceQuantity.
 * @param value - finite retrieval score (must be >= 0 for nonnegative scales).
 * @param channel - retrieval channel name.
 * @param scale - explicit score scale semantics.
 * @returns tagged retrieval relevance quantity.
 */
export function createRetrievalRelevance(
  value: number,
  channel: string,
  scale: RetrievalScoreScale,
): RetrievalRelevanceQuantity {
  if (scale === 'bm25_nonnegative' || scale === 'rrf_nonnegative') {
    assertNonNegative(value, `${channel} relevance`)
  } else if (scale === 'reranker_sigmoid_proxy') {
    assertInRange(value, 0, 1, `${channel} sigmoid proxy`)
  } else {
    assertFinite(value, `${channel} relevance`)
  }
  return { kind: 'retrieval_relevance', value, channel, scale }
}

/**
 * Construct a FactConfidenceQuantity, allowing null when uncalibrated.
 * @param value - calibrated probability in [0, 1], or null if uncalibrated.
 * @param calibrated - whether empirical calibration has been performed.
 * @param calibrationProtocol - optional identifier of the calibration protocol.
 * @returns tagged fact confidence quantity.
 */
export function createFactConfidence(
  value: number | null,
  calibrated: boolean,
  calibrationProtocol?: string,
): FactConfidenceQuantity {
  if (value !== null) {
    assertInRange(value, 0, 1, 'factConfidence')
  }
  if (calibrated && value === null) {
    throw new MemoryMathError('INVALID_PARAMETERS', 'calibrated fact confidence cannot have a null value')
  }
  return calibrationProtocol !== undefined
    ? { kind: 'fact_confidence', value, calibrated, calibrationProtocol }
    : { kind: 'fact_confidence', value, calibrated }
}

/**
 * Construct a validated LogOddsQuantity.
 * @param value - finite log-odds value.
 * @param hypothesis - hypothesis scope identifier.
 * @returns tagged log-odds quantity.
 */
export function createLogOdds(value: number, hypothesis: string): LogOddsQuantity {
  assertFinite(value, 'logOdds')
  return { kind: 'log_odds', value, hypothesis }
}

/**
 * Construct a validated SalienceScoreQuantity in [0, 1] (Ch. 4.4.1 / MATH-009).
 * @param value - normalized write salience score in [0, 1].
 * @param mode - active write-policy extraction mode.
 * @returns tagged salience score quantity.
 */
export function createSalienceScore(
  value: number,
  mode: 'local_only' | 'salience' | 'comprehensive',
): SalienceScoreQuantity {
  assertInRange(value, 0, 1, 'salienceScore')
  return { kind: 'salience_score', value, mode, scale: 'write_salience_unit' }
}

/**
 * Construct a validated GapCoverageQuantity from weighted coverage sums (Ch. 4.4.3 / Ch. 15.9).
 * Emits `value: null` when `totalWeight === 0` so undefined 0/0 coverage is never fabricated as 0 or 1.
 * @param coveredWeight - achieved weighted coverage in [0, totalWeight].
 * @param totalWeight - total requirement slot weight >= 0.
 * @returns tagged gap coverage quantity.
 */
export function createGapCoverage(coveredWeight: number, totalWeight: number): GapCoverageQuantity {
  assertNonNegative(totalWeight, 'totalWeight')
  assertNonNegative(coveredWeight, 'coveredWeight')
  const tolerance = 1e-12 * Math.max(1, totalWeight)
  if (coveredWeight > totalWeight + tolerance) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `coveredWeight (${coveredWeight}) cannot exceed totalWeight (${totalWeight})`,
    )
  }
  const boundedCovered = Math.min(coveredWeight, totalWeight)
  const value = totalWeight === 0 ? null : clip(boundedCovered / totalWeight, 0, 1)
  return {
    kind: 'gap_coverage',
    value,
    scale: 'weighted_slot_coverage',
    coveredWeight: boundedCovered,
    totalWeight,
  }
}

/**
 * Clamp a finite value to the closed interval [lower, upper].
 * @param value - finite input number.
 * @param lower - inclusive lower bound.
 * @param upper - inclusive upper bound (must satisfy lower <= upper).
 * @returns min(upper, max(lower, value)).
 */
export function clip(value: number, lower: number, upper: number): number {
  assertFinite(value, 'value')
  assertFinite(lower, 'lower')
  assertFinite(upper, 'upper')
  if (lower > upper) {
    throw new MemoryMathError('INVALID_PARAMETERS', `clip bounds invalid: lower (${lower}) > upper (${upper})`)
  }
  return Math.min(upper, Math.max(lower, value))
}

/**
 * Numerically stable logistic sigmoid sigma(x) = 1 / (1 + exp(-x)).
 * Avoids overflow for large negative x by branching on the sign of x.
 * @param x - finite real input.
 * @returns value in [0, 1].
 */
export function sigmoid(x: number): number {
  assertFinite(x, 'x')
  if (x >= 0) {
    const z = Math.exp(-x)
    return 1 / (1 + z)
  }
  const z = Math.exp(x)
  return z / (1 + z)
}

/**
 * Compute clipped log-odds logit(p) = log(p_c / (1 - p_c)) where p_c = clip(p, eps, 1 - eps).
 * @param p - probability in [0, 1].
 * @param eps - boundary clipping margin in (0, 0.5).
 * @returns finite log-odds value.
 */
export function clippedLogit(p: number, eps = 1e-12): number {
  assertInRange(p, 0, 1, 'p')
  assertFinite(eps, 'eps')
  if (eps <= 0 || eps >= 0.5) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `eps must be in (0, 0.5), received ${eps}`)
  }
  const pc = clip(p, eps, 1 - eps)
  return Math.log(pc / (1 - pc))
}

/**
 * Numerically stable log-sum-exp over a non-empty array of log-weights.
 * Returns -Infinity when all inputs are -Infinity.
 * @param logValues - non-empty array of real numbers or -Infinity (NaN and +Infinity are rejected).
 * @returns log(sum_i exp(logValues[i])).
 */
export function logSumExp(logValues: readonly number[]): number {
  if (logValues.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'logSumExp requires at least one element')
  }
  let maxVal = -Infinity
  for (let i = 0; i < logValues.length; i += 1) {
    const v = logValues[i]
    if (v === undefined || Number.isNaN(v) || v === Infinity) {
      throw new MemoryMathError('NON_FINITE', `logValues[${i}] must be finite or -Infinity, received ${String(v)}`)
    }
    if (v > maxVal) maxVal = v
  }
  if (maxVal === -Infinity) return -Infinity
  let sumExp = 0
  for (let i = 0; i < logValues.length; i += 1) {
    const v = logValues[i]
    if (v !== undefined && v > -Infinity) {
      sumExp += Math.exp(v - maxVal)
    }
  }
  return maxVal + Math.log(sumExp)
}

/**
 * Validate that an array represents a discrete probability distribution summing to 1.
 * @param probs - candidate probability vector.
 * @param name - label for error messages.
 * @param tolerance - allowed absolute deviation of sum from 1.
 * @returns the validated array.
 */
export function assertProbabilityDistribution(
  probs: readonly number[],
  name: string,
  tolerance = 1e-6,
): readonly number[] {
  if (probs.length === 0) {
    throw new MemoryMathError('INVALID_PROBABILITY_DISTRIBUTION', `${name} must be non-empty`)
  }
  assertPositive(tolerance, 'tolerance')
  let sum = 0
  for (const [i, p] of probs.entries()) {
    assertInRange(p, 0, 1, `${name}[${i}]`)
    sum += p
  }
  if (Math.abs(sum - 1) > tolerance) {
    throw new MemoryMathError(
      'INVALID_PROBABILITY_DISTRIBUTION',
      `${name} must sum to 1 within ${tolerance}, got ${sum}`,
    )
  }
  return probs
}

/**
 * Deterministic locale-independent string comparison using UTF-16 code-unit ordering.
 * Guarantees identical tie-breaking across win32, darwin, and linux.
 * @param a - first string.
 * @param b - second string.
 * @returns -1 if a < b, 1 if a > b, 0 if equal.
 */
export function compareStringsDeterministic(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * Compute lowercase hexadecimal SHA-256 digest of a UTF-8 string.
 * @param input - canonical text payload.
 * @returns 64-character lowercase hex digest.
 */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * Serialize a JSON-compatible value into canonical deterministic text with sorted object keys.
 * @param value - JSON-compatible value.
 * @returns canonical JSON string.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    assertFinite(value, 'canonicalJson number')
    return Object.is(value, -0) ? '0' : JSON.stringify(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJsonStringify(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([ka], [kb]) => compareStringsDeterministic(ka, kb))
    const parts = entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonStringify(v)}`)
    return `{${parts.join(',')}}`
  }
  throw new MemoryMathError('INVALID_PARAMETERS', `Unsupported value type in canonicalJsonStringify: ${typeof value}`)
}
