/**
 * Idle budget: how much of a resident's day heartbeat turns may spend without a human request.
 * @module @moonweaveai/cantilune-experimental-heartbeat/budget
 */

import type { DutyLedgerRecord } from '@moonweaveai/cantilune-experimental-duty'
import type { BudgetPolicy } from '@moonweaveai/cantilune-experimental-resident/types'

/** Prefix of the event ids that the duty heartbeat source mints; ledger rows with it belong to heartbeat turns. */
export const HEARTBEAT_EVENT_PREFIX = 'heartbeat:'

/** Daily allowances; a member is absent when nothing bounds that unit. */
export interface IdleAllowance {
  readonly usd?: number | undefined
  readonly tokens?: number | undefined
}

/** Spend of heartbeat turns over a period. */
export interface IdleSpend {
  readonly usd: number
  readonly tokens: number
}

/**
 * Compute the daily idle allowance.
 * @param budget - the charter's daily limits.
 * @param share - fraction of those limits idle ticks may use.
 * @param capUsd - plugin-wide daily idle cap in US dollars, if any.
 * @returns the dollar allowance (the smaller of the charter share and the cap, when both exist) and the token allowance.
 */
export function idleAllowance(budget: BudgetPolicy, share: number, capUsd: number | undefined): IdleAllowance {
  const fromCharter = budget.dailyCostLimitUsd === undefined ? undefined : budget.dailyCostLimitUsd * share
  const usd = fromCharter === undefined || capUsd === undefined ? fromCharter ?? capUsd : Math.min(fromCharter, capUsd)
  return {
    usd,
    tokens: budget.dailyTokenLimit === undefined ? undefined : budget.dailyTokenLimit * share,
  }
}

/**
 * Sum the usage that heartbeat turns reported since an instant.
 * @param records - duty ledger rows of one resident.
 * @param sinceMs - epoch milliseconds; usage samples before it are ignored.
 * @returns dollars and tokens.
 */
export function idleSpend(records: readonly DutyLedgerRecord[], sinceMs: number): IdleSpend {
  let usd = 0
  let tokens = 0
  for (const record of records) {
    if (!record.eventId.startsWith(HEARTBEAT_EVENT_PREFIX)) continue
    for (const usage of record.usage ?? []) {
      if (usage.at < sinceMs) continue
      usd += usage.costUsd ?? 0
      tokens += usage.tokens
    }
  }
  return { usd, tokens }
}

/**
 * Decide whether idle spend must stop.
 * @param allowance - daily allowances.
 * @param spend - today's spend.
 * @returns true when no allowance bounds the spend, or a spent amount reached its allowance.
 */
export function isExhausted(allowance: IdleAllowance, spend: IdleSpend): boolean {
  if (allowance.usd === undefined && allowance.tokens === undefined) return true
  return (allowance.usd !== undefined && spend.usd >= allowance.usd) || (allowance.tokens !== undefined && spend.tokens >= allowance.tokens)
}
