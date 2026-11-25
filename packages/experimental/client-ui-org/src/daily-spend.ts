/** Recorded daily spending for an authorized organization resident. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-experimental-budget'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'

/**
 * Read a resident's configured daily budget and recorded expenses.
 * @param ctx - Host context with optional budget ledger.
 * @param resident - resident already authorized for the caller.
 * @param dayStart - start of the Host's day.
 * @returns amounts in USD, omitted when the corresponding data is unavailable.
 */
export function dailySpend(ctx: Context, resident: ResidentView, dayStart: number): {
  readonly dailySpendUsd?: number
  readonly dailyBudgetUsd?: number
} {
  const ledger = ctx.get('budget')
  const account = ledger?.accountFor({ kind: 'resident', ref: resident.id })
  const dailyBudgetUsd = resident.charter.budget.dailyCostLimitUsd ?? (account === undefined ? undefined : account.daily / 1_000_000)
  const limit = dailyBudgetUsd === undefined ? {} : { dailyBudgetUsd }
  if (ledger === undefined || account === undefined) return limit
  const now = Date.now()
  let micros = 0
  for (const entry of ledger.entries(account.id)) {
    if (entry.reason === 'model-usage' && entry.at >= dayStart && entry.at <= now) micros += entry.costMicros
  }
  return { ...limit, dailySpendUsd: micros / 1_000_000 }
}
