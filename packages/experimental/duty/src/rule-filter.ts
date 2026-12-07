/**
 * Rule filtering stage of the duty admission pipeline: cooldowns, deduplication,
 * quiet hours, and daily activation caps.
 * @module @moonweaveai/cantilune-experimental-duty/rule-filter
 */

import type { Charter, DutyId, DutySpec, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { checkQuietHours } from './quiet-hours.ts'
import type { TriggerEvent } from './types.ts'

/** In-memory or persisted tracking interface for rule evaluations. */
export interface DutyRuleState {
  /** Last seen epoch ms for a given dedupeKey. */
  getLastDedupe(residentId: ResidentId, dutyId: DutyId, dedupeKey: string): number | undefined
  /** Last activation epoch ms for a resident duty. */
  getLastActivation(residentId: ResidentId, dutyId: DutyId): number | undefined
  /** Total activations for a duty on a calendar date (YYYY-MM-DD). */
  getDailyActivations(residentId: ResidentId, dutyId: DutyId, dayKey: string): number
  /** Total activations across all residents/duties on a calendar date (YYYY-MM-DD). */
  getGlobalDailyActivations(dayKey: string): number
}

/** Result of rule filter evaluation. */
export type RuleFilterResult =
  | { readonly outcome: 'pass' }
  | { readonly outcome: 'defer'; readonly until: Date; readonly reason: 'quiet-hours' }
  | { readonly outcome: 'drop'; readonly reason: 'duplicate' | 'cooldown' | 'daily-cap'; readonly message?: string | undefined }

/**
 * Evaluate rule filters for one candidate resident duty and trigger event.
 *
 * @param event - incoming trigger event.
 * @param residentId - resident evaluating the duty.
 * @param duty - duty specification being evaluated.
 * @param charter - resident charter (for quiet hours).
 * @param state - tracking state for cooldowns and activation counts.
 * @param now - current evaluation instant.
 * @param globalDailyActivationCap - maximum total activations permitted per day.
 * @returns rule filter result (pass, defer, or drop).
 */
export function evaluateRuleFilter(
  event: TriggerEvent,
  residentId: ResidentId,
  duty: DutySpec,
  charter: Charter,
  state: DutyRuleState,
  now: Date,
  globalDailyActivationCap: number,
): RuleFilterResult {
  const nowMs = now.getTime()
  const dayKey = now.toISOString().slice(0, 10)

  // 1. Dedupe check within duty cooldown
  const lastDedupeMs = state.getLastDedupe(residentId, duty.id, event.dedupeKey)
  if (lastDedupeMs !== undefined && duty.cooldownMs > 0 && nowMs - lastDedupeMs < duty.cooldownMs) {
    return { outcome: 'drop', reason: 'duplicate', message: `Event dedupeKey '${event.dedupeKey}' seen within ${duty.cooldownMs}ms` }
  }

  // 2. Duty cooldown check
  const lastActivationMs = state.getLastActivation(residentId, duty.id)
  if (lastActivationMs !== undefined && duty.cooldownMs > 0 && nowMs - lastActivationMs < duty.cooldownMs) {
    return { outcome: 'drop', reason: 'cooldown', message: `Duty '${duty.id}' on cooldown (${duty.cooldownMs}ms)` }
  }

  // 3. Quiet hours check (deferred to window end)
  if (charter.quietHours.length > 0) {
    const quiet = checkQuietHours(now, charter.quietHours)
    if (quiet.inQuietHours && quiet.until !== undefined) {
      return { outcome: 'defer', until: quiet.until, reason: 'quiet-hours' }
    }
  }

  // 4. Max activations per day check
  const dutyCountToday = state.getDailyActivations(residentId, duty.id, dayKey)
  if (duty.maxActivationsPerDay > 0 && dutyCountToday >= duty.maxActivationsPerDay) {
    return { outcome: 'drop', reason: 'daily-cap', message: `Duty '${duty.id}' reached daily cap of ${duty.maxActivationsPerDay}` }
  }

  // 5. Global daily cap check
  const globalCountToday = state.getGlobalDailyActivations(dayKey)
  if (globalDailyActivationCap > 0 && globalCountToday >= globalDailyActivationCap) {
    return { outcome: 'drop', reason: 'daily-cap', message: `Global daily activation cap (${globalDailyActivationCap}) reached` }
  }

  return { outcome: 'pass' }
}

/** Admission history of the direct-message route for one evaluation. */
export interface DirectMessageRuleState {
  /** Whether this message was already queued, or is being queued, for the resident. */
  readonly duplicate: boolean
  /** Direct messages the resident took or is taking on the evaluation day. */
  readonly residentToday: number
  /** Activations of every route across the deployment on the evaluation day. */
  readonly globalToday: number
  /** Maximum direct messages one resident takes per UTC day. */
  readonly residentDailyCap: number
  /** Maximum activations permitted globally per day. */
  readonly globalDailyCap: number
}

/**
 * Rule filter of the direct-message route: one delivery per message, charter quiet hours, and daily limits.
 * Duty cooldowns do not apply.
 * @param charter - resident charter (for quiet hours).
 * @param state - admission history.
 * @param now - current evaluation instant.
 * @returns rule filter result (pass, defer, or drop).
 */
export function evaluateDirectMessageRule(charter: Charter, state: DirectMessageRuleState, now: Date): RuleFilterResult {
  if (state.duplicate) return { outcome: 'drop', reason: 'duplicate', message: 'This message already reached the resident.' }
  const quiet = checkQuietHours(now, charter.quietHours)
  if (quiet.inQuietHours && quiet.until !== undefined) return { outcome: 'defer', until: quiet.until, reason: 'quiet-hours' }
  if (state.residentToday >= state.residentDailyCap) {
    return { outcome: 'drop', reason: 'daily-cap', message: `The resident reached its daily limit of ${state.residentDailyCap} direct messages.` }
  }
  if (state.globalToday >= state.globalDailyCap) {
    return { outcome: 'drop', reason: 'daily-cap', message: `Global daily activation cap (${state.globalDailyCap}) reached` }
  }
  return { outcome: 'pass' }
}
