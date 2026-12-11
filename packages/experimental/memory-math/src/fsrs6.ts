/**
 * Exact FSRS-6 mathematical implementation achieving parity with Rust crate
 * `fsrs` 5.2.0 (`model.rs` and `inference.rs`, archive SHA-256
 * `cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e`).
 *
 * Covers MATH-032 through MATH-046, MATH-048, MATH-049, Section 5.3 surprise
 * boost isolation, Section 6.7 cross-library same-day differences, and
 * Section 17.3 checkpoint revision replay.
 */

import {
  type ActivationWeightQuantity,
  MemoryMathError,
  assertFinite,
  assertInRange,
  assertNonNegative,
  assertPositive,
  canonicalJsonStringify,
  clip,
  createActivationWeight,
  sha256Hex,
} from './quantities.ts'

/** Pinned Rust `fsrs` 5.2.0 crate metadata verified against Plast-Mem Cargo.lock. */
export const FSRS6_PINNED_CRATE_METADATA = {
  crateName: 'fsrs',
  crateVersion: '5.2.0',
  algorithmVersion: 'fsrs-6-rust-5.2.0',
  archiveSha256: 'cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e',
  parameterCount: 21,
} as const

/** Exact 21 default parameters w0..w20 from Rust `fsrs` 5.2.0 (`inference.rs`). */
export const FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS: readonly [
  number, number, number, number, number, number, number,
  number, number, number, number, number, number, number,
  number, number, number, number, number, number, number,
] = [
  0.212,
  1.2931,
  2.3065,
  8.2956,
  6.4133,
  0.8334,
  3.0194,
  0.001,
  1.8722,
  0.1666,
  0.796,
  1.4835,
  0.0614,
  0.2629,
  1.6483,
  0.6014,
  1.8729,
  0.5425,
  0.0912,
  0.0658,
  0.1542,
] as const

/** Numerical stability lower bound in days (`simulation.rs` S_MIN). */
export const FSRS6_S_MIN = 0.001

/** Numerical stability upper bound in days (`simulation.rs` S_MAX). */
export const FSRS6_S_MAX = 36500

/** Difficulty lower bound (`simulation.rs` D_MIN). */
export const FSRS6_D_MIN = 1

/** Difficulty upper bound (`simulation.rs` D_MAX). */
export const FSRS6_D_MAX = 10

/** Default positive decay shape alpha = w20 in Rust `fsrs` 5.2.0. */
export const FSRS6_DEFAULT_DECAY = 0.1542

/** Exact seconds per UTC day used to convert timestamp deltas to days. */
export const SECONDS_PER_DAY = 86400

/** FSRS discrete grade: 1=Again, 2=Hard, 3=Good, 4=Easy. */
export type FsrsRating = 1 | 2 | 3 | 4

/** 21-element FSRS-6 parameter vector w0..w20. */
export type Fsrs6Parameters = readonly number[]

/** Explicit cross-library switch for same-day stability clamping (MATH-044, Section 6.7). */
export type Fsrs6ShortTermVariant = 'rust_fsrs_5_2_0' | 'py_fsrs_main'

/** Explicit interval granularity switch (Section 6.2). */
export type Fsrs6TimeMode = 'integer_days' | 'fractional_days'

/** Same-day handling mode: skip below cooldown (Plast-Mem) or invoke short-term formula. */
export type Fsrs6SameDayMode = 'skip_below_cooldown' | 'apply_short_term'

/** Review classification distinguishing synthetic creation from genuine recall probes. */
export type FsrsReviewKind = 'synthetic_initialization' | 'probe_review' | 'relevance_proxy_review'

/** Persistent FSRS-6 memory state (MATH-032). */
export interface Fsrs6State {
  /** Stability in days, constrained to [S_MIN, S_MAX]. */
  readonly stabilityDays: number
  /** Dimensionless difficulty, constrained to [1, 10]. */
  readonly difficulty: number
  /** UTC epoch milliseconds of the last effective review. */
  readonly lastReviewedAtMs: number
  /** Monotonic state version for optimistic concurrency control. */
  readonly version: number
  /** SHA-256 fingerprint of the parameter vector used to compute this state. */
  readonly parameterFingerprint: string
  /** Whether this state originated from synthetic initialization or real review. */
  readonly reviewKind: FsrsReviewKind
}

/** Configuration controlling FSRS-6 transitions, time units, and cross-library parity. */
export interface Fsrs6StepConfig {
  /** 21-element parameter vector; defaults to Rust `fsrs` 5.2.0 defaults. */
  readonly parameters?: Fsrs6Parameters
  /** Integer-day truncation (Plast-Mem baseline) vs exact fractional days. */
  readonly timeMode?: Fsrs6TimeMode
  /** Whether elapsed < cooldownDays skips mutation or runs the same-day formula. */
  readonly sameDayMode?: Fsrs6SameDayMode
  /** Cooldown threshold in days when sameDayMode is 'skip_below_cooldown' (default 1.0). */
  readonly cooldownDays?: number
  /** Cross-library same-day clamp switch: rust_fsrs_5_2_0 (G>=3) vs py_fsrs_main (G>=2). */
  readonly shortTermVariant?: Fsrs6ShortTermVariant
  /** Review classification tag attached to the updated state. */
  readonly reviewKind?: FsrsReviewKind
}

/** Result of a single FSRS-6 state transition step. */
export interface Fsrs6StepResult {
  /** Updated state (unchanged when skipped is true). */
  readonly state: Fsrs6State
  /** Whether the transition was skipped due to cooldown gating. */
  readonly skipped: boolean
  /** Machine-readable branch taken during the transition. */
  readonly branch: 'initial' | 'cooldown_skipped' | 'short_term' | 'failure' | 'success'
  /** Elapsed interval in days used by the formula. */
  readonly elapsedDaysUsed: number
  /** Activation weight R evaluated from OLD state before mutation (null on initial or skipped). */
  readonly priorActivation: ActivationWeightQuantity | null
}

/** Analytic partial derivatives of FSRS-6 retrievability (MATH-035, MATH-036). */
export interface Fsrs6Derivatives {
  /** Partial derivative dR_6/dDelta (strictly negative for S > 0, alpha > 0). */
  readonly dRdDelta: number
  /** Partial derivative dR_6/dS (non-negative for Delta >= 0, S > 0). */
  readonly dRdS: number
}

/** Options for FSRS-6 target interval calculation (MATH-037). */
export interface Fsrs6IntervalOptions {
  /** Minimum returned interval in days (must be >= 0). */
  readonly minIntervalDays?: number
  /** Maximum returned interval in days (must be >= minIntervalDays). */
  readonly maxIntervalDays?: number
  /** Optional rounding rule applied after clamping. */
  readonly rounding?: 'none' | 'floor' | 'round' | 'ceil'
}

/** Explicit opt-in configuration for the experimental surprise stability boost (Section 5.3). */
export interface ExperimentalSurpriseBoostConfig {
  /** Must be explicitly true; prevents accidental use in standard FSRS-6 runs. */
  readonly enableExperimentalSurpriseBoost: boolean
  /** Hyperparameter multiplier (manuscript default: 0.5). */
  readonly boostCoefficient?: number
}

/** Logical review ledger entry supporting revision supersession and replay (Section 17.3). */
export interface Fsrs6ReviewRecord {
  /** Logical review identity; corrections share reviewId with a higher revision. */
  readonly reviewId: string
  /** Positive monotonic revision within reviewId. */
  readonly revision: number
  /** When true, the latest revision retracts this review from replay. */
  readonly retracted?: boolean
  /** UTC epoch milliseconds of the review event. */
  readonly reviewedAtMs: number
  /** Deterministic tie-breaker sequence for simultaneous probes. */
  readonly stableSeq: number
  /** Discrete FSRS rating 1..4. */
  readonly rating: FsrsRating
}

/** Replay output recording final state and the effective ordered review chain. */
export interface Fsrs6ReplayResult {
  /** Final FSRS-6 state after replaying active revisions from checkpoint. */
  readonly finalState: Fsrs6State | null
  /** Effective non-retracted revisions applied in deterministic chronological order. */
  readonly appliedReviews: readonly Fsrs6ReviewRecord[]
  /** Per-step transition audit trail. */
  readonly transitions: readonly Fsrs6StepResult[]
}

/** One labeled recall probe for FSRS dynamics log-loss calibration (MATH-048, MATH-049). */
export interface FsrsCalibrationRecord {
  /** Binary ground-truth indicator Y_{k,t} in {0, 1} from a fixed probe protocol. */
  readonly targetOutcome: 0 | 1
  /** Model-predicted activation/retention R_theta(k, t) in [0, 1]. */
  readonly predictedRetention: number
  /** Non-negative predefined sample weight omega_{k,t}. */
  readonly weight: number
}

/**
 * Validate a 21-parameter FSRS-6 vector and assert finite values with positive decay w[20].
 * @param params - candidate parameter array.
 * @returns the validated 21-element parameter vector.
 */
export function validateFsrs6Parameters(params: Fsrs6Parameters): readonly number[] {
  if (params.length !== 21) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      `FSRS-6 requires exactly 21 parameters (w0..w20), received ${params.length}`,
    )
  }
  for (const [i, val] of params.entries()) {
    assertFinite(val, `fsrs6.w[${i}]`)
  }
  const w20 = params[20] ?? Number.NaN
  if (w20 <= 0) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `FSRS-6 decay parameter w[20] must be > 0, received ${String(w20)}`)
  }
  return params
}

function getParam(params: readonly number[], index: number): number {
  return params[index] ?? Number.NaN
}

function assertValidRating(rating: number): FsrsRating {
  if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `FSRS rating G must be 1, 2, 3, or 4, received ${String(rating)}`)
  }
  return rating
}

function assertSuccessRating(rating: number): 2 | 3 | 4 {
  if (rating !== 2 && rating !== 3 && rating !== 4) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `Success branch requires G in {2, 3, 4}, received ${String(rating)}`)
  }
  return rating
}

function assertBinaryOutcome(outcome: number, name: string): 0 | 1 {
  if (outcome !== 0 && outcome !== 1) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `${name} must be 0 or 1, received ${String(outcome)}`)
  }
  return outcome
}

/**
 * Compute deterministic SHA-256 fingerprint for an FSRS-6 parameter vector.
 * @param params - 21-element parameter vector (defaults to Rust 5.2.0 defaults).
 * @returns 64-character lowercase hex SHA-256 fingerprint.
 */
export function fsrs6ParameterFingerprint(
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): string {
  const validated = validateFsrs6Parameters(params)
  const payload = canonicalJsonStringify({
    algorithm: FSRS6_PINNED_CRATE_METADATA.algorithmVersion,
    w: validated,
  })
  return sha256Hex(payload)
}

/**
 * Compute FSRS-6 forgetting-curve scale factor kappa = 0.9^(-1/alpha) - 1 (MATH-034).
 * Evaluated via exp(-ln(0.9) / alpha) - 1 to match Rust `fsrs` 5.2.0 `model.rs`.
 * @param alpha - positive decay exponent w[20].
 * @returns strictly positive scale factor kappa.
 */
export function fsrs6Factor(alpha: number = FSRS6_DEFAULT_DECAY): number {
  assertPositive(alpha, 'alpha')
  return Math.exp(-Math.log(0.9) / alpha) - 1
}

/**
 * Evaluate FSRS-6 forgetting curve R_6(Delta, S) = (1 + kappa * Delta / S)^(-alpha) (MATH-034).
 * Satisfies R_6(0, S) = 1 and R_6(S, S) = 0.9 identically.
 * @param elapsedDays - elapsed time Delta >= 0 in days.
 * @param stabilityDays - positive stability S > 0 in days.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns tagged ActivationWeightQuantity (heuristic activation, not calibrated truth probability).
 */
export function fsrs6Retrievability(
  elapsedDays: number,
  stabilityDays: number,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): ActivationWeightQuantity {
  assertNonNegative(elapsedDays, 'elapsedDays')
  assertPositive(stabilityDays, 'stabilityDays')
  const validated = validateFsrs6Parameters(params)
  const alpha = getParam(validated, 20)
  const kappa = fsrs6Factor(alpha)
  const value = (1 + kappa * (elapsedDays / stabilityDays)) ** (-alpha)
  return createActivationWeight(value, FSRS6_PINNED_CRATE_METADATA.algorithmVersion)
}

/**
 * Compute exact analytic partial derivatives dR_6/dDelta and dR_6/dS (MATH-035, MATH-036).
 * @param elapsedDays - elapsed time Delta >= 0 in days.
 * @param stabilityDays - positive stability S > 0 in days.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns partial derivatives with respect to elapsed time and stability.
 */
export function fsrs6RetrievabilityDerivatives(
  elapsedDays: number,
  stabilityDays: number,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): Fsrs6Derivatives {
  assertNonNegative(elapsedDays, 'elapsedDays')
  assertPositive(stabilityDays, 'stabilityDays')
  const validated = validateFsrs6Parameters(params)
  const alpha = getParam(validated, 20)
  const kappa = fsrs6Factor(alpha)
  const base = 1 + kappa * (elapsedDays / stabilityDays)
  const power = base ** (-alpha - 1)
  const dRdDelta = -((alpha * kappa) / stabilityDays) * power
  const dRdS = ((alpha * kappa * elapsedDays) / (stabilityDays * stabilityDays)) * power
  return { dRdDelta, dRdS }
}

/**
 * Compute target scheduling interval I(rho, S) = (S / kappa) * (rho^(-1/alpha) - 1) (MATH-037).
 * Satisfies I(0.9, S) = S identically.
 * @param desiredRetention - target retention rho in open interval (0, 1).
 * @param stabilityDays - positive stability S > 0 in days.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @param options - optional clamping bounds and rounding strategy.
 * @returns target interval in days.
 */
export function fsrs6TargetInterval(
  desiredRetention: number,
  stabilityDays: number,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
  options: Fsrs6IntervalOptions = {},
): number {
  assertFinite(desiredRetention, 'desiredRetention')
  if (desiredRetention <= 0 || desiredRetention >= 1) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `desiredRetention must be in (0, 1), received ${desiredRetention}`,
    )
  }
  assertPositive(stabilityDays, 'stabilityDays')
  const validated = validateFsrs6Parameters(params)
  const alpha = getParam(validated, 20)
  const kappa = fsrs6Factor(alpha)
  let interval = (stabilityDays / kappa) * (desiredRetention ** (-1 / alpha) - 1)
  assertFinite(interval, 'fsrs6TargetInterval')
  const minBound = options.minIntervalDays ?? 0
  const maxBound = options.maxIntervalDays ?? Number.POSITIVE_INFINITY
  assertNonNegative(minBound, 'minIntervalDays')
  if (maxBound < minBound) {
    throw new MemoryMathError('INVALID_PARAMETERS', `maxIntervalDays (${maxBound}) < minIntervalDays (${minBound})`)
  }
  if (interval < minBound) interval = minBound
  if (interval > maxBound) interval = maxBound
  const rounding = options.rounding ?? 'none'
  if (rounding === 'floor') return Math.floor(interval)
  if (rounding === 'round') return Math.round(interval)
  if (rounding === 'ceil') return Math.ceil(interval)
  return interval
}

/**
 * Compute unclipped initial difficulty d_0(G) = w4 - exp(w5 * (G - 1)) + 1 (MATH-038).
 * Kept unclipped because MATH-045 mean reversion requires raw d_0(4).
 * @param rating - discrete rating G in {1, 2, 3, 4}.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns unclipped initial difficulty value (may fall outside [1, 10]).
 */
export function fsrs6UnclippedInitDifficulty(
  rating: FsrsRating,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): number {
  const g = assertValidRating(rating)
  const validated = validateFsrs6Parameters(params)
  return getParam(validated, 4) - Math.exp(getParam(validated, 5) * (g - 1)) + 1
}

/**
 * Initialize a new FSRS-6 memory state from an initial grade G (MATH-039).
 * Default event creation uses Good (G = 3) tagged as `synthetic_initialization`.
 * @param rating - initial grade G in {1, 2, 3, 4}.
 * @param reviewedAtMs - UTC epoch milliseconds of initialization.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @param reviewKind - classification tag (defaults to 'synthetic_initialization').
 * @returns initialized FSRS-6 state with version 1.
 */
export function fsrs6InitialState(
  rating: FsrsRating,
  reviewedAtMs: number,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
  reviewKind: FsrsReviewKind = 'synthetic_initialization',
): Fsrs6State {
  const g = assertValidRating(rating)
  assertFinite(reviewedAtMs, 'reviewedAtMs')
  const validated = validateFsrs6Parameters(params)
  const stabilityDays = clip(getParam(validated, g - 1), FSRS6_S_MIN, FSRS6_S_MAX)
  const difficulty = clip(fsrs6UnclippedInitDifficulty(g, validated), FSRS6_D_MIN, FSRS6_D_MAX)
  return {
    stabilityDays,
    difficulty,
    lastReviewedAtMs: reviewedAtMs,
    version: 1,
    parameterFingerprint: fsrs6ParameterFingerprint(validated),
    reviewKind,
  }
}

/**
 * Apply the manuscript experimental surprise boost S_0 = S_base * (1 + alpha * s) (Section 5.3).
 * Explicitly gated behind `enableExperimentalSurpriseBoost: true` so it never enters
 * baseline FSRS-6 or Plast-Mem parity runs accidentally.
 * @param sBaseDays - positive baseline stability S_base in days.
 * @param surpriseProxy - normalized surprise proxy s in [0, 1].
 * @param config - explicit experimental opt-in configuration.
 * @returns boosted stability clamped to [S_MIN, S_MAX].
 */
export function fsrs6ApplyExperimentalSurpriseBoost(
  sBaseDays: number,
  surpriseProxy: number,
  config: ExperimentalSurpriseBoostConfig,
): number {
  if (!config.enableExperimentalSurpriseBoost) {
    throw new MemoryMathError(
      'EXPERIMENTAL_FLAG_DISABLED',
      'Experimental surprise boost requires enableExperimentalSurpriseBoost: true',
    )
  }
  assertPositive(sBaseDays, 'sBaseDays')
  assertInRange(surpriseProxy, 0, 1, 'surpriseProxy')
  const coeff = config.boostCoefficient ?? 0.5
  assertNonNegative(coeff, 'boostCoefficient')
  return clip(sBaseDays * (1 + coeff * surpriseProxy), FSRS6_S_MIN, FSRS6_S_MAX)
}

/**
 * Compute post-success stability S_success' for G in {2, 3, 4} (MATH-040).
 * Always takes pre-update (oldS, oldD, priorR) from the same snapshot.
 * @param oldStabilityDays - pre-update stability S > 0 in days.
 * @param oldDifficulty - pre-update difficulty D in [1, 10].
 * @param priorR - pre-update retrievability R in [0, 1].
 * @param rating - success grade G in {2, 3, 4}.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns unclipped post-success stability in days.
 */
export function fsrs6StabilityAfterSuccess(
  oldStabilityDays: number,
  oldDifficulty: number,
  priorR: number,
  rating: 2 | 3 | 4,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): number {
  assertPositive(oldStabilityDays, 'oldStabilityDays')
  assertInRange(oldDifficulty, FSRS6_D_MIN, FSRS6_D_MAX, 'oldDifficulty')
  assertInRange(priorR, 0, 1, 'priorR')
  const g = assertSuccessRating(rating)
  const validated = validateFsrs6Parameters(params)
  const hardBonus = g === 2 ? getParam(validated, 15) : 1
  const easyBonus = g === 4 ? getParam(validated, 16) : 1
  const deltaS = Math.exp(getParam(validated, 8))
    * (11 - oldDifficulty)
    * (oldStabilityDays ** (-getParam(validated, 9)))
    * (Math.exp(getParam(validated, 10) * (1 - priorR)) - 1)
    * hardBonus
    * easyBonus
  return oldStabilityDays * (1 + deltaS)
}

/**
 * Compute raw post-lapse stability S_fail,raw' for G = 1 (MATH-041).
 * @param oldStabilityDays - pre-update stability S > 0 in days.
 * @param oldDifficulty - pre-update difficulty D in [1, 10].
 * @param priorR - pre-update retrievability R in [0, 1].
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns uncapped raw post-failure stability in days.
 */
export function fsrs6StabilityAfterFailureRaw(
  oldStabilityDays: number,
  oldDifficulty: number,
  priorR: number,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): number {
  assertPositive(oldStabilityDays, 'oldStabilityDays')
  assertInRange(oldDifficulty, FSRS6_D_MIN, FSRS6_D_MAX, 'oldDifficulty')
  assertInRange(priorR, 0, 1, 'priorR')
  const validated = validateFsrs6Parameters(params)
  return getParam(validated, 11)
    * (oldDifficulty ** (-getParam(validated, 12)))
    * (((oldStabilityDays + 1) ** getParam(validated, 13)) - 1)
    * Math.exp(getParam(validated, 14) * (1 - priorR))
}

/**
 * Compute Rust `fsrs` 5.2.0 capped post-lapse stability S_fail' (MATH-042).
 * Enforces S_fail' = min(S_fail,raw', S / exp(w17 * w18)).
 * @param oldStabilityDays - pre-update stability S > 0 in days.
 * @param oldDifficulty - pre-update difficulty D in [1, 10].
 * @param priorR - pre-update retrievability R in [0, 1].
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns capped post-failure stability in days.
 */
export function fsrs6StabilityAfterFailure(
  oldStabilityDays: number,
  oldDifficulty: number,
  priorR: number,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): number {
  const validated = validateFsrs6Parameters(params)
  const raw = fsrs6StabilityAfterFailureRaw(oldStabilityDays, oldDifficulty, priorR, validated)
  const upperCap = oldStabilityDays / Math.exp(getParam(validated, 17) * getParam(validated, 18))
  return Math.min(raw, upperCap)
}

/**
 * Compute same-day short-term stability multiplier g_short(S, G) (MATH-043).
 * @param oldStabilityDays - pre-update stability S > 0 in days.
 * @param rating - discrete rating G in {1, 2, 3, 4}.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns raw multiplicative factor g_short.
 */
export function fsrs6ShortTermGain(
  oldStabilityDays: number,
  rating: FsrsRating,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): number {
  assertPositive(oldStabilityDays, 'oldStabilityDays')
  const g = assertValidRating(rating)
  const validated = validateFsrs6Parameters(params)
  return Math.exp(getParam(validated, 17) * (g - 3 + getParam(validated, 18)))
    * (oldStabilityDays ** (-getParam(validated, 19)))
}

/**
 * Compute same-day stability S_short' with explicit cross-library version switch (MATH-044).
 * - `rust_fsrs_5_2_0`: clamps gain >= 1 only for G >= 3 (Good/Easy).
 * - `py_fsrs_main`: clamps gain >= 1 for G >= 2 (Hard/Good/Easy).
 * @param oldStabilityDays - pre-update stability S > 0 in days.
 * @param rating - discrete rating G in {1, 2, 3, 4}.
 * @param variant - explicit library behavior switch.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns unclipped same-day post-review stability in days.
 */
export function fsrs6StabilityShortTerm(
  oldStabilityDays: number,
  rating: FsrsRating,
  variant: Fsrs6ShortTermVariant,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): number {
  const g = assertValidRating(rating)
  const gain = fsrs6ShortTermGain(oldStabilityDays, g, params)
  const clampThreshold = variant === 'rust_fsrs_5_2_0' ? 3 : 2
  const effectiveGain = g >= clampThreshold ? Math.max(1, gain) : gain
  return oldStabilityDays * effectiveGain
}

/**
 * Compute next FSRS-6 difficulty D' with linear damping and unclipped d_0(4) regression (MATH-045).
 * @param oldDifficulty - pre-update difficulty D in [1, 10].
 * @param rating - discrete rating G in {1, 2, 3, 4}.
 * @param params - optional 21-element FSRS-6 parameter vector.
 * @returns updated difficulty clamped to [1, 10].
 */
export function fsrs6NextDifficulty(
  oldDifficulty: number,
  rating: FsrsRating,
  params: Fsrs6Parameters = FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
): number {
  assertInRange(oldDifficulty, FSRS6_D_MIN, FSRS6_D_MAX, 'oldDifficulty')
  const g = assertValidRating(rating)
  const validated = validateFsrs6Parameters(params)
  const deltaD = -getParam(validated, 6) * (g - 3)
  const dampedD = oldDifficulty + ((10 - oldDifficulty) / 9) * deltaD
  const unclippedEasyInitD = fsrs6UnclippedInitDifficulty(4, validated)
  const w7 = getParam(validated, 7)
  const regressed = w7 * unclippedEasyInitD + (1 - w7) * dampedD
  return clip(regressed, FSRS6_D_MIN, FSRS6_D_MAX)
}

/**
 * Execute one complete FSRS-6 transition (MATH-032, MATH-046).
 * Computes S' and D' strictly in parallel from the OLD state (S, D, R),
 * never feeding updated D' back into S'. Rejects negative elapsed intervals.
 * @param state - previous FSRS-6 state, or null for first-time initialization.
 * @param rating - discrete grade G in {1, 2, 3, 4}.
 * @param reviewedAtMs - UTC epoch milliseconds of this review.
 * @param config - transition options (parameters, timeMode, sameDayMode, shortTermVariant).
 * @returns updated state, branch indicator, elapsed days used, and prior activation weight.
 */
export function fsrs6Step(
  state: Fsrs6State | null,
  rating: FsrsRating,
  reviewedAtMs: number,
  config: Fsrs6StepConfig = {},
): Fsrs6StepResult {
  const g = assertValidRating(rating)
  assertFinite(reviewedAtMs, 'reviewedAtMs')
  const params = validateFsrs6Parameters(config.parameters ?? FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS)
  const timeMode = config.timeMode ?? 'integer_days'
  const sameDayMode = config.sameDayMode ?? 'skip_below_cooldown'
  const cooldownDays = config.cooldownDays ?? 1
  const shortTermVariant = config.shortTermVariant ?? 'rust_fsrs_5_2_0'
  const reviewKind = config.reviewKind ?? (state === null ? 'synthetic_initialization' : 'probe_review')
  assertNonNegative(cooldownDays, 'cooldownDays')

  if (state === null) {
    const initial = fsrs6InitialState(g, reviewedAtMs, params, reviewKind)
    return {
      state: initial,
      skipped: false,
      branch: 'initial',
      elapsedDaysUsed: 0,
      priorActivation: null,
    }
  }

  const rawElapsedSeconds = (reviewedAtMs - state.lastReviewedAtMs) / 1000
  if (rawElapsedSeconds < 0) {
    throw new MemoryMathError(
      'INVALID_INTERVAL',
      `review timestamp (${reviewedAtMs}) precedes lastReviewedAtMs (${state.lastReviewedAtMs}); route to checkpoint replay`,
    )
  }
  const exactDays = rawElapsedSeconds / SECONDS_PER_DAY
  const elapsedDaysUsed = timeMode === 'integer_days' ? Math.floor(exactDays) : exactDays

  if (sameDayMode === 'skip_below_cooldown' && exactDays < cooldownDays) {
    return {
      state,
      skipped: true,
      branch: 'cooldown_skipped',
      elapsedDaysUsed,
      priorActivation: null,
    }
  }

  const oldS = clip(state.stabilityDays, FSRS6_S_MIN, FSRS6_S_MAX)
  const oldD = clip(state.difficulty, FSRS6_D_MIN, FSRS6_D_MAX)
  const priorActivation = fsrs6Retrievability(elapsedDaysUsed, oldS, params)

  let rawNextS: number
  let branch: 'short_term' | 'failure' | 'success'
  if (sameDayMode === 'apply_short_term' && elapsedDaysUsed === 0) {
    rawNextS = fsrs6StabilityShortTerm(oldS, g, shortTermVariant, params)
    branch = 'short_term'
  } else if (g === 1) {
    rawNextS = fsrs6StabilityAfterFailure(oldS, oldD, priorActivation.value, params)
    branch = 'failure'
  } else {
    rawNextS = fsrs6StabilityAfterSuccess(oldS, oldD, priorActivation.value, g, params)
    branch = 'success'
  }

  const nextD = fsrs6NextDifficulty(oldD, g, params)
  const nextS = clip(rawNextS, FSRS6_S_MIN, FSRS6_S_MAX)

  return {
    state: {
      stabilityDays: nextS,
      difficulty: nextD,
      lastReviewedAtMs: reviewedAtMs,
      version: state.version + 1,
      parameterFingerprint: fsrs6ParameterFingerprint(params),
      reviewKind,
    },
    skipped: false,
    branch,
    elapsedDaysUsed,
    priorActivation,
  }
}

/**
 * Replay FSRS-6 reviews deterministically from a checkpoint after late or corrected feedback (Section 17.3).
 * Resolves logical `reviewId` by keeping only the highest `revision`; retracted reviews are omitted.
 * Never double-counts corrected reviews with identical logical `reviewId`.
 * @param checkpoint - starting state before the replayed range, or null to replay from scratch.
 * @param records - raw review history records (possibly out-of-order and containing superseded revisions).
 * @param config - FSRS-6 step configuration applied identically across all replayed entries.
 * @returns final state, resolved active review sequence, and per-step transition trail.
 */
export function fsrs6ReplayFromCheckpoint(
  checkpoint: Fsrs6State | null,
  records: readonly Fsrs6ReviewRecord[],
  config: Fsrs6StepConfig = {},
): Fsrs6ReplayResult {
  const latestByReviewId = new Map<string, Fsrs6ReviewRecord>()
  for (const record of records) {
    if (!Number.isInteger(record.revision) || record.revision < 1) {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        `Review ${record.reviewId} revision must be integer >= 1, received ${record.revision}`,
      )
    }
    const existing = latestByReviewId.get(record.reviewId)
    if (existing === undefined || record.revision > existing.revision) {
      latestByReviewId.set(record.reviewId, record)
    } else if (record.revision === existing.revision) {
      throw new MemoryMathError(
        'INVALID_PARAMETERS',
        `Duplicate identical revision ${record.revision} for logical reviewId ${record.reviewId}`,
      )
    }
  }

  const active = [...latestByReviewId.values()]
    .filter(record => record.retracted !== true)
    .sort((a, b) => {
      if (a.reviewedAtMs !== b.reviewedAtMs) return a.reviewedAtMs - b.reviewedAtMs
      if (a.stableSeq !== b.stableSeq) return a.stableSeq - b.stableSeq
      return a.reviewId < b.reviewId ? -1 : a.reviewId > b.reviewId ? 1 : 0
    })

  let current = checkpoint
  const transitions: Fsrs6StepResult[] = []
  for (const review of active) {
    const stepResult = fsrs6Step(current, review.rating, review.reviewedAtMs, config)
    transitions.push(stepResult)
    current = stepResult.state
  }

  return {
    finalState: current,
    appliedReviews: active,
    transitions,
  }
}

/**
 * Evaluate weighted binary cross-entropy loss for FSRS probe calibration (MATH-048, MATH-049).
 * Clamps predicted retention into [eps, 1 - eps] to prevent infinite log values.
 * @param records - non-empty list of labeled probe records.
 * @param eps - probability clipping margin in (0, 0.5), defaults to 1e-12.
 * @returns non-negative weighted sum loss L(theta).
 */
export function fsrs6CalibrationWeightedLogLoss(
  records: readonly FsrsCalibrationRecord[],
  eps = 1e-12,
): number {
  if (records.length === 0) {
    throw new MemoryMathError('EMPTY_DENOMINATOR', 'Calibration log loss requires at least one record')
  }
  assertFinite(eps, 'eps')
  if (eps <= 0 || eps >= 0.5) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `eps must be in (0, 0.5), received ${eps}`)
  }
  let total = 0
  for (const [i, rec] of records.entries()) {
    const outcome = assertBinaryOutcome(rec.targetOutcome, `records[${i}].targetOutcome`)
    assertInRange(rec.predictedRetention, 0, 1, `records[${i}].predictedRetention`)
    assertNonNegative(rec.weight, `records[${i}].weight`)
    const p = clip(rec.predictedRetention, eps, 1 - eps)
    const term = outcome === 1 ? Math.log(p) : Math.log(1 - p)
    total -= rec.weight * term
  }
  return total
}
