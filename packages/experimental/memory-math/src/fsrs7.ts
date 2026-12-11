/**
 * Official 34-parameter dual-stability FSRS-7 implementation (MATH-047, Section 6.9).
 *
 * Pinned verbatim to `open-spaced-repetition/srs-benchmark` `models/fsrs_v7.py`
 * at commit `b4b02549fdf21afcbeb5f4098f6c3623c46ca5d2`
 * (file SHA-256 `b23580c530c169b11b4e41431cfa5de4374f3376fab20d5b556f60e37782032e`).
 *
 * Uses a completely distinct 3-component state `(stabilityLong, stabilityShort, difficulty)`
 * and is never spliced onto FSRS-6's single-stability updates.
 */

import type { FsrsRating } from './fsrs6.ts'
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

/** Upstream source reference pin for the official 34-parameter FSRS-7 definition ([T14]). */
export const FSRS7_PINNED_REFERENCE = {
  repository: 'open-spaced-repetition/srs-benchmark',
  path: 'models/fsrs_v7.py',
  commitSha: 'b4b02549fdf21afcbeb5f4098f6c3623c46ca5d2',
  fileSha256: 'b23580c530c169b11b4e41431cfa5de4374f3376fab20d5b556f60e37782032e',
  algorithmVersion: 'fsrs-7-34p',
  parameterCount: 34,
} as const

/** Exact 34 default parameters w0..w33 from pinned `FSRS7.init_w`. */
export const FSRS7_DEFAULT_PARAMETERS: readonly number[] = [
  0.1104,
  2.2395,
  3.9221,
  11.7841,
  6.1686,
  0.6457,
  3.6807,
  1.9795,
  0.0,
  1.3826,
  0.7024,
  0.5999,
  0.8146,
  0.6398,
  1.0,
  1.3207,
  0.6707,
  3.8668,
  0.4416,
  0.0934,
  1.8631,
  0.6162,
  1.0869,
  0.1567,
  0.0801,
  0.2421,
  0.9464,
  0.1433,
  0.7145,
  0.0,
  0.5667,
  0.3734,
  0.5333,
  0.3048,
] as const

/** Box-clamp lower bounds from `FSRS7ParameterClipper._CLIP_LO`. */
export const FSRS7_CLIP_LO: readonly number[] = [
  0.0001, 0.0001, 0.0001, 0.0001, 1.0, 0.001, 0.1, 0.0, 0.0, 0.3,
  0.01, 0.1, 0.0, 0.0, 1.0, 0.0, 0.0, 0.5, 0.001, 0.001, 0.0, 0.0,
  1.0, 0.01, 0.01, 0.2, 0.5, 0.01, 0.1, 0.0, 0.1, 0.0, 0.0, 0.0,
] as const

/** Box-clamp upper bounds from `FSRS7ParameterClipper._CLIP_HI`. */
export const FSRS7_CLIP_HI: readonly number[] = [
  50.0, 100.0, 100.0, 100.0, 10.0, 4.0, 4.0, 4.0, 1.2, 3.0,
  1.5, 1.0, 3.5, 1.0, 7.0, 4.0, 2.0, 6.0, 1.5, 1.0, 5.0, 1.0,
  7.0, 0.25, 0.95, 0.85, 0.99, 1.0, 1.0, 0.9, 1.1, 1.0, 0.6, 0.6,
] as const

/** Stability lower bound in days for FSRS-7 (`config.py` with `--secs` enabled). */
export const FSRS7_S_MIN = 0.0001

/** Stability upper bound in days (`models/fsrs_v7.py` S_MAX). */
export const FSRS7_S_MAX = 36500.0

/** Difficulty lower bound (`models/fsrs_v7.py` D_MIN). */
export const FSRS7_D_MIN = 1.0

/** Difficulty upper bound (`models/fsrs_v7.py` D_MAX). */
export const FSRS7_D_MAX = 10.0

/** Final rescaling floor/ceiling epsilon in `FSRS7.forgetting_curve`: p = 1e-5 + (1 - 2e-5) * R. */
export const FSRS7_RETENTION_EPS = 1e-5

/** Separate 3-component FSRS-7 memory state (MATH-047, Section 6.9). */
export interface Fsrs7State {
  /** Discriminant separating FSRS-7 dual-stability state from FSRS-6 single-stability state. */
  readonly algorithmVersion: 'fsrs-7-34p'
  /** Long-term stability S_long in days. */
  readonly stabilityLong: number
  /** Short-term stability S_short in days. */
  readonly stabilityShort: number
  /** Dimensionless difficulty D in [1, 10]. */
  readonly difficulty: number
  /** UTC epoch milliseconds of last review. */
  readonly lastReviewedAtMs: number
  /** Monotonic state version for optimistic concurrency control. */
  readonly version: number
  /** SHA-256 fingerprint of the 34-parameter vector and pinned reference. */
  readonly parameterFingerprint: string
  /** Origin tag marking whether this state came from native FSRS-7 or an unverified heuristic migration. */
  readonly stateOrigin: 'fsrs7_native' | 'unverified_heuristic_migration'
}

/** Component breakdown returned by the dual-stability FSRS-7 forgetting curve (MATH-047). */
export interface Fsrs7ForgettingCurveResult {
  /** Short-term component recall r1(Delta). */
  readonly rShort: number
  /** Long-term component recall r2(Delta). */
  readonly rLong: number
  /** Positive mixture weight W_s = w27 * S_short^(-w29). */
  readonly weightShort: number
  /** Positive mixture weight W_l = w28 * S_long^w30 * exp((D - 5) * (w31 - 0.5)). */
  readonly weightLong: number
  /** Unrescaled weighted average (W_s * r1 + W_l * r2) / (W_s + W_l). */
  readonly rawMixture: number
  /** Rescaled retention p = 1e-5 + (1 - 2e-5) * rawMixture matching official `models/fsrs_v7.py`. */
  readonly retention: number
  /** Tagged activation weight quantity wrapping `retention`. */
  readonly activationWeight: ActivationWeightQuantity
}

/** Configuration for bisection root finding of FSRS-7 target interval R(Delta*) = rho. */
export interface Fsrs7BisectionOptions {
  /** Target interval tolerance in days (default 1e-7). */
  readonly toleranceDays?: number
  /** Target retention residual tolerance (default 1e-10). */
  readonly toleranceRetention?: number
  /** Upper search cap in days (default 365000). */
  readonly maxIntervalDays?: number
  /** Maximum bisection iterations (default 128). */
  readonly maxIterations?: number
  /** Whether to solve against rescaled `retention` (default) or `rawMixture`. */
  readonly targetCurve?: 'rescaled_retention' | 'raw_mixture'
}

/** Result of bisection root finding for FSRS-7 target interval. */
export interface Fsrs7TargetIntervalResult {
  /** Solved interval Delta* in days where R(Delta*) ~= desiredRetention. */
  readonly intervalDays: number
  /** Evaluated curve value at intervalDays. */
  readonly achievedRetention: number
  /** Number of bisection iterations executed. */
  readonly iterations: number
  /** Whether the root was bracketed within maxIntervalDays without clamping. */
  readonly bracketed: boolean
}

/** Review event for lossless FSRS-7 history replay. */
export interface Fsrs7HistoryReview {
  /** Elapsed interval in fractional days (>= 0; ignored for first review). */
  readonly deltaDays: number
  /** Discrete FSRS grade 1..4. */
  readonly rating: FsrsRating
  /** UTC epoch milliseconds of review. */
  readonly reviewedAtMs: number
}

/**
 * Validate a 34-parameter FSRS-7 vector.
 * @param params - candidate 34-element parameter array.
 * @returns the validated parameter vector.
 */
export function validateFsrs7Parameters(params: readonly number[]): readonly number[] {
  if (params.length !== 34) {
    throw new MemoryMathError(
      'INVALID_PARAMETERS',
      `FSRS-7 requires exactly 34 parameters (w0..w33), received ${params.length}`,
    )
  }
  for (const [i, val] of params.entries()) {
    assertFinite(val, `fsrs7.w[${i}]`)
  }
  const w25 = params[25] ?? Number.NaN
  const w26 = params[26] ?? Number.NaN
  const w27 = params[27] ?? Number.NaN
  const w28 = params[28] ?? Number.NaN
  if (w25 <= 0 || w25 >= 1) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `FSRS-7 base1 w[25] must be in (0, 1), received ${String(w25)}`)
  }
  if (w26 <= 0 || w26 >= 1) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `FSRS-7 base2 w[26] must be in (0, 1), received ${String(w26)}`)
  }
  if (w27 <= 0) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `FSRS-7 base_weight1 w[27] must be > 0, received ${String(w27)}`)
  }
  if (w28 <= 0) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `FSRS-7 base_weight2 w[28] must be > 0, received ${String(w28)}`)
  }
  return params
}

function getW(params: readonly number[], index: number): number {
  return params[index] ?? Number.NaN
}

function assertRating(rating: number): FsrsRating {
  if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4) {
    throw new MemoryMathError('OUT_OF_DOMAIN', `FSRS rating must be 1, 2, 3, or 4, received ${String(rating)}`)
  }
  return rating
}

/**
 * Compute deterministic SHA-256 fingerprint for a 34-parameter FSRS-7 vector and upstream commit pin.
 * @param params - optional 34-element parameter vector.
 * @returns 64-character lowercase hex SHA-256 digest.
 */
export function fsrs7ParameterFingerprint(params: readonly number[] = FSRS7_DEFAULT_PARAMETERS): string {
  const validated = validateFsrs7Parameters(params)
  return sha256Hex(canonicalJsonStringify({
    algorithm: FSRS7_PINNED_REFERENCE.algorithmVersion,
    commitSha: FSRS7_PINNED_REFERENCE.commitSha,
    w: validated,
  }))
}

/**
 * Compute unclipped FSRS-7 initial difficulty init_d(G) = w4 - exp(w5 * (G - 1)) + 1.
 * Inherited from FSRS-5/6 base class in `open-spaced-repetition/srs-benchmark`.
 * @param rating - grade G in {1, 2, 3, 4}.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns unclipped initial difficulty.
 */
export function fsrs7UnclippedInitDifficulty(
  rating: FsrsRating,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): number {
  const g = assertRating(rating)
  const w = validateFsrs7Parameters(params)
  return getW(w, 4) - Math.exp(getW(w, 5) * (g - 1)) + 1
}

/**
 * Compute FSRS-7 short-term recall component r1(Delta, S_short) (`FSRS7.short_component_recall`).
 * @param elapsedDays - elapsed interval Delta >= 0 in fractional days.
 * @param stabilityShort - short-term stability S_short > 0 in days.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns short-term component recall r1 in (0, 1].
 */
export function fsrs7ShortComponentRecall(
  elapsedDays: number,
  stabilityShort: number,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): number {
  assertNonNegative(elapsedDays, 'elapsedDays')
  assertPositive(stabilityShort, 'stabilityShort')
  const w = validateFsrs7Parameters(params)
  const decay1Mag = clip(getW(w, 23) * (stabilityShort ** (getW(w, 33) - 0.3)), 0.01, 0.95)
  const decay1 = -decay1Mag
  const factor1 = Math.exp(Math.min(Math.log(getW(w, 25)) / decay1, 60)) - 1
  return ((elapsedDays / stabilityShort) * factor1 + 1) ** decay1
}

/**
 * Evaluate the official dual-stability FSRS-7 forgetting curve (MATH-047, `FSRS7.forgetting_curve`).
 * @param elapsedDays - elapsed interval Delta >= 0 in fractional days.
 * @param state - 3-component FSRS-7 state `(stabilityLong, stabilityShort, difficulty)`.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns component recalls, mixture weights, raw mixture, and rescaled retention.
 */
export function fsrs7ForgettingCurve(
  elapsedDays: number,
  state: Pick<Fsrs7State, 'stabilityLong' | 'stabilityShort' | 'difficulty'>,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): Fsrs7ForgettingCurveResult {
  assertNonNegative(elapsedDays, 'elapsedDays')
  assertPositive(state.stabilityLong, 'state.stabilityLong')
  assertPositive(state.stabilityShort, 'state.stabilityShort')
  assertInRange(state.difficulty, FSRS7_D_MIN, FSRS7_D_MAX, 'state.difficulty')
  const w = validateFsrs7Parameters(params)

  const rShort = fsrs7ShortComponentRecall(elapsedDays, state.stabilityShort, w)

  const decay2 = -clip(getW(w, 24), 0.01, 0.95)
  const factor2 = (getW(w, 26) ** (1 / decay2)) - 1
  const dTimescale = Math.exp((state.difficulty - 5) * (getW(w, 32) - 0.3))
  const rLong = ((elapsedDays / state.stabilityLong) * factor2 * dTimescale + 1) ** decay2

  const weightShort = getW(w, 27) * (state.stabilityShort ** (-getW(w, 29)))
  const weightLong = getW(w, 28)
    * (state.stabilityLong ** getW(w, 30))
    * Math.exp((state.difficulty - 5) * (getW(w, 31) - 0.5))

  const rawMixture = (weightShort * rShort + weightLong * rLong) / (weightShort + weightLong)
  const retention = rawMixture * (1 - 2 * FSRS7_RETENTION_EPS) + FSRS7_RETENTION_EPS

  return {
    rShort,
    rLong,
    weightShort,
    weightLong,
    rawMixture,
    retention,
    activationWeight: createActivationWeight(retention, FSRS7_PINNED_REFERENCE.algorithmVersion),
  }
}

/**
 * Initialize a native 3-component FSRS-7 state on the first review (`FSRS7.step` init branch).
 * Sets S_long = w[G-1], S_short = 0.8 * S_long, D = clip(init_d(G), 1, 10).
 * @param rating - initial grade G in {1, 2, 3, 4}.
 * @param reviewedAtMs - UTC epoch milliseconds of initialization.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns initialized FSRS-7 state with version 1.
 */
export function fsrs7InitialState(
  rating: FsrsRating,
  reviewedAtMs: number,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): Fsrs7State {
  const g = assertRating(rating)
  assertFinite(reviewedAtMs, 'reviewedAtMs')
  const w = validateFsrs7Parameters(params)
  const initSLong = getW(w, g - 1)
  const stabilityLong = clip(initSLong, FSRS7_S_MIN, FSRS7_S_MAX)
  const stabilityShort = clip(0.8 * initSLong, FSRS7_S_MIN, FSRS7_S_MAX)
  const difficulty = clip(fsrs7UnclippedInitDifficulty(g, w), FSRS7_D_MIN, FSRS7_D_MAX)
  return {
    algorithmVersion: 'fsrs-7-34p',
    stabilityLong,
    stabilityShort,
    difficulty,
    lastReviewedAtMs: reviewedAtMs,
    version: 1,
    parameterFingerprint: fsrs7ParameterFingerprint(w),
    stateOrigin: 'fsrs7_native',
  }
}

/**
 * Compute FSRS-7 post-review stability for one stability channel (`FSRS7.next_stability`).
 * @param lastS - pre-update channel stability S > 0 in days.
 * @param lastD - pre-update difficulty D in [1, 10].
 * @param recall - channel recall input (mixed R for long-term start=7; r1 for short-term start=15).
 * @param rating - discrete rating G in {1, 2, 3, 4}.
 * @param startIndex - parameter block offset: 7 for long-term S, 15 for short-term S.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns unclipped updated stability for the selected channel.
 */
export function fsrs7NextStabilityComponent(
  lastS: number,
  lastD: number,
  recall: number,
  rating: FsrsRating,
  startIndex: 7 | 15,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): number {
  assertPositive(lastS, 'lastS')
  assertInRange(lastD, FSRS7_D_MIN, FSRS7_D_MAX, 'lastD')
  assertInRange(recall, 0, 1, 'recall')
  const g = assertRating(rating)
  const w = validateFsrs7Parameters(params)

  const hardPenalty = g === 2 ? getW(w, startIndex + 6) : 1
  const easyBonus = g === 4 ? getW(w, startIndex + 7) : 1

  const newSFail = getW(w, startIndex + 3)
    * (((lastS + 1) ** getW(w, startIndex + 4)) - 1)
    * Math.exp((1 - recall) * getW(w, startIndex + 5))
  const pls = Math.min(lastS, newSFail)

  if (g === 1) return pls

  const sinc = Math.exp(getW(w, startIndex) - 1.5)
    * (11 - lastD)
    * (lastS ** (-getW(w, startIndex + 1)))
    * (Math.exp((1 - recall) * getW(w, startIndex + 2)) - 1)
    * hardPenalty
    * easyBonus
    + 1
  return Math.max(pls, lastS * sinc)
}

/**
 * Compute FSRS-7 next difficulty with surprise-weighted lapse and 1%/99% reversion (`FSRS7.next_difficulty`).
 * @param lastD - pre-update difficulty D in [1, 10].
 * @param rating - discrete grade G in {1, 2, 3, 4}.
 * @param mixedRetention - pre-update mixed retrievability R in [0, 1].
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns updated difficulty clamped to [1, 10].
 */
export function fsrs7NextDifficulty(
  lastD: number,
  rating: FsrsRating,
  mixedRetention: number,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): number {
  assertInRange(lastD, FSRS7_D_MIN, FSRS7_D_MAX, 'lastD')
  const g = assertRating(rating)
  assertInRange(mixedRetention, 0, 1, 'mixedRetention')
  const w = validateFsrs7Parameters(params)

  let deltaD = -getW(w, 6) * (g - 3)
  if (g === 1) {
    deltaD *= mixedRetention + 0.1
  }
  const dampedD = lastD + (deltaD * (10 - lastD)) / 9
  const regressed = 0.01 * fsrs7UnclippedInitDifficulty(4, w) + 0.99 * dampedD
  return clip(regressed, FSRS7_D_MIN, FSRS7_D_MAX)
}

/**
 * Execute one dual-stability FSRS-7 review step (`FSRS7.step`).
 * Mixed retention drives `stabilityLong` and `difficulty`; `r1` drives `stabilityShort`;
 * on lapse (`rating === 1`), `stabilityShort` is capped at `0.8 * updSLong`.
 * @param state - prior FSRS-7 state, or null on first review.
 * @param rating - discrete grade G in {1, 2, 3, 4}.
 * @param deltaDays - fractional elapsed interval in days (>= 0; ignored when state is null).
 * @param reviewedAtMs - UTC epoch milliseconds of this review.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns updated 3-component FSRS-7 state.
 */
export function fsrs7Step(
  state: Fsrs7State | null,
  rating: FsrsRating,
  deltaDays: number,
  reviewedAtMs: number,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): Fsrs7State {
  const g = assertRating(rating)
  assertNonNegative(deltaDays, 'deltaDays')
  assertFinite(reviewedAtMs, 'reviewedAtMs')
  const w = validateFsrs7Parameters(params)

  if (state === null) {
    return fsrs7InitialState(g, reviewedAtMs, w)
  }
  if (reviewedAtMs < state.lastReviewedAtMs) {
    throw new MemoryMathError(
      'INVALID_INTERVAL',
      `FSRS-7 review timestamp (${reviewedAtMs}) precedes lastReviewedAtMs (${state.lastReviewedAtMs})`,
    )
  }

  const lastSLong = clip(state.stabilityLong, FSRS7_S_MIN, FSRS7_S_MAX)
  const lastSShort = clip(state.stabilityShort, FSRS7_S_MIN, FSRS7_S_MAX)
  const lastD = clip(state.difficulty, FSRS7_D_MIN, FSRS7_D_MAX)

  const curve = fsrs7ForgettingCurve(
    deltaDays,
    { stabilityLong: lastSLong, stabilityShort: lastSShort, difficulty: lastD },
    w,
  )
  const updSLong = fsrs7NextStabilityComponent(lastSLong, lastD, curve.retention, g, 7, w)
  let updSShort = fsrs7NextStabilityComponent(lastSShort, lastD, curve.rShort, g, 15, w)
  if (g === 1) {
    updSShort = Math.min(updSShort, 0.8 * updSLong)
  }
  const updD = fsrs7NextDifficulty(lastD, g, curve.retention, w)

  return {
    algorithmVersion: 'fsrs-7-34p',
    stabilityLong: clip(updSLong, FSRS7_S_MIN, FSRS7_S_MAX),
    stabilityShort: clip(updSShort, FSRS7_S_MIN, FSRS7_S_MAX),
    difficulty: clip(updD, FSRS7_D_MIN, FSRS7_D_MAX),
    lastReviewedAtMs: reviewedAtMs,
    version: state.version + 1,
    parameterFingerprint: fsrs7ParameterFingerprint(w),
    stateOrigin: state.stateOrigin,
  }
}

/**
 * Solve for the FSRS-7 target interval Delta* satisfying R(Delta*) = desiredRetention
 * via bracket expansion followed by monotone bisection (Section 6.9).
 * @param desiredRetention - target retention rho strictly inside the curve range.
 * @param state - 3-component FSRS-7 state.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @param options - bisection tolerances, max interval, and curve selection.
 * @returns solved interval, achieved retention, iteration count, and bracket status.
 */
export function fsrs7TargetInterval(
  desiredRetention: number,
  state: Pick<Fsrs7State, 'stabilityLong' | 'stabilityShort' | 'difficulty'>,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
  options: Fsrs7BisectionOptions = {},
): Fsrs7TargetIntervalResult {
  assertFinite(desiredRetention, 'desiredRetention')
  const w = validateFsrs7Parameters(params)
  const targetCurve = options.targetCurve ?? 'rescaled_retention'
  const lowerBound = targetCurve === 'rescaled_retention' ? FSRS7_RETENTION_EPS : 0
  const upperBound = targetCurve === 'rescaled_retention' ? 1 - FSRS7_RETENTION_EPS : 1
  if (desiredRetention <= lowerBound || desiredRetention >= upperBound) {
    throw new MemoryMathError(
      'OUT_OF_DOMAIN',
      `desiredRetention must lie in (${lowerBound}, ${upperBound}) for ${targetCurve}, received ${desiredRetention}`,
    )
  }

  const toleranceDays = options.toleranceDays ?? 1e-7
  const toleranceRetention = options.toleranceRetention ?? 1e-10
  const maxIntervalDays = options.maxIntervalDays ?? 365000
  const maxIterations = options.maxIterations ?? 128
  assertPositive(toleranceDays, 'toleranceDays')
  assertPositive(toleranceRetention, 'toleranceRetention')
  assertPositive(maxIntervalDays, 'maxIntervalDays')
  if (!Number.isInteger(maxIterations) || maxIterations < 1) {
    throw new MemoryMathError('INVALID_PARAMETERS', `maxIterations must be integer >= 1, received ${maxIterations}`)
  }

  const evalR = (days: number): number => {
    const res = fsrs7ForgettingCurve(days, state, w)
    return targetCurve === 'rescaled_retention' ? res.retention : res.rawMixture
  }

  let lo = 0
  let hi = Math.max(state.stabilityLong, 1)
  if (hi > maxIntervalDays) hi = maxIntervalDays

  while (evalR(hi) > desiredRetention && hi < maxIntervalDays) {
    lo = hi
    hi = Math.min(hi * 2, maxIntervalDays)
  }

  const rHi = evalR(hi)
  if (rHi > desiredRetention) {
    return {
      intervalDays: hi,
      achievedRetention: rHi,
      iterations: 0,
      bracketed: false,
    }
  }

  let iterations = 0
  let mid = 0.5 * (lo + hi)
  let rMid = evalR(mid)
  while (iterations < maxIterations && (hi - lo) > toleranceDays && Math.abs(rMid - desiredRetention) > toleranceRetention) {
    if (rMid > desiredRetention) {
      lo = mid
    } else {
      hi = mid
    }
    mid = 0.5 * (lo + hi)
    rMid = evalR(mid)
    iterations += 1
  }

  return {
    intervalDays: mid,
    achievedRetention: rMid,
    iterations,
    bracketed: true,
  }
}

/**
 * Lossless migration into FSRS-7 by replaying the full original review history (Section 6.9).
 * @param reviews - chronological review events.
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns final native FSRS-7 state, or null when history is empty.
 */
export function fsrs7ReplayHistory(
  reviews: readonly Fsrs7HistoryReview[],
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): Fsrs7State | null {
  let state: Fsrs7State | null = null
  for (const rev of reviews) {
    state = fsrs7Step(state, rev.rating, rev.deltaDays, rev.reviewedAtMs, params)
  }
  return state
}

/**
 * Construct a heuristically initialized FSRS-7 state when only a single legacy S exists (Section 6.9).
 * Explicitly tagged `stateOrigin: 'unverified_heuristic_migration'` because two latent stabilities
 * cannot be losslessly inferred from one scalar S.
 * @param legacyStabilityDays - legacy single stability S > 0 in days.
 * @param legacyDifficulty - legacy difficulty D in [1, 10].
 * @param lastReviewedAtMs - UTC epoch milliseconds of last review.
 * @param shortRatio - heuristic ratio S_short / S_long (default 0.8).
 * @param params - optional 34-element FSRS-7 parameter vector.
 * @returns heuristically migrated FSRS-7 state marked as unverified.
 */
export function fsrs7MigrateFromSingleStabilityHypothesis(
  legacyStabilityDays: number,
  legacyDifficulty: number,
  lastReviewedAtMs: number,
  shortRatio = 0.8,
  params: readonly number[] = FSRS7_DEFAULT_PARAMETERS,
): Fsrs7State {
  assertPositive(legacyStabilityDays, 'legacyStabilityDays')
  assertInRange(legacyDifficulty, FSRS7_D_MIN, FSRS7_D_MAX, 'legacyDifficulty')
  assertFinite(lastReviewedAtMs, 'lastReviewedAtMs')
  assertPositive(shortRatio, 'shortRatio')
  const w = validateFsrs7Parameters(params)
  return {
    algorithmVersion: 'fsrs-7-34p',
    stabilityLong: clip(legacyStabilityDays, FSRS7_S_MIN, FSRS7_S_MAX),
    stabilityShort: clip(legacyStabilityDays * shortRatio, FSRS7_S_MIN, FSRS7_S_MAX),
    difficulty: clip(legacyDifficulty, FSRS7_D_MIN, FSRS7_D_MAX),
    lastReviewedAtMs,
    version: 1,
    parameterFingerprint: fsrs7ParameterFingerprint(w),
    stateOrigin: 'unverified_heuristic_migration',
  }
}
