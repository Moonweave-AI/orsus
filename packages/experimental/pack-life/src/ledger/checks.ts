/**
 * Ledger checks: pure functions from entries and a calendar day to findings. The heartbeat agenda provider runs them;
 * nothing here reads the Space or the clock.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/checks
 */

import { formatMinor } from '../money.ts'
import { merchantKey, type CheckKind, type LedgerEntry, type LedgerEntryId, type LedgerFinding, type Recurrence } from './types.ts'

/** Windows and thresholds of the checks. */
export interface CheckLimits {
  readonly renewalWindowDays: number
  readonly trialWindowDays: number
  readonly dueWindowDays: number
  readonly duplicateWindowDays: number
  readonly priceIncreasePercent: number
  readonly recentChargeDays: number
  readonly minRecurrences: number
  readonly summaryChars: number
}

const DAY_MS = 86_400_000

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS
}

function dateOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10)
}

/**
 * Add one billing cycle to a date; a month that is too short ends on its last day.
 * @param date - `YYYY-MM-DD`.
 * @param cycle - billing cycle.
 * @returns the date one cycle later.
 */
export function addCycle(date: string, cycle: Recurrence): string {
  if (cycle === 'weekly') return dateOfDay(dayNumber(date) + 7)
  const months = cycle === 'monthly' ? 1 : cycle === 'quarterly' ? 3 : 12
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number)
  const target = new Date(Date.UTC(year, month - 1 + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  return dateOfDay(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, last)) / DAY_MS)
}

/**
 * Name the billing cycle of an interval.
 * @param days - days between two charges.
 * @returns the cycle, or `undefined` when the interval is no billing cycle.
 */
export function cycleOfInterval(days: number): Recurrence | undefined {
  if (days >= 6 && days <= 8) return 'weekly'
  if (days >= 27 && days <= 33) return 'monthly'
  if (days >= 87 && days <= 94) return 'quarterly'
  if (days >= 358 && days <= 372) return 'yearly'
  return undefined
}

interface Series {
  readonly key: string
  /** Charges oldest first. */
  readonly entries: readonly LedgerEntry[]
  readonly last: LedgerEntry
  readonly cycle: Recurrence
}

/** Charges of one merchant and currency whose intervals are one billing cycle, or that name their cycle. */
function recurringSeries(entries: readonly LedgerEntry[], minRecurrences: number): readonly Series[] {
  const groups = Map.groupBy(entries.filter(entry => entry.paid && entry.amountMinor > 0), entry => `${merchantKey(entry.merchant)}|${entry.currency}`)
  const series: Series[] = []
  for (const [key, group] of groups) {
    const sorted = group.toSorted((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    const stated = sorted.findLast(entry => entry.recurrence !== undefined)?.recurrence
    const cycles = sorted.flatMap((entry, index) => {
      const earlier = sorted[index - 1]
      return earlier === undefined ? [] : [cycleOfInterval(dayNumber(entry.date) - dayNumber(earlier.date))]
    })
    const enough = cycles.length >= minRecurrences - 1 && cycles.length > 0
    const steady = enough && cycles.every(cycle => cycle !== undefined && cycle === cycles[0])
    const observed = steady ? cycles[0] : undefined
    const cycle = stated ?? observed
    const last = sorted.at(-1)
    if (cycle !== undefined && last !== undefined) series.push({ key, entries: sorted, last, cycle })
  }
  return series
}

function line(text: string, limits: CheckLimits): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim()
  return flat.length <= limits.summaryChars ? flat : `${flat.slice(0, limits.summaryChars - 1)}…`
}

function money(entry: LedgerEntry): string {
  return `${formatMinor(entry.amountMinor, entry.currency)} ${entry.currency}`
}

/**
 * Run every check over a ledger.
 * @param entries - all ledger entries.
 * @param today - the resident's local calendar day, `YYYY-MM-DD`.
 * @param limits - windows and thresholds.
 * @returns findings ordered by due date, then by check.
 */
export function runChecks(entries: readonly LedgerEntry[], today: string, limits: CheckLimits): readonly LedgerFinding[] {
  const now = dayNumber(today)
  const found: LedgerFinding[] = []
  const push = (check: CheckKind, key: string, ref: LedgerEntryId, summary: string, dueAt: string): void => {
    found.push({ check, key: `${check}:${key}`, ref, summary: line(summary, limits), dueAt })
  }
  const series = recurringSeries(entries, limits.minRecurrences)
  for (const { key, entries: charges, last, cycle } of series) {
    const next = addCycle(last.date, cycle)
    if (dayNumber(next) >= now && dayNumber(next) <= now + limits.renewalWindowDays) {
      push('renewal', `${key}:${next}`, last.id, `${last.merchant} renews on ${next} for ${money(last)} (${cycle}).`, next)
    }
    const previous = charges.at(-2)
    if (previous !== undefined && now - dayNumber(last.date) <= limits.recentChargeDays
      && last.amountMinor * 100 > previous.amountMinor * (100 + limits.priceIncreasePercent)) {
      const percent = Math.round(((last.amountMinor - previous.amountMinor) * 1000) / previous.amountMinor) / 10
      push('price-increase', `${key}:${last.date}`, last.id, `${last.merchant} rose from ${money(previous)} to ${money(last)} (+${String(percent)}%) on ${last.date}.`, last.date)
    }
  }
  const sameCharge = Map.groupBy(entries.filter(entry => entry.paid && entry.amountMinor > 0), entry => `${merchantKey(entry.merchant)}|${entry.currency}|${String(entry.amountMinor)}`)
  for (const [key, group] of sameCharge) {
    if (group.length < 2) continue
    const sorted = group.toSorted((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    for (const [index, second] of sorted.entries()) {
      const first = sorted[index - 1]
      if (first === undefined || dayNumber(second.date) - dayNumber(first.date) > limits.duplicateWindowDays) continue
      if (now - dayNumber(second.date) > limits.recentChargeDays) continue
      push('duplicate', `${key}:${first.date}:${second.date}`, second.id, `${second.merchant} charged ${money(second)} on ${first.date} and again on ${second.date}.`, second.date)
    }
  }
  for (const entry of entries) {
    if (entry.trialEnds !== undefined && dayNumber(entry.trialEnds) >= now && dayNumber(entry.trialEnds) <= now + limits.trialWindowDays) {
      push('trial-converting', `${entry.id}:${entry.trialEnds}`, entry.id, `The trial of ${entry.merchant} ends on ${entry.trialEnds}; ${money(entry)} is charged after it.`, entry.trialEnds)
    }
    if (entry.kind === 'invoice' && !entry.paid && entry.dueDate !== undefined && dayNumber(entry.dueDate) <= now + limits.dueWindowDays) {
      const overdue = dayNumber(entry.dueDate) < now
      push('due-date', `${entry.id}:${entry.dueDate}`, entry.id, `${entry.merchant} bill of ${money(entry)} is ${overdue ? 'overdue since' : 'due on'} ${entry.dueDate}.`, entry.dueDate)
    }
  }
  return found.toSorted((a, b) => a.dueAt.localeCompare(b.dueAt) || a.key.localeCompare(b.key))
}
