/**
 * Pure breaker and cap arithmetic. Spend is summed from entries; the account
 * row is not updated when a breaker trips.
 * @module @moonweaveai/cantilune-experimental-budget/ledger
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { BudgetError } from './errors.ts'
import type {
  BudgetAccount, BudgetEntry, BudgetEntryReason, BudgetLimitState, BudgetOwner, ResidentAccountTerms,
} from './types.ts'

/** Ratios that derive an account's monthly limit and breaker rate from its daily limit. */
export type DailyLimitRatios = Pick<ResidentAccountTerms, 'monthlyDays' | 'breakerDailyFraction'>

/** The ratios of `residentBackfill` when the deployment configures none. */
export const DEFAULT_LIMIT_RATIOS: DailyLimitRatios = { monthlyDays: 30, breakerDailyFraction: 0.5 }

/**
 * Account limits that follow one daily cost limit: the monthly limit is the daily limit times `monthlyDays`, and the
 * breaker rate is the daily limit times `breakerDailyFraction`, at least one micro.
 * @param dailyUsd - daily limit in US dollars.
 * @param ratios - monthly days and breaker fraction.
 * @returns the limits in micros, or `undefined` when one is not a non-negative safe integer.
 */
export function limitsFromDaily(
  dailyUsd: number, ratios: DailyLimitRatios,
): Pick<BudgetAccount, 'daily' | 'monthly' | 'breakerRate'> | undefined {
  const daily = dailyMicros(dailyUsd)
  const monthly = daily * ratios.monthlyDays
  const breakerRate = Math.max(1, Math.round(daily * ratios.breakerDailyFraction))
  return [daily, monthly, breakerRate].every(value => Number.isSafeInteger(value) && value >= 0)
    ? { daily, monthly, breakerRate }
    : undefined
}

/**
 * Move an account to a new daily limit without loosening a limit that was set apart from the old one. A monthly
 * limit or breaker rate that the old daily limit derives follows the new one. Any other value, such as one given
 * to `createAccount` or derived with other ratios, becomes a ceiling that later daily changes never exceed.
 * @param account - stored account.
 * @param dailyUsd - new daily limit in US dollars.
 * @param ratios - monthly days and breaker fraction.
 * @returns the account under the new daily limit, or `undefined` when {@link limitsFromDaily} cannot derive it.
 */
export function followDailyLimit(account: BudgetAccount, dailyUsd: number, ratios: DailyLimitRatios): BudgetAccount | undefined {
  const next = limitsFromDaily(dailyUsd, ratios)
  if (next === undefined) return undefined
  const derived = limitsFromDaily(account.daily / 1_000_000, ratios)
  const ceiling = (field: 'monthly' | 'breakerRate') =>
    account.ceilings?.[field] ?? (account[field] === derived?.[field] ? undefined : account[field])
  const monthly = ceiling('monthly')
  const breakerRate = ceiling('breakerRate')
  return {
    ...account,
    daily: next.daily,
    monthly: Math.min(next.monthly, monthly ?? next.monthly),
    breakerRate: Math.min(next.breakerRate, breakerRate ?? next.breakerRate),
    ...monthly === undefined && breakerRate === undefined ? {} : {
      ceilings: {
        ...monthly === undefined ? {} : { monthly },
        ...breakerRate === undefined ? {} : { breakerRate },
      },
    },
  }
}

/**
 * Convert a US dollar amount to micros.
 * @param usd - amount in US dollars.
 * @returns the rounded amount, which may exceed the safe integer range.
 */
export function dailyMicros(usd: number): number {
  return Math.round(usd * 1_000_000)
}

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
    case 'environment-usage':
      return false
    /* v8 ignore start -- BudgetEntryReason is model-usage|human-reset|environment-usage. */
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
