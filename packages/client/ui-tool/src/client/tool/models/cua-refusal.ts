/** The sentence a computer step's card shows for a refusal the desktop helpers report with a stable code. */

/** Stable codes with card copy under `step.refused.<code>`. */
export const CUA_REFUSAL_CODES = [
  'TARGET_ELEVATED',
  'TARGET_UNVERIFIED',
  'WINDOW_CHANGED',
  'WINDOW_UNAVAILABLE',
  'NO_WINDOW_AT_TARGET',
  'FOCUS_MOVED',
  'INPUT_PARTIAL',
  'INPUT_FAILED',
  'SECURE_FIELD_REFUSED',
  'SCREEN_LOCKED',
  'LOCK_STATE_UNKNOWN',
  'STALE_APP',
  'STALE_SNAPSHOT',
  'APP_ACCESS_DENIED',
  'APP_ACCESS_REVOKED',
  'APP_APPROVAL_UNAVAILABLE',
  'HELPER_CONSTRAINED',
  'HELPER_BLOCKED',
  'HELPER_UNAVAILABLE',
] as const

/** A refusal code the card explains. */
export type CuaRefusalCode = (typeof CUA_REFUSAL_CODES)[number]

const CODE = new RegExp(`(?<![A-Z_])(${CUA_REFUSAL_CODES.join('|')})(?![A-Z_])`, 'u')

/**
 * Find the refusal code in a failed step's first result line.
 * @param line - the failed call's first result line, when it has one.
 * @returns the code to explain; undefined keeps the line as it is.
 */
export function cuaRefusalCode(line: string | null): CuaRefusalCode | undefined {
  return CODE.exec(line ?? '')?.[1] as CuaRefusalCode | undefined
}
