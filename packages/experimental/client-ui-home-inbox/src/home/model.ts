/** Pure Home page model: time and money formatting, budget fill, and failure messages. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { HomeKey, NS } from './locales.ts'
import type { HomeResidentBudget } from './types.ts'

/** Translate in the Home namespace. */
export type HomeTranslate = TranslateNS<typeof NS>

const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const DAY_CLOCK: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }

/**
 * Whether two instants fall on the same calendar day in the browser's time zone.
 * @param epochMs - the instant to place.
 * @param dayEpochMs - the page's generated instant.
 * @returns true when year, month, and day match locally.
 */
function sameLocalDay(epochMs: number, dayEpochMs: number): boolean {
  const left = new Date(epochMs)
  const right = new Date(dayEpochMs)
  return left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth() && left.getDate() === right.getDate()
}

/**
 * Format an epoch-millisecond instant for a list row.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param dayEpochMs - the page's generated instant; times on that local day omit the date.
 * @param locale - active UI locale when available.
 * @returns hour and minute when it is the same local day, otherwise month, day, hour, and minute. Seconds are omitted.
 */
export function formatTime(epochMs: number, dayEpochMs: number, locale?: string): string {
  return new Date(epochMs).toLocaleString(locale, sameLocalDay(epochMs, dayEpochMs) ? CLOCK : DAY_CLOCK)
}

/**
 * Format a dollar amount as a short number for the budget row.
 * @param usd - amount in US dollars.
 * @param locale - active UI locale when available.
 * @returns the number with cents only when the amount has them, and without a currency word.
 */
export function formatAmount(usd: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: Number.isInteger(usd) ? 0 : 2 }).format(usd)
}

/**
 * Format the calendar day of an instant for the page title.
 * @param epochMs - milliseconds since the Unix epoch.
 * @param locale - active UI locale when available.
 * @returns the weekday and date in the browser's locale and time zone, without a clock time.
 */
export function formatDay(epochMs: number, locale?: string): string {
  return new Date(epochMs).toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })
}

/**
 * Format a US dollar amount for the member's locale.
 * @param usd - amount in US dollars.
 * @param locale - active UI locale when available.
 * @returns the amount with its currency symbol; cents appear only when the amount has them.
 */
export function formatUsd(usd: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: Number.isInteger(usd) ? 0 : 2 }).format(usd)
}

/** How a resident's daily cost budget is drawn. */
export type BudgetBar =
  /** A cost limit exists: the filled share is the spent amount over the limit, capped at 100. */
  | { readonly kind: 'limited'; readonly percent: number; readonly over: boolean; readonly limit: number }
  /** Only a token limit exists; there is no usage to draw. */
  | { readonly kind: 'tokens'; readonly limit: number }
  /** No limit is set. */
  | { readonly kind: 'unlimited' }

/**
 * Decide how to draw a resident's budget.
 * @param budget - the resident's daily budget from the Host.
 * @returns a filled bar when a cost limit above zero exists, otherwise a token-limit note or no limit.
 */
export function budgetBar(budget: HomeResidentBudget): BudgetBar {
  if (budget.limitUsd !== undefined && budget.limitUsd > 0) {
    return {
      kind: 'limited',
      percent: Math.min(100, Math.round(budget.spentUsd / budget.limitUsd * 100)),
      over: budget.spentUsd >= budget.limitUsd,
      limit: budget.limitUsd,
    }
  }
  return budget.limitTokens === undefined ? { kind: 'unlimited' } : { kind: 'tokens', limit: budget.limitTokens }
}

/** A translated failure notice: dictionary key and parameters. */
export interface FailureMessage {
  /** Dictionary key. */
  readonly key: HomeKey
}

/**
 * Map a failed call to a plain notice.
 * @param error - the failure the controller reported.
 * @returns the dictionary key for the notice.
 */
export function failureMessage(error: RemoteFailure): FailureMessage {
  return error.code === 'home/unauthenticated' ? { key: 'error.unauthenticated' } : { key: 'error.generic' }
}
