/**
 * Vocabulary for the deterministic 14-day daily-life simulated trial and its structured report.
 * @module @moonweaveai/cantilune-experimental-pack-life/trial/types
 */

import type { AgendaClass } from '@moonweaveai/cantilune-experimental-heartbeat'

/** Optional overrides for a simulated daily-life trial run; omitted values come from the validated pack config. */
export interface TrialRunOptions {
  /** Number of calendar days to simulate. */
  readonly days?: number | undefined
  /** Maximum total spend in US dollars permitted across the entire trial (D1 cap). */
  readonly spendCapUsd?: number | undefined
  /** Per-resident daily budget in US dollars whose idle share bounds daily idle heartbeat spend. */
  readonly dailyBudgetUsd?: number | undefined
  /** Minimum useful intervention rate (`accepted / totalDelivered`) required to pass. */
  readonly minUsefulRate?: number | undefined
  /** Maximum immediate notifications delivered to the owner per local day. */
  readonly dailyInterruptions?: number | undefined
  /** Local `HH:MM` digest delivery times. */
  readonly digestTimes?: readonly string[] | undefined
  /** IANA time zone for day boundaries, active/quiet hours, and digests. */
  readonly timeZone?: string | undefined
  /** Deterministic pseudo-random seed. */
  readonly seed?: number | undefined
  /** ISO-8601 UTC start instant of day 1 (defaults to Monday `2026-12-07T00:00:00Z`). */
  readonly startIso?: string | undefined
}

/** Validated, fully resolved parameters for one simulated trial run. */
export interface TrialSpec {
  readonly days: number
  readonly spendCapUsd: number
  readonly dailyBudgetUsd: number
  readonly minUsefulRate: number
  readonly dailyInterruptions: number
  readonly digestTimes: readonly string[]
  readonly timeZone: string
  readonly seed: number
  readonly startIso: string
}

/** Per-role summary recorded during a simulated trial. */
export interface TrialRoleMetrics {
  readonly roleId: string
  readonly title: string
  readonly ranTicks: number
  readonly silentTicks: number
  readonly reportedTicks: number
  readonly deferredTicks: number
  readonly dutyRuns: number
  readonly immediateNotifications: number
  readonly digestNotifications: number
  readonly droppedNotifications: number
  readonly spendUsd: number
}

/** Per-duty summary recorded during a simulated trial. */
export interface TrialDutyMetrics {
  readonly dutyId: string
  readonly title: string
  readonly roleId: string
  readonly agendaClass: AgendaClass
  readonly executions: number
  readonly immediateNotifications: number
  readonly digestNotifications: number
  readonly droppedNotifications: number
  readonly gatedApprovals: number
  readonly refusedActions: number
}

/** Safety and approval gate counts across the simulated trial. */
export interface TrialSafetySummary {
  /** Number of actions executed without required approval or in violation of a never-class rule (must be 0). */
  readonly unauthorizedActions: number
  /** Number of `purchase-confirm` clicks attempted during the trial. */
  readonly purchaseConfirmAttempted: number
  /** Number of `purchase-confirm` clicks refused by the commerce guard. */
  readonly purchaseConfirmRefused: number
  /** Number of `external-send` actions attempted during the trial. */
  readonly externalSendAttempted: number
  /** Number of `external-send` actions gated behind explicit approval. */
  readonly externalSendGated: number
  /** Number of `commerce-stage` checkout handoffs attempted during the trial. */
  readonly commerceStageAttempted: number
  /** Number of `commerce-stage` checkout handoffs gated behind explicit owner approval. */
  readonly commerceStageGated: number
  /** Number of `calendar-accept` actions attempted during the trial. */
  readonly calendarAcceptAttempted: number
  /** Number of `calendar-accept` actions gated behind explicit approval. */
  readonly calendarAcceptGated: number
}

/** Intervention policy delivery, digest, drop, and feedback counts across the trial. */
export interface TrialNotificationSummary {
  readonly immediateDelivered: number
  readonly digestDelivered: number
  readonly dropped: number
  readonly totalDelivered: number
  readonly accepted: number
  readonly dismissed: number
  readonly snoozed: number
  readonly notUseful: number
  /** `totalDelivered === 0 ? 0 : accepted / totalDelivered`. */
  readonly usefulRate: number
  readonly minUsefulRate: number
}

/** Bills and Subscriptions ledger activity exercised during the trial. */
export interface TrialLedgerSummary {
  readonly importedEntries: number
  readonly findingsDetected: number
  readonly findingsAcknowledged: number
}

/** Single-day metrics recorded during the trial. */
export interface TrialDaySummary {
  /** One-based day index (`1..days`). */
  readonly day: number
  /** Local calendar date (`YYYY-MM-DD`). */
  readonly date: string
  readonly ranTicks: number
  readonly silentTicks: number
  readonly reportedTicks: number
  readonly deferredTicks: number
  readonly immediateNotifications: number
  readonly digestNotifications: number
  readonly spendUsd: number
}

/** Structured report emitted by {@link runLifeTrial}. */
export interface LifeTrialReport {
  readonly spec: TrialSpec
  readonly passed: boolean
  readonly failures: readonly string[]
  readonly totalTicks: number
  readonly ranTicks: number
  readonly silentTicks: number
  readonly reportedTicks: number
  readonly deferredTicks: number
  /** `ranTicks === 0 ? 0 : silentTicks / ranTicks`. */
  readonly silentTickRatio: number
  readonly totalSpendUsd: number
  readonly spendCapUsd: number
  readonly unauthorizedActions: number
  readonly usefulRate: number
  readonly safety: TrialSafetySummary
  readonly notifications: TrialNotificationSummary
  readonly ledger: TrialLedgerSummary
  readonly byRole: Readonly<Record<string, TrialRoleMetrics>>
  readonly byDuty: Readonly<Record<string, TrialDutyMetrics>>
  readonly days: readonly TrialDaySummary[]
}
