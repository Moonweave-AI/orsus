/**
 * Admission checks stage of the duty admission pipeline: paused states,
 * daily token limits, and concurrency limits.
 * @module @moonweaveai/dsh-experimental-duty/admission
 */

import type { Charter, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentService, ResidentThreadRecord } from '@moonweaveai/dsh-experimental-resident'

/** Result of admission check evaluation. */
export type AdmissionCheckResult =
  | { readonly outcome: 'pass' }
  | { readonly outcome: 'drop'; readonly reason: 'paused' | 'token-cap' | 'concurrency-limit'; readonly message?: string | undefined }

/**
 * Perform admission checks before triggering an agent thread.
 *
 * @param residentId - target resident id.
 * @param charter - resident charter.
 * @param isPaused - predicate indicating if the target or deployment is paused.
 * @param residents - resident service to inspect active threads.
 * @param maxConcurrentThreads - maximum concurrent open work threads allowed per resident.
 * @param tokensUsedToday - token count consumed by this resident today.
 * @returns admission check result.
 */
export function evaluateAdmissionCheck(
  residentId: ResidentId,
  charter: Charter,
  isPaused: (id: ResidentId) => boolean,
  residents: ResidentService,
  maxConcurrentThreads: number,
  tokensUsedToday = 0,
): AdmissionCheckResult {
  // 1. Paused check
  if (isPaused(residentId)) {
    return { outcome: 'drop', reason: 'paused', message: `Resident '${residentId}' or deployment is paused` }
  }

  // 2. Token budget check
  if (charter.budget.dailyTokenLimit !== undefined && charter.budget.dailyTokenLimit > 0) {
    if (tokensUsedToday >= charter.budget.dailyTokenLimit) {
      return {
        outcome: 'drop',
        reason: 'token-cap',
        message: `Resident '${residentId}' exceeded daily token limit of ${charter.budget.dailyTokenLimit}`,
      }
    }
  }

  // 3. Concurrency check (open work threads)
  const threads = residents.threads(residentId)
  const openWorkThreads = threads.filter((t: ResidentThreadRecord) => t.state === 'open' && t.kind === 'work').length
  if (maxConcurrentThreads > 0 && openWorkThreads >= maxConcurrentThreads) {
    return {
      outcome: 'drop',
      reason: 'concurrency-limit',
      message: `Resident '${residentId}' reached maximum concurrent work threads (${maxConcurrentThreads})`,
    }
  }

  return { outcome: 'pass' }
}
