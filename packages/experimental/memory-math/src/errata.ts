/**
 * Isolated FSRS erratum and historical forgetting curves (MATH-033, MATH-034).
 *
 * Every function in this module is strictly guarded against entering production
 * ranking: callers MUST pass an explicit guard object proving non-production
 * comparison or erratum verification usage. Calling with `productionRanking: true`
 * or an invalid purpose throws `MemoryMathError('ERRATUM_BLOCKED_IN_PRODUCTION')`.
 */

import { MemoryMathError, assertNonNegative, assertPositive } from './quantities.ts'

/** Explicit runtime guard token preventing historical or erroneous formulas from entering production ranking. */
export interface NonProductionFormulaGuard {
  /** Declared diagnostic purpose. */
  readonly purpose: 'erratum_verification' | 'historical_comparison'
  /** Must be literally false; any other value throws ERRATUM_BLOCKED_IN_PRODUCTION. */
  readonly productionRanking: false
}

function assertNonProductionGuard(
  guard: { readonly purpose?: string; readonly productionRanking?: boolean } | undefined,
  formulaName: string,
): void {
  if (
    guard === undefined
    || guard.productionRanking !== false
    || (guard.purpose !== 'erratum_verification' && guard.purpose !== 'historical_comparison')
  ) {
    throw new MemoryMathError(
      'ERRATUM_BLOCKED_IN_PRODUCTION',
      `${formulaName} is restricted to non-production verification/comparison and cannot enter production ranking`,
    )
  }
}

/**
 * Evaluate the erroneous manuscript forgetting curve R_note(Delta, S) = (1 + Delta / (9S))^(-1/2) (MATH-033).
 * Erratum: at Delta = S, R_note(S, S) = (10/9)^(-1/2) ~= 0.9486832980505138 != 0.9.
 * Blocked from production ranking by mandatory runtime guard.
 * @param elapsedDays - elapsed interval Delta >= 0 in days.
 * @param stabilityDays - stability S > 0 in days.
 * @param guard - mandatory non-production verification guard.
 * @returns erroneous curve value for erratum demonstration only.
 */
export function erratumManuscriptForgettingCurve(
  elapsedDays: number,
  stabilityDays: number,
  guard: NonProductionFormulaGuard,
): number {
  assertNonProductionGuard(guard, 'erratumManuscriptForgettingCurve (R_note)')
  assertNonNegative(elapsedDays, 'elapsedDays')
  assertPositive(stabilityDays, 'stabilityDays')
  return (1 + elapsedDays / (9 * stabilityDays)) ** (-0.5)
}

/**
 * Evaluate the historical FSRS-4 forgetting curve R_4(Delta, S) = (1 + Delta / (9S))^(-1) (MATH-034).
 * Satisfies R_4(S, S) = 0.9, superseded by FSRS-4.5 / FSRS-6 / FSRS-7.
 * Blocked from production ranking by mandatory runtime guard.
 * @param elapsedDays - elapsed interval Delta >= 0 in days.
 * @param stabilityDays - stability S > 0 in days.
 * @param guard - mandatory non-production historical comparison guard.
 * @returns historical FSRS-4 curve value.
 */
export function historicalFsrs4ForgettingCurve(
  elapsedDays: number,
  stabilityDays: number,
  guard: NonProductionFormulaGuard,
): number {
  assertNonProductionGuard(guard, 'historicalFsrs4ForgettingCurve (R_4)')
  assertNonNegative(elapsedDays, 'elapsedDays')
  assertPositive(stabilityDays, 'stabilityDays')
  return (1 + elapsedDays / (9 * stabilityDays)) ** (-1)
}

/**
 * Evaluate the historical FSRS-4.5 forgetting curve R_4.5(Delta, S) = (1 + 19*Delta / (81S))^(-1/2) (MATH-034).
 * Satisfies R_4.5(S, S) = 0.9, superseded by FSRS-6 / FSRS-7.
 * Blocked from production ranking by mandatory runtime guard.
 * @param elapsedDays - elapsed interval Delta >= 0 in days.
 * @param stabilityDays - stability S > 0 in days.
 * @param guard - mandatory non-production historical comparison guard.
 * @returns historical FSRS-4.5 curve value.
 */
export function historicalFsrs45ForgettingCurve(
  elapsedDays: number,
  stabilityDays: number,
  guard: NonProductionFormulaGuard,
): number {
  assertNonProductionGuard(guard, 'historicalFsrs45ForgettingCurve (R_4.5)')
  assertNonNegative(elapsedDays, 'elapsedDays')
  assertPositive(stabilityDays, 'stabilityDays')
  return (1 + (19 * elapsedDays) / (81 * stabilityDays)) ** (-0.5)
}
