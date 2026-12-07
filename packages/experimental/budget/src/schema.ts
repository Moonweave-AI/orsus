/**
 * Durable schemas for `budget_account` and `budget_entry`.
 * A charge writes only `budget_entry`. Breaker state is derived from those
 * rows, so the account domain is not in the charge transaction.
 * @module @moonweaveai/cantilune-experimental-budget/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { SessionId } from '@moonweaveai/cantilune-session'
import { BudgetAccountId } from './types.ts'
import type { BudgetAccount, BudgetEntry, BudgetEntryReason, BudgetOwner } from './types.ts'

const count = z.number().int().nonnegative()
const accountId = z.string().min(1).transform(value => BudgetAccountId(value))
const sessionId = z.string().min(1).transform(value => SessionId(value))
const reason: z.ZodType<BudgetEntryReason> = z.enum(['model-usage', 'human-reset', 'environment-usage'])
const amount = z.number().nonnegative()

const ownerSchema: z.ZodType<BudgetOwner> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('resident'), ref: z.string().min(1) }),
  z.object({ kind: z.literal('circle'), ref: z.string().min(1) }),
  z.object({ kind: z.literal('project'), ref: z.string().min(1) }),
  z.object({ kind: z.literal('global'), ref: z.string().min(1) }),
])

/** Durable-row schema of one `accounts` record. Amounts are integer micros. */
export const budgetAccountSchema: z.ZodType<BudgetAccount> = z.object({
  id: accountId,
  owner: ownerSchema,
  closed: z.boolean().optional(),
  ceilings: z.object({ monthly: count.optional(), breakerRate: count.optional() }).optional(),
  daily: count,
  monthly: count,
  breakerRate: count,
})

/** Durable-row schema of one `entries` record. */
export const budgetEntrySchema: z.ZodType<BudgetEntry> = z.object({
  accountId,
  at: count,
  tokensIn: count,
  tokensOut: count,
  costMicros: count,
  sessionId: sessionId.optional(),
  reason,
  environment: z.object({
    environmentId: z.string().min(1),
    cpuSeconds: amount,
    gpuSeconds: amount,
    diskMiB: amount.optional(),
  }).optional(),
})

/**
 * Storage key for one turn's model-usage row.
 * @param accountId - account being charged.
 * @param sessionId - session of the turn.
 * @param turn - turn number.
 * @returns the `entries` table key. A later report of the same turn overwrites it.
 */
export function modelUsageKey(accountId: string, sessionId: string, turn: number): string {
  return `usage\0${accountId}\0${sessionId}\0${turn}`
}

/**
 * Storage key for one environment-usage row.
 * @param accountId - account being charged.
 * @param environmentId - environment that used the resources.
 * @param at - sample instant in epoch milliseconds.
 * @returns the `entries` table key. A second sample of the same environment at the same instant is added to it.
 */
export function environmentUsageKey(accountId: string, environmentId: string, at: number): string {
  return `environment\0${accountId}\0${environmentId}\0${at}`
}

/**
 * Storage key for one human-reset marker.
 * @param accountId - account being reset.
 * @param at - reset instant in epoch milliseconds.
 * @returns the `entries` table key.
 */
export function humanResetKey(accountId: string, at: number): string {
  return `reset\0${accountId}\0${at}`
}

/** Storage domain for budget accounts. Version 1. */
export const budgetAccountDomainSpec = defineDomain({
  name: 'budget_account',
  version: 1,
  tables: {
    accounts: domainTable<string, BudgetAccount>(budgetAccountSchema),
  },
})

/** Storage domain for budget entries. Version 1. */
export const budgetEntryDomainSpec = defineDomain({
  name: 'budget_entry',
  version: 1,
  tables: {
    entries: domainTable<string, BudgetEntry>(budgetEntrySchema),
  },
})
