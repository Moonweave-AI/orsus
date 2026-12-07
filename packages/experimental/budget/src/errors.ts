/**
 * Typed failures raised by the budget ledger.
 * @module @moonweaveai/cantilune-experimental-budget/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable failure codes for the budget ledger.
 *
 * - `BUDGET_INPUT_INVALID`: a caller-supplied id, ref, amount, or time is unusable.
 * - `BUDGET_ACCOUNT_EXISTS`: the id or owner is already stored.
 * - `BUDGET_ACCOUNT_NOT_FOUND`: the id is not stored.
 * - `BUDGET_ACCOUNT_REQUIRED`: a resident asked to spend without a budget account.
 * - `BUDGET_ACCOUNT_CLOSED`: a paying account is closed to new spending.
 * - `BUDGET_LIMIT_EXCEEDED`: a paying account is over its daily or monthly limit, or its breaker is tripped.
 * - `BUDGET_STORE_INVALID`: stored spend is not a safe integer.
 * - `BUDGET_CLOSED`: the service has stopped.
 */
export type BudgetErrorCode =
  | 'BUDGET_INPUT_INVALID'
  | 'BUDGET_ACCOUNT_EXISTS'
  | 'BUDGET_ACCOUNT_NOT_FOUND'
  | 'BUDGET_ACCOUNT_CLOSED'
  | 'BUDGET_ACCOUNT_REQUIRED'
  | 'BUDGET_LIMIT_EXCEEDED'
  | 'BUDGET_STORE_INVALID'
  | 'BUDGET_CLOSED'

/** Failure raised by budget account and usage operations. */
export class BudgetError extends HarnessError {
  declare readonly code: BudgetErrorCode
}
