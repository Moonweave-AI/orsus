/**
 * Turn usage folded from provider reports and the token meter's cumulative
 * provider-usage projection.
 * @module @moonweaveai/cantilune-experimental-budget/usage
 */

import type { TokenUsage } from '@moonweaveai/cantilune-llm'

/** Cumulative provider token counts from the token meter's `tokenUsage` projection. */
export interface UsageTotals {
  /** Uncached prompt tokens. */
  readonly uncachedInputTokens: number
  /** Output tokens, including reasoning. */
  readonly outputTokens: number
  /** Cache-read tokens. */
  readonly cacheReadTokens: number
  /** Cache-write tokens. */
  readonly cacheWriteTokens: number
}

/** Provider cost accumulated for one open turn, per step. */
export interface OpenTurn {
  /** Turn number from `turn/start`. */
  readonly turn: number
  /** Projection totals at `turn/start`, before this turn's samples. */
  readonly baseline: UsageTotals
  /** Micros per step. A later sample on the same step replaces this unless a retry started. */
  readonly steps: Readonly<Record<number, number>>
  /** Steps whose next sample adds to the previous sample. */
  readonly additive: Readonly<Record<number, true>>
  /** True when a sample's fee was not a finite non-negative USD amount. */
  readonly invalid: boolean
}

/**
 * Result of closing one turn against the projection totals at `turn/end`.
 * Switch on `kind` and end with `assertNever`.
 */
export type TurnCharge =
  | { readonly kind: 'empty' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'regressed' }
  | {
    readonly kind: 'charge'
    readonly tokensIn: number
    readonly tokensOut: number
    readonly costMicros: number
  }

/**
 * Start cost tracking for one turn.
 * @param turn - turn number.
 * @param baseline - projection totals before this turn's samples.
 * @returns empty per-step cost.
 */
export function beginTurn(turn: number, baseline: UsageTotals): OpenTurn {
  return { turn, baseline, steps: {}, additive: {}, invalid: false }
}

/**
 * The next sample on this step adds to the previous fee. A retry of another
 * turn is ignored.
 * @param state - open turn.
 * @param turn - turn named by `llm/retry-started`.
 * @param step - step being retried.
 * @returns the same state, or a copy that adds the next sample.
 */
export function noteRetry(state: OpenTurn, turn: number, step: number): OpenTurn {
  if (state.turn !== turn || !Number.isSafeInteger(step) || step < 0) return state
  return { ...state, additive: { ...state.additive, [step]: true } }
}

/**
 * Record one provider usage sample.
 * @param state - open turn.
 * @param turn - turn of the sample.
 * @param step - step of the sample.
 * @param usage - provider usage, including an optional `costUsd`.
 * @returns updated cost, or `invalid` when the fee cannot be stored.
 */
export function noteSample(state: OpenTurn, turn: number, step: number, usage: TokenUsage): OpenTurn {
  if (state.invalid || state.turn !== turn) return state
  if (!Number.isSafeInteger(step) || step < 0) return { ...state, invalid: true }
  const micros = costUsdToMicros(usage.costUsd)
  if (micros === undefined) return { ...state, invalid: true }
  const previous = state.steps[step] ?? 0
  const next = state.additive[step] === true ? addMicros(previous, micros) : micros
  if (next === undefined) return { ...state, invalid: true }
  const additive: Record<number, true> = {}
  for (const [key, value] of Object.entries(state.additive)) {
    if (Number(key) !== step) additive[Number(key)] = value
  }
  return { ...state, steps: { ...state.steps, [step]: next }, additive }
}

/**
 * Convert a provider USD fee to integer micros.
 * @param costUsd - provider fee. Omitted means zero. A negative, non-finite,
 * or non-integer-micro fee is rejected.
 * @returns micros, or `undefined` when the fee cannot be stored.
 */
export function costUsdToMicros(costUsd: number | undefined): number | undefined {
  if (costUsd === undefined) return 0
  if (!Number.isFinite(costUsd) || costUsd < 0) return undefined
  const micros = Math.round(costUsd * 1_000_000)
  if (!Number.isSafeInteger(micros)) return undefined
  return micros
}

/**
 * Compare projection totals at `turn/end` with the totals at `turn/start`.
 * @param state - open turn, including per-step fees.
 * @param current - projection totals after this turn's samples.
 * @returns a charge, or why the turn records nothing.
 */
export function turnCharge(state: OpenTurn, current: UsageTotals): TurnCharge {
  if (state.invalid) return { kind: 'invalid' }
  const delta = usageDelta(state.baseline, current)
  if (delta === undefined) return { kind: 'regressed' }
  let costMicros = 0
  for (const stepCost of Object.values(state.steps)) {
    const next = addMicros(costMicros, stepCost)
    if (next === undefined) return { kind: 'invalid' }
    costMicros = next
  }
  if (delta.tokensIn === 0 && delta.tokensOut === 0 && costMicros === 0) return { kind: 'empty' }
  return { kind: 'charge', tokensIn: delta.tokensIn, tokensOut: delta.tokensOut, costMicros }
}

function usageDelta(
  baseline: UsageTotals,
  current: UsageTotals,
): { tokensIn: number; tokensOut: number } | undefined {
  const uncached = current.uncachedInputTokens - baseline.uncachedInputTokens
  const output = current.outputTokens - baseline.outputTokens
  const cacheRead = current.cacheReadTokens - baseline.cacheReadTokens
  const cacheWrite = current.cacheWriteTokens - baseline.cacheWriteTokens
  if (![uncached, output, cacheRead, cacheWrite].every(value => Number.isSafeInteger(value) && value >= 0)) {
    return undefined
  }
  const tokensIn = uncached + cacheRead + cacheWrite
  if (!Number.isSafeInteger(tokensIn)) return undefined
  return { tokensIn, tokensOut: output }
}

function addMicros(left: number, right: number): number | undefined {
  const sum = left + right
  return Number.isSafeInteger(sum) ? sum : undefined
}
