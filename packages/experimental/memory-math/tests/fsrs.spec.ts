import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  FSRS6_D_MAX,
  FSRS6_D_MIN,
  FSRS6_PINNED_CRATE_METADATA,
  FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS,
  FSRS6_S_MAX,
  FSRS6_S_MIN,
  FSRS7_DEFAULT_PARAMETERS,
  FSRS7_PINNED_REFERENCE,
  FSRS7_RETENTION_EPS,
  FSRS7_S_MAX,
  FSRS7_S_MIN,
  MemoryMathError,
  SECONDS_PER_DAY,
  type FsrsRating,
  fsrs6ApplyExperimentalSurpriseBoost,
  fsrs6CalibrationWeightedLogLoss,
  fsrs6Factor,
  fsrs6InitialState,
  fsrs6NextDifficulty,
  fsrs6ParameterFingerprint,
  fsrs6ReplayFromCheckpoint,
  fsrs6Retrievability,
  fsrs6RetrievabilityDerivatives,
  fsrs6ShortTermGain,
  fsrs6StabilityAfterFailure,
  fsrs6StabilityAfterFailureRaw,
  fsrs6StabilityAfterSuccess,
  fsrs6StabilityShortTerm,
  fsrs6Step,
  fsrs6TargetInterval,
  fsrs6UnclippedInitDifficulty,
  fsrs7ForgettingCurve,
  fsrs7InitialState,
  fsrs7MigrateFromSingleStabilityHypothesis,
  fsrs7NextDifficulty,
  fsrs7NextStabilityComponent,
  fsrs7ParameterFingerprint,
  fsrs7ReplayHistory,
  fsrs7ShortComponentRecall,
  fsrs7Step,
  fsrs7TargetInterval,
  fsrs7UnclippedInitDifficulty,
  validateFsrs6Parameters,
  validateFsrs7Parameters,
} from '../src/index.ts'

describe('FSRS-6 exact Rust fsrs 5.2.0 parity (MATH-032..MATH-046)', () => {
  it('matches all Section 8.7 exact numeric examples to 6+ decimals', () => {
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const goodInit = fsrs6InitialState(3, t0)
    expect(goodInit.stabilityDays).toBeCloseTo(2.3065, 10)
    expect(goodInit.difficulty).toBeCloseTo(2.118104, 6)
    expect(goodInit.reviewKind).toBe('synthetic_initialization')
    expect(goodInit.parameterFingerprint).toBe(fsrs6ParameterFingerprint())
    expect(FSRS6_PINNED_CRATE_METADATA.archiveSha256).toBe(
      'cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e',
    )

    // Pre-update state S=7, D=5, Delta=7 -> R=0.9
    const r = fsrs6Retrievability(7, 7)
    expect(r.value).toBeCloseTo(0.9, 12)
    expect(r.kind).toBe('activation_weight')

    const baseState = {
      stabilityDays: 7,
      difficulty: 5,
      lastReviewedAtMs: t0,
      version: 1,
      parameterFingerprint: fsrs6ParameterFingerprint(),
      reviewKind: 'probe_review' as const,
    }
    const tPlus7Days = t0 + 7 * SECONDS_PER_DAY * 1000

    const goodStep = fsrs6Step(baseState, 3, tPlus7Days)
    expect(goodStep.branch).toBe('success')
    expect(goodStep.skipped).toBe(false)
    expect(goodStep.state.stabilityDays).toBeCloseTo(23.362691, 6)
    expect(goodStep.state.difficulty).toBeCloseTo(4.990228, 6)
    expect(goodStep.state.version).toBe(2)

    const againStep = fsrs6Step(baseState, 1, tPlus7Days)
    expect(againStep.branch).toBe('failure')
    expect(againStep.state.stabilityDays).toBeCloseTo(1.152919, 6)
  })

  it('uses UNCLIPPED d_0(4) in difficulty mean reversion (MATH-038, MATH-045)', () => {
    const rawD0Easy = fsrs6UnclippedInitDifficulty(4)
    expect(rawD0Easy).toBeLessThan(0) // ~= -4.7716
    const nextD = fsrs6NextDifficulty(5, 3)
    // If d_0(4) were erroneously clipped to 1, nextD would be 0.001*1 + 0.999*5 = 4.996 != 4.990228
    expect(nextD).toBeCloseTo(4.990228, 6)
    expect(Math.abs(nextD - 4.996)).toBeGreaterThan(0.005)
  })

  it('updates S and D in parallel from OLD state rather than sequentially', () => {
    const t0 = Date.UTC(2026, 11, 1)
    const state = {
      stabilityDays: 5,
      difficulty: 5,
      lastReviewedAtMs: t0,
      version: 1,
      parameterFingerprint: fsrs6ParameterFingerprint(),
      reviewKind: 'probe_review' as const,
    }
    const stepHard = fsrs6Step(state, 2, t0 + 5 * SECONDS_PER_DAY * 1000)
    const r = fsrs6Retrievability(5, 5).value
    const expectedParallelS = fsrs6StabilityAfterSuccess(5, 5, r, 2)
    const wrongSequentialS = fsrs6StabilityAfterSuccess(5, stepHard.state.difficulty, r, 2)
    expect(stepHard.state.stabilityDays).toBeCloseTo(expectedParallelS, 12)
    expect(Math.abs(stepHard.state.stabilityDays - wrongSequentialS)).toBeGreaterThan(0.5)
  })

  it('enforces Rust 5.2.0 failure cap S / exp(w17 * w18) (MATH-042)', () => {
    // Choose small stability & low R where raw failure formula exceeds S / exp(w17 * w18)
    const s = 0.05
    const d = 1
    const r = 0.05
    const raw = fsrs6StabilityAfterFailureRaw(s, d, r)
    const cap = s / Math.exp(FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS[17] * FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS[18])
    expect(raw).toBeGreaterThan(cap)
    expect(fsrs6StabilityAfterFailure(s, d, r)).toBeCloseTo(cap, 12)
  })

  it('explicitly separates rust_fsrs_5_2_0 (G>=3 clamp) from py_fsrs_main (G>=2 clamp) on same-day Hard', () => {
    const s = 10
    const gainHard = fsrs6ShortTermGain(s, 2)
    expect(gainHard).toBeLessThan(1)

    const rustHard = fsrs6StabilityShortTerm(s, 2, 'rust_fsrs_5_2_0')
    const pyHard = fsrs6StabilityShortTerm(s, 2, 'py_fsrs_main')
    expect(rustHard).toBeCloseTo(s * gainHard, 12)
    expect(rustHard).toBeLessThan(s)
    expect(pyHard).toBeCloseTo(s, 12) // clamped >= 1 in py_fsrs_main

    // Good (G=3) clamps >= 1 in both
    const rustGood = fsrs6StabilityShortTerm(10000, 3, 'rust_fsrs_5_2_0')
    const pyGood = fsrs6StabilityShortTerm(10000, 3, 'py_fsrs_main')
    expect(rustGood).toBeGreaterThanOrEqual(10000)
    expect(pyGood).toBeCloseTo(rustGood, 12)

    // Same-day step via fsrs6Step with apply_short_term vs skip_below_cooldown
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const state = fsrs6InitialState(3, t0)
    const sixHoursLater = t0 + 6 * 3600 * 1000
    const skipped = fsrs6Step(state, 2, sixHoursLater, {
      timeMode: 'integer_days',
      sameDayMode: 'skip_below_cooldown',
    })
    expect(skipped.skipped).toBe(true)
    expect(skipped.branch).toBe('cooldown_skipped')
    expect(skipped.state).toEqual(state)

    const shortAppliedRust = fsrs6Step(state, 2, sixHoursLater, {
      timeMode: 'integer_days',
      sameDayMode: 'apply_short_term',
      shortTermVariant: 'rust_fsrs_5_2_0',
    })
    const shortAppliedPy = fsrs6Step(state, 2, sixHoursLater, {
      timeMode: 'integer_days',
      sameDayMode: 'apply_short_term',
      shortTermVariant: 'py_fsrs_main',
    })
    expect(shortAppliedRust.branch).toBe('short_term')
    expect(shortAppliedPy.branch).toBe('short_term')
    expect(shortAppliedRust.state.stabilityDays).toBeLessThan(shortAppliedPy.state.stabilityDays)
  })

  it('verifies analytic partial derivatives against central finite differences (MATH-035, MATH-036)', () => {
    const delta = 5.5
    const s = 12.3
    const h = 1e-6
    const derivs = fsrs6RetrievabilityDerivatives(delta, s)
    const fdDelta = (fsrs6Retrievability(delta + h, s).value - fsrs6Retrievability(delta - h, s).value) / (2 * h)
    const fdS = (fsrs6Retrievability(delta, s + h).value - fsrs6Retrievability(delta, s - h).value) / (2 * h)

    expect(derivs.dRdDelta).toBeLessThan(0)
    expect(derivs.dRdS).toBeGreaterThanOrEqual(0)
    expect(derivs.dRdDelta).toBeCloseTo(fdDelta, 8)
    expect(derivs.dRdS).toBeCloseTo(fdS, 8)
    expect(fsrs6RetrievabilityDerivatives(0, s).dRdS).toBe(0)
  })

  it('verifies target interval inverse property, bounds, and rounding (MATH-037)', () => {
    expect(fsrs6TargetInterval(0.9, 14.2)).toBeCloseTo(14.2, 10)
    const interval = fsrs6TargetInterval(0.85, 10)
    expect(fsrs6Retrievability(interval, 10).value).toBeCloseTo(0.85, 12)
    expect(fsrs6TargetInterval(0.85, 10, undefined, { rounding: 'floor' })).toBe(Math.floor(interval))
    expect(fsrs6TargetInterval(0.85, 10, undefined, { rounding: 'round' })).toBe(Math.round(interval))
    expect(fsrs6TargetInterval(0.85, 10, undefined, { rounding: 'ceil' })).toBe(Math.ceil(interval))
    expect(fsrs6TargetInterval(0.01, 1000, undefined, { maxIntervalDays: 365 })).toBe(365)
    expect(fsrs6TargetInterval(0.9999, 1, undefined, { minIntervalDays: 1 })).toBe(1)
  })

  it('isolates experimental surprise boost behind explicit opt-in flag (Section 5.3)', () => {
    expect(() => fsrs6ApplyExperimentalSurpriseBoost(2.3065, 0.8, { enableExperimentalSurpriseBoost: false }))
      .toThrow(MemoryMathError)
    const boosted = fsrs6ApplyExperimentalSurpriseBoost(2.3065, 0.8, { enableExperimentalSurpriseBoost: true })
    expect(boosted).toBeCloseTo(2.3065 * (1 + 0.5 * 0.8), 12)
  })

  it('replays revisions from checkpoint without double-counting corrected reviews (Section 17.3)', () => {
    const t0 = Date.UTC(2026, 11, 1)
    const day = SECONDS_PER_DAY * 1000
    const replay = fsrs6ReplayFromCheckpoint(null, [
      { reviewId: 'r2', revision: 1, reviewedAtMs: t0 + 3 * day, stableSeq: 2, rating: 1 },
      { reviewId: 'r1', revision: 1, reviewedAtMs: t0, stableSeq: 1, rating: 3 },
      // Revision 2 corrects r2 from Again(1) to Good(3)
      { reviewId: 'r2', revision: 2, reviewedAtMs: t0 + 3 * day, stableSeq: 2, rating: 3 },
      // r3 is later retracted
      { reviewId: 'r3', revision: 1, reviewedAtMs: t0 + 5 * day, stableSeq: 3, rating: 4 },
      { reviewId: 'r3', revision: 2, retracted: true, reviewedAtMs: t0 + 5 * day, stableSeq: 3, rating: 4 },
    ])

    expect(replay.appliedReviews.map(r => `${r.reviewId}:v${r.revision}`)).toEqual(['r1:v1', 'r2:v2'])
    const expectedStep1 = fsrs6Step(null, 3, t0)
    const expectedStep2 = fsrs6Step(expectedStep1.state, 3, t0 + 3 * day)
    expect(replay.finalState).toEqual(expectedStep2.state)
  })

  it('rejects negative intervals, invalid parameters, and computes calibration log loss', () => {
    const t0 = Date.UTC(2026, 11, 1)
    const st = fsrs6InitialState(3, t0)
    expect(() => fsrs6Step(st, 3, t0 - 1000)).toThrow(MemoryMathError)
    expect(() => validateFsrs6Parameters([1, 2, 3])).toThrow(MemoryMathError)
    expect(() => validateFsrs6Parameters([...FSRS6_RUST_5_2_0_DEFAULT_PARAMETERS.slice(0, 20), 0])).toThrow(MemoryMathError)
    expect(() => fsrs6Factor(0)).toThrow(MemoryMathError)
    expect(() => fsrs6TargetInterval(1, 5)).toThrow(MemoryMathError)
    expect(() => fsrs6TargetInterval(0, 5)).toThrow(MemoryMathError)

    const loss = fsrs6CalibrationWeightedLogLoss([
      { targetOutcome: 1, predictedRetention: 0.9, weight: 2 },
      { targetOutcome: 0, predictedRetention: 0.2, weight: 1 },
    ])
    expect(loss).toBeCloseTo(-(2 * Math.log(0.9) + Math.log(0.8)), 12)
    expect(() => fsrs6CalibrationWeightedLogLoss([])).toThrow(MemoryMathError)
  })

  it('satisfies FSRS-6 mathematical invariants over random valid inputs (property test)', () => {
    const ratingArb = fc.constantFrom<FsrsRating>(1, 2, 3, 4)
    fc.assert(
      fc.property(
        fc.double({ min: FSRS6_S_MIN, max: 1000, noNaN: true }),
        fc.double({ min: FSRS6_D_MIN, max: FSRS6_D_MAX, noNaN: true }),
        fc.double({ min: 0, max: 500, noNaN: true }),
        fc.double({ min: 0.01, max: 0.99, noNaN: true }),
        ratingArb,
        (s, d, delta, rho, g) => {
          const r0 = fsrs6Retrievability(0, s).value
          const rS = fsrs6Retrievability(s, s).value
          const rDelta = fsrs6Retrievability(delta, s).value
          const rLater = fsrs6Retrievability(delta + 1, s).value
          expect(r0).toBeCloseTo(1, 12)
          expect(rS).toBeCloseTo(0.9, 12)
          expect(rLater).toBeLessThanOrEqual(rDelta)

          const invInterval = fsrs6TargetInterval(rho, s)
          expect(fsrs6Retrievability(invInterval, s).value).toBeCloseTo(rho, 8)

          const t0 = 1_700_000_000_000
          const step = fsrs6Step(
            {
              stabilityDays: s,
              difficulty: d,
              lastReviewedAtMs: t0,
              version: 1,
              parameterFingerprint: fsrs6ParameterFingerprint(),
              reviewKind: 'probe_review',
            },
            g,
            t0 + Math.max(1, delta) * SECONDS_PER_DAY * 1000,
            { timeMode: 'fractional_days', sameDayMode: 'apply_short_term' },
          )
          expect(Number.isFinite(step.state.stabilityDays)).toBe(true)
          expect(step.state.stabilityDays).toBeGreaterThanOrEqual(FSRS6_S_MIN)
          expect(step.state.stabilityDays).toBeLessThanOrEqual(FSRS6_S_MAX)
          expect(step.state.difficulty).toBeGreaterThanOrEqual(FSRS6_D_MIN)
          expect(step.state.difficulty).toBeLessThanOrEqual(FSRS6_D_MAX)
        },
      ),
      { numRuns: 100 },
    )
  })
})

describe('FSRS-7 official 34-param dual-stability model (MATH-047)', () => {
  it('pins upstream commit SHA, validates 34 parameters, and executes dual-stability steps', () => {
    expect(FSRS7_PINNED_REFERENCE.commitSha).toBe('b4b02549fdf21afcbeb5f4098f6c3623c46ca5d2')
    expect(FSRS7_DEFAULT_PARAMETERS.length).toBe(34)
    expect(fsrs7ParameterFingerprint().length).toBe(64)
    expect(() => validateFsrs7Parameters([1, 2, 3])).toThrow(MemoryMathError)

    const t0 = Date.UTC(2026, 11, 1)
    const init = fsrs7InitialState(3, t0)
    expect(init.algorithmVersion).toBe('fsrs-7-34p')
    expect(init.stabilityLong).toBeCloseTo(3.9221, 10)
    expect(init.stabilityShort).toBeCloseTo(0.8 * 3.9221, 10)
    expect(init.difficulty).toBeCloseTo(fsrs7UnclippedInitDifficulty(3), 10)
    expect(init.stateOrigin).toBe('fsrs7_native')

    // Forgetting curve at t=0 gives 1 - 1e-5 (rescaled) and rawMixture = 1
    const c0 = fsrs7ForgettingCurve(0, init)
    expect(c0.rawMixture).toBeCloseTo(1, 12)
    expect(c0.retention).toBeCloseTo(1 - FSRS7_RETENTION_EPS, 12)
    expect(c0.rShort).toBeCloseTo(1, 12)
    expect(c0.rLong).toBeCloseTo(1, 12)

    const c5 = fsrs7ForgettingCurve(5, init)
    expect(c5.retention).toBeLessThan(c0.retention)
    expect(c5.retention).toBeGreaterThan(FSRS7_RETENTION_EPS)
    expect(fsrs7ShortComponentRecall(5, init.stabilityShort)).toBeCloseTo(c5.rShort, 12)

    // Success and lapse steps
    const s2 = fsrs7Step(init, 3, 4.0, t0 + 4 * SECONDS_PER_DAY * 1000)
    expect(s2.stabilityLong).toBeGreaterThan(init.stabilityLong)
    expect(s2.version).toBe(2)

    const s3Lapse = fsrs7Step(s2, 1, 10.5, t0 + 14.5 * SECONDS_PER_DAY * 1000)
    expect(s3Lapse.stabilityLong).toBeLessThanOrEqual(s2.stabilityLong)
    expect(s3Lapse.stabilityShort).toBeLessThanOrEqual(0.8 * s3Lapse.stabilityLong + 1e-12)
    expect(s3Lapse.difficulty).toBeGreaterThan(s2.difficulty)
    expect(fsrs7NextDifficulty(5, 1, 0.9)).toBeGreaterThan(fsrs7NextDifficulty(5, 1, 0.2))
    expect(fsrs7NextStabilityComponent(5, 5, 0.85, 4, 7)).toBeGreaterThan(5)
  })

  it('solves target interval R(Delta*) = rho accurately via bisection', () => {
    const t0 = Date.UTC(2026, 11, 1)
    const state = fsrs7Step(fsrs7InitialState(3, t0), 3, 3.5, t0 + 3.5 * SECONDS_PER_DAY * 1000)

    for (const rho of [0.95, 0.9, 0.8, 0.5]) {
      const solved = fsrs7TargetInterval(rho, state)
      expect(solved.bracketed).toBe(true)
      expect(solved.achievedRetention).toBeCloseTo(rho, 8)
      expect(fsrs7ForgettingCurve(solved.intervalDays, state).retention).toBeCloseTo(rho, 8)
    }

    const rawSolved = fsrs7TargetInterval(0.9, state, undefined, { targetCurve: 'raw_mixture' })
    expect(fsrs7ForgettingCurve(rawSolved.intervalDays, state).rawMixture).toBeCloseTo(0.9, 8)

    // Unbracketed when maxIntervalDays is tiny
    const unbracketed = fsrs7TargetInterval(0.1, state, undefined, { maxIntervalDays: 0.01 })
    expect(unbracketed.bracketed).toBe(false)
    expect(unbracketed.intervalDays).toBe(0.01)

    expect(() => fsrs7TargetInterval(1 - FSRS7_RETENTION_EPS, state)).toThrow(MemoryMathError)
    expect(() => fsrs7TargetInterval(FSRS7_RETENTION_EPS, state)).toThrow(MemoryMathError)
  })

  it('distinguishes lossless history replay from heuristic single-S migration', () => {
    const t0 = Date.UTC(2026, 11, 1)
    const day = SECONDS_PER_DAY * 1000
    const replayed = fsrs7ReplayHistory([
      { deltaDays: 0, rating: 3, reviewedAtMs: t0 },
      { deltaDays: 2.5, rating: 3, reviewedAtMs: t0 + 2.5 * day },
      { deltaDays: 7.25, rating: 2, reviewedAtMs: t0 + 9.75 * day },
    ])
    expect(replayed).not.toBeNull()
    expect(replayed?.stateOrigin).toBe('fsrs7_native')
    expect(replayed?.stabilityLong).toBeGreaterThanOrEqual(FSRS7_S_MIN)
    expect(replayed?.stabilityLong).toBeLessThanOrEqual(FSRS7_S_MAX)

    const migrated = fsrs7MigrateFromSingleStabilityHypothesis(10, 5, t0)
    expect(migrated.stateOrigin).toBe('unverified_heuristic_migration')
    expect(migrated.stabilityShort).toBeCloseTo(8, 12)
    expect(fsrs7ReplayHistory([])).toBeNull()
  })
})
