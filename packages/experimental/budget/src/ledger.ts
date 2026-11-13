/**
 * Pure breaker and cap arithmetic. Spend is summed from entries; the account
 * row is not updated when a breaker trips.
 * @module @moonweaveai/dsh-experimental-budget/ledger
 */

import { assertNever } from '@moonweaveai/dsh-util-values'
import { BudgetError } from './errors.ts'
import type { BudgetEntry, BudgetEntryReason, BudgetLimitState, BudgetOwner } from './types.ts'

/**
 * Identity of one payer, used to reject a second account for the same owner.
 * @param owner - payer kind and ref.
 * @returns a key unique for that payer.
 */
export function ownerKey(owner: BudgetOwner): string {
  switch (owner.kind) {
    case 'resident':
    case 'circle':
    case 'project':
    case 'global':
      return `${owner.kind}\0${owner.ref}`
    /* v8 ignore start -- BudgetOwner.kind is resident|circle|project|global. */
    default:
      return assertNever(owner)
    /* v8 ignore stop */
  }
}

/**
 * Inputs of {@link limitState}. Amounts are integer micros.
 */
export interface LimitStateInput {
  /** Entries of one account. */
  readonly entries: readonly BudgetEntry[]
  /** Instant being queried, epoch milliseconds. */
  readonly at: number
  /** Breaker window length in milliseconds. */
  readonly windowMs: number
  /** Daily cap in micros. */
  readonly daily: number
  /** Monthly cap in micros. */
  readonly monthly: number
  /** Breaker threshold in micros. */
  readonly breakerRate: number
}

/**
 * Sum model spend and compare it with the account caps.
 * @param input - entries, query instant, window, and caps.
 * @returns breaker and calendar spend at that instant.
 * @throws BudgetError `BUDGET_STORE_INVALID` when a sum is not a safe integer.
 */
export function limitState(input: LimitStateInput): BudgetLimitState {
  const day = utcDay(input.at)
  const month = utcMonth(input.at)
  let resetAt: number | undefined
  for (const entry of input.entries) {
    if (entry.reason === 'human-reset' && entry.at <= input.at && (resetAt === undefined || entry.at > resetAt)) {
      resetAt = entry.at
    }
  }
  const windowStart = input.at - input.windowMs
  const floor = resetAt === undefined ? windowStart : Math.max(windowStart, resetAt)
  let windowSpendMicros = 0
  let dailySpendMicros = 0
  let monthlySpendMicros = 0
  for (const entry of input.entries) {
    if (!countsAsSpend(entry.reason) || entry.at > input.at) continue
    if (entry.at > floor) windowSpendMicros = addSpend(windowSpendMicros, entry.costMicros)
    if (utcDay(entry.at) === day) dailySpendMicros = addSpend(dailySpendMicros, entry.costMicros)
    if (utcMonth(entry.at) === month) monthlySpendMicros = addSpend(monthlySpendMicros, entry.costMicros)
  }
  return {
    tripped: windowSpendMicros > input.breakerRate,
    windowSpendMicros,
    dailySpendMicros,
    monthlySpendMicros,
    dailyExceeded: dailySpendMicros > input.daily,
    monthlyExceeded: monthlySpendMicros > input.monthly,
  }
}

function countsAsSpend(reason: BudgetEntryReason): boolean {
  switch (reason) {
    case 'model-usage':
      return true
    case 'human-reset':
      return false
    /* v8 ignore start -- BudgetEntryReason is model-usage|human-reset. */
    default:
      return assertNever(reason)
    /* v8 ignore stop */
  }
}

function addSpend(total: number, amount: number): number {
  const sum = total + amount
  if (!Number.isSafeInteger(sum)) {
    throw new BudgetError('stored budget spend is not a safe integer', 'BUDGET_STORE_INVALID')
  }
  return sum
}

function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}

function utcMonth(at: number): string {
  return new Date(at).toISOString().slice(0, 7)
}
